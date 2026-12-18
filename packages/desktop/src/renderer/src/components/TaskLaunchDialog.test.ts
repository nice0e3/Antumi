import { Children, createElement, isValidElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { StateCreator } from 'zustand'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Discussion, createRpcClient, AgentProfile, Squad, Task, type ChatCatalog, type ModelProvider, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core-store'
import { setLocale } from '../i18n'
import { DEFAULT_PREFERENCES, usePreferences } from '../preferences'
import { AgentRoutePicker } from './AgentRoutePicker'
import { DelegationDialog } from './AgentDelegation'
import { DiscussionMemberCard } from './DiscussionMemberCard'
import { MemberForm } from './DiscussionMemberForm'
import { ScheduleButton } from './TaskActions'
import { launchOptions, TaskModelPicker, useTaskLaunch, type TaskLaunch } from './TaskLaunch'
import { TaskLaunchDialog } from './TaskLaunchDialog'
import { useSourceRepair } from './SourceTaskDraftButton'

const state = vi.hoisted(() => ({
  elements: [] as unknown[],
  catalogs: {} as Record<string, ChatCatalog | null | undefined>,
  targets: [] as Array<{ profileId: string | null; name: string; description: string; agent: 'claude' | 'codex'; capability: 'readOnly' | 'develop' | null; readOnly: boolean; quota: { state: 'ok'; window: null; stale: false }; modelProvider?: string | null }>
}))

const hookState = vi.hoisted(() => ({
  active: false,
  cursor: 0,
  coreCalls: 0,
  values: new Map<number, unknown>(),
  effects: [] as Array<() => void | (() => void)>
}))


// The picker inside the route field's wrapper, beside which a refresh button may sit.
function routeOf(element: ReactNode): ReactNode {
  return isValidElement<{ children?: ReactNode }>(element) ? Children.toArray(element.props.children)[0] : element
}

vi.mock('react', async (load) => {
  const react = await load<typeof import('react')>()
  return {
    ...react,
    useState: (initial: unknown) => {
      if (!hookState.active) return react.useState(initial)
      const index = hookState.cursor++
      if (!hookState.values.has(index)) hookState.values.set(index, typeof initial === 'function' ? initial() : initial)
      return [hookState.values.get(index), (next: unknown) => {
        hookState.values.set(index, typeof next === 'function' ? next(hookState.values.get(index)) : next)
      }]
    },
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      if (hookState.active) hookState.effects.push(effect)
      else react.useEffect(effect, deps)
    }
  }
})

vi.mock('../agent-models', async (load) => {
  const actual = await load<typeof import('../agent-models')>()
  return {
    ...actual,
    useAgentCatalog: (agent: string | null, _enabled: boolean, _provider?: unknown, selected?: string | null) =>
      agent ? state.catalogs[`${agent}|${selected ?? ''}`] ?? null : null,
    useProviderCatalog: (agent: string | null, selected?: string | null) =>
      agent ? state.catalogs[`${agent}|${selected ?? ''}`] ?? null : null
  }
})

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

vi.mock('zustand', async (load) => {
  const zustand = await load<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (s: T) => unknown) => { if (hookState.active) hookState.coreCalls++; return selector(store.getState()) }, store)
  } }
})

vi.mock('react/jsx-runtime', async (original) => {
  const runtime = await original<typeof import('react/jsx-runtime')>()
  const record = (...args: Parameters<typeof runtime.jsx>) => {
    const result = runtime.jsx(...args)
    state.elements.push(result)
    return result
  }
  return { ...runtime, jsx: record, jsxs: record }
})
vi.mock('react/jsx-dev-runtime', async (original) => {
  const runtime = await original<typeof import('react/jsx-dev-runtime')>()
  return { ...runtime, jsxDEV: (...args: Parameters<typeof runtime.jsxDEV>) => {
    const result = runtime.jsxDEV(...args)
    state.elements.push(result)
    return result
  } }
})

const claudeCatalog: ChatCatalog = {
  models: [
    { id: 'opus', label: 'Claude Opus', description: null, efforts: ['low', 'high'], isDefault: true },
    { id: 'sonnet', label: 'Claude Sonnet', description: null, efforts: ['low', 'high'], isDefault: false },
    { id: 'haiku', label: 'Claude Haiku', description: null, efforts: [], isDefault: false }
  ],
  source: 'probe',
  complete: true,
  observedAt: Date.now()
}
const providerCatalog: ChatCatalog = {
  models: [
    { id: 'proxy-default', label: 'Proxy Default', description: null, efforts: ['medium'], isDefault: true },
    { id: 'proxy-fast', label: 'Proxy Fast', description: null, efforts: [], isDefault: false }
  ],
  source: 'provider',
  complete: true
}
const provider: ModelProvider = {
  id: 'gw',
  name: 'Gateway',
  preset: 'custom',
  anthropic: { baseUrl: 'https://gw.example/anthropic', auth: 'auth_token', env: {} },
  openai: null,
  gemini: null,
  models: [{ id: 'proxy-default', label: 'Proxy Default', contextWindow: null, maxOutput: null, efforts: ['medium'] }],
  defaultModel: 'proxy-default',
  smallModel: 'proxy-default',
  agents: ['claude'],
  headers: {},
  smallJobs: 'provider',
  hasKey: true,
  revision: 1,
  createdAt: 1,
  updatedAt: 1
}

