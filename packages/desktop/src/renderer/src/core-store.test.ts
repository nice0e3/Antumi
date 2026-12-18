import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentProfile, Discussion, DiscussionPreset, Squad, SquadRun, Task, createRpcClient, type Conversation, type RpcConnection } from '@antumi/protocol'
import { actionableItems } from './attention'
import {
  conversationDraftKey, reusableAgentAccount, reusableAgentProfile, openAttentionItem, openConversationDraft, selectConversation, selectTask, openOverview, openGit, setGitLocation, setGitMaximized, toggleGitPanel, toggleFilesPanel, setFilesMaximized, toggleBrowserPanel, filesContext, setOverviewFilter, setOverviewScroll, setOverviewView, setRoutinesOpen,
  openPluginPage, leavePluginPage, receivePlugins, refreshAttentionSummaries, setInboxOpen, setTaskStarting, openChatWhileStarting, setSchedulesOpen, setSettingsOpen, setWorktreesOpen, useCore,
  clearInspectorFile, closeConversationDraft, closeSaveDiscussionPreset, installAgentCli, openConversationTarget, openDiscussionDraft, openDiscussionDraftPreset, openDiscussionPresets, openSaveDiscussionPreset, switchDraftMode, showConversationChanges, showInspectorFile, showTaskChanges, selectSquad, selectDiscussion
} from './core-store'
import { conversationSurface } from './components/chat-surface'
import { PluginInfo } from '@antumi/protocol'
import { PanelContext } from '../../shared/panel-window'
import { panelContext } from './panel-window-context'

const task = Task.parse({ id: 'task', title: 'Review me', details: '', status: 'review', conversationId: 'chat', repos: [], dependsOn: [], agent: 'claude', createdAt: 0, updatedAt: 0 })
const chat: Conversation = {
  id: 'chat', title: 'Chat', titleLocked: false, agent: 'claude', workspacePath: '/project',
  projectPaths: [], managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0,
  taskId: task.id, chat: { turn: 'awaiting' }
}

beforeEach(() => useCore.setState(useCore.getInitialState(), true))

it('opens an investigation link in its repair task once ownership changes', () => {
  const id = '00000000-0000-4000-8000-000000000001'
  const repair = { ...task, sourceInvestigationConversationId: id, conversationId: null }
  const investigation = { ...chat, id, taskId: null, autoInvestigationId: id }
  useCore.setState({ tasks: { [task.id]: repair }, conversations: { [id]: investigation } })
  selectConversation(id)
  expect(useCore.getState()).toMatchObject({ section: 'conversations', selectedConversationId: id })
  useCore.setState({
    tasks: { [task.id]: { ...repair, conversationId: id } },
    conversations: { [id]: { ...investigation, taskId: task.id } }
  })
  selectConversation(id)
  expect(useCore.getState()).toMatchObject({ section: 'tasks', selectedId: task.id, view: 'chat' })
})

describe('Git panel', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps the current content visible and its checkout while navigating', () => {
    useCore.setState({ tasks: { [task.id]: task }, conversations: { chat }, worktreesOpen: true })
    openGit('/repo/worktree')
    expect(useCore.getState()).toMatchObject({ gitPanelOpen: true, gitMaximized: false, worktreesOpen: true, utilityPanelOrder: ['git'], gitLocation: { project: '/repo/worktree', workspace: '/repo/worktree' } })
    setGitLocation('/repo', '/repo/other')
    selectConversation(chat.id)
    expect(useCore.getState()).toMatchObject({ gitPanelOpen: true, selectedConversationId: chat.id })
    expect(filesContext(useCore.getState()).scope?.conversationId).toBe(chat.id)
    openOverview()
    expect(useCore.getState()).toMatchObject({ gitPanelOpen: false, overviewOpen: true, utilityPanelOrder: [] })
    openGit()
    expect(useCore.getState()).toMatchObject({ gitPanelOpen: true, gitLocation: { project: '/repo', workspace: '/repo/other' } })
  })

  it('shares the dock, stacking limit and maximize controls with other tools', () => {
    toggleFilesPanel()
    setFilesMaximized(true)
    openGit()
    expect(useCore.getState()).toMatchObject({ utilityPanelOrder: ['files', 'git'], filesMaximized: false, gitMaximized: false })
    setGitMaximized(true)
    expect(useCore.getState().gitMaximized).toBe(true)
    toggleBrowserPanel()
    expect(useCore.getState()).toMatchObject({ utilityPanelOrder: ['git', 'browser'], filesPanelOpen: false, gitMaximized: false })
    setGitMaximized(true)
    toggleGitPanel()
    expect(useCore.getState()).toMatchObject({ gitPanelOpen: false, gitMaximized: false, browserPanelOpen: true })
  })

  it('focuses the detached window on an exact checkout instead of opening a second panel', () => {
    const focus = vi.fn().mockResolvedValue(undefined)
    const send = vi.fn()
    const close = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('window', { antumi: { focusPanelWindow: focus, sendPanelCommand: send, closePanelWindow: close } })
    useCore.setState({ panelWindows: ['git'] })
    openGit('/repo/other')
    expect(focus).toHaveBeenCalledWith('git')
    expect(send).toHaveBeenCalledWith('git', { type: 'show-git', location: { project: '/repo/other', workspace: '/repo/other' } })
    expect(useCore.getState().gitPanelOpen).toBe(false)
    toggleGitPanel()
    expect(close).toHaveBeenCalledWith('git')
  })
})

