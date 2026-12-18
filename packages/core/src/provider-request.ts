import { randomUUID } from 'node:crypto'
import type { GeminiAuth, ProviderEndpoint } from '@antumi/protocol'
import { fetchWithAgentProxy } from './agent-proxy'

// One request to a model provider, as an agent would send it over that wire: what testing a
// provider and the small jobs run on it (titles, translations) share. A non-2xx answer, a redirect,
// a timeout or an unreachable address comes back as a failure with what the endpoint said, never
// with the key in it.

// headers: the provider's own (ModelProvider.headers), under the ones the wire needs.
export type ProviderCall = { endpoint: ProviderEndpoint; apiKey: string; model: string; headers?: Readonly<Record<string, string>> }
export type AskProviderOptions = {
  maxTokens?: number
  timeoutMs?: number
  fetchImpl?: typeof fetch
  // Drops the request early, as the deadline would.
  signal?: AbortSignal
  // Notifies callers (such as a multi-endpoint probe) when a gateway required a temporary routing
  // session header, so subsequent requests in the same probe can send it up front.
  onSessionHeader?: (name: string, value: string) => void
}
export type ProviderReply =
  | { ok: true; text: string; usage: { input: number; output: number } | null; status: number; latencyMs: number }
  | { ok: false; status: number | null; message: string; latencyMs: number }

const MESSAGE_LIMIT = 300
const OPENCODE_SESSION_HEADER = 'x-opencode-session'
const MISSING_OPENCODE_SESSION = /x-opencode-session|MissingSessionID/i
export const CLAUDE_1M_CONTEXT = 1_000_000
const CLAUDE_1M_SUFFIX = /(?:\s*\[1m\])+$/i

// Claude Code uses this suffix to select a context window and strips it before /v1/messages.
export function parseClaudeModelId(model: string): { id: string; oneMillion: boolean } {
  const value = model.trim()
  if (!CLAUDE_1M_SUFFIX.test(value)) return { id: value, oneMillion: false }
  const base = value.replace(CLAUDE_1M_SUFFIX, '').trim()
  return base ? { id: base, oneMillion: true } : { id: value, oneMillion: false }
}

// Agents add the version segment themselves; one already on the address would go twice.
export function trimmed(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '')
}

// Where an Anthropic client is pointed: it adds /v1/messages itself.
export function anthropicBaseUrl(baseUrl: string): string {
  return trimmed(baseUrl).replace(/\/v1(\/messages)?$/, '')
}

export function anthropicMessagesUrl(baseUrl: string): string {
  return `${anthropicBaseUrl(baseUrl)}/v1/messages`
}

type Built = { url: string; headers: Record<string, string>; body: unknown }

// The provider's headers under the ones a request needs: one the request sets, in any case, is
// the request's alone.
export function withProviderHeaders(own: Readonly<Record<string, string>>, needed: Readonly<Record<string, string>>): Record<string, string> {
  const taken = new Set(Object.keys(needed).map((name) => name.toLowerCase()))
  return { ...Object.fromEntries(Object.entries(own).filter(([name]) => !taken.has(name.toLowerCase()))), ...needed }
}

// Where a Gemini client is pointed: its SDK appends /v1beta/models/... itself.
export function geminiBaseUrl(baseUrl: string): string {
  return trimmed(baseUrl).replace(/\/v1(?:beta)?(?:\/models)?$/, '')
}

export function geminiApiBase(baseUrl: string): string {
  const base = trimmed(baseUrl).replace(/\/models$/, '')
  return /\/v1(?:beta)?$/.test(base) ? base : `${base}/v1beta`
}

export function geminiRequestHeaders(own: Readonly<Record<string, string>>, apiKey: string, auth: GeminiAuth = 'api_key'): Record<string, string> {
  // Older providers may have set this header explicitly. Only Gemini owns it.
  const headers = Object.fromEntries(Object.entries(own).filter(([name]) => name.toLowerCase() !== 'x-goog-api-key'))
  return withProviderHeaders(headers, auth === 'auth_token' ? { authorization: `Bearer ${apiKey}` } : { 'x-goog-api-key': apiKey })
}

