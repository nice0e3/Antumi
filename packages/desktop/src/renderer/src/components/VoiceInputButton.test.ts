import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { VoiceInputHandle } from '../voice/use-voice-input'
import { VoiceErrorNotice, VoiceInputButton, VoicePreviewBar } from './VoiceInputButton'

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  vi.stubGlobal('navigator', { userAgent: 'Win', platform: 'Win32' })
})

function stubVoice(patch: Partial<VoiceInputHandle> = {}): VoiceInputHandle {
  return {
    visible: true,
    active: false,
    disabled: false,
    snapshot: {
      phase: 'idle',
      elapsedSec: 0,
      pendingSegments: 0,
      committedSegments: 0,
      interimText: '',
      fallbackNotice: null,
      missingFallbackPresets: [],
      localFallbackReady: null,
      errorCode: null,
      errorMessage: null
    },
    installState: null,
    setupOpen: false,
    setSetupOpen() {},
    triggerMode: 'toggle',
    engine: 'local',
    errorText: null,
    noticeTone: 'warning',
    subscribeMeter: () => () => {},
    getMeter: () => ({ level: 0, speaking: false }),
    async start() { return true },
    async stop() {},
    async cancel() {},
    async toggle() {},
    async beginDownload() {},
    async abortDownload() {},
    clearError() {},
    onKeyDown() { return false },
    ...patch
  }
}

describe('VoiceInputButton', () => {
  it('renders a compact microphone button in idle state and hides when disabled by preference/platform', () => {
    expect(renderToStaticMarkup(createElement(VoiceInputButton, { voice: stubVoice({ visible: false }) }))).toBe('')
    const idle = renderToStaticMarkup(createElement(VoiceInputButton, { voice: stubVoice() }))
    expect(idle).toContain('chat-voice-button')
    expect(idle).toContain('data-phase="idle"')
    expect(idle).not.toContain('chat-voice-meter')
  })

  it('renders live 3-bar level meter, elapsed timer and cancel action while listening and transcribing', () => {
    const listening = renderToStaticMarkup(createElement(VoiceInputButton, {
      voice: stubVoice({
        active: true,
        getMeter: () => ({ level: 0.75, speaking: true }),
        snapshot: {
          phase: 'listening',
          elapsedSec: 65,
          pendingSegments: 0,
          committedSegments: 1,
          interimText: '',
          fallbackNotice: null,
          missingFallbackPresets: [],
          localFallbackReady: null,
          errorCode: null,
          errorMessage: null
        }
      })
    }))
    expect(listening).toContain('data-phase="listening"')
    expect(listening).toContain('chat-voice-meter')
    expect(listening).toContain('1:05')
    expect(listening).toContain('chat-voice-cancel')

    const transcribing = renderToStaticMarkup(createElement(VoiceInputButton, {
      voice: stubVoice({
        active: true,
        snapshot: {
          phase: 'transcribing',
          elapsedSec: 5,
          pendingSegments: 1,
          committedSegments: 0,
          interimText: '',
          fallbackNotice: null,
          missingFallbackPresets: [],
          localFallbackReady: null,
          errorCode: null,
          errorMessage: null
        }
      })
    }))
    expect(transcribing).toContain('data-phase="transcribing"')
    expect(transcribing).toContain('chat-voice-cancel')
  })

  it('renders live preview bar only while interim recognition text is available', () => {
    expect(renderToStaticMarkup(createElement(VoicePreviewBar, { voice: stubVoice() }))).toBe('')
    const preview = renderToStaticMarkup(createElement(VoicePreviewBar, {
      voice: stubVoice({
        active: true,
        snapshot: {
          phase: 'listening',
          elapsedSec: 3,
          pendingSegments: 0,
          committedSegments: 0,
          interimText: '帮我检查一下代理延迟',
          fallbackNotice: null,
          missingFallbackPresets: [],
          localFallbackReady: null,
          errorCode: null,
          errorMessage: null
        }
      })
    }))
    expect(preview).toContain('chat-voice-preview')
    expect(preview).toContain('实时预览')
    expect(preview).toContain('帮我检查一下代理延迟')
  })

  it('renders error notice with a direct link to voice settings when transcription fails or auto-switches', () => {
    const html = renderToStaticMarkup(createElement(VoiceErrorNotice, {
      voice: stubVoice({ errorText: '未获得麦克风权限', noticeTone: 'warning' })
    }))
    expect(html).toContain('chat-voice-notice')
    expect(html).toContain('data-tone="warning"')
    expect(html).toContain('未获得麦克风权限')
    expect(html).toContain('打开语音设置')

    const info = renderToStaticMarkup(createElement(VoiceErrorNotice, {
      voice: stubVoice({ errorText: '「硅基流动」免费额度已用尽或限流，已自动切换至「Groq」继续转写。', noticeTone: 'info' })
    }))
    expect(info).toContain('data-tone="info"')
    expect(info).toContain('自动切换')
  })
})
