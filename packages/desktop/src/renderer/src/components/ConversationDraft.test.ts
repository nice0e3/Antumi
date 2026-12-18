import { createElement, isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { StateCreator } from 'zustand'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentProfile, createRpcClient, type ChatCatalog, type ConversationConfiguration, type ModelProvider, type RpcConnection } from '@antumi/protocol'
import { closeConversationDraft, useCore } from '../core-store'
import { useConfirmDialog } from '../confirm-dialog'
import { EMPTY_DRAFT, saveComposerDraft } from '../composer-drafts'
import { providerChoiceKey } from '../draft-choices'
import { setLocale, t } from '../i18n'
import { usePreferences } from '../preferences'
import { AccountPicker } from './AccountPicker'
import { ChatPicker } from './ChatPicker'
import { ConversationDraft, initialDraftPicks, resolveDraftModel, resolveDraftPermissionMode } from './ConversationDraft'

const captured = vi.hoisted(() => ({ elements: [] as unknown[], chooseMode: null as string | null, chooseAccount: null as string | null }))
const mountedDraft = vi.hoisted(() => ({
  rendering: false, cursor: 0, values: new Map<number, unknown>(),
  read: null as (() => void | (() => void)) | null
}))

vi.mock('react', async (load) => {
  const react = await load<typeof import('react')>()
  return {
    ...react,
    useState: (initial: unknown) => {
      if (!mountedDraft.rendering) return react.useState(initial)
      const index = mountedDraft.cursor++
      if (!mountedDraft.values.has(index)) mountedDraft.values.set(index, typeof initial === 'function' ? initial() : initial)
      return [mountedDraft.values.get(index), (next: unknown) => {
        mountedDraft.values.set(index, typeof next === 'function' ? next(mountedDraft.values.get(index)) : next)
      }]
    },
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      if (mountedDraft.rendering && effect.name === 'readCatalog') mountedDraft.read = effect
      else react.useEffect(effect, deps)
    }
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
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

function capture(element: unknown) {
  captured.elements.push(element)
  if (captured.chooseAccount && isValidElement<{ onChange: (value: string) => void }>(element) && element.type === AccountPicker) {
    const account = captured.chooseAccount
    captured.chooseAccount = null
    element.props.onChange(account)
  }
  if (!captured.chooseMode || !isValidElement<{ label: string; onChange: (value: string) => void }>(element) ||
    element.type !== ChatPicker || element.props.label !== t('ChatHandoff.permissionMode')) return
  const mode = captured.chooseMode
  captured.chooseMode = null
  element.props.onChange(mode)
}

vi.mock('react/jsx-runtime', async (original) => {
  const runtime = await original<typeof import('react/jsx-runtime')>()
  const record = (...args: Parameters<typeof runtime.jsx>) => {
    const result = runtime.jsx(...args)
    capture(result)
    return result
  }
  return { ...runtime, jsx: record, jsxs: record }
})
vi.mock('react/jsx-dev-runtime', async (original) => {
  const runtime = await original<typeof import('react/jsx-dev-runtime')>()
  return { ...runtime, jsxDEV: (...args: Parameters<typeof runtime.jsxDEV>) => {
    const result = runtime.jsxDEV(...args)
    capture(result)
    return result
  } }
})

beforeEach(() => {
  const client = createRpcClient(() => {})
  const rpc: RpcConnection = { ...client, features: ['chat-images', 'source-investigate', 'source-investigate-images'], close() {}, closed: new Promise(() => {}) }
  useCore.setState({ ...useCore.getInitialState(), rpc, conversationDraft: true, conversationDraftIssue: { provider: 'demo', instance: 'default', source: 'Demo', key: 'D-1', title: 'Issue', url: 'https://example.test/issues/D-1' } }, true)
  saveComposerDraft(null, { ...EMPTY_DRAFT, images: [{ id: `${'a'.repeat(64)}.png`, width: 8, height: 6 }] })
})

describe('new conversation permission on the wire', () => {
  function draft(features: string[] = ['chat-options', 'prompt-suggestions'], catalogReply?: () => ChatCatalog | null | Promise<ChatCatalog> | undefined) {
    const sent: Array<{ id: number; method: string; params: unknown }> = []
    const client = createRpcClient((frame) => {
      const request = JSON.parse(frame)
      sent.push(request)
      if (catalogReply && request.method === 'conversations.chatCatalog') {
        const result = catalogReply()
        if (result !== undefined) void Promise.resolve(result).then((catalog) => {
          client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: catalog }))
        })
        return
      }
      client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message: 'stop after create' } }))
    })
    useCore.setState({
      rpc: { ...client, features, close() {}, closed: new Promise(() => {}) },
      conversationDraftIssue: null,
      conversationDraftCarry: { text: 'Hello', projects: [], agent: 'codex', model: null }
    })
    usePreferences.setState({ draftChoices: { codex: { mode: 'acceptEdits' } } })
    return sent
  }

  function DraftWithCatalogEffect() {
    mountedDraft.cursor = 0
    mountedDraft.rendering = true
    try {
      return ConversationDraft()
    } finally {
      mountedDraft.rendering = false
    }
  }

  function sendButton(component = ConversationDraft) {
    captured.elements.length = 0
    renderToStaticMarkup(createElement(component))
    for (const each of captured.elements.reverse()) {
      if (isValidElement<{ className?: string; disabled: boolean; onClick: () => void }>(each) &&
        each.type === 'button' && each.props.className === 'chat-input-button') return each.props
    }
    throw new Error('Missing draft send button')
  }

  it('does not send while the default is unknown and sends Codex readOnly once it is ready', async () => {
    const sent = draft()
    const waiting = sendButton()
    waiting.onClick()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(sent).toEqual([])
    expect(waiting.disabled).toBe(true)
    useCore.setState({ chatSettingsStatus: 'ready', chatSettings: { promptSuggestions: true, defaultPermissionMode: 'readOnly' } })
    const ready = sendButton()
    expect(ready.disabled).toBe(false)
    ready.onClick()
    await vi.waitFor(() => expect(sent).toMatchObject([{ method: 'conversations.create', params: { agent: 'codex', permissionMode: 'readOnly' } }]))
  })

  it.each(['retry', 'choose a permission', 'accept a late response', 'retry after an empty response'] as const)('allows a Claude draft to %s when its model list is delayed', async (action) => {
    vi.useFakeTimers()
    mountedDraft.values.clear()
    let cleanup: void | (() => void) = undefined
    try {
      const catalog: ChatCatalog = { models: [{ id: 'claude-sonnet', label: 'Sonnet', description: null, efforts: [], isDefault: true, autoMode: true }] }
      let attempts = 0
      const sent = draft(['chat-options', 'prompt-suggestions'], () => {
        if (++attempts > 1) return catalog
        if (action === 'accept a late response') return new Promise((resolve) => setTimeout(() => resolve(catalog), 16_000))
        if (action === 'retry after an empty response') return null
      })
      useCore.setState({
        conversationDraftCarry: { text: 'Hello', projects: [], agent: 'claude', model: null },
        chatSettingsStatus: 'ready', chatSettings: { promptSuggestions: true, defaultPermissionMode: 'auto' }
      })
      expect(sendButton(DraftWithCatalogEffect).disabled).toBe(true)
      cleanup = mountedDraft.read?.()
      await vi.advanceTimersByTimeAsync(15_000)
      expect(sendButton(DraftWithCatalogEffect).disabled).toBe(true)
      const retryButton = () => captured.elements.find((element) => isValidElement<{ onClick: () => void }>(element) &&
        element.type === 'button' && element.props.onClick?.name === 'retryCatalog')
      if (action !== 'retry after an empty response') {
        expect(captured.elements).toContainEqual(expect.objectContaining({
          props: expect.objectContaining({ role: 'status', children: t('ConversationDraft.permissionCatalogSlow') })
        }))
        expect(retryButton()).toBeUndefined()
      }
      if (action === 'retry' || action === 'retry after an empty response') {
        if (action === 'retry') await vi.advanceTimersByTimeAsync(15_000)
        expect(sendButton(DraftWithCatalogEffect).disabled).toBe(true)
        const retry = retryButton()
        if (!isValidElement<{ onClick: () => void }>(retry)) throw new Error('Missing model list retry button')
        retry.props.onClick()
        expect(sendButton(DraftWithCatalogEffect).disabled).toBe(true)
        cleanup?.()
        cleanup = mountedDraft.read?.()
        await vi.advanceTimersByTimeAsync(0)
        expect(sent.filter(({ method }) => method === 'conversations.chatCatalog').map(({ params }) => params)).toEqual([{ agent: 'claude' }, { agent: 'claude' }])
      } else if (action === 'choose a permission') {
        captured.chooseMode = 'ask'
        sendButton(DraftWithCatalogEffect)
      } else {
        await vi.advanceTimersByTimeAsync(1000)
        expect(attempts).toBe(1)
      }
      const ready = sendButton(DraftWithCatalogEffect)
      expect(ready.disabled).toBe(false)
      ready.onClick()
      await vi.advanceTimersByTimeAsync(0)
      expect(sent.at(-1)).toMatchObject({
        method: 'conversations.create', params: { agent: 'claude', permissionMode: action === 'choose a permission' ? 'ask' : 'auto' }
      })
    } finally {
      cleanup?.()
      mountedDraft.read = null
      vi.useRealTimers()
    }
  })

  it.each(['loading', 'failed', 'ready'] as const)('lets an explicit permissions choice take precedence while settings are %s', async (status) => {
    const sent = draft()
    useCore.setState({
      chatSettingsStatus: status,
      chatSettings: status === 'ready' ? { promptSuggestions: true, defaultPermissionMode: 'readOnly' } : null
    })
    // Trigger the picker's handler during the draft render so SSR applies its local state update.
    if (status === 'failed') expect(sendButton().disabled).toBe(true)
    captured.chooseMode = 'acceptEdits'
    const send = sendButton()
    expect(send.disabled).toBe(false)
    send.onClick()
    await vi.waitFor(() => expect(sent).toMatchObject([{ method: 'conversations.create', params: { agent: 'codex', permissionMode: 'acceptEdits' } }]))
  })

  it.each(['unsupported', 'ready'] as const)('uses the remembered mode with settings %s and no default', async (status) => {
    const sent = draft(status === 'unsupported' ? ['chat-options'] : undefined)
    useCore.setState({
      chatSettingsStatus: status,
      chatSettings: status === 'ready' ? { promptSuggestions: true, defaultPermissionMode: null } : null
    })
    sendButton().onClick()
    await vi.waitFor(() => expect(sent).toMatchObject([{ method: 'conversations.create', params: { agent: 'codex', permissionMode: 'acceptEdits' } }]))
  })

  it.each([
    ['agy-cli', 'plan'], ['managed-acp', 'ask']
  ] as const)('waits for the local backend and sends the mode it supports on %s', async (backend, mode) => {
    const sent = draft(['chat-options', 'prompt-suggestions', 'environment'])
    useCore.setState({
      conversationDraftCarry: { text: 'Hello', projects: [], agent: 'antigravity', model: null },
      chatSettingsStatus: 'ready', chatSettings: { promptSuggestions: true, defaultPermissionMode: 'plan' }
    })
    const waiting = sendButton()
    expect(waiting.disabled).toBe(true)
    waiting.onClick()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(sent).toEqual([])
    useCore.setState({ environment: {
      checkedAt: 1, searchPath: [], detectedAgents: [],
      checks: [{ tool: 'antigravity', status: 'ok', version: '1.0.0', path: '/bin/agy', signedIn: true, runtime: { active: backend, available: ['agy-cli', 'managed-acp'] } }]
    } })
    const ready = sendButton()
    expect(ready.disabled).toBe(false)
    ready.onClick()
    await vi.waitFor(() => expect(sent).toMatchObject([{
      method: 'conversations.create', params: { agent: 'antigravity', permissionMode: mode }
    }]))
  })

  it('offers a retry and accepts an explicit mode when local backend detection fails', async () => {
    const sent = draft(['chat-options', 'prompt-suggestions', 'environment'])
    useCore.setState({
      conversationDraftCarry: { text: 'Hello', projects: [], agent: 'antigravity', model: null },
      chatSettingsStatus: 'ready', chatSettings: { promptSuggestions: true, defaultPermissionMode: 'plan' },
      environmentLoadFailed: true
    })
    expect(sendButton().disabled).toBe(true)
    const retry = captured.elements.find((element) => isValidElement<{ className?: string; children: string; onClick: () => void }>(element) &&
      element.type === 'button' && element.props.className === 'link-button' && element.props.children === t('ConversationDraft.retryPermissionSettings'))
    if (!isValidElement<{ onClick: () => void }>(retry)) throw new Error('Missing backend retry button')
    retry.props.onClick()
    await vi.waitFor(() => expect(sent).toMatchObject([{ method: 'system.environment', params: {} }]))
    captured.chooseMode = 'ask'
    const send = sendButton()
    expect(send.disabled).toBe(false)
    send.onClick()
    await vi.waitFor(() => expect(sent[1]).toMatchObject({ method: 'conversations.create', params: { agent: 'antigravity', permissionMode: 'ask' } }))
  })

  it('waits for the local backend before using automatic permission on a saved agent', async () => {
    const sent = draft(['chat-options', 'prompt-suggestions', 'environment'])
    const profile = AgentProfile.parse({
      id: '11111111-1111-4111-8111-111111111111', name: 'Developer', agent: 'antigravity',
      capability: 'develop', permissions: { mode: 'auto' }, archivedAt: null, createdAt: 1, updatedAt: 1
    })
    useCore.setState({
      draftProfileId: profile.id, agentProfiles: { [profile.id]: profile },
      chatSettingsStatus: 'ready', chatSettings: { promptSuggestions: true, defaultPermissionMode: null }
    })
    const waiting = sendButton()
    expect(waiting.disabled).toBe(true)
    waiting.onClick()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(sent).toEqual([])
    useCore.setState({ environment: {
      checkedAt: 1, searchPath: [], detectedAgents: [],
      checks: [{ tool: 'antigravity', status: 'ok', version: '1.0.0', path: '/bin/agy', signedIn: true, runtime: { active: 'agy-cli', available: ['agy-cli'] } }]
    } })
    sendButton().onClick()
    await vi.waitFor(() => expect(sent).toMatchObject([{
      method: 'conversations.create', params: { agent: 'antigravity', profileId: profile.id, permissionMode: 'auto' }
    }]))
  })

  it.each([false, true])('sends without a quota reading and ignores a repeated click (investigation: %s)', async (investigation) => {
    const sent = draft(['chat-options', 'prompt-suggestions', 'source-investigate', 'agent-accounts'])
    useCore.setState({
      chatSettingsStatus: 'ready', chatSettings: { promptSuggestions: true, defaultPermissionMode: 'ask' },
      conversationDraftIssue: investigation ? {
        provider: 'demo', instance: 'default', source: 'Demo', key: 'D-1', title: 'Issue', url: 'https://example.test/issues/D-1'
      } : null
    })
    const send = sendButton()
    expect(send.disabled).toBe(false)
    send.onClick()
    send.onClick()
    const method = investigation ? 'sources.investigate' : 'conversations.create'
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(sent.map((request) => request.method)).toEqual([method])
    send.onClick()
    await vi.waitFor(() => expect(sent.map((request) => request.method)).toEqual([method, method]))
  })

  it.each(['account', 'permissions', 'close'] as const)('checks %s changes before submitting after a quota prompt', async (change) => {
    const sent = draft(['chat-options', 'prompt-suggestions', 'agent-accounts'])
    const account = { agent: 'codex' as const, id: 'alternate', label: null, email: null, plan: null, signedIn: true, createdAt: 0 }
    useCore.setState({
      accounts: { accounts: [account], active: {}, autoSwitch: false },
      accountUsage: [{
        agent: 'codex', account: account.id, status: 'ok', plan: null, error: null, updatedAt: Date.now(), resetCredits: null,
        windows: [{ kind: 'session', model: null, usedPercent: 100, windowMinutes: 300, resetsAt: Date.now() + 60_000 }]
      }],
      chatSettingsStatus: 'ready', chatSettings: { promptSuggestions: true, defaultPermissionMode: 'readOnly' }
    })
    captured.chooseAccount = account.id
    sendButton().onClick()
    const asking = useConfirmDialog.getState().asking
    expect(asking).not.toBeNull()
    expect(sent).toEqual([])
    if (change === 'account') useCore.setState({ accounts: { accounts: [], active: {}, autoSwitch: false } })
    if (change === 'permissions') useCore.setState({ chatSettings: { promptSuggestions: true, defaultPermissionMode: 'acceptEdits' } })
    if (change === 'close') closeConversationDraft()
    asking?.answer(true)
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(sent).toEqual([])
    if (change === 'account') expect(useCore.getState().error).toBe(t('ConversationDraft.accountChanged'))
  })

  it('loads and displays the catalog for the account chosen in the draft', async () => {
    mountedDraft.values.clear()
    const personal = { agent: 'codex' as const, id: 'default', label: 'Personal', email: null, plan: null, signedIn: true, createdAt: 0 }
    const work = { ...personal, id: 'work', label: 'Work' }
    let account = personal
    const sent = draft(['chat-options', 'prompt-suggestions', 'conversation-accounts'], () => ({
      models: [{ id: account.id + '-model', label: account.label + ' Model', description: null, efforts: [], isDefault: true }],
      source: 'probe', complete: true, observedAt: Date.now()
    }))
    useCore.setState({
      accounts: { accounts: [personal, work], active: {}, autoSwitch: false },
      chatSettingsStatus: 'ready',
      chatSettings: { promptSuggestions: true, agentDefaultModels: { codex: { model: 'work-model' } } }
    })
    renderToStaticMarkup(createElement(DraftWithCatalogEffect))
    mountedDraft.read?.()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(renderToStaticMarkup(createElement(DraftWithCatalogEffect))).toContain('Personal Model')

    account = work
    captured.chooseAccount = work.id
    renderToStaticMarkup(createElement(DraftWithCatalogEffect))
    renderToStaticMarkup(createElement(DraftWithCatalogEffect))
    mountedDraft.read?.()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(renderToStaticMarkup(createElement(DraftWithCatalogEffect))).toContain('Work Model')
    expect(sent).toMatchObject([
      { method: 'conversations.chatCatalog', params: { agent: 'codex', account: 'default' } },
      { method: 'conversations.chatCatalog', params: { agent: 'codex', account: 'work' } }
    ])
    mountedDraft.values.clear()
  })

  it('uses permissions for the selected provider before the provider list arrives', async () => {
    const sent = draft(['chat-options', 'prompt-suggestions', 'model-providers', 'model-provider-gemini', 'environment'])
    useCore.setState({
      conversationDraftCarry: { text: 'Hello', projects: [], agent: 'antigravity', modelProvider: 'gemini-custom', model: null },
      chatSettingsStatus: 'ready', chatSettings: { promptSuggestions: true, defaultPermissionMode: 'plan' },
      modelProviders: [],
      environment: null
    })
    const send = sendButton()
    expect(send.disabled).toBe(false)
    send.onClick()
    await vi.waitFor(() => expect(sent).toMatchObject([{
      method: 'conversations.create', params: { agent: 'antigravity', modelProvider: 'gemini-custom', permissionMode: 'plan' }
    }]))
  })

  it.each([
    { codingRulesDisabled: true },
    { codingRuleIds: ['10000001-0000-4000-8000-000000000000'] }
  ])('preserves reused coding rule choices with unavailable chat settings: %j', async (rules) => {
    // The static renderer does not fetch the chat catalog, which a reused draft otherwise waits for.
    const sent = draft(['prompt-suggestions', 'coding-rules'])
    useCore.setState({
      chatSettingsStatus: 'failed',
      conversationDraftFrom: { key: 'copied', title: 'Original', configuration: { agent: 'codex', projectPaths: [], permissionMode: 'plan', model: null, effort: null, ...rules } }
    })
    const send = sendButton()
    expect(send.disabled).toBe(false)
    send.onClick()
    await vi.waitFor(() => expect(sent).toMatchObject([{
      method: 'conversations.create', params: { agent: 'codex', ...rules }
    }]))
  })

  it('discards a queued send if the draft connection is replaced before the create', async () => {
    const sent = draft()
    useCore.setState({ chatSettingsStatus: 'ready', chatSettings: { promptSuggestions: true, defaultPermissionMode: 'readOnly' } })
    sendButton().onClick()
    const replacement = draft()
    useCore.setState({ chatSettingsStatus: 'loading', chatSettings: null })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(sent).toEqual([])
    expect(replacement).toEqual([])
  })
})

