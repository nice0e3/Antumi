import { describe, expect, it } from 'vitest'
import {
  MAX_VOICE_WAV_BYTES,
  SEGMENTATION_SILENCE_MS,
  VOICE_API_PRESET_INFO,
  VoiceTranscribeRequest,
  isKnownFreeVoiceModel,
  shouldBypassVoiceProxy,
  transcriptionEndpointUrl,
  validateVoiceBaseUrl
} from './voice'

describe('voice shared schemas and url helpers', () => {
  it('validates http and https base urls while rejecting credentials and query params', () => {
    expect(validateVoiceBaseUrl('https://api.siliconflow.cn/v1/')).toEqual({ ok: true, url: 'https://api.siliconflow.cn/v1' })
    expect(validateVoiceBaseUrl('http://127.0.0.1:8080/v1')).toEqual({ ok: true, url: 'http://127.0.0.1:8080/v1' })
    expect(validateVoiceBaseUrl('ftp://example.com/v1')).toEqual({ ok: false, reason: 'invalid' })
    expect(validateVoiceBaseUrl('not-a-url')).toEqual({ ok: false, reason: 'invalid' })
    expect(validateVoiceBaseUrl('https://user:pass@api.example.com/v1')).toEqual({ ok: false, reason: 'credentials' })
    expect(validateVoiceBaseUrl('https://api.example.com/v1?key=123')).toEqual({ ok: false, reason: 'query' })
    expect(validateVoiceBaseUrl('https://api.example.com/v1#frag')).toEqual({ ok: false, reason: 'query' })
  })

  it('normalizes OpenAI-compatible transcription endpoints without duplicating suffixes', () => {
    expect(transcriptionEndpointUrl('https://api.siliconflow.cn/v1')).toBe('https://api.siliconflow.cn/v1/audio/transcriptions')
    expect(transcriptionEndpointUrl('https://api.groq.com/openai/v1/')).toBe('https://api.groq.com/openai/v1/audio/transcriptions')
    expect(transcriptionEndpointUrl('http://127.0.0.1:8080/v1/audio/transcriptions')).toBe('http://127.0.0.1:8080/v1/audio/transcriptions')
  })

  it('rejects empty or oversized WAV payloads', () => {
    expect(VoiceTranscribeRequest.safeParse({ wavBytes: new Uint8Array(44), engine: 'local', language: 'auto' }).success).toBe(false)
    expect(VoiceTranscribeRequest.safeParse({ wavBytes: new Uint8Array(45), engine: 'local', language: 'auto' }).success).toBe(true)
    expect(VoiceTranscribeRequest.safeParse({ wavBytes: new Uint8Array(MAX_VOICE_WAV_BYTES + 1), engine: 'local', language: 'auto' }).success).toBe(false)
  })

  it('keeps segmentation presets strictly ordered from tight to relaxed', () => {
    expect(SEGMENTATION_SILENCE_MS.tight).toBeLessThan(SEGMENTATION_SILENCE_MS.balanced)
    expect(SEGMENTATION_SILENCE_MS.balanced).toBeLessThan(SEGMENTATION_SILENCE_MS.relaxed)
    expect(VOICE_API_PRESET_INFO.custom.requiresKey).toBe(false)
    expect(VOICE_API_PRESET_INFO.siliconflow.requiresKey).toBe(true)
  })

  it('bypasses system proxy automatically for domestic China and local hosts while keeping proxy for overseas APIs', () => {
    expect(shouldBypassVoiceProxy('https://api.siliconflow.cn/v1', 'auto')).toBe(true)
    expect(shouldBypassVoiceProxy('http://127.0.0.1:8080/v1', 'auto')).toBe(true)
    expect(shouldBypassVoiceProxy('http://localhost:9000/v1', 'auto')).toBe(true)
    expect(shouldBypassVoiceProxy('http://192.168.1.20:8000/v1', 'auto')).toBe(true)
    expect(shouldBypassVoiceProxy('https://api.groq.com/openai/v1', 'auto')).toBe(false)
    expect(shouldBypassVoiceProxy('https://api.openai.com/v1', 'auto')).toBe(false)
    expect(shouldBypassVoiceProxy('https://api.groq.com/openai/v1', 'direct')).toBe(true)
    expect(shouldBypassVoiceProxy('https://api.siliconflow.cn/v1', 'system')).toBe(false)
  })

  it('recognizes built-in free models accurately', () => {
    expect(isKnownFreeVoiceModel('siliconflow', 'FunAudioLLM/SenseVoiceSmall')).toBe(true)
    expect(isKnownFreeVoiceModel('siliconflow', 'TeleAI/TeleSpeechASR')).toBe(false)
    expect(isKnownFreeVoiceModel('groq', 'whisper-large-v3-turbo')).toBe(true)
    expect(isKnownFreeVoiceModel('openai', 'gpt-4o-mini-transcribe')).toBe(false)
  })
})
