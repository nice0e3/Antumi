import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { turnPerformance, type ChatItem, type ChatModelRequest } from '@antumi/protocol'
import { AttachmentStore } from '../../attachment-store'
import type { ChatRecord, ChatStageOptions } from '../../chat-driver'
import { ChatHost, type ChatStage } from '../../chat-host'
import { ChatLog } from '../../chat-log'
import { fakeChatDaemon } from '../../fake-chat-agent'
import { canEnrichRequestOutput } from '../../turn-requests'
import { AcpDriver } from '../acp/acp-driver'
import { antigravityAgyCliDialect, antigravityDialect, antigravityProviderDialect } from './antigravity-dialect'
import { antigravityProviderHome } from './antigravity-provider'
import { antigravitySessionDbFile, decodeProtoTimestampMs, readAntigravityTurnRequests } from './antigravity-turn-metrics'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

function mkTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function encodeVarint(value: number | bigint): number[] {
  const out: number[] = []
  let remaining = typeof value === 'bigint' ? BigInt.asUintN(64, value) : BigInt.asUintN(64, BigInt(value))
  do {
    let byte = Number(remaining & 127n)
    remaining >>= 7n
    if (remaining > 0n) byte |= 128
    out.push(byte)
  } while (remaining > 0n)
  return out
}

function fieldVarint(field: number, value: number | bigint): Uint8Array {
  return Uint8Array.from([...encodeVarint(field * 8), ...encodeVarint(value)])
}

function fieldBytes(field: number, payload: Uint8Array): Uint8Array {
  return Uint8Array.from([...encodeVarint(field * 8 + 2), ...encodeVarint(payload.length), ...payload])
}

function fieldText(field: number, text: string): Uint8Array {
  return fieldBytes(field, Buffer.from(text, 'utf8'))
}

function fieldFixed32(field: number, bytes: Uint8Array): Uint8Array {
  return Uint8Array.from([...encodeVarint(field * 8 + 5), ...bytes])
}

