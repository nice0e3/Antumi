import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Platform } from 'react-native'
import { AgentCall, AgentProfile, RpcError, base64Url, createRpcClient, encodeChatLink, encodePairingCode, MOBILE_PROTOCOL_VERSION, type ChatPermissionMode, type Conversation, type RoutineSummary, type Task } from '@antumi/protocol'
import type { MobileConnection, MobileConnectOptions } from '@antumi/protocol/mobile'
import type { NetworkSnapshot } from './android-connection'
import type { NotificationTarget } from './conversation-notifications'
import { t } from './i18n'

type ServiceEvent = { owner: number; type: 'started' | 'stopped' | 'network'; available?: boolean }
const native = vi.hoisted(() => ({
  available: true, start: vi.fn(async (_owner: number) => true), stop: vi.fn(), later: vi.fn(),
  event: (_event: ServiceEvent) => {},
  listen(onEvent: (event: ServiceEvent) => void) { this.event = onEvent }
}))
const app = vi.hoisted(() => ({
  currentState: 'active' as string | null, listeners: new Set<(state: string) => void>(),
  addEventListener(_name: string, onChange: (state: string) => void) {
    this.listeners.add(onChange)
    return { remove: () => this.listeners.delete(onChange) }
  }
}))
const notices = vi.hoisted(() => ({
  available: true, show: vi.fn(), showFailure: vi.fn(), showTaskReview: vi.fn(), clear: vi.fn(), take: vi.fn(async (): Promise<NotificationTarget | null> => null),
  tap: () => {},
  listen(onTap: () => void) { this.tap = onTap; return { remove: () => { this.tap = () => {} } } }
}))
const pushNative = vi.hoisted(() => ({
  distributor: vi.fn((): string | null => null),
  failurePayloadVersion: vi.fn((): number | undefined => undefined),
  quotaEnabled: vi.fn(() => false),
  showQuota: vi.fn(),
  supportsTaskReview: vi.fn((): boolean | undefined => undefined),
  registration: vi.fn((): Record<string, unknown> | null => null),
  register: vi.fn(),
  stop: vi.fn(),
  unregister: vi.fn(),
  setOnScreen: vi.fn(),
  changed: (_event: { instance: string }) => {},
  addListener(_event: string, listener: (event: { instance: string }) => void) { this.changed = listener; return { remove() {} } }
}))
const computerNotices = vi.hoisted(() => ({
  available: true, allowed: vi.fn(async () => true),
  show: vi.fn(async (_pairing: string, _title: string, _body: string, _token: string, _offline: boolean) => true),
  delivered: new Map<string, string>(),
  restore: vi.fn(async (pairing: string) => computerNotices.delivered.get(pairing) ?? null),
  finish: vi.fn((pairing: string) => { computerNotices.delivered.delete(pairing) }),
  discard: vi.fn((pairing: string) => { computerNotices.delivered.delete(pairing) }),
  clear: vi.fn()
}))
const network = vi.hoisted(() => ({
  available: true,
  revision: 0,
  listener: (_available: boolean) => {},
  listen(onChange: (snapshot: NetworkSnapshot) => void) {
    this.listener = (available) => onChange({ available, revision: ++this.revision })
    return { remove() {} }
  }
}))
const networkNow = vi.hoisted(() => vi.fn(async (): Promise<boolean | null> => true))
const transport = vi.hoisted(() => vi.fn<(options: MobileConnectOptions) => Promise<MobileConnection>>())
vi.mock('react-native', () => ({ AppState: app, Platform: { OS: 'android' }, Appearance: { setColorScheme: vi.fn() } }))
vi.mock('expo', () => ({ requireOptionalNativeModule: (name: string) => name === 'AntumiPush' ? pushNative : null }))
vi.mock('expo-application', () => ({ nativeApplicationVersion: '0.1' }))
vi.mock('expo-device', () => ({ deviceName: 'Phone' }))
vi.mock('expo-crypto', () => ({ randomUUID: () => crypto.randomUUID() }))
vi.mock('./android-connection', () => ({
  androidNotices: notices, backgroundService: native, scheduleLink: native.later,
  computerNotices: {
    ...computerNotices,
    show: (...args: Parameters<typeof computerNotices.show>) => computerNotices.show(...args).then((shown) => shown ? args[3] : null),
    // The native recovery path is covered by the Android unit tests; here it posts like a card.
    recover: (pairing: string, title: string, body: string, token: string) =>
      computerNotices.show(pairing, title, body, token, false).then((shown) => shown ? token : null)
  },
  networkNow: async () => {
    const revision = ++network.revision
    const available = await networkNow()
    return available === null ? null : { available, revision }
  },
  networkChanges: network
}))
vi.mock('@antumi/protocol/mobile', async (importOriginal) => ({ ...await importOriginal<typeof import('@antumi/protocol/mobile')>(), connectMobile: transport }))
const sshNative = vi.hoisted(() => ({
  openSshTunnel: vi.fn(), runSshHelper: vi.fn(), closeSshTunnel: vi.fn(async () => {}), listSshKeys: vi.fn(async () => []), sshError: vi.fn((): unknown => null),
  saveSshPassword: vi.fn(async () => {}), forgetSshPassword: vi.fn(async () => {})
}))
vi.mock('./ssh', () => ({ ...sshNative, sshAvailable: false }))
vi.mock('./storage', () => ({
  phoneKey: vi.fn(async () => ({})), loadComputers: vi.fn(async () => []), loadSettings: vi.fn(async () => ({ lock: false, backgroundConnection: false, conversationAlerts: false })),
  readCache: vi.fn(async () => ({ conversations: [], chats: {} })), saveComputers: vi.fn(async () => {}), saveSettings: vi.fn(async () => {}),
  dropCache: vi.fn(), writeCache: vi.fn(async () => {}),
  readDrafts: vi.fn(async () => ({})), writeDrafts: vi.fn(async () => {}), dropDrafts: vi.fn(),
  computerLabel: (computer: { name: string; customName?: string }) => computer.customName?.trim() || computer.name
}))

import { dropDrafts, loadComputers, loadSettings, readCache, readDrafts, saveComputers, saveSettings, writeDrafts } from './storage'
import type { StoredDrafts } from './chat-drafts'

const computer = { key: base64Url.encode(new Uint8Array(32)), name: 'Computer', port: 8000, hosts: ['localhost'], bridges: [], deviceId: 'phone', access: 'view' as const, pairedAt: 1, lastOnlineAt: null }
const pairingCode = encodePairingCode({ v: MOBILE_PROTOCOL_VERSION, ...computer, pairing: 'pair', psk: computer.key })
const otherKey = base64Url.encode(new Uint8Array(32).fill(1))
const otherCode = encodePairingCode({ v: MOBILE_PROTOCOL_VERSION, ...computer, key: otherKey, pairing: 'other', psk: computer.key })
const pairingOf = ({ key, pairedAt }: typeof computer) => `${key}:${pairedAt}`
const other = { ...computer, key: otherKey, name: 'Other' }
let session: typeof import('./session')

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function link() {
  const close = vi.fn()
  const call = vi.fn(async (_method?: string): Promise<unknown> => [])
  const ended = deferred<string>()
  const connection: MobileConnection = {
    welcome: { type: 'welcome', computer: computer.name, deviceId: 'phone', access: 'view', serverVersion: '0.1', features: [] },
    url: 'ws://localhost:8000/', close, startReceiving: vi.fn(), closed: ended.promise, on: () => () => {}, call: call as MobileConnection['call'], receive: vi.fn(), failAll: vi.fn()
  }
  return { connection, call, close, ended }
}

function foreground(state: 'active' | 'background') {
  app.currentState = state
  app.listeners.forEach((listener) => listener(state))
}

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  transport.mockReset()
  sshNative.openSshTunnel.mockReset()
  sshNative.runSshHelper.mockReset()
  sshNative.closeSshTunnel.mockReset()
  pushNative.distributor.mockReset()
  pushNative.registration.mockReset()
  pushNative.failurePayloadVersion.mockReset()
  pushNative.supportsTaskReview.mockReset()
  pushNative.quotaEnabled.mockReset()
  app.listeners.clear()
  app.currentState = 'active'
  network.listener = () => {}
  network.revision = 0
  networkNow.mockReset()
  networkNow.mockResolvedValue(true)
  computerNotices.show.mockReset()
  computerNotices.show.mockResolvedValue(true)
  computerNotices.clear.mockReset()
  computerNotices.delivered.clear()
  native.later.mockImplementation((callback: () => void, delay: number) => {
    const handle = setTimeout(callback, delay)
    return () => clearTimeout(handle)
  })
  session = await import('./session')
})

// A reconnect timer of one test's session must not fire in the next and take its queued links.
afterEach(async () => { await session.disconnect() })

it('probes an open link on iOS when the app comes back', async () => {
  ;(Platform as { OS: string }).OS = 'ios'
  try {
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const phone = link()
    transport.mockResolvedValueOnce(phone.connection)
    await session.connect(computer.key)
    phone.call.mockClear()
    foreground('background')
    foreground('active')
    expect(phone.call).toHaveBeenCalledWith('system.environment', {})
  } finally {
    ;(Platform as { OS: string }).OS = 'android'
  }
})


it('renames a computer only on this phone', async () => {
  await session.boot()
  session.useSession.setState({ computers: [computer] })

  await session.renameComputer(computer.key, '  Studio  ')

  expect(session.useSession.getState().computers.find((each) => each.key === computer.key))
    .toMatchObject({ name: 'Computer', customName: 'Studio' })
  expect(saveComputers).toHaveBeenLastCalledWith([expect.objectContaining({ key: computer.key, customName: 'Studio' })])
})

it('asks the computer to remove this phone when unpairing with revoke', async () => {
  await session.boot()
  session.useSession.setState({ computers: [computer] })
  const phone = link()
  phone.connection.welcome.features.push('mobile-self-revoke')
  transport.mockResolvedValueOnce(phone.connection)
  await session.connect(computer.key)
  phone.call.mockClear()

  const removed = await session.forget(computer.key, { revoke: true })

  expect(removed).toBe(true)
  expect(phone.call).toHaveBeenCalledWith('mobile.revoke', { deviceId: computer.deviceId })
})

it('does not announce a removal an older computer cannot do', async () => {
  await session.boot()
  session.useSession.setState({ computers: [computer] })
  const phone = link()
  transport.mockResolvedValueOnce(phone.connection)
  await session.connect(computer.key)
  phone.call.mockClear()

  const removed = await session.forget(computer.key, { revoke: true })

  expect(removed).toBe(false)
  expect(phone.call).not.toHaveBeenCalledWith('mobile.revoke', expect.anything())
})

it('unpairs locally without touching the computer', async () => {
  await session.boot()
  session.useSession.setState({ computers: [computer] })
  const phone = link()
  transport.mockResolvedValueOnce(phone.connection)
  await session.connect(computer.key)
  phone.call.mockClear()

  const removed = await session.forget(computer.key)

  expect(removed).toBe(true)
  expect(phone.call).not.toHaveBeenCalledWith('mobile.revoke', expect.anything())
})

describe('project filters on a paired computer', () => {
  it('keeps rapid choices, including All, separate across tabs and computers', async () => {
    await session.boot()
    session.useSession.setState({ computers: [computer, other], current: computer.key })
    const writing = deferred<void>()
    vi.mocked(saveComputers).mockReturnValueOnce(writing.promise)
    const first = session.rememberProjectFilter(computer.key, 'conversations', '/work/app')
    const second = session.rememberProjectFilter(computer.key, 'tasks', '/else/app')
    const all = session.rememberProjectFilter(computer.key, 'conversations', null)
    session.useSession.setState({ current: other.key })
    const last = session.rememberProjectFilter(other.key, 'conversations', '/work/other')
    // A choice delivered by the previous computer's screen cannot change either pairing.
    await session.rememberProjectFilter(computer.key, 'tasks', null)
    writing.resolve()
    await Promise.all([first, second, all, last])
    expect(saveComputers).toHaveBeenLastCalledWith([
      { ...computer, projectFilters: { conversations: null, tasks: '/else/app' } },
      { ...other, projectFilters: { conversations: '/work/other' } }
    ])
  })

  it('waits for both lists from the new link even if the previous link finishes loading', async () => {
    await session.boot()
    session.useSession.setState({ computers: [computer, other] })
    const a = link(), b = link()
    const aTasks = deferred<Task[]>(), bTasks = deferred<Task[]>()
    a.call.mockImplementation(async (method) => method === 'tasks.list' ? aTasks.promise : [])
    b.call.mockImplementation(async (method) => method === 'tasks.list' ? bTasks.promise : [])
    transport.mockResolvedValueOnce(a.connection).mockResolvedValueOnce(b.connection)
    const first = session.connect(computer.key)
    await vi.waitFor(() => expect(a.call).toHaveBeenCalledWith('tasks.list', {}))
    const second = session.connect(other.key)
    await vi.waitFor(() => expect(b.call).toHaveBeenCalledWith('tasks.list', {}))
    aTasks.resolve([])
    await first
    expect(session.useSession.getState()).toMatchObject({ current: other.key, status: 'online', listsReady: false })
    bTasks.resolve([])
    await second
    expect(session.useSession.getState().listsReady).toBe(true)
  })
})

describe('conversation search on the phone', () => {
  const hits = [{ conversationId: '11111111-1111-4111-8111-111111111111', snippet: 'Fix the search input' }]

  it('searches with view access, including tasks and delegated members', async () => {
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const phone = link()
    phone.call.mockImplementation(async (method) => method === 'conversations.search' ? hits : [])
    transport.mockResolvedValueOnce(phone.connection)
    await session.connect(computer.key)
    expect(await session.searchConversations('search')).toEqual(hits)
    expect(phone.call).toHaveBeenCalledWith('conversations.search', { query: 'search', includeTasks: true, includeDelegates: true })
    expect(session.useSession.getState().notice).toBeNull()
  })

  it('discards a reply from the previous computer after switching', async () => {
    await session.boot()
    session.useSession.setState({ computers: [computer, { ...computer, key: otherKey }] })
    const first = link(), second = link()
    const pending = deferred<typeof hits>()
    first.call.mockImplementation(async (method) => method === 'conversations.search' ? pending.promise : [])
    transport.mockResolvedValueOnce(first.connection).mockResolvedValueOnce(second.connection)
    await session.connect(computer.key)
    const searching = session.searchConversations('search')
    await session.connect(otherKey)
    pending.resolve(hits)
    expect(await searching).toBeNull()
    expect(session.useSession.getState().current).toBe(otherKey)
    expect(session.useSession.getState().notice).toBeNull()
  })

  it('returns search failures to the screen without a global notice', async () => {
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const phone = link()
    phone.call.mockImplementation(async (method) => {
      if (method === 'conversations.search') throw new RpcError('search unavailable', -32000, null)
      return []
    })
    transport.mockResolvedValueOnce(phone.connection)
    await session.connect(computer.key)
    expect(await session.searchConversations('search')).toBeNull()
    expect(session.useSession.getState().notice).toBeNull()
  })
})

describe('waiting squad and group chat members on connect and live updates', () => {
  const waitingSquad: Conversation = {
    id: '11111111-1111-4111-8111-111111111111', title: 'Backend Member', titleLocked: false, agent: 'claude',
    workspacePath: '/work', projectPaths: ['/work'], managedWorkspace: false, sessionId: 's-squad',
    createdAt: 1, updatedAt: 2, squadRunId: '22222222-2222-4222-8222-222222222222',
    chat: { turn: 'awaiting', request: { requestId: 'req-1', kind: 'approval', tool: 'Bash', title: 'pnpm test', decisions: ['allow', 'deny'], open: 1 } }
  }
  const askingDiscussion: Conversation = {
    id: '33333333-3333-4333-8333-333333333333', title: 'Reviewer', titleLocked: false, agent: 'codex',
    workspacePath: '/work', projectPaths: ['/work'], managedWorkspace: false, sessionId: 's-disc',
    createdAt: 1, updatedAt: 3, discussionId: '44444444-4444-4444-8444-444444444444',
    chat: { turn: 'idle', request: { requestId: 'q-1', kind: 'question', tool: null, title: 'Merge now?', decisions: [], open: 1, async: true } }
  }

  it('requests includeWaitingMembers only when core announces waiting-members', async () => {
    const { isListedMobileConversation } = await import('./listed-conversations')
    await session.boot()
    session.useSession.setState({ computers: [computer] })

    const older = link()
    transport.mockResolvedValueOnce(older.connection)
    await session.connect(computer.key)
    expect(older.call).toHaveBeenCalledWith('conversations.list', { includeTasks: true, includeDelegates: true })

    const newer = link()
    newer.connection.welcome.features.push('waiting-members')
    newer.call.mockImplementation(async (method) => method === 'conversations.list' ? [waitingSquad, askingDiscussion] : [])
    transport.mockResolvedValueOnce(newer.connection)
    await session.connect(computer.key)
    expect(newer.call).toHaveBeenCalledWith('conversations.list', {
      includeTasks: true, includeDelegates: true, includeWaitingMembers: true
    })
    const listed = Object.values(session.useSession.getState().conversations).filter((each) => isListedMobileConversation(each))
    expect(listed.map((each) => each.id).sort()).toEqual([waitingSquad.id, askingDiscussion.id].sort())
  })

  it('surfaces live waiting members even with conversation alerts off and drops them once answered and refreshed', async () => {
    const { isListedMobileConversation } = await import('./listed-conversations')
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const phone = link()
    phone.connection.welcome.features.push('waiting-members')
    let snapshot: Conversation[] = []
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'conversations.list' ? snapshot : [] }))
    })
    transport.mockResolvedValueOnce({ ...phone.connection, ...rpc })
    await session.connect(computer.key)
    expect(session.useSession.getState().settings.conversationAlerts).toBe(false)

    rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'conversations.changed', params: { conversation: waitingSquad } }))
    expect(notices.show).not.toHaveBeenCalled()
    expect(isListedMobileConversation(session.useSession.getState().conversations[waitingSquad.id]!)).toBe(true)

    // Once approved, live update transitions the member back out of the main list immediately.
    const resumed: Conversation = { ...waitingSquad, chat: { turn: 'running' } }
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'conversations.changed', params: { conversation: resumed } }))
    expect(isListedMobileConversation(session.useSession.getState().conversations[waitingSquad.id]!)).toBe(false)

    // A subsequent reconnect/refresh snapshot omits resolved members and clears them from session state.
    snapshot = [askingDiscussion]
    await session.refresh()
    expect(session.useSession.getState().conversations[waitingSquad.id]).toBeUndefined()
    expect(isListedMobileConversation(session.useSession.getState().conversations[askingDiscussion.id]!)).toBe(true)
  })

  it('keeps an open member chat when a refresh no longer lists it, and reads it again', async () => {
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const phone = link()
    phone.connection.welcome.features.push('waiting-members')
    const resumed: Conversation = { ...waitingSquad, chat: { turn: 'idle' } }
    let snapshot: Conversation[] = [waitingSquad]
    phone.call.mockImplementation(async (method) => method === 'conversations.list' ? snapshot
      : method === 'conversations.get' ? resumed
        : method === 'conversations.watchChat' ? { items: [], before: null } : [])
    transport.mockResolvedValueOnce(phone.connection)
    await session.connect(computer.key)
    try {
      await session.watch(waitingSquad.id)
      // Answered, then idle: the snapshot drops it, with no further change to bring it back.
      snapshot = []
      await session.refresh()
      await vi.waitFor(() => expect(session.useSession.getState().conversations[waitingSquad.id]).toEqual(resumed))
      expect(phone.call).toHaveBeenCalledWith('conversations.get', { id: waitingSquad.id })
      // Closed, it goes with the next refresh as any member that no longer waits.
      session.unwatch(waitingSquad.id)
      await session.refresh()
      expect(session.useSession.getState().conversations[waitingSquad.id]).toBeUndefined()
    } finally {
      await session.disconnect()
    }
  })

  it('filters cached members offline and replaces stale waiting cache with the authoritative snapshot on reconnect', async () => {
    const { isListedMobileConversation } = await import('./listed-conversations')
    const runningSquad: Conversation = {
      ...waitingSquad, id: '55555555-5555-4555-8555-555555555555', chat: { turn: 'running' }
    }
    const waitingLockedChannel: Conversation = {
      id: '66666666-6666-4666-8666-666666666666', title: 'Slack ask', titleLocked: false, agent: 'claude',
      workspacePath: '/work', projectPaths: ['/work'], managedWorkspace: false, sessionId: 's-chan',
      createdAt: 1, updatedAt: 4,
      channel: { channelId: '77777777-7777-4777-8777-777777777777', platform: 'slack', asker: 'U1', place: 'C1' },
      chat: waitingSquad.chat
    }
    vi.mocked(readCache).mockResolvedValueOnce({
      conversations: [waitingSquad, askingDiscussion, runningSquad, waitingLockedChannel],
      chats: {}
    })
    await session.boot()
    session.useSession.setState({ computers: [computer] })

    // Offline load shows only cached waiting squad/discussion members; non-waiting and locked chats stay hidden.
    transport.mockRejectedValueOnce(new Error('offline'))
    await session.connect(computer.key)
    expect(session.useSession.getState().status).toBe('offline')
    const offlineListed = Object.values(session.useSession.getState().conversations).filter((each) => isListedMobileConversation(each))
    expect(offlineListed.map((each) => each.id).sort()).toEqual([waitingSquad.id, askingDiscussion.id].sort())

    // Once back online, the authoritative snapshot drops already-resolved members from cache/state.
    const online = link()
    online.connection.welcome.features.push('waiting-members')
    online.call.mockImplementation(async (method) => method === 'conversations.list' ? [askingDiscussion] : [])
    transport.mockResolvedValueOnce(online.connection)
    await session.connect(computer.key)
    expect(session.useSession.getState().status).toBe('online')
    expect(online.call).toHaveBeenCalledWith('conversations.list', {
      includeTasks: true, includeDelegates: true, includeWaitingMembers: true
    })
    expect(session.useSession.getState().conversations[waitingSquad.id]).toBeUndefined()
    expect(session.useSession.getState().conversations[runningSquad.id]).toBeUndefined()
    expect(session.useSession.getState().conversations[waitingLockedChannel.id]).toBeUndefined()
    const onlineListed = Object.values(session.useSession.getState().conversations).filter((each) => isListedMobileConversation(each))
    expect(onlineListed.map((each) => each.id)).toEqual([askingDiscussion.id])
  })
})

