import { expect, it } from 'vitest'
import { askProvider, geminiApiBase, geminiBaseUrl } from './provider-request'
import { fetchProviderModels, listedModel } from './model-provider-models'
import { probeModelProvider } from './model-provider-probe'

it('uses the Gemini API path, key header, visible reply parts and native token counts', async () => {
  const seen: Array<{ url: string; init?: RequestInit }> = []
  const fetchImpl: typeof fetch = async (url, init) => {
    seen.push({ url: String(url), init })
    return Response.json({
      candidates: [{ content: { parts: [{ text: 'thinking...', thought: true }, { text: 'ok' }] } }],
      usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, thoughtsTokenCount: 4 }
    })
  }
  const result = await askProvider({ endpoint: { wire: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', anthropic: null }, apiKey: 'test-only', model: 'gemini-2.5-pro' }, 'hello', { fetchImpl })
  expect(result).toMatchObject({ ok: true, text: 'ok', usage: { input: 3, output: 6 } })
  expect(seen[0]?.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent')
  expect(seen[0]?.init?.headers).toMatchObject({ 'x-goog-api-key': 'test-only' })
  expect(JSON.parse(String(seen[0]?.init?.body))).toEqual({
    contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
    generationConfig: { maxOutputTokens: 16 }
  })
})

it('preserves route segments in prefixed Gemini model IDs and strips a leading models/ prefix', async () => {
  const urls: string[] = []
  const fetchImpl: typeof fetch = async (url) => {
    urls.push(String(url))
    return Response.json({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] })
  }
  await askProvider({ endpoint: { wire: 'gemini', baseUrl: 'http://127.0.0.1:4000', anthropic: null }, apiKey: 'test-only', model: 'models/gateway/gemini-2.5-pro' }, 'hello', { fetchImpl })
  expect(urls).toEqual(['http://127.0.0.1:4000/v1beta/models/gateway/gemini-2.5-pro:generateContent'])
})

it('lists native Gemini model IDs, keeps missing labels null and follows only page tokens at the same endpoint', async () => {
  const urls: string[] = []
  const fetchImpl: typeof fetch = async (url) => {
    urls.push(String(url))
    return Response.json(urls.length === 1
      ? { models: [{ name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', inputTokenLimit: 1000, outputTokenLimit: 100 }], nextPageToken: 'second' }
      : { models: [{ name: 'models/gemini-2.5-flash' }] })
  }
  const result = await fetchProviderModels({ anthropic: null, openai: null, gemini: { baseUrl: 'http://127.0.0.1:4000/v1beta/' } }, 'test-only', { fetchImpl })
  expect(result.models).toEqual([
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', contextWindow: 1000, maxOutput: 100, efforts: [] },
    { id: 'gemini-2.5-flash', label: null, contextWindow: null, maxOutput: null, efforts: [] }
  ])
  expect(urls).toEqual(['http://127.0.0.1:4000/v1beta/models', 'http://127.0.0.1:4000/v1beta/models?pageToken=second'])
})

it('keeps provider path prefixes in model IDs without guessing an alias', () => {
  expect(listedModel({ name: 'models/provider/gemini-2.5-pro' }, 'gemini')).toMatchObject({ id: 'provider/gemini-2.5-pro', label: null })
})

it('returns a Gemini authentication failure without retrying another model or endpoint', async () => {
  const urls: string[] = []
  const key = 'negative-test-secret'
  const fetchImpl: typeof fetch = async (url) => {
    urls.push(String(url))
    return Response.json({ error: { message: `Invalid API key: ${key}` } }, { status: 401 })
  }
  const result = await askProvider({ endpoint: { wire: 'gemini', baseUrl: 'http://127.0.0.1:4000', anthropic: null }, apiKey: key, model: 'gemini-2.5-pro' }, 'hello', { fetchImpl })
  expect(result).toMatchObject({ ok: false, status: 401, message: 'Invalid API key: ***' })
  expect(urls).toEqual(['http://127.0.0.1:4000/v1beta/models/gemini-2.5-pro:generateContent'])
})

it('normalizes /v1, /v1beta and /models suffixes consistently for Gemini endpoints', () => {
  expect(geminiBaseUrl('https://api.example.com/v1beta/')).toBe('https://api.example.com')
  expect(geminiBaseUrl('https://api.example.com/v1/')).toBe('https://api.example.com')
  expect(geminiBaseUrl('https://api.example.com/v1beta/models/')).toBe('https://api.example.com')
  expect(geminiApiBase('https://api.example.com/')).toBe('https://api.example.com/v1beta')
  expect(geminiApiBase('https://api.example.com/v1/models/')).toBe('https://api.example.com/v1')
  expect(geminiApiBase('https://api.example.com/v1beta/models')).toBe('https://api.example.com/v1beta')
})

it('sends Bearer authorization when Gemini auth is auth_token and gives probes enough output budget for thinking models', async () => {
  const seen: Array<{ url: string; headers?: RequestInit['headers']; body?: unknown }> = []
  const fetchImpl: typeof fetch = async (url, init) => {
    seen.push({ url: String(url), headers: init?.headers, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    if (String(url).endsWith('/models')) return Response.json({ models: [{ name: 'models/gemini-4-neon' }] })
    return Response.json({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] })
  }
  const gemini = { baseUrl: 'https://api.example.com/v1', auth: 'auth_token' as const, proxy: 'direct' as const }
  const listed = await fetchProviderModels({ anthropic: null, openai: null, gemini }, 'bearer-key', { fetchImpl, headers: { 'X-Goog-Api-Key': 'legacy-header' } })
  expect(listed.models.map((model) => model.id)).toEqual(['gemini-4-neon'])
  const probe = await probeModelProvider({ anthropic: null, openai: null, gemini, defaultModel: 'gemini-4-neon', smallModel: 'gemini-4-neon', headers: { 'X-Goog-Api-Key': 'legacy-header' } }, 'bearer-key', { fetchImpl })
  expect(probe.ok).toBe(true)
  expect(seen[0]?.headers).toMatchObject({ authorization: 'Bearer bearer-key' })
  expect(seen[1]?.headers).toMatchObject({ authorization: 'Bearer bearer-key' })
  expect(seen.map(({ headers }) => new Headers(headers).get('x-goog-api-key'))).toEqual([null, null])
  expect(seen[1]?.body).toMatchObject({ generationConfig: { maxOutputTokens: 256 } })
})

it('does not return Gemini thinking text as the visible reply when no answer was produced', async () => {
  const result = await askProvider({ endpoint: { wire: 'gemini', baseUrl: 'https://api.example.com', anthropic: null }, apiKey: 'test-only', model: 'gemini-4-neon' }, 'hello', {
    fetchImpl: async () => Response.json({ candidates: [{ content: { parts: [{ text: 'thinking only', thought: true }] }, finishReason: 'MAX_TOKENS' }] })
  })
  expect(result.ok).toBe(false)
})
