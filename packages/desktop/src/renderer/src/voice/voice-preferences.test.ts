import { describe, expect, it } from 'vitest'
import { VOICE_API_PRESET_INFO } from '../../../shared/voice'
import { DEFAULT_VOICE_PREFERENCES, VoicePreferences } from './voice-preferences'

describe('voice preferences schema', () => {
  it('fills sensible defaults when storage is empty or partial', () => {
    const parsed = VoicePreferences.parse({})
    expect(parsed).toEqual(DEFAULT_VOICE_PREFERENCES)
    expect(parsed.showButton).toBe(false)
    expect(parsed.engine).toBe('local')
    expect(parsed.segmentation).toBe('balanced')
    expect(parsed.downloadSource).toBe('mirror')
    expect(parsed.apiPreset).toBe('siliconflow')
    expect(parsed.apiProxyMode).toBe('auto')
    expect(parsed.autoFallbackFree).toBe(true)
    expect(parsed.livePreview).toBe(true)
    expect(parsed.apiLivePreview).toBe(false)
    expect(parsed.apiBaseUrl).toBe(VOICE_API_PRESET_INFO.siliconflow.baseUrl)
  })

  it('recovers individual corrupted fields without wiping the rest', () => {
    const parsed = VoicePreferences.parse({
      engine: 'broken-engine',
      segmentation: 'relaxed',
      autoStopSeconds: 999,
      hotwords: 'SST => STT',
      showButton: false
    })
    expect(parsed.engine).toBe('local')
    expect(parsed.segmentation).toBe('relaxed')
    expect(parsed.autoStopSeconds).toBe(15)
    expect(parsed.hotwords).toBe('SST => STT')
    expect(parsed.showButton).toBe(false)
  })
})
