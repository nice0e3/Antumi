import { describe, expect, it, vi } from 'vitest'
import { buildSilentTestWav, testOpenAiSttConnection, transcribeWithOpenAiApi } from './openai-stt-client'

describe('OpenAI-compatible STT client', () => {
  it('posts fixed-length multipart audio/wav with bearer auth and returns transcript text', async () => {
    let seenUrl = ''
    let seenInit: RequestInit | undefined
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      seenUrl = url
      seenInit = init
      return new Response(JSON.stringify({ text: '  你好，帮我修一下测试。  ' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    })

    const result = await transcribeWithOpenAiApi({
      preset: 'siliconflow',
      baseUrl: 'https://api.siliconflow.cn/v1',
      model: 'FunAudioLLM/SenseVoiceSmall',
      apiKey: 'sk-demo',
      language: 'auto',
      wavBytes: buildSilentTestWav(300),
      fetchImpl
    })

    expect(result.ok).toBe(true)
    if (result.ok) expect(result.text).toBe('你好，帮我修一下测试。')
    expect(seenUrl).toBe('https://api.siliconflow.cn/v1/audio/transcriptions')
    expect(seenInit?.method).toBe('POST')
    const headers = new Headers(seenInit?.headers)
    expect(headers.get('authorization')).toBe('Bearer sk-demo')
    expect(headers.get('content-type')).toMatch(/^multipart\/form-data; boundary=/)
    // Never set Content-Length manually (Chromium/Electron net.fetch forbids it with ERR_INVALID_ARGUMENT).
    expect(headers.get('content-length')).toBeNull()
    expect(seenInit?.body instanceof Uint8Array).toBe(true)
    if (seenInit?.body instanceof Uint8Array) {
      const text = Buffer.from(seenInit.body).toString('latin1')
      expect(text).toContain('name="model"\r\n\r\nFunAudioLLM/SenseVoiceSmall')
      expect(text).toContain('name="file"; filename="speech.wav"')
      expect(text).not.toContain('name="language"')
    }
  })

  it('allows keyless requests for custom local endpoints', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('authorization')).toBeNull()
      return new Response(JSON.stringify({ text: 'local ok' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    })

    const result = await testOpenAiSttConnection({
      preset: 'custom',
      baseUrl: 'http://127.0.0.1:8080/v1',
      model: 'whisper-1',
      apiKey: null,
      fetchImpl
    })
    expect(result.ok).toBe(true)
  })

  it('rejects missing key for cloud presets and maps auth/rate-limit HTTP errors cleanly', async () => {
    const missing = await transcribeWithOpenAiApi({
      preset: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'whisper-large-v3-turbo',
      apiKey: '',
      language: 'zh',
      wavBytes: buildSilentTestWav(200),
      fetchImpl: vi.fn()
    })
    expect(missing).toMatchObject({ ok: false, code: 'api-key-missing' })

    const unauth = await transcribeWithOpenAiApi({
      preset: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'whisper-large-v3-turbo',
      apiKey: 'bad',
      language: 'zh',
      wavBytes: buildSilentTestWav(200),
      fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), { status: 401 })
    })
    expect(unauth).toEqual({ ok: false, code: 'auth-failed', message: 'Invalid API key' })

    const throttled = await transcribeWithOpenAiApi({
      preset: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'whisper-large-v3-turbo',
      apiKey: 'ok',
      language: 'zh',
      wavBytes: buildSilentTestWav(200),
      fetchImpl: async () => new Response('too many requests', { status: 429 })
    })
    expect(throttled).toEqual({ ok: false, code: 'rate-limited', message: 'too many requests' })
  })

  it('extracts Groq rate-limit quota headers and classifies exhausted quota responses cleanly', async () => {
    const okWithQuota = await transcribeWithOpenAiApi({
      preset: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'whisper-large-v3-turbo',
      apiKey: 'gsk-demo',
      language: 'zh',
      wavBytes: buildSilentTestWav(200),
      fetchImpl: async () => new Response(JSON.stringify({ text: 'ok' }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-ratelimit-remaining-requests': '1800',
          'x-ratelimit-limit-requests': '2000',
          'x-ratelimit-remaining-audio-seconds': '28000',
          'x-ratelimit-limit-audio-seconds': '28800'
        }
      })
    })
    expect(okWithQuota.ok).toBe(true)
    if (okWithQuota.ok) {
      expect(okWithQuota.quota).toMatchObject({
        preset: 'groq',
        freeModel: true,
        remainingRequests: 1800,
        limitRequests: 2000,
        remainingAudioSeconds: 28000,
        exhausted: false
      })
    }

    const exhausted = await transcribeWithOpenAiApi({
      preset: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'whisper-large-v3-turbo',
      apiKey: 'gsk-demo',
      language: 'zh',
      wavBytes: buildSilentTestWav(200),
      fetchImpl: async () => new Response('daily limit exceeded', {
        status: 429,
        headers: { 'x-ratelimit-remaining-requests': '0' }
      })
    })
    expect(exhausted).toMatchObject({ ok: false, code: 'quota-exhausted' })
  })
})
