import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { Agent, ProxyAgent, fetch as undiciFetch, type Dispatcher } from 'undici'
import { normalizeProxyUrl, type GeminiAuth, type GeminiProxy } from '@antumi/protocol'
import { readExplicitEnvProxy } from '../../agent-proxy'
import { failureText, geminiApiBase, geminiModelPath, geminiRequestHeaders, trimmed, withProviderHeaders } from '../../provider-request'
import { bypassed } from '../../system-proxy'

export const GEMINI_RELAY_ENV = {
  upstreamUrl: 'ANTUMI_GEMINI_UPSTREAM_URL',
  auth: 'ANTUMI_GEMINI_AUTH',
  proxy: 'ANTUMI_GEMINI_PROXY',
  headers: 'ANTUMI_GEMINI_HEADERS',
  modelPaths: 'ANTUMI_GEMINI_MODEL_PATHS'
} as const

// Local loopback HTTP relay between agy's Gemini SDK and a Gemini-compatible provider:
// 1. Holds the real upstream API key out of agy's environment (agy only gets an ephemeral token).
// 2. Normalizes /v1 vs /v1beta endpoint bases and injects auth mode + custom request headers.
// 3. Rewrites agy 1.5.22's non-standard role="model" on functionResponse turns to role="user" so
//    strict gateways/relays do not drop tool outputs and trigger infinite tool-call loops.
// 4. Streams SSE responses while stripping comment lines (e.g. ": PING") that crash google-genai-sdk.

const MAX_REQUEST_BYTES = 64 * 1024 * 1024
const STRIPPED_REQUEST_HEADERS = new Set([
  'host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive', 'proxy-connection',
  'te', 'trailer', 'upgrade', 'accept-encoding', 'authorization', 'proxy-authorization', 'x-api-key', 'x-goog-api-key'
])
const STRIPPED_RESPONSE_HEADERS = new Set([
  'connection', 'content-encoding', 'content-length', 'keep-alive', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade'
])

export type GeminiRelayOptions = {
  upstreamUrl: string
  apiKey: string
  auth?: GeminiAuth
  proxy?: GeminiProxy
  headers?: Readonly<Record<string, string>>
  modelPaths?: Readonly<Record<string, string>>
  token?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  fetchImpl?: typeof fetch
}