export function geminiModelPath(model: string): string {
  return model.replace(/^models\//, '').split('/').map(encodeURIComponent).join('/')
}

function build({ endpoint, apiKey, model, headers: own = {} }: ProviderCall, prompt: string, maxTokens: number): Built {
  const json = { 'content-type': 'application/json' }
  if (endpoint.wire === 'gemini') {
    return {
      url: `${geminiApiBase(endpoint.baseUrl)}/models/${geminiModelPath(model)}:generateContent`,
      headers: withProviderHeaders(geminiRequestHeaders(own, apiKey, endpoint.gemini?.auth), json),
      body: {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: maxTokens }
      }
    }
  }
  if (endpoint.wire === 'anthropic') {
    const auth: Record<string, string> = endpoint.anthropic?.auth === 'api_key' ? { 'x-api-key': apiKey } : { authorization: `Bearer ${apiKey}` }
    return {
      url: anthropicMessagesUrl(endpoint.baseUrl),
      headers: withProviderHeaders(own, { ...json, ...auth, 'anthropic-version': '2023-06-01' }),
      body: { model: parseClaudeModelId(model).id, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] }
    }
  }
  const headers = withProviderHeaders(own, { ...json, authorization: `Bearer ${apiKey}` })
  return endpoint.wire === 'openai-responses'
    ? { url: `${trimmed(endpoint.baseUrl)}/responses`, headers, body: { model, input: prompt, max_output_tokens: maxTokens, store: false } }
    : { url: `${trimmed(endpoint.baseUrl)}/chat/completions`, headers, body: { model, messages: [{ role: 'user', content: prompt }], max_tokens: maxTokens } }
}

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : null
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

function replyText(wire: ProviderEndpoint['wire'], body: Record<string, unknown>): string {
  if (wire === 'gemini') {
    const parts = list(record(record(list(body.candidates)[0])?.content)?.parts).map(record).filter((part): part is Record<string, unknown> => part !== null)
    const visible = parts.filter((part) => part.thought !== true)
    return visible.map((part) => part.text).filter((text): text is string => typeof text === 'string').join('')
  }
  if (wire === 'anthropic') return list(body.content).map((part) => record(part)?.text).filter((text) => typeof text === 'string').join('')
  if (wire === 'openai-chat') {
    const content = record(record(list(body.choices)[0])?.message)?.content
    return typeof content === 'string' ? content : ''
  }
  if (typeof body.output_text === 'string') return body.output_text
  return list(body.output).flatMap((item) => list(record(item)?.content)).map((part) => record(part)?.text).filter((text) => typeof text === 'string').join('')
}

function replyUsage(wire: ProviderEndpoint['wire'], body: Record<string, unknown>): { input: number; output: number } | null {
  const usage = record(wire === 'gemini' ? body.usageMetadata : body.usage)
  if (!usage) return null
  if (wire === 'gemini') return { input: count(usage.promptTokenCount), output: count(usage.candidatesTokenCount) + count(usage.thoughtsTokenCount) }
  return wire === 'openai-chat'
    ? { input: count(usage.prompt_tokens), output: count(usage.completion_tokens) }
    : { input: count(usage.input_tokens), output: count(usage.output_tokens) }
}

// What a failed answer says, as its error object puts it where it has one; shortened, and with the
// key cut out in case the endpoint echoed it.
export function failureText(text: string, apiKey: string): string {
  let said = text.trim()
  try {
    const parsed = record(JSON.parse(said))
    const error = parsed?.error
    const message = typeof error === 'string' ? error : record(error)?.message ?? parsed?.message
    if (typeof message === 'string' && message.trim()) said = message.trim()
  } catch {
    // Not JSON: the text as it came.
  }
  const redacted = apiKey ? said.split(apiKey).join('***') : said
  return redacted.length > MESSAGE_LIMIT ? `${redacted.slice(0, MESSAGE_LIMIT)}…` : redacted
}

const hasHeader = (headers: Readonly<Record<string, string>>, target: string) =>
  Object.keys(headers).some((name) => name.toLowerCase() === target.toLowerCase())

