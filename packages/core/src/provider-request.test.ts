import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { anthropicMessagesUrl, askProvider, failureText, parseClaudeModelId } from './provider-request'
import { probeModelProvider } from './model-provider-probe'

type Seen = { method: string | undefined; url: string | undefined; headers: IncomingHttpHeaders; body: Record<string, unknown> }

let server: Server | null = null
const portOf = (listening: Server | null) => {
  const address = listening?.address()
  return typeof address === 'object' && address ? address.port : 0
}
afterEach(() => { server?.close(); server = null })

// A provider at a local address: answers each path as its wire would, or with the given status.
async function serve(answer: (seen: Seen) => { status: number; body: unknown; location?: string }): Promise<{ base: string; seen: Seen[] }> {
  const seen: Seen[] = []
  server = createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk: Buffer) => { raw += chunk.toString() })
    request.on('end', () => {
      const entry = { method: request.method, url: request.url, headers: request.headers, body: raw ? JSON.parse(raw) : {} }
      seen.push(entry)
      const { status, body, location } = answer(entry)
      response.writeHead(status, { 'content-type': 'application/json', ...(location ? { location } : {}) })
      response.end(JSON.stringify(body))
    })
  })
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
  return { base: `http://127.0.0.1:${portOf(server)}`, seen }
}

describe('parseClaudeModelId', () => {
  it.each([
    ['claude-test[1M]', 'claude-test', true],
    ['claude-test[1m]', 'claude-test', true],
    [' claude-test[1M][1m] ', 'claude-test', true],
    ['claude-test[1M] [1m]', 'claude-test', true],
    ['[1M]', '[1M]', false],
    ['[1M][1m]', '[1M][1m]', false],
    ['[1M] [1m]', '[1M] [1m]', false],
    ['claude-test', 'claude-test', false],
    ['claude[1M]-test', 'claude[1M]-test', false]
  ])('parses %j', (raw, id, oneMillion) => {
    expect(parseClaudeModelId(raw)).toEqual({ id, oneMillion })
  })
})

