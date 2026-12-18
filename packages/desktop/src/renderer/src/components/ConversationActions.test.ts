import { createElement, isValidElement, type ComponentProps, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { agentDescriptor, AgentProfile, createRpcClient, type AgentAccounts, type Conversation, type ConversationConfiguration, type RpcConnection } from '@antumi/protocol'
import { conversationDraftKey, openConversationDraft, useCore } from '../core-store'
import { composerDraft, EMPTY_DRAFT, saveComposerDraft } from '../composer-drafts'
import { useInitialMessages } from '../initial-messages'
import { resetDismissedPetFailures, useDismissedPetFailures } from '../pet-dismissed-failures'
import { useConfirmDialog } from '../confirm-dialog'
import { archiveConversation, continueConversation, ConversationContextMenu, deleteConversation, copyConversationId, newConversationFrom, sendToNewConversation } from './ConversationActions'
import { ConversationDraft } from './ConversationDraft'
import { ConversationView } from './ConversationView'

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

const source: Conversation = {
  id: '11111111-1111-4111-8111-111111111111', title: 'Original', titleLocked: false, agent: 'claude',
  workspacePath: '/worktree/app', projectPaths: ['/worktree/app', '/worktree/lib'], managedWorkspace: false,
  sessionId: 'running-session', createdAt: 1, updatedAt: 1, chat: { turn: 'running' },
  chatOptions: { permissionMode: 'acceptEdits', model: 'old', effort: 'low' }
}
const configuration: ConversationConfiguration = { agent: 'codex', projectPaths: ['/worktree/app', '/worktree/lib'], permissionMode: 'plan', model: 'gpt-6', effort: 'high' }
const profile = AgentProfile.parse({ id: '33333333-3333-4333-8333-333333333333', name: '代码审查', agent: 'codex', capability: 'readOnly', archivedAt: null, createdAt: 1, updatedAt: 1 })
const accounts: AgentAccounts = {
  accounts: ['default', 'work', 'personal'].map((id) => ({ id, agent: 'codex', label: id, email: null, plan: null, signedIn: true, createdAt: 1 })),
  active: { codex: 'default' }, autoSwitch: false
}

function localProfile(change: 'missing' | 'archived' | 'channels' | 'agent-changed') {
  return change === 'missing' ? {} : { [profile.id]: { ...profile,
    ...(change === 'archived' ? { archivedAt: 2 } : {}),
    ...(change === 'channels' ? { audience: 'channels' as const } : {}),
    ...(change === 'agent-changed' ? { agent: 'claude' as const } : {})
  } }
}

function connect(features = ['conversation-configuration', 'chat-options']) {
  const sent: Array<{ id: number; method: string; params: unknown }> = []
  const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
  const rpc: RpcConnection = { ...client, features, close() {}, closed: new Promise(() => {}) }
  useCore.setState({ rpc, conversations: { [source.id]: source }, section: 'conversations', selectedConversationId: source.id })
  return { rpc, sent }
}

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  resetDismissedPetFailures()
})
afterEach(() => {
  useInitialMessages.setState({}, true)
  saveComposerDraft(source.id, EMPTY_DRAFT)
  saveComposerDraft(null, EMPTY_DRAFT)
  const from = useCore.getState().conversationDraftFrom
  if (from) saveComposerDraft(from.key, EMPTY_DRAFT)
})

