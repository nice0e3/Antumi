import { describe, expect, it } from 'vitest'
import CATALOG from './fixtures/model-catalog.json' with { type: 'json' }
import { chooseOption, configOptions, modelEfforts, parseRaccoonCatalog, raccoonChatCatalog, raccoonProfile, sessionMeta, settleChoice } from './raccoon-models'

// The shape of model_catalog's answer (data.categories[].models[]), trimmed to what is read; synthetic.
const thinking = CATALOG.data.categories[0]!.models[0]!.params!.raccoon_thinking

describe('Raccoon model catalog', () => {
  const models = parseRaccoonCatalog(CATALOG)

  it('lists visible models once, with only a thinking capability box-agent takes', () => {
    expect(models.map((model) => [model.id, model.name, model.contextWindow, Boolean(model.thinking)])).toEqual([
      ['sn-pro', 'SenseNova Pro', 200_000, true],
      ['sn-flash', 'Flash', 128_000, true],
      ['sn-plain', 'sn-plain', null, false]
    ])
    expect(parseRaccoonCatalog({ data: null })).toEqual([])
  })

  it('names its levels as Antumi names efforts', () => {
    expect(modelEfforts(models[0]!)).toEqual(['none', 'minimal', 'medium', 'max'])
    expect(modelEfforts(models[1]!)).toEqual(['minimal', 'medium', 'max'])
    expect(raccoonChatCatalog(models).models[0]).toEqual({ id: 'sn-pro', label: 'SenseNova Pro', description: null, efforts: ['none', 'minimal', 'medium', 'max'], isDefault: true, contextWindow: 200_000 })
  })

  it('settles a wanted choice on what the catalog has', () => {
    expect(settleChoice({}, models)).toEqual({ mode: 'default', model: 'sn-pro', effort: 'none' })
    expect(settleChoice({ mode: 'full_access', model: 'sn-flash', effort: 'none' }, models)).toEqual({ mode: 'full_access', model: 'sn-flash', effort: 'minimal' })
    expect(settleChoice({ mode: 'nonsense', model: 'gone' }, [])).toEqual({ mode: 'default', model: null, effort: null })
  })

  it('binds the model to Antumi\'s profile with its thinking level and permission mode', () => {
    const { revision, registry } = raccoonProfile(models, '/home/raccoon/config/auth.json')
    expect(registry).toEqual({ version: 1, profiles: { [revision]: expect.objectContaining({
      profileId: 'antumi', profileRevision: revision, provider: 'openai', apiKey: 'box-agent-auth-json', authFile: '/home/raccoon/config/auth.json',
      defaultModel: 'sn-pro', raccoonThinkingModels: { 'sn-pro': thinking, 'sn-flash': expect.objectContaining({ can_disable: false }) }
    }) } })
    expect(raccoonProfile(models, '/home/raccoon/config/auth.json').revision).toBe(revision)
    expect(sessionMeta({ mode: 'unrestricted_filesystem', model: 'sn-pro', effort: 'medium' }, models, revision)).toEqual({
      permission_mode: 'unrestricted_filesystem',
      llm_binding: { source: 'profile', version: 2, profileId: 'antumi', profileRevision: revision, routingMode: 'manual', model: 'sn-pro', contextWindow: 200_000 },
      raccoon_thinking_level: 'level_3'
    })
    expect(sessionMeta({ mode: 'default', model: 'sn-plain', effort: null }, models, revision)).toEqual({
      permission_mode: 'default',
      llm_binding: { source: 'profile', version: 2, profileId: 'antumi', profileRevision: revision, routingMode: 'manual', model: 'sn-plain' }
    })
    expect(sessionMeta({ mode: 'default', model: null, effort: null }, [], null)).toEqual({ permission_mode: 'default' })
  })

  it('offers the session config Antumi reads, and takes values from it', () => {
    const choice = settleChoice({ model: 'sn-pro', effort: 'medium' }, models)
    expect(configOptions(choice, models)).toEqual([
      expect.objectContaining({ id: 'mode', category: 'mode', currentValue: 'default', options: [expect.objectContaining({ value: 'default' }), expect.objectContaining({ value: 'unrestricted_filesystem' }), expect.objectContaining({ value: 'full_access' })] }),
      expect.objectContaining({ id: 'model', category: 'model', currentValue: 'sn-pro', options: [
        { value: 'sn-pro', name: 'SenseNova Pro', contextWindow: 200_000, efforts: ['none', 'minimal', 'medium', 'max'] },
        { value: 'sn-flash', name: 'Flash', contextWindow: 128_000, efforts: ['minimal', 'medium', 'max'] },
        { value: 'sn-plain', name: 'sn-plain', efforts: [] }
      ] }),
      expect.objectContaining({ id: 'effort', category: 'thought_level', currentValue: 'medium', options: [{ value: 'none', name: '关闭' }, { value: 'minimal', name: '轻' }, { value: 'medium', name: '中' }, { value: 'max', name: '深' }] })
    ])
    expect(chooseOption(choice, 'model', 'sn-flash', models)).toEqual({ mode: 'default', model: 'sn-flash', effort: 'medium' })
    expect(chooseOption(choice, 'model', 'sn-plain', models)).toEqual({ mode: 'default', model: 'sn-plain', effort: null })
    expect(chooseOption(choice, 'effort', 'low', models)).toBeNull()
    expect(chooseOption(choice, 'mode', 'full_access', models)).toEqual({ ...choice, mode: 'full_access' })
    expect(chooseOption(choice, 'mode', 'bypassPermissions', models)).toBeNull()
  })
})
