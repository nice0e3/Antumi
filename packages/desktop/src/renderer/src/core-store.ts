import type { AgentProfile, AutoInvestigationInfo, AutoInvestigationRun, WorkbuddyPlugin, WorkFailureNotice } from '@antumi/protocol'
import type { SearchCategory } from './search-palette'
import { mergeCliStatuses } from './agent-cli-state'
import { getLocale, t } from './i18n'
import { accountsSupported, activeAccount, agentDescriptor, forChannels, isHelper, sourceRunStop, usageAccount, type AccountCheckin, type AccountCheckinClaim, type AccountCredits, type AccountKey, type AgentAccounts } from '@antumi/protocol'
import { useEffect, useMemo, useState } from 'react'
import { create } from 'zustand'
import {
  RpcError,
  RPC_ERROR,
  conversationFinished,
  USAGE_WINDOW_KINDS,
  connectRpc,
  CoreEndpoint,
  coreUrl,
  PLUGIN_BADGES_READ,
  PLUGIN_CHAT_CARDS_READ,
  PLUGIN_NOTIFICATIONS_READ,
  PLUGIN_PAGE_EVENTS_READ,
  PLUGIN_VIEWS_READ,
  type PluginBadgesChange,
  type PluginNotification,
  type AgentCliStatus,
  type AgentKind,
  type AgentProxyStatus,
  type AgentProxyTestResult,
  type AgentUsage,
  type QuotaAlert,
  type ResetCreditOutcome,
  type LoginNotice,
  type LoginPrompt,
  type RpcConnection,
  type Routine,
  type RpcParams,
  type RpcResult,
  type SourceDescriptor,
  type SourceInbox,
  type SourceUpdateSummary,
  type SourceWriteback,
  type SourceUpdateTarget,
  type SourceProblem,
  type SourceTaskDraft,
  type TaskSource,
  type Task,
  type Terminal,
  type TerminalCommand,
  type Bookmark,
  type BookmarkFields,
  type BookmarkImport,
  type CodingRule,
  type CodingRulesPreview,
  type ConversationRuleSnapshots,
  type SavedChatCommand,
  type SkillRepo,
  type McpServer,
  type ModelProvider,
  type Conversation,
  type ConversationConfiguration,
  type ComputerAwakeStatus,
  type ChatSettings,
  type Environment,
  type ScheduledRun,
  type Discussion,
  type DiscussionFormat,
  type DiscussionPreset,
  type AgentGroup,
  type Squad,
  type SquadRun,
  type SquadPlanRef,
  type PullRequestLink,
  type PluginInfo,
  CONFIG_TRANSFER_LEGACY_FILE_BYTES,
  type ConfigTransferBundle,
  type ConfigTransferCategory,
  type ConfigTransferImportRequest,
  type ConfigTransferImportResult,
  type ConfigTransferPathMapping,
  type ConfigTransferPreview
} from '@antumi/protocol'
import { findPluginPage, type PluginPageRef } from './plugin-pages'
import { forgetBadges, receiveBadges, receiveBadgesChange } from './plugin-badges'
import { emitPluginPageEvents } from './plugin-page-event-bus'
import { emitPluginViewChanged } from './plugin-view-events'
import { withoutGonePluginPanels } from './plugin-view-surfaces'
import { forgetPluginPageFiles } from './plugin-page-files'
import { followPluginPalette, syncPluginLooks } from './plugin-looks'
import { receiveChatDelta, receiveChatItems } from './chat-state'
import { forgetDiffCommentDrafts } from './diff-comment-drafts'
import { EMPTY_DISCUSSION_DRAFT, saveDiscussionComposerDraft } from './discussion-composer-drafts'
import { forgetDiscussionPosts, receiveDiscussionPosts } from './discussions'
import { fileScopeKey, forgetFileTabs, type FileScope } from './file-tabs'
import { setPreference, usePreferences } from './preferences'
import { removeSidebarItem } from './sidebar-order'
import { closePane, panesAfterSelect, panesBeside, restorePanes, shownPanes, splitPanesOf, type SplitPanes } from './conversation-split'
import { activeInboxes, inboxKey } from './source-inboxes'
import { expiredQuestion } from './source-run-stop'
import { reworkNotice } from './source-automation'
import type { BrowserStatus } from '@antumi/protocol'
import { focusBrowserTab, receiveBrowserTabs } from './browser-state'
import type { InspectorTab } from './components/Inspector'
import type { ChatEdit, InspectorFile } from './inspector-file'
import type { TodoLocateTarget } from './todo-chat-locate'
import { resolveCoreEndpoint } from './core-endpoint'
import { connectionFailure } from './connection-failure'
import { agentLabel, reasonText } from './labels'
import { accountName } from './agent-accounts'
import { askProjectTrust } from './project-trust'
import { receiveTodos } from './conversation-todos'
import { isPluginPanel, openUtilityPanel, pluginPanelKind, visibleUtilityPanelOrder, type PluginPanelKind, type UtilityPanelKind, type UtilityPanelsOpen } from './utility-panel-order'
import { closePanelWindow, focusPanelWindow, sendPanelCommand } from './desktop-bridge'
import type { PanelKind } from '../../shared/panel-window'
import { exclusivePanels } from './side-panels'
import { actionableItems, type ActionableItem } from './attention'
import { overview, type Overview } from './overview'
import { attentionSummaryMode, fetchAttentionSummaries, replaySummaryChanges, type AttentionSummaryMode } from './attention-summaries'

export type OverviewFilter = null | 'mine' | 'todos' | 'running' | 'next' | 'unread'
export type OverviewPane = 'now' | 'stats'
export type RoutinesTab = 'routines' | 'schedules'

export type ConnectionState = 'waiting-for-core' | 'connecting' | 'connected'

// What the right-hand pane shows for the selected task.
// terminal: a task's agent in a terminal · chat: a task started in the chat view, in its chat
export type TaskView = 'detail' | 'chat'
// plugin: a page a plugin ships (pluginPage), full size in the main pane.
export type Section = 'tasks' | 'conversations' | 'discussions' | 'squads' | 'plugin'

// A sign-in this window started. The flow lives in core and ends if the connection drops.
export type LoginState = {
  provider: string
  instance: string
  name: string
  flowId: string
  prompt: { promptId: string; prompt: LoginPrompt } | null
  notices: LoginNotice[]
  // Set once core reports the flow finished.
  result: { account: string | null; problem: SourceProblem | null } | null
}

export type CoreState = {
  connection: ConnectionState
  // Why the last attempt to reach core failed; null once connected.
  connectionError: string | null
  rpc: RpcConnection | null
  quotaAlert: QuotaAlert | null
  // The last system notification a plugin asked for, told once by notifications.ts.
  pluginNotification: PluginNotification | null
  // New API provider quota alerts not yet seen in-app, one per provider and window, newest last
  // (agent quota stays visible in UsageBar). Core tells of each change once, so none may be dropped.
  providerQuotaAlerts: QuotaAlert[]
  workFailure: WorkFailureNotice | null
  // The latest automatic run core stopped because its issue changed, or whose question on the
  // issue went unanswered, to tell the user of.
  sourceRunStopped: AutoInvestigationRun | null
  tasks: Record<string, Task>
  conversations: Record<string, Conversation>
  // Conversations whose turn finished while the user was elsewhere, until they look.
  unseen: Readonly<Record<string, true>>
  section: Section
  selectedConversationId: string | null
  // The page a new conversation starts from while chats are the default (see ConversationDraft), and
  // whether it starts one agent or a group chat.
  conversationDraft: boolean
  conversationDraftMode: DraftMode
  // What the page carries over when it switches between one agent and a group: what was written,
  // the projects, and the agent picked. A new object each time, so each switch applies.
  conversationDraftCarry: DraftCarry | null
  // Group chats as core keeps them; empty on a core without them.
  agentProfiles: Record<string, AgentProfile>
  agentProfilesUnavailable: boolean
  // The groups the Agents page files saved agents under, by name; empty on a core without them.
  agentGroups: AgentGroup[]
  // What each saved agent remembers, as core last listed it: asked for by whatever shows it (see
  // watchAgentMemories), so an agent nothing has shown yet has no entry here.
  agentMemories: Record<string, AgentMemoryList>
  // Why core's latest listing of an agent's memory failed, for where it is shown to say and to ask
  // again; gone once one is asked for.
  agentMemoryProblems: Record<string, string>
  agentProfilesTab: 'profiles' | 'squads' | 'discussions'
  draftProfileId: string | null
  squads: Record<string, Squad>
  squadRuns: Record<string, SquadRun>
  selectedSquadId: string | null
  squadDraft: boolean
  squadLaunch: boolean
  squadPlan: SquadPlanRef | null
  discussions: Record<string, Discussion>
  discussionPresets: DiscussionPreset[]
  selectedDiscussionId: string | null
  // The plugin page the plugin section shows.
  pluginPage: PluginPageRef | null
  // The plugins core runs, as it last said; null until it does, or on a core without them.
  plugins: PluginInfo[] | null
  // The group a new group chat copies, if any: a new object each time, so the page starts over.
  discussionDraftFrom: { discussion: Discussion } | null
  // The saved preset a new group chat starts from, if any: a new object each time, so the page starts over.
  discussionDraftPreset: { key: string; preset: DiscussionPreset } | null
  // The existing group chat currently open in the Save as Config modal; null when closed.
  saveDiscussionPresetTarget: Discussion | null
  // The projects the new-conversation page was last asked to start with; a new object each time, so
  // asking again applies again.
  conversationDraftProjects: { paths: readonly string[] } | null
  // The inbox issue the new conversation is to look into; null for an ordinary one.
  conversationDraftIssue: DraftIssue | null
  // A fresh settings snapshot; its key also keeps this composer's input separate from other drafts.
  conversationDraftFrom: { key: string; title: string; configuration: ConversationConfiguration } | null
  taskMemberConversationId: string | null
  selectedId: string | null
  view: TaskView
  // The inspector beside a task's terminal or chat, kept open from one task to the next, on the
  // tab last shown; a chat task's plan tab shows taskInspectorPlan (an item key; null: the newest).
  inspectorOpen: boolean
  taskInspectorTab: InspectorTab
  taskInspectorPlan: string | null
  // A conversation's, which the user opens, or a plan the agent proposes; on the tab last shown.
  conversationInspectorOpen: boolean
  conversationInspectorTab: InspectorTab
  // The delegation a card's 详情 named, picked out on the inspector's 委派 page; null for none.
  agentCallFocus: string | null
  // The plan its plan tab shows, by item key; null for the newest.
  conversationPlan: string | null
  gitRevision: number
  inspectorFile: InspectorFile | null
  // A turn's edit a chat should bring into view; seq tells a repeat of the same one apart.
  chatReveal: (ChatEdit & { seq: number }) | null
  // A to-do item or group the inspector asked the chat to locate.
  chatTodoReveal: (TodoLocateTarget & { seq: number }) | null
  // The hosted browser as core last reported it; null until core says, or on a core without one.
  browser: BrowserStatus | null
  awake: ComputerAwakeStatus | null
  // How chats run, as core keeps them; null until core says, or on a core without them.
  chatSettings: ChatSettings | null
  chatSettingsStatus: 'loading' | 'ready' | 'failed' | 'unsupported'
  // What core found of git and the agent CLIs; null until it says, or on a core that does not look.
  agentCli: Partial<Record<AgentKind, AgentCliStatus>>
  environment: Environment | null
  environmentLoadFailed: boolean
  newTaskOpen: boolean
  // What the new task dialog starts from when it opens on a task already begun, as the board's quick add hands over.
  newTaskDraft: NewTaskDraft | null
  taskLaunchId: string | null
  // Tasks whose start this window is waiting on: their chat shows that it is coming.
  startingTasks: readonly string[]
  settingsOpen: boolean
  // Which settings section to show when settings open; null keeps the first.
  settingsSection: string | null
  settingsCodingRulesProject: string | null
  // The source inbox takes the right-hand pane instead of a task.
  inboxOpen: boolean
  // The inbox tab last shown, as an inboxKey; the tabs appear once two sources are signed in.
  inboxTab: string | null
  // Git keeps its selected checkout while the user navigates.
  gitPanelOpen: boolean
  gitMaximized: boolean
  gitLocation: { project: string; workspace: string } | null
  // Worktrees open as a page over the current content.
  worktreesOpen: boolean
  // And the page of what runs later: its routines, or its reservations (预约).
  routinesOpen: boolean
  routinesTab: RoutinesTab
  // The routines as core keeps them, each with how many of its runs the user has yet to look at;
  // empty on a core without them.
  routines: Routine[]
  overviewOpen: boolean
  // The getting-started guide stands in the overview's place until anything else is opened.
  guideOpen: boolean
  // What the overview shows: the work now, or the stats of the days before.
  overviewView: OverviewPane
  overviewFilter: OverviewFilter
  overviewScroll: number
  attentionSummaryMode: AttentionSummaryMode | null
  attentionSummaryLoading: boolean
  attentionSummaryError: string | null
  // What is scheduled to start later, open ones first in the order they go; empty from a core without.
  schedules: ScheduledRun[]
  error: string | null
  // null until core answers usage.list; an older core without it leaves it null. Each agent's
  // active account's reading; accountUsage holds every account's.
  usage: Partial<Record<AgentKind, AgentUsage>> | null
  accountUsage: AgentUsage[]
  // The agents' accounts (Settings → 账号), on a core that keeps them.
  accounts: AgentAccounts | null
  // The agent whose usage card to open, asked from outside the status bar (a quota notification);
  // the status bar clears it once open.
  usageCardAgent: AgentKind | null
  // null until core answers sources.list.
  sources: SourceDescriptor[] | null
  sourceUpdates: Record<string, SourceUpdateSummary>
  // Writing back to a task's or conversation's issue, by target, as last loaded or told.
  sourceWriteback: Record<string, SourceWriteback>
  // Each task's pull requests (feature pull-requests), every repo's, as core last told.
  pullRequests: Record<string, PullRequestLink[]>
  inboxes: Record<string, SourceInbox>
  // Shells in the app's terminal panel, oldest first. The panel only hides them; they keep running.
  terminals: Terminal[]
  terminalPanelOpen: boolean
  terminalMaximized: boolean
  portsPanelOpen: boolean
  portsMaximized: boolean
  filesPanelOpen: boolean
  filesMaximized: boolean
  // Folders the user picked in the files panel over what they look at, while they still look at it
  // (the context it was picked in); null to follow it.
  filesFolders: { scope: FileScope; context: string } | null
  // The go-to-file box over the files panel's folders (⌘P).
  // The ⌘K search, open on this category; null while closed.
  search: SearchCategory | null
  // The browser panel in the shared utility dock.
  browserPanelOpen: boolean
  browserMaximized: boolean
  // Panels showing in a window of their own, so the dock leaves them out.
  panelWindows: PanelKind[]
  // Top to bottom among the utility panels that are open; reopening one moves it to the end.
  utilityPanelOrder: UtilityPanelKind[]
  // The plugin panel shown alone in the dock, if one is.
  pluginPanelMaximized: PluginPanelKind | null
  activeTerminalId: string | null
  // Commands kept for the terminal panel, oldest first; empty from a core that keeps none.
  terminalCommands: TerminalCommand[]
  // Pages kept for the built-in browser, oldest first; empty from a core that keeps none.
  bookmarks: Bookmark[]
  // Bumped when core says the browser history changed, so what shows it asks again.
  browserHistoryVersion: number
  // The user's own chat commands, oldest first; empty from a core that keeps none.
  chatCommands: SavedChatCommand[]
  // Unified cross-agent coding rules, ordered by sortOrder; loaded lazily when enabled or opened in Settings.
  codingRules: CodingRule[]
  // Frozen stage rule snapshots & read-only native files per conversation, asked lazily when coding rules are on.
  conversationRuleSnapshots: Record<string, ConversationRuleSnapshots>
  // The skills repositories core installed; empty from a core without a library.
  skillRepos: SkillRepo[]
  // The user's MCP servers (Settings → MCP), on a core that keeps them.
  mcpServers: McpServer[]
  // The user's model providers (Settings → 服务商), on a core that keeps them.
  modelProviders: ModelProvider[]
  // Model provider ids currently running an on-demand New API quota refresh.
  refreshingProviderQuotas: string[]
  login: LoginState | null
}