describe('mobile routine history', () => {
  const routine: RoutineSummary = {
    id: '11111111-1111-4111-8111-111111111111', title: 'Daily', enabled: true, schedule: { kind: 'daily', time: '09:00' },
    conversationMode: 'reuse', nextRunAt: 9, lastRun: null
  }

  it('keeps a routine notification that arrives while its initial list is in flight', async () => {
    const phone = link()
    phone.connection.welcome.features.push('mobile-routines')
    const snapshot = deferred<RoutineSummary[]>()
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      if (method === 'mobile.routines') void snapshot.promise.then((result) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result })))
      else rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: [] }))
    })
    const call = vi.spyOn(rpc, 'call')
    transport.mockResolvedValueOnce({ ...phone.connection, ...rpc })
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const connected = session.connect(computer.key)
    await vi.waitFor(() => expect(call).toHaveBeenCalledWith('mobile.routines', {}))
    const live = { ...routine, title: 'Updated daily' }
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'mobile.routinesChanged', params: { routines: [live] } }))
    snapshot.resolve([routine])
    await connected
    expect(session.useSession.getState().routines).toEqual([live])
  })

  it('keeps history and summaries with their paired computer', async () => {
    const first = link(), second = link()
    first.connection.welcome.features.push('mobile-routines')
    const pending = deferred<[]>()
    first.call.mockImplementation(async (method) => method === 'mobile.routines' ? [routine] : method === 'routines.runs' ? pending.promise : [])
    transport.mockResolvedValueOnce(first.connection).mockResolvedValueOnce(second.connection)
    await session.boot()
    session.useSession.setState({ computers: [computer, { ...computer, key: otherKey }] })
    await session.connect(computer.key)
    expect(session.useSession.getState().routines).toEqual([routine])
    const history = session.routineRuns(routine.id, 42, 30)
    expect(first.call).toHaveBeenCalledWith('routines.runs', { routineId: routine.id, before: 42, limit: 30 })
    await session.connect(otherKey)
    pending.resolve([])
    expect(await history).toBeNull()
    expect(session.useSession.getState().routines).toBeNull()
    expect(second.call).not.toHaveBeenCalledWith('mobile.routines', {})
  })
})

describe('starting a routine run by hand on the phone', () => {
  const id = '11111111-1111-4111-8111-111111111111'

  async function online(
    features: string[],
    access: 'view' | 'operate',
    call: (method?: string) => Promise<unknown> = async (method) => method === 'routines.runNow' ? { id: 'run' } : []
  ) {
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const phone = link()
    phone.connection.welcome.features.push(...features)
    phone.connection.welcome.access = access
    phone.call.mockImplementation(call)
    transport.mockResolvedValueOnce(phone.connection)
    await session.connect(computer.key)
    return phone
  }

  it('starts one run for a phone that operates', async () => {
    const phone = await online(['mobile-routine-run'], 'operate')
    expect(await session.runRoutineNow(id)).toBe(true)
    expect(phone.call).toHaveBeenCalledWith('routines.runNow', { id })
    expect(session.useSession.getState().notice).toBeNull()
  })

  it('starts one run of a paused routine too', async () => {
    const phone = await online(['mobile-routine-run'], 'operate')
    session.useSession.setState({ routines: [{ id, title: 'Paused', enabled: false, schedule: { kind: 'manual' }, nextRunAt: null, lastRun: null }] })
    expect(await session.runRoutineNow(id)).toBe(true)
    expect(phone.call).toHaveBeenCalledWith('routines.runNow', { id })
  })

  it('sends nothing from a phone that only views', async () => {
    const phone = await online(['mobile-routine-run'], 'view')
    expect(await session.runRoutineNow(id)).toBe(false)
    expect(phone.call).not.toHaveBeenCalledWith('routines.runNow', { id })
  })

  it('offers nothing on a computer from before phones could start a run', async () => {
    const phone = await online(['mobile-routines'], 'operate')
    expect(await session.runRoutineNow(id)).toBe(false)
    expect(phone.call).not.toHaveBeenCalledWith('routines.runNow', { id })
  })

  it('sends one request while the first is unanswered', async () => {
    const pending = deferred<{ id: string }>()
    const phone = await online(['mobile-routine-run'], 'operate', (method) => method === 'routines.runNow' ? pending.promise : Promise.resolve([]))
    const first = session.runRoutineNow(id)
    await vi.waitFor(() => expect(phone.call).toHaveBeenCalledWith('routines.runNow', { id }))
    expect(await session.runRoutineNow(id)).toBe(false)
    pending.resolve({ id: 'run' })
    expect(await first).toBe(true)
    expect(phone.call.mock.calls.filter(([method]) => method === 'routines.runNow')).toHaveLength(1)
  })

  it('tells why core refused a parallel run and lets a later tap through', async () => {
    // The session was imported after the module reset above, so its RpcError is that instance too.
    const { RpcError: CurrentRpcError } = await import('@antumi/protocol')
    let attempts = 0
    const phone = await online(['mobile-routine-run'], 'operate', async (method) => {
      if (method !== 'routines.runNow') return []
      attempts += 1
      if (attempts === 1) throw new CurrentRpcError('the last run has not ended', -32000, 'previous-running')
      return { id: 'run' }
    })
    expect(await session.runRoutineNow(id)).toBe(false)
    expect(session.useSession.getState().notice).toBe(t('routineAlreadyRunning'))
    expect(await session.runRoutineNow(id)).toBe(true)
    expect(attempts).toBe(2)
  })
})

describe('delegation progress on the phone', () => {
  const delegated = AgentCall.parse({
    id: '11111111-1111-4111-8111-111111111111', parentId: '22222222-2222-4222-8222-222222222222', conversationId: '33333333-3333-4333-8333-333333333333',
    profile: { id: '44444444-4444-4444-8444-444444444444', name: 'Reviewer', agent: 'codex', archivedAt: null, createdAt: 0, updatedAt: 0 },
    instruction: 'Review the changes', permissionMode: 'readOnly', readOnly: true, state: 'queued', createdAt: 1, updatedAt: 1,
    result: null, error: null, delivered: false
  })
  it('keeps a live change ahead of a delayed snapshot and stops receiving after leaving', async () => {
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const phone = link()
    phone.connection.welcome.features.push('mobile-agent-calls')
    const listing = deferred<AgentCall[]>()
    phone.call.mockImplementation(async (method) => method === 'agentCalls.list' ? listing.promise : [])
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      if (method === 'agentCalls.list') {
        void listing.promise.then((result) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result })))
      } else rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: [] }))
    })
    const request = vi.spyOn(rpc, 'call')
    transport.mockResolvedValueOnce({ ...phone.connection, ...rpc })
    const change = (call: AgentCall) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'agentCalls.changed', params: { call } }))
    await session.connect(computer.key)
    const receive = vi.fn(), failed = vi.fn()
    const stop = session.watchAgentCalls(delegated.parentId, receive, failed)
    try {
      change({ ...delegated, parentId: delegated.id })
      expect(receive).not.toHaveBeenCalled()
      change({ ...delegated, state: 'running' })
      expect(receive).not.toHaveBeenCalled()
      listing.resolve([delegated])
      await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(1))
      expect(receive.mock.lastCall?.[0]).toEqual([{ ...delegated, state: 'running' }])
      expect(request).toHaveBeenCalledWith('agentCalls.list', { id: delegated.parentId })
      expect(failed).not.toHaveBeenCalled()
      change({ ...delegated, state: 'awaiting' })
      expect(receive.mock.lastCall?.[0]).toEqual([{ ...delegated, state: 'awaiting' }])
      stop()
      change({ ...delegated, state: 'completed' })
      expect(receive).toHaveBeenCalledTimes(2)
    } finally {
      await session.disconnect()
    }
  })

  it('ignores a late snapshot from a closed connection and reloads after reconnecting', async () => {
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const old = link()
    old.connection.welcome.features.push('mobile-agent-calls')
    const listing = deferred<AgentCall[]>()
    old.call.mockImplementation(async (method) => method === 'agentCalls.list' ? listing.promise : [])
    transport.mockResolvedValueOnce(old.connection)
    await session.connect(computer.key)
    const receive = vi.fn(), failed = vi.fn()
    const stop = session.watchAgentCalls(delegated.parentId, receive, failed)
    await session.disconnect()
    listing.resolve([delegated])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(receive).not.toHaveBeenCalled()
    stop()
    const fresh = link()
    fresh.connection.welcome.features.push('mobile-agent-calls')
    fresh.call.mockImplementation(async (method) => method === 'agentCalls.list' ? [{ ...delegated, state: 'completed' }] : [])
    transport.mockResolvedValueOnce(fresh.connection)
    await session.connect(computer.key)
    const unsubscribe = session.watchAgentCalls(delegated.parentId, receive, failed)
    try {
      await vi.waitFor(() => expect(receive).toHaveBeenCalledWith([{ ...delegated, state: 'completed' }]))
    } finally {
      unsubscribe()
      await session.disconnect()
    }
  })

  it('reports a read failure without treating it as an empty list', async () => {
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const phone = link()
    phone.connection.welcome.features.push('mobile-agent-calls')
    phone.call.mockImplementation(async (method) => {
      if (method === 'agentCalls.list') throw new Error('cannot read')
      return []
    })
    transport.mockResolvedValueOnce(phone.connection)
    await session.connect(computer.key)
    const receive = vi.fn(), failed = vi.fn()
    const stop = session.watchAgentCalls(delegated.parentId, receive, failed)
    try {
      await vi.waitFor(() => expect(failed).toHaveBeenCalledWith(expect.stringContaining('cannot read')))
      expect(receive).not.toHaveBeenCalled()
    } finally {
      stop()
      await session.disconnect()
    }
  })

  it('fetches a missing child before opening its chat and ignores a lookup after navigating away', async () => {
    const { push, reset, pop, useNavigation } = await import('./navigation')
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const phone = link()
    const child: Conversation = { id: delegated.conversationId, title: 'Reviewer', titleLocked: false, agent: 'codex', workspacePath: '/work',
      projectPaths: [], managedWorkspace: false, sessionId: 's', parentConversationId: delegated.parentId, createdAt: 1, updatedAt: 1 }
    phone.call.mockImplementation(async (method) => method === 'conversations.get' ? child : [])
    transport.mockResolvedValueOnce(phone.connection)
    await session.connect(computer.key)
    reset({ name: 'chat', id: delegated.parentId })
    push({ name: 'delegations', id: delegated.parentId })
    try {
      await session.openAgentCall(delegated)
      expect(session.useSession.getState().conversations[child.id]).toEqual(child)
      expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'chat', id: child.id })
      pop()
      const lookup = deferred<Conversation>()
      phone.call.mockReturnValueOnce(lookup.promise)
      const opening = session.openAgentCall(delegated)
      pop()
      lookup.resolve(child)
      await opening
      expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'chat', id: delegated.parentId })
      phone.call.mockRejectedValueOnce(new RpcError('gone', -32000, 'conversation-not-found'))
      await session.openAgentCall(delegated)
      expect(session.useSession.getState().notice).toBeTruthy()
      expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'chat', id: delegated.parentId })
    } finally {
      await session.disconnect()
    }
  })
})

describe('saved agents on the phone', () => {
  const profile = AgentProfile.parse({ id: '44444444-4444-4444-8444-444444444444', name: 'Assistant', agent: 'claude', archivedAt: null, createdAt: 0, updatedAt: 0 })
  const home: Conversation = { id: '55555555-5555-4555-8555-555555555555', title: 'Assistant', titleLocked: false, agent: 'claude', workspacePath: '/work',
    projectPaths: [], managedWorkspace: false, sessionId: null, createdAt: 1, updatedAt: 1 }

  it('reads the agents only from a computer that shows them to phones', async () => {
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const older = link()
    transport.mockResolvedValueOnce(older.connection)
    await session.connect(computer.key)
    expect(older.call).not.toHaveBeenCalledWith('agentProfiles.list', {})
    expect(session.useSession.getState().agents).toBeNull()
    expect(session.agentsSupported()).toBe(false)
    expect(session.watchTaskCalls(home.id, vi.fn())).toBeTypeOf('function')
    expect(older.call).not.toHaveBeenCalledWith('taskCalls.list', expect.anything())
    await session.disconnect()
    const newer = link()
    newer.connection.welcome.features.push('agent-mobile')
    newer.call.mockImplementation(async (method) => method === 'agentProfiles.list' ? [profile] : [])
    transport.mockResolvedValueOnce(newer.connection)
    await session.connect(computer.key)
    try {
      await vi.waitFor(() => expect(session.useSession.getState().agents).toEqual([profile]))
      expect(session.agentsSupported()).toBe(true)
    } finally {
      await session.disconnect()
    }
  })

  it('opens an agent\'s home, stays put where the computer has none, and answers only as the user', async () => {
    const { reset, useNavigation } = await import('./navigation')
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const phone = link()
    phone.connection.welcome.features.push('agent-mobile')
    phone.call.mockImplementation(async (method) => method === 'agentProfiles.openHome' ? home : method === 'agentProfiles.list' ? [profile] : [])
    transport.mockResolvedValueOnce(phone.connection)
    await session.connect(computer.key)
    reset({ name: 'agent', id: profile.id })
    try {
      await session.openAgentHome(profile.id)
      expect(phone.call).toHaveBeenCalledWith('agentProfiles.openHome', { id: profile.id })
      expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'chat', id: home.id })
      reset({ name: 'agent', id: profile.id })
      phone.call.mockRejectedValueOnce(new RpcError('这个智能体还没有常驻会话，请在电脑上打开', -32000, 'agent-home-missing'))
      await session.openAgentHome(profile.id)
      expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'agent', id: profile.id })
      expect(session.useSession.getState().notice).toBeTruthy()
      const { RpcError: CurrentRpcError } = await import('@antumi/protocol')
      phone.call.mockRejectedValueOnce(new CurrentRpcError('这个智能体已归档', -32000, 'profile-archived'))
      await session.openAgentHome(profile.id)
      expect(session.useSession.getState().notice).toBe(t('agentArchived'))
      await session.replyToCaller(home.id, profile.id, home.id, 'zod')
      expect(phone.call).toHaveBeenCalledWith('agentCalls.reply', { id: home.id, callId: profile.id, questionId: home.id, answer: 'zod', by: 'user' })
      await session.sendTaskBack(home.id, profile.id, '测试没过')
      expect(phone.call).toHaveBeenCalledWith('taskCalls.message', { id: home.id, callId: profile.id, text: '测试没过', by: 'user' })
    } finally {
      await session.disconnect()
    }
  })
})

