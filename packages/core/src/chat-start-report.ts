import os from 'node:os'
import type { AgentKind } from '@antumi/protocol'
import { stripAnsi } from './ansi-text'
import type { LoggedRecord } from './chat-log'

// How many conversations keep the report of their latest failed start, in memory only.
const KEPT = 50
const FRAMES = 40
const FIELD_CHARS = 300
const ARG_CHARS = 200
const HIDDEN = '[redacted]'

// What the chat host saw of a stage when its start failed, taken before the stage is torn down.
export type ChatStartSnapshot = { at: number; stderr: string; records: LoggedRecord[] }

export type ChatStartFailure = {
  at: number
  version: string
  agent: AgentKind
  label: string
  backend: string | null
  cli: { path: string | null; version: string | null } | null
  preferred: { permissionMode?: string; model?: string; effort?: string } | undefined
  reason: string
  message: string
  spawnedAt: number | null
  command: { command: string; args: readonly string[] } | null
  env: Readonly<Record<string, string>> | null
  unsetEnv: readonly string[]
  snapshot: ChatStartSnapshot | null
}

// The latest failed start of each conversation, as plain text for a bug report, redacted when made.
export class ChatStartReports {
  private readonly reports = new Map<string, string>()

  constructor(private readonly home: string = os.homedir()) {}

  record(conversationId: string, failure: ChatStartFailure): void {
    this.reports.delete(conversationId)
    this.reports.set(conversationId, redactReport(startReport(failure), this.home))
    for (const oldest of this.reports.keys()) {
      if (this.reports.size <= KEPT) break
      this.reports.delete(oldest)
    }
  }

  get(conversationId: string): string | null {
    return this.reports.get(conversationId) ?? null
  }

  clear(conversationId: string): void {
    this.reports.delete(conversationId)
  }
}

// The start and the end of what the agent wrote to stderr, joined where they meet.
export function stderrExcerpt(head: string, tail: string, total: number | null): string {
  if (total === null || !head || total <= tail.length) return tail
  const omitted = total - head.length - tail.length
  if (omitted <= 0) return head + tail.slice(head.length + tail.length - total)
  return `${head}\n…(${omitted} chars omitted)…\n${tail}`
}

export function startReport(failure: ChatStartFailure): string {
  const { snapshot } = failure
  const failedAt = snapshot?.at ?? failure.at
  const preferred = failure.preferred ?? {}
  const lines = [
    'Antumi chat start report',
    `Time: ${new Date(failure.at).toISOString()}`,
    `Antumi: ${failure.version}`,
    `OS: ${process.platform} ${process.arch} ${os.release()}`,
    `Agent: ${failure.label} (${failure.agent})`,
    `Backend: ${failure.backend ?? 'default'}`,
    `Agent CLI: ${failure.cli ? `${failure.cli.path ?? 'path unknown'} (version ${failure.cli.version ?? 'unknown'})` : 'not detected'}`,
    `Permission mode: ${preferred.permissionMode ?? 'default'} · Model: ${preferred.model ?? 'default'} · Effort: ${preferred.effort ?? 'default'}`,
    `Proxy set by Antumi: ${proxyOf(failure.env)}`,
    '',
    '## Failure',
    `Reason: ${failure.reason}`,
    `Message: ${failure.message}`,
    `Elapsed since spawn: ${failure.spawnedAt === null ? 'not spawned' : `${failedAt - failure.spawnedAt} ms`}`,
    '',
    '## Launch',
    `Command: ${failure.command ? commandLine(failure.command.command, failure.command.args) : 'not built'}`,
    `Environment set by Antumi (names only): ${failure.env ? Object.keys(failure.env).sort().join(', ') || 'none' : 'unknown'}`,
    `Environment removed: ${failure.unsetEnv.length ? [...failure.unsetEnv].sort().join(', ') : 'none'}`,
    '',
    '## Agent stderr',
    stripAnsi(snapshot?.stderr ?? '').trim() || '(empty)',
    '',
    `## Protocol frames (last ${FRAMES})`,
    ...framesOf(snapshot?.records ?? [], failure.spawnedAt)
  ]
  return `${lines.join('\n')}\n`
}

function proxyOf(env: Readonly<Record<string, string>> | null): string {
  const value = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'].map((key) => env?.[key]).find(Boolean)
  if (!value) return 'none'
  try {
    const url = new URL(value)
    return `${url.protocol}//${url.hostname}${url.port ? `:${url.port}` : ''}`
  } catch {
    return 'set (not a URL)'
  }
}

// What follows `--` is the prompt; a value after a flag named like a secret is hidden too.
function commandLine(command: string, args: readonly string[]): string {
  const end = args.indexOf('--')
  const kept = end === -1 ? args : args.slice(0, end)
  const shown = kept.map((arg, index) => /token|secret|password|api[-_]?key/i.test(kept[index - 1] ?? '') && !arg.startsWith('-') ? HIDDEN : quote(clip(arg, ARG_CHARS)))
  return [quote(command), ...shown, ...(end === -1 ? [] : ['-- [prompt omitted]'])].join(' ')
}