describe('side panels while navigating', () => {
  it.each([
    { page: 'overview', navigate: () => openOverview() },
    { page: 'routines', navigate: () => setRoutinesOpen(true) },
    { page: 'schedules', navigate: () => setSchedulesOpen(true) },
    { page: 'settings', navigate: () => setSettingsOpen(true) },
    { page: 'inbox', navigate: () => setInboxOpen(true) },
    { page: 'worktrees', navigate: () => setWorktreesOpen(true) },
    { page: 'agents', navigate: () => selectSquad(null) },
    { page: 'task board', navigate: () => selectTask(null) },
    { page: 'task detail', navigate: () => selectTask(task.id, 'detail') },
    { page: 'empty conversation', navigate: () => selectConversation(null) }
  ])('closes the dock and its maximized state when opening $page', ({ navigate }) => {
    useCore.setState({ tasks: { [task.id]: task }, conversations: { chat } })
    selectConversation(chat.id)
    toggleBrowserPanel()
    toggleFilesPanel()
    setFilesMaximized(true)
    navigate()
    expect(useCore.getState()).toMatchObject({
      browserPanelOpen: false, terminalPanelOpen: false, portsPanelOpen: false, filesPanelOpen: false, gitPanelOpen: false,
      browserMaximized: false, terminalMaximized: false, portsMaximized: false, filesMaximized: false, gitMaximized: false,
      inspectorOpen: false, conversationInspectorOpen: false, utilityPanelOrder: []
    })
    selectConversation(chat.id)
    expect(useCore.getState().filesPanelOpen).toBe(false)
  })

  it('closes inspectors too, and closes tools manually opened on a page when leaving it', () => {
    selectConversation(chat.id)
    showConversationChanges()
    setRoutinesOpen(true)
    expect(useCore.getState().conversationInspectorOpen).toBe(false)
    toggleFilesPanel()
    expect(useCore.getState().filesPanelOpen).toBe(true)
    openOverview()
    expect(useCore.getState()).toMatchObject({ filesPanelOpen: false, utilityPanelOrder: [] })
  })

  it('keeps panels open between conversations, task chats, discussions and chat drafts', () => {
    useCore.setState({ tasks: { [task.id]: { ...task, status: 'running' } }, conversations: { chat } })
    selectConversation(chat.id)
    toggleFilesPanel()
    selectConversation('another')
    selectTask(task.id, 'chat')
    selectDiscussion('discussion')
    openConversationDraft()
    expect(useCore.getState()).toMatchObject({ filesPanelOpen: true, utilityPanelOrder: ['files'] })
  })
})

describe('CLI installation terminal', () => {
  it('keeps settings open while showing the daemon terminal without duplicating an announced tab', async () => {
    const sent: Array<{ id: number; method: string; params: unknown }> = []
    const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
    const rpc: RpcConnection = { ...client, features: ['agent-cli-installation'], close: () => {}, closed: new Promise(() => {}) }
    useCore.setState({ rpc, settingsOpen: true })
    const opening = installAgentCli('cursor')
    const terminal = { id: '00000001-0000-4000-8000-000000000000', sessionId: 'install', cwd: '/home', title: '安装 Cursor CLI', createdAt: 0 }
    useCore.setState({ terminals: [terminal] })
    expect(sent[0]).toMatchObject({ method: 'system.installAgentCli', params: { agent: 'cursor' } })
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: terminal }))
    expect(await opening).toEqual(terminal)
    expect(useCore.getState()).toMatchObject({ settingsOpen: true, terminalPanelOpen: true, activeTerminalId: terminal.id, terminals: [terminal] })
  })
})