describe('investigation draft images', () => {
  const render = () => renderToStaticMarkup(createElement(ConversationDraft))

  it('shows attached images with remove and add controls in an investigation draft', () => {
    const html = render()
    expect(html).toContain('chat-draft-source')
    expect(html).toContain('class="chat-images"')
    expect(html).toContain('class="chat-image-remove"')
    expect(html).toContain('class="chat-add-button"')
  })

  it('hides investigation image controls on older cores while ordinary drafts still support images', () => {
    const rpc = useCore.getState().rpc
    if (!rpc) throw new Error('missing test connection')
    useCore.setState({ rpc: { ...rpc, features: ['chat-images', 'source-investigate'] } })
    expect(render()).not.toContain('class="chat-add-button"')
    expect(render()).not.toContain('class="chat-images"')
    useCore.setState({ conversationDraftIssue: null })
    expect(render()).toContain('class="chat-add-button"')
    expect(render()).toContain('class="chat-images"')
  })
})

it('opens an agent-specific draft without agent selection or group chat controls', () => {
  const profile = AgentProfile.parse({ id: '11111111-1111-4111-8111-111111111111', name: '代码审查', description: '检查代码并提出建议', agent: 'codex', capability: 'readOnly', archivedAt: null, createdAt: 1, updatedAt: 1 })
  const rpc = useCore.getState().rpc
  if (!rpc) throw new Error('missing test connection')
  useCore.setState({ rpc: { ...rpc, features: [...rpc.features, 'discussions'] }, conversationDraftIssue: null, draftProfileId: profile.id, agentProfiles: { [profile.id]: profile } })
  const html = renderToStaticMarkup(createElement(ConversationDraft))
  expect(html).toContain('代码审查</h2>')
  expect(html).toContain('检查代码并提出建议')
  expect(html).toContain('agent-avatar')
  expect(html).not.toContain('role="radiogroup"')
  expect(html).not.toContain('chat-draft-invite')
  expect(html).not.toContain('chat-draft-agent"')

  useCore.setState({ draftProfileId: null })
  const ordinary = renderToStaticMarkup(createElement(ConversationDraft))
  expect(ordinary).toContain('aria-label="agent"')
  expect(ordinary).toContain('chat-draft-mode')
  expect(ordinary).toContain('chat-draft-invite')
})