function renderStateful(renderFn: () => ReturnType<typeof createElement>): string {
  state.elements.length = 0
  hookState.cursor = 0
  hookState.effects.length = 0
  hookState.active = true
  try {
    return renderToStaticMarkup(createElement(() => renderFn()))
  } finally {
    hookState.active = false
  }
}

beforeEach(() => {
  setLocale('zh-CN')
  hookState.values.clear()
  state.elements.length = 0
  state.catalogs = {
    'claude|': claudeCatalog,
    'claude|gw': providerCatalog
  }
  usePreferences.setState(DEFAULT_PREFERENCES, true)
})

describe('TaskLaunchDialog and DelegationDialog default model alignment', () => {
  it('keeps the selected permission and all team modes for an edited team repair', async () => {
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
    const squad = Squad.parse({ id: id(1), name: 'Team', leaderId: id(2), createdAt: 1, updatedAt: 1, archivedAt: null, members: [
      { id: id(2), name: 'Lead', agent: 'claude' },
      { id: id(3), name: 'Build', agent: 'codex', capability: 'develop' },
      { id: id(4), name: 'Check', agent: 'dsh', capability: 'develop' }
    ] })
    const source = { provider: 'github' as const, instance: 'default', name: 'GitHub', key: 'repo/#42', url: 'https://example.test/42' }
    const draft = { id: id(5), squadId: squad.id, task: { title: 'Repair', details: 'Issue', agent: 'claude', repos: [{ path: '/repo' }] } }
    let saved = false
    const client = createRpcClient((frame) => {
      client.receive(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(frame).id, result: saved ? null : draft }))
    })
    const rpc: RpcConnection = { ...client, features: ['source-start-repair', 'source-repair-permission', 'source-task-drafts', 'source-squads', 'squad-member-modes'], close() {}, closed: new Promise(() => {}) }
    useCore.setState({ ...useCore.getInitialState(), rpc, squads: { [squad.id]: squad } }, true)
    function render() {
      let repair!: ReturnType<typeof useSourceRepair>
      renderStateful(() => { repair = useSourceRepair(id(6), source, false, false, null); return createElement('div') })
      return repair
    }
    render()
    for (const effect of hookState.effects) effect()
    await vi.waitFor(() => expect(render()?.permission).toBeDefined())
    const before = render()!.permission!
    expect(before.options.map((each) => each.value)).toEqual(['ask', 'acceptEdits', 'auto', 'bypass'])
    before.onChange('acceptEdits')
    const task = Task.parse({ ...draft.task, id: id(7), squadId: squad.id, sourceInvestigationConversationId: id(6),
      repos: [], dependsOn: [], status: 'pending', createdAt: 1, updatedAt: 1 })
    useCore.setState({ tasks: { [task.id]: task } })
    saved = true
    render()
    for (const effect of hookState.effects) effect()
    await vi.waitFor(() => expect(render()?.draft).toBeNull())
    expect(render()?.permission).toMatchObject({ value: 'acceptEdits', options: before.options, disabled: false })
  })

  it('keeps repair subscriptions stable when a linked draft becomes available', () => {
    const client = createRpcClient(() => {})
    const rpc: RpcConnection = { ...client, features: ['source-start-repair', 'source-repair-permission'], close() {}, closed: new Promise(() => {}) }
    const source = { provider: 'github' as const, instance: 'default', name: 'GitHub', key: 'repo/#42', title: 'Issue', url: 'https://example.test/42' }
    const investigation = '22222222-2222-4222-8222-222222222222'
    const task = Task.parse({ id: 'repair-task', title: 'Repair', details: '', repos: [], dependsOn: [], status: 'pending', agent: 'claude', createdAt: 1, updatedAt: 1, sourceInvestigationConversationId: investigation })
    useCore.setState({ ...useCore.getInitialState(), rpc, tasks: {} }, true)
    const renderRepair = () => renderStateful(() => { useSourceRepair(investigation, source, false, false, null); return createElement('div') })
    hookState.coreCalls = 0
    renderRepair()
    const before = hookState.coreCalls
    useCore.setState({ tasks: { [task.id]: task } })
    hookState.coreCalls = 0
    renderRepair()
    expect(hookState.coreCalls).toBe(before)
  })
  it('shows agentDefaultModels in TaskLaunchDialog without baking it into tasks.start, respects overrides and reset, and isolates providers', async () => {
    const sent: Array<{ method: string; params: Record<string, unknown> }> = []
    const client = createRpcClient((frame) => {
      const request = JSON.parse(frame)
      sent.push(request)
      client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: {} }))
    })
    const rpc: RpcConnection = {
      ...client,
      features: ['task-launch-options', 'model-providers', 'chat-options'],
      close() {},
      closed: new Promise(() => {})
    }
    const task = Task.parse({
      id: 'task-1', title: 'Ship default model', details: '', repos: [{ path: '/repo', branch: null, worktreePath: null, reference: false }], dependsOn: [],
      status: 'pending', agent: 'claude', createdAt: 1, updatedAt: 1
    })
    useCore.setState({
      ...useCore.getInitialState(),
      rpc,
      tasks: { [task.id]: task },
      modelProviders: [provider],
      environment: { checkedAt: 1, searchPath: [], checks: [{ tool: 'claude', status: 'ok', signedIn: true, version: '1.0.0', path: '/bin/claude' }], detectedAgents: [] },
      chatSettings: { promptSuggestions: true, agentDefaultModels: { claude: { model: 'sonnet', effort: 'high' } } }
    }, true)

    const html = renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    expect(html).toContain('Claude Sonnet')
    expect(html).toContain('高')

    const picker = state.elements.find((el) => isValidElement(el) && el.type === AgentRoutePicker)
    if (!isValidElement<{ defaultSelection?: { model?: string; effort?: string }; onChange: (next: { model?: string; effort?: string }) => void }>(picker)) {
      throw new Error('missing AgentRoutePicker')
    }
    expect(picker.props.defaultSelection).toEqual({ model: 'sonnet', effort: 'high' })

    // Submitting without explicit pick sends model: null, effort: null so core applies agentDefaultModels.
    const form = state.elements.find((el) => isValidElement(el) && el.type === 'form')
    if (!isValidElement<{ onSubmit: (event: { preventDefault(): void }) => void }>(form)) throw new Error('missing form')
    form.props.onSubmit({ preventDefault() {} })
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'tasks.start')).toBe(true))
    expect(sent.at(-1)?.params).toMatchObject({ id: task.id, model: null, effort: null })

    // Explicit override displays Haiku and sends model: 'haiku', effort: null.
    sent.length = 0
    hookState.values.clear()
    renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    const freshPicker = state.elements.find((el) => isValidElement(el) && el.type === AgentRoutePicker)
    if (!isValidElement<{ onChange: (next: { model?: string; effort?: string }) => void }>(freshPicker)) throw new Error('missing AgentRoutePicker')
    freshPicker.props.onChange({ model: 'haiku' })
    const overriddenHtml = renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    expect(overriddenHtml).toContain('Claude Haiku')
    expect(overriddenHtml).not.toContain('高')
    const overriddenForm = state.elements.find((el) => isValidElement(el) && el.type === 'form')
    if (!isValidElement<{ onSubmit: (event: { preventDefault(): void }) => void }>(overriddenForm)) throw new Error('missing form')
    overriddenForm.props.onSubmit({ preventDefault() {} })
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'tasks.start')).toBe(true))
    expect(sent.at(-1)?.params).toMatchObject({ id: task.id, model: 'haiku', effort: null })

    // Resetting back to Default restores agentDefaultModels display and sends model: null, effort: null.
    sent.length = 0
    hookState.values.clear()
    renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    const pickerBeforeReset = state.elements.find((el) => isValidElement(el) && el.type === AgentRoutePicker)
    if (!isValidElement<{ onChange: (next: { model?: string; effort?: string }) => void }>(pickerBeforeReset)) throw new Error('missing AgentRoutePicker')
    pickerBeforeReset.props.onChange({ model: 'haiku' })
    renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    const pickerAfter = state.elements.find((el) => isValidElement(el) && el.type === AgentRoutePicker)
    if (!isValidElement<{ onChange: (next: { model?: string; effort?: string }) => void }>(pickerAfter)) throw new Error('missing AgentRoutePicker')
    pickerAfter.props.onChange({})
    const resetHtml = renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    expect(resetHtml).toContain('Claude Sonnet')
    expect(resetHtml).toContain('高')
    const resetForm = state.elements.find((el) => isValidElement(el) && el.type === 'form')
    if (!isValidElement<{ onSubmit: (event: { preventDefault(): void }) => void }>(resetForm)) throw new Error('missing form')
    resetForm.props.onSubmit({ preventDefault() {} })
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'tasks.start')).toBe(true))
    expect(sent.at(-1)?.params).toMatchObject({ id: task.id, model: null, effort: null })

    // Saved profile without explicit model inherits agentDefaultModels; profile with model overrides it.
    hookState.values.clear()
    const defaultProfile = AgentProfile.parse({ id: '11111111-1111-4111-8111-111111111111', name: 'Dev', agent: 'claude', archivedAt: null, createdAt: 1, updatedAt: 1 })
    const taskWithProfile = { ...task, profileId: defaultProfile.id }
    useCore.setState({ tasks: { [task.id]: taskWithProfile }, agentProfiles: { [defaultProfile.id]: defaultProfile } })
    expect(renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))).toContain('Claude Sonnet')

    hookState.values.clear()
    const pinnedProfile = { ...defaultProfile, model: 'haiku', effort: null }
    useCore.setState({ agentProfiles: { [defaultProfile.id]: pinnedProfile } })
    const pinnedHtml = renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    expect(pinnedHtml).toContain('Claude Haiku')
    expect(pinnedHtml).not.toContain('高')

    // Provider route ignores native agentDefaultModels.
    hookState.values.clear()
    const providerTask = { ...task, profileId: null, launch: { modelProvider: 'gw' } }
    useCore.setState({ tasks: { [task.id]: providerTask }, agentProfiles: {} })
    const providerHtml = renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    expect(providerHtml).toContain('Proxy Default')
    expect(providerHtml).not.toContain('Claude Sonnet')
  })

  it('keeps launchOptions from baking inherited defaults into task launch payloads', () => {
    const inherited: TaskLaunch = {
      catalog: claudeCatalog,
      defaultModel: claudeCatalog.models[0],
      model: claudeCatalog.models[1],
      modelId: 'sonnet',
      efforts: ['low', 'high'],
      effort: 'high',
      offered: ['plan', 'ask'],
      mode: 'plan',
      planOnly: false,
      given: false,
      explicitModelId: undefined,
      explicitEffort: undefined,
      defaultSelection: { model: 'sonnet', effort: 'high' }
    }
    expect(launchOptions(inherited)).toEqual({ permissionMode: 'plan', model: null, effort: null })
    expect(launchOptions({ ...inherited, explicitModelId: 'haiku', explicitEffort: undefined })).toEqual({ permissionMode: 'plan', model: 'haiku', effort: null })
    expect(launchOptions({ ...inherited, given: true })).toEqual({ permissionMode: 'plan', model: null, effort: null })
    expect(launchOptions({ ...inherited, given: true, explicitModelId: 'haiku' })).toEqual({ permissionMode: 'plan', model: 'haiku', effort: null })
    expect(launchOptions({ ...inherited, given: true, catalog: undefined })).toEqual({ permissionMode: 'plan' })
  })

  it('shows agentDefaultModels in DelegationDialog, omits unpicked model on dispatch, and respects explicit overrides and provider isolation', async () => {
    const sent: Array<{ method: string; params: Record<string, unknown> }> = []
    const client = createRpcClient((frame) => {
      const request = JSON.parse(frame)
      sent.push(request)
      if (request.method === 'agentCalls.targets') {
        client.receive(JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: [{ profileId: null, name: 'Claude Code', description: '', agent: 'claude', capability: null, readOnly: true, quota: { state: 'ok', window: null, stale: false }, modelProvider: null }]
        }))
        return
      }
      client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: {} }))
    })
    const rpc: RpcConnection = {
      ...client,
      features: ['direct-agent-calls', 'provider-selection-v2'],
      close() {},
      closed: new Promise(() => {})
    }
    const conversation = {
      id: '22222222-2222-4222-8222-222222222222', title: 'Main', titleLocked: false, agent: 'claude' as const,
      workspacePath: '/w', projectPaths: [], managedWorkspace: true, sessionId: null, createdAt: 0, updatedAt: 0
    }
    useCore.setState({
      ...useCore.getInitialState(),
      rpc,
      modelProviders: [provider],
      conversations: { [conversation.id]: conversation },
      chatSettings: { promptSuggestions: true, agentDefaultModels: { claude: { model: 'sonnet', effort: 'high' } } }
    }, true)

    renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    for (const effect of hookState.effects) effect()
    await new Promise<void>((resolve) => setImmediate(resolve))

    const html = renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    expect(html).toContain('Claude Sonnet')
    expect(html).toContain('高')

    useCore.setState({ chatSettings: { promptSuggestions: true, agentDefaultModels: { claude: { model: 'retired', effort: 'high' } } } })
    const retiredHtml = renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    expect(retiredHtml).toContain('Claude Opus')
    expect(retiredHtml).not.toContain('retired')
    useCore.setState({ chatSettings: { promptSuggestions: true, agentDefaultModels: { claude: { model: 'sonnet', effort: 'high' } } } })
    renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))

    // Dispatching without explicit pick omits model/effort so core applies agentDefaultModels.
    const form = state.elements.find((el) => isValidElement(el) && el.type === 'form')
    if (!isValidElement<{ onSubmit: (event: { preventDefault(): void }) => void }>(form)) throw new Error('missing form')
    form.props.onSubmit({ preventDefault() {} })
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'agentCalls.dispatch')).toBe(true))
    const directCall = sent.find((each) => each.method === 'agentCalls.dispatch')!
    expect(directCall.params.agent).toBe('claude')
    expect(directCall.params.model).toBeUndefined()
    expect(directCall.params.effort).toBeUndefined()

    // Explicit override displays Haiku and passes model: 'haiku' on dispatch.
    sent.length = 0
    hookState.values.clear()
    renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    for (const effect of hookState.effects) effect()
    await new Promise<void>((resolve) => setImmediate(resolve))
    renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    const picker = state.elements.find((el) => isValidElement(el) && el.type === AgentRoutePicker)
    if (!isValidElement<{ onChange: (next: { model?: string; effort?: string }) => void }>(picker)) throw new Error('missing AgentRoutePicker')
    picker.props.onChange({ model: 'haiku' })
    const overriddenHtml = renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    expect(overriddenHtml).toContain('Claude Haiku')
    expect(overriddenHtml).not.toContain('高')
    const overriddenForm = state.elements.find((el) => isValidElement(el) && el.type === 'form')
    if (!isValidElement<{ onSubmit: (event: { preventDefault(): void }) => void }>(overriddenForm)) throw new Error('missing form')
    overriddenForm.props.onSubmit({ preventDefault() {} })
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'agentCalls.dispatch')).toBe(true))
    expect(sent.find((each) => each.method === 'agentCalls.dispatch')?.params).toMatchObject({ agent: 'claude', model: 'haiku' })

    // Resetting back to Default restores agentDefaultModels display and omits model/effort.
    sent.length = 0
    hookState.values.clear()
    renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    for (const effect of hookState.effects) effect()
    await new Promise<void>((resolve) => setImmediate(resolve))
    renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    const pickerSet = state.elements.find((el) => isValidElement(el) && el.type === AgentRoutePicker)
    if (!isValidElement<{ onChange: (next: { model?: string; effort?: string }) => void }>(pickerSet)) throw new Error('missing AgentRoutePicker')
    pickerSet.props.onChange({ model: 'haiku' })
    renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    const pickerReset = state.elements.find((el) => isValidElement(el) && el.type === AgentRoutePicker)
    if (!isValidElement<{ onChange: (next: { model?: string; effort?: string }) => void }>(pickerReset)) throw new Error('missing AgentRoutePicker')
    pickerReset.props.onChange({})
    const resetHtml = renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    expect(resetHtml).toContain('Claude Sonnet')
    expect(resetHtml).toContain('高')
    const resetForm = state.elements.find((el) => isValidElement(el) && el.type === 'form')
    if (!isValidElement<{ onSubmit: (event: { preventDefault(): void }) => void }>(resetForm)) throw new Error('missing form')
    resetForm.props.onSubmit({ preventDefault() {} })
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'agentCalls.dispatch')).toBe(true))
    const resetCall = sent.find((each) => each.method === 'agentCalls.dispatch')!
    expect(resetCall.params.model).toBeUndefined()
    expect(resetCall.params.effort).toBeUndefined()

    // Switching to a provider route ignores native agentDefaultModels.
    const routePicker = state.elements.find((el) => isValidElement(el) && el.type === AgentRoutePicker)
    if (!isValidElement<{ onProvider?: (value: string | null) => void }>(routePicker) || !routePicker.props.onProvider) throw new Error('missing AgentRoutePicker provider')
    routePicker.props.onProvider('gw')
    const providerHtml = renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    expect(providerHtml).toContain('Proxy Default')
    expect(providerHtml).not.toContain('Claude Sonnet')
  })

  it('keeps effort-only overrides dynamic and drops retired saved models in TaskLaunchDialog, TaskLaunch, and DelegationDialog', async () => {
    const sent: Array<{ method: string; params: Record<string, unknown> }> = []
    const client = createRpcClient((frame) => {
      const request = JSON.parse(frame)
      sent.push(request)
      if (request.method === 'agentCalls.targets') {
        client.receive(JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: [{ profileId: null, name: 'Claude Code', description: '', agent: 'claude', capability: null, readOnly: true, quota: { state: 'ok', window: null, stale: false }, modelProvider: null }]
        }))
        return
      }
      client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: {} }))
    })
    const rpc: RpcConnection = {
      ...client,
      features: ['task-launch', 'task-launch-options', 'model-providers', 'chat-options', 'direct-agent-calls', 'provider-selection-v2', 'schedules'],
      close() {},
      closed: new Promise(() => {})
    }
    const maxCatalog: ChatCatalog = {
      models: [
        { id: 'haiku', label: 'Claude Haiku', description: null, efforts: ['low'], isDefault: true },
        { id: 'opus', label: 'Claude Opus', description: null, efforts: ['low', 'high', 'max'], isDefault: false },
        { id: 'sonnet', label: 'Claude Sonnet', description: null, efforts: ['low', 'high'], isDefault: false }
      ],
      source: 'probe',
      complete: true,
      observedAt: Date.now()
    }
    state.catalogs['claude|'] = maxCatalog

    const task = Task.parse({
      id: 'task-effort', title: 'Effort override', details: '', repos: [{ path: '/repo', branch: null, worktreePath: null, reference: false }], dependsOn: [],
      status: 'pending', agent: 'claude', createdAt: 1, updatedAt: 1
    })
    useCore.setState({
      ...useCore.getInitialState(),
      rpc,
      tasks: { [task.id]: task },
      environment: { checkedAt: 1, searchPath: [], checks: [{ tool: 'claude', status: 'ok', signedIn: true, version: '1.0.0', path: '/bin/claude' }], detectedAgents: [] },
      chatSettings: { promptSuggestions: true, agentDefaultModels: { claude: { model: 'opus', effort: 'high' } } }
    }, true)

    // 1. TaskLaunchDialog: changing only effort keeps model null; changing model drops inherited effort.
    renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    const dialogPicker = state.elements.find((el) => isValidElement(el) && el.type === AgentRoutePicker)
    if (!isValidElement<{ onChange: (next: { model?: string; effort?: string }) => void }>(dialogPicker)) throw new Error('missing AgentRoutePicker')
    const chatPicker = routeOf(AgentRoutePicker(dialogPicker.props as Parameters<typeof AgentRoutePicker>[0]))
    if (!isValidElement<{ onEffort: (effort: string) => void; onModel: (model: string) => void }>(chatPicker)) throw new Error('missing ModelRoutePicker')
    chatPicker.props.onEffort('max')
    renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    const effortForm = state.elements.find((el) => isValidElement(el) && el.type === 'form')
    if (!isValidElement<{ onSubmit: (event: { preventDefault(): void }) => void }>(effortForm)) throw new Error('missing form')
    effortForm.props.onSubmit({ preventDefault() {} })
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'tasks.start')).toBe(true))
    expect(sent.at(-1)?.params).toMatchObject({ id: task.id, model: null, effort: 'max' })

    sent.length = 0
    hookState.values.clear()
    renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    const freshDialogPicker = state.elements.find((el) => isValidElement(el) && el.type === AgentRoutePicker)
    if (!isValidElement(freshDialogPicker)) throw new Error('missing AgentRoutePicker')
    const freshChatPicker = routeOf(AgentRoutePicker(freshDialogPicker.props as Parameters<typeof AgentRoutePicker>[0]))
    if (!isValidElement<{ onModel: (model: string) => void }>(freshChatPicker)) throw new Error('missing ModelRoutePicker')
    freshChatPicker.props.onModel('sonnet')
    renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    const modelForm = state.elements.find((el) => isValidElement(el) && el.type === 'form')
    if (!isValidElement<{ onSubmit: (event: { preventDefault(): void }) => void }>(modelForm)) throw new Error('missing form')
    modelForm.props.onSubmit({ preventDefault() {} })
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'tasks.start')).toBe(true))
    expect(sent.at(-1)?.params).toMatchObject({ id: task.id, model: 'sonnet', effort: null })

    // 2. TaskLaunchDialog & useTaskLaunch: retired saved task model falls back to default (null) once catalog is loaded.
    sent.length = 0
    hookState.values.clear()
    const retiredTask = Task.parse({
      ...task,
      id: 'task-retired',
      launch: { model: 'retired-model', effort: 'low' }
    })
    useCore.setState({ tasks: { [retiredTask.id]: retiredTask } })
    renderStateful(() => createElement(TaskLaunchDialog, { taskId: retiredTask.id }))
    const retiredPicker = state.elements.find((el) => isValidElement(el) && el.type === AgentRoutePicker)
    if (!isValidElement<{ choice: unknown }>(retiredPicker)) throw new Error('missing retired task picker')
    expect(retiredPicker.props.choice).toEqual({})
    const retiredForm = state.elements.find((el) => isValidElement(el) && el.type === 'form')
    if (!isValidElement<{ onSubmit: (event: { preventDefault(): void }) => void }>(retiredForm)) throw new Error('missing form')
    retiredForm.props.onSubmit({ preventDefault() {} })
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'tasks.start')).toBe(true))
    expect(sent.at(-1)?.params).toMatchObject({ id: retiredTask.id, model: null, effort: null })

    let computedLaunch: TaskLaunch | null = null
    renderStateful(() => {
      computedLaunch = useTaskLaunch(retiredTask, [], true)
      return createElement('div')
    })
    expect(launchOptions(computedLaunch!)).toEqual({ permissionMode: 'plan', model: null, effort: null })
    expect(computedLaunch!.effort).toBe('high')

    const profile = AgentProfile.parse({ id: '11111111-1111-4111-8111-111111111111', name: 'Dev', agent: 'claude', archivedAt: null, createdAt: 1, updatedAt: 1 })
    const assigned = { ...retiredTask, profileId: profile.id }
    useCore.setState({ agentProfiles: { [profile.id]: profile } })
    renderStateful(() => {
      computedLaunch = useTaskLaunch(assigned, [], true)
      return createElement('div')
    })
    expect(computedLaunch!.given).toBe(true)
    expect(launchOptions(computedLaunch!)).toEqual({ permissionMode: 'plan', model: null, effort: null })

    // Non-authoritative (live-but-incomplete, stale, stage-reused, cached) catalogs must NOT silently
    // clear a saved task model or its effort on either TaskLaunchDialog or task-detail launch.
    for (const nonAuth of [
      { ...maxCatalog, complete: false },
      { ...maxCatalog, observedAt: Date.now() - 10 * 60_000 },
      { ...maxCatalog, source: 'stage' as const, complete: false },
      { ...maxCatalog, source: 'cache' as const, complete: false }
    ]) {
      state.catalogs['claude|'] = nonAuth
      renderStateful(() => {
        computedLaunch = useTaskLaunch(assigned, [], true)
        return createElement('div')
      })
      expect(launchOptions(computedLaunch!)).toEqual({ permissionMode: 'plan', model: 'retired-model', effort: 'low' })
      sent.length = 0
      hookState.values.clear()
      renderStateful(() => createElement(TaskLaunchDialog, { taskId: retiredTask.id }))
      const keptForm = state.elements.find((el) => isValidElement(el) && el.type === 'form')
      if (!isValidElement<{ onSubmit: (event: { preventDefault(): void }) => void }>(keptForm)) throw new Error('missing form')
      keptForm.props.onSubmit({ preventDefault() {} })
      await vi.waitFor(() => expect(sent.some((each) => each.method === 'tasks.start')).toBe(true))
      expect(sent.at(-1)?.params).toMatchObject({ id: retiredTask.id, model: 'retired-model', effort: 'low' })
    }
    state.catalogs['claude|'] = maxCatalog

    // TaskModelPicker: changing effort without explicit task.launch.model omits model; picking model ignores agentDefault effort.
    sent.length = 0
    let unpickedLaunch: TaskLaunch | null = null
    renderStateful(() => {
      unpickedLaunch = useTaskLaunch(task, [], true)
      return createElement('div')
    })
    renderStateful(() => createElement(TaskModelPicker, { task, launch: unpickedLaunch! }))
    const inlineRoute = state.elements.find((el) => isValidElement(el) && el.type === AgentRoutePicker)
    if (!isValidElement(inlineRoute)) throw new Error('missing TaskModelPicker AgentRoutePicker')
    const inlinePicker = routeOf(AgentRoutePicker(inlineRoute.props as Parameters<typeof AgentRoutePicker>[0]))
    if (!isValidElement<{ onEffort: (effort: string) => void; onModel: (model: string) => void }>(inlinePicker)) throw new Error('missing TaskModelPicker ModelRoutePicker')
    inlinePicker.props.onEffort('max')
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'tasks.update')).toBe(true))
    expect(sent.at(-1)?.params.launch).toMatchObject({ effort: 'max' })
    expect(sent.at(-1)?.params.launch).not.toHaveProperty('model')

    sent.length = 0
    inlinePicker.props.onModel('sonnet')
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'tasks.update')).toBe(true))
    expect(sent.at(-1)?.params.launch).toMatchObject({ model: 'sonnet', effort: null })

    // 3. DelegationDialog: changing only effort omits model; picking a different model omits inherited effort.
    sent.length = 0
    hookState.values.clear()
    const conversation = {
      id: '22222222-2222-4222-8222-222222222222', title: 'Main', titleLocked: false, agent: 'claude' as const,
      workspacePath: '/w', projectPaths: [], managedWorkspace: true, sessionId: null, createdAt: 0, updatedAt: 0
    }
    useCore.setState({ conversations: { [conversation.id]: conversation } })
    renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    for (const effect of hookState.effects) effect()
    await new Promise<void>((resolve) => setImmediate(resolve))
    renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    const delPicker = state.elements.find((el) => isValidElement(el) && el.type === AgentRoutePicker)
    if (!isValidElement(delPicker)) throw new Error('missing DelegationDialog AgentRoutePicker')
    const delChatPicker = routeOf(AgentRoutePicker(delPicker.props as Parameters<typeof AgentRoutePicker>[0]))
    if (!isValidElement<{ onEffort: (effort: string) => void; onModel: (model: string) => void }>(delChatPicker)) throw new Error('missing DelegationDialog ModelRoutePicker')
    delChatPicker.props.onEffort('max')
    renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    const delEffortForm = state.elements.find((el) => isValidElement(el) && el.type === 'form')
    if (!isValidElement<{ onSubmit: (event: { preventDefault(): void }) => void }>(delEffortForm)) throw new Error('missing form')
    delEffortForm.props.onSubmit({ preventDefault() {} })
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'agentCalls.dispatch')).toBe(true))
    const effortDispatch = sent.find((each) => each.method === 'agentCalls.dispatch')!
    expect(effortDispatch.params.model).toBeUndefined()
    expect(effortDispatch.params.effort).toBe('max')

    sent.length = 0
    hookState.values.clear()
    renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    for (const effect of hookState.effects) effect()
    await new Promise<void>((resolve) => setImmediate(resolve))
    renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    const delPicker2 = state.elements.find((el) => isValidElement(el) && el.type === AgentRoutePicker)
    if (!isValidElement(delPicker2)) throw new Error('missing DelegationDialog AgentRoutePicker')
    const delChatPicker2 = routeOf(AgentRoutePicker(delPicker2.props as Parameters<typeof AgentRoutePicker>[0]))
    if (!isValidElement<{ onModel: (model: string) => void }>(delChatPicker2)) throw new Error('missing DelegationDialog ModelRoutePicker')
    delChatPicker2.props.onModel('sonnet')
    renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    const delModelForm = state.elements.find((el) => isValidElement(el) && el.type === 'form')
    if (!isValidElement<{ onSubmit: (event: { preventDefault(): void }) => void }>(delModelForm)) throw new Error('missing form')
    delModelForm.props.onSubmit({ preventDefault() {} })
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'agentCalls.dispatch')).toBe(true))
    const modelDispatch = sent.find((each) => each.method === 'agentCalls.dispatch')!
    expect(modelDispatch.params.model).toBe('sonnet')
    expect(modelDispatch.params.effort).toBeUndefined()
  })

  it('aligns ScheduleButton, DiscussionMemberCard, and DiscussionMemberForm with agentDefaultModels', async () => {
    const sent: Array<{ method: string; params: Record<string, unknown> }> = []
    const client = createRpcClient((frame) => {
      const request = JSON.parse(frame)
      sent.push(request)
      client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: {} }))
    })
    const rpc: RpcConnection = {
      ...client,
      features: ['task-launch', 'task-launch-options', 'schedules', 'discussion-model-providers', 'discussion-member-modes'],
      close() {},
      closed: new Promise(() => {})
    }
    state.catalogs['claude|'] = {
      models: [
        { id: 'haiku', label: 'Claude Haiku', description: null, efforts: ['low'], isDefault: true },
        { id: 'opus', label: 'Claude Opus', description: null, efforts: ['low', 'high', 'max'], isDefault: false }
      ],
      source: 'probe',
      complete: true,
      observedAt: Date.now()
    }
    const task = Task.parse({
      id: 'task-schedule', title: 'Schedule me', details: '', repos: [{ path: '/repo', branch: null, worktreePath: null, reference: false }], dependsOn: [],
      status: 'pending', agent: 'claude', createdAt: 1, updatedAt: 1
    })
    useCore.setState({
      ...useCore.getInitialState(),
      rpc,
      tasks: { [task.id]: task },
      environment: { checkedAt: 1, searchPath: [], checks: [{ tool: 'claude', status: 'ok', signedIn: true, version: '1.0.0', path: '/bin/claude' }], detectedAgents: [] },
      chatSettings: { promptSuggestions: true, agentDefaultModels: { claude: { model: 'opus', effort: 'high' } } }
    }, true)

    // ScheduleButton opens SchedulePicker showing Antumi default (Claude Opus · 高), not CLI default (Haiku).
    renderStateful(() => createElement(ScheduleButton, { task, dependencies: [], labelled: true }))
    const openBtn = state.elements.find((el) => isValidElement<{ onClick?: () => void }>(el) && el.type === 'button' && typeof el.props.onClick === 'function')
    if (!isValidElement<{ onClick: () => void }>(openBtn)) throw new Error('missing ScheduleButton trigger')
    openBtn.props.onClick()
    const scheduleHtml = renderStateful(() => createElement(ScheduleButton, { task, dependencies: [], labelled: true }))
    expect(scheduleHtml).toContain('Claude Opus · 高')
    expect(scheduleHtml).not.toContain('Claude Haiku')

    // DiscussionMemberCard shows Antumi default (Claude Opus) rather than CLI default (Claude Haiku).
    hookState.values.clear()
    const cardHtml = renderStateful(() => createElement(DiscussionMemberCard, {
      member: { key: 'm1', agent: 'claude', name: null, role: '' },
      index: 0,
      name: 'Claude',
      role: 'chair',
      lead: null,
      agents: ['claude'],
      takenProfiles: [],
      busy: false,
      removable: true,
      editing: false,
      onEdit() {},
      onClose() {},
      onChange() {},
      onRemove() {},
      onLead() {}
    }))
    expect(cardHtml).toContain('Claude Opus')
    expect(cardHtml).not.toContain('Claude Haiku')

    useCore.setState({ chatSettings: { promptSuggestions: true, agentDefaultModels: { claude: { model: 'retired', effort: 'high' } } } })
    hookState.values.clear()
    renderStateful(() => createElement(ScheduleButton, { task, dependencies: [], labelled: true }))
    const openRetiredSchedule = state.elements.find((el) => isValidElement<{ onClick?: () => void }>(el) && el.type === 'button' && typeof el.props.onClick === 'function')
    if (!isValidElement<{ onClick: () => void }>(openRetiredSchedule)) throw new Error('missing schedule trigger')
    openRetiredSchedule.props.onClick()
    expect(renderStateful(() => createElement(ScheduleButton, { task, dependencies: [], labelled: true }))).toContain('Claude Haiku')
    hookState.values.clear()
    const retiredCard = renderStateful(() => createElement(DiscussionMemberCard, {
      member: { key: 'm1', agent: 'claude', name: null, role: '' }, index: 0, name: 'Claude', role: 'chair', lead: null,
      agents: ['claude'], takenProfiles: [], busy: false, removable: true, editing: false,
      onEdit() {}, onClose() {}, onChange() {}, onRemove() {}, onLead() {}
    }))
    expect(retiredCard).toContain('Claude Haiku')
    expect(retiredCard).not.toContain('retired')
    hookState.values.clear()
    const retiredLaunch = renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    expect(retiredLaunch).toContain('Claude Haiku')
    expect(retiredLaunch).not.toContain('retired')
    useCore.setState({ chatSettings: { promptSuggestions: true, agentDefaultModels: { claude: { model: 'opus', effort: 'high' } } } })

    // DiscussionMemberForm (MemberForm): selecting only effort 'max' (supported by Opus, not Haiku) survives submission.
    hookState.values.clear()
    const discussion = Discussion.parse({
      id: '33333333-3333-4333-8333-333333333333',
      title: 'Review',
      topic: 'Review',
      projectPaths: [],
      members: [
        { id: '44444444-4444-4444-8444-444444444444', agent: 'claude', model: null, effort: null, conversationId: '55555555-5555-4555-8555-555555555555', name: 'A', role: '' }
      ],
      chairId: '44444444-4444-4444-8444-444444444444',
      format: 'roundtable',
      maxRounds: 2,
      anonymous: false,
      state: 'done',
      step: null,
      round: 1,
      lastRound: 1,
      pinnedAt: null,
      archivedAt: null,
      createdAt: 1,
      updatedAt: 1
    })
    renderStateful(() => createElement(MemberForm, { discussion, onDone() {} }))
    const memberRoute = state.elements.find((el) => isValidElement(el) && el.type === AgentRoutePicker)
    if (!isValidElement(memberRoute)) throw new Error('missing MemberForm AgentRoutePicker')
    const memberPicker = routeOf(AgentRoutePicker(memberRoute.props as Parameters<typeof AgentRoutePicker>[0]))
    if (!isValidElement<{ onEffort: (effort: string) => void }>(memberPicker)) throw new Error('missing MemberForm model picker')
    memberPicker.props.onEffort('max')
    renderStateful(() => createElement(MemberForm, { discussion, onDone() {} }))
    const memberForm = state.elements.find((el) => isValidElement(el) && el.type === 'form')
    if (!isValidElement<{ onSubmit: (event: { preventDefault(): void }) => void }>(memberForm)) throw new Error('missing MemberForm form')
    memberForm.props.onSubmit({ preventDefault() {} })
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'discussions.addMember')).toBe(true))
    const addCall = sent.find((each) => each.method === 'discussions.addMember')!
    expect((addCall.params.member as Record<string, unknown>).model).toBeUndefined()
    expect((addCall.params.member as Record<string, unknown>).effort).toBe('max')
  })
})
