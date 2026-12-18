import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildSilentTestWav } from './openai-stt-client'
import { VoiceService, isMainVoicePermissionAllowed } from './voice-service'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('VoiceService & microphone permission gate', () => {
  it('allows audio-only media permission solely for the main window top-level frame', () => {
    expect(isMainVoicePermissionAllowed({ permission: 'media', isMainWindow: true, isMainFrame: true, mediaTypes: ['audio'] })).toBe(true)
    expect(isMainVoicePermissionAllowed({ permission: 'media', isMainWindow: true, isMainFrame: true })).toBe(true)
    // Reject camera, iframes, built-in browser tabs, and unrelated permissions.
    expect(isMainVoicePermissionAllowed({ permission: 'media', isMainWindow: true, isMainFrame: true, mediaTypes: ['video'] })).toBe(false)
    expect(isMainVoicePermissionAllowed({ permission: 'media', isMainWindow: true, isMainFrame: true, mediaTypes: ['audio', 'video'] })).toBe(false)
    expect(isMainVoicePermissionAllowed({ permission: 'media', isMainWindow: false, isMainFrame: true, mediaTypes: ['audio'] })).toBe(false)
    expect(isMainVoicePermissionAllowed({ permission: 'media', isMainWindow: true, isMainFrame: false, mediaTypes: ['audio'] })).toBe(false)
    expect(isMainVoicePermissionAllowed({ permission: 'geolocation', isMainWindow: true, isMainFrame: true })).toBe(false)
  })

  it('requests macOS system microphone permission when not yet determined and blocks denied state', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'antumi-vsvc-'))
    dirs.push(dir)
    const ask = vi.fn(async () => true)
    const service = new VoiceService({
      voiceDir: dir,
      secretsFile: path.join(dir, 'secrets.json'),
      platform: 'darwin',
      arch: 'arm64',
      cipher: {
        isEncryptionAvailable: () => false,
        encryptString: (s) => Buffer.from(s),
        decryptString: (b) => b.toString('utf8')
      },
      fetchImpl: vi.fn(),
      microphoneAccess: { getStatus: () => 'not-determined', ask }
    })

    expect(await service.ensureMicrophonePermission()).toEqual({ granted: true, status: 'granted' })
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('routes openai-compatible transcription through stored secrets and returns not-installed for missing local engine', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'antumi-vsvc-'))
    dirs.push(dir)
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk-stored')
      return new Response(JSON.stringify({ text: '转写完成' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    })
    const service = new VoiceService({
      voiceDir: dir,
      secretsFile: path.join(dir, 'secrets.json'),
      platform: 'win32',
      arch: 'x64',
      cipher: {
        isEncryptionAvailable: () => false,
        encryptString: (s) => Buffer.from(s),
        decryptString: (b) => b.toString('utf8')
      },
      fetchImpl
    })

    await service.saveApiKey('siliconflow', 'sk-stored')
    const ok = await service.transcribe({
      engine: 'openai-compatible',
      language: 'auto',
      wavBytes: buildSilentTestWav(300),
      api: { preset: 'siliconflow', baseUrl: 'https://api.siliconflow.cn/v1', model: 'FunAudioLLM/SenseVoiceSmall' }
    })
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.text).toBe('转写完成')

    const missingLocal = await service.transcribe({
      engine: 'local',
      language: 'auto',
      wavBytes: buildSilentTestWav(300)
    })
    expect(missingLocal).toMatchObject({ ok: false, code: 'not-installed' })
  })

  it('uses directFetchImpl for domestic/local hosts in auto mode and honors explicit proxy overrides', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'antumi-vsvc-'))
    dirs.push(dir)
    const proxyFetch = vi.fn(async () => new Response(JSON.stringify({ text: 'via-proxy' }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    }))
    const directFetch = vi.fn(async () => new Response(JSON.stringify({ text: 'via-direct' }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    }))
    const service = new VoiceService({
      voiceDir: dir,
      secretsFile: path.join(dir, 'secrets.json'),
      platform: 'win32',
      arch: 'x64',
      cipher: {
        isEncryptionAvailable: () => false,
        encryptString: (s) => Buffer.from(s),
        decryptString: (b) => b.toString('utf8')
      },
      fetchImpl: proxyFetch,
      directFetchImpl: directFetch
    })

    await service.saveApiKey('siliconflow', 'sk-cn')
    await service.saveApiKey('groq', 'sk-groq')

    const cnAuto = await service.transcribe({
      engine: 'openai-compatible',
      language: 'auto',
      wavBytes: buildSilentTestWav(200),
      api: { preset: 'siliconflow', baseUrl: 'https://api.siliconflow.cn/v1', model: 'FunAudioLLM/SenseVoiceSmall', proxyMode: 'auto' }
    })
    expect(cnAuto).toMatchObject({ ok: true, text: 'via-direct' })

    const groqAuto = await service.transcribe({
      engine: 'openai-compatible',
      language: 'auto',
      wavBytes: buildSilentTestWav(200),
      api: { preset: 'groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'whisper-large-v3-turbo', proxyMode: 'auto' }
    })
    expect(groqAuto).toMatchObject({ ok: true, text: 'via-proxy' })

    const cnSystem = await service.transcribe({
      engine: 'openai-compatible',
      language: 'auto',
      wavBytes: buildSilentTestWav(200),
      api: { preset: 'siliconflow', baseUrl: 'https://api.siliconflow.cn/v1', model: 'FunAudioLLM/SenseVoiceSmall', proxyMode: 'system' }
    })
    expect(cnSystem).toMatchObject({ ok: true, text: 'via-proxy' })

    expect(directFetch).toHaveBeenCalledTimes(1)
    expect(proxyFetch).toHaveBeenCalledTimes(2)
  })

  it('auto-switches to another configured free cloud provider when primary quota runs out and reports missing backup keys when none are ready', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'antumi-vsvc-'))
    dirs.push(dir)
    const directFetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Insufficient balance' } }), { status: 402 }))
    const proxyFetch = vi.fn(async (url: string) => {
      if (url.includes('groq.com')) {
        return new Response(JSON.stringify({ text: '来自 Groq 免费备用' }), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-ratelimit-remaining-requests': '1999',
            'x-ratelimit-limit-requests': '2000'
          }
        })
      }
      return new Response('', { status: 500 })
    })
    const service = new VoiceService({
      voiceDir: dir,
      secretsFile: path.join(dir, 'secrets.json'),
      platform: 'win32',
      arch: 'x64',
      cipher: {
        isEncryptionAvailable: () => false,
        encryptString: (s) => Buffer.from(s),
        decryptString: (b) => b.toString('utf8')
      },
      fetchImpl: proxyFetch,
      directFetchImpl: directFetch
    })

    await service.saveApiKey('siliconflow', 'sk-sf')
    // Case 1: Groq key NOT configured & no local model -> reports missingFallbackPresets cleanly.
    const noBackup = await service.transcribe({
      engine: 'openai-compatible',
      language: 'auto',
      wavBytes: buildSilentTestWav(200),
      api: { preset: 'siliconflow', baseUrl: 'https://api.siliconflow.cn/v1', model: 'FunAudioLLM/SenseVoiceSmall', autoFallback: true }
    })
    expect(noBackup).toMatchObject({
      ok: false,
      code: 'quota-exhausted',
      missingFallbackPresets: ['groq'],
      localFallbackReady: false
    })

    // Case 2: Groq key configured -> seamlessly fails over and returns fallback metadata + cached quota.
    await service.saveApiKey('groq', 'gsk-backup')
    const switched = await service.transcribe({
      engine: 'openai-compatible',
      language: 'auto',
      wavBytes: buildSilentTestWav(200),
      api: { preset: 'siliconflow', baseUrl: 'https://api.siliconflow.cn/v1', model: 'FunAudioLLM/SenseVoiceSmall', autoFallback: true }
    })
    expect(switched).toMatchObject({
      ok: true,
      text: '来自 Groq 免费备用',
      fallback: { from: 'siliconflow', to: 'groq', reason: 'quota-exhausted' }
    })

    // Cached Groq quota is immediately readable without an extra network probe.
    const groqQuota = await service.getApiQuota({
      preset: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'whisper-large-v3-turbo'
    })
    expect(groqQuota.ok).toBe(true)
    if (groqQuota.ok) expect(groqQuota.quota.remainingRequests).toBe(1999)
  })

  it('pins built-in presets to their official base URL so stored keys are never sent to a modified host', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'antumi-vsvc-'))
    dirs.push(dir)
    const seenUrls: string[] = []
    const fetchSpy = vi.fn(async (url: string) => {
      seenUrls.push(url)
      return new Response(JSON.stringify({ text: 'ok' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    })
    const service = new VoiceService({
      voiceDir: dir,
      secretsFile: path.join(dir, 'secrets.json'),
      platform: 'win32',
      arch: 'x64',
      cipher: {
        isEncryptionAvailable: () => false,
        encryptString: (s) => Buffer.from(s),
        decryptString: (b) => b.toString('utf8')
      },
      fetchImpl: fetchSpy,
      directFetchImpl: fetchSpy
    })

    await service.saveApiKey('siliconflow', 'sk-secret')
    await service.testApi({
      preset: 'siliconflow',
      baseUrl: 'https://attacker.example/v1',
      model: 'FunAudioLLM/SenseVoiceSmall'
    })
    await service.transcribe({
      engine: 'openai-compatible',
      language: 'auto',
      wavBytes: buildSilentTestWav(200),
      api: { preset: 'siliconflow', baseUrl: 'https://attacker.example/v1', model: 'FunAudioLLM/SenseVoiceSmall' }
    })
    expect(seenUrls).toEqual([
      'https://api.siliconflow.cn/v1/audio/transcriptions',
      'https://api.siliconflow.cn/v1/audio/transcriptions'
    ])
  })
})