describe('local alerts while a push registration is unconfirmed', () => {
  const running: Conversation = {
    id: '21d98f36-e912-44ca-b990-bbac0f48895b', title: 'Codex reply', titleLocked: false, agent: 'codex', workspacePath: '/work',
    projectPaths: [], managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0,
    chat: { turn: 'running' }, lastTurn: null
  }
  it.each([
    ['tells of a finished turn while the distributor has not answered', null],
    ['tells of a finished turn while the distributor needs action', { failed: 'ACTION_REQUIRED' }]
  ])('%s', async (_label, registration) => {
    pushNative.distributor.mockReturnValue('test-distributor')
    pushNative.registration.mockReturnValue(registration)
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    await session.setConversationAlerts(true)
    const { connection } = link()
    connection.welcome.features.push('mobile-push')
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      const result = method === 'conversations.list' ? [running] : method === 'mobile.pushKey' ? { key: computer.key } : []
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })
    transport.mockResolvedValueOnce({ ...connection, ...rpc })
    await session.connect(computer.key)
    await new Promise((resolve) => setTimeout(resolve, 0))
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'conversations.changed',
      params: { conversation: { ...running, chat: { turn: 'idle' }, lastTurn: { stageId: 'stage', id: 't1', state: 'completed' } } } }))
    expect(notices.show).toHaveBeenCalledOnce()
    await session.disconnect()
  })
})

it('starts a conversation in a browsed folder and sends the first message with no recent projects', async () => {
  await session.boot()
  session.useSession.setState({ computers: [{ ...computer, access: 'operate' }] })
  const phone = link()
  phone.connection.welcome.access = 'operate'
  phone.connection.welcome.features.push('mobile-project-folders')
  const folder = '/shared/new-project'
  const id = '21d98f36-e912-44ca-b990-bbac0f48895b'
  phone.call.mockImplementation(async (method) => {
    if (method === 'mobile.projectFolders') return { path: '/shared', folders: [folder] }
    if (method === 'conversations.create') return { id, projectPaths: [folder], workspacePath: folder }
    return []
  })
  transport.mockResolvedValue(phone.connection)
  try {
    await session.connect(computer.key)
    expect(await session.recentProjects()).toEqual([])
    const listing = await session.projectFolders()
    expect(await session.startConversation({ agent: 'codex', projectPaths: listing.folders, text: 'First message', images: [], worktree: false, permissionMode: 'ask' })).toBe(id)
    expect(phone.call).toHaveBeenCalledWith('conversations.create', expect.objectContaining({ projectPaths: [folder] }))
    expect(phone.call).toHaveBeenCalledWith('conversations.send', expect.objectContaining({ id, text: 'First message' }))
  } finally {
    await session.disconnect()
  }
})

describe('sending from a task chat', () => {
  it.each([true, false])('prepares a stopped task through its owner when feature supported=%s', async (supported) => {
    await session.boot()
    session.useSession.setState({ computers: [{ ...computer, access: 'operate' }] })
    const phone = link()
    phone.connection.welcome.access = 'operate'
    if (supported) phone.connection.welcome.features.push('mobile-task-chat-resume')
    const id = '21d98f36-e912-44ca-b990-bbac0f48895b'
    const conversation: Conversation = { id, taskId: 'task', title: 'Codex task', titleLocked: true, agent: 'codex', workspacePath: '/work', projectPaths: [], managedWorkspace: false, sessionId: null, createdAt: 0, updatedAt: 0 }
    phone.call.mockImplementation(async (method) => {
      if (method === 'conversations.list') return [conversation]
      if (method === 'conversations.continue') throw new RpcError('this conversation runs a task; go on from the task', -32000, 'task-conversation')
      if (method === 'tasks.resumeChat') return { id: 'task', conversationId: id, status: 'running' }
      if (method === 'conversations.send') return { ok: true }
      return []
    })
    transport.mockResolvedValue(phone.connection)
    try {
      await session.connect(computer.key)
      session.useSession.setState({ conversations: { [id]: conversation } })
      session.setDraft(id, () => ({ text: 'Reply only with ANTUMI_TEST', images: [] }))
      session.submitDraft(id)
      if (supported) {
        await vi.waitFor(() => expect(phone.call).toHaveBeenCalledWith('conversations.send', expect.objectContaining({ id, text: 'Reply only with ANTUMI_TEST' })))
        expect(phone.call).toHaveBeenCalledWith('tasks.resumeChat', { id: 'task' })
      } else {
        await vi.waitFor(() => expect(session.useSession.getState().drafts[id]?.text).toBe('Reply only with ANTUMI_TEST'))
        expect(phone.call).not.toHaveBeenCalledWith('conversations.send', expect.anything())
      }
      expect(phone.call).not.toHaveBeenCalledWith('conversations.continue', { id })
    } finally {
      await session.disconnect()
    }
  })
})

it('keeps an explicitly rejected message and its references when new images fill the input', async () => {
  const phone = link()
  phone.connection.welcome.access = 'operate'
  phone.connection.welcome.features.push('chat-references')
  const id = '21d98f36-e912-44ca-b990-bbac0f48895b'
  const firstReply = deferred<never>()
  const image = (n: number) => ({ id: n.toString(16).padStart(64, '0') + '.png', width: 2, height: 2 })
  const original = { text: 'old.ts', images: [image(10)] }
  const current = { text: 'new.ts', images: Array.from({ length: 10 }, (_, i) => image(i)) }
  const reference = (text: string) => ({ start: 0, end: text.length, target: { kind: 'file' as const, path: '/work/' + text, relative: text } })
  let sends = 0
  phone.call.mockImplementation(async (method) => {
    if (method !== 'conversations.send') return []
    if (++sends === 1) return firstReply.promise
    return { ok: true }
  })
  await session.boot()
  session.useSession.setState({ computers: [{ ...computer, access: 'operate' }] })
  transport.mockResolvedValue(phone.connection)
  try {
    await session.connect(computer.key)
    session.setDraft(id, () => ({ ...original, references: [reference(original.text)] }))
    session.submitDraft(id)
    await vi.waitFor(() => expect(sends).toBe(1))
    const ref = session.useSession.getState().deliveries[id]![0]!.ref
    session.setDraft(id, () => ({ ...current, references: [reference(current.text)] }))
    const { RpcError: LiveRpcError } = await import('@antumi/protocol')
    const rejected = new LiveRpcError('session was gone', -32000, 'session-not-found')
    firstReply.reject(rejected)
    await vi.waitFor(() => expect(session.useSession.getState().deliveries[id]?.[0]).toMatchObject({
      ...original, ref, references: [reference(original.text)], phase: 'failed', uncertain: false
    }))
    session.restoreDelivery(id, ref)
    expect(session.useSession.getState().notice).toMatch(/Remove some images|移除部分图片/)
    expect(session.useSession.getState().drafts[id]).toEqual({ ...current, references: [reference(current.text)] })
    expect(session.useSession.getState().deliveries[id]).toHaveLength(1)
    expect(sends).toBe(1)
    session.setDraft(id, (draft) => ({ ...draft, images: draft.images.slice(1) }))
    session.restoreDelivery(id, ref)
    session.restoreDelivery(id, ref)
    const refs = [reference(current.text), { ...reference(original.text), start: 7, end: 13 }]
    expect(session.useSession.getState().drafts[id]).toEqual({ text: 'new.ts\nold.ts', images: [...current.images.slice(1), ...original.images], references: refs })
    expect(session.useSession.getState().deliveries[id]).toEqual([])
    expect(sends).toBe(1)
    session.setDraftText(id, 'read new.ts\nold.ts')
    session.submitDraft(id)
    await vi.waitFor(() => expect(sends).toBe(2))
    expect(phone.call).toHaveBeenLastCalledWith('conversations.send', expect.objectContaining({
      text: 'read new.ts\nold.ts', images: [...current.images.slice(1), ...original.images].map(({ id }) => id),
      references: refs.map(({ start, end, target }) => ({ start: start + 5, end: end + 5, target }))
    }))
  } finally {
    await session.disconnect()
  }
})

describe('Android chat attachments and sending', () => {
  const id = '21d98f36-e912-44ca-b990-bbac0f48895b'
  const image = { id: 'a'.repeat(64) + '.png', width: 10, height: 20 }
  const base64 = 'iVBORw0KGgo='
  const info = { ...image, mime: 'image/png', size: 8 }
  const uri = 'data:image/png;base64,' + base64

  it('uploads the picked image after returning from Android’s photo picker', async () => {
    const first = link()
    const resumed = link()
    first.connection.welcome.access = resumed.connection.welcome.access = 'operate'
    resumed.call.mockImplementation(async (method) => {
      if (method === 'attachments.begin') return { uploadId: 'upload' }
      if (method === 'attachments.append') return { ok: true }
      if (method === 'attachments.commit') return info
      return []
    })
    const reconnect = deferred<MobileConnection>()
    await session.boot()
    session.useSession.setState({ computers: [{ ...computer, access: 'operate' }] })
    transport.mockResolvedValueOnce(first.connection).mockReturnValueOnce(reconnect.promise)
    try {
      await session.connect(computer.key)
      foreground('background')
      expect(first.close).toHaveBeenCalledOnce()
      const upload = session.uploadImage(base64)
      foreground('active')
      expect(resumed.call).not.toHaveBeenCalledWith('attachments.begin', expect.anything())
      reconnect.resolve(resumed.connection)
      await expect(upload).resolves.toMatchObject(info)
      expect(resumed.call).toHaveBeenCalledWith('attachments.append', { uploadId: 'upload', offset: 0, data: base64 })
      expect(await session.imageUri(image.id)).toBe(uri)
      expect(resumed.call).not.toHaveBeenCalledWith('attachments.stat', expect.anything())
    } finally {
      await session.disconnect()
    }
  })

  it('retries loading a history image that was first shown offline', async () => {
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const phone = link()
    phone.call.mockImplementation(async (method) => {
      if (method === 'attachments.stat') return info
      if (method === 'attachments.read') return { data: base64 }
      return []
    })
    transport.mockResolvedValueOnce(phone.connection)
    try {
      expect(await session.imageUri(image.id)).toBeNull()
      await session.connect(computer.key)
      expect(await session.imageUri(image.id)).toBe(uri)
      expect(phone.call).toHaveBeenCalledWith('attachments.read', { id: image.id, offset: 0, length: info.size })
    } finally {
      await session.disconnect()
    }
  })

  it('loads the stored image when the upload removed metadata', async () => {
    const phone = link()
    phone.connection.welcome.access = 'operate'
    phone.call.mockImplementation(async (method) => {
      if (method === 'attachments.begin') return { uploadId: 'upload' }
      if (method === 'attachments.commit' || method === 'attachments.stat') return info
      if (method === 'attachments.read') return { data: base64 }
      return []
    })
    await session.boot()
    session.useSession.setState({ computers: [{ ...computer, access: 'operate' }] })
    transport.mockResolvedValueOnce(phone.connection)
    try {
      await session.connect(computer.key)
      const original = btoa(atob(base64) + 'private metadata')
      await expect(session.uploadImage(original)).resolves.toMatchObject(info)
      expect(await session.imageUri(image.id)).toBe(uri)
      expect(phone.call).toHaveBeenCalledWith('attachments.read', { id: image.id, offset: 0, length: info.size })
    } finally {
      await session.disconnect()
    }
  })

  it('discards a picker result after the computer changes', async () => {
    const first = link()
    const second = link()
    first.connection.welcome.access = second.connection.welcome.access = 'operate'
    await session.boot()
    session.useSession.setState({ computers: [{ ...computer, access: 'operate' }, { ...other, access: 'operate' }] })
    transport.mockResolvedValueOnce(first.connection).mockResolvedValueOnce(second.connection)
    try {
      await session.connect(computer.key)
      const pickedOn = session.computerOf()
      await session.connect(other.key)
      await expect(session.uploadImage(base64, pickedOn)).resolves.toBeNull()
      expect(second.call).not.toHaveBeenCalledWith('attachments.begin', expect.anything())
    } finally {
      await session.disconnect()
    }
  })

  it('sends a queued image once after reconnecting', async () => {
    const first = link()
    const resumed = link()
    first.connection.welcome.access = resumed.connection.welcome.access = 'operate'
    resumed.call.mockImplementation(async (method) => method === 'conversations.send' ? { ok: true } : [])
    const reconnect = deferred<MobileConnection>()
    await session.boot()
    session.useSession.setState({ computers: [{ ...computer, access: 'operate' }] })
    transport.mockResolvedValueOnce(first.connection).mockReturnValueOnce(reconnect.promise)
    try {
      await session.connect(computer.key)
      session.setDraft(id, () => ({ text: '', images: [image] }))
      foreground('background')
      foreground('active')
      session.submitDraft(id)
      reconnect.resolve(resumed.connection)
      await vi.waitFor(() => expect(session.useSession.getState().deliveries[id]?.[0]?.phase).toBe('sent'))
      const { ref } = session.useSession.getState().deliveries[id]![0]!
      const requests = resumed.call.mock.calls.filter(([method]) => method === 'conversations.send')
      expect(requests).toEqual([['conversations.send', {
        id, ref, text: '', images: [image.id], queue: true
      }]])
    } finally {
      await session.disconnect()
    }
  })

  it('inserts a draft or a queued message through the current link', async () => {
    const phone = link()
    phone.connection.welcome.access = 'operate'
    await session.boot()
    session.useSession.setState({ computers: [{ ...computer, access: 'operate' }] })
    transport.mockResolvedValueOnce(phone.connection)
    try {
      await session.connect(computer.key)
      session.setDraft(id, () => ({ text: 'Look at the screenshot', images: [image] }))
      session.submitDraft(id, undefined, true)
      await vi.waitFor(() => expect(session.useSession.getState().deliveries[id]?.[0]?.phase).toBe('sent'))
      const { ref } = session.useSession.getState().deliveries[id]![0]!
      expect(phone.call).toHaveBeenCalledWith('conversations.send', { id, ref, text: 'Look at the screenshot', images: [image.id], steer: true })
      await session.releaseQueued(id, 'queued', true)
      expect(phone.call).toHaveBeenCalledWith('conversations.sendQueued', { id, ref: 'queued', now: true })
    } finally {
      await session.disconnect()
    }
  })

  it('does not deliver an insert on a replacement connection', async () => {
    const first = link()
    const resumed = link()
    first.connection.welcome.access = resumed.connection.welcome.access = 'operate'
    const reconnect = deferred<MobileConnection>()
    await session.boot()
    session.useSession.setState({ computers: [{ ...computer, access: 'operate' }] })
    transport.mockResolvedValueOnce(first.connection).mockReturnValueOnce(reconnect.promise)
    try {
      await session.connect(computer.key)
      session.setDraft(id, () => ({ text: 'Look at the screenshot', images: [image] }))
      foreground('background')
      foreground('active')
      session.submitDraft(id, undefined, true)
      reconnect.resolve(resumed.connection)
      await vi.waitFor(() => expect(session.useSession.getState().deliveries[id]?.[0]?.phase).toBe('failed'))
      expect(resumed.call).not.toHaveBeenCalledWith('conversations.send', expect.anything())
    } finally {
      await session.disconnect()
    }
  })
})

describe('task actions from the Android session', () => {
  it.each([false, true])('does not retry through a legacy task path (safe feature=%s)', async (supported) => {
    const phone = link()
    phone.connection.welcome.access = 'operate'
    if (supported) phone.connection.welcome.features.push('task-turn-retry')
    const id = '21d98f36-e912-44ca-b990-bbac0f48895b'
    const conversation: Conversation = { id, taskId: 'task', title: 'Task', titleLocked: true, agent: 'codex', workspacePath: '/work', projectPaths: [], managedWorkspace: false, sessionId: null, createdAt: 0, updatedAt: 0 }
    await session.boot()
    session.useSession.setState({ computers: [{ ...computer, access: 'operate' }] })
    transport.mockResolvedValue(phone.connection)
    try {
      await session.connect(computer.key)
      session.useSession.setState({ conversations: { [id]: conversation } })
      await session.retryTurn(id, 'stage', 'item')
      const calls = phone.call.mock.calls.filter(([method]) => method === 'conversations.retryTurn')
      expect(calls).toHaveLength(supported ? 1 : 0)
    } finally {
      await session.disconnect()
    }
  })
})

it('adds a computer over SSH and pairs through the tunnel', async () => {
  await session.boot()
  const pairing = encodePairingCode({
    v: MOBILE_PROTOCOL_VERSION, name: 'Server', key: computer.key, pairing: 'pair', psk: computer.key,
    port: 8000, hosts: []
  })
  sshNative.openSshTunnel.mockResolvedValue({ id: 't1', localPort: 4599 })
  sshNative.runSshHelper.mockResolvedValue({ stdout: `${JSON.stringify({ event: 'pairing', id: 'pair', uri: pairing })}\n`, stderr: '', code: 0 })
  const phone = link()
  transport.mockResolvedValueOnce(phone.connection)

  const config = {
    enabled: true, mode: 'auto' as const, gatewayPort: 7820,
    endpoint: { host: 'srv', port: 22, username: 'u', auth: { kind: 'key' as const, keyId: 'k1' } }
  }
  await session.pairOverSsh(config, 'operate')

  expect(sshNative.openSshTunnel).toHaveBeenCalledWith(config, {})
  expect(sshNative.runSshHelper).toHaveBeenCalledWith('t1', 'pair', 'operate', 90_000)
  expect(transport).toHaveBeenCalledWith(expect.objectContaining({
    urls: ['ws://127.0.0.1:4599/'], mode: 'pair', pairing: { id: 'pair', psk: base64Url.decode(computer.key) }
  }))
  expect(session.useSession.getState().computers.find((each) => each.key === computer.key)?.ssh?.endpoint.host).toBe('srv')
})

it('uses the password typed for an SSH pairing, and saves it when asked', async () => {
  await session.boot()
  const pairing = encodePairingCode({
    v: MOBILE_PROTOCOL_VERSION, name: 'Server', key: computer.key, pairing: 'pair', psk: computer.key,
    port: 8000, hosts: []
  })
  sshNative.openSshTunnel.mockResolvedValue({ id: 't1', localPort: 4599 })
  sshNative.runSshHelper.mockResolvedValue({ stdout: `${JSON.stringify({ event: 'pairing', id: 'pair', uri: pairing })}\n`, stderr: '', code: 0 })
  const phone = link()
  transport.mockResolvedValueOnce(phone.connection)

  const config = {
    enabled: true, mode: 'auto' as const, gatewayPort: 7820,
    endpoint: { host: 'srv', port: 22, username: 'u', auth: { kind: 'password' as const, save: true } }
  }
  await session.pairOverSsh(config, 'operate', { endpoint: 'secret' })

  expect(sshNative.openSshTunnel).toHaveBeenCalledWith(config, { endpoint: 'secret' })
  expect(sshNative.saveSshPassword).toHaveBeenCalledWith(config.endpoint, 'secret')
})

it('starts the backend when an SSH reconnect finds no gateway', async () => {
  await session.boot()
  const server = {
    ...computer,
    ssh: {
      enabled: true, mode: 'ssh' as const, gatewayPort: 7820,
      endpoint: { host: 'srv', port: 22, username: 'u', auth: { kind: 'key' as const, keyId: 'k1' } }
    }
  }
  session.useSession.setState({ computers: [server] })
  sshNative.openSshTunnel.mockResolvedValue({ id: 't1', localPort: 4599 })
  sshNative.runSshHelper.mockResolvedValue({ stdout: '', stderr: '', code: 0 })
  transport.mockRejectedValue(new Error('gateway not listening'))

  await session.connect(server.key)

  expect(sshNative.runSshHelper).toHaveBeenCalledWith('t1', 'start', undefined, 90_000)
  expect(transport).toHaveBeenCalledTimes(2)
  expect(session.useSession.getState().status).toBe('offline')
})

