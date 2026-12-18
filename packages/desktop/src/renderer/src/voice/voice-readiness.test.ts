import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_VOICE_PREFERENCES, type VoicePreferences } from './voice-preferences'
import { publishVoiceInstallState, publishVoiceSecretState, resetVoiceReadinessForTest, useVoiceReadiness } from './voice-readiness'

const installSpy = vi.fn(async () => null)
const secretSpy = vi.fn(async () => null)
const subscribeSpy = vi.fn(() => () => {})

beforeEach(() => {
  resetVoiceReadinessForTest()
  installSpy.mockClear()
  secretSpy.mockClear()
  subscribeSpy.mockClear()
  vi.stubGlobal('window', {
    antumi: {
      voiceTranscribe: async () => ({ ok: true, text: '', durationMs: 0 }),
      voiceInstallState: installSpy,
      voiceSecretState: secretSpy,
      onVoiceInstallState: subscribeSpy
    }
  })
})

afterEach(() => {
  resetVoiceReadinessForTest()
  vi.unstubAllGlobals()
})

function Probe({ prefs }: { prefs: VoicePreferences }) {
  const { ready } = useVoiceReadiness(prefs)
  return createElement('span', null, ready ? 'READY' : 'HIDDEN')
}

describe('useVoiceReadiness', () => {
  it('stays hidden and performs zero IPC calls when voice input is disabled by default', () => {
    const html = renderToStaticMarkup(createElement(Probe, { prefs: DEFAULT_VOICE_PREFERENCES }))
    expect(html).toContain('HIDDEN')
    expect(installSpy).not.toHaveBeenCalled()
    expect(secretSpy).not.toHaveBeenCalled()
    expect(subscribeSpy).not.toHaveBeenCalled()
  })

  it('requires both user opt-in and a ready engine (local installed, API key saved, or custom endpoint)', () => {
    const enabledLocal: VoicePreferences = { ...DEFAULT_VOICE_PREFERENCES, showButton: true, engine: 'local' }
    expect(renderToStaticMarkup(createElement(Probe, { prefs: enabledLocal }))).toContain('HIDDEN')

    publishVoiceInstallState({
      supported: true,
      platform: 'win32',
      arch: 'x64',
      runtimeInstalled: true,
      modelInstalled: true,
      ready: true,
      customModelDir: null,
      diskBytes: 100,
      downloading: false,
      stage: 'done',
      progress: 1,
      bytesDownloaded: 100,
      bytesTotal: 100,
      sourceLabel: null,
      error: null
    }, '')
    expect(renderToStaticMarkup(createElement(Probe, { prefs: enabledLocal }))).toContain('READY')

    const enabledApi: VoicePreferences = { ...DEFAULT_VOICE_PREFERENCES, showButton: true, engine: 'openai-compatible', apiPreset: 'siliconflow' }
    expect(renderToStaticMarkup(createElement(Probe, { prefs: enabledApi }))).toContain('HIDDEN')

    publishVoiceSecretState('siliconflow', { hasApiKey: true, encryptionAvailable: true })
    expect(renderToStaticMarkup(createElement(Probe, { prefs: enabledApi }))).toContain('READY')

    const enabledCustom: VoicePreferences = { ...DEFAULT_VOICE_PREFERENCES, showButton: true, engine: 'openai-compatible', apiPreset: 'custom' }
    expect(renderToStaticMarkup(createElement(Probe, { prefs: enabledCustom }))).toContain('READY')
  })
})
