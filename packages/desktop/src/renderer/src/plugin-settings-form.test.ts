import { afterEach, describe, expect, it } from 'vitest'
import { PluginInfo, type PluginSettingsState } from '@antumi/protocol'
import { setLocale } from './i18n'
import { errorField, hasPluginSettings, initialForm, localizedField, pluginSettingsParts, settingsChange, settingsDirty, settingsErrors } from './plugin-settings-form'

afterEach(() => setLocale('zh-CN'))

const state: PluginSettingsState = {
  fields: [
    { key: 'name', type: 'text', label: '名称', translations: { en: { label: 'Name' } }, required: true },
    { key: 'endpoint', type: 'url', label: '地址', required: false },
    { key: 'mode', type: 'select', label: '模式', required: false, options: [{ value: 'a', label: '甲', translations: { en: { label: 'Alpha' } } }, { value: 'b', label: '乙' }] },
    { key: 'loud', type: 'boolean', label: '提醒', required: false },
    { key: 'token', type: 'secret', label: '令牌', required: true }
  ],
  values: { name: 'x', mode: 'a' },
  secrets: { token: true }
}

describe('plugin settings form', () => {
  it('starts from what core holds, a boolean off and a secret untouched', () => {
    expect(initialForm(state)).toEqual({ values: { name: 'x', endpoint: '', mode: 'a', loud: false }, secrets: { token: { edit: 'keep', value: '' } } })
  })

  it('changes nothing until something differs, then sends only that', () => {
    const form = initialForm(state)
    expect(settingsChange(state, form)).toEqual({})
    expect(settingsDirty(state, form)).toBe(false)
    form.values.name = 'y'
    form.values.loud = true
    expect(settingsChange(state, form)).toEqual({ name: 'y', loud: true })
  })

  it('replaces or clears a secret, and sends nothing for an empty replacement', () => {
    const form = initialForm(state)
    form.secrets.token = { edit: 'replace', value: '' }
    expect(settingsChange(state, form)).toEqual({})
    form.secrets.token = { edit: 'replace', value: 's3cret' }
    expect(settingsChange(state, form)).toEqual({ token: 's3cret' })
    form.secrets.token = { edit: 'clear', value: '' }
    expect(settingsChange(state, form)).toEqual({ token: null })
  })

  it('refuses at the field what core would: a required one empty, a bad address', () => {
    const form = initialForm(state)
    expect(settingsErrors(state, form)).toEqual({})
    form.values.name = ''
    form.values.endpoint = 'not a url'
    form.secrets.token = { edit: 'clear', value: '' }
    expect(Object.keys(settingsErrors(state, form)).sort()).toEqual(['endpoint', 'name', 'token'])
    form.secrets.token = { edit: 'replace', value: 'v' }
    expect(settingsErrors(state, form).token).toBeUndefined()
  })

  it('puts a refusal core words by label at its field', () => {
    expect(errorField('名称 为必填项', state.fields)).toBe('name')
    expect(errorField('地址 的值无效', state.fields)).toBe('endpoint')
    expect(errorField('插件没有设置项 x', state.fields)).toBeNull()
  })

  it('reads labels and option labels in the interface language', () => {
    const field = localizedField(state.fields[0]!, 'en')
    expect(field.label).toBe('Name')
    expect(localizedField(state.fields[2]!, 'en').options?.map((option) => option.label)).toEqual(['Alpha', '乙'])
    expect(localizedField(state.fields[0]!, 'zh-CN').label).toBe('名称')
  })
})

describe('what a plugin\'s settings hold', () => {
  const field = { key: 'token', type: 'secret', label: '令牌', required: true }
  const setup = { id: 'setup', label: '设置', entry: 'setup/index.html', placement: 'settings' }
  const reader = { id: 'reader', label: '阅读', entry: 'reader/index.html' }
  const info = (extra: Record<string, unknown>) => PluginInfo.parse({ id: 'demo.plugin', version: '1.0.0', enabled: true, sources: [], versions: ['1.0.0'], origin: { kind: 'bundled' }, problem: null, ...extra })
  const served = { settings: true, pages: true }

  it('offers 设置 for declared fields, a settings page, or both', () => {
    expect(pluginSettingsParts(info({ settings: [field] }), served)).toEqual({ fields: true, page: null })
    expect(pluginSettingsParts(info({ pages: [reader, setup] }), served)).toMatchObject({ fields: false, page: { id: 'setup' } })
    expect(pluginSettingsParts(info({ settings: [field], pages: [setup] }), served)).toMatchObject({ fields: true, page: { id: 'setup' } })
    expect(hasPluginSettings(pluginSettingsParts(info({ pages: [setup] }), served))).toBe(true)
    // A sidebar page alone, or nothing, is not settings.
    expect(hasPluginSettings(pluginSettingsParts(info({ pages: [reader] }), served))).toBe(false)
    expect(hasPluginSettings(pluginSettingsParts(info({}), served))).toBe(false)
  })

  it('offers no page a core does not serve, nor one of a plugin turned off', () => {
    expect(hasPluginSettings(pluginSettingsParts(info({ pages: [setup] }), { settings: true, pages: false }))).toBe(false)
    expect(hasPluginSettings(pluginSettingsParts(info({ pages: [setup], enabled: false }), served))).toBe(false)
    expect(pluginSettingsParts(info({ settings: [field], pages: [setup] }), { settings: false, pages: true })).toMatchObject({ fields: false, page: { id: 'setup' } })
  })
})