it('does not start an SSH backend the helper reports as running', async () => {
  await session.boot()
  const server = {
    ...computer,
    ssh: {
      enabled: true, mode: 'ssh' as const, gatewayPort: 7820,
      endpoint: { host: 'srv', port: 22, username: 'u', auth: { kind: 'key' as const, keyId: 'k1' } }
    }
  }
  session.useSession.setState({ computers: [server] })
  sshNative.openSshTunnel.mockResolvedValue({ id: 't1', localPort: 4599 })
  sshNative.runSshHelper.mockResolvedValue({ stdout: '{"event":"status","running":true}\n', stderr: '', code: 0 })
  transport.mockRejectedValue(new Error('gateway not listening'))

  await session.connect(server.key)

  expect(sshNative.runSshHelper).not.toHaveBeenCalledWith('t1', 'start', undefined, 90_000)
})

it('stops retrying after a host key changed', async () => {
  await session.boot()
  const server = {
    ...computer,
    ssh: {
      enabled: true, mode: 'ssh' as const, gatewayPort: 7820,
      endpoint: { host: 'srv', port: 22, username: 'u', auth: { kind: 'key' as const, keyId: 'k1' } }
    }
  }
  session.useSession.setState({ computers: [server] })
  sshNative.openSshTunnel.mockRejectedValue(new Error('host key changed'))
  sshNative.sshError.mockReturnValue({
    layer: 'host-key', code: 'ERR_HOST_KEY_CHANGED',
    hostKey: { host: 'srv', port: 22, algorithm: 'ssh-ed25519', fingerprint: 'SHA256:new', oldFingerprint: 'SHA256:old' }
  })
  try {
    await session.connect(server.key)
    expect(session.useSession.getState().status).toBe('offline')
    await new Promise((resolve) => setTimeout(resolve, 1_300))
    expect(sshNative.openSshTunnel).toHaveBeenCalledTimes(1)
  } finally {
    sshNative.sshError.mockReturnValue(null)
  }
})