it.each(['archived', 'channels', 'agent-changed', 'deleted'] as const)('degrades a reused draft when its profile is %s', (change) => {
  const profile = AgentProfile.parse({ id: '11111111-1111-4111-8111-111111111111', name: '代码审查', agent: 'codex', archivedAt: null, createdAt: 1, updatedAt: 1 })
  const rpc = useCore.getState().rpc
  if (!rpc) throw new Error('missing test connection')
  useCore.setState({
    rpc: { ...rpc, features: [...rpc.features, 'chat-options'] }, conversationDraftIssue: null, draftProfileId: profile.id,
    agentProfiles: change === 'deleted' ? {} : { [profile.id]: { ...profile,
      ...(change === 'archived' ? { archivedAt: 2 } : {}),
      ...(change === 'channels' ? { audience: 'channels' as const } : {}),
      ...(change === 'agent-changed' ? { agent: 'claude' as const } : {})
    } },
    conversationDraftFrom: { key: 'copied', title: 'Original', configuration: { agent: 'codex', projectPaths: [], permissionMode: 'plan', model: 'gpt-6', effort: 'high', profileId: profile.id } }
  })
  const html = renderToStaticMarkup(createElement(ConversationDraft))
  expect(html).not.toContain('代码审查</h2>')
  expect(html).not.toContain('class="agent-avatar"')
  expect(html).toContain('role="radiogroup"')
  expect(html).toContain('aria-label="权限模式：规划"')
})

