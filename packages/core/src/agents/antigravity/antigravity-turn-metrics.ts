import { existsSync } from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { ChatModelRequest } from '@antumi/protocol'
import type { TurnRequestContext } from '../agent-adapter'
import { openTranscriptDb, transcriptTables } from '../../sqlite-transcripts'
import { protoFieldIter, type ProtoField } from '../../transcript-protobuf'
import { canEnrichRequestOutput } from '../../turn-requests'
import { backendDataDir } from './antigravity-backend'
import { antigravityProviderHome } from './antigravity-provider'

// Covers timer granularity between prompt send and step creation without overlapping prior stages.
const START_TOLERANCE_MS = 50
const END_TOLERANCE_MS = 2000
// Covers small clock/pipe jitter when matching a wire text stream against a single DB step window.
const MATCH_START_TOLERANCE_MS = 200
const MATCH_END_TOLERANCE_MS = 2000
// Only the trailing pure-text generation needs inspection; bounding the tail read keeps SQLite work tiny.
const MAX_RECENT_ROWS = 8
const MAX_PROTO_FIELDS = 4096
const MAX_STEP_PROTO_FIELDS = 256
const MAX_TIMESTAMP_SECONDS = 253_402_300_799
const MAX_TIMESTAMP_NANOS = 999_999_999
const MAX_STEP_INDEX = 0x7fff_ffff
const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [0, 100, 300]

type SingleStepGeneration = {
  stepIndex: number
  responseTokens: number | null
}

export type TurnMetricsReadOptions = {
  retryDelaysMs?: readonly number[]
}

function bytesOf(entry: ProtoField): Uint8Array | null {
  return entry.wire === 2 && entry.value instanceof Uint8Array ? entry.value : null
}

function parseNonNegativeInt(entry: ProtoField, max = Number.MAX_SAFE_INTEGER): number | null {
  return entry.wire === 0 && typeof entry.value === 'number' && Number.isSafeInteger(entry.value) && entry.value >= 0 && entry.value <= max
    ? entry.value
    : null
}

function decodeSinglePackedStepIndex(bytes: Uint8Array): number | null {
  if (bytes.length === 0) return null
  let offset = 0
  let value = 0n
  for (let shift = 0n; shift < 70n && offset < bytes.length; shift += 7n) {
    const byte = bytes[offset++]!
    value |= BigInt(byte & 127) << shift
    if (!(byte & 128)) {
      return offset === bytes.length && value <= BigInt(MAX_STEP_INDEX) ? Number(value) : null
    }
  }
  return null
}

// Strict google.protobuf.Timestamp decoder: rejects negative/overflow varints and wrong wire types.
export function decodeProtoTimestampMs(bytes: Uint8Array | null): number | null {
  if (!bytes) return null
  let seconds: number | null = null
  let nanos: number | null = null
  try {
    for (const entry of protoFieldIter(bytes, 16)) {
      if (entry.field === 1) {
        const value = parseNonNegativeInt(entry, MAX_TIMESTAMP_SECONDS)
        if (value === null) return null
        seconds = value
      } else if (entry.field === 2) {
        const value = parseNonNegativeInt(entry, MAX_TIMESTAMP_NANOS)
        if (value === null) return null
        nanos = value
      }
    }
  } catch {
    return null
  }
  if (seconds === null && nanos === null) return null
  const ms = (seconds ?? 0) * 1000 + (nanos ?? 0) / 1_000_000
  return Number.isFinite(ms) && ms > 0 ? ms : null
}

