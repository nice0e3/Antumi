import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createRpcClient, type ChatItem, type Conversation } from '@antumi/protocol'
import { useAgentCatalog } from '../agent-models'
import { useCore } from '../core-store'
import { t } from '../i18n'
import { ChatOptionsBar, effortOption, serviceTierOptions, switchesProvider } from './ChatOptionsBar'

vi.mock('../agent-models', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../agent-models')>()
  const useAgentCatalog = vi.fn()
  return {
    ...actual,
    useAgentCatalog,
    useAgentCatalogState: vi.fn((...args: Parameters<typeof actual.useAgentCatalog>) => ({
      catalog: useAgentCatalog(...args),
      refreshing: false,
      refreshFailed: false
    }))
  }
})
vi.mock('../core-store', async (importOriginal) => {
  const store = await importOriginal<typeof import('../core-store')>()
  const useCore = Object.assign(<T>(select: (state: ReturnType<typeof store.useCore.getState>) => T) => select(store.useCore.getState()), store.useCore)
  return { ...store, useCore }
})

const conversation: Conversation = {
  id: 'imported', title: 'Imported session', titleLocked: false, agent: 'zcode',
  workspacePath: '/repo', projectPaths: [], managedWorkspace: false, sessionId: null,
  createdAt: 0, updatedAt: 0,
  chatOptions: { permissionMode: null, model: 'zai/flash', effort: null, account: null }
}
const state: Extract<ChatItem, { kind: 'state' }> = {
  id: 'state', stageId: 'imported', at: 0, revision: 1, kind: 'state',
  permissionMode: null, permissionModes: [], model: null, models: [], effort: null,
  context: null, todos: [], activity: null, turnUsage: null, queued: null, queue: [], steerable: false, commands: []
}
const model = { id: 'zai/flash', label: 'GLM Flash', description: null, efforts: [], isDefault: true }

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  vi.mocked(useAgentCatalog).mockReset().mockReturnValue({ models: [model] })
})

describe('models before an imported session resumes', () => {
  it.each([state, null])('offers the catalog when the transcript has no model list (%j)', (state) => {
    const html = renderToStaticMarkup(createElement(ChatOptionsBar, { conversation, state }))
    expect(html).toContain('GLM Flash')
    expect(useAgentCatalog).toHaveBeenCalledWith('zcode', true, null, undefined, undefined)
  })

  it('keeps an unavailable selected provider in catalog requests instead of using native models', () => {
    const providerId = '00000000-0000-4000-8000-000000000123'
    renderToStaticMarkup(createElement(ChatOptionsBar, { conversation: { ...conversation, modelProvider: providerId }, state: null }))
    expect(useAgentCatalog).toHaveBeenCalledWith('zcode', true, null, providerId, undefined)
  })

  it('discards stale stage models after a provider switch that still needs to restart', () => {
    const render = (selected: string | null) => renderToStaticMarkup(createElement(ChatOptionsBar, {
      conversation: { ...conversation, providerChangePending: true, chatOptions: { permissionMode: null, model: selected, effort: null, account: null } },
      state: { ...state, model: 'stale-provider-model', models: [{ ...model, id: 'stale-provider-model', label: 'Old provider model' }] }
    }))
    const html = render(null)
    expect(html).toContain('默认模型')
    expect(html).not.toContain('Old provider model')
    expect(render('zai/flash')).toContain('GLM Flash')
    expect(useAgentCatalog).toHaveBeenCalledWith('zcode', true, null, undefined, undefined)
  })

  it('keeps a stopped stage’s model list when it already has one', () => {
    const html = renderToStaticMarkup(createElement(ChatOptionsBar, { conversation, state: { ...state, models: [{ ...model, label: 'Stage model' }] } }))
    expect(html).toContain('Stage model')
    expect(html).not.toContain('GLM Flash')
    expect(useAgentCatalog).toHaveBeenCalledWith('zcode', false, null, undefined, undefined)
  })

  it('takes a stopped chat’s models from the catalog where its stage listed levels only for the model it ran', () => {
    const opencode = { ...conversation, agent: 'opencode' as const }
    const stage = { ...state, models: [{ ...model, label: 'Stage model' }] }
    const html = renderToStaticMarkup(createElement(ChatOptionsBar, { conversation: opencode, state: stage }))
    expect(html).toContain('GLM Flash')
    expect(html).not.toContain('Stage model')
    expect(useAgentCatalog).toHaveBeenCalledWith('opencode', true, null, undefined, undefined)

    // Until the catalog arrives, the stage's list stands in.
    vi.mocked(useAgentCatalog).mockReturnValue(undefined)
    expect(renderToStaticMarkup(createElement(ChatOptionsBar, { conversation: opencode, state: stage }))).toContain('Stage model')
  })

  it('takes live model choices only from the running agent', () => {
    const html = renderToStaticMarkup(createElement(ChatOptionsBar, { conversation: { ...conversation, sessionId: 'running' }, state }))
    expect(html).not.toContain('GLM Flash')
    expect(useAgentCatalog).toHaveBeenCalledWith('zcode', false, null, undefined, undefined)
  })

  it('labels the selected default effort in the model picker', () => {
    const html = renderToStaticMarkup(createElement(ChatOptionsBar, {
      conversation: { ...conversation, agent: 'dsh', sessionId: 'running' },
      state: { ...state, model: model.id, models: [{ ...model, efforts: ['default', 'high'] }], effort: 'default' }
    }))
    expect(html).toContain('class="chat-picker-suffix"> · 默认</span>')
  })
})