describe('new conversation from current settings', () => {
  it.each(['develop', 'readOnly'] as const)('opens a %s profile draft with its avatar, controls and selected account', async (capability) => {
    const { rpc, sent } = connect(['conversation-configuration', 'chat-options', 'conversation-accounts'])
    useCore.setState({ agentProfiles: { [profile.id]: { ...profile, capability } }, accounts })
    const opening = newConversationFrom(source)
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: { ...configuration, profileId: profile.id, account: 'work', permissionMode: 'acceptEdits' } }))
    await opening
    expect(useCore.getState().draftProfileId).toBe(profile.id)
    const html = renderToStaticMarkup(createElement(ConversationDraft))
    expect(html).toContain('代码审查</h2>')
    expect(html).toContain('class="agent-avatar"')
    expect(html).not.toContain('role="radiogroup"')
    expect(html).toContain('aria-label="账号：work"')
    const permission = html.match(/<button[^>]*aria-label="权限模式：[^"]*"[^>]*>/)?.[0]
    expect(permission).toBeDefined()
    if (capability === 'readOnly') {
      expect(permission).toContain('权限模式：只读')
      expect(permission).toContain('disabled=""')
    } else expect(permission).not.toContain('disabled=""')
  })

  it.each(['provider', 'profile-provider', 'removed-account'] as const)('drops the copied account for %s', async (change) => {
    const { rpc, sent } = connect(['conversation-configuration', 'chat-options', 'conversation-accounts'])
    const provider = '44444444-4444-4444-8444-444444444444'
    useCore.setState({ accounts, agentProfiles: { [profile.id]: { ...profile, modelProvider: change === 'profile-provider' ? provider : null } } })
    const opening = newConversationFrom(source)
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: {
      ...configuration, ...(change === 'provider' ? { modelProvider: provider } : { profileId: profile.id }), account: change === 'removed-account' ? 'removed' : 'work'
    } }))
    await opening
    const html = renderToStaticMarkup(createElement(ConversationDraft))
    expect(html).not.toContain('aria-label="账号：work"')
    if (change === 'removed-account') expect(html).toContain('aria-label="账号：当前账号"')
    else expect(html).not.toContain('aria-label="账号：')
    if (change === 'profile-provider') expect(html).toMatch(/<button[^>]*aria-label="服务商：[^"]*"[^>]*disabled=""/)
  })

  it.each(['missing', 'archived', 'channels', 'agent-changed'] as const)('opens an ordinary draft when its local profile is %s', async (change) => {
    const { rpc, sent } = connect(['conversation-configuration', 'chat-options', 'conversation-accounts'])
    useCore.setState({ agentProfiles: localProfile(change), accounts })
    const reused = { ...configuration, profileId: profile.id, account: 'work' }
    const opening = newConversationFrom(source)
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: reused }))
    await opening
    expect(useCore.getState()).toMatchObject({ draftProfileId: null, conversationDraftFrom: { configuration: reused }, conversationDraftProjects: { paths: configuration.projectPaths } })
    const html = renderToStaticMarkup(createElement(ConversationDraft))
    expect(html).toContain('role="radiogroup"')
    expect(html).toContain('aria-label="权限模式：规划"')
    expect(html).toContain('aria-label="账号：work"')
  })

  it('uses distinct component and composer keys for reused configurations sharing a profile', async () => {
    const { rpc, sent } = connect(['conversation-configuration', 'chat-options', 'conversation-accounts'])
    useCore.setState({ agentProfiles: { [profile.id]: { ...profile, capability: 'develop' } }, accounts })
    openConversationDraft(undefined, null, null, profile.id)
    const pinned = conversationDraftKey(profile.id, null)
    const first = newConversationFrom(source)
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: { ...configuration, profileId: profile.id, account: 'work' } }))
    await first
    const previous = useCore.getState().conversationDraftFrom
    if (!previous) throw new Error('missing reused draft')
    const firstKey = conversationDraftKey(profile.id, previous)
    saveComposerDraft(previous.key, { ...EMPTY_DRAFT, text: 'old composer' })
    const next = { ...configuration, profileId: profile.id, account: 'personal', model: 'other-model', effort: 'low', permissionMode: 'acceptEdits' }
    const second = newConversationFrom({ ...source, id: '55555555-5555-4555-8555-555555555555', title: 'Another' })
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[1]?.id, result: next }))
    await second
    const current = useCore.getState().conversationDraftFrom
    if (!current) throw new Error('missing next draft')
    expect(new Set([pinned, firstKey, conversationDraftKey(profile.id, current)]).size).toBe(3)
    expect(current.configuration).toEqual(next)
    expect(composerDraft(previous.key)).toEqual(EMPTY_DRAFT)
    expect(composerDraft(current.key)).toEqual(EMPTY_DRAFT)
    const html = renderToStaticMarkup(createElement(ConversationDraft))
    expect(html).toContain('aria-label="账号：personal"')
    expect(html).toContain('aria-label="权限模式：自动"')
    expect(html).not.toContain('old composer')
  })

  it('opens a blank draft from the core snapshot without creating a conversation or touching other drafts', async () => {
    const { rpc, sent } = connect()
    saveComposerDraft(null, { text: 'ordinary draft', mentions: [], images: [] })
    saveComposerDraft(source.id, { text: 'source input', mentions: [], images: [{ id: `${'a'.repeat(64)}.png`, width: 16, height: 16 }] })
    const opening = newConversationFrom(source)
    expect(sent).toMatchObject([{ method: 'conversations.configuration', params: { id: source.id } }])
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: configuration }))
    await opening
    const state = useCore.getState()
    expect(state).toMatchObject({ conversationDraft: true, selectedConversationId: null, conversationDraftIssue: null, conversationDraftProjects: { paths: configuration.projectPaths }, conversationDraftFrom: { title: source.title, configuration } })
    expect(state.conversations).toEqual({ [source.id]: source })
    expect(composerDraft(null).text).toBe('ordinary draft')
    expect(composerDraft(source.id).images).toHaveLength(1)
    expect(composerDraft(state.conversationDraftFrom!.key)).toEqual(EMPTY_DRAFT)
    expect(sent).toHaveLength(1)
    const html = renderToStaticMarkup(createElement(ConversationDraft))
    expect(html).toContain('aria-label="权限模式：规划"')
    expect(html).toContain('Original')
    expect(html).toContain('开始新的会话')
    expect(html).not.toContain('ordinary draft')
    expect(html).not.toContain('source input')
  })

  it('preserves the current page on failure and starts afresh on every successful request', async () => {
    const { rpc, sent } = connect()
    const failed = newConversationFrom(source)
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, error: { code: -32000, message: 'source is gone' } }))
    await failed
    expect(useCore.getState()).toMatchObject({ selectedConversationId: source.id, conversationDraft: false })
    const first = newConversationFrom(source)
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[1]?.id, result: configuration }))
    await first
    const previous = useCore.getState().conversationDraftFrom!
    saveComposerDraft(previous.key, { text: 'unsent', mentions: [], images: [] })
    const second = newConversationFrom(source)
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[2]?.id, result: configuration }))
    await second
    expect(useCore.getState().conversationDraftFrom?.key).not.toBe(previous.key)
    expect(composerDraft(previous.key)).toEqual(EMPTY_DRAFT)
  })

  it('offers the header action only for ordinary conversations on a supporting core', () => {
    connect()
    const render = () => renderToStaticMarkup(createElement(ConversationView, { id: source.id }))
    expect(render()).toContain('aria-label="沿用配置开新会话"')
    connect([])
    expect(render()).not.toContain('aria-label="沿用配置开新会话"')
    connect()
    for (const patch of [{ taskId: 'task' }, { discussionId: 'group' }, { routineId: 'routine' }, { squadRunId: 'squad' }, { helperOf: 'parent' }]) {
      useCore.setState({ conversations: { [source.id]: { ...source, ...patch } } })
      expect(render()).not.toContain('aria-label="沿用配置开新会话"')
    }
  })
})