it.each([
  { provider: 'provider-b', model: 'model-b', effort: 'low', expectedModel: 'model-b', expectedEffort: 'low' },
  { provider: 'provider-b', model: 'model-b', effort: null, expectedModel: 'model-b', expectedEffort: undefined },
  { provider: 'provider-b', model: null, effort: null, expectedModel: undefined, expectedEffort: undefined },
  { provider: 'provider-a', model: 'profile-default', effort: 'low', expectedModel: 'model-a', expectedEffort: 'high' }
])('scopes reused draft picks to $provider with model $model and effort $effort', ({ provider, model, effort, expectedModel, expectedEffort }) => {
  const profile = AgentProfile.parse({
    id: '11111111-1111-4111-8111-111111111111', name: 'Reviewer', agent: 'codex', modelProvider: provider,
    model, effort, archivedAt: null, createdAt: 1, updatedAt: 1
  })
  const initial: ConversationConfiguration = {
    agent: 'codex', projectPaths: [], modelProvider: 'provider-a', model: 'model-a', effort: 'high', permissionMode: 'plan', profileId: profile.id
  }
  expect(initialDraftPicks(initial, profile, null, provider)).toEqual({
    [`codex|${provider}`]: { model: expectedModel, effort: expectedEffort }
  })
})

it('resolves a changed profile provider without reusing the previous provider picks', () => {
  const profile = AgentProfile.parse({
    id: '11111111-1111-4111-8111-111111111111', name: 'Reviewer', agent: 'codex',
    modelProvider: 'provider-a', model: 'model-a', effort: 'high', archivedAt: null, createdAt: 1, updatedAt: 1
  })
  const picks = initialDraftPicks(undefined, profile, null, 'provider-a')
  const updatedProfile = { ...profile, modelProvider: 'provider-b', model: 'model-b', effort: 'low' }
  expect(resolveDraftModel(picks, 'codex', 'provider-b', updatedProfile, undefined, undefined)).toEqual({
    pick: { model: 'model-b', effort: 'low' }, selectedModel: 'model-b', modelId: 'model-b', effort: 'low', selectedEffort: 'low'
  })
})