describe('inspector file navigation', () => {
  it('opens a conversation file from its chat surface and leaves review on the full list', () => {
    const conversation = { ...chat, taskId: null, workspacePath: '/project/api', projectPaths: ['/project/api', '/project/web'] }
    selectConversation(conversation.id)
    useCore.setState({ conversationInspectorTab: 'branch' })
    const surface = conversationSurface(conversation)
    const edit = { conversationId: chat.id, fold: 'turn-1', path: '../web/src/app.ts' }
    surface.showFileChange('../web/src/app.ts', edit)
    expect(useCore.getState()).toMatchObject({
      conversationInspectorOpen: true, conversationInspectorTab: 'changes',
      inspectorFile: { kind: 'conversation', id: chat.id, project: '/project/web', file: '/project/web/src/app.ts', edit }
    })
    expect(surface.inProject('../web/src/app.ts')).toBe(true)
    expect(surface.inProject('/Users/me/.claude/plans/plan.md')).toBe(false)
    const previous = useCore.getState().inspectorFile?.revision
    surface.showFileChange('../web/src/app.ts', edit)
    expect(useCore.getState().inspectorFile?.revision).not.toBe(previous)
    surface.showChanges()
    expect(useCore.getState()).toMatchObject({ conversationInspectorOpen: true, conversationInspectorTab: 'changes', inspectorFile: null })
  })

  it('opens task diffs and clears the selection when returning to the list', () => {
    useCore.setState({ taskInspectorTab: 'plan', terminalPanelOpen: true })
    showInspectorFile('task', task.id, '/project', '/wt/a.ts')
    expect(useCore.getState()).toMatchObject({
      inspectorOpen: true, taskInspectorTab: 'changes', terminalPanelOpen: false,
      inspectorFile: { kind: 'task', id: task.id, project: '/project', file: '/wt/a.ts' }
    })
    clearInspectorFile()
    expect(useCore.getState()).toMatchObject({ inspectorOpen: true, inspectorFile: null })
    showInspectorFile('task', task.id, '/project', 'b.ts')
    showTaskChanges()
    expect(useCore.getState().inspectorFile).toBeNull()
  })

  it('does not carry file selection to a different owner or chat surface', () => {
    selectTask(task.id)
    showInspectorFile('task', task.id, '/project', 'a.ts')
    selectTask(task.id)
    expect(useCore.getState().inspectorFile?.file).toBe('a.ts')
    selectTask('another')
    expect(useCore.getState().inspectorFile).toBeNull()
    selectConversation(chat.id)
    showInspectorFile('conversation', chat.id, '/project', 'b.ts')
    selectConversation('another')
    expect(useCore.getState().inspectorFile).toBeNull()
    showInspectorFile('conversation', 'another', '/project', 'b.ts')
    selectTask(task.id)
    expect(useCore.getState().inspectorFile).toBeNull()
    showInspectorFile('conversation', chat.id, '/project', 'b.ts')
    showConversationChanges()
    expect(useCore.getState().inspectorFile).toBeNull()
  })
})