// Antigravity gen_metadata protobuf fields: 1=chat_model (4=usage {3=output_tokens,
// 9=thinking_tokens, 10=response_tokens}), 2=step_indices (packed or unpacked int32).
// Multi-step generations include tool execution, so only single-step entries can be pure visible text.
function decodeSingleStepGeneration(bytes: Uint8Array): SingleStepGeneration | null {
  let chatBytes: Uint8Array | null = null
  let stepIndex: number | null = null
  for (const each of protoFieldIter(bytes, 256)) {
    if (each.field === 1) {
      chatBytes = bytesOf(each)
      if (!chatBytes) return null
    } else if (each.field === 2) {
      if (stepIndex !== null) return null
      const packed = bytesOf(each)
      stepIndex = each.wire === 0 ? parseNonNegativeInt(each, MAX_STEP_INDEX) : packed ? decodeSinglePackedStepIndex(packed) : null
      if (stepIndex === null) return null
    }
  }
  if (!chatBytes || stepIndex === null) return null

  let usageBytes: Uint8Array | null = null
  for (const each of protoFieldIter(chatBytes, MAX_PROTO_FIELDS)) {
    if (each.field !== 4) continue
    usageBytes = bytesOf(each)
    if (!usageBytes) return { stepIndex, responseTokens: null }
  }
  if (!usageBytes) return { stepIndex, responseTokens: null }

  let out: number | null = null
  let think: number | null = null
  let resp: number | null = null
  for (const each of protoFieldIter(usageBytes, 64)) {
    if (each.field === 3) {
      out = parseNonNegativeInt(each)
      if (out === null) return { stepIndex, responseTokens: null }
    } else if (each.field === 9) {
      think = parseNonNegativeInt(each)
      if (think === null) return { stepIndex, responseTokens: null }
    } else if (each.field === 10) {
      resp = parseNonNegativeInt(each)
      if (resp === null) return { stepIndex, responseTokens: null }
    }
  }
  let responseTokens: number | null = null
  if (resp !== null) {
    if (resp > 0 && (out === null || resp <= out)) responseTokens = resp
  } else if (out !== null && think !== null && out > think) {
    responseTokens = out - think
  }
  return { stepIndex, responseTokens }
}

function inspectStep(
  stepStmt: ReturnType<DatabaseSync['prepare']>,
  stepIndex: number
): { createdMs: number | null; finishedMs: number | null; hasVisibleText: boolean; hasToolCall: boolean } {
  const row = stepStmt.get(stepIndex)
  if (!row || typeof row !== 'object') return { createdMs: null, finishedMs: null, hasVisibleText: false, hasToolCall: false }

  let createdMs: number | null = null
  let finishedMs: number | null = null
  const meta = 'metadata' in row && row.metadata instanceof Uint8Array ? row.metadata : null
  if (meta) {
    let createdBytes: Uint8Array | null = null
    let fin7Bytes: Uint8Array | null = null
    let fin8Bytes: Uint8Array | null = null
    try {
      let valid = true
      for (const entry of protoFieldIter(meta, MAX_STEP_PROTO_FIELDS)) {
        if (entry.field !== 1 && entry.field !== 7 && entry.field !== 8) continue
        const bytes = bytesOf(entry)
        if (!bytes) { valid = false; break }
        if (entry.field === 1) createdBytes = bytes
        else if (entry.field === 7) fin7Bytes = bytes
        else fin8Bytes = bytes
      }
      if (valid) {
        createdMs = decodeProtoTimestampMs(createdBytes)
        finishedMs = decodeProtoTimestampMs(fin7Bytes) ?? decodeProtoTimestampMs(fin8Bytes) ?? createdMs
      }
    } catch { /* Leave timestamps null on malformed metadata. */ }
  }

  let hasVisibleText = false
  let hasToolCall = false
  const payload = 'step_payload' in row && row.step_payload instanceof Uint8Array ? row.step_payload : null
  if (payload) {
    try {
      let plannerBytes: Uint8Array | null = null
      for (const entry of protoFieldIter(payload, MAX_STEP_PROTO_FIELDS)) {
        if (entry.field !== 20) continue
        plannerBytes = bytesOf(entry)
        if (!plannerBytes) break
      }
      if (plannerBytes) {
        let responseBytes: Uint8Array | null = null
        let valid = true
        for (const entry of protoFieldIter(plannerBytes, MAX_STEP_PROTO_FIELDS)) {
          if (entry.field === 7) hasToolCall = true
          else if (entry.field === 1) {
            responseBytes = bytesOf(entry)
            if (!responseBytes) { valid = false; break }
          }
        }
        hasVisibleText = valid && responseBytes !== null && Buffer.from(responseBytes).toString('utf8').trim().length > 0
      }
    } catch { /* Treat malformed payload as non-pure so tokens stay null. */ }
  }

  return { createdMs, finishedMs, hasVisibleText, hasToolCall }
}

function isSqliteBusy(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  if ('errcode' in error && (error.errcode === 5 || error.errcode === 6)) return true
  const message = 'message' in error && typeof error.message === 'string' ? error.message : ''
  return /database is (?:locked|busy)|SQLITE_(?:BUSY|LOCKED)/i.test(message)
}