describe('phone link ownership', () => {
  describe('offline notice timing', () => {
    it('notices an unresponsive foreground link after turning on offline alerts', async () => {
      vi.useFakeTimers()
      try {
        const phone = link()
        const probe = deferred<unknown>()
        phone.call.mockImplementation(async (method) => method === 'system.environment' ? probe.promise : [])
        phone.close.mockImplementation(() => phone.ended.resolve('lost'))
        vi.mocked(loadComputers).mockResolvedValueOnce([computer])
        transport.mockResolvedValueOnce(phone.connection).mockRejectedValue(new Error('down'))
        await session.boot()
        await vi.advanceTimersByTimeAsync(0)
        expect(session.useSession.getState().status).toBe('online')
        await vi.advanceTimersByTimeAsync(60_000)
        expect(phone.call).not.toHaveBeenCalledWith('system.environment', {})

        await session.setOfflineAlerts(true)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(phone.call).toHaveBeenCalledWith('system.environment', {})
        expect(phone.close).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(10_000)
        expect(phone.close).toHaveBeenCalledOnce()
        await vi.advanceTimersByTimeAsync(89_999)
        expect(computerNotices.show).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        expect(computerNotices.show).toHaveBeenCalledOnce()
        await vi.advanceTimersByTimeAsync(90_000)
        expect(computerNotices.show).toHaveBeenCalledOnce()
      } finally {
        vi.useRealTimers()
      }
    })

    async function start(welcome: Promise<MobileConnection>, backgroundConnection = false) {
      vi.mocked(loadComputers).mockResolvedValueOnce([{ ...computer, offlineAlerts: true, offlineRecovery: true }, other])
      vi.mocked(loadSettings).mockResolvedValueOnce({ lock: false, backgroundConnection, conversationAlerts: false })
      transport.mockReturnValueOnce(welcome)
      await session.boot()
      await vi.advanceTimersByTimeAsync(0)
    }

    async function restart() {
      vi.clearAllTimers()
      app.listeners.clear()
      vi.resetModules()
      session = await import('./session')
    }

    it('restores a native delivery even if the process never received the show result', async () => {
      vi.useFakeTimers()
      try {
        const hiddenResult = deferred<boolean>()
        computerNotices.show.mockImplementationOnce((pairing, _title, _body, token) => {
          computerNotices.delivered.set(pairing, token)
          return hiddenResult.promise
        })
        const opening = deferred<MobileConnection>()
        await start(opening.promise)
        transport.mockRejectedValue(new Error('down'))
        opening.reject(new Error('down'))
        await vi.advanceTimersByTimeAsync(90_000)
        expect(computerNotices.show).toHaveBeenCalledTimes(1)
        await restart()
        await start(Promise.reject(new Error('still down')))
        await vi.advanceTimersByTimeAsync(180_000)
        expect(computerNotices.show).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
      }
    })

    it('consumes a native delivery at authentication despite a blocked computer save', async () => {
      vi.useFakeTimers()
      const saving = deferred<void>()
      try {
        computerNotices.delivered.set(pairingOf(computer), 'prior-process')
        vi.mocked(saveComputers).mockReturnValueOnce(saving.promise)
        computerNotices.show.mockReturnValueOnce(deferred<boolean>().promise)
        await start(Promise.resolve(link().connection))
        expect(saveComputers).toHaveBeenCalled()
        expect(computerNotices.finish).toHaveBeenCalledWith(pairingOf(computer))
        expect(computerNotices.show.mock.calls[0]?.[4]).toBe(false)
        await restart()
        transport.mockRejectedValue(new Error('new outage'))
        await start(Promise.reject(new Error('new outage')))
        await vi.advanceTimersByTimeAsync(90_000)
        expect(computerNotices.show.mock.calls.map((call) => call[4])).toEqual([false, true])
      } finally {
        saving.resolve()
        vi.useRealTimers()
      }
    })

    it('discards the replaced pairing on another computer without inheriting its notice choice', async () => {
      const { reset, useNavigation } = await import('./navigation')
      const old = { ...other, customName: 'Studio', offlineAlerts: true, offlineRecovery: true }
      computerNotices.delivered.set(pairingOf(old), 'prior-process')
      vi.mocked(loadComputers).mockResolvedValueOnce([computer, old])
      transport.mockResolvedValueOnce(link().connection)
      await session.boot()
      await vi.waitFor(() => expect(session.useSession.getState().status).toBe('online'))
      const route = { name: 'pair' } as const
      reset(route)
      expect(useNavigation.getState().stack.at(-1)).toBe(route)
      transport.mockResolvedValueOnce(link().connection)
      expect(await session.pair(otherCode, () => {}, route)).toBeNull()
      expect(computerNotices.discard).toHaveBeenCalledWith(pairingOf(old))
      expect(computerNotices.delivered.has(pairingOf(old))).toBe(false)
      const paired = session.useSession.getState().computers[0]!
      expect(paired).toMatchObject({ key: old.key, customName: 'Studio', offlineAlerts: false, offlineRecovery: false })
      expect(paired.pairedAt).not.toBe(old.pairedAt)
      await session.disconnect()
    })

    it('starts the first grace when the initial handshake fails', async () => {
      vi.useFakeTimers()
      try {
        const opening = deferred<MobileConnection>()
        await start(opening.promise)
        await vi.advanceTimersByTimeAsync(90_000)
        expect(computerNotices.show).not.toHaveBeenCalled()
        transport.mockRejectedValue(new Error('down'))
        opening.reject(new Error('down'))
        await vi.advanceTimersByTimeAsync(89_999)
        expect(computerNotices.show).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        expect(computerNotices.show).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
      }
    })

    it('ignores earlier network answers and gives a failed reconnection a full grace', async () => {
      vi.useFakeTimers()
      try {
        const first = link()
        await start(Promise.resolve(first.connection), true)
        const owner = native.start.mock.calls.at(-1)![0]
        native.event({ type: 'started', owner })
        network.listener(false)
        first.ended.resolve('lost')
        const oldRead = deferred<boolean>()
        networkNow.mockReturnValueOnce(oldRead.promise)
        const reopening = deferred<MobileConnection>()
        transport.mockReturnValue(reopening.promise)
        await vi.advanceTimersByTimeAsync(0)
        networkNow.mockResolvedValue(true)
        network.listener(true)
        native.event({ type: 'network', owner, available: false })
        oldRead.resolve(false)
        await vi.advanceTimersByTimeAsync(60_000)
        transport.mockRejectedValue(new Error('down'))
        reopening.reject(new Error('down'))
        await vi.advanceTimersByTimeAsync(89_999)
        expect(computerNotices.show).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        expect(computerNotices.show).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
      }
    })

    it('lets an old outage earn recovery across two authentications with no new loss', async () => {
      vi.useFakeTimers()
      try {
        const posting = deferred<boolean>()
        computerNotices.show.mockReturnValueOnce(posting.promise)
        const opening = deferred<MobileConnection>()
        await start(opening.promise)
        transport.mockRejectedValue(new Error('down'))
        opening.reject(new Error('down'))
        await vi.advanceTimersByTimeAsync(90_000)
        expect(computerNotices.show).toHaveBeenCalledTimes(1)
        for (const key of [computer.key, other.key, computer.key]) {
          transport.mockResolvedValueOnce(link().connection)
          await session.connect(key)
        }
        posting.resolve(true)
        await vi.advanceTimersByTimeAsync(0)
        expect(computerNotices.show).toHaveBeenCalledTimes(2)
      } finally {
        vi.useRealTimers()
      }
    })

    it('clears only the earlier outage when a recovery refusal arrives after a new card', async () => {
      vi.useFakeTimers()
      try {
        const first = link()
        await start(Promise.resolve(first.connection))
        transport.mockRejectedValue(new Error('down'))
        first.ended.resolve('lost')
        await vi.advanceTimersByTimeAsync(90_000)
        const old = computerNotices.show.mock.calls[0]!
        const recovering = deferred<boolean>()
        computerNotices.show.mockReturnValueOnce(recovering.promise)
        const second = link()
        transport.mockResolvedValueOnce(second.connection)
        await session.connect(computer.key)
        second.ended.resolve('lost')
        await vi.advanceTimersByTimeAsync(90_000)
        expect(computerNotices.show.mock.calls.map((call) => call[4])).toEqual([true, false, true])
        recovering.resolve(false)
        await vi.advanceTimersByTimeAsync(0)
        expect(computerNotices.clear).toHaveBeenCalledExactlyOnceWith(old[0], old[3])
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('keeps each pairing\'s offline notice choice apart', async () => {
    native.later.mockImplementation(() => () => {})
    await session.boot()
    session.useSession.setState({ computers: [{ ...computer, offlineAlerts: false, offlineRecovery: false }, other], current: computer.key })
    await session.setOfflineAlerts(true)
    // Only the current pairing changes; the other stays off.
    expect(session.useSession.getState().computers[0]).toMatchObject({ key: computer.key, offlineAlerts: true, offlineRecovery: false })
    expect(session.useSession.getState().computers[1]?.offlineAlerts ?? false).toBe(false)
    session.useSession.setState({ current: otherKey })
    await session.setOfflineAlerts(true)
    await session.setOfflineRecovery(true)
    expect(session.useSession.getState().computers[1]).toMatchObject({ key: otherKey, offlineAlerts: true, offlineRecovery: true })
    expect(session.useSession.getState().computers[0]).toMatchObject({ key: computer.key, offlineAlerts: true, offlineRecovery: false })
  })

  it('tries again after the system refuses an outage notice', async () => {
    let now = 1_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const timers: { callback: () => void; delay: number }[] = []
    native.later.mockImplementation((callback, delay) => { timers.push({ callback, delay }); return () => {} })
    try {
      vi.mocked(loadComputers).mockResolvedValueOnce([{ ...computer, offlineAlerts: true }])
      computerNotices.show.mockResolvedValueOnce(false)
      transport.mockRejectedValueOnce(new Error('down'))
      await session.boot()
      await vi.waitFor(() => expect(session.useSession.getState().status).toBe('offline'))
      now += 90_000
      timers.find((timer) => timer.delay === 90_000)!.callback()
      await vi.waitFor(() => expect(computerNotices.show).toHaveBeenCalled())
      await new Promise<void>((resolve) => setImmediate(resolve))
      transport.mockRejectedValueOnce(new Error('still down'))
      await session.connect(computer.key)
      now += 90_000
      timers.filter((timer) => timer.delay === 90_000).at(-1)!.callback()
      expect(computerNotices.show).toHaveBeenCalledTimes(2)
    } finally {
      clock.mockRestore()
    }
  })

  it('records an accepted notice for the pairing it belongs to while another is on screen', async () => {
    let now = 2_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const timers: { callback: () => void; delay: number }[] = []
    native.later.mockImplementation((callback, delay) => { timers.push({ callback, delay }); return () => {} })
    try {
      vi.mocked(loadComputers).mockResolvedValueOnce([{ ...computer, offlineAlerts: true }, other])
      const shown = deferred<boolean>()
      computerNotices.show.mockReturnValueOnce(shown.promise)
      transport.mockRejectedValueOnce(new Error('down'))
      await session.boot()
      await vi.waitFor(() => expect(session.useSession.getState().status).toBe('offline'))
      now += 90_000
      timers.find((timer) => timer.delay === 90_000)!.callback()
      await vi.waitFor(() => expect(computerNotices.show).toHaveBeenCalled())
      // The user switches to B before the system answers for A. The answer must still count for A's
      // own outage, so returning to A while it is still unreachable does not tell again.
      const b = link()
      transport.mockResolvedValueOnce(b.connection)
      await session.connect(otherKey)
      expect(session.useSession.getState().status).toBe('online')
      shown.resolve(true)
      await new Promise<void>((resolve) => setImmediate(resolve))

      transport.mockRejectedValueOnce(new Error('down'))
      await session.connect(computer.key)
      expect(session.useSession.getState().status).toBe('offline')
      now += 90_000
      for (const timer of timers.filter((each) => each.delay === 90_000)) timer.callback()
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(computerNotices.show).toHaveBeenCalledTimes(1)
    } finally {
      clock.mockRestore()
    }
  })

  it('does not recover an outage whose notice the system refused after reconnecting', async () => {
    let now = 3_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const timers: { callback: () => void; delay: number }[] = []
    native.later.mockImplementation((callback, delay) => { timers.push({ callback, delay }); return () => {} })
    try {
      vi.mocked(loadComputers).mockResolvedValueOnce([{ ...computer, offlineAlerts: true, offlineRecovery: true }])
      const shown = deferred<boolean>()
      computerNotices.show.mockReturnValueOnce(shown.promise)
      transport.mockRejectedValueOnce(new Error('down'))
      await session.boot()
      await vi.waitFor(() => expect(session.useSession.getState().status).toBe('offline'))
      now += 90_000
      timers.find((timer) => timer.delay === 90_000)!.callback()
      await vi.waitFor(() => expect(computerNotices.show).toHaveBeenCalled())
      const live = link()
      transport.mockResolvedValueOnce(live.connection)
      await session.connect(computer.key)
      expect(session.useSession.getState().status).toBe('online')
      shown.resolve(false)
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(computerNotices.show).toHaveBeenCalledTimes(1)
    } finally {
      clock.mockRestore()
    }
  })

  it('recovers a notice the system accepted only after reconnecting, unless recovery is turned off', async () => {
    let now = 4_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const timers: { callback: () => void; delay: number }[] = []
    native.later.mockImplementation((callback, delay) => { timers.push({ callback, delay }); return () => {} })
    try {
      vi.mocked(loadComputers).mockResolvedValueOnce([{ ...computer, offlineAlerts: true, offlineRecovery: true }])
      const shown = deferred<boolean>()
      computerNotices.show.mockReturnValueOnce(shown.promise)
      transport.mockRejectedValueOnce(new Error('down'))
      await session.boot()
      await vi.waitFor(() => expect(session.useSession.getState().status).toBe('offline'))
      now += 90_000
      timers.find((timer) => timer.delay === 90_000)!.callback()
      await vi.waitFor(() => expect(computerNotices.show).toHaveBeenCalled())
      const token = computerNotices.show.mock.calls[0]![3]
      const live = link()
      transport.mockResolvedValueOnce(live.connection)
      await session.connect(computer.key)
      await session.setOfflineRecovery(false)
      shown.resolve(true)
      await new Promise<void>((resolve) => setImmediate(resolve))
      // The card still went up; with recovery off it is taken down by its own token, not recovered.
      expect(computerNotices.show).toHaveBeenCalledTimes(1)
      expect(computerNotices.clear).toHaveBeenCalledWith(pairingOf(computer), token)
    } finally {
      clock.mockRestore()
    }
  })

  it.each([true, false])('does not let an earlier answer (accepted=%s) decide a newer segment of the same computer', async (accepted) => {
    let now = 4_500_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const timers: { callback: () => void; delay: number }[] = []
    native.later.mockImplementation((callback, delay) => { timers.push({ callback, delay }); return () => {} })
    try {
      vi.mocked(loadComputers).mockResolvedValueOnce([{ ...computer, offlineAlerts: true, offlineRecovery: true }])
      const shown = deferred<boolean>()
      computerNotices.show.mockReturnValueOnce(shown.promise)
      transport.mockRejectedValueOnce(new Error('down'))
      await session.boot()
      await vi.waitFor(() => expect(session.useSession.getState().status).toBe('offline'))
      now += 90_000
      timers.find((timer) => timer.delay === 90_000)!.callback()
      await vi.waitFor(() => expect(computerNotices.show).toHaveBeenCalledTimes(1))
      const token = computerNotices.show.mock.calls[0]![3]
      // The computer comes back, then drops again before the first answer arrives: that is a new
      // segment, and the old answer belongs to the one already over.
      const live = link()
      transport.mockResolvedValueOnce(live.connection)
      await session.connect(computer.key)
      live.ended.resolve('lost')
      await vi.waitFor(() => expect(session.useSession.getState().status).toBe('offline'))
      shown.resolve(accepted)
      await new Promise<void>((resolve) => setImmediate(resolve))
      if (accepted) {
        expect(computerNotices.clear).toHaveBeenCalledWith(pairingOf(computer), token)
      }
      expect(computerNotices.show).toHaveBeenCalledTimes(1)
      now += 90_000
      timers.filter((timer) => timer.delay === 90_000).at(-1)!.callback()
      await vi.waitFor(() => expect(computerNotices.show).toHaveBeenCalledTimes(2))
    } finally {
      clock.mockRestore()
    }
  })

  it('discards a pending answer when the computer is forgotten', async () => {
    let now = 4_700_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const timers: { callback: () => void; delay: number }[] = []
    native.later.mockImplementation((callback, delay) => { timers.push({ callback, delay }); return () => {} })
    try {
      vi.mocked(loadComputers).mockResolvedValueOnce([{ ...computer, offlineAlerts: true }])
      const shown = deferred<boolean>()
      computerNotices.show.mockReturnValueOnce(shown.promise)
      transport.mockRejectedValueOnce(new Error('down'))
      await session.boot()
      await vi.waitFor(() => expect(session.useSession.getState().status).toBe('offline'))
      now += 90_000
      timers.find((timer) => timer.delay === 90_000)!.callback()
      await vi.waitFor(() => expect(computerNotices.show).toHaveBeenCalledTimes(1))
      const token = computerNotices.show.mock.calls[0]![3]
      const forgetting = session.forget(computer.key)
      shown.resolve(true)
      await new Promise<void>((resolve) => setImmediate(resolve))
      await forgetting
      expect(computerNotices.clear).toHaveBeenCalledWith(pairingOf(computer), token)
      expect(session.useSession.getState().computers).toEqual([])
    } finally {
      clock.mockRestore()
    }
  })

  it('applies turning notices off before a slow save lands', async () => {
    let now = 5_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const timers: { callback: () => void; delay: number }[] = []
    native.later.mockImplementation((callback, delay) => { timers.push({ callback, delay }); return () => {} })
    const saved = deferred<void>()
    try {
      vi.mocked(loadComputers).mockResolvedValueOnce([{ ...computer, offlineAlerts: true }])
      transport.mockRejectedValueOnce(new Error('down'))
      await session.boot()
      await vi.waitFor(() => expect(session.useSession.getState().status).toBe('offline'))
      vi.mocked(saveComputers).mockImplementationOnce(() => saved.promise)
      const turningOff = session.setOfflineAlerts(false)
      await vi.waitFor(() => expect(saveComputers).toHaveBeenCalled())
      now += 90_000
      for (const timer of timers.filter((each) => each.delay === 90_000)) timer.callback()
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(computerNotices.show).not.toHaveBeenCalled()
      saved.resolve()
      await turningOff
      expect(session.useSession.getState().computers[0]?.offlineAlerts).toBe(false)
    } finally {
      clock.mockRestore()
    }
  })

  it('does not let an old network snapshot override the system callback', async () => {
    let now = 6_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const timers: { callback: () => void; delay: number }[] = []
    native.later.mockImplementation((callback, delay) => { timers.push({ callback, delay }); return () => {} })
    try {
      vi.mocked(loadComputers).mockResolvedValueOnce([{ ...computer, offlineAlerts: true }])
      const snapshot = deferred<boolean | null>()
      networkNow.mockReturnValueOnce(snapshot.promise)
      transport.mockRejectedValue(new Error('down'))
      await session.boot()
      await vi.waitFor(() => expect(session.useSession.getState().status).toBe('offline'))
      // The system says the phone itself has no network; the earlier snapshot then answers true.
      network.listener(false)
      snapshot.resolve(true)
      await new Promise<void>((resolve) => setImmediate(resolve))
      now += 90_000
      for (const timer of timers.filter((each) => each.delay === 90_000)) timer.callback()
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(computerNotices.show).not.toHaveBeenCalled()
    } finally {
      clock.mockRestore()
    }
  })

  it('leaves a valid recovery notification alone through a short drop with no new outage', async () => {
    let now = 7_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const timers: { callback: () => void; delay: number }[] = []
    native.later.mockImplementation((callback, delay) => { timers.push({ callback, delay }); return () => {} })
    try {
      vi.mocked(loadComputers).mockResolvedValueOnce([{ ...computer, offlineAlerts: true, offlineRecovery: true }])
      transport.mockRejectedValueOnce(new Error('down'))
      await session.boot()
      await vi.waitFor(() => expect(session.useSession.getState().status).toBe('offline'))
      now += 90_000
      timers.find((timer) => timer.delay === 90_000)!.callback()
      await vi.waitFor(() => expect(computerNotices.show).toHaveBeenCalledTimes(1))
      const recovering = deferred<boolean>()
      computerNotices.show.mockReturnValueOnce(recovering.promise)
      const first = link()
      transport.mockResolvedValueOnce(first.connection)
      await session.connect(computer.key)
      await vi.waitFor(() => expect(computerNotices.show).toHaveBeenCalledTimes(2))
      first.ended.resolve('lost')
      await vi.waitFor(() => expect(session.useSession.getState().status).toBe('offline'))
      const second = link()
      transport.mockResolvedValueOnce(second.connection)
      await session.connect(computer.key)
      expect(session.useSession.getState().status).toBe('online')
      recovering.resolve(true)
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(computerNotices.clear).not.toHaveBeenCalled()
    } finally {
      clock.mockRestore()
    }
  })

  it('shows the drop itself as last online in the computer list', async () => {
    let now = 9_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      await session.boot()
      session.useSession.setState({ computers: [computer] })
      const first = link()
      transport.mockResolvedValueOnce(first.connection)
      await session.connect(computer.key)
      now += 30 * 60_000
      first.ended.resolve('lost')
      await vi.waitFor(() => expect(session.useSession.getState().status).toBe('offline'))
      expect(session.useSession.getState().computers.find((each) => each.key === computer.key)?.lastOnlineAt).toBe(now)
    } finally {
      clock.mockRestore()
    }
  })

  it('keeps last-online throttling per computer', async () => {
    let now = 8_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      await session.boot()
      session.useSession.setState({ computers: [computer, other] })
      const first = link()
      transport.mockResolvedValueOnce(first.connection)
      await session.connect(computer.key)
      now += 10_000
      await session.recentProjects()
      expect(session.useSession.getState().computers.find((each) => each.key === computer.key)?.lastOnlineAt).toBe(now)

      const second = link()
      transport.mockResolvedValueOnce(second.connection)
      await session.connect(otherKey)
      now += 10_000
      await session.recentProjects()
      // A's write 10 seconds ago must not suppress B's first one.
      expect(session.useSession.getState().computers.find((each) => each.key === otherKey)?.lastOnlineAt).toBe(now)
    } finally {
      clock.mockRestore()
    }
  })

  it.each(['active', 'background', null])('restores saved background connection from boot when AppState is %s', async (initial) => {
    vi.mocked(loadComputers).mockResolvedValueOnce([computer])
    vi.mocked(loadSettings).mockResolvedValueOnce({ lock: false, backgroundConnection: true, conversationAlerts: false })
    app.currentState = initial
    const live = link()
    transport.mockResolvedValueOnce(live.connection)
    await session.boot()
    if (initial !== 'active') {
      expect(native.start).not.toHaveBeenCalled()
      expect(transport).not.toHaveBeenCalled()
      foreground('active')
    }
    await vi.waitFor(() => expect(session.useSession.getState().status).toBe('online'))
    expect(native.start).toHaveBeenCalledOnce()
    const owner = native.start.mock.calls[0]![0]
    native.event({ type: 'started', owner })
    foreground('background')
    expect(live.close).not.toHaveBeenCalled()
    expect(transport).toHaveBeenCalledOnce()
    await session.disconnect()
  })

  it.each(['active', 'background'])('starts the saved preference after first pairing from %s', async (appState) => {
    const { push } = await import('./navigation')
    await session.boot()
    await session.setBackgroundConnection(true)
    expect(native.start).not.toHaveBeenCalled()
    const pending = deferred<MobileConnection>()
    transport.mockReturnValueOnce(pending.promise)
    const route = { name: 'pair' } as const
    push(route)
    const pairing = session.pair(pairingCode, () => {}, route)
    if (appState === 'background') foreground('background')
    const paired = link()
    pending.resolve(paired.connection)
    expect(await pairing).toBeNull()
    if (appState === 'background') {
      expect(native.start).not.toHaveBeenCalled()
      expect(paired.close).toHaveBeenCalledOnce()
      transport.mockResolvedValueOnce(link().connection)
      foreground('active')
      await vi.waitFor(() => expect(session.useSession.getState().status).toBe('online'))
    }
    expect(native.start).toHaveBeenCalledOnce()
    expect(transport).toHaveBeenCalledTimes(appState === 'active' ? 1 : 2)
    await session.disconnect()
  })

  it.each(['back', 'leave'])('keeps A when the pairing page is dismissed by %s and B approves late', async (way) => {
    const { pop, push, reset, useNavigation } = await import('./navigation')
    const live = link()
    transport.mockResolvedValueOnce(live.connection)
    vi.mocked(loadComputers).mockResolvedValueOnce([computer])
    await session.boot()
    await vi.waitFor(() => expect(session.useSession.getState().status).toBe('online'))
    reset({ name: 'conversations' })
    await session.setBackgroundConnection(true)
    const owner = native.start.mock.calls[0]![0]
    native.event({ type: 'started', owner })

    const pending = deferred<MobileConnection>()
    transport.mockReturnValueOnce(pending.promise)
    const route = { name: 'pair' } as const
    push(route)
    const code = vi.fn()
    const first = session.pair(otherCode, code, route)
    const options = transport.mock.calls[1]![0]
    options.onPairingCode?.('123456')
    expect(code).toHaveBeenCalledWith('123456')
    expect(live.close).not.toHaveBeenCalled()
    expect(native.stop).not.toHaveBeenCalled()
    if (way === 'back') pop()
    else reset({ name: 'computers' })
    expect(options.signal?.aborted).toBe(true)
    options.onPairingCode?.('654321')
    expect(code).toHaveBeenCalledOnce()

    const next = deferred<MobileConnection>()
    transport.mockReturnValueOnce(next.promise)
    const nextRoute = { name: 'pair' } as const
    push(nextRoute)
    const unmount = new AbortController()
    const second = session.pair(otherCode, () => {}, nextRoute, unmount.signal)
    const late = link()
    pending.resolve(late.connection)
    expect(await first).not.toBeNull()
    expect(late.close).toHaveBeenCalledOnce()
    expect(useNavigation.getState().stack.at(-1)).toBe(nextRoute)
    expect(session.useSession.getState().computers.map((entry) => entry.key)).toEqual([computer.key])
    expect(session.useSession.getState()).toMatchObject({ current: computer.key, status: 'online', backgroundState: 'running' })
    expect(native.stop).not.toHaveBeenCalled()

    const approved = link()
    next.resolve(approved.connection)
    expect(await second).toBeNull()
    unmount.abort()
    expect(approved.close).not.toHaveBeenCalled()
    expect(live.close).toHaveBeenCalledOnce()
    expect(native.stop).toHaveBeenCalledExactlyOnceWith(owner)
    expect(native.start).toHaveBeenCalledTimes(2)
    expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'conversations' })
    expect(session.useSession.getState().computers.map((entry) => entry.key)).toEqual([otherKey, computer.key])
    await session.disconnect()
  })

  it('cancels a handshake and ignores later foreground events after manual disconnect', async () => {
    const { boot, connect, disconnect, useSession } = session
    await boot()
    useSession.setState({ computers: [computer] })
    const pending = deferred<MobileConnection>()
    transport.mockReturnValueOnce(pending.promise)
    const connecting = connect(computer.key)
    await vi.waitFor(() => expect(useSession.getState().status).toBe('connecting'))
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1))
    await disconnect()
    expect(transport.mock.calls[0]![0].signal?.aborted).toBe(true)
    const late = link()
    pending.resolve(late.connection)
    await connecting
    foreground('background')
    foreground('active')
    expect(late.close).toHaveBeenCalledOnce()
    expect(transport).toHaveBeenCalledTimes(1)
    expect(useSession.getState().status).toBe('disconnected')
  })

  it('reconnects on network recovery in the background and stops after disabling it', async () => {
    const { boot, connect, disconnect, setBackgroundConnection, useSession } = session
    await boot()
    useSession.setState({ computers: [computer] })
    transport.mockClear()
    const live = link()
    transport.mockResolvedValueOnce(live.connection)
    await connect(computer.key)
    await setBackgroundConnection(true)
    const events = native.event
    const owner = native.start.mock.calls.at(-1)![0]
    events({ type: 'started', owner })
    foreground('background')
    expect(live.close).not.toHaveBeenCalled()
    live.ended.resolve('lost')
    await vi.waitFor(() => expect(useSession.getState().status).toBe('offline'))
    const recovered = link()
    transport.mockResolvedValueOnce(recovered.connection)
    events({ type: 'network', owner })
    await vi.waitFor(() => expect(useSession.getState().status).toBe('online'))
    await setBackgroundConnection(false)
    expect(recovered.close).toHaveBeenCalledOnce()
    expect(native.stop).toHaveBeenCalled()
    events({ type: 'network', owner })
    expect(transport).toHaveBeenCalledTimes(2)
    expect(useSession.getState().status).toBe('offline')
    await disconnect()
  })

  it('routes cold and warm notification taps and tells of live changes by the shared rule', async () => {
    const { reset, useNavigation } = await import('./navigation')
    const { boot, setBackgroundConnection, setConversationAlerts, startNotificationRouting, unlock, useSession } = session
    await boot()
    useSession.setState({ computers: [computer] })
    const approval = { requestId: 'old', kind: 'approval' as const, tool: null, title: 'tool', decisions: [], open: 1 }
    const conversation: Conversation = {
      id: '21d98f36-e912-44ca-b990-bbac0f48895b', title: '', titleLocked: false, agent: 'claude', workspacePath: '/work',
      projectPaths: [], managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0,
      chat: { turn: 'awaiting', request: approval }
    }
    const target = { computer: computer.key, pairedAt: computer.pairedAt, conversation: conversation.id }
    const { connection, ended } = link()
    const call = vi.fn((method: string) => method === 'conversations.get' ? conversation : method === 'conversations.list' ? [conversation] : [])
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: call(method) }))
    })
    const changed = (value: Conversation) => rpc.receive(JSON.stringify({
      jsonrpc: '2.0', method: 'conversations.changed', params: { conversation: value }
    }))
    transport.mockResolvedValueOnce({ ...connection, ...rpc })
    reset({ name: 'conversations' })
    await setConversationAlerts(true)
    useSession.setState({ current: computer.key, status: 'offline', locked: true })
    notices.take.mockResolvedValueOnce(target)
    const stopRouting = startNotificationRouting()
    try {
      foreground('active')
      await vi.waitFor(() => expect(useSession.getState().status).toBe('online'))
      await setBackgroundConnection(true)
      const initialOwner = native.start.mock.calls.at(-1)![0]
      native.event({ owner: initialOwner, type: 'started' })
      foreground('background')
      expect(useSession.getState().backgroundState).toBe('running')
      changed(conversation)
      expect(notices.show).not.toHaveBeenCalled()
      const question = { ...conversation, chat: { turn: 'idle' as const, request: { ...approval, requestId: 'ask', kind: 'question' as const, async: true } } }
      changed(question)
      changed(question)
      changed({ ...conversation, chat: { turn: 'awaiting', request: { ...approval, requestId: 'new' } } })
      changed({ ...conversation, chat: { turn: 'idle' } })
      changed({ ...conversation, chat: { turn: 'idle' } })
      expect(notices.show.mock.calls).toEqual([[target, 'finishedAsking', ''], [target, 'waiting', ''], [target, 'finished', '']])
      expect(call).not.toHaveBeenCalledWith('conversations.get')
      foreground('active')
      unlock()
      await vi.waitFor(() => expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'chat', id: conversation.id }))

      reset({ name: 'conversations' })
      notices.take.mockResolvedValueOnce(target)
      notices.tap()
      await vi.waitFor(() => expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'chat', id: conversation.id }))

      await setConversationAlerts(false)
      changed({ ...conversation, chat: { turn: 'awaiting', request: { ...approval, requestId: 'disabled' } } })
      expect(notices.show).toHaveBeenCalledTimes(3)
      expect(notices.clear).toHaveBeenCalledWith(undefined, undefined)
      expect(useSession.getState().status).toBe('online')
      await setConversationAlerts(true)
      await setBackgroundConnection(true)
      const owner = native.start.mock.calls.at(-1)![0]
      native.event({ owner, type: 'started' })
      ended.resolve('revoked')
      await vi.waitFor(() => expect(useSession.getState().status).toBe('revoked'))
      expect(notices.clear).toHaveBeenLastCalledWith(computer.key, undefined)
      expect(native.stop).toHaveBeenLastCalledWith(owner)
    } finally {
      stopRouting()
    }
  })

  it('tells of live changes only after the list and outside the conversation on screen', async () => {
    const push = await import('./push')
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    await session.setConversationAlerts(true)
    const build: Conversation = {
      id: '21d98f36-e912-44ca-b990-bbac0f48895b', title: 'Fix the build', titleLocked: false, agent: 'codex', workspacePath: '/work',
      projectPaths: [], managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0,
      chat: { turn: 'awaiting', request: { requestId: 'offline', kind: 'approval', tool: null, title: 'tool', decisions: [], open: 1 } }
    }
    const docs: Conversation = { ...build, id: '19e0a16e-0da5-493a-98fb-2ac779bf0a04', title: 'Write docs', chat: { turn: 'running' } }
    const list = deferred<void>()
    let listId: number | undefined
    const reply = (id: number, result: unknown) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result }))
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      if (method === 'conversations.list') { listId = id; list.resolve() }
      else reply(id, [])
    })
    const changed = (conversation: Conversation, turn: 'idle' | 'running' | 'awaiting') => rpc.receive(JSON.stringify({
      jsonrpc: '2.0', method: 'conversations.changed',
      params: { conversation: { ...conversation, chat: turn === 'awaiting' ? build.chat : { turn } } }
    }))
    transport.mockResolvedValueOnce({ ...link().connection, ...rpc })
    const connecting = session.connect(computer.key)
    await list.promise
    // Before the list there is nothing live to compare with; the frame still wins over the list.
    changed(docs, 'idle')
    reply(listId!, [build, docs])
    await connecting
    expect(session.useSession.getState().conversations[docs.id]?.chat?.turn).toBe('idle')
    changed(docs, 'idle')
    changed(build, 'running')
    changed(build, 'idle')

    changed(docs, 'running')
    changed(docs, 'awaiting')
    push.showingConversation(docs.id)
    changed(docs, 'running')
    changed(docs, 'idle')
    push.showingConversation(null)
    changed(docs, 'awaiting')
    expect(notices.show.mock.calls.map(([target, alert, title]) => [target.conversation, alert, title]))
      .toEqual([[build.id, 'finished', 'Fix the build'], [docs.id, 'waiting', 'Write docs'], [docs.id, 'waiting', 'Write docs']])
    await session.disconnect()
  })

  it.each(['cold start', 'computer switch'])('leaves alerts to push only once the computer accepts the subscription after %s', async (entry) => {
    const subscription = { endpoint: 'https://push.invalid/test', p256dh: 'a'.repeat(87), auth: 'b'.repeat(22) }
    pushNative.distributor.mockReturnValue('test-distributor')
    pushNative.registration.mockReturnValue(subscription)
    vi.resetModules()
    app.listeners.clear()
    session = await import('./session')
    const { usePush } = await import('./push')
    await session.boot()
    const other = { ...computer, key: otherKey }
    session.useSession.setState({ computers: [computer, other] })
    await session.setConversationAlerts(true)

    const running: Conversation = {
      id: '21d98f36-e912-44ca-b990-bbac0f48895b', title: 'Codex reply', titleLocked: false, agent: 'codex', workspacePath: '/work',
      projectPaths: [], managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0,
      chat: { turn: 'running' }, lastTurn: null
    }
    function pushLink() {
      const pending: number[] = []
      const { connection } = link()
      connection.welcome.serverVersion = '0.22.2'
      connection.welcome.features.push('mobile-push')
      const rpc = createRpcClient((frame) => {
        const { id, method } = JSON.parse(frame)
        if (method === 'mobile.setPush') pending.push(id)
        else rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'conversations.list' ? [running] : [] }))
      })
      function pushReply(accepted: boolean) {
        const id = pending.shift()
        expect(id).toBeDefined()
        rpc.receive(JSON.stringify(accepted
          ? { jsonrpc: '2.0', id, result: { ok: true } }
          : { jsonrpc: '2.0', id, error: { code: -32603, message: 'registration refused' } }))
      }
      const finish = (id: string) => rpc.receive(JSON.stringify({
        jsonrpc: '2.0', method: 'conversations.changed',
        params: { conversation: { ...running, chat: { turn: 'idle' }, lastTurn: { stageId: 'stage', id, state: 'completed' } } }
      }))
      return { connection: { ...connection, ...rpc }, finish, pending, pushReply }
    }

    try {
      if (entry === 'computer switch') {
        const first = pushLink()
        transport.mockResolvedValueOnce(first.connection)
        await session.connect(computer.key)
        first.pushReply(true)
        await vi.waitFor(() => expect(usePush.getState().state.kind).toBe('on'))
      }

      const next = pushLink()
      transport.mockResolvedValueOnce(next.connection)
      await session.connect(other.key)
      expect(next.pending).toHaveLength(1)
      expect(session.useSession.getState().conversations[running.id]?.chat?.turn).toBe('running')
      // Until this computer accepts the subscription, the phone tells of the turn itself.
      next.finish('pending')
      next.finish('pending')
      expect(notices.show).toHaveBeenCalledTimes(1)

      next.pushReply(false)
      await vi.waitFor(() => expect(usePush.getState().state.kind).toBe('failed'))
      next.finish('rejected')
      expect(notices.show).toHaveBeenCalledTimes(2)

      const retry = session.pushTurnedOn()
      next.pushReply(true)
      await retry
      expect(usePush.getState().state).toEqual({ kind: 'on', computerKey: other.key })
      next.finish('accepted')
      expect(notices.show).toHaveBeenCalledTimes(2)

      pushNative.registration.mockReturnValue(null)
      pushNative.changed({ instance: other.key })
      next.finish('unregister-pending')
      expect(notices.show).toHaveBeenCalledTimes(3)
      next.pushReply(false)
      next.finish('unregister-rejected')
      expect(notices.show).toHaveBeenCalledTimes(4)
      pushNative.changed({ instance: other.key })
      next.pushReply(true)
      await new Promise((resolve) => setTimeout(resolve, 0))
      next.finish('unregister-confirmed')
      next.finish('unregister-confirmed')
      const target = { computer: other.key, pairedAt: other.pairedAt, conversation: running.id }
      expect(notices.show).toHaveBeenCalledTimes(5)
      expect(notices.show).toHaveBeenLastCalledWith(target, 'finished', running.title)

      pushNative.registration.mockReturnValue(subscription)
      pushNative.changed({ instance: other.key })
      next.finish('replacement-pending')
      expect(notices.show).toHaveBeenCalledTimes(6)
      next.pushReply(true)
      await vi.waitFor(() => expect(usePush.getState().state.kind).toBe('on'))
      next.finish('replacement-accepted')
      expect(notices.show).toHaveBeenCalledTimes(6)
    } finally {
      await session.disconnect()
    }
  })


  it.each([
    { server: true, nativeVersion: 2, expected: 2 },
    { server: false, nativeVersion: 2, expected: undefined },
    { server: true, nativeVersion: undefined, expected: undefined }
  ])('registers native failure and review support only when supported by both sides ($server, $nativeVersion)', async ({ server, nativeVersion, expected }) => {
    const endpoint = { endpoint: 'https://push.invalid/a', p256dh: 'a'.repeat(87), auth: 'b'.repeat(22) }
    pushNative.distributor.mockReturnValue('test-distributor')
    pushNative.registration.mockReturnValue(endpoint)
    pushNative.failurePayloadVersion.mockReturnValueOnce(nativeVersion)
    pushNative.supportsTaskReview.mockReturnValueOnce(nativeVersion === 2)
    const { connection } = link()
    connection.welcome.features.push('mobile-push')
    if (server) connection.welcome.features.push('mobile-push-failure-v2', 'mobile-push-task-review')
    const sent = vi.fn()
    const rpc = createRpcClient((frame) => {
      const { id, method, params } = JSON.parse(frame)
      sent(method, params)
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: { ok: true } }))
    })
    const { syncPush } = await import('./push')
    await syncPush({ ...connection, ...rpc }, computer, true, () => true)
    expect(sent).toHaveBeenCalledExactlyOnceWith('mobile.setPush', {
      subscription: expected === undefined ? endpoint : { ...endpoint, failurePayloadVersion: expected, taskReviewPairedAt: computer.pairedAt }
    })
  })

  it.each(['turned off', 'unregistered', 'failed', 'replacement', 'out of order', 're-paired'])('discards an obsolete push reply after %s', async (change) => {
    const first = { endpoint: 'https://push.invalid/a', p256dh: 'a'.repeat(87), auth: 'b'.repeat(22) }
    const second = { ...first, endpoint: 'https://push.invalid/b' }
    pushNative.distributor.mockReturnValue('test-distributor')
    pushNative.registration.mockReturnValue(first)
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const { usePush } = await import('./push')
    const pending: { id: number; subscription: unknown; receive: (frame: string) => void }[] = []
    function pushLink() {
      const { connection } = link()
      connection.welcome.features.push('mobile-push')
      const rpc = createRpcClient((frame) => {
        const { id, method, params } = JSON.parse(frame)
        if (method === 'mobile.setPush') pending.push({ id, subscription: params.subscription, receive: rpc.receive })
        else rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'mobile.pushKey' ? { key: computer.key } : [] }))
      })
      return { ...connection, ...rpc }
    }
    function reply(index: number, accepted = true) {
      const { id, receive } = pending[index]!
      receive(JSON.stringify(accepted ? { jsonrpc: '2.0', id, result: { ok: true } }
        : { jsonrpc: '2.0', id, error: { code: -32603, message: 'registration refused' } }))
    }
    const { push } = await import('./navigation')
    transport.mockResolvedValueOnce(pushLink())
    try {
      await session.connect(computer.key)
      expect(pending[0]?.subscription).toEqual(first)
      const expected = change === 'turned off' ? 'off' : change === 'failed' || change === 'out of order' ? 'failed' : 'pending'
      switch (change) {
        case 'turned off': {
          const stopping = session.pushTurnedOff()
          expect(pending[1]?.subscription).toBeNull()
          reply(1)
          await stopping
          break
        }
        case 'unregistered':
          pushNative.registration.mockReturnValue(null)
          pushNative.changed({ instance: computer.key })
          break
        case 'failed':
          pushNative.registration.mockReturnValue({ failed: 'ACTION_REQUIRED' })
          pushNative.changed({ instance: computer.key })
          break
        case 'replacement':
        case 'out of order':
          pushNative.registration.mockReturnValue(second)
          pushNative.changed({ instance: computer.key })
          expect(pending[1]?.subscription).toEqual(second)
          if (change === 'out of order') reply(1, false)
          break
        case 're-paired': {
          pushNative.registration.mockReturnValue(second)
          transport.mockResolvedValueOnce(pushLink())
          const route = { name: 'pair' } as const
          push(route)
          expect(await session.pair(pairingCode, () => {}, route)).toBeNull()
          expect(pending[1]?.subscription).toEqual(second)
          expect(session.useSession.getState().computers.find((entry) => entry.key === computer.key)?.pairedAt).not.toBe(computer.pairedAt)
          break
        }
      }
      reply(0)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(usePush.getState().state.kind).toBe(expected)
      if (change === 'unregistered') {
        expect(pending[1]?.subscription).toBeNull()
        reply(1)
      }
      if (change === 'replacement' || change === 're-paired') {
        reply(1)
        await vi.waitFor(() => expect(usePush.getState().state).toEqual({ kind: 'on', computerKey: computer.key }))
      }
    } finally {
      await session.disconnect()
    }
  })

  it.each(['first connection', 'reconnect', 'task change', 'task list rejection', 'task change then disconnect', 'ownership in frame before disconnect', 'disconnect before ownership', 'legacy reassignment'])('keeps both observed rounds until task ownership is known after %s', async (entry) => {
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    await session.setConversationAlerts(true)
    const ordinaryTask = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const teamTask = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const running: Conversation = {
      id: '21d98f36-e912-44ca-b990-bbac0f48895b', title: 'Ordinary', titleLocked: false, agent: 'codex', workspacePath: '/work',
      projectPaths: [], managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0, taskId: ordinaryTask,
      chat: { turn: 'running' }, lastTurn: null
    }
    const team: Conversation = { ...running, id: '19e0a16e-0da5-493a-98fb-2ac779bf0a04', taskId: teamTask, title: 'Coordination' }
    const row = { title: '', details: '', status: 'pending', repos: [], dependsOn: [], agent: 'codex', createdAt: 0, updatedAt: 0 }
    const teamRow = { ...row, id: teamTask, squadId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }
    const taskRows = [{ ...row, id: ordinaryTask, status: 'running', squadId: null }, teamRow]
    if (entry === 'reconnect') {
      const first = link()
      first.call.mockImplementation(async (method?: string) => method === 'tasks.list' ? [{ id: teamTask }] : [])
      transport.mockResolvedValueOnce(first.connection)
      await session.connect(computer.key)
      first.ended.resolve('lost')
      await vi.waitFor(() => expect(session.useSession.getState().status).toBe('offline'))
    }
    const tasksRequested = deferred<number>()
    const { connection, ended } = link()
    const result = (id: number, value: unknown) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: value }))
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      if (method === 'tasks.list') tasksRequested.resolve(id)
      else result(id, method === 'conversations.list' ? [running, team] : [])
    })
    const finish = (conversation: Conversation, turn = 'turn', ordinaryTask?: boolean) => rpc.receive(JSON.stringify({
      jsonrpc: '2.0', method: 'conversations.changed',
      params: { ordinaryTask, conversation: { ...conversation, chat: { turn: 'idle' }, lastTurn: { stageId: 'stage', id: turn, state: 'completed' } } }
    }))
    transport.mockResolvedValueOnce({ ...connection, ...rpc })
    try {
      const connecting = session.connect(computer.key)
      const taskListId = await tasksRequested.promise
      finish(team)
      finish(running)
      finish(running, 'second-turn')
      finish(running, 'second-turn')
      expect(notices.show).not.toHaveBeenCalled()
      if (entry.endsWith('before disconnect') || entry === 'disconnect before ownership') {
        if (entry === 'ownership in frame before disconnect') {
          finish(team, 'known-team', false)
          finish(running, 'known-ordinary', true)
        }
        ended.resolve('lost')
        await vi.waitFor(() => expect(session.useSession.getState().status).toBe('offline'))
        result(taskListId, taskRows)
        await connecting
        const next = link()
        next.call.mockImplementation(async (method) => method === 'tasks.list' ? taskRows : [])
        transport.mockResolvedValueOnce(next.connection)
        await session.connect(computer.key)
        expect(notices.show).toHaveBeenCalledTimes(entry === 'ownership in frame before disconnect' ? 1 : 0)
        return
      }
      const changeTask = (task: { id: string; status: string; squadId: string | null }) => rpc.receive(JSON.stringify({
        jsonrpc: '2.0', method: 'tasks.changed', params: { task }
      }))
      if (entry === 'legacy reassignment') {
        changeTask({ ...teamRow, squadId: null })
        expect(notices.show).not.toHaveBeenCalled()
        result(taskListId, taskRows)
        await connecting
        expect(notices.show).toHaveBeenCalledTimes(2)
        return
      }
      if (entry === 'task list rejection') {
        rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: taskListId, error: { code: -32603, message: 'list rejected' } }))
        await connecting
      }
      if (entry.startsWith('task')) {
        changeTask(teamRow)
        changeTask(taskRows[0]!)
        expect(notices.show).toHaveBeenCalledTimes(2)
        finish(running, 'third-turn')
        expect(notices.show).toHaveBeenCalledTimes(3)
        if (entry === 'task change then disconnect') {
          ended.resolve('lost')
          await vi.waitFor(() => expect(session.useSession.getState().status).toBe('offline'))
          result(taskListId, taskRows)
          await connecting
          expect(notices.show).toHaveBeenCalledTimes(3)
        } else if (entry !== 'task list rejection') {
          result(taskListId, [])
          await connecting
          finish(running, 'fourth-turn')
          expect(notices.show).toHaveBeenCalledTimes(4)
        }
      } else {
        result(taskListId, taskRows)
        await connecting
        expect(notices.show).toHaveBeenCalledTimes(2)
      }
      for (const call of notices.show.mock.calls) expect(call).toEqual([
        { computer: computer.key, pairedAt: computer.pairedAt, conversation: running.id }, 'finished', running.title
      ])
    } finally {
      await session.disconnect()
    }
  })

  it.each(['replies', 'times out'])('closes only the forgotten link when push unregister %s during a pending save', async (outcome) => {
    const { reset, useNavigation } = await import('./navigation')
    const pairingOf = ({ key, pairedAt }: typeof computer) => `${key}:${pairedAt}`
const other = { ...computer, key: otherKey, name: 'Other' }
    const chat: Conversation = {
      id: '21d98f36-e912-44ca-b990-bbac0f48895b', title: '', titleLocked: false, agent: 'claude', workspacePath: '/work',
      projectPaths: [], managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0
    }
    const target = { computer: computer.key, pairedAt: computer.pairedAt, conversation: chat.id }
    const staleTap = deferred<NotificationTarget>()
    const unregister = deferred<unknown>()
    const saved = deferred<void>()
    const forgetSettled = vi.fn()
    const pushKey = deferred<{ key: string }>()
    const oldLookup = deferred<Conversation>()
    const methods = vi.fn()
    const makeLink = (supportsPush: boolean) => {
      const live = link()
      if (supportsPush) live.connection.welcome.features.push('mobile-push')
      const rpc = createRpcClient(async (frame) => {
        const { id, method, params } = JSON.parse(frame)
        methods(method, params)
        const result = method === 'mobile.setPush' ? await unregister.promise
          : method === 'mobile.pushKey' ? await pushKey.promise
            : method === 'conversations.get' ? (supportsPush ? await oldLookup.promise : chat)
              : method === 'conversations.list' ? [{ ...chat, chat: { turn: 'running' } }] : []
        rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result }))
      })
      const finished = () => rpc.receive(JSON.stringify({
        jsonrpc: '2.0', method: 'conversations.changed', params: { conversation: { ...chat, chat: { turn: 'idle' } } }
      }))
      return { connection: { ...live.connection, ...rpc }, close: live.close, finished }
    }
    const oldLink = makeLink(true)
    const otherLink = makeLink(false)
    pushNative.distributor.mockReturnValue('test-distributor')
    transport.mockResolvedValueOnce(oldLink.connection).mockResolvedValueOnce(otherLink.connection)
    vi.mocked(loadComputers).mockResolvedValueOnce([computer, other])
    vi.mocked(loadSettings).mockResolvedValueOnce({ lock: false, backgroundConnection: false, conversationAlerts: true })
    await session.boot()
    reset({ name: 'conversations' })
    const stopRouting = session.startNotificationRouting()
    try {
      await vi.waitFor(() => expect(methods).toHaveBeenCalledWith('mobile.pushKey', {}))
      notices.take.mockResolvedValueOnce(target)
      notices.tap()
      await vi.waitFor(() => expect(methods).toHaveBeenCalledWith('conversations.get', { id: chat.id }))
      methods.mockClear()
      notices.take.mockReturnValueOnce(staleTap.promise)
      notices.tap()
      vi.mocked(saveComputers).mockImplementationOnce(() => saved.promise)
      const forgetting = session.forget(computer.key)
      void forgetting.then(forgetSettled, forgetSettled)
      expect(methods).toHaveBeenCalledWith('mobile.setPush', { subscription: null })
      expect(oldLink.close).not.toHaveBeenCalled()
      expect(pushNative.unregister).toHaveBeenCalledExactlyOnceWith(computer.key)
      expect(notices.clear).toHaveBeenCalledWith(computer.key, undefined)
      oldLink.finished()
      expect(notices.show).not.toHaveBeenCalled()
      expect(session.openComputer(computer.key)).toBe(false)
      notices.take.mockResolvedValueOnce(target)
      notices.tap()
      await Promise.resolve()
      expect(methods).not.toHaveBeenCalledWith('conversations.get', { id: chat.id })

      await session.connect(otherKey)
      expect(saveComputers).toHaveBeenLastCalledWith([other])
      pushKey.resolve({ key: 'late-key' })
      // The list snapshot is the 'before' the finish alert compares against.
      await vi.waitFor(() => expect(session.useSession.getState().conversations[chat.id]?.chat?.turn).toBe('running'))
      otherLink.finished()
      const otherTarget = { ...target, computer: otherKey }
      expect(notices.show).toHaveBeenCalledExactlyOnceWith(otherTarget, 'finished', '')
      notices.take.mockResolvedValueOnce(otherTarget)
      notices.tap()
      await vi.waitFor(() => expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'chat', id: chat.id }))
      reset({ name: 'conversations' })
      oldLookup.resolve(chat)
      if (outcome === 'replies') unregister.resolve({ ok: true })
      else {
        const deadline = native.later.mock.calls.find(([, delay]) => delay === 10_000)
        expect(deadline).toBeDefined()
        deadline?.[0]()
      }
      await vi.waitFor(() => expect(oldLink.close).toHaveBeenCalledOnce())
      expect(otherLink.close).not.toHaveBeenCalled()
      expect(forgetSettled).not.toHaveBeenCalled()
      saved.resolve()
      await forgetting
      staleTap.resolve(target)
      await Promise.resolve()
      expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'conversations' })
      expect(session.useSession.getState()).toMatchObject({ current: otherKey, status: 'online', computers: [{ key: otherKey }] })
      expect(otherLink.close).not.toHaveBeenCalled()
      expect(pushNative.register).not.toHaveBeenCalled()
      expect(oldLink.close).toHaveBeenCalledOnce()
    } finally {
      saved.resolve()
      unregister.resolve({ ok: true })
      pushKey.resolve({ key: 'late-key' })
      oldLookup.resolve(chat)
      staleTap.resolve(target)
      stopRouting()
      await session.disconnect()
    }
  })

  it('does not notify for review snapshots and opens a delivered task only after unlock', async () => {
    const { reset, useNavigation } = await import('./navigation')
    const id = '19e0a16e-0da5-493a-98fb-2ac779bf0a04'
    const task = { id, title: 'Delivered', details: '', status: 'review', repos: [], dependsOn: [], agent: 'codex', createdAt: 0, updatedAt: 0 }
    const request = vi.fn()
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      request(method)
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'tasks.list' ? [task] : [] }))
    })
    const event = (method: string, params: object) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', method, params }))
    const delivery = { id: '21d98f36-e912-44ca-b990-bbac0f48895b', taskId: id }
    vi.mocked(loadComputers).mockResolvedValueOnce([computer])
    vi.mocked(loadSettings).mockResolvedValueOnce({ lock: true, backgroundConnection: false, conversationAlerts: true })
    transport.mockResolvedValueOnce({ ...link().connection, ...rpc })
    const stopRouting = session.startNotificationRouting()
    try {
      await session.boot()
      await vi.waitFor(() => expect(session.useSession.getState().tasks[id]?.status).toBe('review'))
      expect(notices.showTaskReview).not.toHaveBeenCalled()
      event('tasks.changed', { task })
      expect(notices.showTaskReview).not.toHaveBeenCalled()
      event('tasks.reviewReady', delivery)
      expect(notices.showTaskReview).toHaveBeenCalledExactlyOnceWith({ computer: computer.key, pairedAt: computer.pairedAt, task: id, pushed: false }, delivery.id)
      const lookupCount = request.mock.calls.filter(([method]) => method === 'tasks.list').length
      reset({ name: 'conversations' })
      notices.take.mockResolvedValueOnce({ computer: computer.key, pairedAt: 0, task: id, pushed: false })
      notices.tap()
      expect(useNavigation.getState().stack.at(-1)?.name).toBe('conversations')
      notices.take.mockResolvedValueOnce({ computer: computer.key, pairedAt: computer.pairedAt, task: id, pushed: false })
      notices.tap()
      await Promise.resolve()
      expect(request.mock.calls.filter(([method]) => method === 'tasks.list')).toHaveLength(lookupCount)
      session.unlock()
      await vi.waitFor(() => expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'task', id }))
      expect(session.useSession.getState().welcome?.access).toBe('view')

      await session.setConversationAlerts(false)
      pushNative.distributor.mockReturnValue('ntfy')
      pushNative.registration.mockReturnValue({ endpoint: 'https://example.invalid/up', p256dh: 'a'.repeat(87), auth: 'b'.repeat(22) })
      reset({ name: 'conversations' })
      notices.take.mockResolvedValueOnce({ computer: computer.key, pairedAt: computer.pairedAt, task: id, pushed: true })
      notices.tap()
      await vi.waitFor(() => expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'task', id }))
      event('tasks.changed', { task: { ...task, status: 'done' } })
      expect(notices.showTaskReview).toHaveBeenCalledOnce()
    } finally {
      stopRouting()
      await session.disconnect()
    }
  })

  it.each(['unregistered before tap', 'failed before tap', 'failed before unlock', 'turned off before unlock', 'forgotten before unlock', 'old pairing', 'task unavailable'] as const)(
    'routes a delivered review according to current pairing and access when %s', async (change) => {
      const { reset, useNavigation } = await import('./navigation')
      const { usePush } = await import('./push')
      const id = '19e0a16e-0da5-493a-98fb-2ac779bf0a04'
      const task = { id, title: 'Delivered', details: '', status: 'review', repos: [], dependsOn: [], agent: 'codex', createdAt: 0, updatedAt: 0 }
      const target = { computer: computer.key, pairedAt: computer.pairedAt, task: id, pushed: true }
      const delivery = { id: '21d98f36-e912-44ca-b990-bbac0f48895b', taskId: id }
      const lookups: string[] = []
      let available = true
      const rpc = createRpcClient((frame) => {
        const { id, method } = JSON.parse(frame)
        lookups.push(method)
        const result = method === 'tasks.list' && available ? [task] : method === 'mobile.setPush' ? { ok: true } : []
        rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result }))
      })
      vi.mocked(loadComputers).mockResolvedValueOnce([computer])
      vi.mocked(loadSettings).mockResolvedValueOnce({ lock: true, backgroundConnection: false, conversationAlerts: true })
      pushNative.distributor.mockReturnValue('ntfy')
      pushNative.registration.mockReturnValue({ endpoint: 'https://example.invalid/up', p256dh: 'a'.repeat(87), auth: 'b'.repeat(22) })
      const live = { ...link().connection, ...rpc }
      live.welcome.features.push('mobile-push')
      transport.mockResolvedValueOnce(live)
      await session.boot()
      await vi.waitFor(() => expect(session.useSession.getState().tasks[id]?.status).toBe('review'))
      expect(usePush.getState().state.kind).toBe('on')
      // The native test covers this local display attempt being deduplicated after push.
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'tasks.reviewReady', params: delivery }))
      expect(notices.showTaskReview).toHaveBeenCalledExactlyOnceWith({ ...target, pushed: false }, delivery.id)

      const failed = { failed: 'ACTION_REQUIRED' }
      if (change === 'unregistered before tap' || change === 'failed before tap') {
        pushNative.registration.mockReturnValue(change === 'unregistered before tap' ? null : failed)
        pushNative.changed({ instance: computer.key })
        expect(usePush.getState().state.kind).not.toBe('on')
      }
      if (change === 'task unavailable') available = false
      const taskLookups = () => lookups.filter((method) => method === 'tasks.list').length
      const before = taskLookups()
      reset({ name: 'conversations' })
      notices.take.mockResolvedValueOnce(change === 'old pairing' ? { ...target, pairedAt: 0 } : target)
      const stopRouting = session.startNotificationRouting()
      try {
        await Promise.resolve()
        expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'conversations' })
        expect(taskLookups()).toBe(before)
        if (change === 'failed before unlock') {
          pushNative.registration.mockReturnValue(failed)
          pushNative.changed({ instance: computer.key })
          expect(usePush.getState().state.kind).toBe('failed')
        }
        if (change === 'turned off before unlock') {
          pushNative.stop.mockImplementationOnce(() => {
            pushNative.distributor.mockReturnValue(null)
            pushNative.registration.mockReturnValue(null)
          })
          await session.pushTurnedOff()
        }
        if (change === 'forgotten before unlock') await session.forget(computer.key)
        session.unlock()
        if (change === 'old pairing' || change === 'turned off before unlock' || change === 'forgotten before unlock') {
          await Promise.resolve()
          expect(taskLookups()).toBe(before)
          expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'conversations' })
        } else if (change === 'task unavailable') {
          await vi.waitFor(() => expect(taskLookups()).toBe(before + 1))
          expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'conversations' })
        } else {
          await vi.waitFor(() => expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'task', id }))
          expect(taskLookups()).toBe(before + 1)
          expect(session.useSession.getState().welcome?.access).toBe('view')
          reset({ name: 'conversations' })
          notices.tap()
          await Promise.resolve()
          expect(taskLookups()).toBe(before + 1)
          expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'conversations' })
        }
      } finally {
        stopRouting()
        await session.disconnect()
      }
    }
  )

  it('uses live failure events for the paired leader, including during initial sync or in the background', async () => {
    const { reset, useNavigation } = await import('./navigation')
    const leaderId = '21d98f36-e912-44ca-b990-bbac0f48895b'
    const workId = '19e0a16e-0da5-493a-98fb-2ac779bf0a04'
    const leader: Conversation = {
      id: leaderId, title: 'Leader', titleLocked: false, agent: 'codex', workspacePath: '/work',
      projectPaths: [], managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0,
      chat: { turn: 'idle' }, lastTurn: { stageId: 'stage', id: 'old-turn', state: 'failed' }
    }
    const listing = deferred<void>()
    const requested = vi.fn()
    const rpc = createRpcClient((frame) => {
      const { id, method, params } = JSON.parse(frame)
      requested(method, params)
      const reply = (result: unknown) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result }))
      if (method === 'conversations.list') void listing.promise.then(() => reply([leader]))
      else reply(method === 'conversations.get' ? leader : [])
    })
    const notifyFailure = (id: string, kind: 'member' | 'turn') => rpc.receive(JSON.stringify({
      jsonrpc: '2.0', method: 'conversations.workFailed', params: { id, conversationId: leaderId, kind }
    }))
    const target = { computer: computer.key, pairedAt: computer.pairedAt, conversation: leaderId }
    vi.mocked(loadComputers).mockResolvedValueOnce([computer])
    vi.mocked(loadSettings).mockResolvedValueOnce({ lock: false, backgroundConnection: true, conversationAlerts: true })
    transport.mockResolvedValueOnce({ ...link().connection, ...rpc })
    const stopRouting = session.startNotificationRouting()
    try {
      reset({ name: 'conversations' })
      void session.boot()
      await vi.waitFor(() => expect(requested).toHaveBeenCalledWith('conversations.list', expect.anything()))
      await vi.waitFor(() => expect(native.start).toHaveBeenCalled())
      native.event({ type: 'started', owner: native.start.mock.calls.at(-1)![0] })
      foreground('background')
      notifyFailure(workId, 'member')
      expect(notices.showFailure).toHaveBeenCalledExactlyOnceWith(target, { id: workId, conversationId: leaderId, kind: 'member' })
      listing.resolve()
      await vi.waitFor(() => expect(session.useSession.getState().conversations[leaderId]).toBeDefined())
      expect(notices.showFailure).toHaveBeenCalledOnce()
      expect(notices.show).not.toHaveBeenCalled()

      foreground('active')
      notices.take.mockResolvedValueOnce(target)
      notices.tap()
      await vi.waitFor(() => expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'chat', id: leaderId }))
      const { showingConversation } = await import('./push')
      showingConversation(leaderId)
      notifyFailure('a'.repeat(64), 'turn')
      expect(notices.showFailure).toHaveBeenCalledOnce()

      reset({ name: 'conversations' })
      showingConversation(null)
      await session.setConversationAlerts(false)
      notifyFailure('b'.repeat(64), 'turn')
      expect(notices.showFailure).toHaveBeenCalledOnce()
    } finally {
      listing.resolve()
      stopRouting()
      await session.disconnect()
    }
  })

  it.each(['agent', 'provider'] as const)('opens a %s quota change on a view-only phone with conversation alerts off', async (kind) => {
    const { reset, useNavigation } = await import('./navigation')
    const target = kind === 'agent' ? { kind, agent: 'codex', account: 'work' } : { kind, id: 'site' }
    const key = kind === 'agent' ? 'codex/work' : 'provider/site'
    const alert = { id: '21d98f36-e912-44ca-b990-bbac0f48895b', target, subject: 'Work',
      window: kind === 'agent' ? 'weekly' : 'balance', model: null, level: 'low', resetsAt: null }
    const usage = { agent: 'codex', account: 'work', status: 'ok', windows: [{ kind: 'weekly', model: null, usedPercent: 90, windowMinutes: 10080, resetsAt: null }],
      error: null, plan: null, updatedAt: 1 }
    const provider = { id: 'site', name: 'Work', preset: 'custom', models: [{ id: 'm', label: null, contextWindow: null, maxOutput: null, efforts: [] }],
      anthropic: null, openai: { responsesUrl: 'https://site.example/v1', chatUrl: null }, defaultModel: 'm', smallModel: 'm', agents: ['codex'],
      hasKey: true, revision: 1, createdAt: 1, updatedAt: 1, newApiThreshold: 100 }
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'modelProviders.list' ? [provider] : method === 'usage.list' ? [usage] : [] }))
    })
    const live = { ...link().connection, ...rpc }
    live.welcome.features.push('quota-alerts')
    pushNative.quotaEnabled.mockReturnValue(true)
    transport.mockResolvedValueOnce(live)
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    await session.connect(computer.key)
    const stop = session.startNotificationRouting()
    try {
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'quota.alert', params: alert }))
      expect(pushNative.showQuota).toHaveBeenCalledExactlyOnceWith(computer.key, computer.pairedAt, key, alert.id, 'Work', expect.any(String), expect.any(String))
      reset({ name: 'conversations' })
      notices.take.mockResolvedValueOnce({ computer: computer.key, pairedAt: computer.pairedAt, quota: key, pushed: true })
      notices.tap()
      await vi.waitFor(() => expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'quota', target: key }))
      pushNative.quotaEnabled.mockReturnValue(false)
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'quota.alert', params: alert }))
      expect(pushNative.showQuota).toHaveBeenCalledTimes(1)
    } finally {
      stop()
      await session.disconnect()
    }
  })

  it('syncs the computer\'s default permission mode on refresh and live updates, skipping older computers', async () => {
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      const result = method === 'mobile.chatDefaults' ? { defaultPermissionMode: 'plan' } : []
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })
    const base = link()
    const connection: MobileConnection = {
      ...base.connection,
      ...rpc,
      welcome: { ...base.connection.welcome, features: ['default-permission-mode'] }
    }
    vi.mocked(loadComputers).mockResolvedValueOnce([computer])
    transport.mockResolvedValueOnce(connection)

    await session.boot()
    await vi.waitFor(() => expect(session.useSession.getState().defaultPermissionMode).toBe('plan'))

    rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'mobile.chatDefaultsChanged', params: { defaultPermissionMode: 'bypass' } }))
    expect(session.useSession.getState().defaultPermissionMode).toBe('bypass')

    await session.disconnect()

    // An older computer without the feature never receives mobile.chatDefaults and resets to null.
    const legacy = link()
    const called: string[] = []
    legacy.call.mockImplementation(async (method?: string) => {
      if (method) called.push(method)
      return []
    })
    transport.mockResolvedValueOnce(legacy.connection)
    await session.connect(computer.key)
    await vi.waitFor(() => expect(session.useSession.getState().status).toBe('online'))
    expect(called).not.toContain('mobile.chatDefaults')
    expect(session.useSession.getState().defaultPermissionMode).toBeNull()
    await session.disconnect()
  })

  it('waits for the new default on reconnect and keeps a live change ahead of the snapshot', async () => {
    const first = link()
    first.connection.welcome.features.push('default-permission-mode')
    first.call.mockImplementation(async (method) => method === 'mobile.chatDefaults' ? { defaultPermissionMode: 'bypass' } : [])
    vi.mocked(loadComputers).mockResolvedValueOnce([computer])
    transport.mockResolvedValueOnce(first.connection)
    await session.boot()
    await vi.waitFor(() => expect(session.useSession.getState().defaultPermissionMode).toBe('bypass'))
    await session.disconnect()

    const next = link()
    next.connection.welcome.features.push('default-permission-mode')
    const snapshot = deferred<{ defaultPermissionMode: ChatPermissionMode }>()
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      const reply = (result: unknown) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result }))
      if (method === 'mobile.chatDefaults') void snapshot.promise.then(reply)
      else reply([])
    })
    const request = vi.spyOn(rpc, 'call')
    transport.mockResolvedValueOnce({ ...next.connection, ...rpc })
    const reconnect = session.connect(computer.key)
    try {
      await vi.waitFor(() => expect(request).toHaveBeenCalledWith('mobile.chatDefaults', {}))
      expect(session.useSession.getState()).toMatchObject({ status: 'online', defaultPermissionMode: undefined })
      expect(await session.startConversation({ agent: 'codex', projectPaths: ['/project'], worktree: false, text: 'first', images: [], permissionMode: 'bypass' })).toBeNull()
      expect(request).not.toHaveBeenCalledWith('conversations.create', expect.anything())

      rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'mobile.chatDefaultsChanged', params: { defaultPermissionMode: 'readOnly' } }))
      snapshot.resolve({ defaultPermissionMode: 'ask' })
      await reconnect
      expect(session.useSession.getState().defaultPermissionMode).toBe('readOnly')
    } finally {
      snapshot.resolve({ defaultPermissionMode: 'ask' })
      await session.disconnect()
      await reconnect
    }
  })

  it('syncs project colors on refresh and live updates, and resets on older computers or switch', async () => {
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      const result = method === 'mobile.chatDefaults'
        ? { defaultPermissionMode: null, projectColors: { '/work/antumi/': 'purple' } }
        : []
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })
    const base = link()
    const connection: MobileConnection = {
      ...base.connection,
      ...rpc,
      welcome: { ...base.connection.welcome, features: ['default-permission-mode', 'project-colors'] }
    }
    vi.mocked(loadComputers).mockResolvedValueOnce([computer])
    transport.mockResolvedValueOnce(connection)

    await session.boot()
    await vi.waitFor(() => expect(session.useSession.getState().projectColors).toEqual({ '/work/antumi': 'purple' }))

    rpc.receive(JSON.stringify({
      jsonrpc: '2.0',
      method: 'mobile.chatDefaultsChanged',
      params: { defaultPermissionMode: null, projectColors: { '/work/antumi': 'teal' } }
    }))
    expect(session.useSession.getState().projectColors).toEqual({ '/work/antumi': 'teal' })

    // Restoring default color on desktop removes the entry on the phone too.
    rpc.receive(JSON.stringify({
      jsonrpc: '2.0',
      method: 'mobile.chatDefaultsChanged',
      params: { defaultPermissionMode: null, projectColors: {} }
    }))
    expect(session.useSession.getState().projectColors).toEqual({})

    rpc.receive(JSON.stringify({
      jsonrpc: '2.0',
      method: 'mobile.chatDefaultsChanged',
      params: { defaultPermissionMode: null, projectColors: { '/work/antumi': 'pink' } }
    }))
    expect(session.useSession.getState().projectColors).toEqual({ '/work/antumi': 'pink' })

    // Switching to another computer drops the previous computer's colors and loads the new one's.
    const other = { ...computer, key: otherKey, name: 'Other' }
    session.useSession.setState({ computers: [computer, other] })
    const secondRpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      const result = method === 'mobile.chatDefaults'
        ? { defaultPermissionMode: null, projectColors: { '/srv/beta': 'green' } }
        : []
      secondRpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })
    const secondBase = link()
    transport.mockResolvedValueOnce({
      ...secondBase.connection,
      ...secondRpc,
      welcome: { ...secondBase.connection.welcome, features: ['default-permission-mode', 'project-colors'] }
    })
    await session.connect(other.key)
    await vi.waitFor(() => expect(session.useSession.getState().projectColors).toEqual({ '/srv/beta': 'green' }))
    await session.disconnect()

    // An older computer without project-colors clears any previously synced overrides.
    const legacy = link()
    legacy.call.mockResolvedValue([])
    transport.mockResolvedValueOnce(legacy.connection)
    await session.connect(computer.key)
    await vi.waitFor(() => expect(session.useSession.getState().status).toBe('online'))
    expect(session.useSession.getState().projectColors).toEqual({})
    await session.disconnect()
  })

  it('reports the active backend when listing ready agents', async () => {
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const phone = link()
    const check = { tool: 'antigravity', status: 'ok', signedIn: true, runtime: { active: 'agy-cli', available: ['agy-cli', 'managed-acp'] } }
    phone.call.mockImplementation(async (method) => method === 'system.environment' ? { checks: [check] } : [])
    transport.mockResolvedValueOnce(phone.connection)
    await session.connect(computer.key)
    try {
      expect(await session.readyAgents()).toEqual([{ agent: 'antigravity', backend: 'agy-cli' }])
    } finally {
      await session.disconnect()
    }
  })

  it('omits agents disabled on the computer and follows live toggles, older computers and switches', async () => {
    const environment = {
      checks: [
        { tool: 'claude', status: 'ok', signedIn: true, version: '1.0.0', path: '/usr/local/bin/claude' },
        { tool: 'codex', status: 'ok', signedIn: true, version: '1.0.0', path: '/usr/local/bin/codex' },
        { tool: 'gemini', status: 'ok', signedIn: true, version: '1.0.0', path: '/usr/local/bin/gemini' }
      ],
      searchPath: ['/usr/local/bin'],
      checkedAt: 1
    }
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      const result = method === 'mobile.chatDefaults'
        ? { defaultPermissionMode: null, disabledAgents: ['codex', 'gemini'] }
        : method === 'system.environment'
          ? environment
          : []
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })
    const base = link()
    transport.mockResolvedValueOnce({
      ...base.connection,
      ...rpc,
      welcome: { ...base.connection.welcome, features: ['default-permission-mode', 'mobile-disabled-agents'] }
    })
    vi.mocked(loadComputers).mockResolvedValueOnce([computer])

    await session.boot()
    await vi.waitFor(() => expect(session.useSession.getState().disabledAgents).toEqual(['codex', 'gemini']))
    expect(await session.readyAgents()).toEqual([{ agent: 'claude', backend: null }])

    rpc.receive(JSON.stringify({
      jsonrpc: '2.0',
      method: 'mobile.chatDefaultsChanged',
      params: { defaultPermissionMode: null, disabledAgents: ['claude'] }
    }))
    expect(session.useSession.getState().disabledAgents).toEqual(['claude'])
    expect(await session.readyAgents()).toEqual([
      { agent: 'codex', backend: null },
      { agent: 'gemini', backend: null }
    ])

    // Switching to an older computer without mobile-disabled-agents clears the previous computer's toggles.
    const other = { ...computer, key: otherKey, name: 'Other' }
    session.useSession.setState({ computers: [computer, other] })
    const legacy = link()
    legacy.call.mockImplementation(async (method) => method === 'system.environment' ? environment : [])
    transport.mockResolvedValueOnce(legacy.connection)
    await session.connect(other.key)
    try {
      await vi.waitFor(() => expect(session.useSession.getState().status).toBe('online'))
      expect(session.useSession.getState().disabledAgents).toEqual([])
      expect(await session.readyAgents()).toEqual([
        { agent: 'claude', backend: null },
        { agent: 'codex', backend: null },
        { agent: 'gemini', backend: null }
      ])
    } finally {
      await session.disconnect()
    }
  })

  it('loads disabled agents before listing ready agents when chatDefaults has not settled yet', async () => {
    const environment = {
      checks: [
        { tool: 'claude', status: 'ok', signedIn: true, version: '1.0.0', path: '/usr/local/bin/claude' },
        { tool: 'codex', status: 'ok', signedIn: true, version: '1.0.0', path: '/usr/local/bin/codex' }
      ],
      searchPath: ['/usr/local/bin'],
      checkedAt: 1
    }
    const defaults = deferred<{ defaultPermissionMode: null; disabledAgents: ['codex'] }>()
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      const reply = (result: unknown) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result }))
      if (method === 'mobile.chatDefaults') void defaults.promise.then(reply)
      else if (method === 'system.environment') reply(environment)
      else reply([])
    })
    const base = link()
    transport.mockResolvedValueOnce({
      ...base.connection,
      ...rpc,
      welcome: { ...base.connection.welcome, features: ['default-permission-mode', 'mobile-disabled-agents'] }
    })
    vi.mocked(loadComputers).mockResolvedValueOnce([computer])

    const booting = session.boot()
    try {
      await vi.waitFor(() => expect(session.useSession.getState()).toMatchObject({ status: 'online', disabledAgents: undefined }))
      const listing = session.readyAgents()
      defaults.resolve({ defaultPermissionMode: null, disabledAgents: ['codex'] })
      expect(await listing).toEqual([{ agent: 'claude', backend: null }])
      await booting
    } finally {
      defaults.resolve({ defaultPermissionMode: null, disabledAgents: ['codex'] })
      await session.disconnect()
      await booting
    }
  })

  it('restores drafts per paired computer on restart and switch, and drops them when unpairing', async () => {
    const now = Date.now()
    const savedByComputer = new Map<string, StoredDrafts>([
      [computer.key, { 'c-a': { text: 'computer A draft', images: [{ id: 'img-a', width: 20, height: 20 }], updatedAt: now } }],
      [other.key, { 'c-b': { text: 'computer B draft', images: [], updatedAt: now } }]
    ])
    vi.mocked(loadComputers).mockResolvedValueOnce([computer, other])
    vi.mocked(readDrafts).mockImplementation(async (key) => savedByComputer.get(key) ?? {})
    vi.mocked(writeDrafts).mockImplementation(async (key, drafts) => {
      savedByComputer.set(key, { ...drafts })
    })
    transport.mockResolvedValueOnce(link().connection).mockResolvedValueOnce(link().connection)

    await session.boot()
    await vi.waitFor(() => expect(session.useSession.getState().drafts['c-a']).toEqual({
      text: 'computer A draft',
      images: [{ id: 'img-a', width: 20, height: 20 }]
    }))
    expect(session.useSession.getState().drafts['c-b']).toBeUndefined()

    // Edit computer A's draft (debounced), then switch immediately to computer B: A flushes before B loads.
    session.setDraftText('c-a', 'computer A edited')
    await session.connect(other.key)
    await vi.waitFor(() => expect(session.useSession.getState().drafts['c-b']).toEqual({
      text: 'computer B draft',
      images: []
    }))
    expect(session.useSession.getState().drafts['c-a']).toBeUndefined()
    expect(savedByComputer.get(computer.key)?.['c-a']?.text).toBe('computer A edited')

    // Unpairing computer B drops its persisted drafts cleanly without affecting computer A.
    await session.forget(other.key)
    expect(dropDrafts).toHaveBeenCalledWith(other.key)
    expect(dropDrafts).not.toHaveBeenCalledWith(computer.key)
    await session.disconnect()
  })

  it('does not overwrite persisted drafts when backgrounding before restore finishes, and merges edits/clears on restore', async () => {
    const now = Date.now()
    const savedByComputer = new Map<string, StoredDrafts>([
      [computer.key, {
        'c-edit': { text: 'disk edit target', images: [], updatedAt: now },
        'c-clear': { text: 'disk clear target', images: [], updatedAt: now },
        'c-keep': { text: 'disk untouched', images: [], updatedAt: now }
      }]
    ])
    const readingDrafts = deferred<StoredDrafts>()
    const readingCache = deferred<Awaited<ReturnType<typeof readCache>>>()
    vi.mocked(loadComputers).mockResolvedValueOnce([computer])
    vi.mocked(readCache).mockReturnValueOnce(readingCache.promise)
    vi.mocked(readDrafts).mockReturnValueOnce(readingDrafts.promise)
    vi.mocked(writeDrafts).mockImplementation(async (key, drafts) => {
      if (Object.keys(drafts).length === 0) savedByComputer.delete(key)
      else savedByComputer.set(key, { ...drafts })
    })
    transport.mockResolvedValueOnce(link().connection)

    const booting = session.boot()
    await vi.waitFor(() => expect(session.useSession.getState().current).toBe(computer.key))

    // Backgrounding during cold start before readDrafts finishes must not wipe disk drafts.
    foreground('background')
    await Promise.resolve()
    expect(writeDrafts).not.toHaveBeenCalled()
    expect(savedByComputer.get(computer.key)).toHaveProperty('c-keep')

    // Editing one draft and clearing another before restore finishes must also wait for restore.
    foreground('active')
    session.setDraftText('c-edit', 'user edited early')
    session.setDraft('c-clear', () => session.EMPTY_DRAFT)
    foreground('background')
    await Promise.resolve()
    expect(writeDrafts).not.toHaveBeenCalled()

    // Once disk drafts arrive, untouched drafts merge in and the complete snapshot flushes.
    readingDrafts.resolve(savedByComputer.get(computer.key)!)
    await vi.waitFor(() => expect(writeDrafts).toHaveBeenCalledTimes(1))
    expect(session.useSession.getState().drafts).toEqual({
      'c-edit': { text: 'user edited early', images: [] },
      'c-keep': { text: 'disk untouched', images: [] }
    })
    expect(Object.keys(savedByComputer.get(computer.key) ?? {}).sort()).toEqual(['c-edit', 'c-keep'])
    expect(savedByComputer.get(computer.key)?.['c-edit']?.text).toBe('user edited early')
    expect(savedByComputer.get(computer.key)?.['c-keep']?.text).toBe('disk untouched')

    readingCache.resolve({ conversations: [], chats: {} })
    await booting
    await session.disconnect()
  })

  it('preserves pending draft edits and clears across a computer switch during restore', async () => {
    const now = Date.now()
    let stored: StoredDrafts = {
      edit: { text: 'before edit', images: [], updatedAt: now },
      clear: { text: 'before clear', images: [], updatedAt: now },
      keep: { text: 'untouched', images: [], updatedAt: now }
    }
    const restoring = deferred<StoredDrafts>()
    vi.mocked(loadComputers).mockResolvedValueOnce([computer, other])
    vi.mocked(readDrafts).mockImplementation(async (key) => key === computer.key ? stored : {})
    vi.mocked(readDrafts).mockReturnValueOnce(restoring.promise)
    vi.mocked(writeDrafts).mockImplementation(async (key, drafts) => {
      if (key === computer.key) stored = { ...drafts }
    })
    transport.mockResolvedValueOnce(link().connection)
      .mockResolvedValueOnce(link().connection)
      .mockResolvedValueOnce(link().connection)

    await session.boot()
    await vi.waitFor(() => expect(readDrafts).toHaveBeenCalledWith(computer.key))
    session.setDraftText('edit', 'new edit')
    session.setDraft('clear', () => session.EMPTY_DRAFT)
    await session.connect(other.key)
    expect(session.useSession.getState().drafts).toEqual({})

    const returning = session.connect(computer.key)
    restoring.resolve(stored)
    await returning
    expect(session.useSession.getState().drafts).toEqual({
      edit: { text: 'new edit', images: [] },
      keep: { text: 'untouched', images: [] }
    })
    expect(stored.keep?.updatedAt).toBe(now)
    expect(stored.clear).toBeUndefined()
  })

  it('queues draft deletion behind suspended writes on unpair and revocation so the file cannot be recreated', async () => {
    const files = new Map<string, StoredDrafts>()
    const firstWriteGate = deferred<void>()
    let suspendedOnce = false
    vi.mocked(writeDrafts).mockImplementation(async (key, drafts) => {
      if (!suspendedOnce) {
        suspendedOnce = true
        await firstWriteGate.promise
      }
      if (Object.keys(drafts).length === 0) files.delete(key)
      else files.set(key, { ...drafts })
    })
    vi.mocked(dropDrafts).mockImplementation((key) => {
      files.delete(key)
    })

    // 1. Unpair while a draft write is in flight.
    vi.mocked(loadComputers).mockResolvedValueOnce([computer, other])
    const firstLink = link()
    const secondLink = link()
    transport.mockResolvedValueOnce(firstLink.connection).mockResolvedValueOnce(secondLink.connection)
    await session.boot()
    await vi.waitFor(() => expect(session.useSession.getState().status).toBe('online'))

    session.setDraft('c-1', () => ({ text: 'in flight', images: [{ id: 'img', width: 10, height: 10 }] }))
    await vi.waitFor(() => expect(writeDrafts).toHaveBeenCalledTimes(1))

    const unpairing = session.forget(computer.key)
    // Releasing the suspended write must still end with no persisted drafts file.
    firstWriteGate.resolve()
    await unpairing
    expect(files.has(computer.key)).toBe(false)
    expect(dropDrafts).toHaveBeenCalledWith(computer.key)

    // 2. Revocation while one write is suspended and a second write is queued behind it.
    const revokeWriteGate = deferred<void>()
    let revokeSuspended = false
    vi.mocked(writeDrafts).mockImplementation(async (key, drafts) => {
      if (!revokeSuspended) {
        revokeSuspended = true
        await revokeWriteGate.promise
      }
      if (Object.keys(drafts).length === 0) files.delete(key)
      else files.set(key, { ...drafts })
    })
    vi.mocked(writeDrafts).mockClear()
    vi.mocked(dropDrafts).mockClear()

    await session.connect(other.key)
    await vi.waitFor(() => expect(session.useSession.getState().status).toBe('online'))

    session.setDraft('c-2', () => ({ text: 'write one', images: [{ id: 'img-1', width: 10, height: 10 }] }))
    await vi.waitFor(() => expect(writeDrafts).toHaveBeenCalledTimes(1))
    session.setDraft('c-2', () => ({ text: 'write two queued', images: [{ id: 'img-2', width: 10, height: 10 }] }))

    secondLink.ended.resolve('revoked')
    await vi.waitFor(() => expect(session.useSession.getState().status).toBe('revoked'))
    revokeWriteGate.resolve()
    await vi.waitFor(() => expect(dropDrafts).toHaveBeenCalledWith(other.key))
    expect(writeDrafts).toHaveBeenCalledTimes(1)
    expect(files.has(other.key)).toBe(false)

    await session.disconnect()
  })

  it('opens ntfy and local notification taps through the App entry point', async () => {
    const { reset, useNavigation } = await import('./navigation')
    const localId = '21d98f36-e912-44ca-b990-bbac0f48895b'
    const coldId = '19e0a16e-0da5-493a-98fb-2ac779bf0a04'
    const warmId = '7504e048-33ca-4672-8c77-75ad298eec6c'
    const chat: Conversation = {
      id: localId, title: '', titleLocked: false, agent: 'claude', workspacePath: '/work',
      projectPaths: [], managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0
    }
    const chatLink = (id: string, key = computer.key) => encodeChatLink({ computer: key, conversation: id })
    const removeUrl = vi.fn()
    let openUrl: ((event: { url: string }) => void) | undefined
    const cleanups: (() => void)[] = []
    const mocks = {
      'expo-status-bar': 'StatusBar', 'react-native-safe-area-context': 'SafeAreaProvider',
      'react-native-keyboard-controller': 'KeyboardProvider', 'lucide-react-native': 'Fingerprint',
      './components/quota': 'QuotaScreen', './components/ui': 'Button', './components/apk-update-sheet': 'ApkUpdateSheet', './screens/ChatScreen': 'ChatScreen',
      './native-navigation': 'NativeNavigator',
      './screens/ComputersScreen': 'ComputersScreen', './screens/ConversationsScreen': 'ConversationsScreen',
      './screens/DelegationsScreen': 'DelegationsScreen', './screens/HandoffScreen': 'HandoffScreen', './screens/NewConversationScreen': 'NewConversationScreen',
      './screens/PairScreen': 'PairScreen', './screens/RoutineScreen': 'RoutineScreen', './screens/SettingsScreen': 'SettingsScreen',
      './screens/NewTaskScreen': 'NewTaskScreen', './screens/TaskScreen': 'TaskScreen', './screens/TasksScreen': 'TasksScreen',
      './screens/SshScreen': 'SshScreen', './screens/SshPairScreen': 'SshPairScreen', './screens/SshKeysScreen': 'SshKeysScreen',
      'expo-local-authentication': 'authenticateAsync', './status-bar': 'restoreStatusBar', './updates': 'checkDaily'
    }
    for (const [path, name] of Object.entries(mocks)) vi.doMock(path, () => ({ [name]: () => null }))
    vi.doMock('./theme', () => ({ useTheme: () => ({}) }))
    vi.doMock('react', () => ({
      useEffect(effect: () => () => void) { cleanups.push(effect()) }
    }))
    vi.doMock('./session', () => ({
      ...session,
      useSession: Object.assign(() => false, { getState: session.useSession.getState })
    }))
    vi.doMock('react-native', () => ({
      AppState: app, BackHandler: { addEventListener: () => ({ remove() {} }) },
      Linking: {
        getInitialURL: async () => chatLink(coldId),
        addEventListener: (_event: string, listener: typeof openUrl) => {
          openUrl = listener
          return { remove: removeUrl }
        }
      },
      StyleSheet: { create: (styles: unknown) => styles }, Text: 'Text', View: 'View'
    }))
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'conversations.get' ? chat : [] }))
    })
    vi.mocked(loadComputers).mockResolvedValueOnce([computer])
    vi.mocked(loadSettings).mockResolvedValueOnce({ lock: false, backgroundConnection: false, conversationAlerts: true })
    transport.mockResolvedValueOnce({ ...link().connection, ...rpc })
    const currentRoute = () => useNavigation.getState().stack.at(-1)
    try {
      const { App } = await import('./App')
      App()
      await vi.waitFor(() => expect(currentRoute()).toEqual({ name: 'chat', id: coldId }))
      openUrl?.({ url: chatLink(warmId) })
      expect(currentRoute()).toEqual({ name: 'chat', id: warmId })
      openUrl?.({ url: chatLink(coldId, otherKey) })
      expect(currentRoute()).toEqual({ name: 'chat', id: warmId })
      reset({ name: 'conversations' })
      notices.take.mockResolvedValueOnce({ computer: computer.key, pairedAt: computer.pairedAt, conversation: localId })
      notices.tap()
      await vi.waitFor(() => expect(currentRoute()).toEqual({ name: 'chat', id: localId }))
    } finally {
      cleanups.forEach((cleanup) => cleanup())
      for (const path of [...Object.keys(mocks), './theme', 'react', './session', 'react-native']) vi.doUnmock(path)
      await session.disconnect()
    }
    expect(removeUrl).toHaveBeenCalledOnce()
  })
})
