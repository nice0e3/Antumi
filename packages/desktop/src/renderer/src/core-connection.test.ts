import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentProfile, AutoInvestigationInfo, connectRpc, Conversation, createRpcClient, RPC_ERROR, type AgentAccounts, type AgentUsage, type RpcConnection, type SourceInbox, type SourceDescriptor } from '@antumi/protocol'
import { confirmQuota } from './components/AgentQuota'
import { newConversationFrom, sendToNewConversation } from './components/ConversationActions'
import { useConfirmDialog } from './confirm-dialog'
import { closeTerminal, openTerminal, refreshAttentionSummaries, retryChatSettings, retryEnvironment, startCoreConnection, useCore } from './core-store'

import { resolveCoreEndpoint } from './core-endpoint'

vi.mock('@antumi/protocol', async (original) => ({
  ...await original<typeof import('@antumi/protocol')>(),
  connectRpc: vi.fn()
}))
vi.mock('./core-endpoint', () => ({ resolveCoreEndpoint: vi.fn(async () => ({ port: 1, token: 'test', pid: 1, protocolVersion: 20 })) }))

import { inboxKey } from './source-inboxes'
import { usePluginBadges } from './plugin-badges'

const terminal = { id: '00000001-0000-4000-8000-000000000000', sessionId: 'shell', cwd: '/project', title: 'shell', createdAt: 0 }

type Respond = (method: string, reply: (result: unknown) => void, reject: (code?: number) => void) => void

function core(respond?: Respond, features: string[] = []): RpcConnection {
  let end = () => {}
  const client = createRpcClient((frame) => {
    const request = JSON.parse(frame)
    const reply = (result: unknown) => client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }))
    const reject = (code = -32603) => client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code, message: 'temporarily unavailable' } }))
    queueMicrotask(() => {
      if (respond) respond(request.method, reply, reject)
      else reply([])
    })
  })
  return {
    ...client, features,
    closed: new Promise<void>((resolve) => { end = resolve }),
    close: vi.fn(() => { client.failAll(new Error('connection closed')); end() })
  }
}

function notify(rpc: RpcConnection, method: string, params: unknown) {
  rpc.receive(JSON.stringify({ jsonrpc: '2.0', method, params }))
}

const readOnly = { promptSuggestions: true, defaultPermissionMode: 'readOnly' }
const noDefault = { promptSuggestions: true, defaultPermissionMode: null }
const environment = { checks: [], searchPath: [], detectedAgents: [], checkedAt: 1 }
const inbox: SourceInbox = { provider: 'demo', instance: 'default', active: true, items: [], dismissed: [], refreshedAt: null, refreshing: false, problem: null }
const sources: SourceDescriptor[] = [{ provider: 'demo', name: 'Demo', settings: [], instances: [] }]
const defaultAccount = { agent: 'codex', id: 'default', label: null, email: null, plan: null, signedIn: true, createdAt: 0 } as const
const alternateAccount = { ...defaultAccount, id: 'alternate', label: 'Alternate' }
const accounts: AgentAccounts = { accounts: [defaultAccount, alternateAccount], active: { codex: alternateAccount.id }, autoSwitch: false }

function usageFor(account: string, usedPercent: number): AgentUsage {
  return { agent: 'codex', account, status: 'ok', plan: null, error: null, updatedAt: Date.now(), resetCredits: null,
    windows: [{ kind: 'session', model: null, usedPercent, windowMinutes: 300, resetsAt: Date.now() + 60_000 }] }
}

const provider = {
  id: 'gemini-custom', name: 'Gemini', preset: 'custom', anthropic: null, openai: null,
  gemini: { baseUrl: 'https://example.test' },
  models: [{ id: 'gemini-test', label: 'Gemini', contextWindow: null, maxOutput: null, efforts: [] }],
  defaultModel: 'gemini-test', smallModel: 'gemini-test',
  agents: ['antigravity'], headers: {}, smallJobs: 'provider', hasKey: true, revision: 1, createdAt: 1, updatedAt: 1
}