describe('overview navigation', () => {
  it('opens on every launch and remembers the range and scroll while visiting a conversation', () => {
    expect(useCore.getState().overviewOpen).toBe(true)
    setOverviewFilter('mine')
    setOverviewScroll(240)
    selectConversation('chat')
    openOverview()
    expect(useCore.getState()).toMatchObject({ overviewOpen: true, overviewFilter: 'mine', overviewScroll: 240 })
    setOverviewFilter(null)
    expect(useCore.getState().overviewScroll).toBe(0)
  })

  it('keeps the stats pane it was left on, from the top', () => {
    expect(useCore.getState().overviewView).toBe('now')
    setOverviewScroll(240)
    setOverviewView('stats')
    expect(useCore.getState()).toMatchObject({ overviewView: 'stats', overviewScroll: 0 })
    selectTask('task')
    openOverview()
    expect(useCore.getState().overviewView).toBe('stats')
  })

  it('opens reservations as a tab of the routines, and the page on the tab it was left on', () => {
    setSchedulesOpen(true)
    expect(useCore.getState()).toMatchObject({ routinesOpen: true, routinesTab: 'schedules', overviewOpen: false })
    openOverview()
    setRoutinesOpen(true)
    expect(useCore.getState()).toMatchObject({ routinesOpen: true, routinesTab: 'schedules' })
    setRoutinesOpen(true, 'routines')
    expect(useCore.getState().routinesTab).toBe('routines')
    setSchedulesOpen(false)
    expect(useCore.getState()).toMatchObject({ routinesOpen: false, overviewOpen: true })
  })

  it('closes every other main page when the aggregate opens', () => {
    useCore.setState({
      selectedId: 'task', selectedConversationId: 'chat', section: 'conversations', conversationDraft: true,
      settingsOpen: true, routinesOpen: true, worktreesOpen: true, inboxOpen: true
    })
    openOverview()
    expect(useCore.getState()).toMatchObject({
      overviewOpen: true, selectedId: null, selectedConversationId: null, section: 'tasks', conversationDraft: false,
      settingsOpen: false, routinesOpen: false, worktreesOpen: false, inboxOpen: false
    })
  })

  it.each([
    ['task', () => selectTask('task')], ['conversation', () => selectConversation('chat')],
    ['draft', openConversationDraft], ['inbox', () => setInboxOpen(true)], ['settings', () => setSettingsOpen(true)],
    ['schedules', () => setSchedulesOpen(true)],
    ['worktrees', () => setWorktreesOpen(true)]
  ])('closes the aggregate when opening %s', (_label, open) => {
    openOverview()
    open()
    expect(useCore.getState().overviewOpen).toBe(false)
  })

  it.each([
    ['task', () => selectTask('task')], ['conversation', () => selectConversation('chat')],
    ['draft', openConversationDraft], ['overview', () => openOverview()],
    ['schedules', () => setSchedulesOpen(true)],
    ['worktrees', () => setWorktreesOpen(true)]
  ])('closes the inbox, a page of its own, when opening %s', (_label, open) => {
    setInboxOpen(true)
    expect(useCore.getState()).toMatchObject({ inboxOpen: true, overviewOpen: false, selectedId: null, selectedConversationId: null })
    open()
    expect(useCore.getState().inboxOpen).toBe(false)
  })

  it.each([
    ['inbox', () => setInboxOpen(true), () => setInboxOpen(false)],
    ['routines', () => setRoutinesOpen(true), () => setRoutinesOpen(false)],
    ['schedules', () => setSchedulesOpen(true), () => setSchedulesOpen(false)],
    ['worktrees', () => setWorktreesOpen(true), () => setWorktreesOpen(false)],
    ['conversation draft', () => openConversationDraft(), closeConversationDraft],
    ['group chat draft', () => openDiscussionDraft(), closeConversationDraft]
  ])('falls back to the overview when %s closes', (_label, open, close) => {
    selectConversation('chat')
    open()
    close()
    expect(useCore.getState()).toMatchObject({ overviewOpen: true, section: 'tasks', selectedConversationId: null })
  })

  it('opens one new page for a conversation or a group chat, switching between them with what was written', () => {
    openDiscussionDraft()
    expect(useCore.getState()).toMatchObject({ section: 'conversations', conversationDraft: true, conversationDraftMode: 'group', discussionDraftFrom: null })
    switchDraftMode('single', { text: '要讨论的', projects: ['/p'], agent: 'codex', model: null })
    expect(useCore.getState()).toMatchObject({ conversationDraftMode: 'single', conversationDraftCarry: { text: '要讨论的', projects: ['/p'], agent: 'codex' } })
    openConversationDraft()
    expect(useCore.getState()).toMatchObject({ conversationDraftMode: 'single', conversationDraftCarry: null })
  })

  it("opens a group chat member's notice on the group chat's page, a delegated agent's in its parent, and any other conversation on its own", () => {
    useCore.setState({
      conversations: { chat, member: { ...chat, id: 'member', discussionId: 'group' } },
      discussions: { group: Discussion.parse({
        id: '00000000-0000-4000-8000-000000000001', title: 'g', topic: 't', projectPaths: [], members: [], chairId: '00000000-0000-4000-8000-000000000002',
        maxRounds: 3, anonymous: false, state: 'done', step: null, round: 1, lastRound: 1, pinnedAt: null, archivedAt: null, createdAt: 0, updatedAt: 0
      }) }
    })
    openConversationTarget('member')
    expect(useCore.getState()).toMatchObject({ section: 'discussions', selectedDiscussionId: 'group' })
    openConversationTarget('chat')
    expect(useCore.getState()).toMatchObject({ section: 'conversations', selectedConversationId: 'chat' })
    // A delegated agent's request is answered in the conversation that sent it.
    useCore.setState((state) => ({ conversations: { ...state.conversations, child: { ...chat, id: 'child', parentConversationId: 'chat' } } }))
    openConversationTarget('child')
    expect(useCore.getState()).toMatchObject({ section: 'conversations', selectedConversationId: 'chat' })
    // A squad member's request opens its task with that member's chat panel focused.
    const squad = Squad.parse({
      id: '00000000-0000-4000-8000-000000000010', name: 'Squad', leaderId: '00000000-0000-4000-8000-000000000011',
      members: [
        { id: '00000000-0000-4000-8000-000000000011', name: 'Leader', agent: 'claude', capability: 'readOnly' },
        { id: '00000000-0000-4000-8000-000000000012', name: 'Worker', agent: 'codex', capability: 'develop' }
      ],
      archivedAt: null, createdAt: 0, updatedAt: 0
    })
    const runId = '00000000-0000-4000-8000-000000000013'
    const leaderId = '00000000-0000-4000-8000-000000000015'
    const memberId = '00000000-0000-4000-8000-000000000016'
    const squadRun = SquadRun.parse({
      id: runId, taskId: task.id, squad, leaderConversationId: leaderId, state: 'running',
      permissionMode: 'ask', allowBypass: false, summary: null, createdAt: 0, updatedAt: 0,
      works: [{ id: '00000000-0000-4000-8000-000000000014', memberId: '00000000-0000-4000-8000-000000000012', conversationId: memberId, instruction: 'do', capability: 'develop', state: 'awaiting', result: null, error: null, delivered: false, createdAt: 0, updatedAt: 0 }]
    })
    useCore.setState((state) => ({
      tasks: { ...state.tasks, [task.id]: { ...task, squadId: squad.id, conversationId: leaderId } },
      squadRuns: { [runId]: squadRun },
      conversations: { ...state.conversations, [memberId]: { ...chat, id: memberId, taskId: null, squadRunId: runId } }
    }))
    openConversationTarget(memberId)
    expect(useCore.getState()).toMatchObject({ section: 'tasks', selectedId: task.id, view: 'chat', taskMemberConversationId: memberId })
  })

  it('goes back to the task board, not the overview, when a task closes', () => {
    useCore.setState({ tasks: { task }, conversations: { chat } })
    selectTask('task')
    selectTask(null)
    expect(useCore.getState()).toMatchObject({ overviewOpen: false, section: 'tasks', selectedId: null })
  })

  it('opens the task chat and changes inspector for review, without resolving any reason', () => {
    useCore.setState({ tasks: { task }, conversations: { chat }, taskInspectorTab: 'plan' })
    const items = actionableItems(useCore.getState())
    const item = items[0]
    if (!item) throw new Error('expected a review item')
    openOverview()
    openAttentionItem(item)
    expect(useCore.getState()).toMatchObject({ overviewOpen: false, selectedId: task.id, view: 'chat', inspectorOpen: true, taskInspectorTab: 'changes' })
    expect(actionableItems(useCore.getState())).toEqual(items)
  })

  it('opens a review without chat on its details and an approval in its existing chat', () => {
    const withoutChat = { ...task, conversationId: null }
    useCore.setState({ tasks: { task: withoutChat } })
    const review = actionableItems(useCore.getState())[0]
    if (!review) throw new Error('expected a review item')
    openAttentionItem(review)
    expect(useCore.getState().view).toBe('detail')
    const free = { ...chat, taskId: null }
    useCore.setState({ tasks: {}, conversations: { chat: free }, unseen: { chat: true } })
    const item = actionableItems(useCore.getState())[0]
    if (!item) throw new Error('expected an approval item')
    openOverview()
    openAttentionItem(item)
    expect(useCore.getState()).toMatchObject({ section: 'conversations', selectedConversationId: 'chat', overviewOpen: false, unseen: {} })
    expect(actionableItems(useCore.getState())).toEqual([item])
  })

  it('does not navigate to a task deleted or finished since its row rendered', () => {
    const item = actionableItems({ tasks: { task }, conversations: {} })[0]
    if (!item) throw new Error('expected a review item')
    openOverview()
    openAttentionItem(item)
    expect(useCore.getState().overviewOpen).toBe(true)
    useCore.setState({ tasks: { task: { ...task, status: 'done' } } })
    openAttentionItem(item)
    expect(useCore.getState().overviewOpen).toBe(true)
  })
})