it('falls back to the catalog default when a picked model is absent from the loaded catalog', () => {
  const picks = { 'codex|provider-b': { model: 'model-a', effort: 'high' } }
  const catalog: ChatCatalog = { models: [
    { id: 'model-b', label: 'Model B', description: null, efforts: ['low'], isDefault: true }
  ] }
  expect(resolveDraftModel(picks, 'codex', 'provider-b', null, undefined, catalog)).toEqual({
    pick: { model: 'model-a', effort: 'high' }, selectedModel: null, modelId: 'model-b', effort: null, selectedEffort: null
  })
})

describe('installed agent default models in ConversationDraft', () => {
  const catalog: ChatCatalog = {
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

  it('enforces priority: explicit pick > profile model > agentDefaultModels > stale draftChoices > external default, and isolates providers', () => {
    const agentDefault = { model: 'sonnet', effort: 'high' }
    const staleRemembered = { model: 'opus', effort: 'low' }

    // agentDefaultModels overrides stale draftChoices for display and omits model/effort on the wire so core applies it.
    // Only a fresh, provably complete catalog retires an unlisted default; incomplete, stale, or stage catalogs keep it.
    expect(resolveDraftModel({}, 'claude', null, null, staleRemembered, catalog, { model: 'retired', effort: 'high' })).toMatchObject({ pick: {}, selectedModel: null, modelId: 'opus', effort: null, selectedEffort: null })
    expect(resolveDraftModel({}, 'claude', null, null, staleRemembered, { ...catalog, complete: false }, { model: 'retired', effort: 'high' })).toMatchObject({ pick: {}, selectedModel: null, modelId: 'retired', effort: 'high', selectedEffort: null })
    expect(resolveDraftModel({}, 'claude', null, null, staleRemembered, { ...catalog, observedAt: Date.now() - 10 * 60_000 }, { model: 'retired', effort: 'high' })).toMatchObject({ pick: {}, selectedModel: null, modelId: 'retired', effort: 'high', selectedEffort: null })
    expect(resolveDraftModel({}, 'claude', null, null, staleRemembered, { ...catalog, source: 'stage', complete: false }, { model: 'retired', effort: 'high' })).toMatchObject({ pick: {}, selectedModel: null, modelId: 'retired', effort: 'high', selectedEffort: null })
    expect(resolveDraftModel({}, 'claude', null, null, staleRemembered, catalog, agentDefault)).toEqual({
      pick: {}, selectedModel: null, modelId: 'sonnet', effort: 'high', selectedEffort: null
    })

    // Explicit page model override wins without inheriting agentDefault's effort.
    expect(resolveDraftModel({ 'claude|': { model: 'haiku' } }, 'claude', null, null, staleRemembered, catalog, agentDefault)).toEqual({
      pick: { model: 'haiku' }, selectedModel: 'haiku', modelId: 'haiku', effort: null, selectedEffort: null
    })

    // Explicit page effort alone keeps agentDefault's model while overriding effort on display and wire.
    expect(resolveDraftModel({ 'claude|': { effort: 'low' } }, 'claude', null, null, staleRemembered, catalog, agentDefault)).toEqual({
      pick: { effort: 'low' }, selectedModel: null, modelId: 'sonnet', effort: 'low', selectedEffort: 'low'
    })

    // Saved profile without an explicit model inherits agentDefault; saved profile with a model overrides it.
    const defaultProfile = AgentProfile.parse({ id: '11111111-1111-4111-8111-111111111111', name: 'Helper', agent: 'claude', archivedAt: null, createdAt: 1, updatedAt: 1 })
    expect(resolveDraftModel({}, 'claude', null, defaultProfile, staleRemembered, catalog, agentDefault)).toEqual({
      pick: { model: undefined, effort: undefined }, selectedModel: null, modelId: 'sonnet', effort: 'high', selectedEffort: null
    })
    const pinnedProfile = { ...defaultProfile, model: 'haiku', effort: null }
    expect(resolveDraftModel({}, 'claude', null, pinnedProfile, staleRemembered, catalog, agentDefault)).toEqual({
      pick: { model: 'haiku', effort: undefined }, selectedModel: 'haiku', modelId: 'haiku', effort: null, selectedEffort: null
    })

    // Clearing agentDefault restores remembered draftChoices (if any) or the external catalog default.
    expect(resolveDraftModel({}, 'claude', null, null, undefined, catalog, undefined)).toEqual({
      pick: {}, selectedModel: null, modelId: 'opus', effort: null, selectedEffort: null
    })
    expect(resolveDraftModel({}, 'claude', null, null, staleRemembered, catalog, undefined)).toEqual({
      pick: { model: 'opus', effort: 'low' }, selectedModel: 'opus', modelId: 'opus', effort: 'low', selectedEffort: 'low'
    })

    // Provider routes ignore native agentDefaultModels completely.
    expect(resolveDraftModel({}, 'claude', 'gw', null, { model: 'proxy-fast' }, providerCatalog, agentDefault)).toEqual({
      pick: { model: 'proxy-fast' }, selectedModel: 'proxy-fast', modelId: 'proxy-fast', effort: null, selectedEffort: null
    })
    expect(resolveDraftModel({}, 'claude', 'gw', null, undefined, providerCatalog, agentDefault)).toEqual({
      pick: {}, selectedModel: null, modelId: 'proxy-default', effort: null, selectedEffort: null
    })
  })

  it('displays agentDefaultModels in ConversationDraft, does not send stale draftChoices on create, and keeps one-off overrides out of draftChoices', async () => {
    setLocale('zh-CN')
    mountedDraft.values.clear()
    const sent: Array<{ id: number; method: string; params: Record<string, unknown> }> = []
    const client = createRpcClient((frame) => {
      const request = JSON.parse(frame)
      sent.push(request)
      if (request.method === 'conversations.chatCatalog') {
        client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: catalog }))
        return
      }
      client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message: 'stop after create' } }))
    })
    useCore.setState({
      rpc: { ...client, features: ['chat-options', 'prompt-suggestions'], close() {}, closed: new Promise(() => {}) },
      conversationDraft: true,
      conversationDraftIssue: null,
      conversationDraftCarry: { text: 'Hello', projects: [], agent: 'claude', model: null },
      chatSettingsStatus: 'ready',
      chatSettings: { promptSuggestions: true, agentDefaultModels: { claude: { model: 'sonnet', effort: 'high' } } }
    })
    usePreferences.setState({ ...usePreferences.getState(), draftChoices: { claude: { mode: 'acceptEdits', model: 'opus', effort: 'low' } } })

    const renderMounted = () => {
      captured.elements.length = 0
      mountedDraft.cursor = 0
      mountedDraft.rendering = true
      try {
        return renderToStaticMarkup(createElement(() => ConversationDraft()))
      } finally {
        mountedDraft.rendering = false
      }
    }

    renderMounted()
    mountedDraft.read?.()
    await new Promise<void>((resolve) => setImmediate(resolve))
    const html = renderMounted()
    expect(html).toContain('Claude Sonnet')
    expect(html).toContain('高')

    // Submitting without a page pick omits model/effort instead of sending stale draftChoices ('opus').
    const sendBtn = captured.elements.slice().reverse().find((el) =>
      isValidElement<{ className?: string; onClick: () => void }>(el) && el.type === 'button' && el.props.className === 'chat-input-button'
    )
    if (!isValidElement<{ onClick: () => void }>(sendBtn)) throw new Error('missing send button')
    sendBtn.props.onClick()
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'conversations.create')).toBe(true))
    const createCall = sent.find((each) => each.method === 'conversations.create')!
    expect(createCall.params.agent).toBe('claude')
    expect(createCall.params.model).toBeUndefined()
    expect(createCall.params.effort).toBeUndefined()

    // Explicit page override updates display and sends explicit model, without polluting draftChoices.
    const modelPicker = captured.elements.find((el) =>
      isValidElement<{ onModel?: (value: string) => void; model?: string | null }>(el) && typeof el.props.onModel === 'function'
    )
    if (!isValidElement<{ onModel: (value: string) => void }>(modelPicker)) throw new Error('missing model picker')
    modelPicker.props.onModel('haiku')
    const overriddenHtml = renderMounted()
    expect(overriddenHtml).toContain('Claude Haiku')
    expect(overriddenHtml).not.toContain('高')
    expect(usePreferences.getState().draftChoices.claude).toEqual({ mode: 'acceptEdits', model: 'opus', effort: 'low' })
  })
})