describe('core connection startup', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(connectRpc).mockReset()
    vi.mocked(resolveCoreEndpoint).mockReset()
    vi.mocked(resolveCoreEndpoint).mockResolvedValue({ port: 1, token: 'test', pid: 1, protocolVersion: 20 })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    useCore.setState(useCore.getInitialState(), true)
  })
  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each(['tasks.list', 'conversations.list'])('reconnects when %s never replies', async (method) => {
    const stalled = core((name, reply) => { if (name !== method) reply([]) })
    const recovered = core()
    vi.mocked(connectRpc).mockResolvedValueOnce(stalled).mockResolvedValue(recovered)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(stalled.close).toHaveBeenCalledOnce()
    expect(useCore.getState()).toMatchObject({ rpc: null, connectionError: 'initial core data timed out' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(useCore.getState()).toMatchObject({ rpc: recovered, connection: 'connected', connectionError: null })
  })

  it('does not publish a closed core when the optional conversation summary loses its connection', async () => {
    const first = core((method, reply) => {
      if (method === 'tasks.list') reply([])
      if (method === 'conversations.list') first.close()
    }, ['prompt-suggestions'])
    const next = core()
    const published: RpcConnection[] = []
    const unsubscribe = useCore.subscribe(({ rpc }) => { if (rpc) published.push(rpc) })
    try {
      vi.mocked(connectRpc).mockResolvedValueOnce(first).mockResolvedValue(next)
      startCoreConnection()
      await vi.advanceTimersByTimeAsync(0)
      expect(useCore.getState()).toMatchObject({ rpc: null, connection: 'connecting' })
      expect(published).not.toContain(first)
      await vi.advanceTimersByTimeAsync(1000)
      expect(useCore.getState().rpc).toBe(next)
    } finally {
      unsubscribe()
    }
  })

  it.each(['usage.list', 'sources.list', 'system.chatSettings', 'agentProfiles.list', 'squads.activeRuns', 'squads.list'])('restores existing terminals while %s is pending', async (stalled) => {
    const respond = vi.fn<Respond>((method, reply) => {
      if (method !== stalled) reply(method === 'terminals.list' ? [terminal] : [])
    })
    const rpc = core(respond, ['prompt-suggestions', 'agent-profiles', 'squads'])
    vi.mocked(connectRpc).mockResolvedValue(rpc)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    expect(respond.mock.calls.map(([method]) => method)).toContain(stalled)
    expect(useCore.getState()).toMatchObject({ rpc, connection: 'connected', terminals: [terminal], activeTerminalId: terminal.id })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(useCore.getState().sources).toEqual([])
    expect(connectRpc).toHaveBeenCalledOnce()
    expect(rpc.close).not.toHaveBeenCalled()
    rpc.close()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState()).toMatchObject({ rpc: null, connection: 'connecting' })
  })

  it.each([
    ['initial', true],
    ['retry opening the draft', true],
    ['retry sending the message', true],
    ['retry opening the draft', false],
    ['retry sending the message', false]
  ] as const)('checks the saved agent when reusing a chat (%s, still available: %s)', async (path, available) => {
    const profile = AgentProfile.parse({ id: crypto.randomUUID(), agent: 'codex', name: 'Reviewer', archivedAt: null, createdAt: 1, updatedAt: 1 })
    const conversation = Conversation.parse({
      id: crypto.randomUUID(), title: 'Original', titleLocked: false, agent: 'codex',
      workspacePath: '/project', projectPaths: ['/project'], managedWorkspace: false, sessionId: null, createdAt: 1, updatedAt: 1
    })
    const configuration = { agent: 'codex', profileId: profile.id, projectPaths: ['/project'], permissionMode: 'readOnly', model: null, effort: null }
    let finishProfiles = () => {}
    const respond = vi.fn<Respond>((method, reply, reject) => {
      if (method === 'agentProfiles.list') finishProfiles = () => reply(available ? [profile] : [])
      else if (method === 'conversations.create') reject()
      else reply(method === 'conversations.configuration' ? configuration : method === 'conversations.list' ? [conversation] : [])
    })
    const rpc = core(respond, ['agent-profiles', 'conversation-configuration'])
    const calls = vi.spyOn(rpc, 'call')
    vi.mocked(connectRpc).mockResolvedValue(rpc)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState().conversations[conversation.id]).toEqual(conversation)
    expect(await sendToNewConversation(conversation, 'Hello', [])).toBe(false)
    expect(respond.mock.calls.some(([method]) => method === 'conversations.create')).toBe(false)
    await newConversationFrom(conversation)
    expect(useCore.getState().conversationDraft).toBe(false)
    if (path === 'initial') {
      finishProfiles()
      await vi.advanceTimersByTimeAsync(0)
      await newConversationFrom(conversation)
      expect(useCore.getState()).toMatchObject({ conversationDraft: true, draftProfileId: profile.id })
      return
    }
    await vi.advanceTimersByTimeAsync(15_001)
    const reuse = path === 'retry opening the draft' ? newConversationFrom(conversation) : sendToNewConversation(conversation, 'Hello', [])
    await vi.advanceTimersByTimeAsync(0)
    expect(respond.mock.calls.filter(([method]) => method === 'agentProfiles.list')).toHaveLength(2)
    finishProfiles()
    await vi.advanceTimersByTimeAsync(0)
    const result = await reuse
    expect(useCore.getState().agentProfilesUnavailable).toBe(false)
    if (!available) {
      expect(result).toBe(path === 'retry sending the message' ? false : undefined)
      expect(useCore.getState().conversationDraft).toBe(false)
      expect(calls.mock.calls.some(([method]) => method === 'conversations.create')).toBe(false)
    } else if (path === 'retry opening the draft') {
      expect(useCore.getState()).toMatchObject({ conversationDraft: true, draftProfileId: profile.id })
    } else {
      expect(calls).toHaveBeenCalledWith('conversations.create', expect.objectContaining({ profileId: profile.id }))
    }
  })

  it('publishes successful chat settings and terminals while an unrelated startup read stalls', async () => {
    const rpc = core((method, reply) => {
      if (method === 'usage.list') return
      reply(method === 'system.chatSettings' ? readOnly : method === 'terminals.list' ? [terminal] : [])
    }, ['prompt-suggestions'])
    vi.mocked(connectRpc).mockResolvedValue(rpc)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState()).toMatchObject({ rpc, chatSettingsStatus: 'ready', chatSettings: readOnly, terminals: [terminal] })
  })

  it.each(['timeout', 'rejection'])('allows environment detection to be retried after a %s', async (failure) => {
    let attempts = 0
    let finishRetry = () => {}
    const rpc = core((method, reply, reject) => {
      if (method !== 'system.environment') return reply([])
      if (++attempts === 1) {
        if (failure === 'rejection') reject()
      } else finishRetry = () => reply(environment)
    }, ['environment'])
    vi.mocked(connectRpc).mockResolvedValue(rpc)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(failure === 'timeout' ? 15_000 : 0)
    expect(useCore.getState()).toMatchObject({ rpc, connection: 'connected', environment: null, environmentLoadFailed: true })
    retryEnvironment()
    retryEnvironment()
    expect(useCore.getState().environmentLoadFailed).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    finishRetry()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState()).toMatchObject({ environment, environmentLoadFailed: false })
    expect(attempts).toBe(2)
  })

  it('keeps the environment notification over a late startup response', async () => {
    let finishEnvironment = () => {}
    const rpc = core((method, reply) => {
      if (method === 'system.environment') finishEnvironment = () => reply(environment)
      else reply([])
    }, ['environment'])
    vi.mocked(connectRpc).mockResolvedValue(rpc)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    const latest = { ...environment, checkedAt: 2 }
    notify(rpc, 'system.environmentChanged', { environment: latest })
    finishEnvironment()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState()).toMatchObject({ environment: latest, environmentLoadFailed: false })
  })

  it.each(['accounts.list', 'usage.list'])('shows accounts and quota before sources load, with %s returning first', async (first) => {
    const defaultUsage = usageFor(defaultAccount.id, 10)
    const spent = usageFor(alternateAccount.id, 100)
    const respond = new Map<string, () => void>()
    const rpc = core((method, reply) => {
      if (method === 'sources.list') return
      if (method === 'accounts.list') respond.set(method, () => reply(accounts))
      else if (method === 'usage.list') respond.set(method, () => reply([defaultUsage, spent]))
      else reply([])
    }, ['agent-accounts'])
    vi.mocked(connectRpc).mockResolvedValue(rpc)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState().rpc).toBe(rpc)
    respond.get(first)?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(await confirmQuota('codex')).toBe(true)
    expect(useConfirmDialog.getState().asking).toBeNull()
    if (first === 'accounts.list') expect(useCore.getState().accounts).toEqual(accounts)
    else expect(useCore.getState().accountUsage).toEqual([defaultUsage, spent])
    respond.get(first === 'accounts.list' ? 'usage.list' : 'accounts.list')?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState()).toMatchObject({ accounts, usage: { codex: spent }, sources: null })
    expect(await confirmQuota('codex', null, defaultAccount.id)).toBe(true)
    const confirmed = confirmQuota('codex')
    const asking = useConfirmDialog.getState().asking
    expect(asking).not.toBeNull()
    asking?.answer(false)
    expect(await confirmed).toBe(false)
  })

  it.each(['accounts.list', 'usage.list'])('does not warn using an unverified account or reading when %s fails after reconnect', async (failed) => {
    const spent = usageFor(alternateAccount.id, 100)
    const first = core((method, reply) => reply(method === 'accounts.list' ? accounts : method === 'usage.list' ? [spent] : []), ['agent-accounts'])
    const next = core((method, reply, reject) => {
      if (method === failed) reject()
      else reply(method === 'accounts.list' ? accounts : method === 'usage.list' ? [usageFor(defaultAccount.id, 100), spent] : [])
    }, ['agent-accounts'])
    vi.mocked(connectRpc).mockResolvedValueOnce(first).mockResolvedValue(next)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState().usage?.codex).toEqual(spent)
    first.close()
    await vi.advanceTimersByTimeAsync(1000)
    expect(useCore.getState().rpc).toBe(next)
    if (failed === 'accounts.list') expect(useCore.getState().accounts).toBeNull()
    else expect(useCore.getState().accountUsage).toEqual([])
    const confirmed = confirmQuota('codex')
    expect(useConfirmDialog.getState().asking).toBeNull()
    expect(await confirmed).toBe(true)
  })

  it('keeps account and usage notifications over overlapping startup snapshots', async () => {
    let finishAccounts = () => {}
    let finishUsage = () => {}
    const oldDefault = usageFor(defaultAccount.id, 10)
    const latestDefault = usageFor(defaultAccount.id, 70)
    const removedUsage = usageFor(alternateAccount.id, 20)
    const updatedAccounts: AgentAccounts = { ...accounts, accounts: [defaultAccount], active: {} }
    const rpc = core((method, reply) => {
      if (method === 'accounts.list') finishAccounts = () => reply(accounts)
      else if (method === 'usage.list') finishUsage = () => reply([oldDefault, removedUsage])
      else reply([])
    }, ['agent-accounts'])
    vi.mocked(connectRpc).mockResolvedValue(rpc)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    notify(rpc, 'accounts.changed', { accounts: updatedAccounts })
    notify(rpc, 'usage.changed', { usage: latestDefault })
    finishAccounts()
    finishUsage()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState()).toMatchObject({ accounts: updatedAccounts, accountUsage: [latestDefault], usage: { codex: latestDefault } })
  })

  it('publishes the provider list while an unrelated startup read stalls', async () => {
    const rpc = core((method, reply) => {
      if (method === 'usage.list') return
      reply(method === 'modelProviders.list' ? [provider] : [])
    }, ['model-providers'])
    vi.mocked(connectRpc).mockResolvedValue(rpc)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState().modelProviders).toEqual([provider])
  })

  it('shows the plugin badges core already holds when it connects', async () => {
    const badge = { plugin: 'demo', target: { kind: 'task', id: 't1' }, text: 'P1', tone: 'warning', at: 1 }
    const rpc = core((method, reply) => reply(method === 'plugins.badges' ? { badges: [badge] } : []), ['plugin-badges'])
    vi.mocked(connectRpc).mockResolvedValue(rpc)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState().connection).toBe('connected')
    expect(usePluginBadges.getState().index['task:t1']).toEqual([badge])
  })

  it('keeps a provider change over a late startup snapshot', async () => {
    let finishProviders = () => {}
    const rpc = core((method, reply) => {
      if (method === 'modelProviders.list') finishProviders = () => reply([provider])
      else reply([])
    }, ['model-providers'])
    vi.mocked(connectRpc).mockResolvedValue(rpc)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    const updated = { ...provider, revision: 2 }
    notify(rpc, 'modelProviders.changed', { providers: [updated] })
    finishProviders()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState().modelProviders).toEqual([updated])
  })

  it('applies a settings notification immediately and keeps it over an older snapshot', async () => {
    let finishSettings = () => {}
    const rpc = core((method, reply) => {
      if (method === 'system.chatSettings') finishSettings = () => reply(noDefault)
      else if (method !== 'sources.list') reply([])
    }, ['prompt-suggestions'])
    vi.mocked(connectRpc).mockResolvedValue(rpc)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState()).toMatchObject({ rpc, chatSettingsStatus: 'loading' })
    notify(rpc, 'system.chatSettingsChanged', { settings: readOnly })
    expect(useCore.getState()).toMatchObject({ chatSettingsStatus: 'ready', chatSettings: readOnly })
    finishSettings()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(useCore.getState()).toMatchObject({ chatSettingsStatus: 'ready', chatSettings: readOnly })
  })

  it('recovers from a settings rejection on retry and distinguishes a successful empty default', async () => {
    let first = true
    const rpc = core((method, reply, reject) => {
      if (method === 'system.chatSettings' && first) {
        first = false
        reject()
      } else reply(method === 'system.chatSettings' ? noDefault : [])
    }, ['prompt-suggestions'])
    vi.mocked(connectRpc).mockResolvedValue(rpc)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState()).toMatchObject({ rpc, chatSettingsStatus: 'failed', chatSettings: null })
    retryChatSettings()
    expect(useCore.getState().chatSettingsStatus).toBe('loading')
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState()).toMatchObject({ rpc, chatSettingsStatus: 'ready', chatSettings: noDefault })
  })

  it.each([false, true])('allows a legacy core with advertised settings support: %s', async (advertised) => {
    const respond = vi.fn<Respond>((method, reply, reject) => {
      if (method === 'system.chatSettings') reject(RPC_ERROR.methodNotFound)
      else reply([])
    })
    const rpc = core(respond, advertised ? ['chat-options', 'prompt-suggestions'] : ['chat-options'])
    vi.mocked(connectRpc).mockResolvedValue(rpc)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState()).toMatchObject({ rpc, chatSettingsStatus: 'unsupported', chatSettings: null })
    expect(respond.mock.calls.filter(([method]) => method === 'system.chatSettings')).toHaveLength(Number(advertised))
  })

  it.each(['failure', 'empty', 'notification'] as const)('reconciles the inbox on startup: %s', async (outcome) => {
    const updated = { ...inbox, instance: 'second' }
    useCore.setState({ inboxOpen: true, overviewOpen: false, inboxes: { [inboxKey(inbox)]: inbox } })
    let finishInbox = () => {}
    const rpc = core((method, reply, reject) => {
      if (method === 'sources.inbox') finishInbox = outcome === 'failure' ? reject : () => reply([])
      else reply([])
    })
    vi.mocked(connectRpc).mockResolvedValue(rpc)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    if (outcome !== 'empty') notify(rpc, 'sources.inboxChanged', { inbox: updated })
    finishInbox()
    await vi.advanceTimersByTimeAsync(0)
    const expected = {
      ...(outcome === 'failure' ? { [inboxKey(inbox)]: inbox } : {}),
      ...(outcome !== 'empty' ? { [inboxKey(updated)]: updated } : {})
    }
    expect(useCore.getState().inboxes).toEqual(expected)
    expect(useCore.getState()).toMatchObject({ inboxOpen: outcome !== 'empty', overviewOpen: outcome === 'empty' })
  })

  it.each(['snapshot', 'notification'])('merges investigation changes onto the latest source list from the %s', async (latest) => {
    const info = AutoInvestigationInfo.parse({ config: {}, summary: { baselineReady: true, today: 1, queued: 0, reason: null, message: null, resetsAt: 10, possiblyTruncated: false } })
    const instance = { instance: 'default', enabled: true, settings: {}, credential: { configured: false, source: null, account: null } }
    const withInstances = (...names: string[]): SourceDescriptor[] => [{ ...sources[0]!, instances: names.map((name) => ({ ...instance, instance: name })) }]
    const oldSources = withInstances('default', 'removed')
    const currentSources = withInstances('default', 'added')
    useCore.setState({ sources: oldSources })
    let finishSources = () => {}
    const rpc = core((method, reply) => {
      if (method === 'sources.list') finishSources = () => reply(latest === 'snapshot' ? currentSources : oldSources)
      else reply([])
    })
    vi.mocked(connectRpc).mockResolvedValue(rpc)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    if (latest === 'notification') notify(rpc, 'sources.listChanged', { sources: currentSources })
    notify(rpc, 'sources.autoInvestigationChanged', { provider: 'demo', instance: 'default', info })
    finishSources()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState().sources?.[0]?.instances).toEqual([{ ...instance, autoInvestigation: info }, { ...instance, instance: 'added' }])
  })

  it('shows sources and the inbox before a stalled team list times out', async () => {
    const rpc = core((method, reply) => {
      if (method !== 'squads.list') reply(method === 'sources.list' ? sources : method === 'sources.inbox' ? [inbox] : [])
    }, ['squads'])
    vi.mocked(connectRpc).mockResolvedValue(rpc)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState()).toMatchObject({ rpc, sources, inboxes: { [inboxKey(inbox)]: inbox } })
  })

  it('keeps cached startup data on close, then preserves failed source data or clears it on a successful empty list', async () => {
    const updated = { ...inbox, refreshedAt: 1 }
    const cached = { [inboxKey(inbox)]: inbox }
    useCore.setState({ inboxOpen: true, overviewOpen: false, inboxes: cached, sources })
    const first = core((method, reply) => {
      if (method === 'sources.list' || method === 'sources.inbox' || method === 'usage.list' || method === 'system.chatSettings') return
      reply([])
    }, ['prompt-suggestions'])
    const second = core((method, reply, reject) => {
      if (method === 'sources.list') reject()
      else reply(method === 'sources.inbox' ? [updated] : method === 'system.chatSettings' ? readOnly : [])
    }, ['prompt-suggestions'])
    const third = core()
    vi.mocked(connectRpc).mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockResolvedValue(third)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    first.close()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState()).toMatchObject({ rpc: null, inboxOpen: true, overviewOpen: false, chatSettings: null, chatSettingsStatus: 'loading' })
    expect(useCore.getState().inboxes).toEqual(cached)
    expect(useCore.getState().sources).toEqual(sources)
    await vi.advanceTimersByTimeAsync(1000)
    expect(useCore.getState()).toMatchObject({ rpc: second, inboxOpen: true, chatSettingsStatus: 'ready', chatSettings: readOnly })
    expect(useCore.getState().inboxes).toEqual({ [inboxKey(updated)]: updated })
    expect(useCore.getState().sources).toEqual(sources)
    second.close()
    await vi.advanceTimersByTimeAsync(1000)
    expect(useCore.getState()).toMatchObject({ rpc: third, inboxOpen: false, overviewOpen: true, chatSettingsStatus: 'unsupported' })
    expect(useCore.getState().sources).toEqual([])
    expect(useCore.getState().inboxes).toEqual({})
  })

  it.each(['app', 'requests'] as const)('keeps %s teams on a failed reconnect read and clears them on a successful empty read', async (scope) => {
    const id = crypto.randomUUID()
    const leaderId = crypto.randomUUID()
    const squad = {
      id, name: 'Team', leaderId, createdAt: 0, updatedAt: 0, archivedAt: null,
      members: [
        { id: leaderId, name: 'Lead', agent: 'codex', capability: 'readOnly' },
        { id: crypto.randomUUID(), name: 'Dev', agent: 'codex', capability: 'develop' }
      ]
    }
    const first = core((method, reply) => reply(method === 'squads.list' ? [squad] : []), ['squads'])
    const second = core((method, reply, reject) => method === 'squads.list' ? reject() : reply([]), ['squads'])
    const third = core((_method, reply) => reply([]), ['squads'])
    vi.mocked(connectRpc).mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockResolvedValue(third)
    startCoreConnection(scope)
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState().squads[id]).toMatchObject(squad)
    notify(first, 'squads.changed', { squad: { ...squad, name: 'Renamed' } })
    expect(useCore.getState().squads[id]?.name).toBe('Renamed')
    first.close()
    await vi.advanceTimersByTimeAsync(1000)
    expect(useCore.getState().rpc).toBe(second)
    expect(useCore.getState().squads[id]?.name).toBe('Renamed')
    second.close()
    await vi.advanceTimersByTimeAsync(1000)
    expect(useCore.getState().rpc).toBe(third)
    expect(useCore.getState().squads).toEqual({})
  })

  it('keeps the connection when the sources list fails', async () => {
    const rpc = core((method, reply, reject) => {
      if (method === 'sources.list') reject()
      else reply([])
    })
    vi.mocked(connectRpc).mockResolvedValue(rpc)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(3_500)
    expect(connectRpc).toHaveBeenCalledOnce()
    expect(rpc.close).not.toHaveBeenCalled()
    expect(useCore.getState()).toMatchObject({ rpc, connection: 'connected', connectionError: null })
  })

  it('preserves a successful conversation retry after the other startup reads finish', async () => {
    let firstList = true
    let finishUsage = () => {}
    const rpc = core((method, reply, reject) => {
      if (method === 'conversations.list' && firstList) {
        firstList = false
        reject()
      } else if (method === 'usage.list') {
        finishUsage = () => reply([])
      } else reply([])
    })
    vi.mocked(connectRpc).mockResolvedValue(rpc)
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState().attentionSummaryError).toBe('temporarily unavailable')
    await refreshAttentionSummaries()
    expect(useCore.getState().attentionSummaryError).toBeNull()
    finishUsage()
    await vi.advanceTimersByTimeAsync(0)
    expect(useCore.getState()).toMatchObject({ attentionSummaryError: null, attentionSummaryLoading: false })
  })

  it('backs off consecutive failures', async () => {
    vi.mocked(connectRpc).mockRejectedValue(new Error('offline'))
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(2999)
    expect(connectRpc).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(connectRpc).toHaveBeenCalledTimes(3)
  })

  it.each(['open-before-list', 'open-after-list', 'close-after-list', 'unchanged'])('keeps current terminals after optional loading: %s', async (action) => {
    const listed = action.startsWith('open') ? [] : [terminal]
    if (action === 'close-after-list') useCore.setState({ terminals: [terminal], activeTerminalId: terminal.id })
    let finishList = () => {}
    let finishSettings = () => {}
    const client = createRpcClient((frame) => {
      const request = JSON.parse(frame)
      const reply = (result: unknown) => client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }))
      if (request.method === 'terminals.list') {
        finishList = () => reply(listed)
        if (action === 'open-before-list') return
      }
      if (request.method === 'system.chatSettings') {
        finishSettings = () => client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message: 'settings unavailable' } }))
        return
      }
      queueMicrotask(() => {
        if (request.method === 'terminals.open' || request.method === 'terminals.close') {
          client.receive(JSON.stringify({ jsonrpc: '2.0', method: 'terminals.changed', params: { terminals: request.method === 'terminals.open' ? [terminal] : [] } }))
          reply(request.method === 'terminals.open' ? terminal : { ok: true })
        } else reply(request.method === 'terminals.list' ? listed : [])
      })
    })
    vi.mocked(connectRpc).mockResolvedValue({ ...client, features: ['prompt-suggestions'], closed: new Promise(() => {}), close: () => {} })
    startCoreConnection()
    await vi.advanceTimersByTimeAsync(0)
    if (action.startsWith('open')) {
      const opening = openTerminal('/project')
      await vi.advanceTimersByTimeAsync(0)
      await opening
      expect(useCore.getState().terminals).toEqual([terminal])
    } else if (action === 'close-after-list') {
      closeTerminal(terminal.id)
      await vi.advanceTimersByTimeAsync(0)
    }
    if (action === 'open-before-list') { finishList(); await vi.advanceTimersByTimeAsync(0) }
    finishSettings()
    await vi.advanceTimersByTimeAsync(0)
    const expected = action === 'close-after-list' ? [] : [terminal]
    expect(useCore.getState().terminals).toEqual(expected)
    expect(useCore.getState().activeTerminalId).toBe(expected[0]?.id ?? null)
  })

  describe('core-ready IPC wakeup and reconnect', () => {
    function installCoreReadyBridge() {
      const listeners = new Set<(endpoint: unknown) => void>()
      vi.stubGlobal('window', {
        antumi: {
          onCoreReady: (listener: (endpoint: unknown) => void) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
          }
        }
      })
      return {
        emit: (endpoint: unknown) => { for (const listener of [...listeners]) listener(endpoint) },
        count: () => listeners.size
      }
    }

    it('interrupts waiting-for-core and exponential backoff immediately on core-ready and resets retry backoff', async () => {
      const bridge = installCoreReadyBridge()
      const endpointV2 = { port: 2222, token: 'fresh', pid: 200, protocolVersion: 20 }
      vi.mocked(resolveCoreEndpoint)
        .mockResolvedValueOnce(null) // initial waiting-for-core
        .mockResolvedValueOnce({ port: 1111, token: 'stale', pid: 100, protocolVersion: 20 }) // fails -> 1s backoff
        .mockResolvedValueOnce({ port: 1111, token: 'stale', pid: 100, protocolVersion: 20 }) // fails -> 2s backoff
        .mockResolvedValue(endpointV2)
      const liveRpc = core()
      vi.mocked(connectRpc)
        .mockRejectedValueOnce(new Error('cannot connect'))
        .mockRejectedValueOnce(new Error('cannot connect'))
        .mockResolvedValueOnce(liveRpc)

      startCoreConnection()
      await vi.advanceTimersByTimeAsync(0)
      expect(useCore.getState().connection).toBe('waiting-for-core')

      // Wake out of waiting-for-core immediately (no 1000ms wait).
      bridge.emit(endpointV2)
      await vi.advanceTimersByTimeAsync(0)
      expect(connectRpc).toHaveBeenCalledTimes(1)

      // Let 1s backoff expire naturally without IPC wakeup -> hits 2nd failure (2s backoff).
      await vi.advanceTimersByTimeAsync(1000)
      expect(connectRpc).toHaveBeenCalledTimes(2)

      // Advance only 100ms into the 2s backoff, then fire core-ready: must reconnect IMMEDIATELY.
      await vi.advanceTimersByTimeAsync(100)
      expect(connectRpc).toHaveBeenCalledTimes(2)
      bridge.emit(endpointV2)
      await vi.advanceTimersByTimeAsync(0)
      expect(connectRpc).toHaveBeenCalledTimes(3)
      expect(connectRpc).toHaveBeenLastCalledWith('ws://127.0.0.1:2222/?token=fresh', undefined, expect.any(Array))
      expect(useCore.getState()).toMatchObject({ connection: 'connected', rpc: liveRpc })
    })

    it('aborts an in-flight connectRpc to a stale endpoint (PID reuse) when core-ready announces a newer endpoint', async () => {
      const bridge = installCoreReadyBridge()
      const stale = { port: 3333, token: 'old', pid: 300, protocolVersion: 20 }
      const fresh = { port: 4444, token: 'new', pid: 400, protocolVersion: 20 }
      vi.mocked(resolveCoreEndpoint).mockResolvedValueOnce(stale).mockResolvedValue(fresh)

      let resolveStale!: (rpc: RpcConnection) => void
      const staleConnect = new Promise<RpcConnection>((resolve) => { resolveStale = resolve })
      const staleRpc = core()
      const freshRpc = core()
      vi.mocked(connectRpc)
        .mockReturnValueOnce(staleConnect)
        .mockResolvedValueOnce(freshRpc)

      startCoreConnection()
      await vi.advanceTimersByTimeAsync(0)
      expect(connectRpc).toHaveBeenCalledTimes(1)
      expect(connectRpc).toHaveBeenCalledWith('ws://127.0.0.1:3333/?token=old', undefined, expect.any(Array))

      // Newer core comes up while the stale TCP connect is still pending.
      bridge.emit(fresh)
      await vi.advanceTimersByTimeAsync(0)
      expect(connectRpc).toHaveBeenCalledTimes(2)
      expect(connectRpc).toHaveBeenLastCalledWith('ws://127.0.0.1:4444/?token=new', undefined, expect.any(Array))
      expect(useCore.getState()).toMatchObject({ connection: 'connected', rpc: freshRpc })

      // If the abandoned stale connect later resolves, it must be closed immediately.
      resolveStale(staleRpc)
      await vi.advanceTimersByTimeAsync(0)
      expect(staleRpc.close).toHaveBeenCalledOnce()
    })

    it('ignores duplicate core-ready events while connected and reconnects immediately on core restart with a new port', async () => {
      const bridge = installCoreReadyBridge()
      const firstEp = { port: 5001, token: 't1', pid: 501, protocolVersion: 20 }
      const secondEp = { port: 5002, token: 't2', pid: 502, protocolVersion: 20 }
      vi.mocked(resolveCoreEndpoint).mockResolvedValueOnce(firstEp).mockResolvedValue(secondEp)
      const firstRpc = core()
      // Simulate a half-open old WebSocket whose close() does not immediately trigger onclose.
      const stuckFirstRpc: RpcConnection = { ...firstRpc, closed: new Promise(() => {}), close: vi.fn() }
      const secondRpc = core()
      vi.mocked(connectRpc).mockResolvedValueOnce(stuckFirstRpc).mockResolvedValueOnce(secondRpc)

      startCoreConnection()
      await vi.advanceTimersByTimeAsync(0)
      expect(useCore.getState().rpc).toBe(stuckFirstRpc)

      // Duplicate notifications for the already-connected endpoint are ignored.
      bridge.emit(firstEp)
      bridge.emit(firstEp)
      await vi.advanceTimersByTimeAsync(0)
      expect(connectRpc).toHaveBeenCalledTimes(1)
      expect(stuckFirstRpc.close).not.toHaveBeenCalled()

      // Core restarts on a new port; core-ready arrives BEFORE old socket closes and even while
      // old onclose is stalled: confirms new endpoint, supersedes old RPC, and reconnects immediately.
      bridge.emit(secondEp)
      await vi.advanceTimersByTimeAsync(0)
      expect(stuckFirstRpc.close).toHaveBeenCalledOnce()
      expect(connectRpc).toHaveBeenCalledTimes(2)
      expect(connectRpc).toHaveBeenLastCalledWith('ws://127.0.0.1:5002/?token=t2', undefined, expect.any(Array))
      expect(useCore.getState()).toMatchObject({ connection: 'connected', rpc: secondRpc })

      // A delayed stale broadcast where resolveCoreEndpoint() still reports secondEp must NOT
      // tear down the healthy connection.
      bridge.emit(firstEp)
      await vi.advanceTimersByTimeAsync(0)
      expect(secondRpc.close).not.toHaveBeenCalled()
      expect(connectRpc).toHaveBeenCalledTimes(2)
    })

    it('re-reads instead of dialing a non-null stale endpoint when core-ready arrives mid-resolve, and ignores duplicate/invalid events during connecting', async () => {
      const bridge = installCoreReadyBridge()
      type Ep = { port: number; token: string; pid: number; protocolVersion: number } | null
      let finishFirstResolve!: (ep: Ep) => void
      const firstResolve = new Promise<Ep>((resolve) => { finishFirstResolve = resolve })
      const stale = { port: 6000, token: 'stale', pid: 600, protocolVersion: 20 }
      const fresh = { port: 6001, token: 't6', pid: 601, protocolVersion: 20 }
      vi.mocked(resolveCoreEndpoint).mockReturnValueOnce(firstResolve).mockResolvedValue(fresh)

      let failFreshConnect!: (err: Error) => void
      const firstConnect = new Promise<RpcConnection>((_resolve, reject) => { failFreshConnect = reject })
      const rpc = core()
      vi.mocked(connectRpc)
        .mockReturnValueOnce(firstConnect)
        .mockResolvedValueOnce(rpc)

      startCoreConnection()
      await vi.advanceTimersByTimeAsync(0)
      // core-ready(fresh) arrives BEFORE resolveCoreEndpoint() resolves with a NON-NULL stale endpoint.
      bridge.emit(fresh)
      finishFirstResolve(stale)
      await vi.advanceTimersByTimeAsync(0)
      // Stale endpoint must NEVER be passed to connectRpc; connects directly to fresh.
      expect(connectRpc).toHaveBeenCalledTimes(1)
      expect(connectRpc).toHaveBeenCalledWith('ws://127.0.0.1:6001/?token=t6', undefined, expect.any(Array))

      // Duplicate ready for the same in-flight endpoint or semantically invalid payloads must not bypass backoff.
      bridge.emit(fresh)
      bridge.emit({ invalid: true })
      bridge.emit({ port: 0, token: '', pid: 1, protocolVersion: 20 })
      failFreshConnect(new Error('transient'))
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(999)
      expect(connectRpc).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(connectRpc).toHaveBeenCalledTimes(2)
      expect(useCore.getState()).toMatchObject({ connection: 'connected', rpc })
    })
  })
})