describe('attention snapshot retry', () => {
  function connect(features = ['task-conversation-summaries']) {
    const sent: Array<{ id: number; params: unknown }> = []
    const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
    const rpc: RpcConnection = { ...client, features, close: () => {}, closed: new Promise(() => {}) }
    useCore.setState({ rpc, connection: 'connected', conversations: { chat }, attentionSummaryLoading: false, attentionSummaryError: 'previous failure' })
    return { rpc, sent }
  }

  it('keeps the previous data on failure and replaces it after a successful retry', async () => {
    const { rpc, sent } = connect()
    const loading = refreshAttentionSummaries()
    expect(useCore.getState().attentionSummaryLoading).toBe(true)
    await refreshAttentionSummaries()
    expect(sent).toHaveLength(1)
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, error: { code: -32000, message: 'snapshot failed' } }))
    await loading
    expect(useCore.getState()).toMatchObject({ conversations: { chat }, attentionSummaryError: 'snapshot failed', attentionSummaryLoading: false })
    const retry = refreshAttentionSummaries()
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[1]?.id, result: [] }))
    await retry
    expect(useCore.getState()).toMatchObject({ conversations: {}, attentionSummaryError: null, attentionSummaryLoading: false, attentionSummaryMode: 'complete' })
  })

  it('does not apply a reply from a connection that has since been replaced', async () => {
    const { rpc, sent } = connect()
    const loading = refreshAttentionSummaries()
    useCore.setState({ rpc: null, connection: 'connecting' })
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: [] }))
    await loading
    expect(useCore.getState().conversations).toEqual({ chat })
  })

  it('keeps loaded task chats on a limited core while refreshing independent summaries', async () => {
    const { rpc, sent } = connect([])
    const loading = refreshAttentionSummaries()
    expect(sent[0]?.params).toEqual({})
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: [] }))
    await loading
    expect(useCore.getState()).toMatchObject({ conversations: { chat }, attentionSummaryMode: 'limited', attentionSummaryLoading: false })
  })
})