describe('send to a new conversation', () => {
  const image = { id: `${'b'.repeat(64)}.png`, width: 16, height: 16 }
  const created: Conversation = { ...source, id: '22222222-2222-4222-8222-222222222222', agent: 'codex', sessionId: null, chat: undefined }

  it.each(['develop', 'readOnly'] as const)('sends with a %s profile, its mode and account', async (capability) => {
    const { rpc, sent } = connect()
    useCore.setState({ agentProfiles: { [profile.id]: { ...profile, capability } }, accounts })
    const sending = sendToNewConversation(source, 'next task', [])
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: { ...configuration, profileId: profile.id, account: 'work', permissionMode: 'acceptEdits' } }))
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).toMatchObject({ method: 'conversations.create', params: {
      agent: 'codex', projectPaths: configuration.projectPaths, profileId: profile.id, account: 'work',
      permissionMode: capability === 'readOnly' ? agentDescriptor('codex').readOnlyMode : 'acceptEdits', model: configuration.model, effort: configuration.effort
    } })
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[1]?.id, result: created }))
    await vi.waitFor(() => expect(sent[2]).toMatchObject({ method: 'conversations.send', params: { id: created.id, text: 'next task' } }))
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[2]?.id, result: { ok: true } }))
    expect(await sending).toBe(true)
  })

  it.each([
    { model: 'model-b', effort: 'low' },
    { model: 'model-b', effort: null },
    { model: null, effort: null }
  ])('reconciles a changed local profile provider with model $model and effort $effort', async ({ model, effort }) => {
    const { rpc, sent } = connect()
    const provider = 'provider-b'
    useCore.setState({ accounts, agentProfiles: { [profile.id]: { ...profile, capability: 'develop', modelProvider: provider, model, effort } } })
    const sending = sendToNewConversation(source, 'next task', [])
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: {
      ...configuration, profileId: profile.id, modelProvider: 'provider-a', model: 'model-a', effort: 'high', account: 'work'
    } }))
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).toMatchObject({ method: 'conversations.create' })
    expect(sent[1]?.params).toEqual({
      agent: 'codex', projectPaths: configuration.projectPaths, allowBypass: true, permissionMode: configuration.permissionMode,
      profileId: profile.id, modelProvider: provider, ...(model ? { model } : {}), ...(effort ? { effort } : {})
    })
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[1]?.id, error: { code: -32000, message: 'stop after checking create' } }))
    expect(await sending).toBe(false)
  })

  it.each(['provider', 'profile-provider', 'removed-account'] as const)('sends without account for %s', async (change) => {
    const { rpc, sent } = connect()
    const provider = '44444444-4444-4444-8444-444444444444'
    useCore.setState({ accounts, agentProfiles: { [profile.id]: { ...profile, modelProvider: change === 'profile-provider' ? provider : null } } })
    const sending = sendToNewConversation(source, 'next task', [])
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: {
      ...configuration, ...(change === 'provider' ? { modelProvider: provider } : { profileId: profile.id }), account: change === 'removed-account' ? 'removed' : 'work'
    } }))
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]?.params).not.toHaveProperty('account')
    if (change !== 'removed-account') expect(sent[1]?.params).toHaveProperty('modelProvider', provider)
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[1]?.id, error: { code: -32000, message: 'stop after checking create' } }))
    expect(await sending).toBe(false)
  })

  it.each(['missing', 'archived', 'channels', 'agent-changed', 'no-profile-id'] as const)('still creates without profileId when the profile is %s', async (change) => {
    const { rpc, sent } = connect()
    useCore.setState({ accounts, agentProfiles: change === 'no-profile-id' ? { [profile.id]: profile } : localProfile(change) })
    const sending = sendToNewConversation(source, 'next task', [])
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: { ...configuration, ...(change === 'no-profile-id' ? {} : { profileId: profile.id }), account: 'work' } }))
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).toMatchObject({ method: 'conversations.create', params: { agent: 'codex', projectPaths: configuration.projectPaths, permissionMode: 'plan', model: 'gpt-6', effort: 'high', account: 'work' } })
    expect(sent[1]?.params).not.toHaveProperty('profileId')
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[1]?.id, result: created }))
    await vi.waitFor(() => expect(sent[2]).toMatchObject({ method: 'conversations.send', params: { id: created.id, text: 'next task' } }))
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[2]?.id, result: { ok: true } }))
    expect(await sending).toBe(true)
  })

  it('creates it on the core snapshot and opens it on the message, leaving the source alone', async () => {
    const { rpc, sent } = connect(['conversation-configuration', 'chat-options', 'deferred-conversation-start'])
    const reply = (index: number, result: unknown) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[index]?.id, result }))
    const sending = sendToNewConversation(source, 'next task', [image])
    expect(sent).toMatchObject([{ method: 'conversations.configuration', params: { id: source.id } }])
    reply(0, configuration)
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).toMatchObject({ method: 'conversations.create', params: {
      agent: 'codex', projectPaths: configuration.projectPaths, deferStart: true, allowBypass: true, permissionMode: 'plan', model: 'gpt-6', effort: 'high'
    } })
    reply(1, created)
    expect(await sending).toBe(true)
    expect(useCore.getState().selectedConversationId).toBe(created.id)
    expect(useInitialMessages.getState()[created.id]).toMatchObject({ text: 'next task', images: [image] })
    await vi.waitFor(() => expect(sent[2]).toMatchObject({ method: 'conversations.continue', params: { id: created.id } }))
    expect(JSON.stringify(sent.slice(1))).not.toContain(source.id)
  })

  it('sends nothing for a conversation whose settings cannot be reused, and stays put when core refuses', async () => {
    const { rpc, sent } = connect()
    expect(await sendToNewConversation({ ...source, taskId: 'task' }, 'next task', [])).toBe(false)
    expect(sent).toHaveLength(0)
    const sending = sendToNewConversation(source, 'next task', [])
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, error: { code: -32000, message: 'source is gone' } }))
    expect(await sending).toBe(false)
    expect(sent).toHaveLength(1)
    expect(useCore.getState().selectedConversationId).toBe(source.id)
  })

  it('offers restart in the context menu only when a conversation exited unexpectedly', () => {
    function InlineMenu(props: ComponentProps<typeof ConversationContextMenu>) {
      const tree = ConversationContextMenu(props)
      return isValidElement<{ children?: ReactNode }>(tree) ? createElement('div', null, tree.props.children) : null
    }
    const renderMenu = (conversation: Conversation) =>
      renderToStaticMarkup(createElement(InlineMenu, { conversation, at: { x: 0, y: 0 }, onClose: () => {}, onRename: () => {}, onHandoff: () => {} }))

    connect(['conversation-archive'])
    const crashed: Conversation = { ...source, sessionId: null, chat: { turn: 'idle' }, lastExit: { code: 1, at: 5 } }
    expect(renderMenu(crashed)).toContain('重新启动')
    expect(renderMenu(crashed)).toContain('归档')
    expect(renderMenu(source)).not.toContain('重新启动')
    expect(renderMenu({ ...crashed, preparing: { step: 'issue', error: null } })).not.toContain('重新启动')
    expect(renderMenu({ ...crashed, squadRunId: '55555555-5555-4555-8555-555555555555' })).not.toContain('重新启动')
    expect(renderMenu({ ...crashed, discussionId: '66666666-6666-4666-8666-666666666666' })).not.toContain('重新启动')
  })

  it('offers hand off in the context menu only where core takes it', () => {
    function InlineMenu(props: ComponentProps<typeof ConversationContextMenu>) {
      const tree = ConversationContextMenu(props)
      return isValidElement<{ children?: ReactNode }>(tree) ? createElement('div', null, tree.props.children) : null
    }
    const renderMenu = (conversation: Conversation) =>
      renderToStaticMarkup(createElement(InlineMenu, { conversation, at: { x: 0, y: 0 }, onClose: () => {}, onRename: () => {}, onHandoff: () => {} }))

    connect()
    expect(renderMenu(source)).toContain('移交')
    // A saved agent keeps its agent and a helper belongs to its main conversation: core refuses both.
    expect(renderMenu({ ...source, profile })).not.toContain('移交')
    expect(renderMenu({ ...source, helperOf: '55555555-5555-4555-8555-555555555555' })).not.toContain('移交')
  })

  it('leaves out the menu entries core refuses for the conversation', () => {
    function InlineMenu(props: ComponentProps<typeof ConversationContextMenu>) {
      const tree = ConversationContextMenu(props)
      return isValidElement<{ children?: ReactNode }>(tree) ? createElement('div', null, tree.props.children) : null
    }
    const renderMenu = (conversation: Conversation) =>
      renderToStaticMarkup(createElement(InlineMenu, { conversation, at: { x: 0, y: 0 }, onClose: () => {}, onRename: () => {}, onHandoff: () => {} }))

    connect(['conversation-pin', 'conversation-archive'])
    const ordinary = renderMenu(source)
    expect(ordinary).toContain('重命名')
    expect(ordinary).toContain('置顶')
    expect(ordinary).toContain('删除')
    const channel = renderMenu({ ...source, channel: { channelId: '77777777-7777-4777-8777-777777777777', platform: 'slack', asker: 'u', place: 'c' } })
    expect(channel).not.toContain('重命名')
    expect(channel).not.toContain('置顶')
    expect(renderMenu({ ...source, helperOf: '55555555-5555-4555-8555-555555555555' })).not.toContain('重命名')
    for (const member of [{ parentConversationId: '55555555-5555-4555-8555-555555555555' }, { squadRunId: '55555555-5555-4555-8555-555555555555' }]) {
      expect(renderMenu({ ...source, ...member })).not.toContain('删除')
    }
  })

  it('dismisses only the failures captured before continueConversation started, keeping newer workFailures alive', async () => {
    const crashed: Conversation = { ...source, sessionId: null, chat: { turn: 'idle' }, lastExit: { code: 1, at: 55 } }
    const { rpc, sent } = connect(['chat-options'])
    useCore.setState({
      conversations: { [crashed.id]: crashed },
      workFailure: { id: 'wf-55', conversationId: crashed.id, kind: 'turn' }
    })

    const failedAttempt = continueConversation(crashed.id)
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, error: { code: -32000, message: 'spawn failed' } }))
    expect(await failedAttempt).toBeNull()
    expect(useDismissedPetFailures.getState().keys.size).toBe(0)

    const restarted: Conversation = { ...crashed, sessionId: 'restarted-session' }
    const okAttempt = continueConversation(crashed.id)
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    // A brand-new failure arrives on the same conversation while continueConversation is in flight.
    useCore.setState({ workFailure: { id: 'wf-99', conversationId: crashed.id, kind: 'turn' } })
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[1]?.id, result: restarted }))
    expect(await okAttempt).toEqual(restarted)
    expect([...useDismissedPetFailures.getState().keys]).toEqual([`crash:${crashed.id}:55:1`, 'work:wf-55'])
    expect(useDismissedPetFailures.getState().keys.has('work:wf-99')).toBe(false)
  })

  it('copies the conversation id to the clipboard', () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel', clipboard: { writeText } })
    copyConversationId(source.id)
    expect(writeText).toHaveBeenCalledWith(source.id)
  })

})