function quote(arg: string): string {
  return /^[\w@%+=:,./~-]+$/.test(arg) ? arg : JSON.stringify(arg)
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…(+${text.length - max} chars)` : text
}

function framesOf(records: readonly LoggedRecord[], spawnedAt: number | null): string[] {
  const frames = records.filter((record) => record.dir === 'in' || record.dir === 'out').slice(-FRAMES)
  if (!frames.length) return ['(none)']
  const from = spawnedAt ?? frames[0]?.at ?? 0
  return frames.map((record) => {
    const at = `+${((record.at - from) / 1000).toFixed(3)}s`
    const arrow = record.dir === 'out' ? '→' : '←'
    const user = record.dir === 'out' && Boolean(record.ref)
    return `${at} ${arrow} ${frameSummary(record.dir === 'in' || record.dir === 'out' ? record.frame : null, user)}`
  })
}

// A frame's id, method and error, its result or params cut short; a user's message is left out.
function frameSummary(frame: unknown, user: boolean): string {
  if (typeof frame !== 'object' || frame === null || Array.isArray(frame)) return clip(JSON.stringify(frame) ?? String(frame), FIELD_CHARS)
  const field = (key: string): unknown => Reflect.get(frame, key)
  const id = field('id')
  const method = field('method')
  const parts = [
    ...(id !== undefined ? [`id=${JSON.stringify(id)}`] : []),
    ...(typeof method === 'string' ? [method] : [])
  ]
  if (user || method === 'session/prompt') return [...parts, '[user message omitted]'].join(' ')
  const known = ['error', 'result', 'params'].filter((key) => field(key) !== undefined)
  if (!known.length && !parts.length) return clip(JSON.stringify(withoutSecrets(frame)), FIELD_CHARS)
  for (const key of known) parts.push(`${key}=${clip(JSON.stringify(withoutSecrets(field(key))), FIELD_CHARS)}`)
  return parts.join(' ')
}

// Environment and header values are never shown: their names say enough.
function withoutSecrets(value: unknown, parent = ''): unknown {
  if (Array.isArray(value)) return value.map((each) => withoutSecrets(each, parent))
  if (typeof value !== 'object' || value === null) return value
  const hideAll = /^(env|headers)$/i.test(parent)
  const named = Reflect.get(value, 'name')
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => {
    if (hideAll && typeof inner === 'string') return [key, HIDDEN]
    if (hideAll && key === 'value' && typeof named === 'string') return [key, HIDDEN]
    if (SECRET_KEY.test(key) && typeof inner === 'string') return [key, HIDDEN]
    return [key, withoutSecrets(inner, key)]
  }))
}

const SECRET_KEY = /^(?:[\w-]*(?:token|secret|password|passwd|api[-_]?key|apikey|credential|authorization|cookie)[\w-]*|client_secret)$/i

// Applied to the whole report: secrets the agent printed and the user's home folder.
export function redactReport(text: string, home: string): string {
  let out = text
  if (home.length > 1) {
    for (const each of new Set([home, home.replace(/\\/g, '/')])) {
      out = out.replace(new RegExp(`${each.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.-])`, 'g'), '~')
    }
  }
  return out
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, HIDDEN)
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9+/_.=~-]+/gi, `$1 ${HIDDEN}`)
    .replace(/(https?:\/\/)[^\s/@"']+:[^\s/@"']+@/gi, `$1${HIDDEN}@`)
    // Query parameters: an OAuth link's code and state are as good as a password while they last.
    .replace(/([?&#](?:[\w-]*(?:token|secret|password|api[-_]?key|apikey)[\w-]*|key|code|state|client_secret|sig|signature)=)[^&\s"'#]+/gi, `$1${HIDDEN}`)
    // key: value, key=value and "key": "value" for names that always hold a secret.
    .replace(/(\b[\w-]*(?:token|secret|password|passwd|api[-_]?key|apikey|credential)[\w-]*["']?\s*[:=]\s*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s&,;}\]]+)/gi, `$1${HIDDEN}`)
    // key, code and state are ordinary words too (a JSON-RPC error's code): hidden only when long and random.
    .replace(/(\b(?:key|code|state)["']?\s*[:=]\s*["']?)([A-Za-z0-9_\-./+=]{16,})/gi, `$1${HIDDEN}`)
    .replace(/\bya29\.[A-Za-z0-9_.-]+/g, HIDDEN)
    .replace(/\b1\/\/[A-Za-z0-9_-]{10,}/g, HIDDEN)
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, HIDDEN)
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abeoprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{30,}|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/g, HIDDEN)
}
