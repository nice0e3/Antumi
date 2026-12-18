import { afterEach, expect, it, vi } from 'vitest'
import { createRpcClient, Squad, SquadRun, Task, type Conversation } from '@antumi/protocol'
import { useCore } from './core-store'
import { desktopPetHandlesPermissions, startNotifications } from './notifications'
import { usePreferences } from './preferences'

afterEach(() => vi.unstubAllGlobals())

it('sends the live failure through the system notification bridge once and honors focus and preference', () => {
  const notify = vi.fn(async () => {})
  const focused = vi.fn(() => false)
  vi.stubGlobal('window', { antumi: { notify, setBadge: vi.fn(async () => {}), onNotificationClick: vi.fn() } })
  vi.stubGlobal('document', { hasFocus: focused })
  startNotifications()
  usePreferences.setState({ notifications: true })
  const rpc = createRpcClient(() => {})
  rpc.on('conversations.workFailed', (workFailure) => useCore.setState({ workFailure }))
  const conversationId = '21d98f36-e912-44ca-b990-bbac0f48895b'
  const event = (id: string) => rpc.receive(JSON.stringify({
    jsonrpc: '2.0', method: 'conversations.workFailed', params: { id, conversationId, kind: 'member', reason: 'model-unavailable' }
  }))
  event('a'.repeat(64))
  event('a'.repeat(64))
  focused.mockReturnValue(true)
  event('b'.repeat(64))
  focused.mockReturnValue(false)
  event('b'.repeat(64))
  usePreferences.setState({ notifications: false })
  event('c'.repeat(64))
  expect(notify).toHaveBeenCalledExactlyOnceWith({
    title: 'Antumi', body: expect.stringMatching(/团队成员工作失败 · 模型服务不可用|team member’s work failed · Model service unavailable/), target: { kind: 'conversation', id: conversationId }
  })
})

it('opens what a notification from another backend left, once core answers', async () => {
  vi.resetModules()
  const takePendingOpen = vi.fn(async () => ({ kind: 'task', id: 't' }))
  vi.stubGlobal('window', { antumi: { notify: vi.fn(async () => {}), setBadge: vi.fn(async () => {}), onNotificationClick: vi.fn(), takePendingOpen } })
  vi.stubGlobal('document', { hasFocus: () => true })
  const { useCore: freshCore } = await import('./core-store')
  const { startNotifications: freshStart } = await import('./notifications')
  const pendingTask = Task.parse({ id: 't', title: '被通知的任务', details: '', status: 'running', repos: [], dependsOn: [], agent: 'claude', createdAt: 1, updatedAt: 1 })
  freshCore.setState({ ...freshCore.getInitialState(), connection: 'connecting', tasks: { t: pendingTask } }, true)
  freshStart()
  freshCore.setState({ connection: 'connected' })
  await vi.waitFor(() => expect(freshCore.getState().selectedId).toBe('t'))
  expect(takePendingOpen).toHaveBeenCalledOnce()
})

it('lets the desktop pet replace request popups only with its active permission bubble', () => {
  vi.stubGlobal('window', { antumi: { desktopPetSync: vi.fn() } })
  const before = usePreferences.getState()
  usePreferences.setState({ petMode: 'desktop', petShowPermissionBubble: true, petDnd: false, island: 'requests' })
  expect(desktopPetHandlesPermissions()).toBe(true)
  for (const patch of [{ petDnd: true }, { petShowPermissionBubble: false }, { petMode: 'off' as const }, { petMode: 'in-app' as const }, { island: 'always' as const }, { island: 'off' as const }]) {
    usePreferences.setState({ petMode: 'desktop', petShowPermissionBubble: true, petDnd: false, island: 'requests', ...patch })
    expect(desktopPetHandlesPermissions()).toBe(false)
  }
  usePreferences.setState(before, true)
})

it('suppresses duplicate request popups and preserves the DND fallback', () => {
  const requestPopup = vi.fn(async () => {})
  vi.stubGlobal('window', { antumi: { desktopPetSync: vi.fn(async () => {}), requestPopup } })
  vi.stubGlobal('document', { hasFocus: () => false })
  const beforePreferences = usePreferences.getState()
  const conversation: Conversation = { id: 'pending', title: 'Pending', titleLocked: false, agent: 'claude', sessionId: 's', workspacePath: '/w', projectPaths: [], managedWorkspace: true, createdAt: 1, updatedAt: 1, chat: { turn: 'idle' } }
  usePreferences.setState({ petMode: 'desktop', petShowPermissionBubble: true, petDnd: false, island: 'requests' })
  useCore.setState({ conversations: { pending: conversation } })
  startNotifications()
  useCore.setState({ conversations: { pending: { ...conversation, chat: { turn: 'awaiting' } } } })
  expect(requestPopup).not.toHaveBeenCalled()
  useCore.setState({ conversations: { pending: conversation } })
  usePreferences.setState({ petDnd: true })
  useCore.setState({ conversations: { pending: { ...conversation, chat: { turn: 'awaiting' } } } })
  expect(requestPopup).toHaveBeenCalledExactlyOnceWith(true)
  usePreferences.setState(beforePreferences, true)
})