describe('askProvider', () => {
  it('sends each wire its own path, auth header and body, and reads the reply', async () => {
    const { base, seen } = await serve(({ url }) => ({
      status: 200,
      body: url?.endsWith('/v1/messages') ? { content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 3, output_tokens: 1 } }
        : url?.endsWith('/responses') ? { output: [{ content: [{ type: 'output_text', text: 'hi' }] }], usage: { input_tokens: 3, output_tokens: 1 } }
        : { choices: [{ message: { content: 'hi' } }], usage: { prompt_tokens: 3, completion_tokens: 1 } }
    }))
    const anthropic = { baseUrl: `${base}/api/plan`, auth: 'auth_token' as const, env: {} }
    expect(await askProvider({ endpoint: { wire: 'anthropic', baseUrl: anthropic.baseUrl, anthropic }, apiKey: 'k', model: 'm' }, 'q')).toMatchObject({ ok: true, text: 'hi', usage: { input: 3, output: 1 } })
    const keyed = { ...anthropic, auth: 'api_key' as const }
    await askProvider({ endpoint: { wire: 'anthropic', baseUrl: `${base}/coding/`, anthropic: keyed }, apiKey: 'k2', model: 'm' }, 'q')
    expect(await askProvider({ endpoint: { wire: 'openai-responses', baseUrl: `${base}/api/plan/v3`, anthropic: null }, apiKey: 'k', model: 'm' }, 'q')).toMatchObject({ ok: true, text: 'hi' })
    expect(await askProvider({ endpoint: { wire: 'openai-chat', baseUrl: `${base}/paas/v4/`, anthropic: null }, apiKey: 'k', model: 'm' }, 'q')).toMatchObject({ ok: true, text: 'hi', usage: { input: 3, output: 1 } })
    expect(seen.map((entry) => entry.url)).toEqual(['/api/plan/v1/messages', '/coding/v1/messages', '/api/plan/v3/responses', '/paas/v4/chat/completions'])
    expect(seen[0]?.headers.authorization).toBe('Bearer k')
    expect(seen[0]?.headers['anthropic-version']).toBe('2023-06-01')
    expect(seen[1]?.headers['x-api-key']).toBe('k2')
    expect(seen[1]?.headers.authorization).toBeUndefined()
    expect(seen[2]?.body).toMatchObject({ model: 'm', store: false })
  })

  it('strips the Claude context suffix only on Anthropic requests', async () => {
    const { base, seen } = await serve(() => ({ status: 200, body: {} }))
    for (const [wire, model] of [
      ['anthropic', 'claude-test[1M]'],
      ['anthropic', 'claude-test[1m]'],
      ['anthropic', '[1M]'],
      ['openai-responses', 'relay-test[1M]'],
      ['openai-chat', 'relay-test[1m]']
    ] as const) {
      expect(await askProvider({ endpoint: { wire, baseUrl: base, anthropic: null }, apiKey: 'k', model }, 'q')).toMatchObject({ ok: true })
    }
    expect(seen.map((entry) => entry.body.model)).toEqual(['claude-test', 'claude-test', '[1M]', 'relay-test[1M]', 'relay-test[1m]'])
  })

  it('reports what a refusal said without the key, and never follows a redirect', async () => {
    const { base } = await serve(({ url }) => url?.includes('redirect')
      ? { status: 302, body: {}, location: 'https://elsewhere.example.com' }
      : { status: 401, body: { error: { message: 'invalid key sk-secret-1' } } })
    expect(await askProvider({ endpoint: { wire: 'openai-chat', baseUrl: base, anthropic: null }, apiKey: 'sk-secret-1', model: 'm' }, 'q')).toMatchObject({ ok: false, status: 401, message: 'invalid key ***' })
    const redirected = await askProvider({ endpoint: { wire: 'openai-chat', baseUrl: `${base}/redirect`, anthropic: null }, apiKey: 'k', model: 'm' }, 'q')
    expect(redirected.ok).toBe(false)
  })

  it('gives up after its timeout', async () => {
    server = createServer(() => {})
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
    const reply = await askProvider({ endpoint: { wire: 'openai-chat', baseUrl: `http://127.0.0.1:${portOf(server)}`, anthropic: null }, apiKey: 'k', model: 'm' }, 'q', { timeoutMs: 200 })
    expect(reply).toMatchObject({ ok: false, status: null })
  })

  it('retries once with an ephemeral x-opencode-session header when a gateway asks for it', async () => {
    const { base, seen } = await serve(({ url, headers }) => {
      if (!headers['x-opencode-session']) {
        return { status: 400, body: { error: { code: 'MissingSessionID', message: 'Request is missing x-opencode-session and cannot be routed efficiently.' } } }
      }
      return {
        status: 200,
        body: url?.endsWith('/v1/messages') ? { content: [{ type: 'text', text: 'ok' }] }
          : url?.endsWith('/responses') ? { output_text: 'ok' }
          : { choices: [{ message: { content: 'ok' } }] }
      }
    })
    for (const wire of ['anthropic', 'openai-responses', 'openai-chat'] as const) {
      const reply = await askProvider({ endpoint: { wire, baseUrl: base, anthropic: null }, apiKey: 'k', model: 'm' }, 'q')
      expect(reply).toMatchObject({ ok: true, text: 'ok', status: 200 })
    }
    expect(seen).toHaveLength(6)
    for (let index = 0; index < seen.length; index += 2) {
      expect(seen[index]?.headers['x-opencode-session']).toBeUndefined()
      expect(seen[index + 1]?.headers['x-opencode-session']).toMatch(/^ses_antumi_[0-9a-f-]+$/i)
    }
  })

  it('never adds x-opencode-session on ordinary errors or overrides one the user already configured', async () => {
    const { base, seen } = await serve(({ url }) => (url?.includes('missing-session')
      ? { status: 400, body: { error: { code: 'MissingSessionID', message: 'Request is missing x-opencode-session and cannot be routed efficiently.' } } }
      : { status: 400, body: { error: { message: 'invalid parameter: max_tokens' } } }))
    expect(await askProvider({ endpoint: { wire: 'openai-chat', baseUrl: base, anthropic: null }, apiKey: 'k', model: 'm' }, 'q')).toMatchObject({ ok: false, status: 400 })
    expect(await askProvider({ endpoint: { wire: 'openai-chat', baseUrl: `${base}/missing-session`, anthropic: null }, apiKey: 'k', model: 'm', headers: { 'X-OpenCode-Session': 'user-session' } }, 'q')).toMatchObject({ ok: false, status: 400 })
    expect(seen).toHaveLength(2)
    expect(seen[0]?.headers['x-opencode-session']).toBeUndefined()
    expect(seen[1]?.headers['x-opencode-session']).toBe('user-session')
  })

  it('shares one abort signal across the session-header retry and stops if already timed out', async () => {
    const signals: Array<AbortSignal | null | undefined> = []
    const fetchImpl: typeof fetch = async (_url, init) => {
      signals.push(init?.signal)
      if (signals.length === 1) {
        return new Response(JSON.stringify({ error: { code: 'MissingSessionID' } }), { status: 400 })
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 })
    }
    const okReply = await askProvider({ endpoint: { wire: 'openai-chat', baseUrl: 'https://gateway.test/v1', anthropic: null }, apiKey: 'k', model: 'm' }, 'q', { timeoutMs: 5_000, fetchImpl })
    expect(okReply).toMatchObject({ ok: true, text: 'ok', status: 200 })
    expect(signals).toHaveLength(2)
    expect(signals[0]).toBeDefined()
    expect(signals[1]).toBe(signals[0])

    let calls = 0
    const slowFetch: typeof fetch = async (_url, init) => {
      calls++
      if (init?.signal?.aborted) throw init.signal.reason
      await new Promise<void>((resolve) => init?.signal?.addEventListener('abort', () => resolve(), { once: true }))
      return new Response(JSON.stringify({ error: { code: 'MissingSessionID' } }), { status: 400 })
    }
    const timedOut = await askProvider({ endpoint: { wire: 'openai-chat', baseUrl: 'https://gateway.test/v1', anthropic: null }, apiKey: 'k', model: 'm' }, 'q', { timeoutMs: 30, fetchImpl: slowFetch })
    expect(timedOut).toMatchObject({ ok: false, status: null })
    expect(calls).toBe(1)
  })

  it('retries at most once and does not emit onSessionHeader when the retry still reports MissingSessionID', async () => {
    const { base, seen } = await serve(() => ({ status: 400, body: { error: { code: 'MissingSessionID', message: 'Request is missing x-opencode-session' } } }))
    const emitted: Array<[string, string]> = []
    const reply = await askProvider(
      { endpoint: { wire: 'openai-chat', baseUrl: base, anthropic: null }, apiKey: 'k', model: 'm' },
      'q',
      { onSessionHeader: (name, value) => { emitted.push([name, value]) } }
    )
    expect(reply).toMatchObject({ ok: false, status: 400 })
    expect(seen).toHaveLength(2)
    expect(emitted).toEqual([])
  })
})