it('restores remembered permission mode and uses the agy-cli backend modes for Antigravity on a Gemini provider', () => {
  setLocale('zh-CN')
  const provider: ModelProvider = {
    id: 'gemini-custom',
    name: 'My Gemini',
    preset: 'custom',
    anthropic: null,
    openai: null,
    gemini: { baseUrl: 'https://generativelanguage.googleapis.com' },
    models: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', contextWindow: null, maxOutput: null, efforts: ['low', 'high', 'xhigh'] }],
    defaultModel: 'gemini-4-neon',
    smallModel: 'gemini-4-neon',
    agents: ['antigravity'],
    headers: {},
    smallJobs: 'provider',
    hasKey: true,
    revision: 1,
    createdAt: 1,
    updatedAt: 1
  }
  const rpc = useCore.getState().rpc
  if (!rpc) throw new Error('missing test connection')
  useCore.setState({
    rpc: { ...rpc, features: [...rpc.features, 'chat-options', 'model-providers', 'model-provider-gemini'] },
    conversationDraftIssue: null,
    chatSettingsStatus: 'unsupported',
    modelProviders: [provider],
    environment: {
      checkedAt: 1,
      searchPath: [],
      checks: [{ tool: 'antigravity', status: 'ok', version: '1.0.0', path: '/bin/agy', signedIn: false, runtime: { active: 'managed-acp', available: ['agy-cli', 'managed-acp'] } }],
      detectedAgents: []
    },
    conversationDraftCarry: { text: '', projects: [], agent: 'antigravity', modelProvider: provider.id, model: null }
  })
  usePreferences.setState({
    ...usePreferences.getState(),
    draftChoices: { antigravity: { mode: 'ask' } },
    providerDraftChoices: { [providerChoiceKey('antigravity', provider.id)]: { mode: 'plan', model: 'gemini-4-neon', effort: 'xhigh' } }
  })
  const html = renderToStaticMarkup(createElement(ConversationDraft))
  // Even though runtime.active is managed-acp (which has no plan mode), providerModes keeps plan offered and restored.
  expect(html).toContain('My Gemini')
  expect(html).toContain('aria-label="权限模式：规划"')

  usePreferences.setState({
    ...usePreferences.getState(),
    providerDraftChoices: { [providerChoiceKey('antigravity', provider.id)]: { mode: 'auto', model: 'gemini-4-neon', effort: 'xhigh' } }
  })
  const autoFallbackHtml = renderToStaticMarkup(createElement(ConversationDraft))
  // agy ACP under gemini-api-key does not offer auto mode, so a remembered auto falls back to ask.
  expect(autoFallbackHtml).not.toContain('自动判断')
  expect(autoFallbackHtml).toContain('逐项确认')

  usePreferences.setState({
    ...usePreferences.getState(),
    providerDraftChoices: { [providerChoiceKey('antigravity', provider.id)]: { mode: 'bypass', model: 'gemini-4-neon', effort: 'xhigh' } }
  })
  const bypassHtml = renderToStaticMarkup(createElement(ConversationDraft))
  expect(bypassHtml).toContain('全部放行')
})

