import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { turnAverageTps, turnPerformance, type ChatItem } from '@antumi/protocol'
import { AttachmentStore } from './attachment-store'
import type { ChatDriver, ChatRecord, ChatStageOptions } from './chat-driver'
import { ChatHost, type ChatStage } from './chat-host'
import { ChatLog } from './chat-log'
import { fakeChatDaemon } from './fake-chat-agent'
import { AcpDriver } from './agents/acp/acp-driver'
import type { AcpDialect } from './agents/acp/acp-dialect'
import { ClaudeStream } from './agents/claude/claude-stream'
import { CodexAppServer } from './agents/codex/codex-app-server'
import { opencodeDialect } from './agents/opencode/opencode-dialect'
import { PiRpc } from './agents/pi/pi-rpc'
import { traeDialect } from './agents/trae/trae-dialect'
import { ZCodeAppServer } from './agents/zcode/zcode-app-server'

const OPTIONS: ChatStageOptions = { cwd: '/repo', extraDirs: [], resume: null, allowBypass: true }
const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

function turnsOf(driver: ChatDriver): Array<Extract<ChatItem, { kind: 'turn' }>> {
  return driver.items.list().filter((item): item is Extract<ChatItem, { kind: 'turn' }> => item.kind === 'turn')
}

function runAndReplay<D extends ChatDriver>(
  make: () => D,
  records: readonly ChatRecord[],
  options: { statelessLogged?: boolean } = {}
): { live: D; replayed: D } {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-perf-'))
  tempDirs.push(dir)
  const log = ChatLog.of(dir, 'conv-1', 'stage-1')
  const live = make()
  const stateless = options.statelessLogged !== false ? make() : null
  for (const record of records) {
    live.apply(record)
    if (record.dir === 'in') {
      const kept = live.logged(record.frame)
      if (stateless) expect(stateless.logged(record.frame)).toEqual(kept)
      if (kept !== null) log.append([{ dir: 'in', at: record.at, frame: kept }])
    } else {
      log.append([record])
    }
    for (const entry of live.takeTurnRequests?.() ?? []) {
      const reqRecord: ChatRecord = { dir: 'requests', at: record.at, turn: entry.turn, requests: entry.requests }
      log.append([reqRecord])
      live.apply(reqRecord)
    }
  }
  const persisted = log.read().records
  expect(JSON.stringify(persisted.filter((r) => r.dir === 'in'))).not.toContain('antumiRequests')
  const replayed = make()
  for (const record of persisted) replayed.apply(record)
  return { live, replayed }
}

const plainAcpDialect: AcpDialect = {
  name: 'PlainACP',
  idPrefix: 'plain',
  modes: { ask: 'ask' }
}

function acpBootstrap(prefix: string, sessionId = 'ses-1'): ChatRecord[] {
  return [
    { dir: 'out', at: 1, frame: { jsonrpc: '2.0', id: `${prefix}-init`, method: 'initialize', params: { protocolVersion: 1 } } },
    { dir: 'in', at: 2, frame: { jsonrpc: '2.0', id: `${prefix}-init`, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } } },
    { dir: 'out', at: 3, frame: { jsonrpc: '2.0', id: `${prefix}-session`, method: 'session/new', params: { cwd: '/repo', mcpServers: [] } } },
    { dir: 'in', at: 4, frame: { jsonrpc: '2.0', id: `${prefix}-session`, result: { sessionId, modes: { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }] } } } }
  ]
}