function sleepUnref(ms: number): Promise<void> {
  if (ms <= 0) return new Promise((resolve) => setImmediate(resolve))
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref()
  })
}

export function antigravitySessionDbFile(context: Pick<TurnRequestContext, 'sessionsRoot' | 'conversationId' | 'backend' | 'accountHome' | 'route' | 'providerSessionId'>): string {
  const dataDir = context.route
    ? backendDataDir('agy-cli', antigravityProviderHome(context.sessionsRoot, context.conversationId, context.route))
    : backendDataDir(context.backend === 'agy-cli' ? 'agy-cli' : 'managed-acp', context.accountHome)
  return path.join(dataDir, 'conversations', `${context.providerSessionId}.db`)
}

type ProbeOutcome =
  | { status: 'retry' }
  | { status: 'done'; requests: ChatModelRequest[] | null }

function probeLastRequest(
  dbFile: string,
  context: TurnRequestContext,
  last: ChatModelRequest & { firstTextAt: number; streamEndedAt: number; outputTokens: null }
): ProbeOutcome {
  if (!existsSync(dbFile)) return { status: 'retry' }
  const minStart = context.turnStartedAt! - START_TOLERANCE_MS
  const maxEnd = context.turnEndedAt + END_TOLERANCE_MS
  let db: DatabaseSync
  try {
    // busy_timeout=0 avoids blocking core's event loop; async retries handle transient contention.
    db = openTranscriptDb(dbFile, 0)
  } catch (error) {
    return isSqliteBusy(error) ? { status: 'retry' } : { status: 'done', requests: null }
  }
  try {
    const tables = transcriptTables(db)
    if (!tables.has('gen_metadata') || !tables.has('steps')) return { status: 'done', requests: null }
    const stepStmt = db.prepare('SELECT metadata, step_payload FROM steps WHERE idx = ?')
    for (const row of db.prepare('SELECT data FROM gen_metadata ORDER BY idx DESC LIMIT ?').iterate(MAX_RECENT_ROWS)) {
      if (!(row.data instanceof Uint8Array)) continue
      let gen: SingleStepGeneration | null
      try { gen = decodeSingleStepGeneration(row.data) } catch { continue }
      if (!gen) continue
      const step = inspectStep(stepStmt, gen.stepIndex)
      if (step.createdMs === null) continue
      if (step.createdMs > maxEnd) continue
      if (step.createdMs < minStart) break
      const finishedMs = step.finishedMs ?? step.createdMs
      const covers = last.firstTextAt >= step.createdMs - MATCH_START_TOLERANCE_MS
        && last.firstTextAt <= finishedMs + MATCH_START_TOLERANCE_MS
        && last.streamEndedAt <= finishedMs + MATCH_END_TOLERANCE_MS
      if (!covers || !step.hasVisibleText) continue
      if (step.hasToolCall) return { status: 'done', requests: null }
      if (gen.responseTokens === null) return { status: 'retry' }
      const { tpsUnavailable: _removed, ...rest } = last
      const updated = [...context.requests]
      updated[updated.length - 1] = { ...rest, outputTokens: gen.responseTokens }
      return { status: 'done', requests: updated }
    }
    return { status: 'retry' }
  } catch (error) {
    return isSqliteBusy(error) ? { status: 'retry' } : { status: 'done', requests: null }
  } finally {
    db.close()
  }
}

// Enriches the trailing pure visible-text request of an Antigravity turn from its local SQLite
// gen_metadata table while preserving every driver-observed timestamp and existing token count.
export async function readAntigravityTurnRequests(
  context: TurnRequestContext,
  options: TurnMetricsReadOptions = {}
): Promise<ChatModelRequest[] | null> {
  if (context.turnStartedAt === null || !/^[\w-]+$/.test(context.providerSessionId)) return null
  const last = context.requests.at(-1)
  if (!canEnrichRequestOutput(last)) return null
  const dbFile = antigravitySessionDbFile(context)
  const delays = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS
  for (const delay of delays) {
    await sleepUnref(delay)
    const outcome = probeLastRequest(dbFile, context, last)
    if (outcome.status === 'done') return outcome.requests
  }
  return null
}