export const useCore = create<CoreState>()(() => ({
  connection: 'connecting',
  connectionError: null,
  rpc: null,
  quotaAlert: null,
  pluginNotification: null,
  providerQuotaAlerts: [],
  workFailure: null,
  sourceRunStopped: null,
  tasks: {},
  conversations: {},
  unseen: {},
  section: 'tasks',
  selectedConversationId: null,
  conversationDraft: false,
  conversationDraftProjects: null,
  conversationDraftIssue: null,
  conversationDraftFrom: null,
  agentProfiles: {},
  agentProfilesUnavailable: false,
  agentGroups: [],
  agentMemories: {},
  agentMemoryProblems: {},
  agentProfilesTab: 'profiles',
  draftProfileId: null,
  squads: {},
  squadRuns: {},
  selectedSquadId: null,
  squadDraft: false,
  squadLaunch: false,
  squadPlan: null,
  discussions: {},
  discussionPresets: [],
  selectedDiscussionId: null,
  pluginPage: null,
  plugins: null,
  discussionDraftFrom: null,
  discussionDraftPreset: null,
  saveDiscussionPresetTarget: null,
  conversationDraftMode: 'single',
  conversationDraftCarry: null,
  taskMemberConversationId: null,
  selectedId: null,
  view: 'detail',
  inspectorOpen: false,
  taskInspectorTab: 'changes',
  taskInspectorPlan: null,
  conversationInspectorOpen: false,
  conversationInspectorTab: 'changes',
  agentCallFocus: null,
  conversationPlan: null,
  gitRevision: 0,
  inspectorFile: null,
  chatReveal: null,
  chatTodoReveal: null,
  browser: null,
  awake: null,
  chatSettings: null,
  chatSettingsStatus: 'loading',
  agentCli: {},
  environment: null,
  environmentLoadFailed: false,
  newTaskOpen: false,
  newTaskDraft: null,
  taskLaunchId: null,
  startingTasks: [],
  settingsOpen: false,
  settingsSection: null,
  settingsCodingRulesProject: null,
  inboxOpen: false,
  inboxTab: null,
  gitPanelOpen: false,
  gitMaximized: false,
  gitLocation: null,
  worktreesOpen: false,
  routinesOpen: false,
  routinesTab: 'routines',
  overviewOpen: true,
  guideOpen: false,
  overviewView: 'now',
  overviewFilter: null,
  overviewScroll: 0,
  attentionSummaryMode: null,
  attentionSummaryLoading: true,
  attentionSummaryError: null,
  schedules: [],
  routines: [],
  error: null,
  usage: null,
  accountUsage: [],
  accounts: null,
  usageCardAgent: null,
  sources: null,
  sourceUpdates: {},
  sourceWriteback: {},
  pullRequests: {},
  inboxes: {},
  terminals: [],
  terminalPanelOpen: false,
  terminalMaximized: false,
  portsPanelOpen: false,
  portsMaximized: false,
  filesPanelOpen: false,
  filesMaximized: false,
  filesFolders: null,
  search: null,
  browserPanelOpen: false,
  browserMaximized: false,
  panelWindows: [],
  utilityPanelOrder: [],
  pluginPanelMaximized: null,
  activeTerminalId: null,
  terminalCommands: [],
  bookmarks: [],
  browserHistoryVersion: 0,
  chatCommands: [],
  codingRules: [],
  conversationRuleSnapshots: {},
  skillRepos: [],
  mcpServers: [],
  modelProviders: [],
  refreshingProviderQuotas: [],
  login: null
}))

// A page replacing the chat should get the whole workspace. Tools can still be opened there
// explicitly, for example the terminal while installing an agent from settings.
function nonChatPage(s: CoreState): string | null {
  if (s.settingsOpen) return 'settings'
  if (s.overviewOpen) return 'overview'
  if (s.inboxOpen) return 'inbox'
  if (s.worktreesOpen) return 'worktrees'
  if (s.routinesOpen) return 'routines'
  if (s.section === 'squads') return 'agents'
  if (s.section === 'plugin') return 'plugin'
  if (s.section === 'discussions') return s.selectedDiscussionId ? null : 'discussions'
  if (s.section === 'conversations') return s.selectedConversationId || s.conversationDraft ? null : 'conversations'
  return s.selectedId && s.view === 'chat' ? null : s.selectedId ? 'task-detail' : 'tasks'
}

// One side of the room beside the content at a time: the terminal, ports or files panel, or an inspector.
useCore.subscribe((next, previous) => {
  const page = nonChatPage(next)
  if (page !== null && page !== nonChatPage(previous)) {
    useCore.setState({ ...utilityPanels(next, [], false), inspectorOpen: false, conversationInspectorOpen: false, chatTodoReveal: null })
    return
  }
  const patch = exclusivePanels(next, previous)
  if (patch) useCore.setState(patch)
})

// A started task opens on its chat until it is closed: that is where the work happens. One under
// review opens with the inspector showing what the agent changed.
export function selectTask(id: string | null, view?: TaskView): void {
  const s = useCore.getState()
  const task = id ? s.tasks[id] : undefined
  const origin = task?.sourceInvestigationConversationId
  if (view !== 'detail' && task?.sourceInvestigationOnly && origin && !s.conversations[origin]?.taskId) {
    selectConversation(origin)
    return
  }
  useCore.setState((s) => {
    const task = id ? s.tasks[id] : undefined
    const review = task?.status === 'review'
    const chat = view ? view === 'chat' && Boolean(task?.conversationId) : task?.conversationId && task.status !== 'done' && task.status !== 'abandoned'
    return {
      selectedId: id,
      // Opening its chat is looking at the reply its row marked as new.
      ...(chat && task?.conversationId ? { unseen: withoutUnseen(s.unseen, task.conversationId) } : {}),
      taskMemberConversationId: null,
      inspectorFile: s.section === 'tasks' && s.selectedId === id ? s.inspectorFile : null,
      chatTodoReveal: s.section === 'tasks' && s.selectedId === id ? s.chatTodoReveal : null,
      section: 'tasks',
      inboxOpen: false,
      worktreesOpen: false,
      routinesOpen: false,
      overviewOpen: false,
      settingsOpen: false,
      view: chat ? 'chat' : 'detail',
      inspectorOpen: review || s.inspectorOpen
    }
  })
}

export function setTaskInspectorTab(tab: InspectorTab): void {
  useCore.setState({ taskInspectorTab: tab })
}

export function showTaskChanges(): void {
  useCore.setState({ inspectorOpen: true, taskInspectorTab: 'changes', inspectorFile: null })
}

export function showInspectorFile(kind: InspectorFile['kind'], id: string, project: string, file: string, edit: ChatEdit | null = null): void {
  useCore.setState((s) => ({
    inspectorFile: { kind, id, project, file, revision: (s.inspectorFile?.revision ?? 0) + 1, edit },
    ...(kind === 'task'
      ? { inspectorOpen: true, taskInspectorTab: 'changes' as const }
      : { conversationInspectorOpen: true, conversationInspectorTab: 'changes' as const })
  }))
}

export function revealChatEdit(edit: ChatEdit): void {
  useCore.setState((s) => ({ chatReveal: { ...edit, seq: (s.chatReveal?.seq ?? 0) + 1 } }))
}

export function revealChatTodo(target: TodoLocateTarget): void {
  useCore.setState((s) => ({
    chatTodoReveal: { ...target, seq: (s.chatTodoReveal?.seq ?? 0) + 1 },
    // In a task's squad member view, return to the leader chat that owns the inspector's to-dos.
    ...(s.section === 'tasks' && s.selectedId && s.tasks[s.selectedId]?.conversationId === target.conversationId && s.taskMemberConversationId
      ? { taskMemberConversationId: null } : {})
  }))
}

export function clearChatTodoReveal(seq: number): void {
  useCore.setState((s) => (s.chatTodoReveal?.seq === seq ? { chatTodoReveal: null } : {}))
}

export function clearInspectorFile(): void {
  useCore.setState({ inspectorFile: null })
}

// One of a chat task's plans by item key, or null for its newest.
export function showTaskPlan(key: string | null): void {
  useCore.setState({ inspectorOpen: true, taskInspectorTab: 'plan', taskInspectorPlan: key })
}

// Older cores list only free conversations, so a task's view may still need its summary.
export async function loadConversation(id: string): Promise<void> {
  const conversation = await perform((rpc) => rpc.call('conversations.get', { id }))
  if (conversation) useCore.setState((s) => ({ conversations: { ...s.conversations, [conversation.id]: conversation } }))
}

export function setInspectorOpen(open: boolean): void {
  useCore.setState({ inspectorOpen: open })
}

export function setConversationInspectorOpen(open: boolean): void {
  useCore.setState({ conversationInspectorOpen: open })
}

export function setConversationInspectorTab(tab: InspectorTab): void {
  useCore.setState({ conversationInspectorTab: tab })
}

export function showConversationChanges(): void {
  useCore.setState({ conversationInspectorOpen: true, conversationInspectorTab: 'changes', inspectorFile: null })
}

// One of the conversation's plans by item key, or null for its newest.
export function showConversationPlan(key: string | null): void {
  useCore.setState({ conversationInspectorOpen: true, conversationInspectorTab: 'plan', conversationPlan: key })
}

export function showConversationRules(): void {
  useCore.setState({ conversationInspectorOpen: true, conversationInspectorTab: 'rules' })
}

export function showTaskRules(): void {
  useCore.setState({ inspectorOpen: true, taskInspectorTab: 'rules' })
}

export function openCodingRulesSettings(): void {
  setSettingsOpen(true, 'coding-rules')
}

export function openProjectCodingRules(projectPath: string): void {
  setSettingsOpen(true, 'coding-rules', projectPath)
}

export function showSourceUpdates(target: SourceUpdateTarget): void {
  useCore.setState(target.kind === 'task'
    ? { inspectorOpen: true, taskInspectorTab: 'source' }
    : { conversationInspectorOpen: true, conversationInspectorTab: 'source' })
}

type UtilityPanelState = Pick<CoreState, 'utilityPanelOrder' | 'pluginPanelMaximized' | 'browserPanelOpen' | 'terminalPanelOpen' | 'portsPanelOpen' | 'filesPanelOpen' | 'browserMaximized' | 'terminalMaximized' | 'portsMaximized' | 'filesMaximized' | 'gitPanelOpen' | 'gitMaximized'>

// The browser, terminal and ports panels as the dock's order says, which is what decides: those in
// it are open, and a maximized one stays so only while it is, and only if asked to.
function utilityPanels(s: CoreState, order: UtilityPanelKind[], keepMaximized: boolean): UtilityPanelState {
  const open = (panel: UtilityPanelKind) => order.includes(panel)
  return {
    utilityPanelOrder: order,
    pluginPanelMaximized: keepMaximized && s.pluginPanelMaximized !== null && open(s.pluginPanelMaximized) ? s.pluginPanelMaximized : null,
    browserPanelOpen: open('browser'),
    terminalPanelOpen: open('terminal'),
    portsPanelOpen: open('ports'),
    filesPanelOpen: open('files'),
    gitPanelOpen: open('git'),
    browserMaximized: keepMaximized && s.browserMaximized && open('browser'),
    terminalMaximized: keepMaximized && s.terminalMaximized && open('terminal'),
    portsMaximized: keepMaximized && s.portsMaximized && open('ports'),
    filesMaximized: keepMaximized && s.filesMaximized && open('files'),
    gitMaximized: keepMaximized && s.gitMaximized && open('git')
  }
}

function openPanels(s: CoreState): UtilityPanelsOpen {
  return { browser: s.browserPanelOpen, terminal: s.terminalPanelOpen, ports: s.portsPanelOpen, files: s.filesPanelOpen, git: s.gitPanelOpen }
}

export function maximizedUtilityPanel(s: CoreState): UtilityPanelKind | undefined {
  return s.pluginPanelMaximized && s.utilityPanelOrder.includes(s.pluginPanelMaximized)
    ? s.pluginPanelMaximized
    : s.browserPanelOpen && s.browserMaximized
    ? 'browser'
    : s.terminalPanelOpen && s.terminalMaximized
      ? 'terminal'
      : s.portsPanelOpen && s.portsMaximized
        ? 'ports'
        : s.filesPanelOpen && s.filesMaximized
          ? 'files'
          : s.gitPanelOpen && s.gitMaximized
            ? 'git'
            : undefined
}

// One panel brought up: below what is open, the top one going past two, and no other left
// maximized over it. Nothing changes for one already up.
export function shownUtilityPanel(s: CoreState, panel: UtilityPanelKind): Partial<UtilityPanelState> {
  if (isPluginPanel(panel) ? s.utilityPanelOrder.includes(panel) : openPanels(s)[panel]) return {}
  return utilityPanels(s, openUtilityPanel(s.utilityPanelOrder, openPanels(s), panel), false)
}

export function hiddenUtilityPanel(s: CoreState, panel: UtilityPanelKind): UtilityPanelState {
  return utilityPanels(s, visibleUtilityPanelOrder(s.utilityPanelOrder, openPanels(s)).filter((each) => each !== panel), true)
}

function panelIsOut(kind: PanelKind): boolean {
  return useCore.getState().panelWindows.includes(kind)
}

// Opens the browser panel on a conversation's tab: the one it has, or the one about to appear.
export function showBrowserPanel(conversationId: string | null): void {
  if (panelIsOut('browser')) {
    focusPanelWindow('browser')
    if (conversationId) sendPanelCommand('browser', { type: 'focus-conversation', conversationId })
    return
  }
  useCore.setState((s) => shownUtilityPanel(s, 'browser'))
}

// Opens the browser panel on one tab, from the page's card in the chat.
export function showBrowserTab(tabId: string, scope?: string): void {
  if (panelIsOut('browser')) {
    focusPanelWindow('browser')
    sendPanelCommand('browser', { type: 'focus-tab', tabId })
    return
  }
  useCore.setState((s) => shownUtilityPanel(s, 'browser'))
  focusBrowserTab(tabId, scope)
}

// A new terminal starts in the folder of whatever the user is looking at: a task's worktree, a
// conversation's project. Core falls back to home.
function contextFolder(s: CoreState): string | undefined {
  if (s.section === 'plugin') return undefined
  if (s.section === 'discussions') return (s.selectedDiscussionId ? s.discussions[s.selectedDiscussionId] : undefined)?.projectPaths[0]
  if (s.section === 'conversations') {
    const conversation = s.selectedConversationId ? s.conversations[s.selectedConversationId] : undefined
    return conversation && !conversation.managedWorkspace ? conversation.workspacePath : undefined
  }
  const repo = (s.selectedId ? s.tasks[s.selectedId] : undefined)?.repos[0]
  return repo ? repo.worktreePath ?? repo.path : undefined
}

// Keeps the tab the user was on while it exists, else the newest one.
function activeAmong(id: string | null, terminals: readonly Terminal[]): string | null {
  return terminals.some((terminal) => terminal.id === id) ? id : terminals.at(-1)?.id ?? null
}

export async function openTerminal(cwd = contextFolder(useCore.getState())): Promise<Terminal | null> {
  const colorPrompt = useCore.getState().rpc?.features.includes('terminal-color-prompt') ? { colorPrompt: usePreferences.getState().colorPrompt } : {}
  const terminal = await perform((rpc) => rpc.call('terminals.open', { cwd, ...colorPrompt }))
  if (terminal) showTerminalOf(terminal)
  return terminal
}

export async function refreshAgentCli(agent?: AgentKind, refresh = false): Promise<void> {
  const statuses = await perform((rpc) => rpc.call('system.agentCliStatus', { agent, refresh }))
  if (statuses) useCore.setState((s) => ({ agentCli: mergeCliStatuses(s.agentCli, statuses) }))
}

export async function upgradeAgentCli(agent: AgentKind): Promise<void> {
  const result = await perform((rpc) => rpc.call('system.upgradeAgentCli', { agent }))
  if (!result) return
  useCore.setState((s) => ({ agentCli: mergeCliStatuses(s.agentCli, [result.status]) }))
  if (result.terminal) {
    const terminal = result.terminal
    useCore.setState((s) => ({ terminals: s.terminals.some((each) => each.id === terminal.id) ? s.terminals : [...s.terminals, terminal] }))
    showTerminal(terminal.id)
  }
}

export async function cancelAgentCliUpgrade(agent: AgentKind): Promise<void> {
  const status = await perform((rpc) => rpc.call('system.cancelAgentCliUpgrade', { agent }))
  if (status) useCore.setState((s) => ({ agentCli: mergeCliStatuses(s.agentCli, [status]) }))
}

export async function installAgentCli(agent: AgentKind): Promise<Terminal | null> {
  const terminal = await perform((rpc) => rpc.call('system.installAgentCli', { agent }))
  if (terminal) showTerminalOf(terminal)
  return terminal
}

// Before an update on Windows or macOS, which needs every agent process gone: the idle ones go now, as they
// would after their idle wait. A core without it leaves them, and the install names them.
export async function releaseIdleChats(): Promise<void> {
  if (!useCore.getState().rpc?.features.includes('release-idle-chats')) return
  await perform((rpc) => rpc.call('conversations.releaseIdle', {}))
}

// The list updates when core says so, through terminals.changed.
export function closeTerminal(id: string): void {
  void perform((rpc) => rpc.call('terminals.close', { id }))
}

// Stopped, not closed: each tab keeps what it printed. Not waited on, as a command may take a while to end.
export function stopTerminals(terminals: readonly Terminal[]): void {
  for (const { id, conversationId } of terminals) {
    if (conversationId) void perform((rpc) => rpc.call('terminals.stop', { conversationId, id }))
  }
}