it('routes squad member blocking requests to the request popup when enabled and falls back to system notifications when unavailable', async () => {
  vi.resetModules()
  const { useCore: freshCore } = await import('./core-store')
  const { startNotifications: freshStart } = await import('./notifications')
  const { usePreferences: freshPreferences } = await import('./preferences')
  const uuid = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
  const squad = Squad.parse({
    id: uuid(1), name: '研发团队', leaderId: uuid(2), archivedAt: null, createdAt: 0, updatedAt: 0,
    members: [
      { id: uuid(2), name: '队长', agent: 'claude', capability: 'readOnly' },
      { id: uuid(3), name: '后端开发', agent: 'codex', capability: 'develop' }
    ]
  })
  const memberId = uuid(11)
  const runId = uuid(20)
  const squadTask = Task.parse({ id: 'squad-task', title: '重构认证', details: '', status: 'running', repos: [], dependsOn: [], agent: 'claude', squadId: squad.id, conversationId: uuid(10), createdAt: 0, updatedAt: 0 })
  const squadRun = SquadRun.parse({
    id: runId, taskId: squadTask.id, squad, leaderConversationId: uuid(10), state: 'running', permissionMode: 'ask', allowBypass: false, summary: null, createdAt: 0, updatedAt: 0,
    works: [{ id: uuid(30), memberId: uuid(3), conversationId: memberId, instruction: '实现', capability: 'develop', state: 'running', result: null, error: null, delivered: false, createdAt: 0, updatedAt: 0 }]
  })
  const runningMember: Conversation = {
    id: memberId, title: '后端开发', titleLocked: true, agent: 'codex', sessionId: 's', workspacePath: '/w', projectPaths: [], managedWorkspace: true,
    createdAt: 1, updatedAt: 1, squadRunId: runId, chat: { turn: 'running' }
  }
  const approval = { requestId: 'req-1', kind: 'approval' as const, tool: 'Bash', title: 'pnpm test', decisions: ['allow' as const, 'deny' as const], open: 1 }
  const asyncQuestion = { requestId: 'req-2', kind: 'question' as const, tool: null, title: '异步提问', decisions: [], open: 1, async: true }

  const notify = vi.fn(async () => {})
  const requestPopup = vi.fn(async () => {})
  const setBadge = vi.fn(async () => {})
  vi.stubGlobal('window', { antumi: { notify, setBadge, onNotificationClick: vi.fn(), requestPopup, requestPopupMode: vi.fn(async () => {}), requestPopupAttention: vi.fn() } })
  vi.stubGlobal('document', { hasFocus: () => false })

  freshPreferences.setState({ notifications: true, island: 'requests', petMode: 'off' })
  freshCore.setState({ ...freshCore.getInitialState(), tasks: { [squadTask.id]: squadTask }, squadRuns: { [runId]: squadRun }, conversations: { [memberId]: runningMember } }, true)
  freshStart()

  // With request popup enabled: opens popup and suppresses duplicate waiting system notification.
  freshCore.setState((state) => ({ conversations: { ...state.conversations, [memberId]: { ...runningMember, chat: { turn: 'awaiting', request: approval } } } }))
  expect(requestPopup).toHaveBeenCalledExactlyOnceWith(true)
  expect(notify).not.toHaveBeenCalled()

  // Async question after a turn ends does not open the blocking request popup.
  freshCore.setState((state) => ({ conversations: { ...state.conversations, [memberId]: { ...runningMember, chat: { turn: 'idle', request: asyncQuestion } } } }))
  expect(requestPopup).toHaveBeenCalledTimes(1)

  // With request popup turned off: preserves background system notification pointing directly to the member conversation.
  freshCore.setState((state) => ({ conversations: { ...state.conversations, [memberId]: runningMember } }))
  freshPreferences.setState({ island: 'off' })
  freshCore.setState((state) => ({ conversations: { ...state.conversations, [memberId]: { ...runningMember, chat: { turn: 'awaiting', request: { ...approval, requestId: 'req-3' } } } } }))
  expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    title: '研发团队',
    target: { kind: 'conversation', id: memberId }
  }))
})