describe('new conversation page', () => {
  const profile = AgentProfile.parse({ id: '11111111-1111-4111-8111-111111111111', name: 'Reviewer', agent: 'codex', archivedAt: null, createdAt: 1, updatedAt: 1 })
  const from = { key: 'copied', title: 'Source', configuration: { agent: 'codex' as const, profileId: profile.id, projectPaths: ['/code/app'], model: 'gpt-6', effort: 'high', permissionMode: 'plan' } }

  it('keeps a reusable profile from the configuration or explicit selection', () => {
    const other = { ...profile, id: '22222222-2222-4222-8222-222222222222', audience: 'both' as const }
    useCore.setState({ agentProfiles: { [profile.id]: profile, [other.id]: other } })
    openConversationDraft(from.configuration.projectPaths, null, from)
    expect(useCore.getState().draftProfileId).toBe(profile.id)
    openConversationDraft(from.configuration.projectPaths, null, from, other.id)
    expect(useCore.getState().draftProfileId).toBe(other.id)
    openConversationDraft(undefined, null, null, profile.id)
    expect(useCore.getState().draftProfileId).toBe(profile.id)
  })

  it.each(['missing', 'archived', 'channels', 'agent-changed'] as const)('drops a %s profile without discarding copied settings', (change) => {
    const current = { ...profile,
      ...(change === 'archived' ? { archivedAt: 2 } : {}),
      ...(change === 'channels' ? { audience: 'channels' as const } : {}),
      ...(change === 'agent-changed' ? { agent: 'claude' as const } : {})
    }
    useCore.setState({ agentProfiles: change === 'missing' ? {} : { [current.id]: current }, draftProfileId: profile.id })
    openConversationDraft(from.configuration.projectPaths, null, from)
    expect(useCore.getState()).toMatchObject({ draftProfileId: null, conversationDraftFrom: from, conversationDraftProjects: { paths: from.configuration.projectPaths } })
    expect(reusableAgentProfile(useCore.getState().agentProfiles, profile.id, 'codex')).toBeNull()
  })

  it('clears a pinned profile when opening an ordinary, project or issue draft', () => {
    useCore.setState({ agentProfiles: { [profile.id]: profile } })
    for (const projects of [undefined, ['/code/app']]) {
      openConversationDraft(undefined, null, null, profile.id)
      openConversationDraft(projects)
      expect(useCore.getState().draftProfileId).toBeNull()
    }
    openConversationDraft(undefined, null, from)
    openConversationDraft(['/code/issue'], { provider: 'github', instance: 'default', key: '1', title: 'Bug', url: 'https://example.com/1', source: 'GitHub' })
    expect(useCore.getState()).toMatchObject({ draftProfileId: null, conversationDraftFrom: null })
  })

  it('remounts for every reuse even with the same profile, and when leaving a pinned draft', () => {
    const keys = [conversationDraftKey(profile.id, null), conversationDraftKey(profile.id, from), conversationDraftKey(profile.id, { ...from, key: 'another' })]
    expect(new Set(keys).size).toBe(3)
    expect(conversationDraftKey(null, null)).toBe('blank')
    expect(conversationDraftKey(null, from)).toBe('copied:')
    expect(conversationDraftKey(profile.id, from)).not.toBe(conversationDraftKey(null, from))
  })

  it('reuses accounts only for their own agent and never alongside a provider', () => {
    const account = { id: 'work', agent: 'codex' as const, label: 'Work', email: null, plan: null, signedIn: true, createdAt: 1 }
    const accounts = { accounts: [account], active: {}, autoSwitch: false }
    expect(reusableAgentAccount(accounts, 'codex', 'work', null)).toBe('work')
    expect(reusableAgentAccount(null, 'codex', 'work', null)).toBe('work')
    expect(reusableAgentAccount(accounts, 'claude', 'work', null)).toBeNull()
    expect(reusableAgentAccount(accounts, 'codex', 'removed', null)).toBeNull()
    expect(reusableAgentAccount(accounts, 'codex', 'work', 'provider')).toBeNull()
    expect(reusableAgentAccount(accounts, 'codex', null, null)).toBeNull()
  })

  it('clears copied settings when opening an ordinary draft or an investigation', () => {
    const from = { key: 'copied', title: 'Source', configuration: { agent: 'codex' as const, projectPaths: ['/code/app'], model: 'gpt-6', effort: 'high', permissionMode: 'plan' } }
    openConversationDraft(from.configuration.projectPaths, null, from)
    expect(useCore.getState().conversationDraftFrom).toEqual(from)
    openConversationDraft()
    expect(useCore.getState().conversationDraftFrom).toBeNull()
    openConversationDraft(from.configuration.projectPaths, null, from)
    openConversationDraft(['/code/issue'], { provider: 'github', instance: 'default', key: '1', title: 'Bug', url: 'https://example.com/1', source: 'GitHub' })
    expect(useCore.getState().conversationDraftFrom).toBeNull()
  })

  it('starts with the projects it was opened for, anew each time, and with none otherwise', () => {
    openConversationDraft(['/code/antumi'])
    const first = useCore.getState().conversationDraftProjects
    expect(useCore.getState()).toMatchObject({ conversationDraft: true, conversationDraftProjects: { paths: ['/code/antumi'] } })
    openConversationDraft(['/code/antumi'])
    expect(useCore.getState().conversationDraftProjects).not.toBe(first)
    openConversationDraft()
    expect(useCore.getState().conversationDraftProjects).toBeNull()
  })
})

describe('tasks starting', () => {
  it('marks a task while its start is under way, once however often it is asked', () => {
    setTaskStarting('a', true)
    setTaskStarting('a', true)
    setTaskStarting('b', true)
    expect(useCore.getState().startingTasks).toEqual(['a', 'b'])
    setTaskStarting('a', false)
    expect(useCore.getState().startingTasks).toEqual(['b'])
    setTaskStarting('b', false)
  })
})