describe('switchesProvider', () => {
  const features = ['provider-selection-v2']
  const own = { ...conversation, agent: 'claude' as const }

  it('offers switching in an ordinary conversation of an agent that takes providers', () => {
    expect(switchesProvider(own, features)).toBe(true)
  })

  it('leaves the route badge where the provider is inherited, unsupported or the core is older', () => {
    expect(switchesProvider({ ...own, squadRunId: 'run' }, features)).toBe(false)
    expect(switchesProvider({ ...own, helperOf: 'parent' }, features)).toBe(false)
    expect(switchesProvider({ ...own, discussionId: 'talk' }, features)).toBe(false)
    expect(switchesProvider({ ...own, agent: 'cursor' }, features)).toBe(false)
    expect(switchesProvider(own, [])).toBe(false)
  })
})

it('uses the composer permission picker for a pending source repair even when analysis is read-only', () => {
  const html = renderToStaticMarkup(createElement(ChatOptionsBar, {
    conversation: { ...conversation, workspaceReadOnly: true, chatOptions: undefined },
    state: { ...state, permissionMode: 'readOnly', permissionModes: ['readOnly'] },
    repairPermission: { value: 'bypass', options: [{ value: 'bypass', label: '全部放行' }], disabled: false, onChange() {} }
  }))
  expect(html).toMatch(/<button(?![^>]*\bdisabled\b)[^>]*aria-label="执行权限[^"]*全部放行"/)
  expect(html).not.toContain('aria-label="权限模式')
})

it('says beside the repair picker which mode the agent is set to', () => {
  const html = renderToStaticMarkup(createElement(ChatOptionsBar, {
    conversation: { ...conversation, workspaceReadOnly: true, chatOptions: undefined },
    state,
    repairPermission: { value: 'ask', note: '「执行员」设为：逐项确认', options: [{ value: 'ask', label: '逐项确认' }], disabled: false, onChange() {} }
  }))
  expect(html).toContain('「执行员」设为：逐项确认')
})