describe('archive a conversation', () => {
  const terminal = (id: string, conversationId: string, exited: boolean) => ({
    id, sessionId: `session-${id}`, cwd: '/worktree/app', title: 'pnpm dev', createdAt: 1, conversationId, command: 'pnpm dev', exited, exitCode: null
  })
  const live = terminal('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', source.id, false)

  afterEach(() => useConfirmDialog.getState().asking?.answer(false))

  it.each([true, false])('offers to stop its running terminals, stopping them when ticked (%s)', async (tick) => {
    const { rpc, sent } = connect(['conversation-archive'])
    useCore.setState({ terminals: [live, terminal('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', source.id, true), terminal('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'other', false)] })
    const archiving = archiveConversation(source.id, true)
    await vi.waitFor(() => expect(useConfirmDialog.getState().asking).not.toBeNull())
    expect(useConfirmDialog.getState().asking?.options).toEqual([{ label: '同时停止它的 1 个后台终端', checked: true }])
    useConfirmDialog.getState().asking?.answer(true, [tick])
    await vi.waitFor(() => expect(sent[0]).toMatchObject({ method: 'conversations.setArchived', params: { id: source.id, archived: true } }))
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: { ...source, archivedAt: 2 } }))
    await archiving
    expect(sent.slice(1).map(({ method, params }) => ({ method, params }))).toEqual(tick ? [{ method: 'terminals.stop', params: { conversationId: source.id, id: live.id } }] : [])
  })

  it('offers its members\' running terminals too, as core names the members', async () => {
    const { rpc, sent } = connect(['conversation-archive', 'conversation-retire-impact'])
    const member = terminal('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'member', false)
    useCore.setState({ terminals: [live, member] })
    const archiving = archiveConversation(source.id, true)
    await vi.waitFor(() => expect(sent[0]).toMatchObject({ method: 'conversations.retireImpact', params: { ids: [source.id] } }))
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: { delegates: ['member'], runningDelegates: 0, dispatched: 0, terminals: 2 } }))
    await vi.waitFor(() => expect(useConfirmDialog.getState().asking?.options).toEqual([{ label: '同时停止它的 2 个后台终端', checked: true }]))
    useConfirmDialog.getState().asking?.answer(true)
    await vi.waitFor(() => expect(sent[1]).toMatchObject({ method: 'conversations.setArchived' }))
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[1]?.id, result: { ...source, archivedAt: 2 } }))
    await archiving
    expect(sent.slice(2).map(({ params }) => params)).toEqual([{ conversationId: source.id, id: live.id }, { conversationId: 'member', id: member.id }])
  })

  it('does not promise to lay a member\'s worktree out again when only members have one', async () => {
    const { rpc, sent } = connect(['conversation-archive', 'conversation-retire-impact', 'archived-worktrees'])
    useCore.setState({ terminals: [] })
    const archiving = archiveConversation(source.id, true)
    await vi.waitFor(() => expect(sent[0]).toMatchObject({ method: 'conversations.retireImpact' }))
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: { delegates: ['member'], runningDelegates: 0, dispatched: 0, terminals: 0 } }))
    await vi.waitFor(() => expect(sent[1]).toMatchObject({ method: 'worktrees.list', params: { conversationIds: [source.id, 'member'] } }))
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[1]?.id, result: [{
      path: '/antumi/worktrees/m/app', repo: '/code/app', branch: 'antumi/m', taskId: null, planning: false, changes: 0, unmerged: null, alone: false,
      inUse: false, locked: false, touchedAt: 0, size: null, conversationId: 'member', agentCall: { id: 'x', parentId: source.id, open: false }
    }] }))
    await vi.waitFor(() => expect(useConfirmDialog.getState().asking).not.toBeNull())
    expect(useConfirmDialog.getState().asking?.message).toBe('归档这条会话？它委派成员的 worktree 已经用不上了，清理后分支和提交都保留，取出归档时不会重新建好。')
    expect(useConfirmDialog.getState().asking?.options).toEqual([{ label: '同时清理 1 个 worktree（分支和提交都保留）', checked: true }])
    useConfirmDialog.getState().asking?.answer(false)
    expect(await archiving).toBeNull()
  })

  it('says delegations are still running before asking anything, as core would refuse it', async () => {
    const { rpc, sent } = connect(['conversation-archive', 'conversation-retire-impact'])
    useCore.setState({ terminals: [live] })
    const archiving = archiveConversation(source.id, true)
    await vi.waitFor(() => expect(sent[0]).toMatchObject({ method: 'conversations.retireImpact' }))
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: { delegates: ['member'], runningDelegates: 1, dispatched: 0, terminals: 1 } }))
    expect(await archiving).toBeNull()
    expect(useConfirmDialog.getState().asking).toBeNull()
    expect(useCore.getState().error).toBe('还有委派在进行，等它结束或先取消再归档')
    expect(sent).toHaveLength(1)
  })
})