describe('request-level TTFB and TPS collection and ChatLog replay', () => {
  it('ClaudeStream: records native ttft_ms TTFB and TPS excluding init prep, thinking, approval wait and tool execution, and restores from ChatLog', () => {
    const records: ChatRecord[] = [
      // User sends prompt at 1000; CLI spends 600ms in init/hooks before sending HTTP request at 1600.
      { dir: 'out', at: 1000, ref: 'r1', frame: { type: 'user', message: { role: 'user', content: 'check and summarize' } } },
      { dir: 'in', at: 1300, frame: { type: 'system', subtype: 'init', session_id: 's-1' } },
      // Request 1: message_start at 2000 with ttft_ms: 400 => startedAt = 1600 (excludes 600ms CLI init!).
      // Thinks until 2150, first text_delta at 2250 => TTFB = 2250 - 1600 = 650ms; TPS = null (mixed with tool_use).
      { dir: 'in', at: 2000, frame: { type: 'stream_event', parent_tool_use_id: null, ttft_ms: 400, event: { type: 'message_start', message: { id: 'm1', usage: { output_tokens: 0 } } } } },
      { dir: 'in', at: 2050, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } } },
      { dir: 'in', at: 2150, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Let me run ls.' } } } },
      { dir: 'in', at: 2200, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } } } },
      { dir: 'in', at: 2250, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Running ' } } } },
      { dir: 'in', at: 2450, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'command.' } } } },
      { dir: 'in', at: 2500, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'tu-1', name: 'Bash', input: {} } } } },
      { dir: 'in', at: 2550, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_delta', usage: { output_tokens: 90 } } } },
      { dir: 'in', at: 2560, frame: { type: 'assistant', parent_tool_use_id: null, message: { id: 'm1', model: 'claude-sonnet-4-6', content: [{ type: 'thinking', thinking: 'Let me run ls.' }, { type: 'text', text: 'Running command.' }, { type: 'tool_use', id: 'tu-1', name: 'Bash', input: { command: 'ls' } }], usage: { input_tokens: 100, output_tokens: 90 } } } },
      // Approval takes 5 seconds, tool execution takes 3 seconds (2600 -> 10600).
      { dir: 'in', at: 2600, frame: { type: 'control_request', request_id: 'perm-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'tu-1', input: { command: 'ls' } } } },
      { dir: 'out', at: 7600, frame: { type: 'control_response', response: { subtype: 'success', request_id: 'perm-1', response: { behavior: 'allow', updatedInput: { command: 'ls' } } } } },
      { dir: 'in', at: 10600, frame: { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'README.md' }] } } },
      // Request 2: message_start at 11200 with ttft_ms: 350 => startedAt = 10850; first text_delta at 11400 => TTFB = 550ms;
      // streams visible text 11400..13400 (2.0s), 120 output - 40 thinking = 80 visible tokens -> 40 tok/s.
      { dir: 'in', at: 11200, frame: { type: 'stream_event', parent_tool_use_id: null, ttft_ms: 350, event: { type: 'message_start', message: { id: 'm2', usage: { output_tokens: 0 } } } } },
      { dir: 'in', at: 11250, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } } },
      { dir: 'in', at: 11300, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Summarize.' } } } },
      { dir: 'in', at: 11380, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } } } },
      { dir: 'in', at: 11400, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Found ' } } } },
      { dir: 'in', at: 13400, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'README.md.' } } } },
      { dir: 'in', at: 13420, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_delta', usage: { output_tokens: 120, output_tokens_details: { thinking_tokens: 40 } } } } },
      { dir: 'in', at: 13430, frame: { type: 'assistant', parent_tool_use_id: null, message: { id: 'm2', model: 'claude-sonnet-4-6', content: [{ type: 'thinking', thinking: 'Summarize.' }, { type: 'text', text: 'Found README.md.' }], usage: { input_tokens: 120, output_tokens: 120 } } } },
      { dir: 'in', at: 13450, frame: { type: 'result', subtype: 'success', is_error: false, duration_ms: 12450, usage: { input_tokens: 220, output_tokens: 210 } } }
    ]

    const { live, replayed } = runAndReplay(() => new ClaudeStream('stage-1', OPTIONS), records)
    const [liveTurn] = turnsOf(live)
    const [replayedTurn] = turnsOf(replayed)
    expect(replayedTurn).toEqual(liveTurn)

    const perf = turnPerformance(liveTurn!)
    expect(perf.requests).toEqual([
      { index: 1, ttfbMs: 650, streamMs: 200, outputTokens: null, tps: null, reportedOutputTokens: 90, tpsUnavailable: 'mixed-with-tools' },
      { index: 2, ttfbMs: 550, streamMs: 2000, outputTokens: 80, tps: 40, reportedOutputTokens: 120 }
    ])
    expect(perf.ttfbMs).toBe(650)
    expect(perf.tps).toBe(40)
    expect(liveTurn?.usage).toEqual({ input: 220, output: 210 })
    // Claude Code sees a tool's input arrive as it arrives, so the request that called one has a writing time
    // of its own: 450ms from its first thought to its last word, tool input included.
    expect(liveTurn?.requests?.[0]?.generationMs).toBe(450)
    // The turn's average counts what it wrote, thinking included: 210 tokens over the 2.6s the two
    // requests spent writing. The 5s spent waiting on an approval and the 3s a tool ran are no writing.
    expect(turnAverageTps(liveTurn!)).toBeCloseTo(80.8, 1)
    expect(turnAverageTps(replayedTurn!)).toBeCloseTo(80.8, 1)
  })

  it('ClaudeStream: takes visible tokens from message_delta as Claude Code sends it, not the snapshot on complete frames', () => {
    // Shapes as Claude Code 2.1 streams them: message_delta's delta carries stop_reason and no type,
    // and each complete assistant frame repeats message_start's usage (output_tokens 3).
    const start = { input_tokens: 2, cache_read_input_tokens: 32978, output_tokens: 3 }
    const driver = new ClaudeStream('stage-1', OPTIONS)
    const records: ChatRecord[] = [
      { dir: 'out', at: 1000, ref: 'ref-1', frame: { type: 'user', message: { role: 'user', content: '读一下 notes.txt' } } },
      { dir: 'in', at: 1600, frame: { type: 'stream_event', parent_tool_use_id: null, ttft_ms: 581, event: { type: 'message_start', message: { id: 'msg-1', usage: start } } } },
      { dir: 'in', at: 1610, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } } },
      { dir: 'in', at: 1900, frame: { type: 'assistant', message: { id: 'msg-1', role: 'assistant', content: [{ type: 'thinking', thinking: '看文件' }], usage: start } } },
      { dir: 'in', at: 2000, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } } } },
      { dir: 'in', at: 2010, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'notes.txt 里' } } } },
      { dir: 'in', at: 2510, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '只有 hello。' } } } },
      { dir: 'in', at: 2520, frame: { type: 'assistant', message: { id: 'msg-1', role: 'assistant', content: [{ type: 'text', text: 'notes.txt 里只有 hello。' }], usage: start } } },
      { dir: 'in', at: 2530, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { ...start, output_tokens: 92, output_tokens_details: { thinking_tokens: 71 } } } } },
      { dir: 'in', at: 2540, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_stop' } } },
      { dir: 'in', at: 2600, frame: { type: 'result', subtype: 'success', is_error: false, duration_ms: 1600, num_turns: 1, result: 'notes.txt 里只有 hello。', usage: { input_tokens: 2, output_tokens: 92 } } }
    ]
    records.forEach((record) => driver.apply(record))
    expect(driver.takeTurnRequests()).toEqual([{
      turn: 'turn:ref-1',
      requests: [{ startedAt: 1019, firstTextAt: 2010, streamEndedAt: 2510, outputTokens: 21, reportedOutputTokens: 92, generationMs: 900 }]
    }])
  })

  it('ClaudeStream: handles missing ttft_ms as TTFB=null, marks redacted_thinking without thinking_tokens as TPS=null, and leaves legacy logs without fabricated metrics', () => {
    const redactedRecords: ChatRecord[] = [
      { dir: 'out', at: 1000, ref: 'r-red', frame: { type: 'user', message: { role: 'user', content: 'encrypted thought' } } },
      { dir: 'in', at: 1050, frame: { type: 'system', subtype: 'init', session_id: 's-red' } },
      // No ttft_ms on message_start + redacted_thinking without output_tokens_details.thinking_tokens
      { dir: 'in', at: 2000, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id: 'm-red', usage: { output_tokens: 0 } } } } },
      { dir: 'in', at: 2100, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'redacted_thinking' } } } },
      { dir: 'in', at: 2200, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Answer ' } } } },
      { dir: 'in', at: 3200, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'done.' } } } },
      { dir: 'in', at: 3210, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_delta', usage: { output_tokens: 100 } } } },
      { dir: 'in', at: 3220, frame: { type: 'assistant', parent_tool_use_id: null, message: { id: 'm-red', model: 'claude-sonnet-4-6', content: [{ type: 'redacted_thinking' }, { type: 'text', text: 'Answer done.' }], usage: { input_tokens: 10, output_tokens: 100 } } } },
      { dir: 'in', at: 3230, frame: { type: 'result', subtype: 'success', is_error: false, duration_ms: 2230, usage: { input_tokens: 10, output_tokens: 100 } } }
    ]
    const { live, replayed } = runAndReplay(() => new ClaudeStream('stage-1', OPTIONS), redactedRecords)
    expect(turnsOf(replayed)).toEqual(turnsOf(live))
    expect(turnPerformance(turnsOf(live)[0]!)).toEqual({
      ttfbMs: null,
      tps: null,
      requests: [{ index: 1, ttfbMs: null, streamMs: 1000, outputTokens: null, tps: null, reportedOutputTokens: 100, tpsUnavailable: 'no-text-tokens' }]
    })

    // Legacy log without stream_event frames
    const legacyRecords: ChatRecord[] = [
      { dir: 'out', at: 1000, ref: 'r-old', frame: { type: 'user', message: { role: 'user', content: 'hello' } } },
      { dir: 'in', at: 1050, frame: { type: 'system', subtype: 'init', session_id: 's-old' } },
      { dir: 'in', at: 3500, frame: { type: 'assistant', parent_tool_use_id: null, message: { id: 'm-old', model: 'claude-sonnet-4-6', content: [{ type: 'text', text: 'Hi!' }], usage: { input_tokens: 10, output_tokens: 5 } } } },
      { dir: 'in', at: 3520, frame: { type: 'result', subtype: 'success', is_error: false, duration_ms: 2520, usage: { input_tokens: 10, output_tokens: 5 } } }
    ]
    const legacyDriver = new ClaudeStream('stage-1', OPTIONS)
    for (const record of legacyRecords) legacyDriver.apply(record)
    const [legacyTurn] = turnsOf(legacyDriver)
    expect(legacyTurn?.requests).toBeUndefined()
    expect(turnPerformance(legacyTurn!)).toEqual({ ttfbMs: null, tps: null, requests: [] })
  })

  it('CodexAppServer: excludes requestUserInput tool tokens and user wait, leaves TTFB null, subtracts reasoningOutputTokens, and restores from ChatLog', () => {
    const records: ChatRecord[] = [
      { dir: 'out', at: 10, frame: { id: 'codex-init', method: 'initialize', params: {} } },
      { dir: 'in', at: 20, frame: { id: 'codex-init', result: {} } },
      { dir: 'out', at: 30, frame: { id: 'codex-thread', method: 'thread/start', params: {} } },
      { dir: 'in', at: 40, frame: { id: 'codex-thread', result: { thread: { id: 'th-1' }, model: 'gpt-5.4' } } },
      { dir: 'out', at: 1000, ref: 'r1', frame: { id: 'codex-turn-1', method: 'turn/start', params: { threadId: 'th-1', input: [{ type: 'text', text: 'ask then answer' }] } } },
      { dir: 'in', at: 1020, frame: { method: 'turn/started', params: { threadId: 'th-1', turn: { id: 't-1', status: 'inProgress' } } } },
      // Retry before streaming must NOT fabricate a 4600ms TTFB.
      { dir: 'in', at: 1200, frame: { method: 'error', params: { threadId: 'th-1', turnId: 't-1', willRetry: true, error: { message: 'rate limited' } } } },
      // Request 1: streams visible text 5200..5400, then emits item/tool/requestUserInput (even if tokenUsage arrives before requestUserInput!).
      { dir: 'in', at: 5180, frame: { method: 'item/started', params: { threadId: 'th-1', turnId: 't-1', item: { id: 'msg-q', type: 'agentMessage', text: '' } } } },
      { dir: 'in', at: 5200, frame: { method: 'item/agentMessage/delta', params: { threadId: 'th-1', turnId: 't-1', itemId: 'msg-q', delta: 'One quick ' } } },
      { dir: 'in', at: 5400, frame: { method: 'item/agentMessage/delta', params: { threadId: 'th-1', turnId: 't-1', itemId: 'msg-q', delta: 'question:' } } },
      { dir: 'in', at: 5410, frame: { method: 'item/completed', params: { threadId: 'th-1', turnId: 't-1', item: { id: 'msg-q', type: 'agentMessage', text: 'One quick question:' } } } },
      { dir: 'in', at: 5420, frame: { method: 'thread/tokenUsage/updated', params: { threadId: 'th-1', turnId: 't-1', tokenUsage: { total: { inputTokens: 100, cachedInputTokens: 0, outputTokens: 100, reasoningOutputTokens: 0, totalTokens: 200 }, last: { inputTokens: 100, cachedInputTokens: 0, outputTokens: 100, reasoningOutputTokens: 0, totalTokens: 200 } } } } },
      { dir: 'in', at: 5430, frame: { id: 'srv-q1', method: 'item/tool/requestUserInput', params: { threadId: 'th-1', turnId: 't-1', questions: [{ id: 'q1', header: 'Env', question: 'Which env?', options: [{ label: 'prod' }] }] } } },
      // User takes 5 seconds to answer (5430 -> 10430).
      { dir: 'out', at: 10430, frame: { id: 'srv-q1', result: { answers: { q1: { answers: ['prod'] } } } } },
      // Request 2 runs a tool without streaming any text.
      { dir: 'in', at: 10500, frame: { method: 'item/started', params: { threadId: 'th-1', turnId: 't-1', item: { id: 'exec-1', type: 'commandExecution', command: 'pwd', status: 'inProgress' } } } },
      { dir: 'in', at: 10550, frame: { method: 'thread/tokenUsage/updated', params: { threadId: 'th-1', turnId: 't-1', tokenUsage: { total: { inputTokens: 150, outputTokens: 120, reasoningOutputTokens: 0, totalTokens: 270 }, last: { inputTokens: 50, outputTokens: 20, reasoningOutputTokens: 0, totalTokens: 70 } } } } },
      { dir: 'in', at: 10600, frame: { method: 'item/completed', params: { threadId: 'th-1', turnId: 't-1', item: { id: 'exec-1', type: 'commandExecution', command: 'pwd', status: 'completed', exitCode: 0 } } } },
      // Request 3 streams 60 visible tokens in one second after subtracting reasoning tokens.
      { dir: 'in', at: 10700, frame: { method: 'item/started', params: { threadId: 'th-1', turnId: 't-1', item: { id: 'rs-1', type: 'reasoning', summary: [] } } } },
      { dir: 'in', at: 10850, frame: { method: 'item/completed', params: { threadId: 'th-1', turnId: 't-1', item: { id: 'rs-1', type: 'reasoning', summary: ['Thinking...'] } } } },
      { dir: 'in', at: 10880, frame: { method: 'item/started', params: { threadId: 'th-1', turnId: 't-1', item: { id: 'msg-2', type: 'agentMessage', text: '' } } } },
      { dir: 'in', at: 10900, frame: { method: 'item/agentMessage/delta', params: { threadId: 'th-1', turnId: 't-1', itemId: 'msg-2', delta: 'Deploying to ' } } },
      { dir: 'in', at: 11900, frame: { method: 'item/agentMessage/delta', params: { threadId: 'th-1', turnId: 't-1', itemId: 'msg-2', delta: 'prod!' } } },
      { dir: 'in', at: 11920, frame: { method: 'item/completed', params: { threadId: 'th-1', turnId: 't-1', item: { id: 'msg-2', type: 'agentMessage', text: 'Deploying to prod!' } } } },
      { dir: 'in', at: 11930, frame: { method: 'thread/tokenUsage/updated', params: { threadId: 'th-1', turnId: 't-1', tokenUsage: { total: { inputTokens: 270, cachedInputTokens: 0, outputTokens: 210, reasoningOutputTokens: 30, totalTokens: 480 }, last: { inputTokens: 120, cachedInputTokens: 0, outputTokens: 90, reasoningOutputTokens: 30, totalTokens: 210 } } } } },
      { dir: 'in', at: 11950, frame: { method: 'turn/completed', params: { threadId: 'th-1', turn: { id: 't-1', status: 'completed', error: null } } } }
    ]

    const { live, replayed } = runAndReplay(() => new CodexAppServer('stage-1', OPTIONS), records)
    const [liveTurn] = turnsOf(live)
    const [replayedTurn] = turnsOf(replayed)
    expect(replayedTurn).toEqual(liveTurn)

    const perf = turnPerformance(liveTurn!)
    expect(perf.requests).toEqual([
      { index: 1, ttfbMs: null, streamMs: 200, outputTokens: null, tps: null, reportedOutputTokens: 100, tpsUnavailable: 'mixed-with-tools' },
      { index: 2, ttfbMs: null, streamMs: null, outputTokens: null, tps: null, reportedOutputTokens: 20, tpsUnavailable: 'tool-only' },
      { index: 3, ttfbMs: null, streamMs: 1000, outputTokens: 60, tps: 60, reportedOutputTokens: 90 }
    ])
    expect(perf.ttfbMs).toBeNull()
    expect(perf.tps).toBe(60)
    expect(perf.tpsCoverage).toEqual({ measured: 1, total: 3 })
    // Only the request that thought and wrote text counts: 90 output tokens, 30 of them reasoning, over the
    // 1200ms from its first thought to its last word. The two that called a tool have no writing time to
    // divide that by, and no event told when a tool's input was being written.
    expect(turnAverageTps(liveTurn!)).toBe(75)
  })

  it('PiRpc: tracks per-message streaming TPS with reasoning subtraction, keeps TTFB null without request-send events, and handles single-chunk TPS=null', () => {
    const records: ChatRecord[] = [
      { dir: 'out', at: 1, frame: { id: 'pi-state', type: 'get_state' } },
      { dir: 'in', at: 2, frame: { id: 'pi-state', type: 'response', command: 'get_state', success: true, data: { sessionId: 'pi-s1', model: { provider: 'openai', id: 'gpt-5', name: 'GPT-5', reasoning: true }, thinkingLevel: 'medium' } } },
      { dir: 'out', at: 3, frame: { id: 'pi-models', type: 'get_available_models' } },
      { dir: 'in', at: 4, frame: { id: 'pi-models', type: 'response', command: 'get_available_models', success: true, data: { models: [{ provider: 'openai', id: 'gpt-5', name: 'GPT-5', reasoning: true }] } } },
      { dir: 'out', at: 5, frame: { id: 'pi-commands', type: 'get_commands' } },
      { dir: 'in', at: 6, frame: { id: 'pi-commands', type: 'response', command: 'get_commands', success: true, data: { commands: [] } } },
      // Turn 1: multi-chunk streamed reply (500ms stream, 50 output - 10 reasoning = 40 visible tokens -> 80 tok/s).
      { dir: 'out', at: 1000, ref: 'p1', frame: { id: 'pi-prompt-1', type: 'prompt', message: 'hi' } },
      { dir: 'in', at: 1010, frame: { type: 'agent_start' } },
      { dir: 'in', at: 1020, frame: { type: 'turn_start' } },
      { dir: 'in', at: 1100, frame: { type: 'message_start', message: { role: 'assistant', content: [] } } },
      { dir: 'in', at: 1200, frame: { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'hmm' }, message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }] } } },
      { dir: 'in', at: 1400, frame: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Hello ' }, message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Hello ' }] } } },
      { dir: 'in', at: 1900, frame: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'world!' }, message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Hello world!' }] } } },
      { dir: 'in', at: 1910, frame: { type: 'message_end', message: { role: 'assistant', provider: 'openai', model: 'gpt-5', stopReason: 'stop', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Hello world!' }], usage: { input: 30, output: 50, reasoning: 10, cacheRead: 0, cacheWrite: 0 } } } },
      { dir: 'in', at: 1920, frame: { type: 'agent_end' } },
      { dir: 'in', at: 1925, frame: { type: 'agent_settled', aborted: false } },
      // Turn 2: single-chunk text response (streamEndedAt === firstTextAt -> streamMs = null -> TPS = null).
      { dir: 'out', at: 3000, ref: 'p2', frame: { id: 'pi-prompt-2', type: 'prompt', message: 'one word' } },
      { dir: 'in', at: 3010, frame: { type: 'agent_start' } },
      { dir: 'in', at: 3020, frame: { type: 'turn_start' } },
      { dir: 'in', at: 3100, frame: { type: 'message_start', message: { role: 'assistant', content: [] } } },
      { dir: 'in', at: 3300, frame: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Yes.' }, message: { role: 'assistant', content: [{ type: 'text', text: 'Yes.' }] } } },
      { dir: 'in', at: 3310, frame: { type: 'message_end', message: { role: 'assistant', provider: 'openai', model: 'gpt-5', stopReason: 'stop', content: [{ type: 'text', text: 'Yes.' }], usage: { input: 35, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0 } } } },
      { dir: 'in', at: 3320, frame: { type: 'agent_end' } },
      { dir: 'in', at: 3325, frame: { type: 'agent_settled', aborted: false } }
    ]

    const { live, replayed } = runAndReplay(() => new PiRpc('stage-1', OPTIONS), records)
    const liveTurns = turnsOf(live)
    expect(turnsOf(replayed)).toEqual(liveTurns)

    expect(turnPerformance(liveTurns[0]!)).toEqual({
      ttfbMs: null,
      tps: 80,
      requests: [{ index: 1, ttfbMs: null, streamMs: 500, outputTokens: 40, tps: 80, reportedOutputTokens: 50 }]
    })
    expect(turnPerformance(liveTurns[1]!)).toEqual({
      ttfbMs: null,
      tps: null,
      requests: [{ index: 1, ttfbMs: null, streamMs: null, outputTokens: 2, tps: null, reportedOutputTokens: 2, tpsUnavailable: 'no-stream-duration' }]
    })
    // The turn that thought and wrote counts the thought as output: 50 tokens, 10 of them reasoning, over
    // the 700ms from its first thought to its last word. Pi sees a tool's input arrive, so a turn that called
    // one is measured on what it wrote all the same.
    expect(turnAverageTps(liveTurns[0]!)).toBeCloseTo(71.4, 1)
    // The turn that wrote in a single instant has no writing time of its own, and a turn's duration is no
    // substitute for one: the time a model took to answer is not all of it writing.
    expect(turnAverageTps(liveTurns[1]!)).toBeNull()
  })

  it('AcpDriver: keeps TTFB null without request-send events, handles missing usage (Cursor/Qoder), unsplit thought tokens (OpenCode), and TRAE multi-request last-call usage', () => {
    const cursorLike: ChatRecord[] = [
      ...acpBootstrap('plain'),
      { dir: 'out', at: 1000, ref: 'a1', frame: { jsonrpc: '2.0', id: 'plain-prompt-1', method: 'session/prompt', params: { sessionId: 'ses-1', prompt: [{ type: 'text', text: 'hi' }] } } },
      { dir: 'in', at: 1450, frame: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi ' } } } } },
      { dir: 'in', at: 1950, frame: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'there!' } } } } },
      { dir: 'in', at: 1960, frame: { jsonrpc: '2.0', id: 'plain-prompt-1', result: { stopReason: 'end_turn' } } },
      { dir: 'out', at: 2000, ref: 'a2', frame: { jsonrpc: '2.0', id: 'plain-prompt-2', method: 'session/prompt', params: { sessionId: 'ses-1', prompt: [{ type: 'text', text: 'credit turn' }] } } },
      { dir: 'in', at: 2300, frame: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Part 1 ' } } } } },
      { dir: 'in', at: 2800, frame: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Part 2' } } } } },
      { dir: 'in', at: 2810, frame: { jsonrpc: '2.0', id: 'plain-prompt-2', result: { stopReason: 'end_turn', usage: { inputTokens: 0, outputTokens: 0, thoughtTokens: 0 } } } }
    ]
    const { live: plainLive, replayed: plainReplayed } = runAndReplay(() => new AcpDriver(plainAcpDialect, 'stage-1', OPTIONS), cursorLike, { statelessLogged: false })
    const plainTurns = turnsOf(plainLive)
    expect(turnsOf(plainReplayed)).toEqual(plainTurns)
    expect(turnPerformance(plainTurns[0]!)).toEqual({ ttfbMs: null, tps: null, requests: [{ index: 1, ttfbMs: null, streamMs: 500, outputTokens: null, tps: null, tpsUnavailable: 'no-text-tokens' }] })
    expect(turnPerformance(plainTurns[1]!)).toEqual({ ttfbMs: null, tps: null, requests: [{ index: 1, ttfbMs: null, streamMs: 500, outputTokens: null, tps: null, reportedOutputTokens: 0, tpsUnavailable: 'no-text-tokens' }] })

    // OpenCode ACP: thinking without separate thoughtTokens yields TPS=null; single-request without thinking computes accurate TPS.
    const openCodeRecords: ChatRecord[] = [
      ...acpBootstrap('opencode'),
      { dir: 'out', at: 1000, ref: 'oc1', frame: { jsonrpc: '2.0', id: 'opencode-prompt-1', method: 'session/prompt', params: { sessionId: 'ses-1', prompt: [{ type: 'text', text: 'think then answer' }] } } },
      { dir: 'in', at: 5400, frame: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking...' } } } } },
      { dir: 'in', at: 5700, frame: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Answer ' } } } } },
      { dir: 'in', at: 6200, frame: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'here.' } } } } },
      { dir: 'in', at: 6210, frame: { jsonrpc: '2.0', id: 'opencode-prompt-1', result: { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 300 } } } }
    ]
    const { live: ocLive } = runAndReplay(() => new AcpDriver(opencodeDialect, 'stage-1', OPTIONS), openCodeRecords, { statelessLogged: false })
    expect(turnPerformance(turnsOf(ocLive)[0]!)).toEqual({
      ttfbMs: null,
      tps: null,
      requests: [{ index: 1, ttfbMs: null, streamMs: 500, outputTokens: null, tps: null, reportedOutputTokens: 300, tpsUnavailable: 'no-text-tokens' }]
    })

    // TRAE ACP: multi-request turn with tool call + last-call token attribution via _meta._trae/tokenUsage.last.
    const traeRecords: ChatRecord[] = [
      ...acpBootstrap('trae'),
      { dir: 'out', at: 1000, ref: 'tr1', frame: { jsonrpc: '2.0', id: 'trae-prompt-1', method: 'session/prompt', params: { sessionId: 'ses-1', prompt: [{ type: 'text', text: 'run cmd and reply' }] } } },
      { dir: 'in', at: 1200, frame: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update: { sessionUpdate: 'tool_call', toolCallId: 'c1', kind: 'execute', status: 'in_progress', rawInput: { command: 'pwd', cwd: '/repo', threadId: 'th1' } } } } },
      { dir: 'in', at: 3200, frame: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update: { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', rawOutput: { exit_code: 0, aggregated_output: '/repo' } } } } },
      { dir: 'in', at: 3500, frame: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Current dir ' } } } } },
      { dir: 'in', at: 4500, frame: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'is /repo.' } } } } },
      { dir: 'in', at: 4510, frame: { jsonrpc: '2.0', id: 'trae-prompt-1', result: { stopReason: 'end_turn', usage: { inputTokens: 80, outputTokens: 70, thoughtTokens: 10 }, _meta: { '_trae/tokenUsage': { last: { outputTokens: 35, thoughtTokens: 5 } } } } } }
    ]
    const { live: trLive, replayed: trReplayed } = runAndReplay(() => new AcpDriver(traeDialect, 'stage-1', OPTIONS), traeRecords, { statelessLogged: false })
    expect(turnsOf(trReplayed)).toEqual(turnsOf(trLive))
    expect(turnPerformance(turnsOf(trLive)[0]!)).toEqual({
      ttfbMs: null,
      tps: 35,
      tpsCoverage: { measured: 1, total: 2 },
      requests: [
        { index: 1, ttfbMs: null, streamMs: null, outputTokens: null, tps: null, tpsUnavailable: 'tool-only' },
        { index: 2, ttfbMs: null, streamMs: 1000, outputTokens: 35, tps: 35, reportedOutputTokens: 40 }
      ]
    })
    // A turn's average counts what it wrote, thought included: 40 tokens over the second the second request
    // spent writing, and the first, which called a tool, recorded no writing time. The 40 is 35 said plus 5
    // thought: ACP reports its last call's output with thinking in it, and a turn is measured the same way.
    expect(turnAverageTps(turnsOf(trLive)[0]!)).toBe(40)
  })

  it('ZCodeAppServer: computes TPS on single-request turns and refuses unsplit cumulative token attribution on multi-request turns', () => {
    const topic = (payload: unknown, toSeq: number) => ({
      method: 'v4/conversation/frame',
      params: { wireVersion: 3, kind: 'complete', topic: 'conversation/sess_1', logicalFrameId: `lf-${toSeq}`, frame: { topic: 'conversation/sess_1', subscriptionId: 's', fromSeq: toSeq - 1, toSeq, payload } }
    })
    const records: ChatRecord[] = [
      { dir: 'out', at: 1, frame: { id: 'zcode-create', method: 'v4/command', params: { commandId: 'c0', type: 'createSession', payload: {} } } },
      { dir: 'in', at: 2, frame: { id: 'zcode-create', result: { status: 'accepted', result: { type: 'createSession', sessionId: 'sess_1' } } } },
      { dir: 'out', at: 3, frame: { id: 'zcode-subscribe', method: 'v4/conversation/subscribe', params: { topic: 'conversation/sess_1' } } },
      { dir: 'out', at: 4, frame: { id: 'zcode-resume', method: 'session/resume', params: { sessionId: 'sess_1' } } },
      { dir: 'in', at: 5, frame: { id: 'zcode-subscribe', result: { ack: { subscriptionId: 's', mode: 'snapshot', logEpoch: 'e1' } } } },
      { dir: 'in', at: 6, frame: topic({ kind: 'snapshot', snapshot: { sessionId: 'sess_1', revision: 1, control: { phase: 'draft' }, config: { provider: 'zai', model: 'glm-5.3', thought: 'disabled', mode: 'build', planEnabled: false }, usage: { contextWindow: null, cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } }, rows: { window: [] } } }, 1) },
      { dir: 'in', at: 7, frame: { id: 'zcode-resume', result: { settings: { model: { available: [{ ref: { providerId: 'zai', modelId: 'glm-5.3' } }], current: { providerId: 'zai', modelId: 'glm-5.3' } } }, slashCommands: [] } } },
      // Turn 1: single-request streamed text (streamMs=1000ms, outputTokens=25 -> TPS=25, TTFB=null).
      { dir: 'out', at: 1000, ref: 'z1', frame: { id: 'zcode-sendText-1', method: 'v4/command', params: { commandId: 'cmd-1', type: 'sendText', payload: { text: 'hello' } } } },
      { dir: 'in', at: 1020, frame: topic({ kind: 'deltas', deltas: [{ op: 'row.appended', row: { rowId: 1, turnId: 't1', kind: 'turnHeader', origin: 'userInput', sourceCommandId: 'cmd-1', state: 'running', startedAt: 1015 } }, { op: 'row.appended', row: { rowId: 2, turnId: 't1', kind: 'assistantText', text: '', state: 'streaming' } }] }, 2) },
      { dir: 'in', at: 1350, frame: topic({ kind: 'deltas', deltas: [{ op: 'row.delta', rowId: 2, append: 'Hello ' }] }, 3) },
      { dir: 'in', at: 2350, frame: topic({ kind: 'deltas', deltas: [{ op: 'row.delta', rowId: 2, append: 'from ZCode!' }] }, 4) },
      { dir: 'in', at: 2370, frame: topic({ kind: 'deltas', deltas: [{ op: 'row.upserted', row: { rowId: 2, turnId: 't1', kind: 'assistantText', text: 'Hello from ZCode!', state: 'complete' } }, { op: 'state.updated', patch: { usage: { cumulative: { inputTokens: 80, outputTokens: 25, cacheReadTokens: 0, cacheWriteTokens: 0 } } } }, { op: 'row.upserted', row: { rowId: 1, turnId: 't1', kind: 'turnHeader', origin: 'userInput', sourceCommandId: 'cmd-1', state: 'completedSuccess', startedAt: 1015, endedAt: 2370, activeMs: 1355, outputTokens: 25 } }] }, 5) },
      // Turn 2: tool request + text request where cumulative usage updates only at the end -> TPS must be null (cannot split cumulative 25 tokens across Request 1 and Request 2!).
      { dir: 'out', at: 3000, ref: 'z2', frame: { id: 'zcode-sendText-2', method: 'v4/command', params: { commandId: 'cmd-2', type: 'sendText', payload: { text: 'run bash and reply' } } } },
      { dir: 'in', at: 3020, frame: topic({ kind: 'deltas', deltas: [{ op: 'row.appended', row: { rowId: 3, turnId: 't2', kind: 'turnHeader', origin: 'userInput', sourceCommandId: 'cmd-2', state: 'running', startedAt: 3015 } }, { op: 'row.appended', row: { rowId: 4, turnId: 't2', kind: 'toolCall', toolCallId: 'tc-1', toolName: 'Bash', status: 'running', input: { command: 'ls' } } }] }, 6) },
      { dir: 'in', at: 3500, frame: topic({ kind: 'deltas', deltas: [{ op: 'row.upserted', row: { rowId: 4, turnId: 't2', kind: 'toolCall', toolCallId: 'tc-1', toolName: 'Bash', status: 'success', input: { command: 'ls' }, output: { text: 'a.ts' } } }, { op: 'row.appended', row: { rowId: 5, turnId: 't2', kind: 'assistantText', text: '', state: 'streaming' } }] }, 7) },
      { dir: 'in', at: 3700, frame: topic({ kind: 'deltas', deltas: [{ op: 'row.delta', rowId: 5, append: 'Found ' }] }, 8) },
      { dir: 'in', at: 4700, frame: topic({ kind: 'deltas', deltas: [{ op: 'row.delta', rowId: 5, append: 'a.ts.' }] }, 9) },
      { dir: 'in', at: 4720, frame: topic({ kind: 'deltas', deltas: [{ op: 'row.upserted', row: { rowId: 5, turnId: 't2', kind: 'assistantText', text: 'Found a.ts.', state: 'complete' } }, { op: 'state.updated', patch: { usage: { cumulative: { inputTokens: 200, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 } } } }, { op: 'row.upserted', row: { rowId: 3, turnId: 't2', kind: 'turnHeader', origin: 'userInput', sourceCommandId: 'cmd-2', state: 'completedSuccess', startedAt: 3015, endedAt: 4720, activeMs: 1705, outputTokens: 25 } }] }, 10) }
    ]

    const { live, replayed } = runAndReplay(() => new ZCodeAppServer('stage-1', OPTIONS), records)
    const liveTurns = turnsOf(live)
    expect(turnsOf(replayed)).toEqual(liveTurns)

    expect(turnPerformance(liveTurns[0]!)).toEqual({
      ttfbMs: null,
      tps: 25,
      requests: [{ index: 1, ttfbMs: null, streamMs: 1000, outputTokens: 25, tps: 25, reportedOutputTokens: 25 }]
    })
    expect(turnPerformance(liveTurns[1]!)).toEqual({
      ttfbMs: null,
      tps: null,
      tpsCoverage: { measured: 0, total: 2 },
      requests: [
        { index: 1, ttfbMs: null, streamMs: null, outputTokens: null, tps: null, tpsUnavailable: 'tool-only' },
        { index: 2, ttfbMs: null, streamMs: 1000, outputTokens: null, tps: null, tpsUnavailable: 'no-text-tokens' }
      ]
    })
    // Only the first turn wrote tokens at all: 25 of them over the 1020ms between its first word and its last.
    // The second called a tool and wrote no text it counted, and no event told when a tool's input was being
    // written, so it has no writing time to divide by and the turn has no average.
    expect(turnAverageTps(liveTurns[0]!)).toBeCloseTo(24.5, 1)
    expect(turnAverageTps(liveTurns[1]!)).toBeNull()
  })

  it('persists and replays partial streamed request metrics when an agent process exits unexpectedly mid-turn across all delta-stripping drivers', () => {
    // 1. ClaudeStream unexpected exit mid-turn
    const claudeExit: ChatRecord[] = [
      { dir: 'out', at: 1000, ref: 'ce1', frame: { type: 'user', message: { role: 'user', content: 'hi' } } },
      { dir: 'in', at: 1050, frame: { type: 'system', subtype: 'init', session_id: 's-exit' } },
      { dir: 'in', at: 1500, frame: { type: 'stream_event', parent_tool_use_id: null, ttft_ms: 420, event: { type: 'message_start', message: { id: 'm-exit', usage: { output_tokens: 0 } } } } },
      { dir: 'in', at: 1600, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } } },
      { dir: 'in', at: 1630, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Part ' } } } },
      { dir: 'in', at: 2630, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'two' } } } },
      { dir: 'in', at: 2640, frame: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_delta', usage: { output_tokens: 40 } } } },
      { dir: 'exit', at: 2700, code: 1, stderr: 'crashed' }
    ]
    const claudeRun = runAndReplay(() => new ClaudeStream('stage-1', OPTIONS), claudeExit)
    expect(turnsOf(claudeRun.replayed)).toEqual(turnsOf(claudeRun.live))
    expect(turnPerformance(turnsOf(claudeRun.replayed)[0]!)).toEqual({
      ttfbMs: 550,
      tps: 40,
      requests: [{ index: 1, ttfbMs: 550, streamMs: 1000, outputTokens: 40, tps: 40, reportedOutputTokens: 40 }]
    })

    // 2. CodexAppServer unexpected exit mid-turn
    const codexExit: ChatRecord[] = [
      { dir: 'out', at: 10, frame: { id: 'codex-init', method: 'initialize', params: {} } },
      { dir: 'in', at: 20, frame: { id: 'codex-init', result: {} } },
      { dir: 'out', at: 30, frame: { id: 'codex-thread', method: 'thread/start', params: {} } },
      { dir: 'in', at: 40, frame: { id: 'codex-thread', result: { thread: { id: 'th-exit' }, model: 'gpt-5.4' } } },
      { dir: 'out', at: 1000, ref: 'cx1', frame: { id: 'codex-turn-1', method: 'turn/start', params: { threadId: 'th-exit', input: [{ type: 'text', text: 'hi' }] } } },
      { dir: 'in', at: 1020, frame: { method: 'turn/started', params: { threadId: 'th-exit', turn: { id: 't-exit', status: 'inProgress' } } } },
      { dir: 'in', at: 1500, frame: { method: 'item/agentMessage/delta', params: { threadId: 'th-exit', turnId: 't-exit', itemId: 'msg-1', delta: 'Hello ' } } },
      { dir: 'in', at: 2500, frame: { method: 'item/agentMessage/delta', params: { threadId: 'th-exit', turnId: 't-exit', itemId: 'msg-1', delta: 'world' } } },
      { dir: 'in', at: 2510, frame: { method: 'thread/tokenUsage/updated', params: { threadId: 'th-exit', turnId: 't-exit', tokenUsage: { total: { inputTokens: 50, cachedInputTokens: 0, outputTokens: 60, reasoningOutputTokens: 0, totalTokens: 110 }, last: { inputTokens: 50, cachedInputTokens: 0, outputTokens: 60, reasoningOutputTokens: 0, totalTokens: 110 } } } } },
      { dir: 'exit', at: 2600, code: 1, stderr: 'crashed' }
    ]
    const codexRun = runAndReplay(() => new CodexAppServer('stage-1', OPTIONS), codexExit)
    expect(turnsOf(codexRun.replayed)).toEqual(turnsOf(codexRun.live))
    expect(turnPerformance(turnsOf(codexRun.replayed)[0]!)).toEqual({
      ttfbMs: null,
      tps: 60,
      requests: [{ index: 1, ttfbMs: null, streamMs: 1000, outputTokens: 60, tps: 60, reportedOutputTokens: 60 }]
    })

    // 3. PiRpc unexpected exit mid-turn
    const piExit: ChatRecord[] = [
      { dir: 'out', at: 1, frame: { id: 'pi-state', type: 'get_state' } },
      { dir: 'in', at: 2, frame: { id: 'pi-state', type: 'response', command: 'get_state', success: true, data: { sessionId: 'pi-exit', model: { provider: 'openai', id: 'gpt-5', name: 'GPT-5', reasoning: true }, thinkingLevel: 'medium' } } },
      { dir: 'out', at: 3, frame: { id: 'pi-models', type: 'get_available_models' } },
      { dir: 'in', at: 4, frame: { id: 'pi-models', type: 'response', command: 'get_available_models', success: true, data: { models: [{ provider: 'openai', id: 'gpt-5', name: 'GPT-5', reasoning: true }] } } },
      { dir: 'out', at: 5, frame: { id: 'pi-commands', type: 'get_commands' } },
      { dir: 'in', at: 6, frame: { id: 'pi-commands', type: 'response', command: 'get_commands', success: true, data: { commands: [] } } },
      { dir: 'out', at: 1000, ref: 'pe1', frame: { id: 'pi-prompt-1', type: 'prompt', message: 'hi' } },
      { dir: 'in', at: 1100, frame: { type: 'message_start', message: { role: 'assistant', content: [] } } },
      { dir: 'in', at: 1400, frame: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Hi ' } } },
      { dir: 'in', at: 1900, frame: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'there' } } },
      { dir: 'exit', at: 2000, code: 1, stderr: 'crashed' }
    ]
    const piRun = runAndReplay(() => new PiRpc('stage-1', OPTIONS), piExit)
    expect(turnsOf(piRun.replayed)).toEqual(turnsOf(piRun.live))
    expect(turnPerformance(turnsOf(piRun.replayed)[0]!)).toEqual({
      ttfbMs: null,
      tps: null,
      requests: [{ index: 1, ttfbMs: null, streamMs: 500, outputTokens: null, tps: null, tpsUnavailable: 'no-text-tokens' }]
    })

    // 4. ZCodeAppServer unexpected exit mid-turn
    const topic = (payload: unknown, toSeq: number) => ({
      method: 'v4/conversation/frame',
      params: { wireVersion: 3, kind: 'complete', topic: 'conversation/sess_e', logicalFrameId: `lf-${toSeq}`, frame: { topic: 'conversation/sess_e', subscriptionId: 's', fromSeq: toSeq - 1, toSeq, payload } }
    })
    const zcodeExit: ChatRecord[] = [
      { dir: 'out', at: 1, frame: { id: 'zcode-create', method: 'v4/command', params: { commandId: 'c0', type: 'createSession', payload: {} } } },
      { dir: 'in', at: 2, frame: { id: 'zcode-create', result: { status: 'accepted', result: { type: 'createSession', sessionId: 'sess_e' } } } },
      { dir: 'out', at: 3, frame: { id: 'zcode-subscribe', method: 'v4/conversation/subscribe', params: { topic: 'conversation/sess_e' } } },
      { dir: 'out', at: 4, frame: { id: 'zcode-resume', method: 'session/resume', params: { sessionId: 'sess_e' } } },
      { dir: 'in', at: 5, frame: { id: 'zcode-subscribe', result: { ack: { subscriptionId: 's', mode: 'snapshot', logEpoch: 'e1' } } } },
      { dir: 'in', at: 6, frame: topic({ kind: 'snapshot', snapshot: { sessionId: 'sess_e', revision: 1, control: { phase: 'draft' }, config: { provider: 'zai', model: 'glm-5.3', thought: 'disabled', mode: 'build', planEnabled: false }, usage: { contextWindow: null, cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } }, rows: { window: [] } } }, 1) },
      { dir: 'in', at: 7, frame: { id: 'zcode-resume', result: { settings: { model: { available: [{ ref: { providerId: 'zai', modelId: 'glm-5.3' } }], current: { providerId: 'zai', modelId: 'glm-5.3' } } }, slashCommands: [] } } },
      { dir: 'out', at: 1000, ref: 'ze1', frame: { id: 'zcode-sendText-1', method: 'v4/command', params: { commandId: 'cmd-e1', type: 'sendText', payload: { text: 'hello' } } } },
      { dir: 'in', at: 1020, frame: topic({ kind: 'deltas', deltas: [{ op: 'row.appended', row: { rowId: 1, turnId: 'te1', kind: 'turnHeader', origin: 'userInput', sourceCommandId: 'cmd-e1', state: 'running', startedAt: 1015 } }, { op: 'row.appended', row: { rowId: 2, turnId: 'te1', kind: 'assistantText', text: '', state: 'streaming' } }] }, 2) },
      { dir: 'in', at: 1350, frame: topic({ kind: 'deltas', deltas: [{ op: 'row.delta', rowId: 2, append: 'Partial ' }] }, 3) },
      { dir: 'in', at: 2350, frame: topic({ kind: 'deltas', deltas: [{ op: 'row.delta', rowId: 2, append: 'reply' }] }, 4) },
      { dir: 'exit', at: 2400, code: 1, stderr: 'crashed' }
    ]
    const zcodeRun = runAndReplay(() => new ZCodeAppServer('stage-1', OPTIONS), zcodeExit)
    expect(turnsOf(zcodeRun.replayed)).toEqual(turnsOf(zcodeRun.live))
    expect(turnPerformance(turnsOf(zcodeRun.replayed)[0]!)).toEqual({
      ttfbMs: null,
      tps: null,
      requests: [{ index: 1, ttfbMs: null, streamMs: 1000, outputTokens: null, tps: null, tpsUnavailable: 'no-text-tokens' }]
    })
  })

  it('handles Codex plan contamination after early tokenUsage, ZCode snapshot turn completion replay, and Pi failed prompt response replay', () => {
    // 1. Codex plan item arriving after tokenUsage contaminates the same request instead of splitting
    const codexPlan: ChatRecord[] = [
      { dir: 'out', at: 10, frame: { id: 'codex-init', method: 'initialize', params: {} } },
      { dir: 'in', at: 20, frame: { id: 'codex-init', result: {} } },
      { dir: 'out', at: 30, frame: { id: 'codex-thread', method: 'thread/start', params: {} } },
      { dir: 'in', at: 40, frame: { id: 'codex-thread', result: { thread: { id: 'th-plan' }, model: 'gpt-5.4' } } },
      { dir: 'out', at: 1000, ref: 'cp1', frame: { id: 'codex-turn-1', method: 'turn/start', params: { threadId: 'th-plan', input: [{ type: 'text', text: 'plan this' }] } } },
      { dir: 'in', at: 1020, frame: { method: 'turn/started', params: { threadId: 'th-plan', turn: { id: 't-plan', status: 'inProgress' } } } },
      { dir: 'in', at: 1200, frame: { method: 'item/agentMessage/delta', params: { threadId: 'th-plan', turnId: 't-plan', itemId: 'msg-p', delta: 'Here is ' } } },
      { dir: 'in', at: 2200, frame: { method: 'item/agentMessage/delta', params: { threadId: 'th-plan', turnId: 't-plan', itemId: 'msg-p', delta: 'my plan:' } } },
      { dir: 'in', at: 2210, frame: { method: 'thread/tokenUsage/updated', params: { threadId: 'th-plan', turnId: 't-plan', tokenUsage: { total: { inputTokens: 80, cachedInputTokens: 0, outputTokens: 30, reasoningOutputTokens: 0, totalTokens: 110 }, last: { inputTokens: 80, cachedInputTokens: 0, outputTokens: 30, reasoningOutputTokens: 0, totalTokens: 110 } } } } },
      { dir: 'in', at: 2220, frame: { method: 'item/started', params: { threadId: 'th-plan', turnId: 't-plan', item: { id: 'pl-1', type: 'plan', text: '' } } } },
      { dir: 'in', at: 2230, frame: { method: 'item/completed', params: { threadId: 'th-plan', turnId: 't-plan', item: { id: 'pl-1', type: 'plan', text: '1. Do X' } } } },
      { dir: 'in', at: 2250, frame: { method: 'turn/completed', params: { threadId: 'th-plan', turn: { id: 't-plan', status: 'completed', error: null } } } }
    ]
    const codexPlanRun = runAndReplay(() => new CodexAppServer('stage-1', OPTIONS), codexPlan)
    expect(turnsOf(codexPlanRun.replayed)).toEqual(turnsOf(codexPlanRun.live))
    expect(turnPerformance(turnsOf(codexPlanRun.live)[0]!)).toEqual({
      ttfbMs: null,
      tps: null,
      requests: [{ index: 1, ttfbMs: null, streamMs: 1000, outputTokens: null, tps: null, reportedOutputTokens: 30, tpsUnavailable: 'mixed-with-tools' }]
    })

    // 2. ZCode turn finished via snapshot preserves requests via ChatLog requests record on replay
    const topic = (payload: unknown, toSeq: number) => ({
      method: 'v4/conversation/frame',
      params: { wireVersion: 3, kind: 'complete', topic: 'conversation/sess_snap', logicalFrameId: `lf-${toSeq}`, frame: { topic: 'conversation/sess_snap', subscriptionId: 's', fromSeq: toSeq - 1, toSeq, payload } }
    })
    const zcodeSnap: ChatRecord[] = [
      { dir: 'out', at: 1, frame: { id: 'zcode-create', method: 'v4/command', params: { commandId: 'c0', type: 'createSession', payload: {} } } },
      { dir: 'in', at: 2, frame: { id: 'zcode-create', result: { status: 'accepted', result: { type: 'createSession', sessionId: 'sess_snap' } } } },
      { dir: 'out', at: 3, frame: { id: 'zcode-subscribe', method: 'v4/conversation/subscribe', params: { topic: 'conversation/sess_snap' } } },
      { dir: 'out', at: 4, frame: { id: 'zcode-resume', method: 'session/resume', params: { sessionId: 'sess_snap' } } },
      { dir: 'in', at: 5, frame: { id: 'zcode-subscribe', result: { ack: { subscriptionId: 's', mode: 'snapshot', logEpoch: 'e1' } } } },
      { dir: 'in', at: 6, frame: topic({ kind: 'snapshot', snapshot: { sessionId: 'sess_snap', revision: 1, control: { phase: 'draft' }, config: { provider: 'zai', model: 'glm-5.3', thought: 'disabled', mode: 'build', planEnabled: false }, usage: { contextWindow: null, cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } }, rows: { window: [] } } }, 1) },
      { dir: 'in', at: 7, frame: { id: 'zcode-resume', result: { settings: { model: { available: [{ ref: { providerId: 'zai', modelId: 'glm-5.3' } }], current: { providerId: 'zai', modelId: 'glm-5.3' } } }, slashCommands: [] } } },
      { dir: 'out', at: 1000, ref: 'zs1', frame: { id: 'zcode-sendText-1', method: 'v4/command', params: { commandId: 'cmd-s1', type: 'sendText', payload: { text: 'hello' } } } },
      { dir: 'in', at: 1020, frame: topic({ kind: 'deltas', deltas: [{ op: 'row.appended', row: { rowId: 1, turnId: 'ts1', kind: 'turnHeader', origin: 'userInput', sourceCommandId: 'cmd-s1', state: 'running', startedAt: 1015 } }, { op: 'row.appended', row: { rowId: 2, turnId: 'ts1', kind: 'assistantText', text: '', state: 'streaming' } }] }, 2) },
      { dir: 'in', at: 1350, frame: topic({ kind: 'deltas', deltas: [{ op: 'row.delta', rowId: 2, append: 'Snap ' }] }, 3) },
      { dir: 'in', at: 2350, frame: topic({ kind: 'deltas', deltas: [{ op: 'row.delta', rowId: 2, append: 'finish!' }] }, 4) },
      { dir: 'in', at: 2370, frame: topic({ kind: 'snapshot', snapshot: { sessionId: 'sess_snap', revision: 5, control: { phase: 'completedSuccess' }, config: { provider: 'zai', model: 'glm-5.3', thought: 'disabled', mode: 'build', planEnabled: false }, usage: { contextWindow: null, cumulative: { inputTokens: 80, outputTokens: 25, cacheReadTokens: 0, cacheWriteTokens: 0 } }, rows: { window: [{ rowId: 1, turnId: 'ts1', kind: 'turnHeader', origin: 'userInput', sourceCommandId: 'cmd-s1', state: 'completedSuccess', startedAt: 1015, endedAt: 2370, activeMs: 1355, outputTokens: 25 }, { rowId: 2, turnId: 'ts1', kind: 'assistantText', text: 'Snap finish!', state: 'complete' }] } } }, 5) }
    ]
    const zcodeSnapRun = runAndReplay(() => new ZCodeAppServer('stage-1', OPTIONS), zcodeSnap)
    expect(turnsOf(zcodeSnapRun.replayed)).toEqual(turnsOf(zcodeSnapRun.live))
    expect(turnPerformance(turnsOf(zcodeSnapRun.replayed)[0]!)).toEqual({
      ttfbMs: null,
      tps: 25,
      requests: [{ index: 1, ttfbMs: null, streamMs: 1000, outputTokens: 25, tps: 25, reportedOutputTokens: 25 }]
    })

    // 3. PiRpc failed prompt response after streamed deltas preserves request metrics on replay
    const piFailedResp: ChatRecord[] = [
      { dir: 'out', at: 1, frame: { id: 'pi-state', type: 'get_state' } },
      { dir: 'in', at: 2, frame: { id: 'pi-state', type: 'response', command: 'get_state', success: true, data: { sessionId: 'pi-f1', model: { provider: 'openai', id: 'gpt-5', name: 'GPT-5', reasoning: true }, thinkingLevel: 'medium' } } },
      { dir: 'out', at: 3, frame: { id: 'pi-models', type: 'get_available_models' } },
      { dir: 'in', at: 4, frame: { id: 'pi-models', type: 'response', command: 'get_available_models', success: true, data: { models: [{ provider: 'openai', id: 'gpt-5', name: 'GPT-5', reasoning: true }] } } },
      { dir: 'out', at: 5, frame: { id: 'pi-commands', type: 'get_commands' } },
      { dir: 'in', at: 6, frame: { id: 'pi-commands', type: 'response', command: 'get_commands', success: true, data: { commands: [] } } },
      { dir: 'out', at: 1000, ref: 'pf1', frame: { id: 'pi-prompt-1', type: 'prompt', message: 'hi' } },
      { dir: 'in', at: 1100, frame: { type: 'message_start', message: { role: 'assistant', content: [] } } },
      { dir: 'in', at: 1300, frame: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Half ' } } },
      { dir: 'in', at: 1800, frame: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'done' } } },
      { dir: 'in', at: 1850, frame: { id: 'pi-prompt-1', type: 'response', command: 'prompt', success: false, error: 'stream failed' } },
      { dir: 'exit', at: 1900, code: 1, stderr: '' }
    ]
    const piFailedRun = runAndReplay(() => new PiRpc('stage-1', OPTIONS), piFailedResp)
    expect(turnsOf(piFailedRun.replayed)).toEqual(turnsOf(piFailedRun.live))
    expect(turnPerformance(turnsOf(piFailedRun.replayed)[0]!)).toEqual({
      ttfbMs: null,
      tps: null,
      requests: [{ index: 1, ttfbMs: null, streamMs: 500, outputTokens: null, tps: null, tpsUnavailable: 'no-text-tokens' }]
    })
  })

  it('ChatHost: writes standalone requests records to ChatLog for normal turns and process exits without mutating wire frames', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'antumi-perf-host-'))
    tempDirs.push(root)
    mkdirSync(path.join(root, 'attachments'))
    const attachments = new AttachmentStore(path.join(root, 'attachments'))
    const daemon = fakeChatDaemon()
    let clock = 1000
    const stage: ChatStage = {
      conversationId: 'conv-host',
      stageId: 'stage-host',
      agent: 'claude',
      options: { cwd: '/repo', extraDirs: [], resume: null }
    }
    const host = new ChatHost(
      daemon,
      root,
      attachments,
      { items: () => {}, delta: () => {}, messages: () => {}, provider: () => {}, activity: () => {}, offset: () => {}, usage: () => {} },
      () => clock
    )
    daemon.deliver = (event) => {
      if (event.event === 'data') host.handleData(event.sessionId, event.offset, event.data)
      if (event.event === 'exit') host.handleExit(event.sessionId, event.exitCode)
    }
    const { sessionId } = await daemon.request('spawnPipe', { command: 'claude', args: [], cwd: '/repo', env: {} })
    await host.open(stage, sessionId, 0, true)
    daemon.reply = () => {}

    // Turn 1: completes normally
    clock = 2000
    await host.send(stage.conversationId, 'first')
    clock = 2500
    daemon.emit(sessionId, { type: 'stream_event', parent_tool_use_id: null, ttft_ms: 300, event: { type: 'message_start', message: { id: 'm1', usage: { output_tokens: 0 } } } })
    clock = 2600
    daemon.emit(sessionId, { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello ' } } })
    clock = 3600
    daemon.emit(sessionId, { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'world!' } } })
    clock = 3610
    daemon.emit(sessionId, { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_delta', usage: { output_tokens: 50, output_tokens_details: { thinking_tokens: 10 } } } })
    clock = 3620
    daemon.emit(sessionId, { type: 'assistant', parent_tool_use_id: null, message: { id: 'm1', model: 'claude-sonnet-4-6', content: [{ type: 'text', text: 'Hello world!' }], usage: { input_tokens: 20, output_tokens: 50 } } })
    clock = 3630
    daemon.emit(sessionId, { type: 'result', subtype: 'success', is_error: false, duration_ms: 1630, usage: { input_tokens: 20, output_tokens: 50 } })

    // Turn 2: interrupted by unexpected process exit after streaming first text
    clock = 5000
    await host.send(stage.conversationId, 'second')
    clock = 5400
    daemon.emit(sessionId, { type: 'stream_event', parent_tool_use_id: null, ttft_ms: 250, event: { type: 'message_start', message: { id: 'm2', usage: { output_tokens: 0 } } } })
    clock = 5500
    daemon.emit(sessionId, { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Partial' } } })
    clock = 5800
    host.handleExit(sessionId, 1)

    const logRecords = ChatLog.of(root, stage.conversationId, stage.stageId).read().records
    const requestRecords = logRecords.filter((r): r is Extract<ChatRecord, { dir: 'requests' }> => r.dir === 'requests')
    expect(requestRecords).toHaveLength(2)
    expect(JSON.stringify(logRecords.filter((r) => r.dir === 'in' || r.dir === 'exit'))).not.toContain('antumiRequests')

    // Fresh ChatHost reading the ended stage from disk reconstructs identical turn.requests
    const restarted = new ChatHost(
      daemon,
      root,
      attachments,
      { items: () => {}, delta: () => {}, messages: () => {}, provider: () => {}, activity: () => {}, offset: () => {}, usage: () => {} }
    )
    const turns = restarted.items({ ...stage, ended: true }).filter((item): item is Extract<ChatItem, { kind: 'turn' }> => item.kind === 'turn')
    expect(turns).toHaveLength(2)
    expect(turnPerformance(turns[0]!)).toEqual({
      ttfbMs: 400,
      tps: 40,
      requests: [{ index: 1, ttfbMs: 400, streamMs: 1000, outputTokens: 40, tps: 40, reportedOutputTokens: 50 }]
    })
    expect(turnPerformance(turns[1]!)).toEqual({
      ttfbMs: 350,
      tps: null,
      requests: [{ index: 1, ttfbMs: 350, streamMs: null, outputTokens: null, tps: null, tpsUnavailable: 'no-stream-duration' }]
    })
  })
})