export function selectTerminal(id: string): void {
  useCore.setState({ activeTerminalId: id })
}

// Brings up the panel on one terminal, as an agent's tool card does for the command it started.
export function showTerminal(id: string): void {
  if (panelIsOut('terminal')) {
    focusPanelWindow('terminal')
    sendPanelCommand('terminal', { type: 'select-terminal', id })
    return
  }
  useCore.setState((s) => ({ activeTerminalId: id, ...shownUtilityPanel(s, 'terminal') }))
}

// Opening the panel with nothing in it starts a shell right away. A panel in its own window is
// closed instead, and the shell keeps running.
export async function toggleTerminalPanel(): Promise<void> {
  if (panelIsOut('terminal')) {
    closePanelWindow('terminal')
    return
  }
  const { terminalPanelOpen, terminals } = useCore.getState()
  const open = !terminalPanelOpen
  useCore.setState((s) => (open ? shownUtilityPanel(s, 'terminal') : hiddenUtilityPanel(s, 'terminal')))
  if (open && terminals.length === 0) await openTerminal()
}

// A plugin's panel (a view with slot 'panel'): open or put away, as a built-in one is.
export function togglePluginPanel(plugin: string, view: string): void {
  const kind = pluginPanelKind(plugin, view)
  useCore.setState((s) => (s.utilityPanelOrder.includes(kind) ? hiddenUtilityPanel(s, kind) : shownUtilityPanel(s, kind)))
}

export function setPluginPanelMaximized(kind: PluginPanelKind, maximized: boolean): void {
  useCore.setState((s) => (maximized && s.utilityPanelOrder.includes(kind) ? { pluginPanelMaximized: kind } : s.pluginPanelMaximized === kind ? { pluginPanelMaximized: null } : {}))
}

export function togglePortsPanel(): void {
  useCore.setState((s) => (s.portsPanelOpen ? hiddenUtilityPanel(s, 'ports') : shownUtilityPanel(s, 'ports')))
}

export function setPortsMaximized(maximized: boolean): void {
  useCore.setState({ portsMaximized: maximized, ...(maximized ? { gitMaximized: false, terminalMaximized: false, browserMaximized: false, filesMaximized: false } : {}) })
}

// The list updates when core says so, through terminalCommands.changed.
export function saveTerminalCommand(params: RpcParams<'terminalCommands.save'>): Promise<TerminalCommand | null> {
  return perform((rpc) => rpc.call('terminalCommands.save', params))
}

export function deleteTerminalCommand(id: string): void {
  void perform((rpc) => rpc.call('terminalCommands.delete', { id }))
}

// The list updates when core says so, through bookmarks.changed.
export function addBookmark(fields: BookmarkFields): void {
  void perform((rpc) => rpc.call('bookmarks.add', fields))
}

export function deleteBookmark(id: string): void {
  void perform((rpc) => rpc.call('bookmarks.delete', { id }))
}

// In slices, so a browser's thousands of bookmarks stay well under a message's size.
const IMPORT_SLICE = 500
export async function importBookmarks(bookmarks: readonly BookmarkFields[]): Promise<BookmarkImport | null> {
  const total: BookmarkImport = { added: 0, skipped: 0 }
  for (let at = 0; at < bookmarks.length; at += IMPORT_SLICE) {
    const slice = bookmarks.slice(at, at + IMPORT_SLICE)
    const result = await perform((rpc) => rpc.call('bookmarks.import', { bookmarks: slice }))
    if (!result) return null
    total.added += result.added
    total.skipped += result.skipped
  }
  return total
}

// The list updates when core says so, through chatCommands.changed.
export function saveChatCommand(params: RpcParams<'chatCommands.save'>): Promise<SavedChatCommand | null> {
  return perform((rpc) => rpc.call('chatCommands.save', params))
}

export function pinChatCommand(id: string, pinned: boolean): void {
  void perform((rpc) => rpc.call('chatCommands.pin', { id, pinned }))
}

export function deleteChatCommand(id: string): void {
  void perform((rpc) => rpc.call('chatCommands.delete', { id }))
}

export function saveCodingRule(params: RpcParams<'codingRules.save'>): Promise<CodingRule | null> {
  return perform((rpc) => rpc.call('codingRules.save', params))
}

export async function deleteCodingRule(id: string): Promise<boolean> {
  const result = await perform((rpc) => rpc.call('codingRules.delete', { id }))
  return Boolean(result)
}

export function reorderCodingRules(ids: string[]): Promise<CodingRule[] | null> {
  return perform((rpc) => rpc.call('codingRules.reorder', { ids }))
}

export async function previewCodingRules(params: RpcParams<'codingRules.preview'>): Promise<CodingRulesPreview | null> {
  const { rpc } = useCore.getState()
  if (!rpc || !rpc.features.includes('coding-rules')) return null
  try {
    return await rpc.call('codingRules.preview', params)
  } catch {
    return null
  }
}

export function readNativeCodingRuleFile(
  path: string,
  projectPaths?: readonly string[]
): Promise<RpcResult<'codingRules.readNativeFile'> | null> {
  return perform((rpc) => rpc.call('codingRules.readNativeFile', {
    path,
    ...(projectPaths && projectPaths.length > 0 ? { projectPaths: [...projectPaths] } : {})
  }))
}

export function setTerminalMaximized(maximized: boolean): void {
  useCore.setState({ terminalMaximized: maximized, ...(maximized ? { gitMaximized: false, browserMaximized: false, portsMaximized: false, filesMaximized: false } : {}) })
}

export function toggleBrowserPanel(): void {
  if (panelIsOut('browser')) {
    closePanelWindow('browser')
    return
  }
  useCore.setState((s) => (s.browserPanelOpen ? hiddenUtilityPanel(s, 'browser') : shownUtilityPanel(s, 'browser')))
}

export function setBrowserMaximized(maximized: boolean): void {
  useCore.setState({ browserMaximized: maximized, ...(maximized ? { gitMaximized: false, terminalMaximized: false, portsMaximized: false, filesMaximized: false } : {}) })
}

export function setFilesMaximized(maximized: boolean): void {
  useCore.setState({ filesMaximized: maximized, ...(maximized ? { gitMaximized: false, terminalMaximized: false, portsMaximized: false, browserMaximized: false } : {}) })
}

export function toggleFilesPanel(): void {
  if (panelIsOut('files')) {
    closePanelWindow('files')
    return
  }
  useCore.setState((s) => (s.filesPanelOpen ? hiddenUtilityPanel(s, 'files') : shownUtilityPanel(s, 'files')))
}

// What the user is looking at, which the files panel follows: a key that changes when they look
// elsewhere, and the folders it has, null where it has none (a page, or nothing selected).
export function filesContext(s: CoreState): { key: string; scope: FileScope | null } {
  if (s.settingsOpen || s.overviewOpen || s.inboxOpen || s.worktreesOpen || s.routinesOpen || s.section === 'plugin') return { key: 'page', scope: null }
  if (s.section === 'discussions') {
    const discussion = s.selectedDiscussionId ? s.discussions[s.selectedDiscussionId] : undefined
    return { key: `discussion:${s.selectedDiscussionId ?? ''}`, scope: discussion?.projectPaths.length ? { conversationId: null, roots: discussion.projectPaths } : null }
  }
  if (s.section === 'conversations') {
    const conversation = s.selectedConversationId ? s.conversations[s.selectedConversationId] : undefined
    return { key: `conversation:${s.selectedConversationId ?? ''}`, scope: conversation ? { conversationId: conversation.id, roots: conversation.projectPaths } : null }
  }
  const task = s.selectedId ? s.tasks[s.selectedId] : undefined
  const conversation = task?.conversationId ? s.conversations[task.conversationId] : undefined
  const scope: FileScope | null = conversation ? { conversationId: conversation.id, roots: conversation.projectPaths }
    : task?.repos.length ? { conversationId: null, roots: task.repos.map((repo) => repo.worktreePath ?? repo.path) } : null
  return { key: `task:${s.selectedId ?? ''}`, scope }
}

// The folders the files panel shows: the ones the user picked while they look at the same thing,
// else those of what they look at.
export function filesScope(s: CoreState): FileScope | null {
  const context = filesContext(s)
  return s.filesFolders?.context === context.key ? s.filesFolders.scope : context.scope
}

// A scope as two plain values, so components re-render only when it changes.
function useScope(select: (s: CoreState) => FileScope | null): FileScope | null {
  const conversationId = useCore((s) => select(s)?.conversationId ?? null)
  const roots = useCore((s) => select(s)?.roots.join('\0') ?? null)
  return useMemo(() => roots === null ? null : { conversationId, roots: roots ? roots.split('\0') : [] }, [conversationId, roots])
}

export function useFilesScope(): FileScope | null {
  return useScope(filesScope)
}

export function useFilesContextScope(): FileScope | null {
  return useScope((s) => filesContext(s).scope)
}

export function openSearch(category: SearchCategory = 'all'): void {
  useCore.setState({ search: category })
}

export function closeSearch(): void {
  useCore.setState({ search: null })
}

// Opens the files panel, on `scope` when given (null: follow what the user looks at).
export function showFilesPanel(scope?: FileScope | null): void {
  if (panelIsOut('files')) {
    focusPanelWindow('files')
    sendPanelCommand('files', scope === undefined ? { type: 'show-files' } : { type: 'show-files', scope: scope && { conversationId: scope.conversationId, roots: [...scope.roots] } })
    return
  }
  useCore.setState((s) => {
    const context = filesContext(s)
    const follows = scope === undefined ? {} : {
      filesFolders: scope && (!context.scope || fileScopeKey(scope) !== fileScopeKey(context.scope)) ? { scope, context: context.key } : null
    }
    return { ...follows, ...shownUtilityPanel(s, 'files') }
  })
}

export function selectConversation(id: string | null): void {
  const s = useCore.getState()
  const conversation = id ? s.conversations[id] : undefined
  if (conversation?.taskId && s.tasks[conversation.taskId]?.sourceInvestigationConversationId === id) {
    selectTask(conversation.taskId, 'chat')
    return
  }
  const current = s.section === 'conversations' ? s.selectedConversationId : null
  setSplitPanes(panesAfterSelect(savedPanes(), current, id))
  useCore.setState((s) => {
    const { [id ?? '']: _seen, ...unseen } = s.unseen
    return { selectedConversationId: id, section: 'conversations', inspectorFile: s.section === 'conversations' && s.selectedConversationId === id ? s.inspectorFile : null, chatTodoReveal: s.section === 'conversations' && s.selectedConversationId === id ? s.chatTodoReveal : null, settingsOpen: false, worktreesOpen: false, routinesOpen: false, overviewOpen: false, inboxOpen: false, conversationDraft: false, unseen }
  })
  if (id) markRoutineRunSeen(id)
}

function savedPanes(): SplitPanes | null {
  return splitPanesOf(usePreferences.getState().splitPanes)
}

function setSplitPanes(panes: SplitPanes | null): void {
  const saved = usePreferences.getState().splitPanes
  if (panes ? saved[0] !== panes[0] || saved[1] !== panes[1] : saved.length > 0) usePreferences.setState({ splitPanes: panes ? [...panes] : [] })
}

// The two conversations side by side while one of them is in front; otherwise null.
export function useSplitPanes(): SplitPanes | null {
  const saved = usePreferences((p) => p.splitPanes)
  const current = useCore((s) => (s.section === 'conversations' ? s.selectedConversationId : null))
  const exists = useCore((s) => saved.every((id) => s.conversations[id]))
  const panes = useMemo(() => splitPanesOf(saved), [saved, getLocale()])
  return exists ? shownPanes(panes, current) : null
}

function visiblePanes(s: CoreState): SplitPanes | null {
  return s.section === 'conversations' ? shownPanes(savedPanes(), s.selectedConversationId) : null
}

// Opens a conversation beside the one in front, which stays where it is; the new one comes forward.
export function openBeside(id: string): void {
  const s = useCore.getState()
  const current = s.section === 'conversations' ? s.selectedConversationId : null
  const panes = panesBeside(savedPanes(), current, id)
  if (!panes) return
  setSplitPanes(panes)
  selectConversation(id)
}

// Closing one column leaves the other on its own, remembered for ⌘\ to bring the pair back.
export function closeSplitPane(id: string): void {
  const panes = visiblePanes(useCore.getState())
  if (!panes) return
  usePreferences.setState({ splitPanes: [], splitLast: [...panes] })
  selectConversation(closePane(panes, id))
}

// ⌘\: two side by side become the one in front; one becomes a pair again with its last partner.
export function toggleSplit(): void {
  const s = useCore.getState()
  const panes = visiblePanes(s)
  const current = s.section === 'conversations' ? s.selectedConversationId : null
  if (panes && current) {
    closeSplitPane(panes[0] === current ? panes[1] : panes[0])
    return
  }
  if (!current) return
  const restored = restorePanes(current, usePreferences.getState().splitLast, s.conversations)
  if (restored) setSplitPanes(restored)
}

// ⌘1 / ⌘2: the column to bring to the front, its input taking the keyboard.
export function focusSplitPane(index: 0 | 1): boolean {
  const panes = visiblePanes(useCore.getState())
  if (!panes) return false
  selectConversation(panes[index])
  focusPaneInput(index)
  return true
}