describe('a team member at work', () => {
  const member: Conversation = { ...conversation, agent: 'claude', sessionId: 'session', squadRunId: '33333333-3333-4333-8333-333333333333' }
  const working = { ...state, permissionMode: 'acceptEdits', permissionModes: ['ask', 'acceptEdits', 'bypass'], models: [model], model: model.id }

  it('shows only its mode in the steer box', () => {
    const html = renderToStaticMarkup(createElement(ChatOptionsBar, { conversation: member, state: working, permissionOnly: true }))
    expect(html).toContain('aria-label="权限模式：自动接受编辑"')
    expect(html).not.toContain('GLM Flash')
  })
})

describe('effort options', () => {
  it('names the persistent level and says it keeps working for hours', () => {
    expect(effortOption('persistent')).toEqual({ value: 'persistent', label: t('ChatOptionsBar.persistent'), description: t('ChatOptionsBar.persistentHint') })
  })

  it('gives the other levels a label only, and shows an unknown one as it came', () => {
    expect(effortOption('high')).toEqual({ value: 'high', label: t('ChatOptionsBar.high'), description: null })
    expect(effortOption('turbo')).toEqual({ value: 'turbo', label: 'turbo', description: null })
  })
})

describe('speed tier', () => {
  const tiers = [{ id: 'priority', name: 'Fast', description: '2x speed' }]

  it('uses the current provider declaration for a stopped chat even when the stage has the same model', () => {
    const id = '00000000-0000-4000-8000-000000000123'
    const sol = { ...model, id: 'gpt-6.3-astra', label: 'gpt-6.3-astra', efforts: ['low', 'high'] }
    useCore.setState({
      rpc: { ...createRpcClient(() => {}), features: ['chat-service-tier', 'provider-models-current'], close() {}, closed: new Promise(() => {}) },
      modelProviders: [{ id, name: 'Example', agents: ['codex'], preset: 'custom', hasKey: true, revision: 1, createdAt: 0, updatedAt: 0,
        anthropic: null, openai: { responsesUrl: 'https://example.org/v1/responses', chatUrl: null },
        models: [{ ...sol, fast: true, contextWindow: null, maxOutput: null }], defaultModel: sol.id, smallModel: sol.id }]
    })
    const chat: Conversation = { ...conversation, agent: 'codex', modelProvider: id, chatOptions: { permissionMode: null, model: sol.id, effort: 'high' } }
    const stage = { ...state, model: sol.id, models: [sol] }
    vi.mocked(useAgentCatalog).mockReturnValue({ models: [{ ...sol, serviceTiers: tiers }] })
    const render = () => renderToStaticMarkup(createElement(ChatOptionsBar, { conversation: chat, state: stage }))
    expect(render()).toContain(t('AgentProfiles.defaultSpeed'))
    vi.mocked(useAgentCatalog).mockReturnValue({ models: [sol] })
    expect(render()).not.toContain(t('AgentProfiles.defaultSpeed'))
  })

  it('shows the default-following speed until Codex reports its tier', () => {
    useCore.setState({
      rpc: { ...createRpcClient(() => {}), features: ['chat-service-tier'], close() {}, closed: new Promise(() => {}) }
    })
    const sol = { ...model, id: 'sol', label: 'Sol', serviceTiers: tiers }
    vi.mocked(useAgentCatalog).mockReturnValue({ models: [sol] })
    const draft: Conversation = { ...conversation, agent: 'codex', chatOptions: { permissionMode: null, model: null, effort: null } }
    const running = { ...draft, sessionId: 'session' }
    const stage = { ...state, model: sol.id, models: [sol] }
    const speedLabel = t('AgentProfiles.speed')
    const followsDefault = `aria-label="${speedLabel}：${t('AgentProfiles.defaultSpeed')}"`

    expect(renderToStaticMarkup(createElement(ChatOptionsBar, { conversation: draft, state: null }))).toContain(followsDefault)
    expect(renderToStaticMarkup(createElement(ChatOptionsBar, { conversation: running, state: stage }))).toContain(followsDefault)
    expect(renderToStaticMarkup(createElement(ChatOptionsBar, { conversation: running, state: { ...stage, serviceTier: 'priority' } }))).toContain(`aria-label="${speedLabel}：Fast"`)
    expect(renderToStaticMarkup(createElement(ChatOptionsBar, { conversation: running, state: { ...stage, serviceTier: 'default' } }))).toContain(`aria-label="${speedLabel}：Standard"`)
  })

  it('offers Standard and the model’s tiers for Codex on its own account', () => {
    expect(serviceTierOptions(true, 'codex', false, { serviceTiers: tiers })).toEqual([
      { value: 'default', label: 'Standard' }, { value: 'priority', label: 'Fast', description: '2x speed' }])
    expect(serviceTierOptions(true, 'codex', false, { serviceTiers: [] })).toEqual([{ value: 'default', label: 'Standard' }])
  })

  it('offers Fast and a way back to provider defaults only where declared', () => {
    expect(serviceTierOptions(true, 'codex', true, { serviceTiers: tiers })?.map((option) => option.value)).toEqual(['inherit', 'default', 'priority'])
    expect(serviceTierOptions(true, 'codex', true, {})).toBeNull()
  })

  it('offers none on an older core, another agent or a model with no tiers', () => {
    expect(serviceTierOptions(false, 'codex', false, { serviceTiers: tiers })).toBeNull()
    expect(serviceTierOptions(true, 'gemini', false, { serviceTiers: tiers })).toBeNull()
    expect(serviceTierOptions(true, 'codex', false, {})).toBeNull()
  })
})