describe('opening a task\'s chat while it starts', () => {
  it('shows the chat at once, marked starting, and stays there once it has started', async () => {
    let finish: (value: unknown) => void = () => {}
    const started = openChatWhileStarting('task', () => new Promise((resolve) => { finish = resolve }))
    expect(useCore.getState()).toMatchObject({ selectedId: 'task', view: 'chat', startingTasks: ['task'] })
    finish({ id: 'task' })
    expect(await started).toBe(true)
    expect(useCore.getState()).toMatchObject({ view: 'chat', startingTasks: [] })
  })

  it('goes back to the details when the start fails', async () => {
    expect(await openChatWhileStarting('task', async () => null)).toBe(false)
    expect(useCore.getState()).toMatchObject({ selectedId: 'task', view: 'detail', startingTasks: [] })
  })

  it('stays on the chat when a start fails for a task with an existing conversation, and returns to detail otherwise', async () => {
    const existing = { ...task, id: 'planned', status: 'pending' as const, conversationId: 'conv-1' }
    useCore.setState({ tasks: { [existing.id]: existing } })
    expect(await openChatWhileStarting(existing.id, async () => null)).toBe(false)
    expect(useCore.getState()).toMatchObject({ selectedId: existing.id, view: 'chat', startingTasks: [] })

    const noChat = { ...task, id: 'running-no-chat', status: 'running' as const, conversationId: null }
    useCore.setState({ tasks: { [noChat.id]: noChat } })
    expect(await openChatWhileStarting(noChat.id, async () => null)).toBe(false)
    expect(useCore.getState()).toMatchObject({ selectedId: noChat.id, view: 'detail', startingTasks: [] })
  })

  it('clears startingTasks and returns to details when the start callback throws for a task without a chat', async () => {
    await expect(openChatWhileStarting('task', async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(useCore.getState()).toMatchObject({ selectedId: 'task', view: 'detail', startingTasks: [] })
  })
})

describe('plugin pages', () => {
  const forum = PluginInfo.parse({
    id: 'dev.antumi.forum', version: '1.0.0', enabled: true, sources: [], versions: ['1.0.0'], origin: { kind: 'bundled' }, problem: null,
    pages: [{ id: 'forum', label: '论坛', translations: { en: { label: 'Forum' } }, entry: 'page/index.html' }]
  })

  it('opens a page over everything, leaving it on another choice and back to the chat it came from', () => {
    useCore.setState({ conversations: { chat }, plugins: [forum] })
    selectConversation(chat.id)
    toggleFilesPanel()
    useCore.setState({ routinesOpen: true })
    openPluginPage(forum.id, 'forum')
    expect(useCore.getState()).toMatchObject({ section: 'plugin', pluginPage: { plugin: forum.id, page: 'forum' }, routinesOpen: false, overviewOpen: false, filesPanelOpen: false, selectedConversationId: chat.id })
    expect(filesContext(useCore.getState())).toEqual({ key: 'page', scope: null })
    // Panel windows hear of it as the page it is.
    expect(PanelContext.safeParse(panelContext(useCore.getState())).success).toBe(true)
    leavePluginPage()
    expect(useCore.getState()).toMatchObject({ section: 'conversations', selectedConversationId: chat.id, pluginPage: null })
  })

  it('is left by selecting a conversation, a task or the overview, and kept under settings', () => {
    useCore.setState({ conversations: { chat }, tasks: { [task.id]: task }, plugins: [forum] })
    openPluginPage(forum.id, 'forum')
    setSettingsOpen(true)
    setSettingsOpen(false)
    expect(useCore.getState().section).toBe('plugin')
    selectConversation(chat.id)
    expect(useCore.getState().section).toBe('conversations')
    openPluginPage(forum.id, 'forum')
    selectTask(task.id)
    expect(useCore.getState().section).toBe('tasks')
    openPluginPage(forum.id, 'forum')
    openOverview()
    expect(useCore.getState()).toMatchObject({ section: 'tasks', overviewOpen: true })
    openPluginPage(forum.id, 'forum')
    selectSquad(null)
    expect(useCore.getState().section).toBe('squads')
  })

  it('closes the page when its plugin is disabled, uninstalled or no longer ships it', () => {
    useCore.setState({ plugins: [forum] })
    openPluginPage(forum.id, 'forum')
    receivePlugins([{ ...forum, version: '1.1.0' }])
    expect(useCore.getState()).toMatchObject({ section: 'plugin', plugins: [{ version: '1.1.0' }] })
    receivePlugins([{ ...forum, enabled: false }])
    expect(useCore.getState()).toMatchObject({ section: 'conversations', pluginPage: null })
    openPluginPage(forum.id, 'forum')
    receivePlugins([])
    expect(useCore.getState()).toMatchObject({ section: 'conversations', pluginPage: null, plugins: [] })
    receivePlugins([forum])
    openPluginPage(forum.id, 'forum')
    receivePlugins([{ ...forum, pages: [] }])
    expect(useCore.getState()).toMatchObject({ section: 'conversations', pluginPage: null })
  })

  it('forgets a page gone while elsewhere without moving the user', () => {
    useCore.setState({ conversations: { chat }, plugins: [forum] })
    openPluginPage(forum.id, 'forum')
    selectConversation(chat.id)
    receivePlugins([])
    expect(useCore.getState()).toMatchObject({ section: 'conversations', selectedConversationId: chat.id, pluginPage: null })
  })
})

describe('group chat presets', () => {
  const preset = DiscussionPreset.parse({
    id: '33333333-3333-4333-8333-333333333333',
    name: '架构评审团',
    description: '多模型评审',
    members: [
      { agent: 'claude', name: 'Security', role: 'Check security' },
      { agent: 'codex', name: 'Architect', role: 'Check design' }
    ],
    chair: 0,
    format: 'review',
    maxRounds: 3,
    anonymous: false,
    requirements: 'Focus on risks',
    createdAt: 1,
    updatedAt: 2
  })

  it('opens the group chat configs tab under Agents and clears competing overlays', () => {
    openOverview()
    setSettingsOpen(true)
    openDiscussionPresets()
    expect(useCore.getState()).toMatchObject({
      section: 'squads',
      agentProfilesTab: 'discussions',
      overviewOpen: false,
      settingsOpen: false,
      selectedSquadId: null,
      squadDraft: false
    })
  })

  it('opens a fresh group chat draft per preset launch and clears preset state on ordinary/history/switch', () => {
    openDiscussionDraftPreset(preset)
    const firstKey = useCore.getState().discussionDraftPreset?.key
    expect(useCore.getState()).toMatchObject({
      section: 'conversations',
      conversationDraft: true,
      conversationDraftMode: 'group',
      discussionDraftFrom: null,
      discussionDraftPreset: { key: firstKey, preset }
    })
    expect(firstKey).toBeTruthy()

    openDiscussionDraftPreset(preset)
    expect(useCore.getState().discussionDraftPreset?.key).not.toBe(firstKey)

    // Opening from Agents -> Group chat configs is a fresh draft and must clear previous draft projects.
    openConversationDraft(['/code/previous'], {
      provider: 'github',
      instance: 'default',
      key: '99',
      title: 'Old issue',
      url: 'https://example.com/99',
      source: 'GitHub'
    })
    expect(useCore.getState().conversationDraftProjects).toEqual({ paths: ['/code/previous'] })
    openDiscussionDraftPreset(preset)
    expect(useCore.getState()).toMatchObject({
      section: 'conversations',
      conversationDraft: true,
      conversationDraftMode: 'group',
      conversationDraftProjects: null,
      conversationDraftCarry: null,
      conversationDraftIssue: null,
      conversationDraftFrom: null,
      discussionDraftFrom: null,
      draftProfileId: null,
      discussionDraftPreset: { preset }
    })

    openConversationDraft(['/code/previous'])
    openDiscussionDraft()
    expect(useCore.getState()).toMatchObject({
      conversationDraftMode: 'group',
      conversationDraftProjects: null,
      conversationDraftCarry: null,
      discussionDraftPreset: null
    })

    openDiscussionDraftPreset(preset)
    switchDraftMode('single', { text: 'Topic', projects: ['/p'], agent: 'claude', model: null })
    expect(useCore.getState()).toMatchObject({ conversationDraftMode: 'single', discussionDraftPreset: null })

    openDiscussionDraftPreset(preset)
    openConversationDraft()
    expect(useCore.getState()).toMatchObject({ conversationDraftMode: 'single', discussionDraftPreset: null })
  })

  it('tracks the target discussion for Save as config and clears it on close', () => {
    const group = Discussion.parse({
      id: '44444444-4444-4444-8444-444444444444',
      title: '评审记录',
      topic: '检查边界情况',
      projectPaths: ['/repo/app'],
      members: [
        { id: '55555555-5555-4555-8555-555555555551', agent: 'claude', model: null, effort: null, conversationId: '66666666-6666-4666-8666-666666666661', name: 'Security', role: 'Check security' },
        { id: '55555555-5555-4555-8555-555555555552', agent: 'codex', model: null, effort: null, conversationId: '66666666-6666-4666-8666-666666666662', name: 'Architect', role: 'Check design' }
      ],
      chairId: '55555555-5555-4555-8555-555555555551',
      format: 'review',
      maxRounds: 3,
      anonymous: false,
      state: 'done',
      step: null,
      round: 1,
      lastRound: 1,
      pinnedAt: null,
      archivedAt: null,
      createdAt: 1,
      updatedAt: 2
    })
    openSaveDiscussionPreset(group)
    expect(useCore.getState().saveDiscussionPresetTarget).toEqual(group)
    closeSaveDiscussionPreset()
    expect(useCore.getState().saveDiscussionPresetTarget).toBeNull()
  })
})