export type GeminiRelay = {
  readonly url: string
  readonly port: number
  readonly token: string
  close(): Promise<void>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

function headerString(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value.join(', ') : value ?? ''
}

function constantTimeMatch(actual: string, expected: string): boolean {
  const left = Buffer.from(actual, 'utf8')
  const right = Buffer.from(expected, 'utf8')
  return left.length === right.length && timingSafeEqual(left, right)
}

export function authorizedRelayRequest(headers: IncomingHttpHeaders, token: string): boolean {
  const key = headerString(headers['x-goog-api-key']).trim()
  if (key && constantTimeMatch(key, token)) return true
  const auth = headerString(headers.authorization).trim()
  const bearer = /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim() ?? ''
  return Boolean(bearer && constantTimeMatch(bearer, token))
}

export function rewriteGeminiTargetUrl(upstreamUrl: string, requestUrl: string, modelPaths?: GeminiRelayOptions['modelPaths']): URL | null {
  if (!requestUrl.startsWith('/') || requestUrl.startsWith('//') || /[\r\n\0\\]/.test(requestUrl)) return null
  const rawPath = requestUrl.split(/[?#]/, 1)[0] ?? ''
  for (const segment of rawPath.split('/')) {
    let decoded = segment
    try { decoded = decodeURIComponent(segment) } catch { return null }
    if (segment === '..' || decoded === '..' || decoded.includes('/') || decoded.includes('\\')) return null
  }
  let upstream: URL
  let incoming: URL
  try {
    upstream = new URL(geminiApiBase(upstreamUrl))
    incoming = new URL(requestUrl, 'http://127.0.0.1')
  } catch {
    return null
  }
  let suffix = incoming.pathname.replace(/^\/v1(?:beta)?(?=\/|$)/, '')
  const modelRequest = /^\/models\/([^/:]+)(:[^/]*)?$/.exec(suffix)
  if (modelRequest?.[1] && modelPaths) {
    const model = decodeURIComponent(modelRequest[1])
    const configured = Object.hasOwn(modelPaths, model) ? modelPaths[model] : undefined
    if (configured) {
      const path = geminiModelPath(configured)
      if (path.split('/').some((segment) => segment === '.' || segment === '..' || segment === '')) return null
      suffix = `/models/${path}${modelRequest[2] ?? ''}`
    }
  }
  const basePath = trimmed(upstream.pathname)
  const target = new URL(`${upstream.origin}${basePath}${suffix}${incoming.search}`)
  return target.origin === upstream.origin ? target : null
}

// agy 1.5.22 emits functionResponse turns with role: "model" instead of "user"; gateways that expect
// standard Gemini roles drop those turns, causing the model to repeat tool calls forever.
export function normalizeGeminiRequestBody(raw: Buffer): Buffer {
  if (raw.length === 0) return raw
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    return raw
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.contents)) return raw
  let changed = false
  for (const entry of parsed.contents) {
    if (!isRecord(entry) || entry.role !== 'model' || !Array.isArray(entry.parts)) continue
    const hasResponse = entry.parts.some((part) => isRecord(part) && 'functionResponse' in part)
    const hasCall = entry.parts.some((part) => isRecord(part) && 'functionCall' in part)
    if (hasResponse && !hasCall) {
      entry.role = 'user'
      changed = true
    }
  }
  return changed ? Buffer.from(JSON.stringify(parsed)) : raw
}

// Strips SSE comment lines (starting with ":") such as ": PING" keepalives that google-genai-sdk
// rejects, along with the empty separator line that only closed a comment-only block.
export function createSseCommentStripper(): { push(chunk: Uint8Array | string): string; flush(): string } {
  const decoder = new TextDecoder('utf-8')
  let pending = ''
  let hasEventData = false
  const drain = (text: string): string => {
    pending += text
    let output = ''
    let newline: number
    while ((newline = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, newline).replace(/\r$/, '')
      pending = pending.slice(newline + 1)
      if (line.startsWith(':')) continue
      if (line === '') {
        if (hasEventData) {
          output += '\n'
          hasEventData = false
        }
        continue
      }
      hasEventData = true
      output += `${line}\n`
    }
    return output
  }
  return {
    push(chunk) {
      return drain(typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true }))
    },
    flush() {
      let output = drain(decoder.decode())
      const tail = pending.replace(/\r$/, '')
      pending = ''
      if (tail && !tail.startsWith(':')) {
        output += `${tail}\n`
        hasEventData = true
      }
      if (hasEventData) {
        output += '\n'
        hasEventData = false
      }
      return output
    }
  }
}

export function buildUpstreamHeaders(
  incoming: IncomingHttpHeaders,
  auth: GeminiAuth,
  apiKey: string,
  customHeaders: Readonly<Record<string, string>>
): Record<string, string> {
  const forwarded: Record<string, string> = {}
  for (const [name, value] of Object.entries(incoming)) {
    if (STRIPPED_REQUEST_HEADERS.has(name.toLowerCase()) || value === undefined) continue
    forwarded[name] = headerString(value)
  }
  const withCustom = withProviderHeaders(forwarded, customHeaders)
  return geminiRequestHeaders(withCustom, apiKey, auth)
}

function readRequestBody(request: IncomingMessage): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let tooLarge = false
    request.on('data', (chunk: Buffer) => {
      size += chunk.byteLength
      if (size > MAX_REQUEST_BYTES) {
        tooLarge = true
        request.resume()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(tooLarge ? null : Buffer.concat(chunks)))
    request.on('error', reject)
  })
}

function createDispatcher(upstreamUrl: string, proxyMode: GeminiProxy, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): Dispatcher {
  // Long-thinking models may pause before emitting headers or chunks; rely on request aborts instead.
  const timeouts = { headersTimeout: 0, bodyTimeout: 0 }
  if (proxyMode === 'direct') return new Agent(timeouts)
  const inherited = readExplicitEnvProxy(env, platform)
  if (!inherited.present) return new Agent(timeouts)
  const target = new URL(geminiApiBase(upstreamUrl))
  if (bypassed(target.hostname, inherited.bypass)) return new Agent(timeouts)
  const proxyUrl = target.protocol === 'https:' ? inherited.https ?? inherited.all : inherited.http ?? inherited.all
  if (!proxyUrl) return new Agent(timeouts)
  const normalized = normalizeProxyUrl(proxyUrl)
  const uri = (normalized.ok && normalized.url ? normalized.url : proxyUrl).replace(/^socks5h:/i, 'socks5:')
  return new ProxyAgent({ uri, ...timeouts })
}