export function focusPaneInput(index: 0 | 1): void {
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-split-pane="${index + 1}"] .chat-dock-composer .chat-input`)?.focus())
}

// Opening a routine's conversation looks at its run history, including repeated runs in one chat;
// core keeps that, so every window and the dock count agree. Runs sent into an agent's home
// conversation are looked at there too. Harmless on any other conversation.
export function markRoutineRunSeen(conversationId: string): void {
  const { conversations, routines, rpc } = useCore.getState()
  if (!rpc?.features.includes('routines')) return
  const own = Boolean(conversations[conversationId]?.routineId)
  const homed = routines.flatMap(({ lastRun }) => (lastRun && lastRun.conversationId === conversationId && !lastRun.seenAt && lastRun.finishedAt != null ? [lastRun.id] : []))
  if (!own && homed.length === 0) return
  if (rpc.features.includes('routine-conversation-mode')) {
    void rpc.call('routines.markConversationSeen', { id: conversationId }).catch(() => {})
  } else {
    for (const runId of own ? [conversationId] : homed) void rpc.call('routines.markSeen', { runId }).catch(() => {})
  }
}

// Conversations currently open in front of the user inside the main window (including split panes
// and an active task's chat or inspected squad member chat). Empty while a full-pane view covers them.
export function visibleConversationIds(
  s: Pick<
    CoreState,
    | 'section'
    | 'selectedConversationId'
    | 'selectedId'
    | 'view'
    | 'taskMemberConversationId'
    | 'tasks'
    | 'conversations'
    | 'settingsOpen'
    | 'worktreesOpen'
    | 'routinesOpen'
    | 'overviewOpen'
    | 'inboxOpen'
    | 'conversationDraft'
  >,
  splitPanes?: readonly string[]
): ReadonlySet<string> {
  const ids = new Set<string>()
  if (s.settingsOpen || s.worktreesOpen || s.routinesOpen || s.overviewOpen || s.inboxOpen) return ids
  if (s.section === 'conversations') {
    if (s.conversationDraft) return ids
    if (s.selectedConversationId) ids.add(s.selectedConversationId)
    const panes = shownPanes(splitPanes !== undefined ? splitPanesOf(splitPanes) : savedPanes(), s.selectedConversationId)
    if (panes) {
      for (const id of panes) if (s.conversations[id]) ids.add(id)
    }
  } else if (s.section === 'tasks' && s.view === 'chat' && s.selectedId !== null) {
    const task = s.tasks[s.selectedId]
    if (s.taskMemberConversationId) {
      if (s.conversations[s.taskMemberConversationId]) ids.add(s.taskMemberConversationId)
    } else if (task?.conversationId) {
      ids.add(task.conversationId)
    } else {
      const owned = Object.values(s.conversations).find((c) => c.taskId === s.selectedId && !isHelper(c))
      if (owned) ids.add(owned.id)
    }
  }
  return ids
}

// A turn that was going and is now over, in a conversation the user is not looking at. A
// routine's conversation is left out: core keeps whether its run was looked at.
function finishedUnseen(s: CoreState, previous: Conversation | undefined, next: Conversation): boolean {
  if (next.delegation?.open || isHelper(next) || next.routineId || next.discussionId || next.squadRunId || next.parentConversationId) return false
  // Both columns of a split are in view: neither one finishing is news. Nor is a task's chat open.
  const looking = s.section === 'conversations' && (s.selectedConversationId === next.id || Boolean(visiblePanes(s)?.includes(next.id)))
    || s.section === 'tasks' && s.view === 'chat' && s.selectedId !== null && s.tasks[s.selectedId]?.conversationId === next.id
  return previous !== undefined && conversationFinished(previous, next) && !looking
}

// An issue as the new-conversation page shows it: which inbox it is in, and what to call it.
export type DraftIssue = { provider: string; instance: string; key: string; title: string; url: string; source: string }

// `projects`: what the page starts with, as from a project's group; without, it starts with none.
// `issue`: the inbox issue the conversation is opened to look into.
export function openConversationDraft(projects?: readonly string[], issue: DraftIssue | null = null, from: CoreState['conversationDraftFrom'] = null, profileId: string | null = null): void {
  useCore.setState((s) => ({ selectedConversationId: null, section: 'conversations', settingsOpen: false, worktreesOpen: false, routinesOpen: false, overviewOpen: false, inboxOpen: false, conversationDraft: true, conversationDraftMode: 'single', conversationDraftCarry: null, conversationDraftProjects: projects ? { paths: [...projects] } : null, conversationDraftIssue: issue, conversationDraftFrom: from, discussionDraftFrom: null, discussionDraftPreset: null, draftProfileId: reusableAgentProfile(s.agentProfiles, profileId ?? from?.configuration.profileId, from?.configuration.agent)?.id ?? null }))
}

export function reusableAgentProfile(profiles: Readonly<Record<string, AgentProfile>>, profileId: string | null | undefined, agent?: AgentKind): AgentProfile | null {
  const profile = profileId ? profiles[profileId] : null
  return profile && profile.archivedAt === null && !forChannels(profile) && (!agent || profile.agent === agent) ? profile : null
}

export function reusableAgentAccount(accounts: AgentAccounts | null, agent: AgentKind, account: string | null | undefined, modelProvider: string | null | undefined): string | null {
  if (!account || modelProvider) return null
  if (accounts && !accounts.accounts.some((each) => each.agent === agent && each.id === account)) return null
  return account
}

export function conversationDraftKey(draftProfileId: string | null, from: CoreState['conversationDraftFrom']): string {
  return from ? `${from.key}:${draftProfileId ?? ''}` : draftProfileId ?? 'blank'
}

export type DraftMode = 'single' | 'group'
// format: the group chat format the page is to start set to, where one is asked for.
export type DraftCarry = { text: string; projects: readonly string[]; agent: AgentKind | null; modelProvider?: string | null; model: string | null; format?: DiscussionFormat }

// The new page switching between one agent and a group chat, taking along what was written.
export function switchDraftMode(mode: DraftMode, carry: DraftCarry): void {
  useCore.setState({ conversationDraftMode: mode, conversationDraftCarry: { ...carry, projects: [...carry.projects] }, discussionDraftFrom: null, discussionDraftPreset: null })
}

export function useSourceInvestigateSupported(): boolean {
  return useCore((state) => state.rpc?.features.includes('source-investigate') ?? false)
}

export function closeConversationDraft(): void {
  openOverview()
}

const PAGES_CLOSED = { settingsOpen: false, worktreesOpen: false, routinesOpen: false, overviewOpen: false, inboxOpen: false } as const

export function selectSquad(id: string | null, draft = false): void {
  useCore.setState({ section: 'squads', agentProfilesTab: 'squads', selectedSquadId: id, squadDraft: draft, ...PAGES_CLOSED })
}

export function openDiscussionPresets(): void {
  useCore.setState({ section: 'squads', agentProfilesTab: 'discussions', selectedSquadId: null, squadDraft: false, ...PAGES_CLOSED })
}

// A plugin's page, full size in the main pane. Whatever else is selected stays so, for leaving it.
export function openPluginPage(plugin: string, page: string): void {
  useCore.setState({ section: 'plugin', pluginPage: { plugin, page }, ...PAGES_CLOSED })
}

// Back to the conversations, as they were before the page opened.
export function leavePluginPage(): void {
  useCore.setState((s) => s.section === 'plugin' ? { section: 'conversations', pluginPage: null } : { pluginPage: null })
}

// The plugins as core says they are now; a page whose plugin was disabled or removed, or no longer
// ships it, closes.
export function receivePlugins(plugins: PluginInfo[]): void {
  forgetPluginPageFiles()
  // A plugin's panel goes with its view: disabled, removed, or no longer declared.
  useCore.setState((s) => {
    const order = withoutGonePluginPanels(s.utilityPanelOrder, plugins)
    return order.length === s.utilityPanelOrder.length ? { plugins } : { plugins, ...utilityPanels(s, order, true) }
  })
  const { pluginPage } = useCore.getState()
  if (pluginPage && !findPluginPage(plugins, pluginPage)) leavePluginPage()
  // The themes and palettes they ship, which this window holds rather than core.
  void syncPluginLooks(plugins, useCore.getState().rpc)
}

export function usePluginPagesSupported(): boolean {
  return useCore((state) => state.rpc?.features.includes('plugin-pages') ?? false)
}

export function useSquadsSupported(): boolean {
  return useCore((state) => state.rpc?.features.includes('squads') ?? false)
}

export function selectDiscussion(id: string | null): void {
  useCore.setState({ selectedDiscussionId: id, section: 'discussions', conversationDraft: false, ...PAGES_CLOSED })
}

// The new page set to a group chat on `text`, with the members and projects of `from`, in `format`
// where one is asked for: going on from what a group chat produced.
export function openDiscussionDraftWith(from: Discussion, text: string, format?: DiscussionFormat): void {
  openDiscussionDraft(from)
  useCore.setState({ conversationDraftCarry: { text, projects: [...from.projectPaths], agent: null, model: null, ...(format ? { format } : {}) } })
}

// The new page, set to a group chat. from: a group whose members, projects and options it starts with.
export function openDiscussionDraft(from?: Discussion): void {
  useCore.setState({ selectedConversationId: null, selectedDiscussionId: null, section: 'conversations', conversationDraft: true, conversationDraftMode: 'group', conversationDraftCarry: null, conversationDraftProjects: null, conversationDraftIssue: null, conversationDraftFrom: null, discussionDraftFrom: from ? { discussion: from } : null, discussionDraftPreset: null, draftProfileId: null, ...PAGES_CLOSED })
}

// Opens a fresh group chat draft prefilled from a saved config. Topic and projects stay per-session.
export function openDiscussionDraftPreset(preset: DiscussionPreset): void {
  useCore.setState({ selectedConversationId: null, selectedDiscussionId: null, section: 'conversations', conversationDraft: true, conversationDraftMode: 'group', conversationDraftCarry: null, conversationDraftProjects: null, conversationDraftIssue: null, conversationDraftFrom: null, discussionDraftFrom: null, discussionDraftPreset: { key: crypto.randomUUID(), preset }, draftProfileId: null, ...PAGES_CLOSED })
}

export function openSaveDiscussionPreset(discussion: Discussion): void {
  useCore.setState({ saveDiscussionPresetTarget: discussion })
}

export function closeSaveDiscussionPreset(): void {
  useCore.setState({ saveDiscussionPresetTarget: null })
}

// Whether core runs group chats (discussions.*).
export function useDiscussionsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('discussions') ?? false)
}

// Whether core files saved agents under groups (agentGroups.*).
export function useAgentGroupsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('agent-groups') ?? false)
}

// Whether core saves and lists reusable group chat configs (discussionPresets.*).
export function useDiscussionPresetsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('discussion-presets') ?? false)
}

// Whether core runs group chats as other than a round table: a review (Discussion.format).
export function useDiscussionFormatsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('discussion-formats') ?? false)
}

// Whether core runs a free group chat (Discussion.format free).
export function useDiscussionFreeSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('discussion-free') ?? false)
}

// A core that lets members join and leave a group chat midway, and one that changes its projects.
export function useDiscussionMembersSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('discussion-members') ?? false)
}

export function useDiscussionProjectsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('discussion-projects') ?? false)
}

export function useDiscussionRequirementsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('discussion-requirements') ?? false)
}

export function useDiscussionModelProvidersSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('discussion-model-providers') ?? false)
}

// Whether each member's permission mode is picked with it (DiscussionMemberFields.permissionMode).
export function useDiscussionProfilesSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('discussion-profiles') ?? false)
}

export function useDiscussionMemberModesSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('discussion-member-modes') ?? false)
}

// Whether each develop member of a team has its own permission mode (SquadMember.permissionMode);
// an older core drops it on save and starts the team in one mode its developers share.
export function useSquadMemberModesSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('squad-member-modes') ?? false)
}

// Whether core writes a commit message with the target's agent (git.commitMessage).
export function useCommitMessageSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('commit-message') ?? false)
}

// Whether core translates a reply with the conversation's agent (conversations.translate).
export function useTranslateSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('translate') ?? false)
}

// Whether core generates batched danmaku commentary with a small model (danmaku.generate).
export function useDanmakuSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('danmaku') ?? false)
}

// Silent background call: never raises a global ErrorToast so commentary degrades smoothly to local lines.
export async function generateDanmaku(params: RpcParams<'danmaku.generate'>): Promise<RpcResult<'danmaku.generate'> | null> {
  const rpc = useCore.getState().rpc
  if (!rpc || !rpc.features.includes('danmaku')) return null
  try {
    return await rpc.call('danmaku.generate', params)
  } catch {
    return null
  }
}

export async function loadDanmakuCorpus(params: RpcParams<'danmaku.corpus'> = {}): Promise<RpcResult<'danmaku.corpus'> | null> {
  const rpc = useCore.getState().rpc
  if (!rpc || !rpc.features.includes('danmaku')) return null
  try {
    return await rpc.call('danmaku.corpus', params)
  } catch {
    return null
  }
}

export async function loadDanmakuStatus(params: RpcParams<'danmaku.status'> = {}): Promise<RpcResult<'danmaku.status'> | null> {
  const rpc = useCore.getState().rpc
  if (!rpc || !rpc.features.includes('danmaku')) return null
  try {
    return await rpc.call('danmaku.status', params)
  } catch {
    return null
  }
}

export async function clearDanmakuCorpus(params: RpcParams<'danmaku.clearCorpus'> = {}): Promise<RpcResult<'danmaku.clearCorpus'> | null> {
  const rpc = useCore.getState().rpc
  if (!rpc || !rpc.features.includes('danmaku')) return null
  try {
    return await rpc.call('danmaku.clearCorpus', params)
  } catch {
    return null
  }
}

// Whether core puts conversations and group chats away (conversations.setArchived, discussions.setArchived).
export function useConversationArchiveSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('conversation-archive') ?? false)
}

export function useDiscussionArchiveSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('discussion-archive') ?? false)
}

// Whether core cancels and reopens tasks (tasks.cancel, tasks.reopen).
export function useTaskCancelSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('task-cancel') ?? false)
}

// Whether a redo keeps the task, starting it over in place, rather than making a new one.
export function useTaskRedoInPlace(): boolean {
  return useCore((s) => s.rpc?.features.includes('task-redo-in-place') ?? false)
}

// Whether core moves a group chat on to a new topic (discussions.newTopic).
export function useDiscussionTopicsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('discussion-topics') ?? false)
}

// A page of its own, as the overview is: an issue may become a task or be looked into in a
// conversation, so the inbox belongs to neither. The sidebar entry shows a failure in place of the
// count, so opening it then shows that failure.
export function setInboxOpen(open: boolean): void {
  useCore.setState((s) => open
    ? {
        inboxOpen: true,
        inboxTab: activeInboxes(s.sources, s.inboxes).find((entry) => entry.inbox.problem)?.key ?? s.inboxTab,
        section: 'tasks',
        selectedId: null,
        selectedConversationId: null,
        conversationDraft: false,
        settingsOpen: false,
        worktreesOpen: false,
        routinesOpen: false,
        overviewOpen: false
      }
    : OVERVIEW)
}

export function setInboxTab(key: string): void {
  useCore.setState({ inboxTab: key })
}

export function showView(view: TaskView): void {
  useCore.setState((s) => {
    const conversationId = view === 'chat' && s.selectedId ? s.tasks[s.selectedId]?.conversationId : null
    return { view, ...(conversationId ? { unseen: withoutUnseen(s.unseen, conversationId) } : {}) }
  })
}

function withoutUnseen(unseen: CoreState['unseen'], id: string): CoreState['unseen'] {
  const { [id]: _seen, ...rest } = unseen
  return rest
}

export function setTaskStarting(id: string, starting: boolean): void {
  useCore.setState((s) => ({ startingTasks: starting ? [...s.startingTasks.filter((each) => each !== id), id] : s.startingTasks.filter((each) => each !== id) }))
}

// A task's start opens its chat at once: core fetches, lays out a checkout and starts the agent
// before its first message goes, which takes a while. A start that fails, its error shown, goes back
// to the details while the user is still on the task, unless the task already has a chat to show.
export async function openChatWhileStarting(taskId: string, start: () => Promise<unknown>): Promise<boolean> {
  selectTask(taskId)
  useCore.setState({ view: 'chat' })
  setTaskStarting(taskId, true)
  let ok = false
  try {
    ok = Boolean(await start())
    return ok
  } finally {
    setTaskStarting(taskId, false)
    if (!ok) {
      const state = useCore.getState()
      if (state.selectedId === taskId && !state.tasks[taskId]?.conversationId) {
        useCore.setState({ view: 'detail' })
      }
    }
  }
}

export type NewTaskDraft = { title: string; details?: string; repos: readonly string[]; agent: AgentKind | null; squadId?: string | null; profileId?: string | null; sourceDraft?: { conversationId: string; source: TaskSource; draft: SourceTaskDraft } }

export function setNewTaskOpen(open: boolean, draft: NewTaskDraft | null = null): void {
  useCore.setState({ newTaskOpen: open, newTaskDraft: open ? draft : null })
}

export function setSettingsOpen(open: boolean, section: string | null = null, codingRulesProject: string | null = null): void {
  useCore.setState({ settingsOpen: open, settingsSection: section, settingsCodingRulesProject: codingRulesProject, ...(open ? { overviewOpen: false } : {}) })
}

export function openGit(workspace?: string): void {
  if (workspace) setGitLocation(workspace, workspace)
  if (panelIsOut('git')) {
    if (workspace) sendPanelCommand('git', { type: 'show-git', location: { project: workspace, workspace } })
    focusPanelWindow('git')
    return
  }
  useCore.setState((s) => shownUtilityPanel(s, 'git'))
}

export function toggleGitPanel(): void {
  if (panelIsOut('git')) {
    closePanelWindow('git')
    return
  }
  useCore.setState((s) => s.gitPanelOpen ? hiddenUtilityPanel(s, 'git') : shownUtilityPanel(s, 'git'))
}

export function setGitMaximized(maximized: boolean): void {
  useCore.setState({ gitMaximized: maximized, ...(maximized ? { terminalMaximized: false, portsMaximized: false, browserMaximized: false, filesMaximized: false } : {}) })
}

export function setGitLocation(project: string, workspace: string): void {
  useCore.setState({ gitLocation: { project, workspace } })
}

export function setWorktreesOpen(open: boolean): void {
  useCore.setState(open ? { worktreesOpen: true, routinesOpen: false, overviewOpen: false, inboxOpen: false, settingsOpen: false } : OVERVIEW)
}

// The reservations are a tab of the routines' page: what runs once, beside what runs again.
export function setSchedulesOpen(open: boolean): void {
  setRoutinesOpen(open, 'schedules')
}

// Without a tab, the page opens on the one it was left on.
export function openUsageCard(agent: AgentKind | null): void {
  useCore.setState({ usageCardAgent: agent })
}

export function setRoutinesOpen(open: boolean, tab?: RoutinesTab): void {
  if (!open) return openOverview()
  useCore.setState({ routinesOpen: true, ...(tab ? { routinesTab: tab } : {}), worktreesOpen: false, overviewOpen: false, inboxOpen: false, settingsOpen: false })
}

export function useSchedulesOpen(): boolean {
  return useCore((s) => s.routinesOpen && s.routinesTab === 'schedules')
}

// The overview has no close of its own: it is what every other page leaves behind when it closes,
// but a task, which goes back to the task board.
const OVERVIEW = {
  overviewOpen: true, guideOpen: false, section: 'tasks', selectedId: null, selectedConversationId: null, conversationDraft: false,
  squadDraft: false, inboxOpen: false, worktreesOpen: false, routinesOpen: false, settingsOpen: false
} as const

export function openOverview(): void {
  useCore.setState(OVERVIEW)
}

export function openGuide(): void {
  useCore.setState({ ...OVERVIEW, guideOpen: true })
}

export function useActionableItems(): ActionableItem[] {
  const tasks = useCore((s) => s.tasks)
  const conversations = useCore((s) => s.conversations)
  const mode = useCore((s) => s.attentionSummaryMode)
  const schedules = useCore((s) => s.schedules)
  const squadRuns = useCore((state) => state.squadRuns)
  return useMemo(() => actionableItems({ tasks, conversations, schedules, squadRuns }, mode === 'complete'), [tasks, conversations, schedules, squadRuns, mode, getLocale()])
}

export function setOverviewView(view: OverviewPane): void {
  useCore.setState({ overviewView: view, overviewScroll: 0 })
}

export function setOverviewFilter(filter: OverviewFilter): void {
  useCore.setState({ overviewFilter: filter, overviewScroll: 0 })
}

export function setOverviewScroll(scroll: number): void {
  useCore.setState({ overviewScroll: scroll })
}

export function useOverview(): Overview {
  const tasks = useCore((s) => s.tasks)
  const conversations = useCore((s) => s.conversations)
  const unseen = useCore((s) => s.unseen)
  const routines = useCore((s) => s.routines)
  const schedules = useCore((s) => s.schedules)
  const squadRuns = useCore((s) => s.squadRuns)
  const mode = useCore((s) => s.attentionSummaryMode)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  return useMemo(() => overview({ tasks, conversations, unseen, routines, schedules, squadRuns, now,
    includeTaskSummaries: mode === 'complete' }), [tasks, conversations, unseen, routines, schedules, squadRuns, now, mode, getLocale()])
}

// Open a team member in its task, a group member in the group, and a delegated agent in its caller.
export function openConversationTarget(id: string): void {
  const { conversations, discussions, squadRuns, tasks } = useCore.getState()
  const conversation = conversations[id]
  const taskId = conversation?.squadRunId ? squadRuns[conversation.squadRunId]?.taskId : undefined
  if (taskId && tasks[taskId]?.conversationId) {
    openTaskMember(taskId, id)
    return
  }
  if (conversation?.discussionId && discussions[conversation.discussionId]) selectDiscussion(conversation.discussionId)
  else if (conversation?.parentConversationId && conversations[conversation.parentConversationId]) selectConversation(conversation.parentConversationId)
  else selectConversation(id)
}

function openTaskMember(taskId: string, conversationId: string): void {
  selectTask(taskId, 'chat')
  useCore.setState({ taskMemberConversationId: conversationId, inspectorOpen: true, taskInspectorTab: 'squad' })
}

export function openAttentionItem(item: ActionableItem): void {
  if (item.target.kind === 'conversation') {
    if (useCore.getState().conversations[item.target.id]) openConversationTarget(item.target.id)
  } else {
    const task = useCore.getState().tasks[item.target.id]
    if (!task || task.status === 'done' || task.status === 'abandoned') return
    const member = item.conversationId ? useCore.getState().conversations[item.conversationId] : null
    if (member?.squadRunId) openTaskMember(task.id, member.id)
    else selectTask(task.id)
    if (task.status === 'review' && task.conversationId) showTaskChanges()
  }
}

export async function refreshAttentionSummaries(): Promise<void> {
  const { rpc, attentionSummaryLoading } = useCore.getState()
  if (!rpc || attentionSummaryLoading) return
  useCore.setState({ attentionSummaryLoading: true, attentionSummaryError: null, agentCli: {} })
  try {
    const conversations = await fetchAttentionSummaries(rpc)
    if (useCore.getState().rpc !== rpc) return
    useCore.setState((s) => ({
      conversations: attentionSummaryMode(rpc) === 'complete' ? conversations : {
        ...Object.fromEntries(Object.values(s.conversations).filter((c) => c.taskId).map((c) => [c.id, c])),
        ...conversations
      },
      attentionSummaryMode: attentionSummaryMode(rpc), attentionSummaryLoading: false, attentionSummaryError: null
    }))
  } catch (error) {
    if (useCore.getState().rpc === rpc) useCore.setState({ attentionSummaryLoading: false, attentionSummaryError: error instanceof Error ? error.message : String(error) })
  }
}

// Each agent's reading as what runs next spends it: its active account's.
function byAgent(usage: AgentUsage[], accounts: AgentAccounts | null): Partial<Record<AgentKind, AgentUsage>> {
  return Object.fromEntries(usage.filter((entry) => usageAccount(entry) === activeAccount(accounts, entry.agent)).map((entry) => [entry.agent, entry]))
}

function withUsage(list: AgentUsage[], accounts: AgentAccounts | null): Pick<CoreState, 'usage' | 'accountUsage'> {
  return { accountUsage: list, usage: byAgent(list, accounts) }
}

function usageForKnownAccounts(list: AgentUsage[], accounts: AgentAccounts): AgentUsage[] {
  return list.filter((entry) => !accountsSupported(entry.agent) || accounts.accounts.some((each) => each.agent === entry.agent && each.id === usageAccount(entry)))
}

export async function refreshUsage(): Promise<void> {
  const usage = await perform((rpc) => rpc.call('usage.refresh', { windowKinds: [...USAGE_WINDOW_KINDS] }))
  if (usage) {
    useCore.setState((s) => withUsage(usage, s.accounts))
  }
}

// Signs in to a new account in the terminal panel, which opens on it.
// With a key, signed in with it at once; without, in the terminal panel, which opens on it.
export async function addAccount(agent: AgentKind, label: string | null, key?: AccountKey, site?: string, browserEdition?: string): Promise<{ id: string; signingIn: boolean } | null> {
  const added = await perform((rpc) => rpc.call('accounts.add', { agent, label, ...(key ? { key } : {}), ...(site ? { site } : {}), ...(browserEdition ? { browserEdition } : {}) }))
  if (added?.terminal) showTerminalOf(added.terminal)
  return added ? { id: added.account.id, signingIn: Boolean(added.terminal) } : null
}

// Whether core says the address an account's sign-in printed (accounts.signInLink).
export function useSignInLinkSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('account-sign-in-link') ?? false)
}

// The address an account's running sign-in printed for the user to open, or null before it has printed one
// or once it is over. Asked quietly: a failure is not an error to show, the next ask tries again.
export async function signInLink(agent: AgentKind, id: string): Promise<string | null> {
  const { rpc } = useCore.getState()
  if (!rpc) return null
  try {
    return (await rpc.call('accounts.signInLink', { agent, id })).url
  } catch {
    return null
  }
}

export async function setAccountKey(agent: AgentKind, id: string, key: AccountKey): Promise<boolean> {
  return await perform((rpc) => rpc.call('accounts.setKey', { agent, id, key })) !== null
}

// The token and user id a WorkBuddy account is given to read its credits with, and the choice to claim the day's check-in with it.
export async function setAccountCredits(agent: AgentKind, id: string, credits: AccountCredits): Promise<boolean> {
  return await perform((rpc) => rpc.call('accounts.setCredits', { agent, id, credits })) !== null
}

// The page a WorkBuddy account's browser sign-in goes on at (the sign-in waits in core), or null when core could not begin it.
export async function beginAccountBrowserSignIn(agent: AgentKind, id: string): Promise<string | null> {
  return (await perform((rpc) => rpc.call('accounts.beginBrowserSignIn', { agent, id })))?.url ?? null
}

// How the browser sign-in stands; asked quietly, the next ask tries again.
export async function accountBrowserSignInState(agent: AgentKind, id: string): Promise<{ state: 'none' | 'waiting' | 'done' | 'failed'; error: string | null } | null> {
  const { rpc } = useCore.getState()
  if (!rpc) return null
  try {
    return await rpc.call('accounts.browserSignInState', { agent, id })
  } catch {
    return null
  }
}

// WorkBuddy's plugins from its two marketplaces (workbuddy.plugins), downloaded on the first ask; null when core cannot say.
export async function workbuddyPlugins(): Promise<WorkbuddyPlugin[] | null> {
  return (await perform((rpc) => rpc.call('workbuddy.plugins', {})))?.plugins ?? null
}

export async function installWorkbuddyPlugin(id: string): Promise<boolean> {
  return await perform((rpc) => rpc.call('workbuddy.installPlugin', { id })) !== null
}

export async function uninstallWorkbuddyPlugin(id: string): Promise<boolean> {
  return await perform((rpc) => rpc.call('workbuddy.uninstallPlugin', { id })) !== null
}

export function useWorkbuddyPluginsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('workbuddy-plugins') ?? false)
}

// The editions of an agent whose accounts core signs in in the browser: WorkBuddy's since account-browser-sign-in, those of any
// agent's descriptor since account-browser-sign-in-agents. None where core does not.
export function useAccountBrowserSignInEditions(agent: AgentKind): readonly string[] {
  const offered = useCore((s) => {
    const features = s.rpc?.features ?? []
    return features.includes('account-browser-sign-in') && (Boolean(agentDescriptor(agent).accountCredits) || features.includes('account-browser-sign-in-agents'))
  })
  return offered ? agentDescriptor(agent).accountBrowserSignIn?.editions ?? [] : []
}

export async function clearAccountCredits(agent: AgentKind, id: string): Promise<void> {
  await perform((rpc) => rpc.call('accounts.clearCredits', { agent, id }))
}

export async function setAccountCheckin(agent: AgentKind, id: string, checkin: boolean): Promise<void> {
  await perform((rpc) => rpc.call('accounts.setCheckin', { agent, id, checkin }))
}

// Turns on or off the check-in of an agent whose accounts claim it with their own sign-in (TRAE's).
export async function setAccountCheckinEnabled(agent: AgentKind, enabled: boolean): Promise<void> {
  const accounts = await perform((rpc) => rpc.call('accounts.setCheckinEnabled', { agent, enabled }))
  if (accounts) useCore.setState((s) => ({ accounts, ...withUsage(s.accountUsage, accounts) }))
}

// Today's check-in as core read it from the service; null when this core cannot read one.
export async function accountCheckinStatus(agent: AgentKind, id: string): Promise<AccountCheckin | null> {
  return await perform((rpc) => rpc.call('accounts.checkinStatus', { agent, id }))
}

// Claims today's, waiting for core to read the balance again when it did.
export async function claimAccountCheckin(agent: AgentKind, id: string): Promise<AccountCheckinClaim | null> {
  return await perform((rpc) => rpc.call('accounts.claimCheckin', { agent, id }))
}

export function useAccountCheckinStatusSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('account-checkin-status') ?? false)
}

// Whether core reads and claims the check-in of an account with its own sign-in (descriptor accountCheckin: TRAE's).
export function useAccountOwnCheckinSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('account-own-checkin') ?? false)
}

// Whether core reads an account's credits with a token the user gives it (accounts.setCredits).
export function useAccountCreditsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('account-credits') ?? false)
}

export async function setConversationAccount(id: string, account: string | null): Promise<void> {
  await perform((rpc) => rpc.call('conversations.setAccount', { id, account }))
}

// Whether core adds accounts that sign in with an API key (accounts.add's key).
export function useAccountKeysSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('account-keys') ?? false)
}

export async function signInAccount(agent: AgentKind, id: string): Promise<Terminal | null> {
  const terminal = await perform((rpc) => rpc.call('accounts.login', { agent, id }))
  if (terminal) showTerminalOf(terminal)
  return terminal
}

export async function renameAccount(agent: AgentKind, id: string, label: string | null): Promise<void> {
  await perform((rpc) => rpc.call('accounts.rename', { agent, id, label }))
}

export async function removeAccount(agent: AgentKind, id: string): Promise<void> {
  await perform((rpc) => rpc.call('accounts.remove', { agent, id }))
}

export async function activateAccount(agent: AgentKind, id: string): Promise<void> {
  const accounts = await perform((rpc) => rpc.call('accounts.activate', { agent, id }))
  if (accounts) useCore.setState((s) => ({ accounts, ...withUsage(s.accountUsage, accounts) }))
}

export async function setAccountAutoSwitch(autoSwitch: boolean): Promise<void> {
  const accounts = await perform((rpc) => rpc.call('accounts.setAutoSwitch', { autoSwitch }))
  if (accounts) useCore.setState((s) => ({ accounts, ...withUsage(s.accountUsage, accounts) }))
}

function showTerminalOf(terminal: Terminal): void {
  const out = panelIsOut('terminal')
  useCore.setState((s) => ({
    terminals: s.terminals.some((each) => each.id === terminal.id) ? s.terminals : [...s.terminals, terminal],
    activeTerminalId: terminal.id,
    ...(out ? {} : shownUtilityPanel(s, 'terminal'))
  }))
  if (out) {
    sendPanelCommand('terminal', { type: 'select-terminal', id: terminal.id })
    focusPanelWindow('terminal')
  }
}

// Fails with core's own words, for the usage card to show beside the button pressed; the usage it
// reads again afterwards comes in as usage.changed.
export async function spendResetCredit(agent: AgentKind, requestId: string, creditId?: string, account?: string): Promise<ResetCreditOutcome> {
  const { rpc } = useCore.getState()
  if (!rpc) {
    throw new Error(t('coreStore.notConnectedToAntumiCore'))
  }
  return (await rpc.call('usage.useResetCredit', { agent, requestId, creditId, ...(account ? { account } : {}) })).outcome
}

function patchLogin(flowId: string, patch: (login: LoginState) => Partial<LoginState>): void {
  useCore.setState((s) => (s.login && s.login.flowId === flowId ? { login: { ...s.login, ...patch(s.login) } } : {}))
}

// The flow id is chosen here: its first prompt can arrive before the reply to sources.login.
export async function startLogin(provider: string, instance: string, name: string): Promise<void> {
  const flowId = crypto.randomUUID()
  useCore.setState({ login: { provider, instance, name, flowId, prompt: null, notices: [], result: null } })
  const started = await perform((rpc) => rpc.call('sources.login', { provider, instance, flowId }))
  if (!started) {
    useCore.setState((s) => (s.login?.flowId === flowId ? { login: null } : {}))
  }
}

export async function answerLogin(value: string): Promise<void> {
  const { login } = useCore.getState()
  if (!login?.prompt) {
    return
  }
  const { flowId } = login
  const { promptId } = login.prompt
  patchLogin(flowId, () => ({ prompt: null }))
  await perform((rpc) => rpc.call('sources.answer', { flowId, promptId, value }))
}

// Cancels a flow still running; after it finished this only closes the dialog.
export function closeLogin(): void {
  const { login } = useCore.getState()
  useCore.setState({ login: null })
  if (login && !login.result) {
    const { flowId } = login
    void perform((rpc) => rpc.call('sources.cancelLogin', { flowId }))
  }
}

// Whether the core this window talks to can switch a chat stage's permission mode, model and effort.
export function useChatOptionsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('chat-options') ?? false)
}

// Whether a chat message can carry images.
export function useChatImagesSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('chat-images') ?? false)
}

// Whether core can look a file up by name in the projects (projects.findFile).
export function useFindFileSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('find-file') ?? false)
}

// Whether core can search the projects for the composer's @ menu (projects.searchFiles).
// A core that sends a scheduled message's pictures with it.
export function useScheduleImagesSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('schedule-images') ?? false)
}

// A core that carries a plan out in any permission mode the stage offers, not only ask or edits.
export function usePlanModesSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('plan-modes') ?? false)
}

// A core that lets a developing profile name the mode it works in when delegated to.
export function useProfileDelegationModeSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('agent-profile-delegation-mode') ?? false)
}

export function useAgentPermissionsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('agent-permissions') ?? false)
}

// A core that lets a saved agent only coordinate (AgentProfileFields.coordinator).
// A core that holds an agent that only reads to reading by its instructions, not by a mode.
export function readsByInstruction(features: readonly string[] | undefined): boolean {
  return features?.includes('read-only-by-instruction') ?? false
}
export function useReadsByInstruction(): boolean {
  return useCore((s) => readsByInstruction(s.rpc?.features))
}

export function useAgentCoordinatorSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('agent-coordinator') ?? false)
}

// A core that keeps the face the user rerolled for an agent (AgentProfileFields.avatar); an older
// one drops the field on save.
export function useAgentAvatarSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('agent-avatar') ?? false)
}

// A core that keeps a memory for each saved agent (agentMemories.*).
export function useAgentMemorySupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('agent-memory') ?? false)
}

export type AgentMemoryList = RpcResult<'agentMemories.list'>

// The agents whose memory was asked for over each connection, with the latest asking of each.
const memoryListings = new WeakMap<RpcConnection, Map<string, number>>()

// Lists an agent's memory again. core only says that it changed, so two listings may be on their
// way at once: the reply to an earlier asking is the older of the two and is dropped.
export async function loadAgentMemories(rpc: RpcConnection, profileId: string): Promise<void> {
  const asked = memoryListings.get(rpc) ?? new Map<string, number>()
  memoryListings.set(rpc, asked)
  const asking = (asked.get(profileId) ?? 0) + 1
  asked.set(profileId, asking)
  if (useCore.getState().agentMemoryProblems[profileId] !== undefined) useCore.setState((s) => ({ agentMemoryProblems: without(s.agentMemoryProblems, profileId) }))
  try {
    const list = await rpc.call('agentMemories.list', { profileId })
    if (asked.get(profileId) === asking) useCore.setState((s) => ({ agentMemories: { ...s.agentMemories, [profileId]: list } }))
  } catch (error) {
    if (asked.get(profileId) !== asking) return
    // Whatever shows it next asks again; what shows it now says why, rather than wait for good.
    asked.delete(profileId)
    const problem = error instanceof RpcError && error.reason ? reasonText(error.reason, error.message) : error instanceof Error ? error.message : String(error)
    useCore.setState((s) => ({ agentMemoryProblems: { ...s.agentMemoryProblems, [profileId]: problem } }))
  }
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _gone, ...rest } = record
  return rest
}

// Asked for once per connection, by the first thing to show it; agentMemories.changed keeps it
// current from then on.
export function watchAgentMemories(rpc: RpcConnection, profileId: string): void {
  if (!memoryListings.get(rpc)?.has(profileId)) void loadAgentMemories(rpc, profileId)
}

// What an action here just did to an agent's memory, shown at once: core's listing after it says the
// same. Nothing to change where it has not been listed.
export function changeAgentMemories(profileId: string, change: (list: AgentMemoryList) => AgentMemoryList): void {
  useCore.setState((s) => {
    const list = s.agentMemories[profileId]
    return list ? { agentMemories: { ...s.agentMemories, [profileId]: change(list) } } : {}
  })
}

// A core that keeps the mode, model and effort a task starts in (Task.launch).
export function useTaskLaunchSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('task-launch') ?? false)
}

export function useFileMentionsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('file-mentions') ?? false)
}

// A core that keeps a long paste as a file the conversation's agent reads (attachments.commitText).
export function usePastedTextSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('pasted-text') ?? false)
}

// The task board stands where a task would: the tasks section with none open and no page over it.
export function useTaskBoardOpen(): boolean {
  return useCore((s) => s.section === 'tasks' && s.selectedId === null && !s.inboxOpen && !s.worktreesOpen
    && !s.routinesOpen && !s.overviewOpen && !s.settingsOpen)
}

// Whether a task's chat can go to another agent (tasks.handoff).
export function useTaskHandoffSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('task-handoff') ?? false)
}

// Whether a new conversation can work in worktrees of its projects rather than in them.
export function useConversationWorktreesSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('conversation-worktrees') ?? false)
}

export function useStartBranchSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('conversation-start-branch') ?? false)
}

// Whether core keeps conversations pinned to the top of the list.
export function useConversationPinSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('conversation-pin') ?? false)
}

// A core that pins a task's chat and searches it: what its row in the list needs beyond the summary.
export function useTaskRowsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('task-conversation-rows') ?? false)
}

export function useWorktreesSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('worktrees') ?? false)
}

// An older core keeps no starts, and would drop a picked one without a word.
// Whether core hosts a browser for chat agents.
// Core can record the raw traffic with chat agents (settings → 调试) and serves it to the inspector.
export function useWireLogSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('wire-log') ?? false)
}

// Whether the inspectors offer 原始数据: core keeps a wire log and the user has it on.
export function useWireLogShown(): boolean {
  const supported = useWireLogSupported()
  return useCore((s) => supported && (s.chatSettings?.wireLog ?? false))
}

export function useBrowserSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('browser') ?? false)
}

export function useKnowledgeBaseSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('knowledge-base') ?? false)
}

export function useProjectConfigEditSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('project-config-edit') ?? false)
}

export function useSkillsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('skills-library') ?? false)
}

export function useAccountsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('agent-accounts') ?? false)
}

export function useAgentProxySupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('agent-proxy') ?? false)
}

export function fetchAgentProxyStatus(refresh = false): Promise<AgentProxyStatus | null> {
  return perform((rpc) => rpc.call('system.agentProxyStatus', refresh ? { refresh: true } : {}))
}

export function testAgentProxy(params: RpcParams<'system.testAgentProxy'> = {}): Promise<AgentProxyTestResult | null> {
  return perform((rpc) => rpc.call('system.testAgentProxy', params))
}

export function useModelProvidersSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('model-providers') ?? false)
}

export function useConfigTransferSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('config-transfer') ?? false)
}

export function exportConfigTransfer(categories?: ConfigTransferCategory[]): Promise<ConfigTransferBundle | null> {
  return perform((rpc) => rpc.call('config.export', categories ? { categories } : {}))
}

// Cores that predate the hello field cap WebSocket requests at 4 MiB.
const LEGACY_CORE_FRAME_BYTES = 4 * 1024 * 1024

function configTransferRequestFits(method: 'config.previewImport' | 'config.import', params: unknown, maxFrameBytes: number): boolean {
  // Use the maximum request ID width to cover IDs allocated by the shared RPC client.
  const frame = JSON.stringify({ jsonrpc: '2.0', id: Number.MAX_SAFE_INTEGER, method, params })
  return new TextEncoder().encode(frame).byteLength <= maxFrameBytes
}

export function previewConfigTransfer(content: string, pathMappings?: ConfigTransferPathMapping[]): Promise<ConfigTransferPreview | null> {
  const params = pathMappings?.length ? { content, pathMappings } : { content }
  return perform((rpc) => {
    const oversizedLegacyFile = rpc.maxFrameBytes === undefined && new TextEncoder().encode(content).byteLength > CONFIG_TRANSFER_LEGACY_FILE_BYTES
    if (oversizedLegacyFile || !configTransferRequestFits('config.previewImport', params, rpc.maxFrameBytes ?? LEGACY_CORE_FRAME_BYTES)) {
      throw new Error(t('ConfigTransfer.tooLarge'))
    }
    return rpc.call('config.previewImport', params)
  })
}

export function importConfigTransfer(params: ConfigTransferImportRequest): Promise<ConfigTransferImportResult | null> {
  return perform((rpc) => {
    if (!configTransferRequestFits('config.import', params, rpc.maxFrameBytes ?? LEGACY_CORE_FRAME_BYTES)) {
      throw new Error(t('ConfigTransfer.tooLarge'))
    }
    return rpc.call('config.import', params)
  })
}

export function useSessionImportSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('session-import') ?? false)
}

export function useMcpServersSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('mcp-servers') ?? false)
}

export function useUsageLimitSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('usage-limit') ?? false)
}

export function useDashboardSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('dashboard') ?? false)
}

export async function setChatSettings(patch: Partial<ChatSettings>): Promise<boolean> {
  return Boolean(await perform(async (rpc) => {
    const settings = await rpc.call('system.setChatSettings', patch)
    receiveChatSettings(rpc, settings)
    return settings
  }))
}

export function useEnvironmentSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('environment') ?? false)
}

// Looks at the machine again, for the user who has just installed something.
export async function refreshEnvironment(): Promise<void> {
  await perform((rpc) => loadEnvironment(rpc, true))
}

export function retryEnvironment(): void {
  const { rpc, environmentLoadFailed } = useCore.getState()
  if (rpc && environmentLoadFailed) void loadEnvironment(rpc).catch(() => {})
}

export function useAwakeSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('keep-awake') ?? false)
}

export async function setAwakeMode(mode: ComputerAwakeStatus['mode']): Promise<void> {
  const status = await perform((rpc) => rpc.call('system.setAwakeMode', { mode }))
  if (status) useCore.setState({ awake: status })
}

export function useBookmarksSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('bookmarks') ?? false)
}

export function useBrowserHistorySupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('browser-history') ?? false)
}

export function useTerminalCommandsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('terminal-commands') ?? false)
}

export function useChatCommandsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('chat-commands') ?? false)
}

export function useCodingRulesSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('coding-rules') ?? false)
}

export function useCodingRulesEnabled(): boolean {
  const supported = useCodingRulesSupported()
  return useCore((s) => supported && (s.chatSettings?.codingRulesEnabled ?? false))
}

// Track lazy listings per connection with monotonic sequence numbers so older responses are dropped.
const codingRulesLoaded = new WeakSet<RpcConnection>()
const codingRulesVersion = new WeakMap<RpcConnection, number>()
const ruleSnapshotListings = new WeakMap<RpcConnection, Map<string, number>>()

export async function loadCodingRules(rpc: RpcConnection): Promise<void> {
  if (!rpc.features.includes('coding-rules')) return
  codingRulesLoaded.add(rpc)
  const version = codingRulesVersion.get(rpc) ?? 0
  try {
    const rules = await startupDeadline(rpc.call('codingRules.list', {}))
    if (useCore.getState().rpc !== rpc) {
      codingRulesLoaded.delete(rpc)
      return
    }
    if ((codingRulesVersion.get(rpc) ?? 0) === version) {
      useCore.setState({ codingRules: rules })
    }
  } catch {
    codingRulesLoaded.delete(rpc)
  }
}

export function watchCodingRules(): void {
  const { rpc } = useCore.getState()
  if (!rpc || !rpc.features.includes('coding-rules')) return
  if (!codingRulesLoaded.has(rpc)) void loadCodingRules(rpc)
}

export async function loadConversationRuleSnapshots(rpc: RpcConnection, conversationId: string): Promise<void> {
  if (!rpc.features.includes('coding-rules')) return
  const asked = ruleSnapshotListings.get(rpc) ?? new Map<string, number>()
  ruleSnapshotListings.set(rpc, asked)
  const asking = (asked.get(conversationId) ?? 0) + 1
  asked.set(conversationId, asking)
  try {
    const snapshots = await rpc.call('codingRules.conversationSnapshots', { id: conversationId })
    if (useCore.getState().rpc === rpc && asked.get(conversationId) === asking) {
      useCore.setState((s) => ({ conversationRuleSnapshots: { ...s.conversationRuleSnapshots, [conversationId]: snapshots } }))
    }
  } catch {
    if (asked.get(conversationId) === asking) asked.delete(conversationId)
  }
}

export function refreshConversationRuleSnapshots(conversationId: string): void {
  const { rpc } = useCore.getState()
  if (rpc && rpc.features.includes('coding-rules')) void loadConversationRuleSnapshots(rpc, conversationId)
}

// Zero-overhead when unified coding rules are disabled: returns null and issues no RPCs.
export function useConversationRuleSnapshots(conversationId: string | null): ConversationRuleSnapshots | null {
  const enabled = useCodingRulesEnabled()
  const rpc = useCore((s) => s.rpc)
  const snapshots = useCore((s) => (enabled && conversationId ? s.conversationRuleSnapshots[conversationId] ?? null : null))
  useEffect(() => {
    if (!enabled || !rpc || !conversationId || !rpc.features.includes('coding-rules')) return
    if (!ruleSnapshotListings.get(rpc)?.has(conversationId)) void loadConversationRuleSnapshots(rpc, conversationId)
  }, [enabled, rpc, conversationId])
  return snapshots
}

// Whether core starts tasks and conversations later on their own (schedules.*).
export function useSchedulesSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('schedules') ?? false)
}

// Whether core runs routines, rules that open a conversation on a schedule (routines.*).
export function useRoutinesSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('routines') ?? false)
}

export function useTaskStartSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('task-start') ?? false)
}

export function showError(message: string): void {
  useCore.setState({ error: message })
}

export function dismissError(): void {
  useCore.setState({ error: null })
}

export function dismissProviderQuotaAlert(id: string): void {
  useCore.setState((s) => ({ providerQuotaAlerts: s.providerQuotaAlerts.filter((alert) => alert.id !== id) }))
}

export function clearProviderQuotaAlerts(): void {
  if (useCore.getState().providerQuotaAlerts.length > 0) useCore.setState({ providerQuotaAlerts: [] })
}

const sameProviderWindow = (a: QuotaAlert, b: QuotaAlert) =>
  a.target.kind === 'provider' && b.target.kind === 'provider' && a.target.id === b.target.id && a.window === b.window

// A restored alert replaces only the warning it ends: another provider's, or the other window's,
// stays until seen.
export function receiveQuotaAlert(quotaAlert: QuotaAlert): void {
  useCore.setState((s) => ({
    quotaAlert,
    ...(quotaAlert.target.kind === 'provider'
      && usePreferences.getState().quotaAdvice
      && !(s.settingsOpen && s.settingsSection === 'model-providers')
      ? { providerQuotaAlerts: [...s.providerQuotaAlerts.filter((alert) => !sameProviderWindow(alert, quotaAlert)), quotaAlert] } : {})
  }))
}

export function providerAlertsStillRelevant(alerts: QuotaAlert[], providers: readonly ModelProvider[]): QuotaAlert[] {
  const kept = alerts.filter(({ target }) =>
    target.kind === 'provider' && providers.some((provider) => provider.id === target.id && provider.newApiThreshold != null))
  return kept.length === alerts.length ? alerts : kept
}

// Re-reads one monitored provider's New API quota now; the reading itself arrives with modelProviders.changed.
export async function refreshModelProviderQuota(id: string): Promise<void> {
  if (useCore.getState().refreshingProviderQuotas.includes(id)) return
  useCore.setState((s) => ({ refreshingProviderQuotas: [...s.refreshingProviderQuotas, id] }))
  try {
    await perform((rpc) => rpc.call('modelProviders.refreshQuota', { id }))
  } finally {
    useCore.setState((s) => ({ refreshingProviderQuotas: s.refreshingProviderQuotas.filter((entry) => entry !== id) }))
  }
}

// Runs an RPC action and turns a rejection into a visible, localized message.
export async function perform<T>(action: (rpc: RpcConnection) => Promise<T>, onError = (error: string) => useCore.setState({ error })): Promise<T | null> {
  const { rpc } = useCore.getState()
  if (!rpc) {
    onError(t('coreStore.notConnectedToAntumiCore'))
    return null
  }
  try {
    return await withProjectTrust(rpc, action)
  } catch (error) {
    if (error === DECLINED) return null
    const message =
      error instanceof RpcError && error.reason
        ? reasonText(error.reason, error.message)
        : error instanceof Error
          ? error.message
          : String(error)
    onError(message)
    return null
  }
}

export const DECLINED = Symbol('declined')

// A start or submit refused until the user allows a project's setup and check is asked about and
// tried again; each project is asked at most once. Declining ends it without an error (DECLINED).
export async function withProjectTrust<T>(rpc: RpcConnection, action: (rpc: RpcConnection) => Promise<T>, skip?: () => Promise<T>): Promise<T> {
  const asked = new Set<string>()
  for (;;) {
    try {
      return await action(rpc)
    } catch (error) {
      if (!(error instanceof RpcError) || error.reason !== 'project-config-untrusted' || asked.has(error.message)) throw error
      asked.add(error.message)
      const info = await rpc.call('projects.config', { path: error.message })
      if (!info) throw error
      if (!info.trusted) {
        const answer = await askProjectTrust(info, Boolean(skip))
        if (answer === 'skip' && skip) return skip()
        if (answer !== true) throw DECLINED
        await rpc.call('projects.trustConfig', { path: info.path, hash: info.hash })
      }
    }
  }
}

export function updateTask(id: string, patch: Omit<RpcParams<'tasks.update'>, 'id'>): Promise<Task | null> {
  return perform((rpc) => rpc.call('tasks.update', { id, ...patch }))
}

const RETRY_MS = 1000

let connectionSeq = 0
let unsubscribeCoreReady: (() => void) | null = null

export function startupDeadline<T>(request: Promise<T>, message = 'initial core data timed out', timeoutMs = 15_000): Promise<T> {
  let deadline: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    request,
    new Promise<never>((_, reject) => { deadline = setTimeout(() => reject(new Error(message)), timeoutMs) })
  ]).finally(() => clearTimeout(deadline))
}

function optionalStartupRead<T>(request: Promise<T>): Promise<T | undefined> {
  return startupDeadline(request).catch(() => undefined)
}

const readingAgentProfiles = new WeakSet<RpcConnection>()

export async function loadAgentProfiles(rpc: RpcConnection): Promise<boolean> {
  if (useCore.getState().rpc !== rpc || readingAgentProfiles.has(rpc)) return false
  readingAgentProfiles.add(rpc)
  const changes = new Map<string, AgentProfile | null>()
  const offChange = rpc.on('agentProfiles.changed', ({ profile }) => changes.set(profile.id, profile))
  const offDelete = rpc.on('agentProfiles.deleted', ({ id }) => changes.set(id, null))
  try {
    const profiles = await optionalStartupRead(rpc.call('agentProfiles.list', {}))
    if (!profiles || useCore.getState().rpc !== rpc) return false
    useCore.setState({ agentProfiles: replaySummaryChanges(profiles, changes), agentProfilesUnavailable: false })
    return true
  } finally {
    offChange()
    offDelete()
    readingAgentProfiles.delete(rpc)
  }
}

let environmentRead: Promise<Environment> | null = null

async function loadEnvironment(rpc: RpcConnection, refresh = false): Promise<void> {
  const before = useCore.getState().environment
  const request = startupDeadline(rpc.call('system.environment', refresh ? { refresh: true } : {}), 'agent detection timed out')
  environmentRead = request
  const isCurrent = () => {
    const state = useCore.getState()
    return state.rpc === rpc && state.environment === before && environmentRead === request
  }
  useCore.setState({ environmentLoadFailed: false })
  try {
    const environment = await request
    if (isCurrent()) useCore.setState({ environment, environmentLoadFailed: false })
  } catch (error) {
    if (!isCurrent()) return
    if (!before) useCore.setState({ environmentLoadFailed: true })
    throw error
  } finally {
    if (environmentRead === request) environmentRead = null
  }
}

function loadStartupQuota(rpc: RpcConnection): void {
  const { accounts: previousAccounts, accountUsage: previousUsage } = useCore.getState()
  if (rpc.features.includes('agent-accounts')) void optionalStartupRead(rpc.call('accounts.list', {})).then((accounts) => {
    if (!accounts) return
    useCore.setState((s) => {
      if (s.rpc !== rpc || s.accounts !== previousAccounts) return s
      return { accounts, ...(s.usage && withUsage(usageForKnownAccounts(s.accountUsage, accounts), accounts)) }
    })
  })
  void optionalStartupRead(rpc.call('usage.list', { windowKinds: [...USAGE_WINDOW_KINDS] })).then((usage) => {
    if (!usage) return
    useCore.setState((s) => {
      if (s.rpc !== rpc) return s
      const latest = s.accountUsage.filter((entry) => !previousUsage.includes(entry))
      const readings = [
        ...usage.filter((entry) => !latest.some((one) => one.agent === entry.agent && usageAccount(one) === usageAccount(entry))),
        ...latest
      ]
      // Only this connection's account list can rule out readings for removed accounts.
      const accounts = s.accounts
      return withUsage(accounts && accounts !== previousAccounts ? usageForKnownAccounts(readings, accounts) : readings, accounts)
    })
  })
}

function withSourceInvestigation(sources: SourceDescriptor[], { provider, instance, info }: { provider: string; instance: string; info: AutoInvestigationInfo }): SourceDescriptor[] {
  return sources.map((source) => source.provider === provider ? {
    ...source,
    instances: source.instances.map((entry) => entry.instance === instance ? { ...entry, autoInvestigation: info } : entry)
  } : source)
}

function receiveChatSettings(rpc: RpcConnection, settings: ChatSettings): void {
  if (useCore.getState().rpc !== rpc) return
  useCore.setState({ chatSettings: settings, chatSettingsStatus: 'ready' })
  if (settings.codingRulesEnabled) watchCodingRules()
}

async function loadChatSettings(rpc: RpcConnection): Promise<void> {
  const before = useCore.getState().chatSettings
  const stillLoading = () => {
    const s = useCore.getState()
    return s.rpc === rpc && s.chatSettings === before && s.chatSettingsStatus === 'loading'
  }
  try {
    const settings = await startupDeadline(rpc.call('system.chatSettings', {}))
    if (stillLoading()) receiveChatSettings(rpc, settings)
  } catch (error) {
    if (stillLoading()) useCore.setState({
      chatSettingsStatus: error instanceof RpcError && error.code === RPC_ERROR.methodNotFound ? 'unsupported' : 'failed'
    })
  }
}

export function retryChatSettings(): void {
  const { rpc, chatSettingsStatus } = useCore.getState()
  if (!rpc || chatSettingsStatus !== 'failed') return
  useCore.setState({ chatSettingsStatus: 'loading' })
  void loadChatSettings(rpc)
}

// One loop for the app's lifetime; survives core restarts (new port and token). The card of
// waiting requests needs tasks, chats, squads and active runs: it asks for nothing else, and starts
// nothing (the browser host) that the main window already does.
export function startCoreConnection(scope: 'app' | 'requests' | 'pet' = 'app'): void {
  const mySeq = ++connectionSeq
  unsubscribeCoreReady?.()
  unsubscribeCoreReady = null

  const full = scope === 'app'
  const withSquads = full || scope === 'requests'
  const withPetContext = scope === 'app' || scope === 'pet'

  let readySeq = 0
  let wakeTimer: (() => void) | null = null
  let activeRpc: RpcConnection | null = null
  let supersedeActiveRpc: (() => void) | null = null
  let connectedEndpoint: { port: number; token: string } | null = null
  let connectingEndpoint: { port: number; token: string } | null = null
  let abortPendingConnect: (() => void) | null = null

  const sameEndpoint = (a: { port: number; token: string } | null, b: { port: number; token: string } | null): boolean =>
    a !== null && b !== null && a.port === b.port && a.token === b.token

  const waitForRetry = (ms: number): Promise<boolean> => new Promise((resolve) => {
    const done = (woken: boolean) => {
      if (wakeTimer === wake) wakeTimer = null
      clearTimeout(timer)
      resolve(woken)
    }
    const wake = () => done(true)
    const timer = setTimeout(() => done(false), ms)
    wakeTimer = wake
  })

  const notifyReady = (raw: unknown) => {
    if (mySeq !== connectionSeq) return
    const parsed = CoreEndpoint.safeParse(raw)
    if (!parsed.success || parsed.data.port < 1 || parsed.data.port > 65535 || parsed.data.token.length === 0) return
    const incoming = { port: parsed.data.port, token: parsed.data.token }
    // Ignore duplicate ready notifications for an already-connected or in-flight endpoint.
    if (sameEndpoint(connectedEndpoint, incoming) || sameEndpoint(connectingEndpoint, incoming)) return
    readySeq += 1
    if (wakeTimer) {
      wakeTimer()
      return
    }
    // Abandon an in-flight connect attempt to a stale endpoint (for example, PID reuse on a closed
    // port) as soon as main announces a newer core endpoint.
    if (connectingEndpoint && !sameEndpoint(connectingEndpoint, incoming)) {
      abortPendingConnect?.()
      return
    }
    // While connected, confirm via resolveCoreEndpoint() that main switched to a different core
    // before leaving the live connection (guards against delayed broadcasts or remote fallbacks).
    if (connectedEndpoint && activeRpc && !sameEndpoint(connectedEndpoint, incoming)) {
      const currentRpc = activeRpc
      const currentEndpoint = connectedEndpoint
      void resolveCoreEndpoint().then((latest) => {
        if (mySeq !== connectionSeq || activeRpc !== currentRpc) return
        if (latest && !sameEndpoint(currentEndpoint, latest)) {
          supersedeActiveRpc?.()
          currentRpc.close()
        }
      }, () => {})
    }
  }

  unsubscribeCoreReady = typeof window !== 'undefined' ? window.antumi?.onCoreReady?.(notifyReady) ?? null : null

  void (async () => {
    let retryMs = RETRY_MS
    for (;;) {
      if (mySeq !== connectionSeq) break
      const readyBefore = readySeq
      const endpoint = await resolveCoreEndpoint()
      if (mySeq !== connectionSeq) break
      // A newer core-ready event arrived while resolveCoreEndpoint() was in flight (whether it
      // returned null or a stale endpoint): re-read immediately instead of connecting to old data.
      if (readySeq !== readyBefore) {
        retryMs = RETRY_MS
        continue
      }
      if (!endpoint) {
        useCore.setState({ connection: 'waiting-for-core', connectionError: null, rpc: null })
        const woken = await waitForRetry(RETRY_MS)
        if (mySeq !== connectionSeq) break
        if (woken) retryMs = RETRY_MS
        continue
      }
      const attemptReadySeq = readySeq
      let opened: RpcConnection | null = null
      let aborted = false
      connectingEndpoint = { port: endpoint.port, token: endpoint.token }
      try {
        useCore.setState({ connection: 'connecting' })
        const connectAborted = new Promise<never>((_resolve, reject) => {
          abortPendingConnect = () => {
            aborted = true
            reject(new Error('superseded by newer core endpoint'))
          }
        })
        const attempt = connectRpc(coreUrl(endpoint), undefined, full ? [PLUGIN_NOTIFICATIONS_READ, PLUGIN_VIEWS_READ, PLUGIN_BADGES_READ, PLUGIN_CHAT_CARDS_READ, PLUGIN_PAGE_EVENTS_READ] : [])
        void attempt.then((late) => { if (aborted || mySeq !== connectionSeq) late.close() }, () => {})
        const rpc = await Promise.race([attempt, connectAborted])
        connectingEndpoint = null
        abortPendingConnect = null
        activeRpc = rpc
        connectedEndpoint = { port: endpoint.port, token: endpoint.token }
        opened = rpc
        let disconnected = false
        const closed = rpc.closed.then(() => {
          disconnected = true
          if (useCore.getState().rpc === rpc) useCore.setState({ rpc: null })
        })
        const superseded = new Promise<void>((resolve) => {
          supersedeActiveRpc = () => {
            disconnected = true
            if (useCore.getState().rpc === rpc) useCore.setState({ rpc: null })
            resolve()
          }
        })
        // The popup and the pet have no plugin list, only the palette the main window chose.
        if (!full) followPluginPalette(rpc)
        let summariesLoaded = false
        let initialized = false
        const taskChanges = new Map<string, Task | null>()
        const conversationChanges = new Map<string, Conversation | null>()
        let changedSchedules: ScheduledRun[] | null = null
        let changedRoutines: Routine[] | null = null
        const pendingChatSettings: { settings: ChatSettings | null } = { settings: null }
        let runChanges: Map<string, SquadRun | null> | null = null
        let squadChanges: Map<string, Squad | null> | null = null
        let changedPresets: DiscussionPreset[] | null = null
        let changedGroups: AgentGroup[] | null = null
        if (full && rpc.features.includes('agent-groups')) rpc.on('agentGroups.changed', ({ groups }) => {
          if (!initialized) changedGroups = groups
          useCore.setState({ agentGroups: groups })
        })
        if (withPetContext) rpc.on('agentProfiles.changed', ({ profile }) => {
          useCore.setState((state) => ({ agentProfiles: { ...state.agentProfiles, [profile.id]: profile } }))
        })
        if (withPetContext && rpc.features.includes('agent-profile-deletion')) rpc.on('agentProfiles.deleted', ({ id }) => {
          memoryListings.get(rpc)?.delete(id)
          useCore.setState((state) => ({
            agentProfiles: without(state.agentProfiles, id),
            agentMemories: without(state.agentMemories, id),
            agentMemoryProblems: without(state.agentMemoryProblems, id)
          }))
        })
        // Only that it changed: listed again where something has shown that agent's memory.
        if (full) rpc.on('agentMemories.changed', ({ profileId }) => {
          if (memoryListings.get(rpc)?.has(profileId)) void loadAgentMemories(rpc, profileId)
        })
        let readingSources = false
        let sourceListChanged = false
        const sourceInvestigationChanges = new Map<string, Parameters<typeof withSourceInvestigation>[1]>()
        let sourceUpdateChanges: SourceUpdateSummary[] | null = null
        const pullRequestChanges: CoreState['pullRequests'] = {}
        let inboxChanges: CoreState['inboxes'] | null = null
        let discussionChanges: Map<string, Discussion | null> | null = null
        useCore.setState({
          attentionSummaryLoading: true, attentionSummaryError: null, agentCli: {},
          ...(full ? { accounts: null, usage: null, accountUsage: [] } : {})
        })
        if (withSquads) rpc.on('squads.changed', ({ squad }) => {
          squadChanges?.set(squad.id, squad)
          useCore.setState((state) => ({ squads: { ...state.squads, [squad.id]: squad } }))
        })
        rpc.on('squads.runChanged', ({ run }) => {
          runChanges?.set(run.id, run)
          useCore.setState((state) => ({ squadRuns: { ...state.squadRuns, [run.id]: run } }))
        })
        if (full) rpc.on('git.changed', () => useCore.setState((s) => ({ gitRevision: s.gitRevision + 1 })))
        rpc.on('tasks.changed', ({ task }) => {
          if (!summariesLoaded) taskChanges.set(task.id, task)
          useCore.setState((s) => ({ tasks: { ...s.tasks, [task.id]: task } }))
        })
        // A deletion notification is authoritative even when a list failed to load.
        const forgetSidebarOrder = (id: string) => {
          if (!full) return
          const current = usePreferences.getState().conversationSidebarOrder
          const next = removeSidebarItem(current, id)
          if (next !== current) setPreference('conversationSidebarOrder', next)
        }
        rpc.on('tasks.deleted', ({ id }) => {
          forgetSidebarOrder(id)
          if (!summariesLoaded) taskChanges.set(id, null)
          useCore.setState((s) => {
            const { [id]: _removed, ...tasks } = s.tasks
            return { tasks, squadRuns: Object.fromEntries(Object.entries(s.squadRuns).filter(([, run]) => run.taskId !== id)), selectedId: s.selectedId === id ? null : s.selectedId }
          })
        })
        rpc.on('conversations.changed', ({ conversation }) => {
          if (!summariesLoaded) conversationChanges.set(conversation.id, conversation)
          useCore.setState((s) => ({
            conversations: { ...s.conversations, [conversation.id]: conversation },
            ...(finishedUnseen(s, s.conversations[conversation.id], conversation) ? { unseen: { ...s.unseen, [conversation.id]: true } } : {})
          }))
          const state = useCore.getState()
          if (summariesLoaded && conversation.taskId && state.tasks[conversation.taskId]?.sourceInvestigationConversationId === conversation.id) {
            if (savedPanes()?.includes(conversation.id)) setSplitPanes(null)
            if (state.section === 'conversations' && state.selectedConversationId === conversation.id) selectTask(conversation.taskId, 'chat')
          }
        })
        rpc.on('conversations.deleted', ({ id }) => {
          forgetSidebarOrder(id)
          if (full) forgetDiffCommentDrafts(id)
          forgetFileTabs(fileScopeKey({ conversationId: id, roots: [] }))
          // A column whose conversation went leaves the other on its own, in front where it was.
          const panes = savedPanes()
          const other = panes?.includes(id) ? closePane(panes, id) : null
          if (panes?.includes(id)) usePreferences.setState({ splitPanes: [], splitLast: [] })
          if (!summariesLoaded) conversationChanges.set(id, null)
          useCore.setState((s) => {
            const { [id]: _removed, ...conversations } = s.conversations
            const { [id]: _removedSnapshots, ...conversationRuleSnapshots } = s.conversationRuleSnapshots
            ruleSnapshotListings.get(rpc)?.delete(id)
            return { conversations, conversationRuleSnapshots, selectedConversationId: s.selectedConversationId === id ? other : s.selectedConversationId }
          })
        })
        if (full && rpc.features.includes('quota-alerts')) rpc.on('quota.alert', receiveQuotaAlert)
        if (full && rpc.features.includes('plugin-host')) rpc.on('plugins.notification', (pluginNotification) => useCore.setState({ pluginNotification }))
        if (full && rpc.features.includes('plugin-views')) rpc.on('plugins.viewChanged', emitPluginViewChanged)
        if (full && rpc.features.includes('plugin-page-events')) rpc.on('plugins.pageEvents', emitPluginPageEvents)
        if (full && rpc.features.includes('plugin-badges')) {
          // What changes while the first listing is on its way is applied after it, not lost under it.
          let listed = false
          const early: PluginBadgesChange[] = []
          rpc.on('plugins.badgesChanged', (change) => { if (listed) receiveBadgesChange(change); else early.push(change) })
          void rpc.call('plugins.badges', {}).then(({ badges }) => {
            // Not the store's rpc: that is set only once the lists below arrive, after this reply.
            if (disconnected) return
            receiveBadges(badges)
            for (const change of early) receiveBadgesChange(change)
          }).catch(() => {}).finally(() => { listed = true })
        }
        if (withPetContext) rpc.on('conversations.workFailed', (workFailure) => useCore.setState({ workFailure }))
        rpc.on('conversations.chatItems', ({ conversationId, items, replaceStage }) => receiveChatItems(conversationId, items, replaceStage))
        rpc.on('conversations.chatDelta', ({ conversationId, stageId, itemId, append }) => receiveChatDelta(conversationId, stageId, itemId, append))
        if (full) rpc.on('browser.changed', ({ status }) => useCore.setState({ browser: status }))
        if (full) rpc.on('browser.showTab', ({ tabId }) => showBrowserTab(tabId))
        if (full) rpc.on('system.awakeChanged', ({ status }) => useCore.setState({ awake: status }))
        if (full) rpc.on('system.chatSettingsChanged', ({ settings }) => {
          if (summariesLoaded) receiveChatSettings(rpc, settings)
          else pendingChatSettings.settings = settings
        })
        if (full) rpc.on('system.agentCliChanged', ({ status }) => useCore.setState((s) => ({ agentCli: mergeCliStatuses(s.agentCli, [status]) })))
        if (full) rpc.on('system.environmentChanged', ({ environment }) => useCore.setState({ environment, environmentLoadFailed: false }))
        if (full) rpc.on('browser.tabsChanged', ({ conversationId, tabs }) => receiveBrowserTabs(conversationId, tabs))
        if (full) rpc.on('usage.changed', ({ usage }) =>
          useCore.setState((s) => withUsage([...s.accountUsage.filter((entry) => entry.agent !== usage.agent || usageAccount(entry) !== usageAccount(usage)), usage], s.accounts))
        )
        if (full) rpc.on('accounts.changed', ({ accounts }) => useCore.setState((s) => ({
          accounts,
          // A reading of an account removed goes with it.
          ...withUsage(usageForKnownAccounts(s.accountUsage, accounts), accounts)
        })))
        // A sign-in meant to add an account signed in as one already there and was dropped: say why, by the
        // other account's name, since the new one is gone from the list before anyone could read a mark on it.
        if (full) rpc.on('accounts.notice', ({ agent, same }) => {
          const other = useCore.getState().accounts?.accounts.find((each) => each.agent === agent && each.id === same)
          showError(t('AgentAccounts.duplicate', { value1: other ? accountName(other) : same, value2: agentLabel(agent) }))
        })
        if (full) rpc.on('sources.listChanged', ({ sources }) => {
          if (readingSources) {
            sourceListChanged = true
            sourceInvestigationChanges.clear()
          }
          useCore.setState({ sources })
        })
        if (full) rpc.on('sources.autoInvestigationChanged', ({ run, ...change }) => {
          if (readingSources && !sourceListChanged) sourceInvestigationChanges.set(inboxKey(change), change)
          useCore.setState((s) => ({
            sources: s.sources && withSourceInvestigation(s.sources, change),
            ...(run && (sourceRunStop(run) || expiredQuestion(run) || reworkNotice(run)) ? { sourceRunStopped: run } : {})
          }))
        })
        // The last shell exiting puts the panel away, as closing the last tab would.
        if (full) rpc.on('terminals.changed', ({ terminals }) =>
          useCore.setState((s) => ({
            terminals,
            activeTerminalId: activeAmong(s.activeTerminalId, terminals),
            ...(terminals.length === 0 && s.terminalPanelOpen ? hiddenUtilityPanel(s, 'terminal') : {})
          }))
        )
        if (full) rpc.on('terminalCommands.changed', ({ commands }) => useCore.setState({ terminalCommands: commands }))
        if (full) rpc.on('bookmarks.changed', ({ bookmarks }) => useCore.setState({ bookmarks }))
        if (full) rpc.on('browserHistory.changed', () => useCore.setState((s) => ({ browserHistoryVersion: s.browserHistoryVersion + 1 })))
        if (full) rpc.on('chatCommands.changed', ({ commands }) => useCore.setState({ chatCommands: commands }))
        if (full && rpc.features.includes('coding-rules')) {
          rpc.on('codingRules.changed', ({ rules }) => {
            codingRulesVersion.set(rpc, (codingRulesVersion.get(rpc) ?? 0) + 1)
            codingRulesLoaded.add(rpc)
            useCore.setState({ codingRules: rules })
            // Refresh stale flags for any conversation whose rule snapshots are currently watched.
            const watched = ruleSnapshotListings.get(rpc)
            if (watched) for (const conversationId of watched.keys()) void loadConversationRuleSnapshots(rpc, conversationId)
          })
          rpc.on('codingRules.snapshotsChanged', ({ conversationId }) => {
            if (ruleSnapshotListings.get(rpc)?.has(conversationId)) void loadConversationRuleSnapshots(rpc, conversationId)
          })
        }
        if (full) rpc.on('skills.changed', ({ repos }) => useCore.setState({ skillRepos: repos }))
        if (full) rpc.on('mcpServers.changed', ({ servers }) => useCore.setState({ mcpServers: servers }))
        if (full) rpc.on('modelProviders.changed', ({ providers }) => useCore.setState((s) => ({
          modelProviders: providers,
          providerQuotaAlerts: providerAlertsStillRelevant(s.providerQuotaAlerts, providers)
        })))
        let pluginsChanged = false
        if (full) rpc.on('plugins.changed', ({ plugins }) => { pluginsChanged = true; receivePlugins(plugins) })
        if (full) rpc.on('schedules.changed', ({ runs }) => {
          if (!initialized) changedSchedules = runs
          useCore.setState({ schedules: runs })
        })
        if (full) rpc.on('routines.changed', ({ routines }) => {
          if (!initialized) changedRoutines = routines
          useCore.setState({ routines })
        })
        if (full) rpc.on('discussions.changed', ({ discussion }) => {
          discussionChanges?.set(discussion.id, discussion)
          useCore.setState((s) => ({ discussions: { ...s.discussions, [discussion.id]: discussion } }))
        })
        if (full) rpc.on('discussions.deleted', ({ id }) => {
          forgetSidebarOrder(id)
          discussionChanges?.set(id, null)
          forgetDiscussionPosts(id)
          saveDiscussionComposerDraft(id, EMPTY_DISCUSSION_DRAFT)
          useCore.setState((s) => {
            const { [id]: _removed, ...discussions } = s.discussions
            return {
              discussions,
              selectedDiscussionId: s.selectedDiscussionId === id ? null : s.selectedDiscussionId,
              saveDiscussionPresetTarget: s.saveDiscussionPresetTarget?.id === id ? null : s.saveDiscussionPresetTarget
            }
          })
        })
        if (full && rpc.features.includes('discussion-presets')) rpc.on('discussionPresets.changed', ({ presets }) => {
          if (!initialized) changedPresets = presets
          useCore.setState({ discussionPresets: presets })
        })
        if (full) rpc.on('discussions.posts', ({ discussionId, posts }) => receiveDiscussionPosts(discussionId, posts))
        if (full) rpc.on('todos.changed', ({ conversationId, groups }) => receiveTodos(conversationId, groups))
        if (full) rpc.on('pullRequests.changed', ({ taskId, links }) => {
          if (!initialized) pullRequestChanges[taskId] = links
          useCore.setState((s) => ({ pullRequests: { ...s.pullRequests, [taskId]: links } }))
        })
        if (full) rpc.on('sources.updatesChanged', ({ summaries }) => { sourceUpdateChanges = summaries; useCore.setState({ sourceUpdates: Object.fromEntries(summaries.map((summary) => [`${summary.target.kind}:${summary.target.id}`, summary])) }) })
        if (full) rpc.on('sources.writebackChanged', ({ writeback }) => useCore.setState((s) => ({ sourceWriteback: { ...s.sourceWriteback, [`${writeback.target.kind}:${writeback.target.id}`]: writeback } })))
        if (full) rpc.on('sources.inboxChanged', ({ inbox }) => {
          const key = inboxKey(inbox)
          if (inboxChanges) inboxChanges[key] = inbox
          useCore.setState((s) => ({ inboxes: { ...s.inboxes, [key]: inbox } }))
        })
        if (full) rpc.on('sources.loginPrompt', ({ flowId, promptId, prompt }) => patchLogin(flowId, () => ({ prompt: { promptId, prompt } })))
        if (full) rpc.on('sources.loginNotice', ({ flowId, notice }) => patchLogin(flowId, (login) => ({ notices: [...login.notices, notice] })))
        if (full) rpc.on('sources.loginFinished', ({ flowId, account, problem }) =>
          patchLogin(flowId, () => ({ prompt: null, result: { account, problem } }))
        )
        let summaryError: string | null = null
        const [tasks, conversations] = await startupDeadline(Promise.all([
          rpc.call('tasks.list', {}),
          fetchAttentionSummaries(rpc).catch((error) => { summaryError = error instanceof Error ? error.message : String(error); return null })
        ]))
        if (disconnected) throw new Error('connection closed')
        const supportsChatSettings = full && rpc.features.includes('prompt-suggestions')
        const supportsProfiles = withPetContext && rpc.features.includes('agent-profiles')
        if (full) loadStartupQuota(rpc)
        const { settings: changedChatSettings } = pendingChatSettings
        useCore.setState((s) => ({
          rpc, connection: 'connected', connectionError: null,
          chatSettings: changedChatSettings,
          chatSettingsStatus: changedChatSettings ? 'ready' : supportsChatSettings ? 'loading' : 'unsupported',
          ...(full && !rpc.features.includes('model-providers') ? { modelProviders: [], providerQuotaAlerts: [] } : {}),
          tasks: replaySummaryChanges(tasks, taskChanges),
          conversations: replaySummaryChanges(Object.values(conversations ?? s.conversations), conversationChanges),
          ...(rpc.features.includes('squads') ? {} : { squads: {}, squadRuns: {} }),
          ...(full && rpc.features.includes('discussions') ? {} : { discussions: {} }),
          agentProfilesUnavailable: supportsProfiles,
          ...(supportsProfiles ? {} : { agentProfiles: {} }),
          attentionSummaryMode: attentionSummaryMode(rpc), attentionSummaryLoading: false, attentionSummaryError: summaryError
        }))
        summariesLoaded = true
        if (changedChatSettings?.codingRulesEnabled) watchCodingRules()
        if (supportsChatSettings && !changedChatSettings) void loadChatSettings(rpc)
        taskChanges.clear()
        conversationChanges.clear()
        retryMs = RETRY_MS
        if (rpc.features.includes('squads')) {
          const changes = runChanges = new Map()
          void optionalStartupRead(rpc.call('squads.activeRuns', {})).then((runs) => {
            runChanges = null
            if (!runs) return
            const merged = replaySummaryChanges(runs, changes)
            useCore.setState((s) => s.rpc !== rpc ? s : {
              squadRuns: Object.fromEntries(Object.entries(merged).filter(([, run]) => s.tasks[run.taskId]))
            })
          })
        }
        if (supportsProfiles) void loadAgentProfiles(rpc)
        if (withSquads && rpc.features.includes('squads')) {
          const changes = squadChanges = new Map()
          void optionalStartupRead(rpc.call('squads.list', {})).then((squads) => {
            squadChanges = null
            if (squads) useCore.setState((s) => s.rpc !== rpc ? s : { squads: replaySummaryChanges(squads, changes) })
          })
        }
        if (full && rpc.features.includes('discussions')) {
          const changes = discussionChanges = new Map()
          void optionalStartupRead(rpc.call('discussions.list', {})).then((discussions) => {
            discussionChanges = null
            if (discussions) useCore.setState((s) => s.rpc !== rpc ? s : { discussions: replaySummaryChanges(discussions, changes) })
          })
        }
        const beforeOptionalReads = useCore.getState()
        if (full) void optionalStartupRead(rpc.call('terminals.list', {})).then((terminals) => {
          if (!terminals) return
          // A terminal change received during the read is newer than its snapshot.
          useCore.setState((s) => s.rpc === rpc && s.terminals === beforeOptionalReads.terminals
            ? { terminals, activeTerminalId: activeAmong(s.activeTerminalId, terminals) }
            : s)
        })
        if (full && rpc.features.includes('model-providers')) void optionalStartupRead(rpc.call('modelProviders.list', {})).then((providers) => {
          if (!providers) return
          useCore.setState((s) => s.rpc === rpc && s.modelProviders === beforeOptionalReads.modelProviders
            ? { modelProviders: providers, providerQuotaAlerts: providerAlertsStillRelevant(s.providerQuotaAlerts, providers) }
            : s)
        })
        // Asked only of a core that has one, and never waited for: it starts the host when it is down.
        if (full && rpc.features.includes('browser')) void rpc.call('browser.status', {}).then((status) => useCore.setState({ browser: status })).catch(() => {})
        if (full && rpc.features.includes('bookmarks')) void rpc.call('bookmarks.list', {}).then((bookmarks) => useCore.setState({ bookmarks })).catch(() => {})
        if (full && rpc.features.includes('keep-awake')) void rpc.call('system.awakeStatus', {}).then((awake) => useCore.setState({ awake })).catch(() => {})
        // What is left to do everywhere, for the overview; todos.changed keeps it current.
        if (full && rpc.features.includes('todo-overview')) void rpc.call('todos.open', {}).then((open) => open.forEach(({ conversationId, groups }) => receiveTodos(conversationId, groups))).catch(() => {})
        if (full && rpc.features.includes('chat-commands')) void rpc.call('chatCommands.list', {}).then((chatCommands) => useCore.setState({ chatCommands })).catch(() => {})
        if (full && rpc.features.includes('skills-library')) void rpc.call('skills.list', {}).then((skillRepos) => useCore.setState({ skillRepos })).catch(() => {})
        if (full && rpc.features.includes('mcp-servers')) void rpc.call('mcpServers.list', {}).then((mcpServers) => useCore.setState({ mcpServers })).catch(() => {})
        // A list that answers after a change was announced would be the older of the two.
        if (full && rpc.features.includes('plugins')) void rpc.call('plugins.list', {}).then((plugins) => { if (!pluginsChanged) receivePlugins(plugins) }).catch(() => {})
        if (full && rpc.features.includes('environment')) void loadEnvironment(rpc).catch(() => {})
        if (full) {
          readingSources = true
          void optionalStartupRead(rpc.call('sources.list', {})).then((sources) => {
            readingSources = false
            if (!sourceListChanged) useCore.setState((s) => {
              if (s.rpc !== rpc || (!sources && s.sources)) return s
              return { sources: [...sourceInvestigationChanges.values()].reduce(withSourceInvestigation, sources ?? []) }
            })
            sourceInvestigationChanges.clear()
          })
          inboxChanges = {}
          void optionalStartupRead(rpc.call('sources.inbox', {})).then((inboxes) => {
            const changes = inboxChanges
            inboxChanges = null
            if (!inboxes) return
            const currentInboxes = { ...Object.fromEntries(inboxes.map((inbox) => [inboxKey(inbox), inbox])), ...changes }
            useCore.setState((s) => s.rpc !== rpc ? s : {
              inboxes: currentInboxes,
              ...(s.inboxOpen && !Object.values(currentInboxes).some((inbox) => inbox.active) ? OVERVIEW : {})
            })
          })
        }
        const [sourceUpdates, pullRequestLinks, terminalCommands, schedules, routines, discussionPresets, agentGroups] = await Promise.all([
          full && rpc.features.includes('source-comments-v1') ? optionalStartupRead(rpc.call('sources.updateSummaries', {})) : undefined,
          full && rpc.features.includes('pull-requests') ? optionalStartupRead(rpc.call('pullRequests.listAll', {})) : undefined,
          full && rpc.features.includes('terminal-commands') ? optionalStartupRead(rpc.call('terminalCommands.list', {})) : undefined,
          full && rpc.features.includes('schedules') ? optionalStartupRead(rpc.call('schedules.list', {})) : undefined,
          full && rpc.features.includes('routines') ? optionalStartupRead(rpc.call('routines.list', {})) : undefined,
          full && rpc.features.includes('discussion-presets') ? optionalStartupRead(rpc.call('discussionPresets.list', {})) : undefined,
          full && rpc.features.includes('agent-groups') ? optionalStartupRead(rpc.call('agentGroups.list', {})) : undefined
        ])
        const pullRequests: Record<string, PullRequestLink[]> = {}
        for (const link of pullRequestLinks ?? []) (pullRequests[link.taskId] ??= []).push(link)
        useCore.setState((s) => {
          // Closing the connection releases pending optional reads without a snapshot.
          if (s.rpc !== rpc) return s
          return {
            schedules: changedSchedules ?? schedules ?? [],
            routines: changedRoutines ?? routines ?? [],
            discussionPresets: changedPresets ?? discussionPresets ?? [],
            agentGroups: changedGroups ?? agentGroups ?? [],
            pullRequests: { ...pullRequests, ...pullRequestChanges },
            sourceUpdates: Object.fromEntries((sourceUpdateChanges ?? sourceUpdates ?? []).map((summary) => [`${summary.target.kind}:${summary.target.id}`, summary])),
            terminalCommands: s.terminalCommands === beforeOptionalReads.terminalCommands ? terminalCommands ?? [] : s.terminalCommands,
            ...(rpc.features.includes('plugins') ? {} : { plugins: null }),
            // A core without pages (an older one, after a restart) has none to show.
            ...(s.section === 'plugin' && !rpc.features.includes('plugin-pages') ? { section: 'conversations' as const, pluginPage: null } : {})
          }
        })
        initialized = true
        // A core with no plugins has no themes or palettes of theirs to keep.
        if (!rpc.features.includes('plugins')) void syncPluginLooks([], null)
        await Promise.race([closed, superseded])
      } catch (error) {
        // A connection that failed while loading stays open otherwise, one more for every retry.
        opened?.close()
        if (!aborted) {
          const failure = connectionFailure(error)
          // Said once per reason, not every second.
          if (failure !== useCore.getState().connectionError) console.warn('[antumi] cannot use core', error)
          useCore.setState({ connectionError: failure })
        }
      } finally {
        connectingEndpoint = null
        abortPendingConnect = null
        activeRpc = null
        supersedeActiveRpc = null
        connectedEndpoint = null
      }
      if (mySeq !== connectionSeq) break
      // A sign-in belongs to the connection that started it; core has dropped it.
      forgetBadges()
      useCore.setState({ rpc: null, connection: 'connecting', login: null, environment: null, environmentLoadFailed: false, chatSettings: null, chatSettingsStatus: 'loading', codingRules: [], conversationRuleSnapshots: {} })
      if (readySeq !== attemptReadySeq) {
        retryMs = RETRY_MS
        continue
      }
      const woken = await waitForRetry(retryMs)
      if (mySeq !== connectionSeq) break
      retryMs = woken ? RETRY_MS : Math.min(retryMs * 2, 15_000)
    }
  })()
}