function fieldFixed64(field: number, bytes: Uint8Array): Uint8Array {
  return Uint8Array.from([...encodeVarint(field * 8 + 1), ...bytes])
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function encodeTimestampMs(ms: number): Uint8Array {
  const seconds = Math.floor(ms / 1000)
  const nanos = Math.round((ms - seconds * 1000) * 1_000_000)
  return concat(
    ...(seconds > 0 ? [fieldVarint(1, seconds)] : []),
    ...(nanos > 0 ? [fieldVarint(2, nanos)] : [])
  )
}

function encodeStepMeta(createdMs: number, finishedMs = createdMs): Uint8Array {
  return concat(fieldBytes(1, encodeTimestampMs(createdMs)), fieldBytes(7, encodeTimestampMs(finishedMs)))
}

function encodePlannerStepPayload(options: { response?: string; toolCall?: string }): Uint8Array {
  const pr = concat(
    ...(options.response !== undefined ? [fieldText(1, options.response)] : []),
    ...(options.toolCall !== undefined ? [fieldText(7, options.toolCall)] : [])
  )
  return fieldBytes(20, pr)
}

function encodeGeneration(options: {
  stepIndices: number[]
  packed?: boolean
  outputTokens?: number | bigint | null
  thinkingTokens?: number | bigint | null
  responseTokens?: number | bigint | null
}): Uint8Array {
  const usage = concat(
    ...(options.outputTokens != null ? [fieldVarint(3, options.outputTokens)] : []),
    ...(options.thinkingTokens != null ? [fieldVarint(9, options.thinkingTokens)] : []),
    ...(options.responseTokens != null ? [fieldVarint(10, options.responseTokens)] : [])
  )
  const chat = fieldBytes(1, usage.length ? fieldBytes(4, usage) : new Uint8Array())
  const steps = options.packed
    ? fieldBytes(2, Uint8Array.from(options.stepIndices.flatMap((idx) => encodeVarint(idx))))
    : concat(...options.stepIndices.map((idx) => fieldVarint(2, idx)))
  return concat(chat, steps)
}

function createSessionDb(dbFile: string): DatabaseSync {
  mkdirSync(path.dirname(dbFile), { recursive: true })
  const db = new DatabaseSync(dbFile)
  db.exec(`
    CREATE TABLE steps (idx INTEGER PRIMARY KEY, metadata BLOB, step_payload BLOB);
    CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
  `)
  return db
}

describe('antigravity turn metrics and thought token accounting', () => {
  it('resolves session DB paths for agy-cli, managed-acp, managed account homes and third-party provider routes', () => {
    const base = { sessionsRoot: '/sessions', conversationId: 'conv-1', providerSessionId: 'ses-1' }
    expect(antigravitySessionDbFile({ ...base, backend: 'agy-cli', accountHome: '/acct' }))
      .toBe(path.join('/acct', 'antigravity-cli-acp', 'conversations', 'ses-1.db'))
    expect(antigravitySessionDbFile({ ...base, backend: 'managed-acp', accountHome: '/acct' }))
      .toBe(path.join('/acct', 'antigravity-acp', 'conversations', 'ses-1.db'))
    expect(antigravitySessionDbFile({ ...base, backend: null, accountHome: '/acct' }))
      .toBe(path.join('/acct', 'antigravity-acp', 'conversations', 'ses-1.db'))
    const route = { providerId: 'prov-1', baseUrl: 'https://gemini.example.test' }
    expect(antigravitySessionDbFile({ ...base, backend: 'agy-cli', route }))
      .toBe(path.join(antigravityProviderHome('/sessions', 'conv-1', route), 'antigravity-cli-acp', 'conversations', 'ses-1.db'))
  })

  it('identifies enrichable visible-text requests consistently', () => {
    expect(canEnrichRequestOutput(undefined)).toBe(false)
    expect(canEnrichRequestOutput({ startedAt: null, firstTextAt: null, streamEndedAt: null, outputTokens: null })).toBe(false)
    expect(canEnrichRequestOutput({ startedAt: null, firstTextAt: 1000, streamEndedAt: 1000, outputTokens: null })).toBe(false)
    expect(canEnrichRequestOutput({ startedAt: null, firstTextAt: 1000, streamEndedAt: 2000, outputTokens: 50 })).toBe(false)
    expect(canEnrichRequestOutput({ startedAt: null, firstTextAt: 1000, streamEndedAt: 2000, outputTokens: null, tpsUnavailable: 'mixed-with-tools' })).toBe(false)
    expect(canEnrichRequestOutput({ startedAt: null, firstTextAt: 1000, streamEndedAt: 2000, outputTokens: null, tpsUnavailable: 'no-text-tokens' })).toBe(true)
    expect(canEnrichRequestOutput({ startedAt: null, firstTextAt: 1000, streamEndedAt: 2000, outputTokens: null })).toBe(true)
  })

  it('rejects malformed protobuf timestamps and wrong wire types', async () => {
    expect(decodeProtoTimestampMs(encodeTimestampMs(1_700_000_000_123))).toBeCloseTo(1_700_000_000_123, 2)
    expect(decodeProtoTimestampMs(fieldVarint(1, -1n))).toBeNull()
    expect(decodeProtoTimestampMs(concat(fieldVarint(1, 1000), fieldVarint(2, 1_500_000_000)))).toBeNull()
    expect(decodeProtoTimestampMs(fieldVarint(1, 999_999_999_999))).toBeNull()
    expect(decodeProtoTimestampMs(fieldText(1, 'bad'))).toBeNull()
    expect(decodeProtoTimestampMs(fieldFixed64(1, Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0])))).toBeNull()
    expect(decodeProtoTimestampMs(Uint8Array.from([0x08, 0x80]))).toBeNull()
    expect(decodeProtoTimestampMs(new Uint8Array())).toBeNull()

    const home = mkTempDir('antumi-agy-wire-')
    const dbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-wire',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-wire'
    })
    const db = createSessionDb(dbFile)
    try {
      db.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(1, encodeStepMeta(10_200, 12_000), encodePlannerStepPayload({ response: 'Hello' }))
      const fakeTs = new Uint8Array(8)
      const encodedTs = encodeTimestampMs(10_200)
      fakeTs.set(encodedTs.subarray(0, Math.min(8, encodedTs.length)))
      db.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(2, fieldFixed64(1, fakeTs), encodePlannerStepPayload({ response: 'Fake ts' }))

      const validChat = fieldBytes(1, fieldBytes(4, concat(fieldVarint(3, 100), fieldVarint(10, 80))))
      db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, concat(validChat, fieldFixed32(2, Uint8Array.from([1, 0, 0, 0]))))
      const fixed64Chat = new Uint8Array(8)
      const tinyChat = fieldBytes(4, fieldVarint(10, 4))
      fixed64Chat.set(tinyChat.subarray(0, Math.min(8, tinyChat.length)))
      db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(1, concat(fieldFixed64(1, fixed64Chat), fieldVarint(2, 1)))
      db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(2, encodeGeneration({ stepIndices: [2], packed: false, outputTokens: 100, responseTokens: 80 }))
    } finally {
      db.close()
    }

    expect(await readAntigravityTurnRequests({
      sessionsRoot: home,
      conversationId: 'conv-wire',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-wire',
      turnStartedAt: 10_000,
      turnEndedAt: 12_500,
      requests: [{ startedAt: null, firstTextAt: 10_500, streamEndedAt: 11_500, outputTokens: null }]
    }, { retryDelaysMs: [0] })).toBeNull()
  })

  it('enriches only the trailing pure visible-text request and preserves tool/mixed requests and existing tokens', async () => {
    const home = mkTempDir('antumi-agy-enrich-')
    const dbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-1',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-1'
    })
    const db = createSessionDb(dbFile)
    try {
      const insertStep = db.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)')
      const insertGen = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)')
      // Prior turn before turnStartedAt
      insertStep.run(1, encodeStepMeta(10_000, 12_000), encodePlannerStepPayload({ response: 'old' }))
      insertGen.run(0, encodeGeneration({ stepIndices: [1], packed: true, outputTokens: 500, thinkingTokens: 100, responseTokens: 400 }))
      // Req 1: tool-only generation
      insertStep.run(5, encodeStepMeta(50_200, 56_000), encodePlannerStepPayload({ toolCall: 'run_command' }))
      insertStep.run(6, encodeStepMeta(55_000, 58_000), fieldText(140, 'tool-result'))
      insertGen.run(1, encodeGeneration({ stepIndices: [5, 6], packed: true, outputTokens: 1600, thinkingTokens: 400, responseTokens: 1200 }))
      // Req 2: mixed text + tool_call generation (stays null)
      insertStep.run(7, encodeStepMeta(60_000, 64_000), encodePlannerStepPayload({ response: 'Let me check.', toolCall: 'read_file' }))
      insertStep.run(8, encodeStepMeta(63_500, 65_000), fieldText(140, 'tool-result'))
      insertGen.run(2, encodeGeneration({ stepIndices: [7, 8], packed: true, outputTokens: 500, thinkingTokens: 200, responseTokens: 300 }))
      // Req 3: trailing pure visible-text generation (unpacked stepIndices, responseTokens derived from output - thinking)
      insertStep.run(9, encodeStepMeta(66_000, 82_000), encodePlannerStepPayload({ response: 'Final detailed answer.' }))
      insertGen.run(3, encodeGeneration({ stepIndices: [9], packed: false, outputTokens: 4800, thinkingTokens: 2200 }))
      // Empty trailing row
      insertGen.run(4, encodeGeneration({ stepIndices: [], outputTokens: 0 }))
    } finally {
      db.close()
    }

    const driverRequests: ChatModelRequest[] = [
      { startedAt: null, firstTextAt: null, streamEndedAt: null, outputTokens: null, tpsUnavailable: 'tool-only' },
      { startedAt: null, firstTextAt: 61_000, streamEndedAt: 63_000, outputTokens: null, tpsUnavailable: 'mixed-with-tools' },
      { startedAt: null, firstTextAt: 70_000, streamEndedAt: 80_000, outputTokens: null, tpsUnavailable: 'no-text-tokens' }
    ]
    const enriched = await readAntigravityTurnRequests({
      sessionsRoot: home,
      conversationId: 'conv-1',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-1',
      turnStartedAt: 50_000,
      turnEndedAt: 82_500,
      requests: driverRequests
    }, { retryDelaysMs: [0] })

    expect(enriched).toEqual([
      { startedAt: null, firstTextAt: null, streamEndedAt: null, outputTokens: null, tpsUnavailable: 'tool-only' },
      { startedAt: null, firstTextAt: 61_000, streamEndedAt: 63_000, outputTokens: null, tpsUnavailable: 'mixed-with-tools' },
      { startedAt: null, firstTextAt: 70_000, streamEndedAt: 80_000, outputTokens: 2600 }
    ])
    expect(turnPerformance({ requests: enriched ?? undefined })).toEqual({
      ttfbMs: null,
      tps: 260,
      tpsCoverage: { measured: 1, total: 3 },
      requests: [
        { index: 1, ttfbMs: null, streamMs: null, outputTokens: null, tps: null, tpsUnavailable: 'tool-only' },
        { index: 2, ttfbMs: null, streamMs: 2000, outputTokens: null, tps: null, tpsUnavailable: 'mixed-with-tools' },
        { index: 3, ttfbMs: null, streamMs: 10_000, outputTokens: 2600, tps: 260 }
      ]
    })

    // Single-step generation that also contains a tool call must NOT be enriched.
    const db2 = new DatabaseSync(dbFile)
    try {
      db2.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(10, encodeStepMeta(90_200, 93_000), encodePlannerStepPayload({ response: 'Calling tool', toolCall: 'read_file' }))
      db2.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(5, encodeGeneration({ stepIndices: [10], packed: true, outputTokens: 400, responseTokens: 300 }))
    } finally {
      db2.close()
    }
    expect(await readAntigravityTurnRequests({
      sessionsRoot: home,
      conversationId: 'conv-1',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-1',
      turnStartedAt: 90_000,
      turnEndedAt: 93_500,
      requests: [{ startedAt: null, firstTextAt: 91_000, streamEndedAt: 92_000, outputTokens: null }]
    }, { retryDelaysMs: [0] })).toBeNull()

    // Already-valid driver outputTokens must never be overwritten.
    expect(await readAntigravityTurnRequests({
      sessionsRoot: home,
      conversationId: 'conv-1',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-1',
      turnStartedAt: 50_000,
      turnEndedAt: 82_500,
      requests: [{ startedAt: null, firstTextAt: 70_000, streamEndedAt: 80_000, outputTokens: 100 }]
    }, { retryDelaysMs: [0] })).toBeNull()
  })

  it('reads only the recent tail on a large resumed DB and handles SQLITE_BUSY retries', async () => {
    const home = mkTempDir('antumi-agy-large-')
    const dbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-large',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-large'
    })
    const writer = createSessionDb(dbFile)
    try {
      writer.exec('BEGIN')
      const insertStep = writer.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)')
      const insertGen = writer.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)')
      for (let i = 0; i < 2000; i++) {
        const ts = 1_000_000 + i * 1000
        insertStep.run(i, encodeStepMeta(ts, ts + 500), encodePlannerStepPayload({ response: 'old' }))
        insertGen.run(i, encodeGeneration({ stepIndices: [i], packed: true, outputTokens: 50, thinkingTokens: 10, responseTokens: 40 }))
      }
      writer.exec('COMMIT')

      // Hold EXCLUSIVE lock briefly so the first read hits SQLITE_BUSY (busy_timeout=0) and retries asynchronously.
      writer.exec('BEGIN EXCLUSIVE')
      insertStep.run(2000, encodeStepMeta(5_000_200, 5_006_000), encodePlannerStepPayload({ response: 'Recovered reply.' }))
      insertGen.run(2000, encodeGeneration({ stepIndices: [2000], packed: true, outputTokens: 900, thinkingTokens: 300, responseTokens: 600 }))
      setTimeout(() => writer.exec('COMMIT'), 25)

      const requests = await readAntigravityTurnRequests({
        sessionsRoot: home,
        conversationId: 'conv-large',
        backend: 'agy-cli',
        accountHome: home,
        providerSessionId: 'ses-large',
        turnStartedAt: 5_000_000,
        turnEndedAt: 5_006_500,
        requests: [
          { startedAt: null, firstTextAt: null, streamEndedAt: null, outputTokens: null },
          { startedAt: null, firstTextAt: 5_002_000, streamEndedAt: 5_005_000, outputTokens: null }
        ]
      }, { retryDelaysMs: [0, 40, 80] })

      expect(requests).toEqual([
        { startedAt: null, firstTextAt: null, streamEndedAt: null, outputTokens: null },
        { startedAt: null, firstTextAt: 5_002_000, streamEndedAt: 5_005_000, outputTokens: 600 }
      ])
      expect(turnPerformance({ requests: requests ?? undefined }).tps).toBe(200)
    } finally {
      writer.close()
    }
  })

  it('rejects invalid sessionId, corrupt protobuf rows, and negative token counts cleanly', async () => {
    const home = mkTempDir('antumi-agy-invalid-')
    expect(await readAntigravityTurnRequests({
      sessionsRoot: home,
      conversationId: 'conv-1',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: '../escape',
      turnStartedAt: 1000,
      turnEndedAt: 2000,
      requests: [{ startedAt: null, firstTextAt: 1200, streamEndedAt: 1800, outputTokens: null }]
    }, { retryDelaysMs: [0] })).toBeNull()

    const dbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-1',
      backend: 'managed-acp',
      accountHome: home,
      providerSessionId: 'ses-bad'
    })
    const db = createSessionDb(dbFile)
    try {
      db.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(1, encodeStepMeta(1100, 1900), encodePlannerStepPayload({ response: 'Hello' }))
      db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, encodeGeneration({ stepIndices: [1], packed: true, outputTokens: 100, responseTokens: -5n }))
      db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(1, Uint8Array.from([0x0a, 0xff]))
    } finally {
      db.close()
    }
    expect(await readAntigravityTurnRequests({
      sessionsRoot: home,
      conversationId: 'conv-1',
      backend: 'managed-acp',
      accountHome: home,
      providerSessionId: 'ses-bad',
      turnStartedAt: 1000,
      turnEndedAt: 2000,
      requests: [{ startedAt: null, firstTextAt: 1200, streamEndedAt: 1800, outputTokens: null }]
    }, { retryDelaysMs: [0] })).toBeNull()
  })

  it('AcpDriver with all Antigravity dialects does not double-count thoughtTokens and subtracts them on single-request fallback', () => {
    const options: ChatStageOptions = { cwd: '/repo', extraDirs: [], resume: null }
    for (const dialect of [antigravityAgyCliDialect, antigravityDialect, antigravityProviderDialect]) {
      const driver = new AcpDriver(dialect, 'stage-1', options)
      const records: ChatRecord[] = [
        { dir: 'out', at: 1, frame: { jsonrpc: '2.0', id: 'antigravity-init', method: 'initialize', params: { protocolVersion: 1 } } },
        { dir: 'in', at: 2, frame: { jsonrpc: '2.0', id: 'antigravity-init', result: { protocolVersion: 1 } } },
        { dir: 'out', at: 3, frame: { jsonrpc: '2.0', id: 'antigravity-auth', method: 'authenticate', params: { methodId: dialect.authMethod ?? 'oauth-personal' } } },
        { dir: 'in', at: 4, frame: { jsonrpc: '2.0', id: 'antigravity-auth', result: {} } },
        { dir: 'out', at: 5, frame: { jsonrpc: '2.0', id: 'antigravity-session', method: 'session/new', params: { cwd: '/repo', mcpServers: [] } } },
        { dir: 'in', at: 6, frame: { jsonrpc: '2.0', id: 'antigravity-session', result: { sessionId: 'ses-1' } } },
        { dir: 'out', at: 1000, ref: 'r1', frame: { jsonrpc: '2.0', id: 'antigravity-prompt-1', method: 'session/prompt', params: { sessionId: 'ses-1', prompt: [{ type: 'text', text: 'explain' }] } } },
        { dir: 'in', at: 2000, frame: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking...' } } } } },
        { dir: 'in', at: 3000, frame: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Part 1 ' } } } } },
        { dir: 'in', at: 5000, frame: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Part 2' } } } } },
        { dir: 'in', at: 5010, frame: { jsonrpc: '2.0', id: 'antigravity-prompt-1', result: { stopReason: 'end_turn', usage: { inputTokens: 100, cachedReadTokens: 900, outputTokens: 320, thoughtTokens: 120, totalTokens: 1320 } } } }
      ]
      for (const record of records) driver.apply(record)
      const [turn] = driver.items.list().filter((item): item is Extract<ChatItem, { kind: 'turn' }> => item.kind === 'turn')
      expect(turn?.usage).toEqual({ input: 1000, output: 320 })
      const taken = driver.takeTurnRequests()
      expect(taken).toHaveLength(1)
      // 320 total output - 120 thinking = 200 visible tokens over 2.0s => 100 tok/s
      expect(turnPerformance({ requests: taken[0]!.requests })).toEqual({
        ttfbMs: null,
        tps: 100,
        requests: [{ index: 1, ttfbMs: null, streamMs: 2000, outputTokens: 200, tps: 100, reportedOutputTokens: 320 }]
      })
    }
  })

  it('ChatHost enriches live Antigravity turns through record+flush (calling sink.settled) and preserves them across log replay', async () => {
    const root = mkTempDir('antumi-agy-host-')
    const accountHome = mkTempDir('antumi-agy-acct-')
    mkdirSync(path.join(root, 'attachments'))
    const attachments = new AttachmentStore(path.join(root, 'attachments'))
    const daemon = fakeChatDaemon()
    let clock = 1000
    const providerSessionId = 'ses-host-1'
    const stage: ChatStage = {
      conversationId: 'conv-agy',
      stageId: 'stage-agy',
      agent: 'antigravity',
      accountHome,
      options: { backend: 'agy-cli', cwd: '/repo', extraDirs: [], resume: null }
    }

    const dbFile = antigravitySessionDbFile({
      sessionsRoot: root,
      conversationId: stage.conversationId,
      backend: 'agy-cli',
      accountHome,
      providerSessionId
    })
    const db = createSessionDb(dbFile)
    const emittedTurns: Array<Extract<ChatItem, { kind: 'turn' }>> = []
    const settledTurns: Array<Extract<ChatItem, { kind: 'turn' }>> = []

    const host = new ChatHost(
      daemon,
      root,
      attachments,
      {
        items: (_id, items) => {
          for (const item of items) if (item.kind === 'turn') emittedTurns.push(item)
        },
        settled: (_stage, items) => {
          for (const item of items) if (item.kind === 'turn') settledTurns.push(item)
        },
        delta: () => {},
        messages: () => {},
        provider: () => {},
        activity: () => {},
        offset: () => {},
        usage: () => {}
      },
      () => clock
    )
    daemon.deliver = (event) => {
      if (event.event === 'data') host.handleData(event.sessionId, event.offset, event.data)
      if (event.event === 'exit') host.handleExit(event.sessionId, event.exitCode)
    }

    try {
      const { sessionId } = await daemon.request('spawnPipe', { command: 'agy', args: [], cwd: '/repo', env: {} })
      await host.open(stage, sessionId, 0, false)
      daemon.emit(sessionId, { jsonrpc: '2.0', id: 'antigravity-init', result: { protocolVersion: 1, agentInfo: { version: '1.5.22' } } })
      await new Promise<void>((resolve) => setImmediate(resolve))
      daemon.emit(sessionId, { jsonrpc: '2.0', id: 'antigravity-session', result: { sessionId: providerSessionId } })
      await new Promise<void>((resolve) => setImmediate(resolve))

      clock = 10_000
      await host.send(stage.conversationId, 'check files and summarize')
      clock = 10_300
      daemon.emit(sessionId, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: providerSessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', kind: 'read', status: 'in_progress', title: 'Read README' } } })
      clock = 12_000
      daemon.emit(sessionId, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: providerSessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed' } } })
      clock = 14_000
      daemon.emit(sessionId, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: providerSessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done ' } } } })
      clock = 16_000
      daemon.emit(sessionId, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: providerSessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'summarizing.' } } } })

      // Commit tool generation before session/prompt completes, then flush the final pure-text row shortly after.
      db.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(1, encodeStepMeta(10_200, 11_900), encodePlannerStepPayload({ toolCall: 'read_file' }))
      db.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(2, encodeStepMeta(11_500, 12_000), fieldText(140, 'readme'))
      db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, encodeGeneration({ stepIndices: [1, 2], packed: true, outputTokens: 200, thinkingTokens: 50, responseTokens: 150 }))

      clock = 16_050
      daemon.emit(sessionId, { jsonrpc: '2.0', id: 'antigravity-prompt-1', result: { stopReason: 'end_turn', usage: { inputTokens: 1000, outputTokens: 800, thoughtTokens: 300, totalTokens: 1800 } } })

      expect(emittedTurns.at(-1)?.usage).toEqual({ input: 1000, output: 800 })
      expect(turnPerformance(emittedTurns.at(-1)!).tps).toBeNull()

      setTimeout(() => {
        clock = 16_120
        db.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(3, encodeStepMeta(12_200, 16_020), encodePlannerStepPayload({ response: 'Done summarizing.' }))
        db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(1, encodeGeneration({ stepIndices: [3], packed: true, outputTokens: 600, thinkingTokens: 200, responseTokens: 400 }))
      }, 30)

      await vi.waitFor(() => {
        expect(turnPerformance(emittedTurns.at(-1)!)).toEqual({
          ttfbMs: null,
          tps: 200,
          tpsCoverage: { measured: 1, total: 2 },
          requests: [
            { index: 1, ttfbMs: null, streamMs: null, outputTokens: null, tps: null, tpsUnavailable: 'tool-only' },
            { index: 2, ttfbMs: null, streamMs: 2000, outputTokens: 400, tps: 200 }
          ]
        })
      }, { timeout: 2000 })

      // record + flush path must notify sink.settled with the enriched turn as well.
      expect(turnPerformance(settledTurns.at(-1)!).tps).toBe(200)
    } finally {
      db.close()
    }

    const logRecords = ChatLog.of(root, stage.conversationId, stage.stageId).read().records
    const requestRecords = logRecords.filter((r): r is Extract<ChatRecord, { dir: 'requests' }> => r.dir === 'requests')
    expect(requestRecords.length).toBeGreaterThanOrEqual(2)

    const restarted = new ChatHost(
      daemon,
      root,
      attachments,
      { items: () => {}, delta: () => {}, messages: () => {}, provider: () => {}, activity: () => {}, offset: () => {}, usage: () => {} }
    )
    const turns = restarted.items({ ...stage, ended: true }).filter((item): item is Extract<ChatItem, { kind: 'turn' }> => item.kind === 'turn')
    expect(turns).toHaveLength(1)
    expect(turns[0]?.usage).toEqual({ input: 1000, output: 800 })
    expect(turnPerformance(turns[0]!)).toEqual({
      ttfbMs: null,
      tps: 200,
      tpsCoverage: { measured: 1, total: 2 },
      requests: [
        { index: 1, ttfbMs: null, streamMs: null, outputTokens: null, tps: null, tpsUnavailable: 'tool-only' },
        { index: 2, ttfbMs: null, streamMs: 2000, outputTokens: 400, tps: 200 }
      ]
    })
  })

  it('ChatHost still applies enrichment to the cached ended stage if the process exits before DB commit', async () => {
    const root = mkTempDir('antumi-agy-exit-')
    const accountHome = mkTempDir('antumi-agy-exit-acct-')
    mkdirSync(path.join(root, 'attachments'))
    const attachments = new AttachmentStore(path.join(root, 'attachments'))
    const daemon = fakeChatDaemon()
    let clock = 1000
    const providerSessionId = 'ses-exit-1'
    const stage: ChatStage = {
      conversationId: 'conv-exit',
      stageId: 'stage-exit',
      agent: 'antigravity',
      accountHome,
      options: { backend: 'agy-cli', cwd: '/repo', extraDirs: [], resume: null }
    }
    const dbFile = antigravitySessionDbFile({
      sessionsRoot: root,
      conversationId: stage.conversationId,
      backend: 'agy-cli',
      accountHome,
      providerSessionId
    })
    const db = createSessionDb(dbFile)
    const emittedTurns: Array<Extract<ChatItem, { kind: 'turn' }>> = []

    const host = new ChatHost(
      daemon,
      root,
      attachments,
      {
        items: (_id, items) => {
          for (const item of items) if (item.kind === 'turn') emittedTurns.push(item)
        },
        delta: () => {},
        messages: () => {},
        provider: () => {},
        activity: () => {},
        offset: () => {},
        usage: () => {}
      },
      () => clock
    )
    daemon.deliver = (event) => {
      if (event.event === 'data') host.handleData(event.sessionId, event.offset, event.data)
      if (event.event === 'exit') host.handleExit(event.sessionId, event.exitCode)
    }

    try {
      const { sessionId } = await daemon.request('spawnPipe', { command: 'agy', args: [], cwd: '/repo', env: {} })
      await host.open(stage, sessionId, 0, false)
      daemon.emit(sessionId, { jsonrpc: '2.0', id: 'antigravity-init', result: { protocolVersion: 1 } })
      await new Promise<void>((resolve) => setImmediate(resolve))
      daemon.emit(sessionId, { jsonrpc: '2.0', id: 'antigravity-session', result: { sessionId: providerSessionId } })
      await new Promise<void>((resolve) => setImmediate(resolve))

      clock = 10_000
      await host.send(stage.conversationId, 'check and reply')
      clock = 10_200
      daemon.emit(sessionId, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: providerSessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', kind: 'read', status: 'in_progress', title: 'Read' } } })
      clock = 11_000
      daemon.emit(sessionId, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: providerSessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed' } } })
      clock = 12_000
      daemon.emit(sessionId, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: providerSessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi ' } } } })
      clock = 14_000
      daemon.emit(sessionId, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: providerSessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'there.' } } } })
      clock = 14_050
      daemon.emit(sessionId, { jsonrpc: '2.0', id: 'antigravity-prompt-1', result: { stopReason: 'end_turn', usage: { inputTokens: 200, outputTokens: 500, thoughtTokens: 100, totalTokens: 700 } } })

      // Process exits immediately before the DB row commits, moving the driver to history cache.
      clock = 14_060
      host.handleExit(sessionId, 0)

      setTimeout(() => {
        clock = 14_120
        db.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(1, encodeStepMeta(11_500, 14_020), encodePlannerStepPayload({ response: 'Hi there.' }))
        db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, encodeGeneration({ stepIndices: [1], packed: true, outputTokens: 500, thinkingTokens: 100, responseTokens: 400 }))
      }, 30)

      await vi.waitFor(() => {
        expect(turnPerformance(emittedTurns.at(-1)!).tps).toBe(200)
      }, { timeout: 2000 })

      const cachedTurn = host.items({ ...stage, ended: true }).find((item): item is Extract<ChatItem, { kind: 'turn' }> => item.kind === 'turn')
      expect(turnPerformance(cachedTurn!).tps).toBe(200)
    } finally {
      db.close()
    }
  })
})