describe('delete a conversation', () => {
  afterEach(() => useConfirmDialog.getState().asking?.answer(false))

  it('says which members go with it, which of them are stopped, and what keeps running', async () => {
    const { rpc, sent } = connect(['conversation-retire-impact', 'archived-worktrees'])
    const deleting = deleteConversation(source)
    await vi.waitFor(() => expect(sent[0]).toMatchObject({ method: 'conversations.retireImpact', params: { ids: [source.id] } }))
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: { delegates: ['m1', 'm2'], runningDelegates: 1, dispatched: 2, terminals: 1 } }))
    // The members' worktrees are looked up with its own.
    await vi.waitFor(() => expect(sent[1]).toMatchObject({ method: 'worktrees.list', params: { conversationIds: [source.id, 'm1', 'm2'] } }))
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[1]?.id, result: [] }))
    await vi.waitFor(() => expect(useConfirmDialog.getState().asking).not.toBeNull())
    expect(useConfirmDialog.getState().asking?.message).toBe('删除这条会话及其聊天记录？项目目录或 Antumi 托管目录都会保留，不会改动其中的文件。\n\n'
      + '它委派出去的 2 个会话也会一起删除。\n其中 1 个还在运行，会被停止。\n还在运行的 1 个后台终端会被停止。\n派出的 2 个任务或团队工作会留在看板上继续运行。')
    useConfirmDialog.getState().asking?.answer(false)
    expect(await deleting).toBe(false)
    expect(sent).toHaveLength(2)
  })

  it('says nothing more when nothing else is touched', async () => {
    const { rpc, sent } = connect(['conversation-retire-impact'])
    const deleting = deleteConversation(source)
    await vi.waitFor(() => expect(sent[0]).toMatchObject({ method: 'conversations.retireImpact' }))
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: { delegates: [], runningDelegates: 0, dispatched: 0, terminals: 0 } }))
    await vi.waitFor(() => expect(useConfirmDialog.getState().asking?.message).toBe('删除这条会话及其聊天记录？项目目录或 Antumi 托管目录都会保留，不会改动其中的文件。'))
    useConfirmDialog.getState().asking?.answer(false)
    expect(await deleting).toBe(false)
  })
})
