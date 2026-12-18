import { describe, expect, it } from 'vitest'
import { LanguagePreference, resolveUiLocale, translatedText } from './localization'
import { LoginNotice, LoginPrompt, SettingField } from './source'
import { agentDescriptor, agentModeText } from './agents'

describe('interface locale', () => {
  it('uses simplified Chinese for Chinese systems and English for other systems', () => {
    for (const tag of ['zh', 'zh-CN', 'zh-TW', 'ZH-hant-HK']) expect(resolveUiLocale('system', [tag])).toBe('zh-CN')
    for (const tag of ['en-US', 'en-GB', 'ja-JP', 'de-DE']) expect(resolveUiLocale('system', [tag])).toBe('en')
    expect(resolveUiLocale('system', [])).toBe('en')
    expect(resolveUiLocale('system', ['en-US', 'zh-CN'])).toBe('en')
  })

  it('honors a manual language and accepts old or invalid preference values through the default', () => {
    expect(resolveUiLocale('en', ['zh-CN'])).toBe('en')
    expect(resolveUiLocale('zh-CN', ['en-US'])).toBe('zh-CN')
    expect(LanguagePreference.catch('system').parse(undefined)).toBe('system')
    expect(LanguagePreference.catch('system').parse('fr')).toBe('system')
  })
})

describe('provider presentation compatibility', () => {
  it('keeps old source fields unchanged and overlays only available English text', () => {
    const original = SettingField.parse({ key: 'query', type: 'text', label: '筛选', hint: '说明', required: true })
    expect(translatedText(original, 'en')).toEqual(original)
    const bilingual = SettingField.parse({ ...original, translations: { en: { label: 'Filter' } } })
    expect(translatedText(bilingual, 'en')).toMatchObject({ label: 'Filter', hint: '说明', key: 'query', required: true })
    expect(translatedText(bilingual, 'zh-CN')).toBe(bilingual)
  })

  it('carries sign-in prompts, choices, links, retry errors, and notices without changing values', () => {
    const prompt = LoginPrompt.parse({ kind: 'select', label: '选择', error: '错误', translations: { en: { label: 'Choose', error: 'Try again' } }, options: [{ value: 'value', label: '选项', translations: { en: { label: 'Option' } } }], link: { url: 'https://example.com', label: '链接', translations: { en: { label: 'Link' } } } })
    expect(translatedText(prompt, 'en')).toMatchObject({ label: 'Choose', error: 'Try again' })
    expect(translatedText(prompt.options![0]!, 'en')).toMatchObject({ value: 'value', label: 'Option' })
    expect(translatedText(prompt.link!, 'en')).toMatchObject({ url: 'https://example.com', label: 'Link' })
    const notice = LoginNotice.parse({ message: '登录中', code: 'code', translations: { en: { message: 'Signing in' } } })
    expect(translatedText(notice, 'en')).toMatchObject({ message: 'Signing in', code: 'code' })
  })
})

describe('Agent presentation', () => {
  it('localizes text while preserving execution rules and native mode names', () => {
    for (const agent of ['claude', 'codex', 'cursor'] as const) {
      const zh = agentDescriptor(agent)
      const en = agentDescriptor(agent, 'en')
      expect(en.capabilities).toBe(zh.capabilities)
      expect(en.startModes).toBe(zh.startModes)
      expect(en.defaultStartMode).toBe(zh.defaultStartMode)
      expect(en.environment.role).not.toMatch(/\p{Script=Han}/u)
    }
    expect(agentModeText('codex', 'readOnly', 'en')?.label).toBe('Read only')
    expect(agentModeText('cursor', 'readOnly', 'en')?.label).toBe('Ask')
    expect(agentModeText('cursor', 'auto', 'zh-CN')?.label).toBe('自动审核')
    expect(agentModeText('cursor', 'auto', 'en')?.label).toBe('Auto-review')
    expect(agentModeText('cursor', 'bypass', 'zh-CN')?.label).toBe('全部放行')
    expect(agentModeText('cursor', 'bypass', 'en')?.label).toBe('Allow everything')
    expect(agentModeText('codex', 'unknown', 'en')).toBeUndefined()
    expect(agentModeText('antigravity', 'auto', 'zh-CN')?.label).toBe('自动判断')
    expect(agentModeText('antigravity', 'plan', 'zh-CN')?.label).toBe('规划')
    expect(agentModeText('antigravity', 'bypass', 'zh-CN')?.label).toBe('全部放行')
    expect(agentModeText('antigravity', 'auto', 'en')?.label).toBe('Automatic')
    expect(agentModeText('antigravity', 'plan', 'en')?.label).toBe('Plan')
    expect(agentModeText('antigravity', 'bypass', 'en')?.label).toBe('Allow everything')
    for (const [agent, zhLabel, enLabel] of [
      ['qoder', 'Qoder（国际版）', 'Qoder (Global)'],
      ['qodercn', 'Qoder CN（国内版）', 'Qoder CN'],
      ['kiro', 'Kiro CLI', 'Kiro CLI']
    ] as const) {
      const zh = agentDescriptor(agent, 'zh-CN')
      const en = agentDescriptor(agent, 'en')
      expect(zh.label).toBe(zhLabel)
      expect(en.label).toBe(enLabel)
      expect(en.label).not.toMatch(/\p{Script=Han}/u)
      expect(en.environment.role).not.toMatch(/\p{Script=Han}/u)
      expect(en.environment.install).not.toMatch(/\p{Script=Han}/u)
      expect(en.environment.signIn).not.toMatch(/\p{Script=Han}/u)
      expect(en.usageWhere).not.toMatch(/\p{Script=Han}/u)
    }
  })

  it('provides localized outdated copy for every agent that checks version or protocol compatibility', () => {
    for (const agent of ['opencode', 'kimi', 'cursor', 'pi', 'gemini', 'omp', 'trae', 'hermes', 'antigravity', 'kiro'] as const) {
      const zh = agentDescriptor(agent, 'zh-CN').environment.outdated
      const en = agentDescriptor(agent, 'en').environment.outdated
      expect(zh?.status).toBeTruthy()
      expect(zh?.hint).toBeTruthy()
      expect(en?.status).toBeTruthy()
      expect(en?.hint).toBeTruthy()
      expect(en?.status).not.toMatch(/\p{Script=Han}/u)
      expect(en?.hint).not.toMatch(/\p{Script=Han}/u)
    }
  })
})