describe('default permission mode in ConversationDraft', () => {
  it('resolves priority cleanly across global default, explicit override, fallback, and preserved flows', () => {
    const codexModes = ['ask', 'acceptEdits', 'plan', 'readOnly', 'bypass'] as const
    const claudeModes = ['ask', 'acceptEdits', 'plan', 'bypass'] as const
    const base: Parameters<typeof resolveDraftPermissionMode>[0] = {
      agent: 'codex',
      offeredModes: codexModes,
      profile: null,
      issue: false,
      reused: false,
      explicitMode: undefined,
      rememberedMode: 'bypass',
      investigationMode: null,
      globalDefault: null,
      catalogLoading: false
    }

    // No global default preserves remembered choice.
    expect(resolveDraftPermissionMode(base)).toEqual({ mode: 'bypass', fallbackFrom: null })
    // Global default applies over remembered choice for ordinary new conversations.
    expect(resolveDraftPermissionMode({ ...base, globalDefault: 'plan' })).toEqual({ mode: 'plan', fallbackFrom: null })
    // Page-level explicit choice overrides global default.
    expect(resolveDraftPermissionMode({ ...base, globalDefault: 'plan', explicitMode: 'ask' })).toEqual({ mode: 'ask', fallbackFrom: null })
    // An unsupported explicit choice falls back to the agent default rather than escalating back to globalDefault or remembered bypass.
    expect(resolveDraftPermissionMode({ ...base, agent: 'claude', offeredModes: claudeModes, globalDefault: 'bypass', explicitMode: 'auto' })).toEqual({ mode: 'ask', fallbackFrom: null })
    expect(resolveDraftPermissionMode({ ...base, agent: 'claude', offeredModes: claudeModes, reused: true, explicitMode: 'auto', rememberedMode: 'bypass' })).toEqual({ mode: 'ask', fallbackFrom: null })
    // Unsupported global default falls back to the agent's own default (not remembered bypass) and reports fallbackFrom.
    expect(resolveDraftPermissionMode({ ...base, globalDefault: 'auto' })).toEqual({ mode: 'acceptEdits', fallbackFrom: 'auto' })
    // Claude waiting for model catalog does not flash fallback notice for auto mode until catalog settles.
    expect(resolveDraftPermissionMode({ ...base, agent: 'claude', offeredModes: claudeModes, globalDefault: 'auto', catalogLoading: true })).toEqual({ mode: 'ask', fallbackFrom: null })
    expect(resolveDraftPermissionMode({ ...base, agent: 'claude', offeredModes: claudeModes, globalDefault: 'auto', catalogLoading: false })).toEqual({ mode: 'ask', fallbackFrom: 'auto' })
    // Issue investigation, reused configuration, and read-only profiles keep their own rules.
    expect(resolveDraftPermissionMode({ ...base, issue: true, investigationMode: 'plan', globalDefault: 'bypass' })).toEqual({ mode: 'plan', fallbackFrom: null })
    expect(resolveDraftPermissionMode({ ...base, reused: true, rememberedMode: 'ask', globalDefault: 'bypass' })).toEqual({ mode: 'ask', fallbackFrom: null })
    const readOnlyProfile = AgentProfile.parse({ id: '11111111-1111-4111-8111-111111111111', name: 'Reviewer', agent: 'codex', capability: 'readOnly', archivedAt: null, createdAt: 1, updatedAt: 1 })
    expect(resolveDraftPermissionMode({ ...base, profile: readOnlyProfile, globalDefault: 'bypass' })).toEqual({ mode: 'readOnly', fallbackFrom: null })
    // Held to reading by its instructions, it starts in the read-only mode where its agent has one, and the pick goes.
    expect(resolveDraftPermissionMode({ ...base, profile: readOnlyProfile, globalDefault: 'bypass', readsByInstruction: true })).toEqual({ mode: 'readOnly', fallbackFrom: null })
    expect(resolveDraftPermissionMode({ ...base, profile: readOnlyProfile, explicitMode: 'bypass', readsByInstruction: true })).toEqual({ mode: 'bypass', fallbackFrom: null })
    const geminiReader = AgentProfile.parse({ ...readOnlyProfile, agent: 'gemini' })
    expect(resolveDraftPermissionMode({ ...base, agent: 'gemini', offeredModes: ['ask', 'acceptEdits', 'plan'], profile: geminiReader, readsByInstruction: true })).toEqual({ mode: 'ask', fallbackFrom: null })
  })

  it('preselects the global default, explains fallback clearly, and highlights auto/bypass descriptions', () => {
    setLocale('zh-CN')
    const rpc = useCore.getState().rpc
    if (!rpc) throw new Error('missing test connection')
    useCore.setState({
      rpc: { ...rpc, features: [...rpc.features, 'chat-options'] },
      conversationDraftIssue: null,
      conversationDraftCarry: { text: '', projects: [], agent: 'codex', model: null },
      chatSettingsStatus: 'ready',
      chatSettings: { promptSuggestions: true, defaultPermissionMode: 'plan' }
    })
    usePreferences.setState({ ...usePreferences.getState(), draftChoices: { codex: { mode: 'bypass' } } })

    // Supported global default ('plan') overrides remembered 'bypass'.
    const planHtml = renderToStaticMarkup(createElement(ConversationDraft))
    expect(planHtml).toContain('aria-label="权限模式：规划"')
    expect(planHtml).not.toContain('chat-draft-permission-note')

    // Unsupported global default ('auto' on Codex) falls back to Codex default ('acceptEdits') with explanation.
    useCore.setState({ chatSettings: { promptSuggestions: true, defaultPermissionMode: 'auto' } })
    const fallbackHtml = renderToStaticMarkup(createElement(ConversationDraft))
    expect(fallbackHtml).toContain('aria-label="权限模式：自动"')
    expect(fallbackHtml).toContain('class="chat-draft-permission-note" data-tone="fallback"')
    expect(fallbackHtml).toContain('默认「自动判断」暂不被 Codex 支持，已采用「自动」')
    expect(fallbackHtml).toContain('在项目里自由修改，越界时才问')

    // Supported 'acceptEdits' (Codex's "自动") visibly explains which actions still ask.
    useCore.setState({ chatSettings: { promptSuggestions: true, defaultPermissionMode: 'acceptEdits' } })
    const autoHtml = renderToStaticMarkup(createElement(ConversationDraft))
    expect(autoHtml).toContain('class="chat-draft-permission-note"')
    expect(autoHtml).toContain('自动：在项目里自由修改，越界时才问')

    // High-privilege 'bypass' visibly explains its impact with bypass tone.
    useCore.setState({ chatSettings: { promptSuggestions: true, defaultPermissionMode: 'bypass' } })
    const bypassHtml = renderToStaticMarkup(createElement(ConversationDraft))
    expect(bypassHtml).toContain('class="chat-draft-permission-note" data-tone="bypass"')
    expect(bypassHtml).toContain('全部放行：什么都不问，也不受沙箱限制')

    // Reused configuration keeps its own permissionMode instead of global 'bypass'.
    useCore.setState({
      conversationDraftFrom: { key: 'reused', title: 'Old', configuration: { agent: 'codex', projectPaths: [], permissionMode: 'ask', model: null, effort: null } }
    })
    const reusedHtml = renderToStaticMarkup(createElement(ConversationDraft))
    expect(reusedHtml).toContain('aria-label="权限模式：逐项确认"')
    expect(reusedHtml).not.toContain('data-tone="bypass"')
  })
})