function jsonError(response: ServerResponse, status: number, message: string, code: string): void {
  if (response.headersSent || response.writableEnded) return
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify({ error: { code: status, message, status: code } }))
}

export async function startGeminiRelay(options: GeminiRelayOptions): Promise<GeminiRelay> {
  const token = options.token ?? randomBytes(24).toString('hex')
  const auth = options.auth ?? 'api_key'
  const proxyMode = options.proxy ?? 'follow'
  const customHeaders = options.headers ?? {}
  const dispatcher = options.fetchImpl ? null : createDispatcher(options.upstreamUrl, proxyMode, options.env ?? process.env, options.platform ?? process.platform)

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (!authorizedRelayRequest(request.headers, token)) {
      jsonError(response, 401, 'Unauthorized', 'UNAUTHENTICATED')
      return
    }
    const target = rewriteGeminiTargetUrl(options.upstreamUrl, request.url ?? '', options.modelPaths)
    if (!target) {
      jsonError(response, 400, 'Invalid Gemini request path', 'INVALID_ARGUMENT')
      return
    }
    const abort = new AbortController()
    const cancel = () => { if (!response.writableEnded) abort.abort() }
    request.once('aborted', cancel)
    response.once('close', cancel)
    try {
      const method = (request.method ?? 'GET').toUpperCase()
      let body: Buffer | undefined
      if (method !== 'GET' && method !== 'HEAD') {
        const raw = await readRequestBody(request)
        if (raw === null) {
          jsonError(response, 413, 'Request body too large', 'INVALID_ARGUMENT')
          return
        }
        const contentType = headerString(request.headers['content-type']).toLowerCase()
        body = !contentType || contentType.includes('json') ? normalizeGeminiRequestBody(raw) : raw
      }
      const headers = buildUpstreamHeaders(request.headers, auth, options.apiKey, customHeaders)
      const upstream = options.fetchImpl
        ? await options.fetchImpl(target, { method, headers, ...(body !== undefined ? { body } : {}), redirect: 'error', signal: abort.signal })
        : await undiciFetch(target, { method, headers, ...(body !== undefined ? { body } : {}), redirect: 'error', signal: abort.signal, ...(dispatcher ? { dispatcher } : {}) })
      const outHeaders: Record<string, string> = {}
      upstream.headers.forEach((value, name) => {
        if (!STRIPPED_RESPONSE_HEADERS.has(name.toLowerCase())) outHeaders[name] = value
      })
      response.writeHead(upstream.status, outHeaders)
      if (!upstream.body) {
        response.end()
        return
      }
      const isSse = (upstream.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream')
      const stripper = isSse ? createSseCommentStripper() : null
      for await (const chunk of upstream.body) {
        if (response.destroyed || abort.signal.aborted) break
        if (stripper) {
          const text = stripper.push(chunk instanceof Uint8Array ? chunk : Buffer.from(chunk))
          if (text) response.write(text)
        } else {
          response.write(chunk)
        }
      }
      if (stripper && !response.destroyed && !abort.signal.aborted) {
        const tail = stripper.flush()
        if (tail) response.write(tail)
      }
      if (!response.writableEnded) response.end()
    } catch (error) {
      if (abort.signal.aborted) return
      const message = failureText(error instanceof Error ? error.message : String(error), options.apiKey)
      if (!response.headersSent) jsonError(response, 502, message, 'UNAVAILABLE')
      else if (!response.writableEnded) response.destroy()
    } finally {
      request.off('aborted', cancel)
      response.off('close', cancel)
    }
  }

  const server: Server = createServer((request, response) => { void handle(request, response) })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  if (!address || typeof address !== 'object') {
    server.close()
    throw new Error('Gemini relay failed to bind loopback port')
  }
  const { port } = address
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    token,
    async close() {
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
      await dispatcher?.destroy().catch(() => {})
    }
  }
}
