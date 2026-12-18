import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { StateCreator } from 'zustand'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { usePreferences } from '../preferences'
import { DEFAULT_VOICE_PREFERENCES } from '../voice/voice-preferences'
import { VoiceSettings } from './VoiceSettings'

vi.hoisted(() => {
  vi.stubGlobal('window', {
    antumi: {
      platform: 'win32',
      voiceTranscribe: async () => ({ ok: true, text: '', durationMs: 0 }),
      voiceInstallState: async () => null,
      voiceSecretState: async () => null,
      onVoiceInstallState: () => () => {}
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  })
  vi.stubGlobal('navigator', { userAgent: 'Win', platform: 'Win32' })
})
vi.mock('zustand', async (load) => {
  const zustand = await load<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

beforeEach(() => {
  usePreferences.setState({ voice: DEFAULT_VOICE_PREFERENCES })
})

describe('VoiceSettings', () => {
  it('renders local offline engine controls, China mirror options, and manual download links by default', () => {
    const html = renderToStaticMarkup(createElement(VoiceSettings))
    expect(html).toContain('SenseVoiceSmall')
    expect(html).toContain('HF-Mirror')
    expect(html).toContain('ModelScope')
    expect(html).toContain('GitHub')
    expect(html).toContain('停顿自动断句灵敏度')
    expect(html).toContain('自定义术语纠偏')
  })

  it('renders OpenAI-compatible API preset controls, real-name note, proxy policy, quota status, failover toggle, and live preview toggle when switched to api mode', () => {
    usePreferences.setState({ voice: { ...DEFAULT_VOICE_PREFERENCES, engine: 'openai-compatible' } })
    const html = renderToStaticMarkup(createElement(VoiceSettings))
    expect(html).toContain('硅基流动 SiliconFlow')
    expect(html).toContain('实名认证')
    expect(html).toContain('网络代理策略')
    expect(html).toContain('免费额度与余额')
    expect(html).toContain('尚未配置 API Key')
    expect(html).toContain('额度耗尽自动切换免费引擎')
    expect(html).toContain('Groq（未配 Key）')
    expect(html).toContain('录音时实时预览')
    expect(html).toContain('https://api.siliconflow.cn/v1')
    expect(html).toContain('FunAudioLLM/SenseVoiceSmall')
    expect(html).toContain('测试连接')

    usePreferences.setState({ voice: { ...DEFAULT_VOICE_PREFERENCES, engine: 'openai-compatible', apiPreset: 'groq' } })
    const groqHtml = renderToStaticMarkup(createElement(VoiceSettings))
    expect(groqHtml).toContain('地区限制')
    expect(groqHtml).toContain('console.groq.com')
  })
})