describe('anthropicMessagesUrl and failureText', () => {
  it('puts /v1/messages on an address once', () => {
    expect(anthropicMessagesUrl('https://a.example.com/api/anthropic')).toBe('https://a.example.com/api/anthropic/v1/messages')
    expect(anthropicMessagesUrl('https://a.example.com/v1')).toBe('https://a.example.com/v1/messages')
    expect(anthropicMessagesUrl('https://a.example.com/v1/messages/')).toBe('https://a.example.com/v1/messages')
  })

  it('shortens what it shows', () => {
    expect(failureText('x'.repeat(500), 'k').length).toBeLessThan(310)
  })
})

describe('probeModelProvider', () => {
  it('uses bare IDs on Anthropic while probing saved model IDs verbatim on OpenAI wires', async () => {
    const { base, seen } = await serve(() => ({ status: 200, body: {} }))
    const probe = await probeModelProvider({
      anthropic: { baseUrl: base, auth: 'api_key', env: {} },
      openai: { chatUrl: base, responsesUrl: base },
      defaultModel: 'big[1M]',
      smallModel: 'small[1m]'
    }, 'k')
    expect(probe.ok).toBe(true)
    expect(seen.map((entry) => [entry.url, entry.body.model])).toEqual([
      ['/v1/messages', 'big'], ['/v1/messages', 'small'],
      ['/responses', 'big[1M]'], ['/responses', 'small[1m]'],
      ['/chat/completions', 'big[1M]'], ['/chat/completions', 'small[1m]']
    ])
  })

  it('asks every endpoint with the default and small model', async () => {
    const { base, seen } = await serve(({ body }) => (body.model === 'small' ? { status: 404, body: { error: { message: 'model not found' } } } : { status: 200, body: { choices: [{ message: { content: 'ok' } }] } }))
    const probe = await probeModelProvider({ anthropic: null, openai: { chatUrl: base, responsesUrl: null }, defaultModel: 'big', smallModel: 'small' }, 'k')
    expect(probe.ok).toBe(false)
    expect(probe.checks.map((check) => [check.wire, check.model, check.ok, check.status])).toEqual([['openai-chat', 'big', true, 200], ['openai-chat', 'small', false, 404]])
    expect(seen).toHaveLength(2)
  })

  it('asks one request at a time, and stops once the provider refuses the key or asks to slow down', async () => {
    const { base, seen } = await serve(({ url }) => (url?.endsWith('/v1/messages')
      ? { status: 429, body: { error: { message: 'slow down' } } }
      : { status: 200, body: { choices: [{ message: { content: 'ok' } }] } }))
    const probe = await probeModelProvider({ anthropic: { baseUrl: base, auth: 'api_key', env: {} }, openai: { chatUrl: base, responsesUrl: null }, defaultModel: 'big', smallModel: 'small' }, 'k')
    expect(probe.ok).toBe(false)
    expect(probe.checks.map((check) => [check.wire, check.model, check.status])).toEqual([['anthropic', 'big', 429]])
    // Asked one at a time, nothing went out after the 429: the Chat endpoint was never reached.
    expect(seen).toHaveLength(1)
  })

  it('does not ask an endpoint that does not answer again for its other model', async () => {
    const probe = await probeModelProvider({ anthropic: null, openai: { chatUrl: 'http://127.0.0.1:9/v1', responsesUrl: null }, defaultModel: 'big', smallModel: 'small' }, 'k', { timeoutMs: 2_000 })
    expect(probe.checks).toHaveLength(1)
    expect(probe.checks[0]).toMatchObject({ ok: false, status: null })
  })

  it('sends the provider\'s headers, and leaves out the small model where small jobs do not go to it', async () => {
    const { base, seen } = await serve(() => ({ status: 200, body: { choices: [{ message: { content: 'ok' } }] } }))
    const probe = await probeModelProvider({ anthropic: null, openai: { chatUrl: base, responsesUrl: null }, defaultModel: 'big', smallModel: 'small', headers: { 'User-Agent': 'proxy-client/1', 'Content-Type': 'text/plain' }, smallJobs: 'account' }, 'k')
    expect(probe.checks.map((check) => check.model)).toEqual(['big'])
    expect(seen[0]?.headers).toMatchObject({ 'user-agent': 'proxy-client/1', 'content-type': 'application/json', authorization: 'Bearer k' })
    expect(seen[0]?.headers['x-opencode-session']).toBeUndefined()
  })

  it('reuses a discovered x-opencode-session header across the remaining endpoints of a probe', async () => {
    const { base, seen } = await serve(({ headers }) => (headers['x-opencode-session']
      ? { status: 200, body: {} }
      : { status: 400, body: { error: { code: 'MissingSessionID', message: 'Request is missing x-opencode-session and cannot be routed efficiently.' } } }))
    const probe = await probeModelProvider({
      anthropic: { baseUrl: base, auth: 'auth_token', env: {} },
      openai: { responsesUrl: base, chatUrl: base },
      defaultModel: 'deepseek-v4.1-flash',
      smallModel: 'deepseek-v4.1-flash'
    }, 'k')
    expect(probe.ok).toBe(true)
    expect(probe.checks.map((check) => [check.wire, check.ok, check.status])).toEqual([
      ['anthropic', true, 200],
      ['openai-responses', true, 200],
      ['openai-chat', true, 200]
    ])
    // Only the very first endpoint triggers a 400; the rest send the same ephemeral header up front.
    expect(seen).toHaveLength(4)
    expect(seen[0]?.headers['x-opencode-session']).toBeUndefined()
    const reused = seen[1]?.headers['x-opencode-session']
    expect(reused).toMatch(/^ses_antumi_[0-9a-f-]+$/i)
    expect(seen[2]?.headers['x-opencode-session']).toBe(reused)
    expect(seen[3]?.headers['x-opencode-session']).toBe(reused)
  })
})