describe('installed-agent default models on stopped conversations', () => {
  const models = [
    { id: 'haiku', label: 'Claude Haiku', description: null, efforts: ['low'], isDefault: true },
    { id: 'opus', label: 'Claude Opus', description: null, efforts: ['low', 'high'], isDefault: false }
  ]
  const unpicked: Conversation = {
    ...conversation,
    agent: 'claude',
    chatOptions: { permissionMode: null, model: null, effort: null, account: null }
  }

  it('displays agentDefaultModels on own account, falls back only on authoritative catalogs, and isolates providers', () => {
    const now = Date.now()
    vi.mocked(useAgentCatalog).mockReturnValue({ models, source: 'probe', complete: true, observedAt: now })
    useCore.setState({ chatSettings: { promptSuggestions: true, agentDefaultModels: { claude: { model: 'opus', effort: 'high' } } } })
    const configured = renderToStaticMarkup(createElement(ChatOptionsBar, { conversation: unpicked, state: null }))
    expect(configured).toContain('Claude Opus')
    expect(configured).toContain('高')

    // Authoritative catalog omitting the configured default falls back instead of showing the retired ID.
    useCore.setState({ chatSettings: { promptSuggestions: true, agentDefaultModels: { claude: { model: 'retired', effort: 'high' } } } })
    const retired = renderToStaticMarkup(createElement(ChatOptionsBar, { conversation: unpicked, state: null }))
    expect(retired).not.toContain('retired')

    // Non-authoritative (stage / incomplete) catalog preserves the configured default instead of silently switching.
    vi.mocked(useAgentCatalog).mockReturnValue({ models, source: 'stage', complete: false, observedAt: now })
    const preserved = renderToStaticMarkup(createElement(ChatOptionsBar, { conversation: unpicked, state: null }))
    expect(preserved).toContain('retired')
    expect(preserved).toContain('高')

    // Provider routes ignore native agentDefaultModels.
    vi.mocked(useAgentCatalog).mockReturnValue({ models, source: 'provider', complete: true })
    useCore.setState({ chatSettings: { promptSuggestions: true, agentDefaultModels: { claude: { model: 'opus', effort: 'high' } } } })
    const onProvider = renderToStaticMarkup(createElement(ChatOptionsBar, { conversation: { ...unpicked, modelProvider: '00000000-0000-4000-8000-000000000123' }, state: null }))
    expect(onProvider).toContain('默认模型')
    expect(onProvider).not.toContain('Claude Opus')
  })
})