// Gateways such as OpenCode Go reject inference requests without a routing session header; retry
// once with an ephemeral id only when the caller has not already supplied one.
const needsOpenCodeSession = (status: number, text: string, headers: Readonly<Record<string, string>>) =>
  status === 400 && !hasHeader(headers, OPENCODE_SESSION_HEADER) && MISSING_OPENCODE_SESSION.test(text)

export async function askProvider(call: ProviderCall, prompt: string, { maxTokens = 16, timeoutMs = 30_000, fetchImpl, signal: cancel, onSessionHeader }: AskProviderOptions = {}): Promise<ProviderReply> {
  const { url, headers, body } = build(call, prompt, maxTokens)
  const payload = JSON.stringify(body)
  const started = Date.now()
  const elapsed = () => Date.now() - started
  // One deadline shared across the initial attempt and any session-header retry.
  const deadline = AbortSignal.timeout(Math.max(0, Math.trunc(timeoutMs)))
  const signal = cancel ? AbortSignal.any([deadline, cancel]) : deadline
  const run = fetchImpl
    ? (input: string, init: { method: string; headers: Record<string, string>; body: string; redirect: 'error'; signal: AbortSignal }) => fetchImpl(input, init)
    : call.endpoint.wire === 'gemini' && call.endpoint.gemini?.proxy !== 'direct'
      ? (input: string, init: { method: string; headers: Record<string, string>; body: string; redirect: 'error'; signal: AbortSignal }) => fetchWithAgentProxy('antigravity', input, init)
      : (input: string, init: { method: string; headers: Record<string, string>; body: string; redirect: 'error'; signal: AbortSignal }) => fetch(input, init)

  const send = async (requestHeaders: Record<string, string>): Promise<{ response: Awaited<ReturnType<typeof run>>; text: string } | ProviderReply> => {
    try {
      if (signal.aborted) throw signal.reason
      const response = await run(url, { method: 'POST', headers: requestHeaders, body: payload, redirect: 'error', signal })
      const text = await response.text().catch(() => '')
      return { response, text }
    } catch (error) {
      const timedOut = signal.aborted || (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
      const reason = cancel?.aborted ? '请求已取消' : timedOut ? `${Math.round(timeoutMs / 1000)} 秒内没有回应` : `连不上 ${new URL(url).host}：${error instanceof Error ? error.message : String(error)}`
      return { ok: false, status: null, message: failureText(reason, call.apiKey), latencyMs: elapsed() }
    }
  }

  let attempt = await send(headers)
  if ('ok' in attempt) return attempt
  if (!attempt.response.ok && needsOpenCodeSession(attempt.response.status, attempt.text, headers)) {
    const sessionId = `ses_antumi_${randomUUID()}`
    const retried = await send({ ...headers, [OPENCODE_SESSION_HEADER]: sessionId })
    if ('ok' in retried) return retried
    if (retried.response.ok || !(retried.response.status === 400 && MISSING_OPENCODE_SESSION.test(retried.text))) {
      onSessionHeader?.(OPENCODE_SESSION_HEADER, sessionId)
    }
    attempt = retried
  }
  const { response, text } = attempt
  if (!response.ok) return { ok: false, status: response.status, message: failureText(text || response.statusText, call.apiKey), latencyMs: elapsed() }
  let parsed: Record<string, unknown> | null = null
  try {
    parsed = record(JSON.parse(text))
  } catch {
    parsed = null
  }
  if (!parsed) return { ok: false, status: response.status, message: failureText(`回应不是 JSON：${text}`, call.apiKey), latencyMs: elapsed() }
  const answer = replyText(call.endpoint.wire, parsed)
  if (call.endpoint.wire === 'gemini' && !answer.trim()) {
    return { ok: false, status: response.status, message: 'Gemini 没有返回可见回复', latencyMs: elapsed() }
  }
  return { ok: true, text: answer, usage: replyUsage(call.endpoint.wire, parsed), status: response.status, latencyMs: elapsed() }
}

// The body as text, refused past the limit rather than read whole.
export async function limitedProviderText(response: Pick<Awaited<ReturnType<typeof fetchWithAgentProxy>>, 'headers' | 'body'>, limit: number): Promise<string | null> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > limit) return null
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}
