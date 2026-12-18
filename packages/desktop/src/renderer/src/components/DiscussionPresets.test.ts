import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { DiscussionPreset, createRpcClient, type ChatCatalog, type ModelProvider, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core-store'
import { setLocale } from '../i18n'
import { DEFAULT_PREFERENCES, usePreferences } from '../preferences'
import { AgentsPageHeader } from './AgentsPageHeader'
import {
  DiscussionMemberModelPicker,
  applyMemberModelChoice,
  resolveMemberModelState
} from './DiscussionMemberModelPicker'
import { PresetEditor, presetEditorHeaderBack } from './DiscussionPresets'

vi.hoisted(() => {
  const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('window', { antumi: undefined, matchMedia, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('matchMedia', matchMedia)
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  const create = <T>(initializer?: StateCreator<T>) => {
    const wrap = (init: StateCreator<T>) => {
      const store = zustand.create(init)
      return Object.assign((selector?: (state: T) => unknown) => selector ? selector(store.getState()) : store.getState(), store)
    }
    return initializer ? wrap(initializer) : wrap
  }
  return { ...zustand, create }
})

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const send = vi.fn()
const connection = (features: readonly string[]): RpcConnection => ({ ...createRpcClient(send), features, close() {}, closed: Promise.resolve() })

const sampleCatalog: ChatCatalog = {
  models: [
    { id: 'claude-sonnet-4-5', label: 'Sonnet 4.5', description: null, isDefault: true, efforts: ['low', 'medium', 'high'] },
    { id: 'claude-opus-4-5', label: 'Opus 4.5', description: null, isDefault: false, efforts: ['high'] }
  ]
}

const sampleProvider: ModelProvider = {
  id: 'custom-provider',
  name: 'Custom Relay',
  preset: 'custom',
  anthropic: { baseUrl: 'https://relay.example.com', auth: 'api_key', env: {} },
  openai: null,
  models: [{ id: 'saved-unverified', label: 'Saved Unverified', contextWindow: null, maxOutput: null, efforts: [] }],
  defaultModel: 'saved-unverified',
  smallModel: 'saved-unverified',
  agents: ['claude'],
  hasKey: true,
  revision: 1,
  createdAt: 1,
  updatedAt: 1
}

beforeEach(() => {
  send.mockClear()
  useCore.setState({
    ...useCore.getInitialState(),
    connection: 'connected',
    rpc: connection(['discussion-formats', 'discussion-requirements', 'discussion-model-providers', 'discussion-presets'])
  }, true)
  usePreferences.setState(DEFAULT_PREFERENCES, true)
  setLocale('zh-CN')
})

describe('DiscussionPresets editor validation and header busy state', () => {
  it('opens and validates presets with Reviewer and reviewer without name clash while keeping chair and anonymous', () => {
    const preset = DiscussionPreset.parse({
      id: id(1),
      name: 'Cased Members',
      members: [
        { agent: 'claude', name: 'Reviewer', role: 'Primary' },
        { agent: 'codex', name: 'reviewer', role: 'Secondary' }
      ],
      chair: 1,
      format: 'review',
      maxRounds: 3,
      anonymous: true,
      requirements: 'Check edge cases',
      createdAt: 1,
      updatedAt: 2
    })

    const html = renderToStaticMarkup(createElement(PresetEditor, {
      preset,
      seed: null,
      onCancel: () => {},
      onSaved: () => {}
    }))

    expect(html).toContain('value="Reviewer"')
    expect(html).toContain('value="reviewer"')
    expect(html).not.toContain('discussion-draft-error')
    expect(html).toContain('<button class="button primary" type="submit">')
  })

  it('opens a saved config with exact member name duplicates and allows saving', () => {
    const preset: DiscussionPreset = {
      id: id(2),
      name: 'Exact Duplicate Members',
      members: [
        { agent: 'claude', name: 'Reviewer', role: 'Primary' },
        { agent: 'codex', name: 'Reviewer', role: 'Secondary' }
      ],
      chair: 1,
      description: '',
      format: 'roundtable',
      maxRounds: 2,
      anonymous: false,
      requirements: '',
      createdAt: 1,
      updatedAt: 2
    }
    const html = renderToStaticMarkup(createElement(PresetEditor, {
      preset,
      seed: null,
      onCancel: () => {},
      onSaved: () => {}
    }))

    expect(html.match(/value="Reviewer"/g)).toHaveLength(2)
    expect(html).not.toContain('discussion-draft-error')
    expect(html).toContain('<button class="button primary" type="submit">')
  })

  it('disables the header back and close buttons while saving a preset', () => {
    const backBusy = presetEditorHeaderBack(true, true, () => {})
    const htmlBusy = renderToStaticMarkup(createElement(AgentsPageHeader, {
      title: 'Edit Test',
      back: backBusy,
      closeDisabled: true
    }))
    expect(htmlBusy).toContain('aria-label="返回群聊配置"')
    expect(htmlBusy).toMatch(/aria-label="返回群聊配置"[^>]*disabled=""/)
    expect(htmlBusy).toMatch(/aria-label="关闭"[^>]*disabled=""/)

    const backIdle = presetEditorHeaderBack(true, false, () => {})
    const htmlIdle = renderToStaticMarkup(createElement(AgentsPageHeader, {
      title: 'Edit Test',
      back: backIdle
    }))
    expect(htmlIdle).not.toMatch(/aria-label="返回群聊配置"[^>]*disabled=""/)
    expect(htmlIdle).not.toMatch(/aria-label="关闭"[^>]*disabled=""/)
  })
})

describe('DiscussionMemberModelPicker invalid, missing-provider, unverified, and loading model states', () => {
  it('distinguishes loading, missing provider, unreadable catalog, and confirmed retired model IDs', () => {
    expect(resolveMemberModelState({
      catalog: undefined,
      model: 'claude-3-retired',
      modelProvider: undefined,
      provider: null,
      providersSupported: true
    })).toEqual({ kind: 'loading', savedModel: 'claude-3-retired' })

    expect(resolveMemberModelState({
      catalog: undefined,
      model: 'claude-sonnet-4-5',
      modelProvider: 'removed-provider',
      provider: null,
      providersSupported: true
    })).toEqual({ kind: 'provider-unavailable', savedModel: 'claude-sonnet-4-5' })

    expect(resolveMemberModelState({
      catalog: null,
      model: 'saved-unverified',
      modelProvider: 'custom-provider',
      provider: sampleProvider,
      providersSupported: true
    })).toEqual({ kind: 'catalog-unavailable', savedModel: 'saved-unverified' })

    expect(resolveMemberModelState({
      catalog: sampleCatalog,
      model: 'claude-3-retired',
      effort: 'high',
      modelProvider: undefined,
      provider: null,
      providersSupported: true
    })).toMatchObject({
      kind: 'model-unavailable',
      savedModel: 'claude-3-retired',
      defaultModel: sampleCatalog.models[0]
    })

    expect(resolveMemberModelState({
      catalog: sampleCatalog,
      model: 'claude-opus-4-5',
      effort: 'low',
      modelProvider: undefined,
      provider: null,
      providersSupported: true
    })).toMatchObject({
      kind: 'ready',
      savedModel: 'claude-opus-4-5',
      modelId: 'claude-opus-4-5',
      effort: undefined
    })
  })

  it('displays exact saved model IDs with warning tone rather than falling back to default label', () => {
    const loadingHtml = renderToStaticMarkup(createElement(DiscussionMemberModelPicker, {
      agent: 'claude',
      member: { model: 'claude-3-retired' },
      catalog: undefined,
      provider: null,
      providersSupported: true,
      onChange: () => {}
    }))
    expect(loadingHtml).toContain('claude-3-retired')
    expect(loadingHtml).toContain('正在读取模型')
    expect(loadingHtml).not.toContain('默认模型')

    const providerGoneHtml = renderToStaticMarkup(createElement(DiscussionMemberModelPicker, {
      agent: 'claude',
      member: { modelProvider: 'missing-provider', model: 'relay-model-x' },
      catalog: undefined,
      provider: null,
      providersSupported: true,
      onChange: () => {}
    }))
    expect(providerGoneHtml).toContain('relay-model-x')
    expect(providerGoneHtml).toContain('data-tone="warning"')
    expect(providerGoneHtml).toContain('这个服务商已删除或不再服务该 Agent')

    const catalogDownHtml = renderToStaticMarkup(createElement(DiscussionMemberModelPicker, {
      agent: 'claude',
      member: { model: 'saved-model-offline' },
      catalog: null,
      provider: null,
      providersSupported: true,
      onChange: () => {}
    }))
    expect(catalogDownHtml).toContain('<span class="chat-picker-value">saved-model-offline</span>')
    expect(catalogDownHtml).toContain('data-tone="warning"')
    expect(catalogDownHtml).toContain('暂时无法读取可用模型列表')
    expect(catalogDownHtml).not.toContain('>默认模型<')

    const retiredHtml = renderToStaticMarkup(createElement(DiscussionMemberModelPicker, {
      agent: 'claude',
      member: { model: 'claude-3-retired', effort: 'high' },
      catalog: sampleCatalog,
      provider: null,
      providersSupported: true,
      onChange: () => {}
    }))
    expect(retiredHtml).toContain('claude-3-retired')
    expect(retiredHtml).toContain('data-tone="warning"')
    expect(retiredHtml).toContain('可能已下架')
    expect(retiredHtml).not.toContain('>Sonnet 4.5<')
  })

  it('allows explicitly switching to default model or available model without mutating stored preset until save', () => {
    const stored = DiscussionPreset.parse({
      id: id(9),
      name: 'Retired Model Preset',
      members: [
        { agent: 'claude', model: 'claude-3-retired', effort: 'high', name: 'A', role: '' },
        { agent: 'codex', name: 'B', role: '' }
      ],
      chair: 0,
      createdAt: 1,
      updatedAt: 2
    })
    useCore.setState({ discussionPresets: [stored] })

    renderToStaticMarkup(createElement(PresetEditor, {
      preset: stored,
      seed: null,
      onCancel: () => {},
      onSaved: () => {}
    }))
    expect(send).not.toHaveBeenCalled()
    expect(useCore.getState().discussionPresets[0]?.members[0]?.model).toBe('claude-3-retired')

    const cleared = applyMemberModelChoice(
      { model: 'claude-3-retired', effort: 'high' },
      '',
      sampleCatalog
    )
    expect(cleared).toEqual({ model: undefined, effort: undefined })

    const choseDefault = applyMemberModelChoice(
      { model: 'claude-3-retired', effort: 'high' },
      'claude-sonnet-4-5',
      sampleCatalog
    )
    expect(choseDefault).toEqual({ model: 'claude-sonnet-4-5', effort: 'high' })

    const choseOpus = applyMemberModelChoice(
      { model: 'claude-3-retired', effort: 'low' },
      'claude-opus-4-5',
      sampleCatalog
    )
    expect(choseOpus).toEqual({ model: 'claude-opus-4-5', effort: undefined })
  })

  it('displays configured defaultSelection when member has no explicit model override', () => {
    const html = renderToStaticMarkup(createElement(DiscussionMemberModelPicker, {
      agent: 'claude',
      member: {},
      catalog: sampleCatalog,
      provider: null,
      providersSupported: true,
      defaultSelection: { model: 'claude-opus-4-5', effort: 'high' },
      onChange: () => {}
    }))
    expect(html).toContain('Opus 4.5')
    expect(html).toContain('高')
    expect(html).not.toContain('Sonnet 4.5')
  })
})
