import { applyActiveAgentProxy, blankProxyUnset, refreshActiveAgentProxy } from './agent-proxy'
import type { AgentDefaultModel, BriefCheckInput, BriefItemDraft, BriefSnapshot, ChatCommand, ChatReference, AgentProfile, FileRewind, ModelProvider, PluginView, ProviderRoute, SkillRef, WorkFailureNotice } from '@antumi/protocol'
import { BriefProgress } from '@antumi/protocol'
import { agentCliAccess } from './agent-cli-access'
import { limitChatPage } from './chat-page-limit'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { lstat, mkdir, readFile, realpath, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { accountsSupported, isAgentKind, isAuthoritativeCatalog, keptServiceTier, offersServiceTier, DEFAULT_AGENT_CONCURRENCY, hasReadOnlyFence, readOnlyManaged, workspaceReadOnlyFor, ownEntry, channelPlatform, coordinates, coordinating, agentMode, answersAttended, delegatesUnattended, heldMode, isHome, agentUpdateMessage, hasAgentUpdateNote, withoutAgentUpdateNote, withoutMessageNotes, scheduledRunMessage, RENEWED_HOME_NOTE, renewedHomeMessage, hasRenewedHomeNote, hasWorkNote, withoutWorkNote, workNoteMessage, hasMemoryUpdateNote, memoryUpdateMessage, type KnownMemory, type MemoryChanges, branchSwitchMessage, delegationWritingMessage, withoutDelegationWritingNote, chatReferencesFor, chatReferencesIn, canHaveHelper, helperAllowsMode, isHelper, agentDescriptor, agentSupportsReadOnly, modelPrice, providerEndpoint, type CostBaseline, canAddConversationProject, checkEditAdditionalProjects, checkSwitchBranch, checkMoveConversationProject, conversationProject, handoffMessage, isPlanApproval, parseHandoffMessage, MAX_TASK_REPOS, type AgentKind, type ChatCatalog, type ChatImage, type ChatItem, type ChatModel, type ChatOption, type ChatSettings, type CommitPushResult, type CommitResult, type PushResult, type Conversation, type ConversationMessage, type ConversationSearchHit, type ConversationStage, type FileDiff, type FolderChanges, type ProjectBranches, type ProjectHead, type ChatDecision, type KnowledgeBase, type TaskSource, type UnattendedMode, type ChatPermissionMode, needsCatalogForMode, startModes, unattendedPermission, agentBypassMode, restorePermissionMode, isAntumiRequest , PROCESS_OWNER_ENV, processOwner, parseProcessOwner } from '@antumi/protocol'
import type { DaemonEvent, SessionInfo } from '@antumi/protocol/node'
import { AGENT_CALL_TOOLS, ALLOW_SITE_ALWAYS, CHANNEL_MCP_SERVER_NAME, MEMORY_NOTE_TOOL, SQUAD_CALL_TOOLS, canReuseConversation, conversationAsking, conversationWaiting, forChannels, isLocked, DEFAULT_ACCOUNT, plainTeamMentions, type ConversationChannel, type ConversationConfiguration, type TaskLaunchOptions } from '@antumi/protocol'
import { channelPrompt, openChannelNote } from './channel-prompt'
import type { RunMeasure } from './agent-run-store'
import type { AttachmentStore } from './attachment-store'
import { isLiteralSlashPrompt, NO_FILES_TO_REWIND, WHOLE_SESSION_FORK, type ChatAnswer, type ChatStageOptions, type StageMessage } from './chat-driver'
import { catalogOf, probeChatCatalog, probeChatCommands } from './chat-catalog'
import { ChatHost, type ChatStage } from './chat-host'
import { ChatLog, type LoggedRecord } from './chat-log'
import { ChatStartReports, type ChatStartSnapshot } from './chat-start-report'
import packageJson from '../package.json' with { type: 'json' }
import { chatDeliveryStatus, chatSendAttempt } from './chat-delivery-status'
import type { Transcript } from './agent-transcripts'
import type { SessionHost } from './daemon-client'
import { ConversationStore } from './conversation-store'
import { folderChanges, folderDiff, folderHead } from './conversation-changes'
import { projectGroupPath, projectGroupPaths } from './git-workspaces'
import { adapterOf, checkUnattended } from './agents'
import type { AgentAdapter, AgentLaunch, AgentStage, CancelGrace } from './agents/agent-adapter'
import type { AgentMcpServer, McpServer } from './agent-command'
import { chatCommand } from './conversation-command'
import { foldersInUse, launchDir, launchLeftovers, launchRoot, removeLaunch, type StageRef } from './stage-launch'
import { searchMessage, searchSnippet } from './conversation-search'
import { buildHandoff } from './conversation-handoff'
import { contextGuard, isContextOverflowText } from './task-checkpoint'
import { buildHelperContext, HELPER_CONTEXT_MESSAGES } from './helper-context'
import { agentCallsNote, askCallerNote, callerQuestionsNote, coordinatorNote, handedOutNote, LOOK_ONLY_NOTE, NOT_COORDINATING, READ_ONLY_NOTE, SCHEDULED_GO_TEXT, teamCallsNote, UNATTENDED_NOTE, UNATTENDED_WAITS_NOTE } from './agent-prompt'
import { UNATTENDED_QUESTION_WAIT_MS, channelAnswer, openChannelAnswer, unattendedAnswer } from './unattended-answer'
import { antumiToolAnswer } from './antumi-tool-answer'
import { branchHolders, createProjectBranch, projectBranches, switchProjectBranch } from './project-branches'
import { resolveStart } from './task-start'
import { commitAll, commitAndPush, pushBranch } from './project-commit'
import type { ProjectRegistry } from './project-registry'
import { appendBriefNote, compactPromptDocument, draftBriefItems, extractBriefItems, mergeBriefItems, renderBriefDocument, type PromptDocument } from './prompt-brief'
import { Rejection } from './rejection'
import { isolatedHistoryHome } from './agents/isolated-history'
import type { UsageReport } from './usage-source'
import { normalizeRepoPath, prepareConversationWorktrees, projectHead, restoreWorktree } from './workspace'
import { worktreeRoots, type WorktreeRoots, type WorktreeRootsInput } from './worktree-roots'
import type { NewWorktree, WorktreeSetup } from './worktree-setup'
import { WireLog } from './wire-log'
import { ConversationTitles, type TitleGenerator } from './conversation-titles'
import { conversationRoute, decideRoute, providerLaunch, sameRoute, type RouteDecision } from './conversation-route'
import type { ModelProviderStore } from './model-providers'
import type { AccountLaunch, AgentAccountStore } from './agent-accounts'
import type { ProviderLaunch } from './provider-launch'
import type { QuickProvider } from './quick-request'
import { FREED_ATTACHMENT_GRACE_MS, type AttachmentSweeper } from './attachment-sweep'
import { STREAM_IDLE_RETRY_DELAYS_MS, STREAM_IDLE_RETRY_LIMIT, STREAM_IDLE_RETRY_PROMPT, isRetryableEmptyStreamTimeout, isStreamIdleTimeoutText } from './stream-idle-timeout'

export type ConversationEvent =
  | { type: 'changed'; conversation: Conversation }
  | { type: 'workFailed'; notice: WorkFailureNotice }
  | { type: 'deleted'; id: string }
  // A conversation made from another's chat, told before its agent starts.
  | { type: 'forked'; id: string; sourceId: string }
  | { type: 'chatItems'; conversationId: string; items: ChatItem[] }
  | { type: 'importedItems'; conversationId: string; items: ChatItem[]; replaceStage?: string }
  | { type: 'prompt'; conversationId: string; stageId: string; ref: string }
  | { type: 'chatDelta'; conversationId: string; stageId: string; itemId: string; append: string }
  // A plan approved in a task's chat, for the task to keep as the one it carries out.
  | { type: 'planApproved'; taskId: string; plan: { markdown: string; agent: AgentKind; stageId: string; requestId: string } }
  // A running chat agent reported its account's limits.
  | { type: 'usage'; agent: AgentKind; account: string; report: UsageReport }

// waits: nobody watches, yet nothing is answered for the user: its agent is held to a mode that
// asks, which is as far as they let it go, so what it asks waits for them.
type UnattendedRun = { mode?: UnattendedMode; permission: ChatPermissionMode; reads?: 'allow' | 'only'; waits?: true }
// A run that does not go as a mode says (runScheduled's held): it only reads, or waits for the user.
function heldRun({ permission, reads, waits }: { permission: ChatPermissionMode; reads?: 'only'; waits?: true }): UnattendedRun {
  return { permission, ...(reads ? { mode: 'acceptEdits' as const, reads } : {}), ...(waits ? { waits } : {}) }
}
type AutomaticInvestigationHooks = { owns(id: string): boolean; takeover(id: string): void; unattended?(id: string): UnattendedRun | null }
// A saved agent's notes from earlier runs, as its conversation's agent is given them (agent-memory-note.ts).
// prepare: before a start, the note that process gets, at most `room` long; tools: whether its
// agent has Antumi's tools to write to its memory with. given: what the conversation's process was
// started with. named: the provider named the session it runs.
type AgentMemoryHooks = {
  // conversation: as it launches, with the profile it is given though not saved with it yet.
  prepare(conversationId: string, session: { providerSessionId: string | null; resume: boolean }, room: number, tools: boolean, conversation: Conversation): Promise<string | null>
  given(conversationId: string): string | null
  named(conversationId: string, providerSessionId: string): void
  // What changed in its memory since its session was given it, said with its next message.
  changes?(conversationId: string): Promise<{ changes: MemoryChanges; known: KnownMemory[] } | null>
  told?(conversationId: string, known: readonly KnownMemory[]): void
}
type CodingRulesHooks = {
  prepareForStage(conversation: Conversation, stage: ConversationStage, fixedInstructionChars: number, hasMemory: boolean, resumedStageId?: string | null): Promise<string | null>
  copySnapshot(from: { conversationId: string; stageId: string }, to: { conversationId: string; stageId: string }): void
  given(conversationId: string, stageId?: string | null): string | null
  dropConversation(conversationId: string): void
}
// All a start's instructions may run to: they ride on the command line, which Windows holds to
// 32,767 characters, and Codex takes them JSON-encoded, which grows them.
const MAX_INSTRUCTION_CHARS = 24_000
export type ChatStageRef = { conversationId: string; taskId: string | null; stageId: string; agent: AgentKind; ended: boolean }

// How a task's chat starts a stage: where its agent works (worktrees once the task runs, its projects
// while it only plans), and whether it goes on with the last session or takes one of its own (a first
// start, or planning giving way to carrying the plan out).
// What a model choice holds: see TaskLaunchOptions.
export type ModelChoice = Pick<TaskLaunchOptions, 'model' | 'effort'>
// What an agent takes over with on a handoff; each left out stays as the chat last had it.
// modelProvider: the provider it runs on from here, null its own account.
export type HandoffChoice = Pick<TaskLaunchOptions, 'permissionMode' | 'model' | 'effort'> & { references?: ChatReference[]; images?: readonly string[]; modelProvider?: string | null }

export type TaskChatLaunch = TaskLaunchOptions & {
  profile?: AgentProfile
  cwd: string
  extraDirs: readonly string[]
  // The task's reference projects, which the agent may read but never edit.
  referenceDirs?: readonly string[]
  planOnly: boolean
  workspaceReadOnly?: boolean
  // Read-only by its brief alone, in the mode given (Conversation.readOnlyByInstruction).
  readOnlyByInstruction?: boolean
  session: 'new' | 'resume'
  // Files the agent may read without asking, such as the task's images.
  readable?: readonly string[]
  allowBypass?: boolean
  // What the user adds for the next agent when the task's agent changes on the way.
  handoffNote?: string
  // The provider the agent taking over runs on, null its own account (HandoffChoice.modelProvider).
  handoffProvider?: string | null
  references?: ChatReference[]
  images?: readonly string[]
  // The user readies the chat themselves, to write to it (see ConversationService.setSquadGuard).
  byUser?: boolean
  // The stage's first message. An agent going on from a handoff reads it there, in the turn the
  // handoff opens; otherwise it is sent once the agent is up.
  opening?: { text: string; imageIds: readonly string[] }
  deferOpening?: boolean
}

// What a stage's start takes beyond the agent: see TaskChatLaunch; moved says the agent works
// somewhere else than its last stage did.
// brief: a file written for the first stage to read before anything else, sent as a handoff is.
type StageLaunch = { byUser?: boolean; beforeStart?: () => void; providerSwitch?: boolean; skipProjectSetup?: boolean; ref?: string; fresh?: boolean; moved?: boolean; rerouted?: boolean; planOnly?: boolean; backend?: string | null; account?: string | null; readable?: readonly string[]; fork?: ForkPoint; opening?: TaskChatLaunch['opening']; deferOpening?: boolean; brief?: string; references?: ChatReference[]; images?: readonly ChatImage[]; profile?: AgentProfile }
// What a chat start had got to when it failed: the command built, the environment set, and when
// the process was asked for.
type StartAttempt = { command: { command: string; args: readonly string[] }; env: Record<string, string> | null; unsetEnv: readonly string[]; spawnedAt: number | null; preferred: ChatStageOptions['preferred']; backend: string | null }
type GitPreparation = <T>(dirs: readonly string[], run: () => Promise<T>, options: { requireIdle: boolean; exceptConversationId?: string; switchTo?: string }) => Promise<T>
// The provider session another conversation's stage ran, taken over through the turn `at` names;
// neither null means a session the agent can fork, else the fork starts afresh.
// latest: the point is the last the agent's session holds, so the session forked whole is the same.
// routeKey: the route that session was opened on (ProviderRoute.key), null on the agent's own account.
type ForkPoint = { providerSessionId: string | null; at: string | null; latest: boolean; routeKey: string | null; account: string | null; isolatedHistory: boolean; newConversation?: boolean }
// Where a chat is cut for a fork (cutPoint): the stages through the cut one, what of it is kept,
// and the agent whose session the fork goes on from.
type ForkCut = { stages: ConversationStage[]; index: number; cutStage: ConversationStage; kept: ChatItem[]; fork: ForkPoint; agent: AgentKind }

// How a fork's first stage takes the source's session over on the route it runs on: whole (the
// point is the session's latest turn, for an agent that forks only whole), at the point, or not at
// all, when the copied chat reaches it as a handoff. What rewindCheck tells and startFork does.
function forkTakeover(agent: AgentKind, fork: ForkPoint, decision: RouteDecision): 'whole' | 'at' | null {
  const { nativeFork } = adapterOf(agent).session
  const routeKey = decision.kind === 'provider' ? decision.route.key : null
  if (fork.providerSessionId === null || fork.routeKey !== routeKey) return null
  if (nativeFork === 'latest' && fork.latest) return 'whole'
  return nativeFork === 'any' && fork.at !== null ? 'at' : null
}
function noServiceTier(agent: AgentKind): Rejection {
  return new Rejection('invalid-params', `${agentDescriptor(agent).label} 当前配置不支持指定速度档`)
}

type OpeningChat = { sessionId: string; stop: Promise<void> | null; abort: AbortController }
type PendingLaunch = { agent: AgentKind; opening: OpeningChat | null; finished: Promise<void>; cancel?: Rejection }
type CatalogCacheEntry = {
  promise: Promise<ChatCatalog | null>
  // Timestamp (ms) of the probe or stage start that produced this catalog, compared against config mtime.
  observedAt: number
}

// Latest mtime (ms) among an agent's user-level config files, or null when none exist or are readable.
async function latestCatalogConfigMtime(files: readonly string[]): Promise<number | null> {
  let latest: number | null = null
  await Promise.all(files.map(async (file) => {
    const info = await stat(file).catch(() => null)
    if (info?.isFile() && (latest === null || info.mtimeMs > latest)) latest = info.mtimeMs
  }))
  return latest
}

// A chat page stops adding older stages once it holds this many items.
const CHAT_PAGE_ITEMS = 1000
const STOP_GRACE_MS = 5000
const KILL_GRACE_MS = 2000
// How long settled() waits for an interrupted turn to end before letting the caller go on.
const SETTLE_TIMEOUT_MS = 20_000
// How long a stage folder waits before it goes where no process can be seen using it, and how
// often one still in use is looked at again.
const LAUNCH_SWEEP_GRACE_MS = 30_000
// A chat agent left this long with nothing to do is let go (see releaseIdle).
const CHAT_IDLE_MS = 30 * 60_000
// Long enough for one draft's slashes; a skill installed since shows within a couple of minutes.
const COMMAND_READ_TTL_MS = 2 * 60_000

// Whether `promise` settles within `ms`.
function settles(promise: Promise<void>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms)
    timer.unref()
    void promise.then(() => {
      clearTimeout(timer)
      resolve(true)
    })
  })
}

// Each an existing directory, by its real path and as picked; `taken` are real paths already in use.
async function resolveProjects(projectPaths: readonly string[], taken: readonly string[] = []): Promise<{ projects: string[]; picked: string[] }> {
  const projects: string[] = []
  const picked: string[] = []
  for (const rawPath of projectPaths) {
    const projectPath = normalizeRepoPath(rawPath)
    if (!(await stat(projectPath).catch(() => null))?.isDirectory()) {
      throw new Rejection('invalid-workspace', 'project must be an existing absolute directory')
    }
    const resolved = await realpath(projectPath)
    if (projects.includes(resolved) || taken.includes(resolved)) throw new Rejection('duplicate-project')
    projects.push(resolved)
    picked.push(projectPath)
  }
  return { projects, picked }
}

// A request an agent left for the user, as ownerAsked is told of it.
export type OwnerRequest = { requestId: string; kind: 'approval' | 'question' }

export class ConversationService {
  private taskCheckpointHook: ((conversationId: string, turns: readonly Extract<ChatItem, { kind: 'turn' }>[]) => void) | null = null
  setTaskCheckpointHook(hook: NonNullable<ConversationService['taskCheckpointHook']>): void { this.taskCheckpointHook = hook }
  private importHooks: { before(id: string, agent: AgentKind, nativeId: string): Promise<void>; after(id: string): Promise<void> } | null = null
  setImportHooks(hooks: NonNullable<ConversationService['importHooks']>): void { this.importHooks = hooks }
  private delegationStatus: ((id: string) => Conversation['delegation']) | null = null
  setDelegationStatus(status: (id: string) => Conversation['delegation']): void { this.delegationStatus = status }
  private delegationDelivery: {
    status(id: string): Conversation['delegationDelivery']
    waitingStatus?(id: string): Conversation['delegationWaiting']
    resolve(id: string, batchId: string, action: 'retry' | 'markHandled'): Promise<void>
  } | null = null
  setDelegationDelivery(delivery: NonNullable<ConversationService['delegationDelivery']>): void { this.delegationDelivery = delivery }
  async resolveDelegationDelivery(id: string, batchId: string, action: 'retry' | 'markHandled'): Promise<void> {
    this.writable(id)
    if (!this.delegationDelivery) throw new Rejection('delegation-delivery-unavailable')
    await this.delegationDelivery.resolve(id, batchId, action)
  }
  // Told when a conversation is made and when one is put away by the user, as plugin events are:
  // it must not throw or block. A helper's is not told.
  private lifecycleListener: { created(conversation: Conversation): void; archived(conversation: Conversation): void } | undefined
  setLifecycleListener(listener: NonNullable<ConversationService['lifecycleListener']>): void { this.lifecycleListener = listener }
  private announce(event: 'created' | 'archived', conversation: Conversation): Conversation {
    try { this.lifecycleListener?.[event](conversation) } catch (error) { console.error(`[antumi-core] a conversation ${event} listener failed:`, error instanceof Error ? error.message : error) }
    return conversation
  }
  refreshDelegation(id: string): void { const conversation = this.store.get(id); if (conversation) this.changed(conversation) }
  private delegationAvailable: ((id: string) => boolean) | null = null
  setDelegationAvailable(available: (id: string) => boolean): void { this.delegationAvailable = available }
  // Whether delegations it made are still open: archiving would cancel them and drop their results.
  private delegationOpen: ((id: string) => boolean) | null = null
  setDelegationOpen(open: (id: string) => boolean): void { this.delegationOpen = open }
  private callCleanup: ((id: string) => Promise<void>) | null = null
  setCallCleanup(cleanup: (id: string) => Promise<void>): void { this.callCleanup = cleanup }
  // Refuses a start or a message the conversation may not take now. byUser: the user's own doing,
  // which a delegated member editing the same directories does not hold off; it then answers with
  // who edits where, for the note the message carries (AgentProfileService.guard).
  private squadGuard: ((conversation: Conversation, byUser: boolean) => string[] | null | void) | null = null
  setSquadGuard(guard: (conversation: Conversation, byUser: boolean) => string[] | null | void): void { this.squadGuard = guard }

  // Core's chat settings say; main hands them over before any stage starts.
  private promptSuggestions = false
  private userBrowser: boolean | undefined
  private userTodos = true
  private claudeAutoCompactWindow: number | null = null
  private isolatedHistory: Record<string, boolean> = {}
  private agentDefaultModels: Partial<Record<AgentKind, AgentDefaultModel>> = {}
  private knowledgeBase: KnowledgeBase | null = null
  private readonly worktreesRoot: WorktreeRoots | null
  private readonly retiring = new Set<string>()
  private readonly launchReleases = new Map<string, Promise<void>>()
  private readonly pendingLaunchRecovery = new Map<string, Promise<void>>()
  private readonly pendingLaunchReleases = new Map<string, Promise<void>>()
  private readonly launching = new Map<string, PendingLaunch>()
  // Idle chats being stopped so a launch fits (see room).
  private readonly evicting = new Set<string>()
  // Issue conversations whose issue is being fetched, or failed to be (see openInvestigation).
  private readonly fetchingIssues = new Map<string, NonNullable<Conversation['preparing']>>()
  // Conversations whose last start took its opening into the handoff it began from.
  private readonly openedInHandoff = new Set<string>()
  private readonly deferredOpenings = new Map<string, { text: string; imageIds: string[]; handoffPath: string | null }>()
  private readonly gitSending = new Map<string, number>()
  private gitPreparation: GitPreparation | null = null
  setGitPreparation(prepare: GitPreparation): void { this.gitPreparation = prepare }
  private gitGuard: ((dirs: readonly string[]) => Promise<void>) | null = null

  isGitPending(id: string): boolean { return this.launching.has(id) || this.gitSending.has(id) }

  setGitGuard(guard: (dirs: readonly string[]) => Promise<void>): void { this.gitGuard = guard }
  private worktreeSetup: Pick<WorktreeSetup, 'requireTrusted' | 'setUp'> | null = null
  setWorktreeSetup(setup: Pick<WorktreeSetup, 'requireTrusted' | 'setUp'>): void { this.worktreeSetup = setup }

  // start: the project's head once a branch was checked out in it, where the conversation's work now begins.
  recordGitChange(id: string, project: string, branch: string, start?: string): void {
    const conversation = this.get(id)
    if (start && !conversation.taskId) this.store.setProjectStart(id, project, start)
    this.store.setSwitchedBranches(id, { ...this.store.switchedBranches(id), [project]: branch })
    this.changed(this.get(id))
  }
  private maxConcurrentAgents = 20
  private agentConcurrency: Partial<Record<AgentKind, number>> = {}
  private automaticInvestigation: AutomaticInvestigationHooks | null = null
  setAutomaticInvestigation(hooks: AutomaticInvestigationHooks): void { this.automaticInvestigation = hooks }
  private agentMemory: AgentMemoryHooks | null = null
  setAgentMemory(hooks: AgentMemoryHooks): void { this.agentMemory = hooks }
  private codingRules: CodingRulesHooks | null = null
  setCodingRules(hooks: CodingRulesHooks): void { this.codingRules = hooks }
  // Whether the conversation is a squad's leader: the chat of a task given to a squad, where the
  // leader plans and then leads. Nothing on the conversation itself says so.
  private squadLeader: ((conversation: Conversation) => boolean) | null = null
  setSquadLeader(leads: (conversation: Conversation) => boolean): void { this.squadLeader = leads }

  private capacityReleased: (() => void) | null = null
  private readonly freshCatalogs = new Set<AgentKind>()
  private readonly catalogs = new Map<AgentKind, Map<string | undefined, CatalogCacheEntry>>()
  // agent|account whose last catalog probe failed, so the next probe says it is a retry.
  private readonly failedCatalogs = new Set<string>()
  // Command reads by environment, each kept a while so typing / again starts no agent.
  private readonly commandReads = new Map<string, { at: number; read: Promise<ChatCommand[] | null> }>()
  private readonly catalogProblems = new Map<AgentKind, { account: string | undefined; reason: string; message: string; detail?: string }>()
  private readonly observedEfforts = new Map<AgentKind, Map<string, readonly string[]>>()
  private readonly loadedEfforts = new Set<AgentKind>()
  // By agent and provider: the revision last asked about, and its answer being read.
  private readonly providerLevelProbes = new Map<string, { revision: number; done: Promise<void> }>()
  private readonly chats: ChatHost
  private readonly titles: ConversationTitles
  // Sessions being stopped on purpose: their exit reads as a stop, not a crash.
  private readonly stopping = new Set<string>()
  private readonly agentStops = new Map<string, Promise<void>>()
  // Sessions readied for a message their caller sends next (continue), until one goes.
  private readonly readied = new Set<string>()
  private readonly exitWaiters = new Map<string, () => void>()
  // The stage folder each running agent's launch wrote to, by its daemon session (stage-launch.ts),
  // and the stages whose launch is under way, before the daemon names a session for them.
  private readonly launches = new Map<string, StageRef & { at: number }>()
  private readonly configurationChanges = new Set<string>()
  private readonly preparing = new Set<string>()
  // Stage folders no session here accounts for, kept until it is shown no process uses them: by
  // folder, since when it may go (where the platform cannot see who uses one).
  private readonly doubtful = new Map<string, number>()
  private doubtTimer: NodeJS.Timeout | null = null
  // Which folders running processes still name (stage-launch.ts); a test may stand in for the platform.
  inspectLaunches: (dirs: readonly string[]) => Promise<Set<string> | null> = (dirs) => foldersInUse(dirs)

  // Callers waiting for a conversation's turn to have ended (settled()).
  private readonly settleWaiters = new Map<string, Set<() => void>>()
  // The tail of each conversation's sends and retries, for an agent that takes them one at a time.
  private readonly serialActions = new Map<string, Promise<void>>()
  // Antumi's own questions waiting on the user, by request id.
  private readonly asks = new Map<string, { resolve: (answer: ChatAnswer) => void; reject: (error: Error) => void }>()
  // Conversations a scheduled run is carrying out, by the mode it runs in: nobody is there, so
  // what their agents ask is answered as the mode says (unattendedAnswer) until the user acts in
  // them. Kept in memory: after a restart, a request waits for the user, as it always did.
  // permission: the agent's own mode the run works in (unattendedPermission), which an approved
  // plan returns to.
  private readonly unattended = new Map<string, UnattendedRun>()
  private readonly scheduledPrompts = new Map<string, Map<string, UnattendedRun>>()
  // Requests already answered that way, which the next items may still show as open.
  private readonly autoAnswered = new Set<string>()
  // Questions such a run's agent asked, waiting a while for the user before Antumi answers them
  // (UNATTENDED_QUESTION_WAIT_MS), by conversation and request id.
  private readonly heldQuestions = new Map<string, NodeJS.Timeout>()
  // Modelled on the usage-limit resumes above, but short-lived and in-memory: a zero-output model
  // request that hit Claude's stream-idle timeout is continued in the same provider session.
  private readonly streamIdleRetries = new Map<string, { attempts: number; turnId: string; timer: NodeJS.Timeout | null; watchdog?: boolean }>()
  // Once a fresh checkpoint session has been tried, don't recreate one forever on a dead gateway.
  private readonly streamIdleFallbackUsed = new Set<string>()
  // The turn the no-progress watchdog just stopped. Its interrupted turn must not reset the retry
  // count before the watchdog arms the next continuation.
  private readonly streamIdleWatchdog = new Set<string>()
  private streamIdleFallbackHook: ((conversationId: string) => boolean | Promise<boolean>) | null = null
  // How long such a question waits; a test may shorten it.
  questionWaitMs = UNATTENDED_QUESTION_WAIT_MS

  private sweeper: Pick<AttachmentSweeper, 'mentionedBy' | 'sweep'> | null = null

  constructor(
    private readonly store: ConversationStore,
    private readonly daemon: SessionHost,
    private readonly sessionsRoot: string,
    private readonly emit: (event: ConversationEvent) => void,
    private readonly projects: ProjectRegistry,
    private readonly attachments: AttachmentStore,
    // Antumi's MCP server for a conversation's agent, acting for that conversation; null leaves the
    // agent without Antumi's tools.
    private readonly mcp: ((conversationId: string) => McpServer) | null = null,
    // Where a conversation started in worktrees lays them out; null offers none.
    worktreesRoot: WorktreeRootsInput | null = null,
    // Where chat stages' raw traffic goes while the user has it on; null keeps none.
    private readonly wire: WireLog | null = null
  ) {
    this.worktreesRoot = worktreesRoot === null ? null : worktreeRoots(worktreesRoot)
    this.titles = new ConversationTitles(store, (conversation) => this.changed(conversation))
    this.chats = new ChatHost(daemon, sessionsRoot, attachments, {
      settled: (stage, items) => {
        this.titles.observe(stage.conversationId, items)
        const turns = items.filter((item): item is Extract<ChatItem, { kind: 'turn' }> => item.kind === 'turn')
        if (turns.length === 0) return
        try {
          this.taskCheckpointHook?.(stage.conversationId, turns)
        } catch (error) {
          console.error('[antumi-core] task checkpoint hook failed:', error instanceof Error ? error.message : error)
        }
        this.observeStreamIdle(stage.conversationId, turns)
      },
      turnFailed: (stage, turn) => {
        const conversation = this.store.get(stage.conversationId)
        if (!conversation?.sessionId || this.stopping.has(conversation.sessionId) || !this.hasOwnFailureNotice(conversation)) return
        const id = turnFailureId(stage.stageId, turn.id)
        const reason = turn.failureReason
        this.emit({ type: 'workFailed', notice: { id, conversationId: conversation.id, kind: 'turn', ...(reason && { reason }) } })
      },
      items: (conversationId, items) => {
        this.rememberMode(conversationId, items)
        this.rememberCatalog(conversationId, items)
        this.rememberContext(conversationId, items)
        this.settleAsks(items)
        this.emit({ type: 'chatItems', conversationId, items })
        this.answerOpenChannel(conversationId, items)
        this.answerUnattended(conversationId, items)
        this.answerAllowed(conversationId, items)
        this.carryOutPlans(conversationId, items)
        this.refuseForChannel(conversationId, items)
        this.answerAntumiTools(conversationId, items)
        // After those: what they answered is not the user's. A question asked in passing waits on nobody.
        const left = items.flatMap((item) => (item.kind === 'approval' || (item.kind === 'question' && !item.async)) && item.resolution === null
          && !this.autoAnswered.has(`${conversationId}:${item.stageId}:${item.requestId}`) ? [{ requestId: item.requestId, kind: item.kind }] : [])
        if (left.length) this.ownerAsked?.(conversationId, left)
      },
      delta: (conversationId, stageId, itemId, append) => this.emit({ type: 'chatDelta', conversationId, stageId, itemId, append }),
      messages: (stage, messages) => messages.forEach((message) => this.recordChatMessage(stage, message)),
      prompt: (stage, ref) => {
        const pending = this.scheduledPrompts.get(stage.conversationId)
        const run = pending?.get(ref)
        const rollback = run ? this.installUnattended(stage.conversationId, run) : undefined
        pending?.delete(ref)
        if (pending?.size === 0) this.scheduledPrompts.delete(stage.conversationId)
        this.emit({ type: 'prompt', conversationId: stage.conversationId, stageId: stage.stageId, ref })
        return rollback
      },
      provider: (stage, providerSessionId) => {
        this.store.setProviderSession(stage.stageId, providerSessionId)
        this.agentMemory?.named(stage.conversationId, providerSessionId)
      },
      activity: (conversationId) => {
        const current = this.store.get(conversationId)
        if (current) this.changed(current)
      },
      offset: (stageId, end) => this.store.setChatOffset(stageId, end),
      // A stage on a provider reports the provider's limits, not the agent's account's; any other,
      // the limits of the account it runs on.
      usage: (stage, report) => {
        if (!stage.options.providerModels) this.emit({ type: 'usage', agent: stage.agent, account: this.store.stage(stage.stageId)?.account ?? DEFAULT_ACCOUNT, report })
      },
      turnStalled: (conversationId, sessionId) => {
        const agent = this.store.get(conversationId)?.agent
        const grace = agent ? adapterOf(agent).turns?.stopAfterCancel : undefined
        if (!grace) return
        void this.stopAfterCancel(sessionId, grace).catch(() => {})
      },
      turnTimedOut: (stage) => {
        void this.recoverStreamIdleStall(stage.conversationId).catch((error: unknown) => {
          console.error('[antumi-core] recovering a silent turn failed:', error instanceof Error ? error.message : error)
        })
      },
      maySendQueued: (sessionId) => !this.stopping.has(sessionId),
      sessionLost: (stage, sessionId) => {
        this.store.endStage(stage.stageId, null)
        this.handleExit(sessionId, null)
      }
    }, Date.now, wire)
  }

  // The task layer can continue a task whose old provider session keeps hitting stream-idle
  // timeouts from its durable checkpoint in a fresh session. Returns whether it took the chat.
  setStreamIdleFallbackHook(hook: ((conversationId: string) => boolean | Promise<boolean>) | null): void {
    this.streamIdleFallbackHook = hook
  }

  // A stream-idle timeout leaves a failed turn with no output. Retry such a turn on the same
  // provider session a few times; the alternative was waiting for the user to notice hours later.
  private observeStreamIdle(conversationId: string, turns: readonly Extract<ChatItem, { kind: 'turn' }>[]): void {
    for (const turn of turns) {
      const previous = this.streamIdleRetries.get(conversationId)
      if (previous?.turnId === turn.id) continue
      if (turn.state === 'interrupted' && this.streamIdleWatchdog.has(conversationId)) continue
      if (turn.state === 'completed' || turn.state === 'interrupted') {
        this.cancelStreamIdleRetry(conversationId, true)
        if (turn.state === 'completed') this.streamIdleFallbackUsed.delete(conversationId)
        continue
      }
      if (turn.state !== 'failed') continue
      if (isContextOverflowText(turn.error)) {
        this.cancelStreamIdleRetry(conversationId, true)
        if (this.streamIdleFallbackHook && !this.streamIdleFallbackUsed.has(conversationId)) {
          this.streamIdleFallbackUsed.add(conversationId)
          const id = `context-overflow-checkpoint:${turn.id}`
          const text = '任务上下文已经超出模型可接受的长度。Antumi 正在从任务检查点开启一个干净的新会话继续，避免回放已经过长的历史。'
          queueMicrotask(() => this.noteStreamIdleRetry(conversationId, id, 'warning', text))
          queueMicrotask(() => {
            void this.fallbackAfterStreamIdle(conversationId, turn.id, 'context-overflow').catch((error: unknown) => {
              console.error('[antumi-core] continuing a task from its checkpoint after a context overflow failed:', error instanceof Error ? error.message : error)
              const failed = `上下文超限后的检查点续跑未能开始：${error instanceof Error ? error.message : String(error)}。请检查任务检查点后手动重试。`
              this.noteStreamIdleRetry(conversationId, `context-overflow-failed:${turn.id}`, 'error', failed)
            })
          })
        } else {
          const text = '任务上下文已经超出模型可接受的长度，自动续跑额度已用完或没有可用的任务检查点。请在任务里从检查点继续，或开始新的任务。'
          queueMicrotask(() => this.noteStreamIdleRetry(conversationId, `context-overflow-exhausted:${turn.id}`, 'warning', text))
        }
        continue
      }
      if (!isRetryableEmptyStreamTimeout(turn)) {
        this.cancelStreamIdleRetry(conversationId, true)
        continue
      }
      const attempts = previous?.attempts ?? 0
      if (attempts >= STREAM_IDLE_RETRY_LIMIT) {
        this.streamIdleRetries.delete(conversationId)
        if (this.streamIdleFallbackHook && !this.streamIdleFallbackUsed.has(conversationId)) {
          this.streamIdleFallbackUsed.add(conversationId)
          const id = `stream-idle-checkpoint:${turn.id}`
          const text = `模型网关仍未返回数据，已自动续跑 ${STREAM_IDLE_RETRY_LIMIT} 次。Antumi 正在从任务检查点开启一个干净的新会话继续，避免继续携带过长的上下文。`
          queueMicrotask(() => this.noteStreamIdleRetry(conversationId, id, 'warning', text))
          queueMicrotask(() => {
            void this.fallbackAfterStreamIdle(conversationId, turn.id).catch((error: unknown) => {
              console.error('[antumi-core] continuing a task from its checkpoint after stream-idle timeouts failed:', error instanceof Error ? error.message : error)
              const failed = `从任务检查点继续失败：${error instanceof Error ? error.message : String(error)}。请检查模型服务后手动重试。`
              this.noteStreamIdleRetry(conversationId, `stream-idle-exhausted:${turn.id}`, 'error', failed)
            })
          })
        } else {
          const id = `stream-idle-exhausted:${turn.id}`
          const text = `模型网关仍未返回数据，已连续自动续跑 ${STREAM_IDLE_RETRY_LIMIT} 次${this.streamIdleFallbackUsed.has(conversationId) ? '，检查点会话也已尝试过' : ''}。Antumi 已停止自动重试，避免无限循环；本轮失败保留在这里，请检查模型服务后再手动重试。`
          queueMicrotask(() => this.noteStreamIdleRetry(conversationId, id, 'warning', text))
        }
        continue
      }
      const attempt = attempts + 1
      this.armStreamIdleRetry(conversationId, turn.id, attempt)
    }
  }

  private armStreamIdleRetry(conversationId: string, turnId: string, attempt: number, watchdog = false): void {
    const delay = STREAM_IDLE_RETRY_DELAYS_MS[attempt - 1] ?? STREAM_IDLE_RETRY_DELAYS_MS[STREAM_IDLE_RETRY_DELAYS_MS.length - 1]
    const state: { attempts: number; turnId: string; timer: NodeJS.Timeout | null; watchdog?: boolean } = { attempts: attempt, turnId, timer: null, ...(watchdog ? { watchdog: true } : {}) }
    state.timer = setTimeout(() => {
      state.timer = null
      void this.resumeAfterStreamIdleTimeout(conversationId, turnId, attempt).catch((error: unknown) => {
        console.error('[antumi-core] automatic continuation after a stream-idle timeout failed:', error instanceof Error ? error.message : error)
        this.cancelStreamIdleRetry(conversationId, true)
        const text = `模型超时后的自动续跑未能开始：${error instanceof Error ? error.message : String(error)}。发送消息或手动重试可以继续。`
        this.noteStreamIdleRetry(conversationId, `stream-idle-failed:${turnId}`, 'error', text)
      })
    }, delay)
    state.timer.unref()
    this.streamIdleRetries.set(conversationId, state)
  }

  private cancelStreamIdleRetry(conversationId: string, reset: boolean): void {
    const state = this.streamIdleRetries.get(conversationId)
    if (state?.timer) clearTimeout(state.timer)
    if (state) state.timer = null
    if (reset) this.streamIdleRetries.delete(conversationId)
  }

  private noteStreamIdleRetry(conversationId: string, id: string, level: 'info' | 'warning' | 'error', text: string): void {
    try {
      const conversation = this.store.get(conversationId)
      const stage = this.store.stages(conversationId).at(-1)
      if (!conversation || !stage) return
      this.chats.updateNotice(this.chatStage(conversation, stage), { dir: 'note', at: Date.now(), id, level, text })
    } catch (error) {
      console.error('[antumi-core] recording a stream-idle retry notice failed:', error instanceof Error ? error.message : error)
    }
  }

  private async resumeAfterStreamIdleTimeout(conversationId: string, turnId: string, attempt: number): Promise<void> {
    await this.serially(conversationId, async () => {
      const state = this.streamIdleRetries.get(conversationId)
      if (!state || state.turnId !== turnId || state.attempts !== attempt) return
      const conversation = this.store.get(conversationId)
      if (!conversation || isHelper(conversation) || this.launching.has(conversationId) || this.configurationChanges.has(conversationId)) {
        this.cancelStreamIdleRetry(conversationId, true)
        return
      }
      // The user sent something, retried by hand or stopped the chat while this was waiting.
      const busy = this.chats.activity(conversationId) !== null && !this.chats.idle(conversationId)
      if (busy) {
        this.cancelStreamIdleRetry(conversationId, true)
        return
      }
      if (!state.watchdog) {
        const stage = this.store.stages(conversationId).at(-1)
        const turn = stage ? this.chats.items(this.chatStage(conversation, stage)).findLast((item): item is Extract<ChatItem, { kind: 'turn' }> => item.kind === 'turn') : undefined
        if (!turn || turn.id !== turnId || !isRetryableEmptyStreamTimeout(turn)) {
          this.cancelStreamIdleRetry(conversationId, true)
          return
        }
      }
      try {
        await this.continue(conversationId)
        this.noteStreamIdleRetry(conversationId, `stream-idle:${turnId}`, 'info', `模型网关长时间没有返回数据，Antumi 正在自动续跑（第 ${attempt}/${STREAM_IDLE_RETRY_LIMIT} 次）。发送消息或停止会话可以取消。`)
        await this.sendNow(conversationId, STREAM_IDLE_RETRY_PROMPT, [], { byUser: false })
      } catch (error) {
        this.cancelStreamIdleRetry(conversationId, true)
        const text = `模型超时后的自动续跑未能开始：${error instanceof Error ? error.message : String(error)}。发送消息或手动重试可以继续。`
        this.noteStreamIdleRetry(conversationId, `stream-idle-failed:${turnId}`, 'error', text)
        throw error
      }
    })
  }

  // Claude Code can keep its own retry loop alive instead of reporting the idle timeout. The
  // no-progress watchdog stops that process, then continues exactly like an empty timeout would.
  private async recoverStreamIdleStall(conversationId: string): Promise<void> {
    const active = this.chats.activeTurnRef(conversationId)
    const conversation = this.store.get(conversationId)
    if (!active || !conversation || isHelper(conversation) || this.launching.has(conversationId) || this.configurationChanges.has(conversationId)) return
    const attempts = this.streamIdleRetries.get(conversationId)?.attempts ?? 0
    const token = `watchdog:${active}`
    this.streamIdleWatchdog.add(conversationId)
    try {
      await this.stop(conversationId)
    } finally {
      this.streamIdleWatchdog.delete(conversationId)
    }
    if (!this.store.get(conversationId)) return
    if (attempts < STREAM_IDLE_RETRY_LIMIT) {
      this.armStreamIdleRetry(conversationId, token, attempts + 1, true)
      return
    }
    this.streamIdleRetries.delete(conversationId)
    if (this.streamIdleFallbackHook && !this.streamIdleFallbackUsed.has(conversationId)) {
      this.streamIdleFallbackUsed.add(conversationId)
      this.noteStreamIdleRetry(conversationId, `stream-idle-checkpoint:${token}`, 'warning', `模型请求长时间没有任何进展，已自动续跑 ${STREAM_IDLE_RETRY_LIMIT} 次。Antumi 正在从任务检查点开启一个干净的新会话继续。`)
      await this.fallbackAfterStreamIdle(conversationId, token, 'watchdog')
      return
    }
    this.noteStreamIdleRetry(conversationId, `stream-idle-exhausted:${token}`, 'warning', `模型请求长时间没有任何进展，已连续自动续跑 ${STREAM_IDLE_RETRY_LIMIT} 次。Antumi 已停止自动重试，避免无限循环；请检查模型服务后再手动重试。`)
  }

  private async fallbackAfterStreamIdle(conversationId: string, turnId: string, mode: 'stream-idle' | 'watchdog' | 'context-overflow' = 'stream-idle'): Promise<void> {
    const hook = this.streamIdleFallbackHook
    const conversation = this.store.get(conversationId)
    if (!hook || !conversation || isHelper(conversation) || this.launching.has(conversationId) || this.configurationChanges.has(conversationId)) return
    if (mode !== 'watchdog') {
      const stage = this.store.stages(conversationId).at(-1)
      const turn = stage ? this.chats.items(this.chatStage(conversation, stage)).findLast((item): item is Extract<ChatItem, { kind: 'turn' }> => item.kind === 'turn') : undefined
      const stillFailing = turn && turn.id === turnId && (mode === 'context-overflow' ? isContextOverflowText(turn.error) : isRetryableEmptyStreamTimeout(turn))
      if (!stillFailing) return
    }
    if (this.chats.activity(conversationId) !== null && !this.chats.idle(conversationId)) return
    const started = await hook(conversationId)
    if (!started) {
      const text = mode === 'context-overflow'
        ? '任务上下文已超限，但这个会话没有可继续的任务检查点，已停止自动恢复。请开始新会话或手动重试。'
        : '模型网关仍未返回数据，自动续跑次数已用完；这个会话没有可继续的任务检查点，已停止自动重试。请检查模型服务后手动重试。'
      this.noteStreamIdleRetry(conversationId, `stream-idle-exhausted:${turnId}`, 'warning', text)
    }
  }

  // Takes effect in running chats at once: off pauses their suggestions and takes away the one
  // showing; on resumes them in an agent started with them, and the rest have them from their next start.
  setPromptSuggestions(enabled: boolean): void {
    if (enabled === this.promptSuggestions) return
    this.promptSuggestions = enabled
    const showing = this.store.list().filter((conversation) => this.chats.suggestion(conversation.id) !== null)
    this.chats.pauseSuggestions(!enabled)
    showing.forEach((conversation) => this.changed(conversation))
  }

  // Read at each start: a running agent keeps what it started with.
  setUserBrowser(enabled: boolean): void {
    this.userBrowser = enabled
  }

  setUserTodos(enabled: boolean): void {
    this.userTodos = enabled
  }

  // Read at each start; null uses Antumi's long-task default (200k tokens).
  setClaudeAutoCompactWindow(tokens: number | null): void {
    this.claudeAutoCompactWindow = tokens
  }

  setIsolatedHistory(enabled: Record<string, boolean>): void {
    for (const agent of Object.keys({ ...this.isolatedHistory, ...enabled })) {
      if (isAgentKind(agent) && Boolean(this.isolatedHistory[agent]) !== Boolean(enabled[agent])) this.invalidateCli(agent)
    }
    this.isolatedHistory = enabled
  }

  setTitleNaming(mode: NonNullable<ChatSettings['titleNaming']>): void { this.titles.setMode(mode) }
  setTitleGenerator(generate: TitleGenerator): void { this.titles.setGenerator(generate) }

  // Read at each start too.
  setKnowledgeBase(knowledgeBase: KnowledgeBase | null): void {
    this.knowledgeBase = knowledgeBase
  }

  // Read at each start: applies to external agents when no conversation, profile or delegation
  // picks a model explicitly and the stage runs on the agent's own account rather than a provider.
  setAgentDefaultModels(models: Partial<Record<AgentKind, AgentDefaultModel | null>>): void {
    const next: Partial<Record<AgentKind, AgentDefaultModel>> = {}
    for (const [kind, choice] of Object.entries(models)) {
      if (isAgentKind(kind) && choice) next[kind] = choice
    }
    this.agentDefaultModels = next
  }

  // The skills bundle an agent's start gets, from the library, or null for none; asked at each
  // start. A bundle that cannot be built keeps no agent from starting: it is noted and left out.
  private skillsFor: ((agent: AgentKind, selected?: readonly SkillRef[] | null) => Promise<{ dir: string } | null>) | null = null
  // The user's MCP servers an agent's start gets beside Antumi's; asked at each start, like skills.
  // readOnly: for a group chat member, which gets only the servers' read-only tools.
  private userMcpFor: ((agent: AgentKind, readOnly: boolean, selected?: readonly string[] | null) => AgentMcpServer[]) | null = null
  setUserMcpProvider(provider: (agent: AgentKind, readOnly: boolean, selected?: readonly string[] | null) => AgentMcpServer[]): void {
    this.userMcpFor = provider
  }
  setSkillsProvider(provider: (agent: AgentKind, selected?: readonly SkillRef[] | null) => Promise<{ dir: string } | null>): void {
    this.skillsFor = provider
  }

  // What a conversation opened for a chat platform's asker starts with in place of everything
  // above: Antumi's MCP server serving only these tools. Without it none can start.
  // A locked-down agent's tools and what it is told of them, as its channel gives them now.
  private channelTools: { mcp(conversationId: string): McpServer; tools(conversationId: string): readonly string[]; instructions?(conversationId: string): string | null } | null = null
  setChannelTools(provider: { mcp(conversationId: string): McpServer; tools(conversationId: string): readonly string[]; instructions?(conversationId: string): string | null }): void {
    this.channelTools = provider
  }

  // Told when an approval or a question its agent asks is left for the user (not one Antumi
  // answers): a conversation opened for a chat platform's asker then says so there, and so does
  // the one a delegated member works for (ChannelService.ownerAsked).
  private ownerAsked: ((conversationId: string, requests: readonly OwnerRequest[]) => void) | null = null
  setOwnerAsked(listener: (conversationId: string, requests: readonly OwnerRequest[]) => void): void {
    this.ownerAsked = listener
  }

  // The user's model providers, for a conversation started on one; without them none can be.
  private providers: ModelProviderStore | null = null
  private accounts: Pick<AgentAccountStore, 'launch' | 'activeOf' | 'exists'> & Partial<Pick<AgentAccountStore, 'home'>> | null = null
  setModelProviders(providers: ModelProviderStore): void { this.providers = providers }
  setAccounts(accounts: Pick<AgentAccountStore, 'launch' | 'activeOf' | 'exists'> & Partial<Pick<AgentAccountStore, 'home'>>): void { this.accounts = accounts }

  // What the agent started beside its own process on this home, asked to go before the home itself does:
  // a gateway left running keeps serving on the key the conversation started it with. An agent that starts
  // nothing of its own has nothing to ask, and an ask that cannot be answered goes unmet rather than holding
  // the conversation; only a route switch, where what starts next has to know, takes the refusal.
  private async releaseLaunchHome(agent: AgentKind, conversationId: string, stage: ConversationStage | null, reason: 'delete' | 'credentials' | 'route'): Promise<boolean> {
    const cleanup = adapterOf(agent).launch?.cleanup
    if (!cleanup) return true
    try {
      return await cleanup({ sessionsRoot: this.sessionsRoot, conversationId, stageId: stage?.id ?? '', planOnly: Boolean(stage?.planOnly) }, reason)
    } catch (error) {
      console.error(`[antumi-core] stopping what ${agent} started for this conversation failed:`, error instanceof Error ? error.message : error)
      // An ask the agent could not answer says nothing of whether the gateway went, so a new route may not start
      // over a home one may still be serving on. A delete and a key rotation go on either way.
      return reason !== 'route'
    }
  }

  // Marks the home a start would reopen when its process could not be stopped: stopping the gateway
  // under a live process would only bring it back on the old key, so the next start waits instead.
  private async markLaunchHome(agent: AgentKind, conversationId: string, stage: ConversationStage | null): Promise<void> {
    const mark = adapterOf(agent).launch?.markStale
    if (!mark || !stage) return
    try {
      await mark(this.agentStage(conversationId, stage))
    } catch (error) {
      console.error(`[antumi-core] marking what ${agent} started for this conversation stale failed:`, error instanceof Error ? error.message : error)
    }
  }

  // The gateways a start on another route may not leave behind: the conversation's last stage and the
  // starting agent's own last stage (the home it would attach to). One per agent, so the same home is not
  // asked to go twice, and each skipped where the route it left running is the one about to run. Its agent,
  // which need not be the one starting, is the one asked to bring the gateway down.
  private stagesToRelease(id: string, agent: AgentKind, route: ProviderRoute | null): ConversationStage[] {
    const byAgent = new Map<AgentKind, ConversationStage>()
    for (const stage of [this.store.lastStage(id), this.store.latestStage(id, agent)]) {
      if (!stage || sameRoute(stage.route, route) || byAgent.has(stage.agent)) continue
      byAgent.set(stage.agent, stage)
    }
    return [...byAgent.values()]
  }

  // Stops what the conversations on this provider started with its old key, so the next start opens on the
  // key just saved. Only those conversations: another provider's, and the user's own Hermes, are not touched.
  async providerCredentialsChanged(providerId: string): Promise<void> {
    for (const conversation of this.store.list()) {
      // Only the newest stage of each agent counts, for the gateway the conversation would reopen on: a stage a
      // switch away left behind holds the route it opened on, and stopping what no longer runs on this provider
      // would take down the gateway of one that moved on.
      // Only an agent that starts something beside its own process (Hermes' gateway) has one that would
      // keep the old key: any other picks up the new key at its next start, and a turn it is running stays.
      const leavesProcess = (agent: AgentKind) => Boolean(adapterOf(agent).launch?.cleanup)
      const agents = new Set<AgentKind>(this.store.stages(conversation.id).map((stage) => stage.agent))
      if (conversation.modelProvider === providerId) agents.add(conversation.agent)
      const affected = [...agents].filter(leavesProcess).flatMap((agent) => {
        const stage = this.store.latestStage(conversation.id, agent)
        const ranOn = stage?.route?.providerId === providerId
        const runsOn = conversation.modelProvider === providerId && conversation.agent === agent
        return ranOn || runsOn ? [{ agent, stage, runsOn }] : []
      })
      if (affected.length === 0) continue
      // A live ACP process reconnects and starts a gateway from its own environment, which still
      // holds the key just rotated away; a gateway stopped under it would only come back on that
      // key. A launch still coming up has no session to stop, and would open on that key too.
      // The conversation goes first, and its gateway only once the process is confirmed gone.
      // An older stage that ran on this provider left a gateway behind, but stopping the conversation
      // would take down the route it has moved to: only a route this provider runs on now, and a stage on
      // it that has not opened yet, has a process to stop before its gateway.
      const pending = this.store.pendingLaunch(conversation.id)
      if ((pending?.stage.route?.providerId === providerId && leavesProcess(pending.stage.agent)) || affected.some(({ runsOn }) => runsOn)) {
        try {
          await this.stop(conversation.id)
        } catch (error) {
          console.error(`[antumi-core] stopping conversation ${conversation.id} for a key rotation failed:`, error instanceof Error ? error.message : error)
          // The process could not be confirmed gone; its gateway cannot be stopped safely, so the home is
          // marked and the next start on a provider waits for it.
          // A start still coming up has no process to stop, so it is refused where it would spawn: its prepare
          // has already read the key that was just rotated away. The mark below stays either way, for a start
          // after this one.
          const launching = this.launching.get(conversation.id)
          if (launching && !launching.opening) launching.cancel = new Rejection('provider-route-busy', '服务商的 key 已更换，请重试')
          for (const { agent, stage } of affected) await this.markLaunchHome(agent, conversation.id, stage)
          continue
        }
      }
      for (const { agent, stage } of affected) {
        await this.releaseLaunchHome(agent, conversation.id, stage, 'credentials')
      }
    }
  }
  // Where the agent's CLI was found and its version, for the report of a failed start.
  private agentCli: ((agent: AgentKind) => { path: string | null; version: string | null } | null) | null = null
  setAgentCli(find: (agent: AgentKind) => { path: string | null; version: string | null } | null): void { this.agentCli = find }
  private readonly startReports = new ChatStartReports()
  // The latest failed start of a conversation, redacted, for the user to paste into a bug report.
  startReport(id: string): { text: string } | null {
    const text = this.startReports.get(id)
    return text === null ? null : { text }
  }
  private profileFor: ((id: string) => AgentProfile | null) | null = null
  setProfiles(resolve: (id: string) => AgentProfile | null): void { this.profileFor = resolve }

  // What the agent's next stage here runs on (see decideRoute). rerouted: the user has just picked
  // the provider for it, which wins over the route it last ran on here. previous: the agent's last
  // stage, given where it is not the conversation's (a fork yet to be made keeps only some).
  private routeFor(conversation: Pick<Conversation, 'id' | 'modelProvider'>, agent: AgentKind, rerouted = false, previous = this.store.latestStage(conversation.id, agent)): RouteDecision {
    const chosen = conversation.modelProvider ?? null
    const resolved = chosen === null ? null : this.providers?.resolve(chosen) ?? null
    const explicit = this.store.chatOptions(conversation.id).providerExplicit
    const changed = explicit && (previous?.route?.providerId ?? null) !== chosen
    const decision = decideRoute(chosen, agent, rerouted || changed ? null : previous, resolved)
    return explicit && chosen && decision.kind === 'own' ? { kind: 'unavailable', message: '所选服务商不服务这个 Agent，请选择其他服务商' } : decision
  }

  // The provider whose models an agent picks from here, where it runs on one.
  private catalogProvider(conversation: Pick<Conversation, 'id' | 'modelProvider'>, agent: AgentKind): string | undefined {
    const decision = this.routeFor(conversation, agent)
    return decision.kind === 'provider' ? decision.route.providerId : undefined
  }

  // Where a small job for the conversation goes (a title, a translation, a commit message): the
  // provider its agent runs on, else the agent's own account (undefined). A provider gone refuses
  // the job rather than spend the agent's own account on it.
  quickProvider(conversationId: string): QuickProvider | undefined {
    const conversation = this.store.get(conversationId)
    return conversation?.modelProvider ? quickProviderOf(this.routeFor(conversation, conversation.agent)) : undefined
  }

  // The same for something that has no conversation yet, such as a task's branch name: as its
  // first start would run.
  quickProviderFor(providerId: string, agent: AgentKind): QuickProvider | undefined {
    return quickProviderOf(decideRoute(providerId, agent, null, this.providers?.resolve(providerId) ?? null))
  }

  // A provider a new conversation is to start on: one that has a key and serves its agent.
  private requireProvider(providerId: string, agent: AgentKind): void {
    const resolved = this.providers?.resolve(providerId)
    if (!resolved) throw new Rejection('model-provider-unavailable', '服务商不存在或没有 API Key')
    if (!providerEndpoint(resolved.provider, agent)) {
      throw new Rejection('model-provider-agent-unsupported', `服务商「${resolved.provider.name}」不服务这个 Agent`)
    }
  }

  // The vault as this stage gets it: writable only where the stage may edit; left out where the
  // user made the vault a project already, or where its folder is gone (Claude refuses to start
  // on a missing --add-dir).
  private async stageKnowledgeBase(conversation: Conversation, stage: ConversationStage): Promise<KnowledgeBase | undefined> {
    const vault = this.knowledgeBase
    if (!vault || !(await stat(vault.path).catch(() => null))?.isDirectory()) return undefined
    // Projects are kept resolved; the vault is given as the user wrote it.
    if (conversation.projectPaths.includes(await realpath(vault.path))) return undefined
    return { ...vault, write: vault.write && !stage.planOnly && !workspaceReadOnlyFor(conversation) }
  }

  setCapacity(settings: Pick<ChatSettings, 'maxConcurrentAgents' | 'agentConcurrency'>, released: () => void): void {
    const hadCapacity = this.capacityReleased !== null
    this.maxConcurrentAgents = settings.maxConcurrentAgents ?? 20
    this.agentConcurrency = settings.agentConcurrency ?? {}
    this.capacityReleased = released
    if (hadCapacity) released()
  }

  // The turn is over and nothing waits on the user; work left in the background may run on.
  turnOver(id: string): boolean { return this.chats.turnOver(id) }

  // Nothing would be lost if the agent went: no turn, request, queued message or background work.
  agentIdle(id: string): boolean { return this.chats.idle(id) }

  // Readied for a message that has not come yet, or one on its way to it: idle, but not to be let
  // go as idle (#44).
  awaitingMessage(id: string): boolean {
    const sessionId = this.store.get(id)?.sessionId
    return Boolean(sessionId && (this.readied.has(sessionId) || this.gitSending.has(id) || this.serialActions.has(id)))
  }

  // Whether an agent may start: there is a free slot, or an idle chat to stop for one (see room).
  capacityAvailable(agent: AgentKind, conversationId?: string | null): boolean {
    return this.room(agent, conversationId) !== null
  }

  // How many of an agent's slots its sessions hold, and how many it has: a team's lead plans its
  // dispatch against these, so it says them rather than leaving the number to be discovered.
  agentCapacity(agent: AgentKind): { used: number; limit: number } {
    const active = [...this.slots().values()].filter((kind) => kind === agent)
    return { used: active.length, limit: this.agentLimit(agent) }
  }

  // Count sessions, not turns: an agent awaiting approval still owns a process and a slot. A
  // launch in progress reserves its slot until it either attaches a session or fails; a chat being
  // stopped to make room has given its slot up already.
  private slots(): Map<string, AgentKind> {
    const active = new Map(this.store.list().filter((conversation) => conversation.sessionId !== null && !this.evicting.has(conversation.id))
      .map((conversation) => [conversation.id, conversation.agent]))
    for (const [id, launch] of this.launching) if (!active.has(id)) active.set(id, launch.agent)
    return active
  }

  private agentLimit(agent: AgentKind): number { return this.agentConcurrency[agent] ?? DEFAULT_AGENT_CONCURRENCY }

  // What starting the agent takes: nothing (evict empty), stopping the chats idle longest that free
  // the limits in the way, as many as that takes (a limit lowered below what runs leaves more than
  // one over), or null when not enough such chats are there. Only one of the same agent frees its
  // own limit. Never one launching, nor one readied for a message on its way.
  private room(agent: AgentKind, conversationId?: string | null): { evict: string[] } | null {
    const existing = conversationId ? this.store.get(conversationId) : null
    if (existing?.sessionId && existing.agent === agent) return { evict: [] }
    const active = this.slots()
    // A handoff may replace this conversation's old process before starting the new agent.
    if (existing?.sessionId && conversationId) active.delete(conversationId)
    const sameAgentFull = () => [...active.values()].filter((kind) => kind === agent).length >= this.agentLimit(agent)
    const idle = this.chats.idleOldestFirst().filter((id) => {
      const sessionId = this.store.get(id)?.sessionId
      return id !== conversationId && active.has(id) && !this.launching.has(id) && !(sessionId && this.readied.has(sessionId))
    })
    const evict: string[] = []
    while (active.size >= this.maxConcurrentAgents || sameAgentFull()) {
      const sameAgent = sameAgentFull()
      const next = idle.find((id) => active.has(id) && (!sameAgent || active.get(id) === agent))
      if (!next) return null
      active.delete(next)
      evict.push(next)
    }
    return { evict }
  }

  // Stops the chats room() picked, then checks the launch, already holding its slot, still fits.
  private async evict(ids: readonly string[], agent: AgentKind): Promise<void> {
    for (const id of ids) {
      this.evicting.add(id)
      try {
        await this.stop(id)
      } catch (error) {
        console.error('[antumi-core] stopping an idle chat agent to make room failed', error)
      } finally {
        this.evicting.delete(id)
      }
    }
    const active = this.slots()
    if (active.size > this.maxConcurrentAgents || [...active.values()].filter((kind) => kind === agent).length > this.agentLimit(agent)) {
      throw new Rejection('agent-capacity', 'Agent 运行数量已达到上限，请等待其他会话结束，或预约稍后执行')
    }
  }

  // Task summaries are opt-in; older clients expect only free conversations. A group chat's members
  // are listed only where asked for while they wait (includeWaitingMembers): a client that does not
  // know group chats would show them as its own. One locked down for a chat platform's asker never
  // is: it is not the user's to speak in.
  // includeWaitingMembers additionally returns non-archived squad, group chat or delegated members
  // currently waiting on the user, matching waitingCount without querying SQLite for idle history.
  list(includeTasks = false, includeSquads = false, includeDelegates = false, includeWaitingMembers = false): Conversation[] {
    return this.store.list().flatMap((conversation) => {
      if (this.listed(conversation, includeTasks, includeSquads, includeDelegates)) return [this.withChat(conversation)]
      if (!includeWaitingMembers || !this.waitingMember(conversation, includeTasks)) return []
      const decorated = this.withChat(conversation)
      return conversationWaiting(decorated) || conversationAsking(decorated) ? [decorated] : []
    })
  }
  private listed(conversation: Conversation, includeTasks = false, includeSquads = false, includeDelegates = false): boolean {
    return (includeTasks || !conversation.taskId) && !isHelper(conversation) && !conversation.discussionId && !isLocked(conversation) && (includeSquads || !conversation.squadRunId) && (includeDelegates || !conversation.parentConversationId)
  }
  private waitingMember(conversation: Conversation, includeTasks: boolean): boolean {
    if (conversation.sessionId === null || conversation.archivedAt != null) return false
    if (isHelper(conversation) || isLocked(conversation) || (!includeTasks && conversation.taskId)) return false
    if (!conversation.squadRunId && !conversation.discussionId && !conversation.parentConversationId) return false
    const turn = this.chats.activity(conversation.id)
    return turn === 'awaiting' || (turn === 'idle' && this.chats.request(conversation.id)?.async === true)
  }
  // The listed conversations opened for an issue, with what watching its comments reads of each.
  // That asks on every change, so it gets neither the others nor the chat state `list` reads.
  issueConversations(): Array<Pick<Conversation, 'id' | 'archivedAt' | 'preparing'> & { source: TaskSource }> {
    return this.store.ofIssues().flatMap((conversation) => {
      // An issue the store could not read comes back as none.
      if (!conversation.source || !this.listed(conversation)) return []
      const preparing = this.preparingOf(conversation)
      return [{ id: conversation.id, source: conversation.source, archivedAt: conversation.archivedAt, ...(preparing ? { preparing } : {}) }]
    })
  }
  helper(parentId: string): Conversation | null {
    this.get(parentId)
    const helper = this.store.helper(parentId)
    return helper ? this.withChat(helper) : null
  }

  // The members these delegated to, at any depth: what goes with them when they are deleted.
  delegatesOf(ids: readonly string[]): string[] {
    const seen = new Set(ids)
    const found: string[] = []
    for (let next = [...seen]; next.length > 0;) {
      next = next.flatMap((id) => this.store.children(id).map((child) => child.id)).filter((id) => !seen.has(id))
      for (const id of next) { seen.add(id); found.push(id) }
    }
    return found
  }

  // Every conversation, including helpers and group members: who else works in a folder.
  listAll(): Conversation[] {
    return this.store.list().map((conversation) => this.withChat(conversation))
  }
  get(id: string): Conversation {
    const found = this.store.get(id)
    if (!found) throw new Rejection('conversation-not-found', `no conversation ${id}`)
    return this.withChat(found)
  }

  previewRoot(id: string) {
    return { path: path.join(this.sessionsRoot, `${id}.previews`), anchor: this.sessionsRoot }
  }

  async previewDirectory(id: string): Promise<string> {
    if (!this.store.get(id)) throw new Rejection('conversation-not-found')
    const directory = this.previewRoot(id).path
    await mkdir(directory, { recursive: true, mode: 0o700 })
    if (!(await lstat(directory)).isDirectory()) throw new Rejection('visualization-path-invalid')
    return directory
  }
  messages(id: string): ConversationMessage[] { this.get(id); return this.store.messages(id) }

  // What the agent answered to the message sent with this ref: its final reply as recorded; failing
  // that, what the chat shows it saying before the turn ended. Empty when it said nothing.
  replyOf(id: string, ref: string): string {
    const recorded = this.store.messages(id).findLast((message) => message.role === 'assistant' && message.eventKey === `chat:${ref}:assistant`)
    if (recorded) return recorded.text.trim()
    const items = this.chatPage(id).items
    const start = items.findIndex((item) => item.id === `u:${ref}`)
    if (start < 0) return ''
    const end = items.findIndex((item, index) => index > start && item.kind === 'turn')
    return items.slice(start + 1, end < 0 ? undefined : end).flatMap((item) => (item.kind === 'assistant' ? [item.text] : [])).join('\n\n').trim()
  }
  stages(id: string): ConversationStage[] { this.get(id); return this.store.stages(id) }

  // What a task's run cost in its chat: the turns that ended between `from` and `to`, across however
  // many stages the run spanned, and the model and effort the last of them reported. null when the
  // conversation is gone.
  runUsage(id: string, from: number, to: number): RunMeasure | null {
    const conversation = this.store.get(id)
    if (!conversation) return null
    const stages = this.store.stages(id).filter((stage) => stage.startedAt <= to && (stage.endedAt === null || stage.endedAt >= from))
    const sum = { input: 0, output: 0, total: 0, work: 0, split: false, lumped: false, counted: false, timed: false }
    let state: ChatItem | undefined
    for (const stage of stages) {
      const items = this.chats.items(this.chatStage(conversation, stage))
      for (const item of items) {
        if (item.kind !== 'turn' || item.at < from || item.at > to) continue
        if (item.durationMs !== null) { sum.work += item.durationMs; sum.timed = true }
        if (!item.usage) continue
        sum.counted = true
        if ('total' in item.usage) { sum.total += item.usage.total; sum.lumped = true }
        else { sum.input += item.usage.input; sum.output += item.usage.output; sum.total += item.usage.input + item.usage.output; sum.split = true }
      }
      state = items.findLast((item) => item.kind === 'state') ?? state
    }
    return {
      model: state?.kind === 'state' ? state.model : null,
      effort: state?.kind === 'state' ? state.effort : null,
      // Split only when every counted turn said which way its tokens went.
      inputTokens: sum.split && !sum.lumped ? sum.input : null,
      outputTokens: sum.split && !sum.lumped ? sum.output : null,
      totalTokens: sum.counted ? sum.total : null,
      workMs: sum.timed ? sum.work : null
    }
  }
  branches(id: string): Promise<ProjectHead[]> {
    return Promise.all(this.get(id).projectPaths.map(async (projectPath) => ({ path: projectPath, ...await projectHead(projectPath) })))
  }
  // A project's branches before any conversation has it: for a new one to start on.
  async projectBranchOptions(project: string): Promise<ProjectBranches> {
    return this.projectBranchesFor(project, null)
  }

  // A project's branches, with who holds each one checked out elsewhere and which other
  // conversations (not `id`) have an agent open in it.
  private async projectBranchesFor(project: string, id: string | null): Promise<ProjectBranches> {
    const { main, ...branches } = await projectBranches(project)
    const all = this.store.list()
    const roots = (await Promise.all((this.worktreesRoot?.all() ?? []).map(async (root) => [root, await realpath(root).catch(() => root)]))).flat()
    const live = all.filter((other) => other.id !== id && other.sessionId !== null)
    return {
      path: project,
      ...branches,
      holders: branchHolders(branches.elsewhere, main, all, roots),
      sharedWith: live.filter((other) => other.projectPaths.includes(project)).map((other) => other.title)
    }
  }

  // Other conversations with an agent open in a folder see its files change with a switch.
  async branchOptions(id: string): Promise<ProjectBranches[]> {
    return Promise.all(this.get(id).projectPaths.map((project) => this.projectBranchesFor(project, id)))
  }

  async switchBranch(id: string, project: string, ref: string): Promise<Conversation> {
    return this.branched(id, project, (dir) => switchProjectBranch(dir, ref))
  }

  async createBranch(id: string, project: string, name: string): Promise<Conversation> {
    return this.branched(id, project, (dir) => createProjectBranch(dir, name))
  }

  async commitPush(id: string, project: string, message: string): Promise<CommitPushResult> {
    return commitAndPush(this.gitProject(id, project), message)
  }

  async commit(id: string, project: string, message: string): Promise<CommitResult> {
    return commitAll(this.gitProject(id, project), message)
  }

  async push(id: string, project: string): Promise<PushResult> {
    return pushBranch(this.gitProject(id, project))
  }

  // A project of the conversation git may write to: only while no agent works in its folder.
  private gitProject(id: string, project: string): string {
    const conversation = this.get(id)
    const blocker = checkSwitchBranch(conversation)
    if (blocker) throw new Rejection(blocker)
    if (!conversation.projectPaths.includes(project)) throw new Rejection('repo-not-found', `${project} is not one of the conversation's projects`)
    return project
  }

  // Only while no agent works in the folder (checkSwitchBranch). The conversation's changes then
  // count from the new HEAD, and its agent hears of the switch with the next message it is sent.
  private async branched(id: string, project: string, change: (dir: string) => Promise<string>): Promise<Conversation> {
    const conversation = this.get(id)
    const blocker = checkSwitchBranch(conversation)
    if (blocker) throw new Rejection(blocker)
    if (!conversation.projectPaths.includes(project)) throw new Rejection('repo-not-found', `${project} is not one of the conversation's projects`)
    const branch = await change(project)
    const head = await folderHead(project)
    if (head) this.store.setProjectStart(id, project, head)
    this.store.setSwitchedBranches(id, { ...this.store.switchedBranches(id), [project]: branch })
    return this.changed(this.get(id))
  }

  // What the user switched since the agent last heard, said before their next message.
  private switchNote(id: string): string[] | null {
    const switched = Object.entries(this.store.switchedBranches(id))
    if (switched.length === 0) return null
    return switched.map(([project, branch]) => `${path.basename(project)} 现在在分支 ${branch}`)
  }

  changes(id: string): Promise<FolderChanges[]> {
    const starts = this.store.projectStarts(id)
    return Promise.all(this.get(id).projectPaths.map((project) => folderChanges(project, starts[project] ?? null)))
  }
  async diff(id: string, project: string, file: string): Promise<FileDiff> {
    if (!this.get(id).projectPaths.includes(project)) throw new Rejection('repo-not-found', `${project} is not one of the conversation's projects`)
    return folderDiff(project, file)
  }
  // As with list(), clients opt in to tasks and delegated members they can show.
  search(query: string, includeTasks = false, includeDelegates = false): ConversationSearchHit[] {
    return this.store.searchMessages(query, includeTasks, includeDelegates).map(({ conversationId, text, stageId, eventKey }) => {
      const message = searchMessage(stageId, eventKey)
      return { conversationId, snippet: searchSnippet(text, query), ...(message ? { message } : {}) }
    })
  }

  private reusableProfile(conversation: Conversation): AgentProfile | null {
    if (!conversation.profile) return null
    const current = this.profileFor ? this.profileFor(conversation.profile.id) : conversation.profile
    if (!current || current.archivedAt !== null || forChannels(current) || current.agent !== conversation.agent) return null
    return current
  }

  // Read the stage in core so a conversation need not be open in the requesting client.
  configuration(id: string): ConversationConfiguration {
    const conversation = this.get(id)
    if (!canReuseConversation(conversation)) throw new Rejection('invalid-params', '只能沿用普通会话的配置')
    const stage = this.store.stages(id).at(-1)
    const state = stage?.agent === conversation.agent
      ? this.stageChatItems(id, stage.id).findLast((item) => item.kind === 'state')
      : undefined
    const next = conversation.chatOptions
    const live = conversation.sessionId !== null && state?.kind === 'state'
    const profile = this.reusableProfile(conversation)
    const providerChanged = Boolean(profile && (profile.modelProvider ?? null) !== (conversation.modelProvider ?? null))
    const modelProvider = profile ? profile.modelProvider ?? null : conversation.modelProvider ?? null
    const account = modelProvider ? undefined : this.keptAccount(id, conversation.agent)
    return {
      agent: conversation.agent,
      projectPaths: [...conversation.projectPaths],
      modelProvider,
      ...(profile ? { profileId: profile.id } : {}),
      ...(account ? { account } : {}),
      ...(conversation.codingRulesDisabled ? { codingRulesDisabled: true } : {}),
      ...(conversation.codingRuleIds ? { codingRuleIds: [...conversation.codingRuleIds] } : {}),
      permissionMode: live ? state.permissionMode : next?.permissionMode ?? state?.permissionMode ?? null,
      model: providerChanged ? profile?.model ?? null : live ? state.model : next?.model ?? state?.model ?? null,
      effort: providerChanged ? profile?.effort ?? null : live ? state.effort : next?.effort ?? (next?.model && next.model !== state?.model ? null : state?.effort ?? null)
    }
  }

  // routine: the routine whose run opens and names it. Its scheduler allocates the id so a
  // retry finds the same conversation. start.worktree: it works in a
  // worktree of each project rather than in the project itself. start.unlisted: its projects are
  // not remembered as recent ones.
  async create(
    agent: AgentKind,
    projectPaths: readonly string[],
    allowBypass?: boolean,
    start: { permissionMode?: string; model?: string; effort?: string; serviceTier?: string; worktree?: boolean; branch?: string; deferStart?: boolean; deferWorkspace?: boolean; helperOf?: string; helperContext?: boolean; modelProvider?: string; profile?: AgentProfile; parentId?: string; callId?: string; readOnly?: boolean; readOnlyByInstruction?: boolean; referencePaths?: readonly string[]; unlisted?: boolean; investigation?: { source: TaskSource; title: string; automaticId?: string } ; channel?: ConversationChannel; title?: string; account?: string; projectGroupPath?: string; codingRulesDisabled?: boolean; codingRuleIds?: readonly string[]; plugin?: string } = {},
    routine: { id: string; title: string } | null = null,
    id: string = randomUUID(),
    discussion: { id: string; title: string } | null = null,
    squad: { runId: string; readOnly: boolean; referencePaths?: readonly string[] } | null = null
  ): Promise<Conversation> {
    if (start.helperOf) {
      const parent = this.get(start.helperOf)
      if (this.retiring.has(parent.id) || !canHaveHelper(parent) || routine || discussion || squad || start.worktree || start.branch) throw new Rejection('invalid-params', '这个会话不能创建小助手')
      const permissionMode = start.permissionMode ?? 'ask'
      if (!helperAllowsMode(permissionMode)) throw new Rejection('chat-option-invalid', '小助手不能只做规划')
      if (this.store.helper(parent.id)) throw new Rejection('invalid-params', '这个会话已有小助手')
      if (!start.deferStart && !this.capacityAvailable(agent)) throw new Rejection('agent-capacity')
      // On what its parent runs on now: the provider, unless the parent's agent runs on its own account.
      const parentStage = this.store.stages(parent.id).at(-1)
      const modelProvider = parentStage ? parentStage.route?.providerId ?? null : parent.modelProvider ?? null
      const helperProvider = modelProvider !== null && this.routeFor({ id, modelProvider }, agent).kind === 'provider' ? modelProvider : undefined
      const account = this.keptAccount(parent.id, agent)
      await this.validateStartOptions(agent, { ...start, permissionMode }, helperProvider, account)
      // Recheck after catalog discovery: concurrent creates must not open two helpers.
      const currentParent = this.get(parent.id)
      if (this.retiring.has(parent.id) || !canHaveHelper(currentParent) || this.store.helper(parent.id)) throw new Rejection('invalid-params', '不能创建小助手或已有小助手')
      this.store.create(agent, currentParent.workspacePath, currentParent.projectPaths, id, this.store.projectStarts(parent.id), null, null, null, parent.id)
      this.store.setModelProvider(id, modelProvider)
      this.store.setChatOptions(id, { permissionMode, allowBypass: allowBypass ?? false, [agent]: { model: start.model, effort: start.effort, ...(start.serviceTier ? { serviceTier: start.serviceTier } : {}), ...(account ? { account } : {}) } })
      if (start.helperContext) await this.writeHelperContext(id, currentParent)
      this.changed(this.get(id))
      return start.deferStart ? this.get(id) : this.start(id, agent, '', false)
    }
    if (projectPaths.length > MAX_TASK_REPOS) throw new Rejection('too-many-projects')
    // Locked down, it works in a folder of its own with nothing in it: what it may read, it reads through tools.
    const locked = isLocked(start)
    if (locked && (projectPaths.length || start.worktree || start.branch || routine || discussion || squad)) throw new Rejection('invalid-params', 'a channel conversation has no projects')
    const { permissionMode, model, effort, serviceTier, worktree = false, branch } = start
    const worktreesRoot = worktree ? this.worktreesRoot : null
    if (worktree && (!worktreesRoot || projectPaths.length === 0)) throw new Rejection('missing-repo', 'a worktree needs a project to lay out')
    if (!start.deferStart && !this.capacityAvailable(agent)) throw new Rejection('agent-capacity')
    if (start.modelProvider) this.requireProvider(start.modelProvider, agent)
    // Read-only is held by its instructions (an agent that only reads, a member told to read)
    // unless asked to be fenced in its agent's read-only mode: a member of a caller that only reads.
    const fenced = Boolean(start.readOnly && !start.readOnlyByInstruction)
    if (!locked && fenced && !agentSupportsReadOnly(agent)) {
      throw new Rejection('agent-read-only-unsupported', `${agentDescriptor(agent).label} 不支持只读模式，请选择支持只读的外部智能体`)
    }
    const deferredWorkspace = Boolean(start.deferStart && start.deferWorkspace)
    if (serviceTier && !agentDescriptor(agent).capabilities.serviceTiers) throw noServiceTier(agent)
    if (start.account) this.requireAccount(agent, start.account, start.modelProvider ?? null)
    const account = start.modelProvider ? undefined : start.account ?? this.catalogAccount(agent)
    if (!deferredWorkspace || (serviceTier && start.modelProvider)) await this.validateStartOptions(agent, { permissionMode, model, effort, serviceTier }, start.modelProvider, account)
    const resolved = deferredWorkspace
      ? { projects: projectPaths.map(normalizeRepoPath), picked: projectPaths.map(normalizeRepoPath) }
      : await resolveProjects(projectPaths)
    const { picked } = resolved
    const primary = resolved.projects[0]
    if (branch && !primary) throw new Rejection('missing-repo', 'a branch needs a project')
    // Asked before anything is laid out, so a refusal leaves nothing behind.
    const setups = !deferredWorkspace && worktreesRoot && this.worktreeSetup ? await this.worktreeSetup.requireTrusted(resolved.projects) : []
    let made: NewWorktree[] = []
    // The primary's branch: in a worktree, where its branch starts (a remote one fetched first);
    // in the project itself, switched to before anything else, so a refusal makes nothing.
    const prepare = async () => {
      const primaryStart = branch && primary && worktreesRoot ? (await resolveStart(primary, branch, null, Date.now())).commit : undefined
      if (branch && primary && !worktreesRoot) await switchProjectBranch(primary, branch)
      if (!worktreesRoot) return resolved.projects
      const worktrees = await prepareConversationWorktrees(id, resolved.projects, await worktreesRoot.forId(id), primaryStart)
      made = worktrees.flatMap(({ dir, topLevel, created }) => (created ? [{ dir, topLevel }] : []))
      return await Promise.all(worktrees.map(({ dir }) => realpath(dir)))
    }
    const projects = deferredWorkspace ? resolved.projects : this.gitPreparation && (branch || worktree)
      ? await this.gitPreparation(resolved.projects, prepare, { requireIdle: !worktree, switchTo: worktree ? undefined : branch }) : await prepare()
    let workspace: string
    if (projects.length === 0) {
      workspace = path.join(this.sessionsRoot, id, 'workspace')
      if (!deferredWorkspace) await mkdir(workspace, { recursive: true, mode: 0o700 })
    } else {
      workspace = projects[0]!
    }
    const starts: Record<string, string> = {}
    if (!deferredWorkspace) {
      for (const project of projects) {
        const head = await folderHead(project)
        if (head) starts[project] = head
      }
    }
    // A worktree is listed with the repository it belongs to, not as a project of its own.
    const group = start.projectGroupPath ?? (deferredWorkspace || !projects[0] ? undefined : await projectGroupPath(projects[0]))
    const created = this.store.create(agent, workspace, projects, id, starts, null, routine, discussion, null, start.investigation ?? null, group)
    if (deferredWorkspace) this.store.setWorkspacePreparation(id, { projects: resolved.projects, worktree, ...(branch ? { branch } : {}) })
    if (start.modelProvider) this.store.setModelProvider(id, start.modelProvider)
    if (start.profile) this.store.setProfile(id, start.profile, start.parentId ?? null, start.callId ?? null)
    if (start.readOnly || start.profile?.capability === 'readOnly' || locked) this.store.setWorkspaceReadOnly(id, true, !fenced && !locked)
    if (start.channel) this.store.setChannel(id, start.channel)
    if (start.codingRulesDisabled) this.store.setCodingRulesDisabled(id, true)
    if (start.codingRuleIds) this.store.setCodingRuleIds(id, start.codingRuleIds)
    if (start.plugin) this.store.setPlugin(id, start.plugin)
    // Named once, by who opened it: no agent is asked to title it.
    if (start.title) this.store.update(id, { title: start.title, titleLocked: true })
    if (start.referencePaths?.length) this.store.setReferencePaths(id, start.referencePaths)
    if (squad) this.store.setSquad(id, squad.runId, squad.readOnly)
    if (squad?.referencePaths?.length) this.store.setReferencePaths(id, squad.referencePaths)
    if (allowBypass !== undefined) this.store.setChatOptions(id, { allowBypass })
    if (permissionMode) this.store.setChatOptions(id, { permissionMode })
    if (model || effort || serviceTier || start.account) this.store.setChatOptions(id, { [agent]: { model, effort, ...(serviceTier ? { serviceTier } : {}), ...(start.account ? { account: start.account } : {}) } })
    // The paths as picked, not resolved: the same strings a task stores for them. Not a worktree
    // Antumi laid out for a delegated member (start.unlisted): no one picks that again.
    if (!start.unlisted) this.projects.remember(start.projectGroupPath ? [start.projectGroupPath] : picked)
    // The agent starts once setup ends; a failure shows in its tab, with no first message to tell the agent in.
    if (made.length && setups.length && this.worktreeSetup) {
      this.changed(created)
      await this.worktreeSetup.setUp(id, made, setups)
    }
    if (start.deferStart) return this.changed(this.announce('created', this.get(id)))
    this.announce('created', this.store.get(id) ?? created)
    this.changed(created)
    return this.start(id, agent, '', false, { account })
  }

  // Everything but the primary changes (checkEditAdditionalProjects). The agent is given its
  // directories at launch, so an idle one restarts and goes on from where it was, as after /add-dir.
  async setAdditionalProjects(id: string, projectPaths: readonly string[]): Promise<Conversation> {
    const conversation = this.own(id)
    if (conversation.squadRunId || conversation.parentConversationId) throw new Rejection('squad-managed')
    const blocker = this.launching.has(id) ? 'conversation-running' : checkEditAdditionalProjects(conversation)
    if (blocker) throw new Rejection(blocker)
    const primary = conversation.workspacePath
    const { projects, picked } = await resolveProjects(projectPaths, [primary])
    const next = [primary, ...projects]
    if (next.join('\n') === conversation.projectPaths.join('\n')) return conversation
    const live = conversation.sessionId !== null
    if (live && !this.chats.idle(id)) throw new Rejection('chat-busy', 'the agent is still working')
    if (live) await this.stop(id)
    this.store.moveWorkspace(id, primary, next)
    const starts = this.store.projectStarts(id)
    for (const project of projects) {
      const head = starts[project] ? null : await folderHead(project)
      if (head) this.store.setProjectStart(id, project, head)
    }
    this.projects.remember(picked)
    return live ? this.start(id, conversation.agent, '', false) : this.changed(this.get(id))
  }

  // A projectless conversation leaves Antumi's scratch folder for a project (conversations.addProject).
  addProject(id: string, projectPath: string): Promise<Conversation> {
    return this.changePrimaryProject(id, projectPath, (current) => {
      if (!canAddConversationProject(current) || this.store.workspacePreparation(id)) throw new Rejection('conversation-project-fixed')
    })
  }

  // A standalone conversation, projectless or not, moves to another project (conversations.moveToProject).
  moveToProject(id: string, projectPath: string): Promise<Conversation> {
    return this.changePrimaryProject(id, projectPath, (current) => {
      const blocker = checkMoveConversationProject(current)
      if (blocker) throw new Rejection(blocker)
      if (this.delegationOpen?.(id)) throw new Rejection('delegation-running', '还有委派在进行，等它结束或先取消再移动')
      if (this.store.workspacePreparation(id)) throw new Rejection('conversation-running', '会话的工作区还在准备，请稍后再试')
    })
  }

  // The target becomes the primary: the old one is dropped, other additional projects and read-only
  // references stay, and projectGroupPath follows the target. An idle live agent stops; the next
  // start builds a handoff from the conversation's history in the new folder.
  private async changePrimaryProject(id: string, projectPath: string, allowed: (conversation: Conversation) => void): Promise<Conversation> {
    const candidate = () => {
      const current = this.own(id)
      allowed(current)
      if (this.launching.has(id) || this.retiring.has(id)) throw new Rejection('conversation-running')
      if (this.configurationChanges.has(id) || this.gitSending.has(id) || this.serialActions.has(id) || current.delegation?.open ||
        (current.sessionId && (this.stopping.has(current.sessionId) || !this.chats.idle(id)))) throw new Rejection('chat-busy')
      return current
    }
    const initial = candidate()
    const scratch = initial.managedWorkspace ? [await realpath(initial.workspacePath).catch(() => initial.workspacePath)] : []
    const { projects: [target], picked } = await resolveProjects([projectPath], scratch)
    if (!target) throw new Rejection('missing-repo')
    if (target === conversationProject(initial)) return initial
    if (await this.worktreesRoot?.rootOf(initial.workspacePath)) throw new Rejection('worktree-conversation', '工作区副本中的会话不能移到其他项目')
    const current = candidate()
    if (target === conversationProject(current)) return current
    this.configurationChanges.add(id)
    try {
      this.changed(current)
      if (current.sessionId) await this.stop(id)
      const latest = this.get(id)
      const projectPaths: [string, ...string[]] = [target, ...latest.projectPaths.slice(1).filter((each) => each !== target)]
      const referencePaths = (latest.referencePaths ?? []).filter((each) => each !== target)
      const head = this.store.projectStarts(id)[target] ? null : await folderHead(target)
      const group = await projectGroupPath(target) ?? null
      this.projects.remember(picked)
      this.store.changePrimaryProject(id, latest.workspacePath, projectPaths, group, referencePaths, head)
    } finally {
      this.configurationChanges.delete(id)
      this.changed(this.get(id))
    }
    return this.get(id)
  }

  // One locked down for a chat platform's asker stays as it was made: its agent, its lock and what
  // it may read are not the user's to change from the conversation.
  private own(id: string): Conversation {
    const conversation = this.free(id)
    if (isLocked(conversation)) throw new Rejection('channel-managed', 'this conversation answers a chat platform; change it from its agent')
    return conversation
  }

  // A task's chat is driven from its task, which checks what the task may do first.
  private free(id: string): Conversation {
    const conversation = this.get(id)
    if (conversation.taskId) throw new Rejection('task-conversation', 'this conversation runs a task; go on from the task')
    return conversation
  }

  // Validate before preparing a workspace or replacing a task's existing stage.
  // providerId: the provider the agent runs on, whose models it picks from.
  // Whether the user let this conversation run with nothing asked and nothing sandboxed.
  allowsBypass(id: string): boolean {
    return this.store.chatOptions(id).allowBypass ?? false
  }

  // The catalog entry a start validates or derives modes against: explicit model if named, else
  // the agent's configured default on its own account (falling back to the catalog's own default
  // only when the catalog is fresh and provably complete so an incomplete or stale list never
  // misattributes the CLI default's capabilities to a kept configured default).
  private catalogModel(agent: AgentKind, catalog: ChatCatalog | null | undefined, model: string | null | undefined, onProvider: boolean, adapter?: AgentAdapter): ChatModel | undefined {
    const models = catalog?.models ?? []
    if (model != null) {
      return models.find((each) => each.id === model) ?? (onProvider ? adapter?.matchProviderModel?.(model, models) : undefined)
    }
    const configured = !onProvider ? this.agentDefaultModels[agent]?.model : undefined
    if (configured) {
      const listed = models.find((each) => each.id === configured)
      if (listed) return listed
      return isAuthoritativeCatalog(catalog) ? models.find((each) => each.isDefault) : undefined
    }
    return models.find((each) => each.isDefault)
  }

  async validateStartOptions(agent: AgentKind, options: { permissionMode?: string; model?: string | null; effort?: string | null; serviceTier?: string | null; requirePermissionMode?: boolean }, providerId?: string, account?: string): Promise<void> {
    const { permissionMode, model, effort, serviceTier } = options
    const adapter = adapterOf(agent)
    const configured = providerId ? this.providers?.get(providerId) : null
    const onProvider = Boolean(configured && providerEndpoint(configured, agent))
    const backend = await adapter.resolveBackend?.(onProvider)
    const allowedModes = adapter.permissionModesFor?.(backend, onProvider) ?? adapter.permissionModes
    if (permissionMode && !allowedModes.includes(restorePermissionMode(agent, permissionMode))) {
      throw new Rejection('chat-option-invalid', `${agent} has no permission mode ${permissionMode}`)
    }
    if (serviceTier && (!agentDescriptor(agent).capabilities.serviceTiers || (providerId && !onProvider))) {
      throw noServiceTier(agent)
    }
    const checkAuto = options.requirePermissionMode && permissionMode === 'auto'
    if (model || effort || serviceTier || checkAuto) {
      // An agent the provider does not serve runs on its own account (decideRoute).
      const catalog = await this.chatCatalog(agent, onProvider ? providerId : undefined, false, account)
      const models = catalog?.models ?? []
      const configuredDefault = !onProvider && model == null ? this.agentDefaultModels[agent]?.model : undefined
      const unverifiedDefault = Boolean(configuredDefault && !models.some((each) => each.id === configuredDefault) && !isAuthoritativeCatalog(catalog))
      const picked = this.catalogModel(agent, catalog, model, onProvider, adapter)
      if (model && !picked) throw new Rejection('chat-option-invalid', `${agent} lists no model ${model}`)
      if (effort && !unverifiedDefault && !picked?.efforts.includes(effort)) throw new Rejection('chat-option-invalid', `the model takes no effort ${effort}`)
      // With no list to go by, or when an unverified configured default is kept, the start's own check still holds.
      if (serviceTier && (onProvider || models.length) && !unverifiedDefault && !offersServiceTier(picked, serviceTier)) throw new Rejection('chat-option-invalid', `the model offers no speed tier ${serviceTier}`)
      if (checkAuto && !startModes(agent, picked, backend, onProvider).includes('auto')) {
        throw new Rejection('chat-option-invalid', '当前模型不支持自动判断，请选择其他权限模式')
      }
    }
  }

  // A task's chat: made on the task's first start, then moved to wherever its agent works next.
  // Resolves once the agent can take a message, which the task then sends.
  async startForTask(task: { id: string; title: string; agent: AgentKind }, launch: TaskChatLaunch): Promise<Conversation> {
    const cwd = await realpath(launch.cwd)
    const extraDirs = await Promise.all(launch.extraDirs.map((dir) => realpath(dir)))
    const projectPaths = [cwd, ...extraDirs]
    const referencePaths = await Promise.all((launch.referenceDirs ?? []).map((dir) => realpath(dir)))
    const images = await this.chatImages(launch.images ?? [])
    // A new one is listed with its repository from the start, as any conversation is, not only once
    // a restart places it.
    const group = this.store.byTask(task.id) ? null : await projectGroupPath(cwd) ?? null
    const existing = this.store.byTask(task.id)
    if (existing && this.configurationChanges.has(existing.id)) throw new Rejection('chat-busy')
    // The provider is settled with the conversation: a later start may only name the same one,
    // unless it hands the task to another agent, who may run on another.
    if (existing && launch.modelProvider !== undefined && launch.modelProvider !== (existing.modelProvider ?? null)) {
      throw new Rejection('model-provider-fixed', '任务的服务商在第一次启动时已定下')
    }
    const rerouted = launch.handoffProvider !== undefined
    const provider = rerouted ? launch.handoffProvider ?? null : existing ? undefined : launch.modelProvider ?? null
    if (provider) this.requireProvider(provider, task.agent)
    const conversation = existing ?? this.store.create(task.agent, cwd, projectPaths, randomUUID(), {}, { id: task.id, title: task.title }, null, null, null, null, group)
    if (!existing && provider) this.store.setModelProvider(conversation.id, provider)
    if (!existing) this.announce('created', conversation)
    const { id } = conversation
    if (this.launching.has(id)) throw new Rejection('conversation-running')
    // Another cwd is another place for the agent; only the directories it was given changed, the
    // agent restarts with them but goes on from where it was, as it would take /add-dir.
    const moved = conversation.workspacePath !== cwd
    const regrouped = moved || conversation.projectPaths.join('\n') !== projectPaths.join('\n') || (conversation.referencePaths ?? []).join('\n') !== referencePaths.join('\n')
    const live = conversation.sessionId !== null && this.chats.activity(id) !== null
    // Going on with another agent than the chat had, it is handed what was said, as a handoff is.
    const switched = launch.session === 'resume' && conversation.agent !== task.agent
    const same = !regrouped && !switched && (conversation.planOnly ?? false) === launch.planOnly && Boolean(conversation.workspaceReadOnly) === Boolean(launch.workspaceReadOnly) && Boolean(conversation.readOnlyByInstruction) === Boolean(launch.workspaceReadOnly && launch.readOnlyByInstruction)
    if (live && launch.session === 'resume' && same) {
      if (launch.profile) this.store.setProfile(id, launch.profile)
      if (launch.deferOpening && launch.opening) this.deferredOpenings.set(id, { text: launch.opening.text, imageIds: [...launch.opening.imageIds], handoffPath: null })
      return this.get(id)
    }
    if (conversation.sessionId && !this.chats.idle(id)) throw new Rejection('chat-busy', 'the agent is still working')
    if (conversation.sessionId) await this.stop(id)
    if (this.launching.has(id)) throw new Rejection('conversation-running')
    const previousOptions = existing && launch.profile ? this.store.chatOptions(id) : null
    const previousReadOnly = previousOptions ? this.store.get(id)?.workspaceReadOnly ?? false : false
    const previousByInstruction = previousOptions ? this.store.get(id)?.readOnlyByInstruction ?? false : false
    const workspaceReadOnly = launch.workspaceReadOnly ?? false
    const previousProvider = existing?.modelProvider ?? null
    if (rerouted) this.store.setModelProvider(id, provider ?? null)
    this.store.setWorkspaceReadOnly(id, workspaceReadOnly, launch.readOnlyByInstruction)
    if (regrouped) this.store.moveWorkspace(id, cwd, projectPaths, referencePaths)
    if (conversation.title !== task.title) this.store.update(id, { title: task.title })
    if (launch.allowBypass !== undefined) this.store.setChatOptions(id, { allowBypass: launch.allowBypass })
    // A stage of its own plans first; one going on keeps the mode it was left in, unless it is given
    // one, as a squad's leader is when it goes on from planning to leading.
    if (launch.session === 'new' || launch.permissionMode) this.store.setChatOptions(id, { permissionMode: launch.permissionMode ?? 'plan' })
    this.pickModel(id, task.agent, launch)
    const writtenOptions = previousOptions ? this.store.chatOptions(id) : null
    const started = await this.start(id, task.agent, launch.handoffNote ?? '', switched, {
      fresh: launch.session === 'new',
      moved,
      rerouted,
      planOnly: launch.planOnly,
      byUser: launch.byUser,
      readable: launch.readable,
      opening: launch.opening,
      deferOpening: launch.deferOpening,
      references: launch.references,
      profile: launch.profile,
      images
    }).catch((error: unknown) => {
      const current = this.store.get(id)
      if (current && previousOptions && writtenOptions) {
        if (current.workspaceReadOnly === workspaceReadOnly && previousReadOnly !== workspaceReadOnly) {
          this.store.setWorkspaceReadOnly(id, previousReadOnly, previousByInstruction)
        }
        const options = this.store.chatOptions(id)
        const { agent } = task
        this.store.setChatOptions(id, {
          ...(options.allowBypass === writtenOptions.allowBypass ? { allowBypass: previousOptions.allowBypass } : {}),
          ...(options.permissionMode === writtenOptions.permissionMode ? { permissionMode: previousOptions.permissionMode } : {}),
          ...(isDeepStrictEqual(options[agent], writtenOptions[agent]) ? { [agent]: previousOptions[agent] } : {})
        })
        this.changed(this.get(id))
      }
      // The route could not be released, so the task did not start on the new provider and the conversation
      // must not be left on it: only a switch this call made is one to take back.
      if (rerouted && error instanceof Rejection && error.reason === 'provider-route-busy'
        && (this.store.get(id)?.modelProvider ?? null) === (provider ?? null)) {
        this.store.setModelProvider(id, previousProvider)
        this.changed(this.get(id))
      }
      throw error
    })
    if (launch.opening && !this.openedInHandoff.delete(id)) {
      if (launch.deferOpening) this.deferredOpenings.set(id, { text: launch.opening.text, imageIds: [...launch.opening.imageIds], handoffPath: null })
      else await this.send(id, launch.opening.text, launch.opening.imageIds)
    }
    return started
  }

  takeDeferredOpening(id: string): { text: string; imageIds: string[]; handoffPath: string | null } | null {
    const opening = this.deferredOpenings.get(id) ?? null
    this.deferredOpenings.delete(id)
    return opening
  }

  async prepareInvestigationHandoff(id: string, agent: AgentKind, bind: () => void): Promise<{ path: string; note: string }> {
    const current = this.writable(id)
    if (this.configurationChanges.has(id) || this.launching.has(id) || this.gitSending.has(id) || this.serialActions.has(id)
      || this.preparingOf(current) || (current.sessionId && (!this.agentIdle(id) || this.awaitingMessage(id) || !this.turnSettled(id)))) {
      throw new Rejection('source-investigation-busy', '请等待分析会话完成当前工作')
    }
    if (!current.sessionId && !current.taskId) {
      const stage = this.store.stages(id).at(-1)
      const state = stage && this.stageChatItems(id, stage.id).findLast((item) => item.kind === 'state')
      if (state?.kind === 'state' && state.queue.length) {
        throw new Rejection('source-investigation-busy', '请先处理原分析会话中未发送的消息')
      }
    }
    this.configurationChanges.add(id)
    try {
      if (current.sessionId) await this.stop(id)
      const directory = path.join(this.sessionsRoot, id, 'handoffs')
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const file = path.join(directory, `${randomUUID()}.md`)
      const messages = withoutUnanswered(this.store.messages(id), this.store.stages(id), null)
      await writeFile(file, buildHandoff(current, messages, '', current.agent, agent), { mode: 0o600 })
      bind()
      this.publishTaskConversation(id)
      return { path: file, note: handoffMessage(file, '以下任务要求适用于当前工作区。') }
    } finally { this.configurationChanges.delete(id) }
  }

  // One task brief per task (or per squad work), written outside the worktree so read-only
  // members can read it without dirtying the repo. The brief file is regenerated from the base
  // document plus the saved checklist progress, so a later start continues where the last left
  // off. The caller also includes this path in the agent's readable set.
  private briefPaths(scopeId: string, key: string) {
    const directory = path.join(this.sessionsRoot, 'prompt-briefs', scopeId)
    return {
      directory,
      base: path.join(directory, `${key}.base.md`),
      state: path.join(directory, `${key}.progress.json`),
      file: path.join(directory, `${key}.md`)
    }
  }

  private async readBriefProgress(file: string): Promise<BriefProgress | null> {
    try {
      const parsed = BriefProgress.safeParse(JSON.parse(await readFile(file, 'utf8')))
      return parsed.success ? parsed.data : null
    } catch {
      return null
    }
  }

  private async saveBriefProgress(file: string, progress: BriefProgress): Promise<void> {
    await writeFile(file, JSON.stringify(progress, null, 2), { mode: 0o600 })
  }

  private async loadBrief(scopeId: string, key: string) {
    const paths = this.briefPaths(scopeId, key)
    let base: string
    try {
      base = await readFile(paths.base, 'utf8')
    } catch {
      throw new Rejection('task-brief-not-found', '这条会话还没有任务说明书')
    }
    const progress: BriefProgress = await this.readBriefProgress(paths.state) ?? { items: extractBriefItems(base), notes: [], planned: false, updatedAt: Date.now() }
    return { paths, base, progress }
  }

  async writePromptBrief(scopeId: string, key: string, base: string): Promise<PromptDocument> {
    const paths = this.briefPaths(scopeId, key)
    await mkdir(paths.directory, { recursive: true, mode: 0o700 })
    await writeFile(paths.base, base, { mode: 0o600 })
    const previous = await this.readBriefProgress(paths.state)
    const now = Date.now()
    const items = previous
      ? previous.planned ? previous.items : mergeBriefItems(extractBriefItems(base), previous.items)
      : extractBriefItems(base)
    const progress: BriefProgress = {
      items,
      notes: previous?.notes ?? [],
      planned: previous?.planned ?? false,
      updatedAt: now
    }
    await this.saveBriefProgress(paths.state, progress)
    await writeFile(paths.file, renderBriefDocument(base, progress), { mode: 0o600 })
    const digest = compactPromptDocument(base)
    return { text: digest.text, path: paths.file, compacted: digest.compacted, progress }
  }

  async briefSnapshot(scopeId: string, key: string): Promise<BriefSnapshot> {
    const brief = await this.loadBrief(scopeId, key)
    try {
      await stat(brief.paths.file)
    } catch {
      await writeFile(brief.paths.file, renderBriefDocument(brief.base, brief.progress), { mode: 0o600 })
    }
    return { path: brief.paths.file, progress: brief.progress }
  }

  async planTaskBrief(scopeId: string, key: string, drafts: readonly BriefItemDraft[]): Promise<BriefSnapshot> {
    const brief = await this.loadBrief(scopeId, key)
    const now = Date.now()
    const items = draftBriefItems(drafts, brief.progress.items)
    const progress: BriefProgress = {
      items,
      notes: appendBriefNote(brief.progress, { at: now, text: `整理执行清单（${items.length} 项）`, itemId: null }),
      planned: true,
      updatedAt: now
    }
    await this.saveBriefProgress(brief.paths.state, progress)
    await writeFile(brief.paths.file, renderBriefDocument(brief.base, progress), { mode: 0o600 })
    return { path: brief.paths.file, progress }
  }

  async checkTaskBrief(scopeId: string, key: string, input: BriefCheckInput): Promise<BriefSnapshot> {
    const brief = await this.loadBrief(scopeId, key)
    const target = input.item?.trim()
    const noteText = input.note?.trim()
    if (!target && !noteText) throw new Rejection('invalid-params', '需要 item 或 note')
    const now = Date.now()
    let items = brief.progress.items
    let action: string | null = null
    if (target) {
      const index = items.findIndex((item) => item.id.toLowerCase() === target.toLowerCase())
      if (index < 0) throw new Rejection('task-brief-item-not-found', `执行清单里没有 ${target}`)
      const item = items[index]!
      const done = input.done ?? true
      items = items.map((each, at) => at === index ? {
        ...each,
        done,
        doneAt: done ? (each.done ? each.doneAt : now) : null,
        note: noteText ?? each.note
      } : each)
      action = noteText ?? (done ? `完成 ${item.id}` : `把 ${item.id} 改回未完成`)
    } else if (noteText) {
      action = noteText
    }
    const progress: BriefProgress = {
      items,
      notes: action ? appendBriefNote(brief.progress, { at: now, text: action, itemId: target ?? null }) : brief.progress.notes,
      planned: brief.progress.planned,
      updatedAt: now
    }
    await this.saveBriefProgress(brief.paths.state, progress)
    await writeFile(brief.paths.file, renderBriefDocument(brief.base, progress), { mode: 0o600 })
    return { path: brief.paths.file, progress }
  }

  // The brief's file when it already exists, for a continuation prompt that should point at it.
  async taskBriefPath(scopeId: string, key: string): Promise<string | null> {
    const file = this.briefPaths(scopeId, key).file
    try {
      await stat(file)
      return file
    } catch {
      return null
    }
  }

  async deletePromptBriefs(scopeId: string): Promise<void> {
    await rm(path.join(this.sessionsRoot, 'prompt-briefs', scopeId), { recursive: true, force: true })
  }

  publishTaskConversation(id: string): void { this.changed(this.get(id)) }

  planForTransfer(id: string, stageId: string, requestId: string): { markdown: string; agent: AgentKind } {
    const item = this.chatPage(id).items.find((entry) => entry.stageId === stageId && entry.kind === 'approval' && entry.requestId === requestId)
    const conversation = this.get(id)
    const latest = this.store.stages(id).at(-1)
    if (latest?.id !== stageId || !(conversation.planOnly || conversation.chatOptions?.permissionMode === 'plan') || item?.kind !== 'approval' || !isPlanApproval(item) || !item.detail || item.resolution !== null) throw new Rejection('chat-request-gone', '规划已执行或不存在')
    return { markdown: item.detail, agent: this.get(id).agent }
  }

  // Keeps a plan-only stage's plan: answers it, if it still waits, so the agent does not carry it
  // out, and gives what it said for the task to keep.
  async savePlan(conversationId: string, stageId: string, requestId: string): Promise<{ markdown: string; agent: AgentKind }> {
    const conversation = this.get(conversationId)
    const stage = this.store.stages(conversationId).find((each) => each.id === stageId)
    if (!stage) throw new Rejection('stage-not-found', `no stage ${stageId}`)
    if (!stage.planOnly) throw new Rejection('not-planning', 'only a stage that may only plan keeps its plan for later')
    const item = this.chats.items(this.chatStage(conversation, stage)).find((each) => each.kind === 'approval' && each.requestId === requestId)
    if (item?.kind !== 'approval' || !isPlanApproval(item) || !item.detail) throw new Rejection('chat-request-gone', 'no such plan')
    if (item.resolution === null && this.store.activeStage(conversationId)?.id === stageId) {
      await this.chats.respond(conversationId, requestId, { decision: 'deny', saved: true })
    }
    return { markdown: item.detail, agent: stage.agent }
  }

  rename(id: string, title: string): Conversation {
    if (isHelper(this.get(id))) throw new Rejection('invalid-params', '小助手的标题固定')
    return this.changed(this.store.update(id, { title: title.trim(), titleLocked: true }))
  }

  // The conversations a deleted routine opened become the user's like any other: back in the list.
  clearRoutine(routineId: string): void {
    for (const conversation of this.store.clearRoutine(routineId)) this.changed(conversation)
  }

  // A task's chat sits in the list with the free conversations, so it is pinned like one.
  setPinned(id: string, pinned: boolean): Conversation {
    const current = this.get(id)
    if ((current.pinnedAt != null) === pinned) return current
    return this.changed(this.store.setPinned(id, pinned))
  }

  // Puts a free conversation away, or takes it out again. An archived one is read-only, so its
  // agent, which must be idle, is let go; the next message after taking it out resumes it.
  async setArchived(id: string, archived: boolean): Promise<Conversation> {
    const current = this.free(id)
    if (this.configurationChanges.has(id)) throw new Rejection('chat-busy')
    if (current.squadRunId || current.parentConversationId) throw new Rejection('squad-managed')
    if (current.discussionId) throw new Rejection('discussion-member', 'a group chat member is put away with its group chat')
    if ((current.archivedAt != null) === archived) return current
    if (archived) {
      if (this.launching.has(id)) throw new Rejection('conversation-running')
      if (current.sessionId && !this.chats.idle(id)) throw new Rejection('chat-busy', 'the agent is still working')
      if (this.delegationOpen?.(id)) throw new Rejection('delegation-running', '还有委派在进行，等它结束或先取消再归档')
      this.retiring.add(id)
      try {
        await this.callCleanup?.(id)
        if (current.sessionId) await this.stop(id)
        const helper = this.store.helper(id)
        if (helper) await this.remove(helper.id)
        await this.archiveDelegates(id)
        return this.changed(this.announce('archived', this.store.setArchived(id, archived)))
      } finally { this.retiring.delete(id) }
    }
    await this.restoreWorktrees(id)
    const restored = this.changed(this.store.setArchived(id, archived))
    for (const child of this.store.children(id)) if (child.archivedAt != null) this.changed(this.store.setArchived(child.id, false))
    return restored
  }

  // A delegated member goes with its caller: put away with it, taken out with it, deleted with it.
  private async archiveDelegates(parentId: string): Promise<void> {
    for (const child of this.store.children(parentId)) {
      if (child.archivedAt != null) continue
      if (child.sessionId) await this.stop(child.id)
      this.changed(this.store.setArchived(child.id, true))
    }
  }

  // Members older versions left behind their caller: deleted with a deleted one, put away with an
  // archived one.
  async tidyDelegates(): Promise<void> {
    for (const child of this.store.children()) {
      const parent = child.parentConversationId ? this.store.get(child.parentConversationId) : null
      try {
        if (!parent) await this.remove(child.id)
        else if (parent.archivedAt != null && child.archivedAt == null) await this.archiveDelegates(parent.id)
      } catch (error) {
        console.error(`[antumi-core] tidying delegated conversation ${child.id} failed`, error)
      }
    }
  }

  // Lays out again, where they stood, the worktrees cleaned while it was archived; one another
  // conversation took out first is already there. Setup runs in them as in new ones, in the
  // background: a long install would hold up taking it out. One that cannot be laid out stays
  // recorded, for the next time it is taken out.
  private async restoreWorktrees(id: string): Promise<void> {
    const cleaned = this.store.cleanedWorktrees(id)
    if (cleaned.length === 0) return
    const made: NewWorktree[] = []
    const failed: typeof cleaned = []
    const restore = async () => {
      for (const worktree of cleaned) {
        if (await stat(worktree.dir).then((info) => info.isDirectory(), () => false)) continue
        if (await restoreWorktree(worktree.repo, worktree.dir, worktree.branch, worktree.head)) made.push({ topLevel: worktree.repo, dir: worktree.dir })
        else failed.push(worktree)
      }
    }
    const repos = cleaned.map((worktree) => worktree.repo)
    await (this.gitPreparation ? this.gitPreparation(repos, restore, { requireIdle: true }) : restore())
    this.store.setCleanedWorktrees(id, failed)
    const setup = this.worktreeSetup
    if (made.length === 0 || !setup) return
    void setup.requireTrusted(made.map((worktree) => worktree.topLevel))
      .then((setups) => (setups.length ? setup.setUp(id, made, setups) : []))
      .catch((error: unknown) => console.error('[antumi-core] setup in a restored worktree failed', error))
  }

  // An archived conversation takes no message until it is taken out again.
  private writable(id: string): Conversation {
    const conversation = this.get(id)
    if (conversation.archivedAt != null) throw new Rejection('conversation-archived', 'take the conversation out of the archive first')
    return conversation
  }

  // Readies the agent for a message: one already up stays as it is. byUser: see setSquadGuard.
  async continue(id: string, allowBypass?: boolean, readable?: readonly string[], skipProjectSetup = false, byUser = false, beforeStart?: () => void): Promise<Conversation> {
    this.writable(id)
    const current = this.free(id)
    if (this.configurationChanges.has(id)) throw new Rejection('chat-busy')
    if (this.launching.has(id)) throw new Rejection('conversation-running')
    if (current.sessionId && this.chats.activity(id) !== null) return this.ready(current)
    if (allowBypass !== undefined) this.store.setChatOptions(id, { allowBypass })
    if (current.sessionId) await this.stop(id)
    // Marked before anything reads the launch's end: those that react to it run on a later tick.
    return this.ready(await this.start(id, current.agent, '', false, { readable, skipProjectSetup, byUser, beforeStart }))
  }

  // Starts a genuinely fresh provider session for this conversation and sends a compact checkpoint
  // brief as its first message. Used after a context overflow when resuming the old native session
  // would only replay the too-long transcript. The old stages stay in history for inspection.
  async restartFromCheckpoint(id: string, prompt: string): Promise<Conversation> {
    this.writable(id)
    const current = this.get(id)
    if (this.configurationChanges.has(id)) throw new Rejection('chat-busy')
    if (this.launching.has(id)) throw new Rejection('conversation-running')
    if (current.sessionId && !this.chats.idle(id)) throw new Rejection('chat-busy', 'agent 仍在执行，稍后再继续')
    if (current.sessionId) await this.stop(id)
    await this.start(id, current.agent, '', false, { fresh: true, byUser: true })
    await this.send(id, prompt, [], false, false, undefined, undefined, true)
    return this.get(id)
  }

  private ready(conversation: Conversation): Conversation {
    if (conversation.sessionId) this.readied.add(conversation.sessionId)
    return conversation
  }

  async resumeDelegation(id: string): Promise<Conversation> {
    const current = this.writable(id)
    if (!current.taskId) return this.continue(id)
    if (current.sessionId && this.chats.activity(id) !== null) return current
    return this.start(id, current.agent, '', false, { planOnly: current.planOnly })
  }

  // Stops an agent left idle on another account than its agent's active one, so the next start
  // resumes its session there: how a usage limit's resume moves to the account switched to. One
  // at work, or waiting on the user, is left as it is.
  async leaveSpentAccount(id: string): Promise<void> {
    const current = this.get(id)
    const stage = this.store.latestStage(id, current.agent)
    if (!this.accounts || !stage?.account || stage.route || stage.account === this.accounts.activeOf(current.agent)) return
    // One the user chose its account for stays on it.
    if (this.keptAccount(id, current.agent)) return
    if (!current.sessionId || this.launching.has(id) || !this.chats.idle(id)) return
    await this.stop(id)
  }

  async handoff(id: string, agent: AgentKind, note: string, stopRunning: boolean, allowBypass?: boolean, choice: HandoffChoice = {}): Promise<Conversation> {
    this.writable(id)
    const current = this.own(id)
    if (this.configurationChanges.has(id)) throw new Rejection('chat-busy')
    // Configured identities keep their agent; another would speak in their place.
    if (current.profile) throw new Rejection('profile-managed', '智能体会话沿用指定的 Agent，不能移交')
    if (isHelper(current)) throw new Rejection('invalid-params', '小助手不能移交')
    if (current.squadRunId || current.parentConversationId) throw new Rejection('squad-managed')
    if (current.discussionId) throw new Rejection('discussion-member', 'a group chat member keeps its agent')
    if (agent === current.agent) throw new Rejection('conversation-same-agent')
    await this.validateStartOptions(agent, choice, this.handoffProvider(current, agent, choice.modelProvider), this.keptAccount(id, agent))
    if (allowBypass !== undefined) this.store.setChatOptions(id, { allowBypass })
    if (this.launching.has(id)) throw new Rejection('conversation-running')
    if (current.sessionId && !stopRunning && !this.chats.idle(id)) throw new Rejection('conversation-running')
    if (!this.capacityAvailable(agent, id)) throw new Rejection('agent-capacity')
    const images = await this.chatImages(choice.images ?? [])
    if (this.configurationChanges.has(id)) throw new Rejection('chat-busy')
    if (current.sessionId) await this.stop(id)
    this.pickModel(id, agent, choice)
    // After the stop, which may leave the old agent's last mode in the options.
    if (choice.permissionMode) this.store.setChatOptions(id, { permissionMode: choice.permissionMode })
    const previousProvider = current.modelProvider ?? null
    const rerouted = choice.modelProvider !== undefined
    if (rerouted) this.store.setModelProvider(id, choice.modelProvider ?? null)
    try {
      return await this.start(id, agent, note, true, { references: choice.references, images, rerouted })
    } catch (error) {
      // The route could not be released, so the handoff did not happen, and the provider it would have taken
      // must not stay on the conversation: only a choice this call made and nothing has since changed is one
      // to take back.
      if (rerouted && error instanceof Rejection && error.reason === 'provider-route-busy'
        && (this.store.get(id)?.modelProvider ?? null) === (choice.modelProvider ?? null)) {
        this.store.setModelProvider(id, previousProvider)
        this.changed(this.get(id))
      }
      throw error
    }
  }

  // The provider an agent taking the conversation over runs on: the one picked for it, which must
  // serve it, else the conversation's, where that serves it. undefined: its own account.
  private handoffProvider(conversation: Pick<Conversation, 'id' | 'modelProvider'>, agent: AgentKind, picked: string | null | undefined): string | undefined {
    if (picked !== undefined) return this.pickedProvider(agent, picked)
    const decision = this.routeFor(conversation, agent)
    if (decision.kind === 'unavailable') throw new Rejection('model-provider-unavailable', decision.message)
    return decision.kind === 'provider' ? decision.route.providerId : undefined
  }

  // A provider picked for an agent to take over on, which must serve it; null its own account.
  pickedProvider(agent: AgentKind, picked: string | null): string | undefined {
    if (picked === null) return undefined
    this.requireProvider(picked, agent)
    return picked
  }

  // The model and effort an agent starts in: each as picked, null back to the default, absent as it
  // last ran here. A new model drops an effort it was not picked with, which it may not take.
  private pickModel(id: string, agent: AgentKind, choice: ModelChoice): void {
    if (choice.model === undefined && choice.effort === undefined) return
    const previous = this.store.chatOptions(id)[agent] ?? {}
    this.store.setChatOptions(id, { [agent]: {
      ...previous,
      model: choice.model === undefined ? previous.model : choice.model ?? undefined,
      effort: choice.effort === undefined
        ? (choice.model !== undefined && choice.model !== previous.model ? undefined : previous.effort)
        : choice.effort ?? undefined
    } })
  }

  // A new conversation holding this one's chat up to a message, for the same agent in the same
  // projects: through the turn an agent's message belongs to, or up to (not including) a user
  // message, which the client puts back in the input. The chat logs are copied and cut, so the new
  // conversation reads as the old one did at that point; the agent's own session is forked at
  // the same turn where it can be, so it remembers just that much.
  // A conversation opened to look into an inbox issue: named after the issue, it reads the brief
  // (the issue's text and how to go about it) first, the way a handoff is read, so the chat shows
  // only what the user added. readable: the issue's images, which the brief points at.
  // Opens a conversation for an issue at once, preparing while the issue is fetched: its agent
  // starts from beginInvestigation once the issue is in, and nothing starts it before.
  async openInvestigation(
    agent: AgentKind,
    projectPaths: readonly string[],
    allowBypass: boolean | undefined,
    start: { readOnly?: boolean; permissionMode?: string; model?: string; effort?: string; worktree?: boolean; branch?: string; modelProvider?: string; profile?: AgentProfile },
    issue: { source: TaskSource; title: string; automaticId?: string }
  ): Promise<Conversation> {
    if (issue.automaticId && this.store.get(issue.automaticId)) {
      const existing = this.get(issue.automaticId)
      if (start.readOnly && (!agentSupportsReadOnly(agent) || !agentSupportsReadOnly(existing.agent))) {
        throw new Rejection('agent-read-only-unsupported', `${agentDescriptor(agent).label} 不支持只读模式，请选择支持只读的外部智能体`)
      }
      if (start.readOnly) this.store.setWorkspaceReadOnly(existing.id, true)
      if (!existing.sessionId && this.store.stages(existing.id).length === 0) {
        await this.validateStartOptions(agent, start, start.modelProvider)
        if (start.readOnly === false) this.store.setWorkspaceReadOnly(existing.id, false)
        this.store.setModelProvider(existing.id, start.modelProvider ?? null)
        // A hub that never started is retried as its saved agent is now, or as none.
        if (start.profile) this.store.setProfile(existing.id, start.profile)
        else if (existing.profile) this.store.clearProfile(existing.id)
        this.store.setChatOptions(existing.id, { allowBypass: allowBypass ?? false, permissionMode: start.permissionMode ?? agentDescriptor(agent).discussionMode,
          [agent]: { model: start.model, effort: start.effort } })
      }
      return this.get(existing.id)
    }
    if (!this.capacityAvailable(agent)) throw new Rejection('agent-capacity', 'Agent 运行数量已达到上限，请等待其他会话结束，或预约稍后执行')
    const { id } = await this.create(agent, projectPaths, allowBypass, { ...start, deferStart: true, investigation: issue }, null, issue.automaticId)
    this.fetchingIssues.set(id, { step: 'issue', error: null })
    this.store.setSource(id, { ...issue.source, title: issue.title })
    return this.changed(this.store.update(id, { title: issue.title, titleLocked: true }))
  }

  // How far an issue's fetch has got, or why it stopped; null once it is in. A conversation gone
  // meanwhile is left alone.
  setPreparing(id: string, step: 'issue' | 'images', error: { reason: string; message: string } | null = null): void {
    if (!this.store.get(id)) return
    this.fetchingIssues.set(id, { step, error: error?.message ?? null, ...(error ? { reason: error.reason } : {}) })
    this.changed(this.get(id))
  }

  // Starts the agent on the issue's brief. A start that fails leaves the conversation preparing
  // with the failure, to be tried again.
  async beginInvestigation(id: string, issue: { title: string; brief: string; readable: readonly string[] }, note: string, references?: ChatReference[], imageIds: readonly string[] = [], ref?: string): Promise<Conversation> {
    const current = this.get(id)
    this.fetchingIssues.delete(id)
    try {
      const images = await this.chatImages(imageIds)
      if (current.source) this.store.setSource(id, { ...current.source, title: issue.title })
      this.store.update(id, { title: issue.title, titleLocked: true })
      const directory = path.join(this.sessionsRoot, id, 'handoffs')
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const brief = path.join(directory, `${randomUUID()}.md`)
      await writeFile(brief, issue.brief, { mode: 0o600 })
      if (current.autoInvestigationId && current.sessionId && ref) {
        if (this.sourceDeliveryReceipt(id, ref, 'uncertain')) throw new Rejection('delivery-uncertain', '首条指令的提交结果需要检查')
        const message = handoffMessage(brief, note)
        await this.chats.send(id, message, images, false, false, ref, chatReferencesFor(note, message, references))
        return this.get(id)
      }
      return await this.start(id, current.agent, note, false, { brief, readable: issue.readable, references, images, ref })
    } catch (error) {
      if (!this.store.get(id) || this.store.get(id)?.sessionId) throw error
      this.setPreparing(id, 'issue', { reason: error instanceof Rejection ? error.reason : 'chat-start-failed', message: error instanceof Error ? error.message : String(error) })
      throw error
    }
  }

  // The issue's images, come after its agent started: the next message once the turn is over.
  async sendInvestigationImages(id: string, text: string, imageIds: readonly string[]): Promise<void> {
    if (!this.get(id).taskId) await this.send(id, text, imageIds, true, false, `investigation-images:${id}`)
  }

  // An issue's conversation that never got its agent: still fetching, stopped on a failure, or cut
  // off by a restart (one with an issue and no stage at all, which a retry picks up again).
  private preparingOf(conversation: Conversation): Conversation['preparing'] {
    const known = this.fetchingIssues.get(conversation.id)
    if (known) return known
    if (!conversation.source || conversation.sessionId || this.launching.has(conversation.id) || this.store.stages(conversation.id).length > 0) return null
    return { step: 'issue', error: '问题没拉取完就中断了，可以重试', reason: 'investigation-interrupted' }
  }

  // The latest conversation opened for each issue of a source instance, by issue key.
  investigations(provider: string, instance: string): Map<string, string> {
    const latest = new Map<string, Conversation>()
    for (const conversation of this.store.list()) {
      const { source } = conversation
      if (source?.provider !== provider || source.instance !== instance) continue
      const known = latest.get(source.key)
      if (!known || conversation.createdAt > known.createdAt) latest.set(source.key, conversation)
    }
    return new Map([...latest].map(([key, conversation]) => [key, conversation.id]))
  }

  // Where a chat is cut at one of its items: what of the cut stage stays, and the agent's session
  // through the last turn kept (a fork point), for a fork of it or an edit of a message there.
  private cutPoint(source: Conversation, stageId: string, itemId: string) {
    const stages = this.store.stages(source.id)
    const index = stages.findIndex((stage) => stage.id === stageId)
    if (index < 0) throw new Rejection('stage-not-found', `no chat stage ${stageId}`)
    const cutStage = stages[index]!
    const items = this.chats.items(this.chatStage(source, cutStage))
    const position = items.findIndex((item) => item.id === itemId)
    if (position < 0) throw new Rejection('chat-item-not-found', `no chat item ${itemId}`)
    const picked = items[position]!
    // What of the cut stage goes along, and where the agent's own session is cut.
    const turnAt = (from: number) => items.slice(from).find((item): item is Extract<ChatItem, { kind: 'turn' }> => item.kind === 'turn')
    const lastTurnBefore = (end: number) => items.slice(0, end).reverse().find((item): item is Extract<ChatItem, { kind: 'turn' }> => item.kind === 'turn')
    let kept: ChatItem[]
    let turn: Extract<ChatItem, { kind: 'turn' }> | undefined
    const before = picked.kind === 'user' ? picked : null
    if (before) {
      kept = items.slice(0, position)
      turn = lastTurnBefore(position)
    } else {
      const closing = turnAt(position)
      if (!closing) throw new Rejection('fork-turn-running', 'this turn has not ended yet')
      kept = items.slice(0, items.indexOf(closing) + 1)
      turn = closing
    }
    // The last turn in an earlier stage, when the cut stage has none before the point.
    const earlier = turn ?? stages.slice(0, index).reverse().map((stage) => this.chats.items(this.chatStage(source, stage)).reverse().find((item) => item.kind === 'turn')).find(Boolean)
    const sessionStage = turn ? cutStage : stages.slice(0, index).reverse().find((stage) => this.chats.items(this.chatStage(source, stage)).some((item) => item.kind === 'turn'))
    // The agent whose session is forked goes on; one that has never spoken here is the source's.
    const agent = sessionStage?.agent ?? source.agent
    const providerSessionId = sessionStage?.workspacePath && sessionStage.workspacePath !== source.workspacePath ? null : sessionStage?.providerSessionId ?? null
    // Nothing the user said after the point, here or in a later stage of the same session.
    const said = (each: readonly ChatItem[]) => each.some((item) => item.kind === 'user')
    const latest = !before && turn !== undefined && providerSessionId !== null && !said(items.slice(kept.length)) &&
      stages.slice(index + 1).every((stage) => stage.providerSessionId !== providerSessionId || !said(this.chats.items(this.chatStage(source, stage))))
    const historyStage = sessionStage ?? (cutStage.agent === agent ? cutStage : undefined)
    const fork: ForkPoint = { providerSessionId, at: earlier?.kind === 'turn' ? earlier.providerRef ?? null : null, latest, routeKey: sessionStage?.route?.key ?? null, account: sessionStage?.account ?? null, isolatedHistory: Boolean(historyStage?.isolatedHistory) }
    return { stages, index, cutStage, items, kept, before, fork, agent, earlier }
  }

  // The messages a fork at a cut point copies: those of the turns it keeps, for handoffs and search.
  private forkMessages(source: Conversation, point: ForkCut): ConversationMessage[] {
    const { stages, index, cutStage, kept } = point
    const refs = new Map(stages.slice(0, index + 1).map((stage) => [stage.id, new Set((stage.id === cutStage.id ? kept : this.chats.items(this.chatStage(source, stage)))
      .flatMap((item) => (item.kind === 'user' && item.id.startsWith('u:') ? [item.id.slice(2)] : [])))]))
    return this.store.messages(source.id).filter((message) => {
      const ref = /^chat:(.+):(user|assistant)$/.exec(message.eventKey)?.[1]
      return ref !== undefined && Boolean(refs.get(message.stageId)?.has(ref))
    })
  }

  // Whether a fork at the point starts its agent on the copied chat as a handoff, sent the moment
  // it starts, rather than taking the source's session over: on the route the fork would run.
  private forkHandoff(source: Conversation, point: ForkCut): boolean {
    const previous = point.stages.slice(0, point.index + 1).findLast((stage) => stage.agent === point.agent) ?? null
    const decision = this.routeFor(source, point.agent, false, previous)
    const account = decision.kind === 'provider' ? null : this.keptAccount(source.id, point.agent) ?? this.accounts?.activeOf(point.agent) ?? null
    return this.forkMode(point.agent, point.fork, decision, point.fork.isolatedHistory || this.newIsolatedHistory(source, point.agent), account) === null && this.forkMessages(source, point).length > 0
  }

  async fork(sourceId: string, stageId: string, itemId: string): Promise<Conversation> {
    const source = this.own(sourceId)
    if (isHelper(source)) throw new Rejection('invalid-params', '小助手不能 fork')
    if (source.squadRunId || source.parentConversationId) throw new Rejection('squad-managed')
    const point = this.cutPoint(source, stageId, itemId)
    const { stages, index, cutStage, kept, before, fork, agent } = point
    if (!this.capacityAvailable(agent)) throw new Rejection('agent-capacity')
    const messages = this.forkMessages(source, point)
    // A fork of a Claude session must run in the folder the session ran in: the same projects, or
    // the source's own managed workspace, shared from now on (remove() leaves a workspace in place).
    const id = randomUUID()
    const created = this.store.create(agent, source.workspacePath, source.projectPaths, id, this.store.projectStarts(sourceId), null, null, null, null, null, source.projectGroupPath)
    this.store.setForkedFrom(id, sourceId)
    this.store.setModelProvider(id, source.modelProvider ?? null)
    this.store.setChatOptions(id, this.store.chatOptions(sourceId))
    // The same agent as the source, held to the same role, folders and limits.
    if (source.profile) this.store.setProfile(id, source.profile)
    if (source.workspaceReadOnly) this.store.setWorkspaceReadOnly(id, true, source.readOnlyByInstruction)
    if (source.referencePaths?.length) this.store.setReferencePaths(id, source.referencePaths)
    if (source.codingRulesDisabled) this.store.setCodingRulesDisabled(id, true)
    if (source.codingRuleIds) this.store.setCodingRuleIds(id, source.codingRuleIds)
    this.store.update(id, { title: `${source.title} · 分支`, titleLocked: true })
    // The chat so far: every earlier stage whole, the cut stage up to the point, each as a stage
    // of the new conversation that has ended, with the messages those turns recorded.
    for (const stage of stages.slice(0, index + 1)) {
      const copyId = randomUUID()
      this.store.startStage(id, stage.agent, null, 0, copyId, stage.planOnly ?? false, stage.route ?? null, stage.account ?? null, stage.backend ?? null, stage.workspacePath ?? null, stage.isolatedHistory)
      this.codingRules?.copySnapshot({ conversationId: sourceId, stageId: stage.id }, { conversationId: id, stageId: copyId })
      const { records } = ChatLog.of(this.sessionsRoot, sourceId, stage.id).read()
      const last = stage.id === cutStage.id ? kept.at(-1) : undefined
      const cutAt = stage.id === cutStage.id ? (before ? before.at : last?.at ?? 0) : Infinity
      // What an edit took back stays behind.
      const copied = records.filter((record) => (before && stage.id === cutStage.id ? record.at < cutAt : record.at <= cutAt) && (stage.rewoundAt == null || record.at < stage.rewoundAt))
      const endedAt = copied.at(-1)?.at ?? this.store.stage(copyId)!.startedAt
      ChatLog.of(this.sessionsRoot, id, copyId).append([...copied, { dir: 'exit', at: endedAt, code: null, stderr: '' }])
      for (const message of messages) {
        if (message.stageId !== stage.id) continue
        this.store.addMessage({ conversationId: id, stageId: copyId, role: message.role, agent: message.agent, text: message.text, eventKey: message.eventKey, complete: true })
      }
      this.store.endStage(copyId, null)
    }
    this.emit({ type: 'forked', id, sourceId })
    this.announce('created', this.store.get(id) ?? created)
    this.changed(created)
    await this.start(id, agent, '', false, { fork: { ...fork, newConversation: true } })
    return this.withChat(this.store.get(id)!)
  }

  // Where an edit of one of the user's messages can go: in place only in the conversation's latest
  // stage, on an agent that takes its own session back to the message (session.rewind: in a new
  // stage resuming it), or one that takes its session over at a turn (a fork point) where the turn
  // before the message is its own; anything else forks instead.
  private rewindPoint(id: string, stageId: string, itemId: string) {
    const conversation = this.own(id)
    if (isHelper(conversation) || conversation.channel) throw new Rejection('invalid-params', '这类会话不能编辑消息')
    if (conversation.squadRunId || conversation.parentConversationId) throw new Rejection('squad-managed')
    const point = this.cutPoint(conversation, stageId, itemId)
    const { before, cutStage, stages, fork, agent, earlier } = point
    if (!before) throw new Rejection('invalid-params', '只能编辑你发的消息')
    const latest = stages.at(-1)
    const { label } = agentDescriptor(cutStage.agent)
    const { rewind, nativeFork } = adapterOf(cutStage.agent).session
    const ref = before.id.startsWith('u:') ? before.id.slice(2) : null
    const target = rewind && ref ? this.chats.rewindTarget(this.chatStage(conversation, cutStage), ref) : null
    const later = point.items.slice(point.items.indexOf(before) + 1).some((item) => item.kind === 'user')
    const reason = latest?.id !== cutStage.id ? '只能在原处编辑最近这段对话里的消息'
      : rewind ? (rewind.messages === 'latest' && later ? `${label} 只能在原处编辑最后一条消息`
        : target === null ? '这条消息发出时没有记下它在会话里的位置'
          : rewind.outside && cutStage.providerSessionId === null ? `这段对话还没有 ${label} 的会话` : null)
        : nativeFork !== 'any' ? `${label} 不能从中间接着它的会话`
          : earlier && (agent !== cutStage.agent || fork.providerSessionId === null) ? '它前面那一轮不在这个 Agent 的会话里'
            : earlier && fork.at === null ? '它前面那一轮被中断了，没有可以接着的回复'
              : null
    const checkpoint = reason === null && !rewind && ref ? this.chats.checkpoint(this.chatStage(conversation, cutStage), ref) : null
    // In place by the agent itself, or by a fork of its session at the turn before.
    const inPlace = reason === null && rewind ? { target, files: rewind.files } : null
    // Taken back from outside its process: the session, where it ran.
    const outside = inPlace && rewind?.outside && cutStage.providerSessionId !== null
      ? { rewind: rewind.outside, at: { providerSessionId: cutStage.providerSessionId, cwd: cutStage.workspacePath ?? conversation.workspacePath, ...(cutStage.isolatedHistory ? { historyHome: isolatedHistoryHome(this.sessionsRoot, cutStage.agent) } : {}) } }
      : null
    return { ...point, conversation, before, reason, checkpoint, inPlace, outside }
  }

  // forkHandoff, where the edit forks instead: whether the fork's agent starts on the copied chat
  // as a handoff, the moment it is made.
  async rewindCheck(id: string, stageId: string, itemId: string): Promise<{ inPlace: boolean; reason: string | null; files: boolean; preview: FileRewind | null; forkHandoff?: boolean }> {
    const point = this.rewindPoint(id, stageId, itemId)
    const { reason, checkpoint, cutStage, inPlace, outside, conversation } = point
    if (outside && inPlace) {
      // Asked of the session where the agent keeps it, which a running process leaves readable.
      const found = await outside.rewind.find(outside.at, inPlace.target).then((messageId) => ({ messageId }), (error: unknown) => ({ refused: error instanceof Error ? error.message : String(error) }))
      if ('refused' in found) return { inPlace: false, reason: found.refused, files: false, preview: null, forkHandoff: this.forkHandoff(conversation, point) }
      const preview = inPlace.files ? await outside.rewind.preview(outside.at, found.messageId).catch(() => null) : null
      return { inPlace: true, reason: null, files: inPlace.files, preview }
    }
    const live = checkpoint !== null && this.get(id).sessionId !== null && this.store.activeStage(id)?.id === cutStage.id
    const preview = live ? await this.chats.rewindFiles(id, checkpoint, true).catch(() => null) : null
    const files = checkpoint !== null || Boolean(inPlace?.files)
    return reason === null ? { inPlace: true, reason, files, preview } : { inPlace: false, reason, files, preview, forkHandoff: this.forkHandoff(conversation, point) }
  }

  // The chat taken back to just before one of the user's messages, and the edited text sent there:
  // the stage hides what it showed from the message on (its log keeps it), the messages kept for
  // handoffs and search lose those turns, and the agent goes on in a new stage from the turn before.
  async rewind(id: string, stageId: string, itemId: string, text: string, imageIds: readonly string[] = [], references?: ChatReference[], restoreFiles = false): Promise<{ files: FileRewind | null }> {
    const point = this.rewindPoint(id, stageId, itemId)
    const { reason, checkpoint, cutStage, before, items, fork, agent, inPlace, outside } = point
    if (reason !== null) throw new Rejection('rewind-unsupported', reason)
    // Taken back from outside, the edit goes as any message does, images and all.
    if (inPlace && !outside && imageIds.length) throw new Rejection('chat-images-unsupported', '在原处编辑的消息不能带图片')
    if (this.get(id).sessionId && this.store.activeStage(id)?.id === cutStage.id) {
      if (this.chats.activity(id) !== 'idle') {
        await this.interrupt(id)
        await this.settled(id)
      }
      await this.stop(id)
    }
    if (this.get(id).sessionId) throw new Rejection('conversation-running')
    const takeBack = () => {
      const taken = items.slice(items.indexOf(before)).flatMap((item) => (item.kind === 'user' && item.id.startsWith('u:') ? [`chat:${item.id.slice(2)}:user`, `chat:${item.id.slice(2)}:assistant`] : []))
      this.store.deleteMessages(cutStage.id, taken)
      this.store.rewindStage(cutStage.id, before.at)
      this.emit({ type: 'importedItems', conversationId: id, items: this.chats.items(this.chatStage(this.get(id), this.store.stage(cutStage.id)!)), replaceStage: cutStage.id })
    }
    if (outside && inPlace) {
      // Nothing changes until the agent's session has been taken back: a failure leaves the chat as
      // it was, stopped, and the next message resumes the session whole.
      const messageId = await outside.rewind.find(outside.at, inPlace.target)
      const files = await outside.rewind.rewind(outside.at, messageId, restoreFiles && inPlace.files).catch((error: unknown) => {
        throw new Rejection('rewind-failed', `${agentDescriptor(cutStage.agent).label} 没能回退会话：${error instanceof Error ? error.message : String(error)}`)
      })
      takeBack()
      await this.start(id, cutStage.agent, '', false, { byUser: true })
      if (restoreFiles && inPlace.files) this.chats.note(id, 'info', files.files.length ? `已撤回 ${files.files.length} 个文件的改动` : NO_FILES_TO_REWIND)
      await this.send(id, text, imageIds, false, false, undefined, references, true)
      return { files: restoreFiles && inPlace.files ? files : null }
    }
    if (inPlace) {
      // The same session again, which the agent then takes back itself; the chat follows only once
      // it has, so a refusal leaves the two as they were.
      await this.start(id, cutStage.agent, '', false, { byUser: true })
      let restoring = restoreFiles && inPlace.files
      const sent = await this.chats.rewindTo(id, inPlace.target, text, restoring, undefined, references).catch((error: unknown) => {
        // Nothing of the files to put back: the session alone, as asked otherwise.
        if (!(error instanceof Rejection && error.reason === 'rewind-no-files')) throw error
        restoring = false
        this.chats.note(id, 'info', error.message)
        return this.chats.rewindTo(id, inPlace.target, text, false, undefined, references)
      })
      takeBack()
      if (restoring) this.chats.note(id, 'info', '已撤回这一轮的文件改动')
      if (!sent) await this.send(id, text, imageIds, false, false, undefined, references, true)
      return { files: null }
    }
    takeBack()
    await this.start(id, agent, '', false, { fork, byUser: true })
    let files: FileRewind | null = null
    if (restoreFiles && checkpoint) {
      files = await this.restoreFiles(id, checkpoint).catch((error: unknown) => ({ canRewind: false, files: [], insertions: 0, deletions: 0, error: error instanceof Error ? error.message : String(error) }))
      this.chats.note(id, files.error || !files.canRewind ? 'warning' : 'info', files.error || !files.canRewind ? `文件没能撤回：${files.error ?? '没有这条消息时的检查点'}` : files.files.length ? `已撤回 ${files.files.length} 个文件的改动` : '之后没有改过文件，没有可撤回的')
    }
    await this.send(id, text, imageIds, false, false, undefined, references, true)
    return { files }
  }

  // Claude's answer to putting the files back names none of them, so what changes is asked first.
  private async restoreFiles(id: string, checkpoint: string): Promise<FileRewind> {
    const preview = await this.chats.rewindFiles(id, checkpoint, true)
    if (!preview.canRewind || preview.error) return preview
    const done = await this.chats.rewindFiles(id, checkpoint, false)
    return done.canRewind && !done.error ? preview : done
  }

  // Conversations from before a worktree was listed with its repository, placed once at startup.
  async backfillProjectGroups(): Promise<void> {
    const records = this.store.ungroupedConversations()
    const groups = await projectGroupPaths(records.map(({ cwd, repo }) => repo ?? cwd))
    for (const { id, cwd, repo } of records) {
      const project = groups.get(repo ?? cwd) ?? repo
      if (project && this.store.fillProjectGroup(id, cwd, project)) this.changed(this.get(id))
    }
  }

  // A session the agent ran outside Antumi, taken in as a stage that has ended, on that session: the
  // next start resumes it, as it would a stage of Antumi's own. title: what the session was called.
  importStage(id: string, agent: AgentKind, providerSessionId: string | null, transcript: Transcript, title: { text: string; locked: boolean } | null = null, update?: { stageId: string; order: readonly string[] }, origin?: { account?: string | null; backend?: string | null }): Conversation {
    const current = this.get(id)
    if (current.sessionId || this.launching.has(id)) throw new Rejection('conversation-running')
    const existingStageId = update?.stageId
    const stageId = existingStageId ?? randomUUID()
    if (existingStageId && !this.store.stages(id).some((stage) => stage.id === existingStageId && stage.endedAt !== null && stage.sessionId === null)) throw new Rejection('invalid-params', 'not an imported stage')
    const previous = new Map<string, ChatItem>(existingStageId ? this.stageChatItems(id, existingStageId).filter((item) => item.kind !== 'state').map((item) => [item.id, item]) : [])
    if (!existingStageId) this.store.startStage(id, agent, providerSessionId, this.store.maxSequence(id), stageId, false, null, origin?.account ?? null, origin?.backend ?? null)
    // No exit record: no process ran here, and the driver would read one as a start that failed.
    let items: ChatItem[] = transcript.entries.map((entry) => ({ ...entry.item, stageId, revision: (previous.get(entry.item.id)?.revision ?? 0) + 1, at: previous.get(entry.item.id)?.at ?? entry.at }))
    const log = ChatLog.of(this.sessionsRoot, id, stageId)
    if (update) {
      const ranks = new Map(update.order.map((itemId, index) => [itemId, index]))
      let lastRank = -1
      for (const item of previous.values()) {
        const rank = ranks.get(item.id)
        if (rank !== undefined) lastRank = rank
        else { lastRank += 1 / (previous.size + 1); ranks.set(item.id, lastRank) }
      }
      const merged = new Map(previous)
      for (const item of items) merged.set(item.id, item)
      items = [...merged.values()].sort((a, b) => (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity))
      log.replaceImported(items.map((item): LoggedRecord => ({ dir: 'item', at: item.at, item })))
    } else log.append(items.map((item): LoggedRecord => ({ dir: 'item', at: item.at, item })))
    this.chats.invalidateHistory(stageId)
    for (const message of transcript.messages) {
      this.store.addMessage({ conversationId: id, stageId, role: message.role, agent, text: message.text, eventKey: `chat:${message.ref}:${message.role}`, complete: true })
      if (existingStageId) this.store.updateImportedMessage(stageId, `chat:${message.ref}:${message.role}`, message.text)
    }
    this.store.endStage(stageId, null)
    if (title) this.store.update(id, { title: title.text, titleLocked: title.locked })
    else this.store.touch(id)
    if (items.length) this.emit({ type: 'importedItems', conversationId: id, items, ...(existingStageId ? { replaceStage: existingStageId } : {}) })
    return this.changed(this.get(id))
  }

  // Kept in the store so a restart or a declined trust prompt can retry the same workspace.
  private async prepareWorkspace(id: string, agent: AgentKind, skipSetup: boolean): Promise<void> {
    let plan = this.store.workspacePreparation(id)
    if (!plan) return
    const current = this.get(id)
    const options = this.store.chatOptions(id)
    const decision = this.routeFor(current, agent)
    if (decision.kind === 'unavailable') throw new Rejection('model-provider-unavailable', decision.message)
    await this.validateStartOptions(agent, { ...options[agent], permissionMode: options.permissionMode }, this.catalogProvider(current, agent), this.keptAccount(id, agent))
    const { projects } = await resolveProjects(plan.projects)
    const setups = plan.worktree && !skipSetup && this.worktreeSetup ? await this.worktreeSetup.requireTrusted(projects) : []
    let paths = projects
    if (plan.worktree) {
      if (!plan.worktrees) {
        const { branch } = plan
        const prepare = async () => {
          const primary = projects[0]
          const commit = branch && primary ? (await resolveStart(primary, branch, null, Date.now())).commit : undefined
          if (!this.worktreesRoot) throw new Rejection('missing-repo')
          return prepareConversationWorktrees(id, projects, await this.worktreesRoot.forId(id), commit)
        }
        const worktrees = await (this.gitPreparation ? this.gitPreparation(projects, prepare, { requireIdle: false }) : prepare())
        plan = { ...plan, worktrees: worktrees.map(({ topLevel, dir }) => ({ topLevel, dir })) }
        this.store.setWorkspacePreparation(id, plan)
      }
      paths = await Promise.all((plan.worktrees ?? []).map(({ dir }) => realpath(dir)))
      if (!paths.length) throw new Rejection('missing-repo')
    } else if (plan.branch) {
      const primary = projects[0]
      if (!primary) throw new Rejection('missing-repo')
      const branch = plan.branch
      const prepare = () => switchProjectBranch(primary, branch)
      await (this.gitPreparation ? this.gitPreparation(projects, prepare, { requireIdle: true, exceptConversationId: id, switchTo: branch }) : prepare())
    }
    const workspace = paths[0] ?? path.join(this.sessionsRoot, id, 'workspace')
    if (!paths.length) await mkdir(workspace, { recursive: true, mode: 0o700 })
    // What it reads beside them stays, set as it was made.
    this.store.moveWorkspace(id, workspace, paths, this.get(id).referencePaths ?? [])
    if (paths[0]) this.store.setProjectGroup(id, await projectGroupPath(paths[0]) ?? null)
    for (const project of paths) {
      const head = await folderHead(project)
      if (head) this.store.setProjectStart(id, project, head)
    }
    this.changed(this.get(id))
    if (setups.length && this.worktreeSetup) await this.worktreeSetup.setUp(id, plan.worktrees ?? [], setups)
    this.store.setWorkspacePreparation(id, null)
  }

  private async start(id: string, agent: AgentKind, note: string, handoff: boolean, launch: StageLaunch = {}): Promise<Conversation> {
    // A report is of the latest start: one refused before its launch leaves none.
    this.startReports.clear(id)
    this.squadGuard?.(this.get(id), launch.byUser ?? false)
    if (this.configurationChanges.has(id) && !launch.providerSwitch) throw new Rejection('chat-busy')
    if (this.launching.has(id) || this.retiring.has(id)) throw new Rejection('conversation-running')
    // Its agent waits for the issue, which only beginInvestigation hands over.
    if (!launch.brief && this.preparingOf(this.store.get(id)!)) throw new Rejection('conversation-preparing', 'the issue is still being fetched')
    // Picked and its slot taken in one go, so two launches cannot count on the same idle chat.
    const room = this.room(agent)
    if (!room) throw new Rejection('agent-capacity', 'Agent 运行数量已达到上限，请等待其他会话结束，或预约稍后执行')
    let finish = () => {}
    const finished = new Promise<void>((resolve) => { finish = resolve })
    this.launching.set(id, { agent, opening: null, finished })
    try {
      this.changed(this.get(id))
      if (room.evict.length) await this.evict(room.evict, agent)
      if (this.store.pendingLaunch(id)) {
        const listedAt = Date.now()
        await this.recoverPendingLaunch(id, (await this.daemon.request('list', {})).sessions, listedAt, true)
        if (this.store.pendingLaunch(id)) throw new Rejection('chat-stop-timeout', '尚未确认智能体已停止，请重试')
      }
      // A start on a new route may not begin over the home whose gateway still serves the old one.
      const decision = this.routeFor(this.get(id), agent, launch.rerouted)
      if (decision.kind === 'unavailable') throw new Rejection('model-provider-unavailable', decision.message)
      // A provider switch has already released the old route before it changed the provider, so there it is not asked twice.
      const released = launch.providerSwitch === true ? [] : this.stagesToRelease(id, agent, decision.kind === 'provider' ? decision.route : null)
      for (const stage of released) {
        if (!(await this.releaseLaunchHome(stage.agent, id, stage, 'route'))) {
          throw new Rejection('provider-route-busy', '上一个服务商的网关还没退出，请稍后再试')
        }
      }
      launch.beforeStart?.()
      await this.prepareWorkspace(id, agent, launch.skipProjectSetup ?? false)
      const current = this.followingHome(this.get(id), agent)
      await this.gitGuard?.(current.projectPaths)
      this.changed(current)
      if (current.sessionId) throw new Rejection('conversation-running')
      if (launch.fork) return { ...await this.startFork(current, agent, launch.fork), starting: false }
      try {
        return await this.startStage(current, agent, note, handoff, launch, null)
      } catch (error) {
        // The session it resumed has gone (Cursor keeps one only once a turn got somewhere): it
        // starts afresh from a handoff instead.
        const lost = this.store.latestStage(id, agent)?.providerSessionId
        if (!(error instanceof Rejection && error.reason === 'chat-session-lost') || !lost || this.store.pendingLaunch(id)) throw error
        return await this.startStage(current, agent, note, handoff, launch, lost)
      }
    } finally {
      this.launching.delete(id)
      finish()
      const current = this.store.get(id)
      if (current) this.changed(current)
      this.capacityReleased?.()
    }
  }

  // A saved agent's home conversation lives on while the agent is edited, so each start of its
  // process takes the agent as it is saved now, where any other conversation keeps the agent it
  // started with: its instructions, skills, MCP servers and whom it may call. A mode the user has
  // since held it to takes effect too, and the conversation goes by the agent's new name where it
  // went by the old. Not once the agent is archived, answers chat platforms alone, runs on another
  // agent or reads where it developed (homeFollows): the conversation then goes on as it was, and
  // is no longer the agent's home (AgentProfileService.openHome).
  //
  // A session taken up again need not take the instructions its process is started with: Claude
  // Code goes on with the system prompt the session first had (2.1.310, tried). So where the
  // conversation has a session to go on with and the agent's name or instructions changed, its
  // next message says them (homeUpdates, sendNow). An agent whose session takes no instructions
  // newer than it began with, and refuses such a message (renewForInstructions), goes on in a new
  // session from a handoff instead (renewedHomes, startStage), which its next message names
  // (renewalHandoffs, sendNow): one turn, not one for the handoff and another for the message.
  private readonly homeUpdates = new Map<string, { name: string; instructions?: string | null; role?: string | null }>()
  private readonly renewedHomes = new Set<string>()
  private readonly renewalHandoffs = new Map<string, (text: string) => string>()
  private followingHome(conversation: Conversation, agent: AgentKind): Conversation {
    const kept = conversation.profile
    const saved = kept ? this.profileFor?.(kept.id) : null
    if (!kept || !saved || agent !== conversation.agent || !isHome(conversation, saved)) return conversation
    if (JSON.stringify(saved) === JSON.stringify(kept)) return conversation
    this.store.setProfile(conversation.id, saved)
    // Coming to coordinate, or no longer, is said as the instructions are: only its instructions hold
    // it to coordinating, so the home goes on as it is.
    const role = coordinates(saved) !== coordinates(kept) ? this.coordination(this.get(conversation.id), agent) ?? NOT_COORDINATING : undefined
    const told = role !== undefined || saved.name !== kept.name || (saved.instructions ?? '').trim() !== (kept.instructions ?? '').trim()
    if (told && this.store.stages(conversation.id).some((stage) => stage.providerSessionId)) {
      if (adapterOf(agent).session.renewForInstructions) this.renewedHomes.add(conversation.id)
      else this.homeUpdates.set(conversation.id, { name: saved.name, instructions: saved.instructions, role })
    }
    if (saved.name !== kept.name && conversation.title === kept.name) this.store.update(conversation.id, { title: saved.name, titleLocked: true })
    const held = agentMode(saved) !== agentMode(kept) ? heldMode(saved, adapterOf(agent).permissionModes) : null
    if (held) this.store.setChatOptions(conversation.id, { permissionMode: held, ...(held === 'bypass' ? { allowBypass: true } : {}) })
    return this.get(conversation.id)
  }

  // lost: the provider session that turned out not to be there to resume.
  private async startStage(current: Conversation, agent: AgentKind, note: string, handoff: boolean, launch: StageLaunch, lost: string | null): Promise<Conversation> {
    const { id } = current
    // Launch with the profile, then save it once the new stage can take a message.
    if (launch.profile) current = { ...current, profile: launch.profile, parentConversationId: null, agentCallId: null }
    const decision = this.routeFor(current, agent, launch.rerouted)
    if (decision.kind === 'unavailable') throw new Rejection('model-provider-unavailable', decision.message)
    const route = decision.kind === 'provider' ? decision.route : null
    const latest = this.store.latestStage(id, agent)
    const previous = launch.fresh ? null : latest
    const isolatedHistory = latest ? Boolean(latest.isolatedHistory) : this.newIsolatedHistory(current, agent)
    // A session named before launch may never have been saved, one bound to its folder is left
    // behind by a move, and one opened on another route would reach another account: in each case
    // the agent starts afresh from a handoff.
    const adapter = adapterOf(agent)
    const { session } = adapter
    const prevBackend = previous ? (previous.backend ?? agentDescriptor(agent).legacyBackend ?? null) : null
    // Global runtime preference applies to new conversations (and fresh stages); an existing
    // conversation stays on its previous stage's backend unless an explicit override is passed.
    const backend = launch.backend !== undefined
      ? launch.backend
      : (sameRoute(previous?.route, route) ? prevBackend : null) ?? ((await adapter.resolveBackend?.(decision.kind === 'provider')) ?? null)
    const nextBackend = backend ?? agentDescriptor(agent).legacyBackend ?? null
    const accountChoice = launch.account !== undefined
      ? (launch.account && this.accounts?.exists(agent, launch.account) ? launch.account : undefined)
      : this.keptAccount(current.id, agent)
    const account = route ? null : await this.accounts?.launch(agent, accountChoice) ?? null
    const sameBackend = !previous || prevBackend === nextBackend
    const sameAccount = !previous || (!(isolatedHistory && agentDescriptor(agent).capabilities.isolatedHistory === 'account') && !adapter.accountScopedSessions?.(nextBackend)) || (previous.account ?? null) === (account?.id ?? null)
    const movedWorkspace = previous?.workspacePath != null && previous.workspacePath !== current.workspacePath
    const renewed = this.renewedHomes.has(id)
    const resumable = session.nativeResume !== false && !renewed && !movedWorkspace && !(launch.moved && session.folderBound) && (lost === null || previous?.providerSessionId !== lost) && sameRoute(previous?.route, route) && sameBackend && sameAccount
    const saved = resumable && previous?.providerSessionId && (!session.preassignedId || this.store.hasProviderMessages(id, previous.providerSessionId))
      ? previous.providerSessionId : null
    const providerSessionId = saved ?? (session.preassignedId ? randomUUID() : null)
    const missingNativeSession = previous !== null && saved === null
    const messages = withoutUnanswered(missingNativeSession ? this.store.messages(id) :
      handoff ? this.store.messages(id, previous?.receivedSequence ?? 0) : [], this.store.stages(id), lost)
    if (previous !== null && !sameBackend && !handoff && messages.length > 0) {
      const backendNote = '对话已切换运行后端，将通过摘要交接继续。'
      note = note ? `${backendNote}\n\n${note}` : backendNote
    }
    const needsHandoff = handoff || (missingNativeSession && messages.length > 0)
    // A renewal alone hands over with the next message; one with a turn of its own to start says why there.
    const renewalWaits = renewed && needsHandoff && !handoff && !launch.opening && !launch.brief
    if (renewed && needsHandoff && !renewalWaits) note = note ? `${RENEWED_HOME_NOTE}\n\n${note}` : RENEWED_HOME_NOTE
    // A leader without native resume (e.g. Gemini) wakes for a result or a user message.
    // Sending the handoff as a separate turn would leave it busy when that message arrives.
    const leaderWaits = needsHandoff && !handoff && !launch.opening && !launch.deferOpening && current.readOnlyByInstruction && this.squadLeader?.(current)
    const stageId = randomUUID()
    let handoffPath: string | null = null
    this.openedInHandoff.delete(id)
    if (needsHandoff && launch.opening) {
      note = note ? `${note}\n\n${launch.opening.text}` : launch.opening.text
      this.openedInHandoff.add(id)
    }
    if (needsHandoff) {
      const directory = path.join(this.sessionsRoot, id, 'handoffs')
      await mkdir(directory, { recursive: true, mode: 0o700 })
      handoffPath = path.join(directory, `${leaderWaits ? stageId : randomUUID()}.md`)
      const workspaceNote = movedWorkspace ? `这条会话的项目目录已更改，请在当前项目目录继续工作。旧文件仍在原工作目录：${previous.workspacePath}` : ''
      await writeFile(handoffPath, buildHandoff(current, messages, [workspaceNote, note].filter(Boolean).join('\n\n'), current.agent, agent), { mode: 0o600 })
    }
    if (launch.brief) handoffPath = launch.brief
    if (renewalWaits && handoffPath) this.renewalHandoffs.set(id, renewedHomeMessage.bind(null, handoffPath))
    const stage = this.store.startStage(id, agent, providerSessionId, this.store.maxSequence(id), stageId, launch.planOnly ?? false, route, account?.id ?? null, backend, null, isolatedHistory)
    if (saved) await this.importHooks?.before(id, agent, saved)
    const provider = decision.kind === 'provider' ? providerLaunch(decision.route, decision.apiKey) : undefined
    const transfer = handoffPath === null || renewalWaits ? null : { path: handoffPath, note, references: launch.references, images: launch.images, ref: launch.ref, deferred: launch.deferOpening || leaderWaits }
    const started = await this.startChat(current, stage, saved !== null, transfer, launch.readable ?? [], null, provider, account, launch.beforeStart)
    if (leaderWaits && transfer) this.renewalHandoffs.set(id, handoffMessage.bind(null, transfer.path))
    if (transfer?.deferred && launch.opening) {
      this.deferredOpenings.set(id, { text: handoffMessage(transfer.path, note), imageIds: [...launch.opening.imageIds], handoffPath: transfer.path })
    }
    if (launch.profile) this.store.setProfile(id, launch.profile)
    if (renewed) this.renewedHomes.delete(id)
    return { ...started, ...(launch.profile ? { profile: launch.profile, parentConversationId: null, agentCallId: null } : {}), starting: false }
  }

  private newIsolatedHistory(current: Conversation, agent: AgentKind): boolean {
    return Boolean(this.isolatedHistory[agent] && !isLocked(current) && agentDescriptor(agent).capabilities.isolatedHistory)
  }

  private forkMode(agent: AgentKind, fork: ForkPoint, decision: RouteDecision, isolatedHistory: boolean, account: string | null): 'whole' | 'at' | null {
    if (fork.isolatedHistory !== isolatedHistory || (isolatedHistory && agentDescriptor(agent).capabilities.isolatedHistory === 'account' && fork.account !== account)) return null
    return forkTakeover(agent, fork, decision)
  }

  // The first stage of a fork: the source's session taken over through the fork point, where the
  // agent can (Claude's session from the same folder, Codex's thread), or whole where the point is
  // its latest turn and it forks only whole (OpenCode); else a fresh start. The chat it continues
  // is already copied, so no handoff file is written.
  private async startFork(current: Conversation, agent: AgentKind, fork: ForkPoint): Promise<Conversation> {
    const adapter = adapterOf(agent)
    const { session } = adapter
    const decision = this.routeFor(current, agent)
    if (decision.kind === 'unavailable') throw new Rejection('model-provider-unavailable', decision.message)
    const route = decision.kind === 'provider' ? decision.route : null
    const backend = (await adapter.resolveBackend?.(decision.kind === 'provider')) ?? null
    const account = route ? null : await this.accounts?.launch(agent, this.keptAccount(current.id, agent)) ?? null
    const isolatedHistory = fork.isolatedHistory || Boolean(fork.newConversation && this.newIsolatedHistory(current, agent))
    const takeover = this.forkMode(agent, fork, decision, isolatedHistory, account?.id ?? null)
    const whole = takeover === 'whole'
    const native = takeover !== null
    const providerSessionId = native ? fork.providerSessionId : session.preassignedId ? randomUUID() : null
    // Without a session to fork, the copied chat reaches the agent the way a handoff does.
    let handoffPath: string | null = null
    const messages = native ? [] : this.store.messages(current.id)
    if (messages.length > 0) {
      const directory = path.join(this.sessionsRoot, current.id, 'handoffs')
      await mkdir(directory, { recursive: true, mode: 0o700 })
      handoffPath = path.join(directory, `${randomUUID()}.md`)
      await writeFile(handoffPath, buildHandoff(current, messages, '', agent, agent), { mode: 0o600 })
    }
    const stage = this.store.startStage(current.id, agent, providerSessionId, this.store.maxSequence(current.id), randomUUID(), false, route, account?.id ?? null, backend, null, isolatedHistory)
    const provider = decision.kind === 'provider' ? providerLaunch(decision.route, decision.apiKey) : undefined
    return this.startChat(current, stage, native, handoffPath === null ? null : { path: handoffPath, note: '' }, [], whole ? WHOLE_SESSION_FORK : native ? fork.at : null, provider, account)
  }

  // Runs the stage's agent over stdio, driven by the chat host, and waits until it can take a message.
  private async startChat(
    current: Conversation,
    stage: ConversationStage,
    resume: boolean,
    // The file a new agent reads first, and what the user added for it.
    handoff: { path: string; note: string; references?: ChatReference[]; images?: readonly ChatImage[]; ref?: string; deferred?: boolean } | null,
    readable: readonly string[],
    forkAt: string | null = null,
    // The model provider the stage runs on, with its key; the stage's route says which.
    provider?: ProviderLaunch,
    // The agent account it runs on otherwise; the stage's account says which.
    account?: AccountLaunch | null,
    beforeStart?: () => void,
    recoveryFailure?: Rejection
  ): Promise<Conversation> {
    const { id } = current
    const { agent } = stage
    // Locked down for a chat platform's asker it starts so or not at all: no vault, no skills, none
    // of the user's MCP servers, and only an agent that says it can.
    const locked = isLocked(current) ? this.channelTools : null
    if (isLocked(current) && (!locked || !agentDescriptor(agent).capabilities.lockdown)) {
      this.store.deleteStage(stage.id)
      throw new Rejection('agent-no-lockdown', `${agentDescriptor(agent).label} cannot answer from a chat platform`)
    }
    // Platform coding rules are prepared first and frozen per stage; failures never block launch.
    if (!locked) {
      const fixedChars = this.roleInstructions(current, agent, null, null).length
      const hasMemory = Boolean(this.agentMemory && current.profile && !current.discussionId)
      // The stage whose session this one goes on with: the last that ran it, or for a fork that
      // takes the source's session over, the copy of the stage it was cut at.
      const earlier = resume ? this.store.stages(id).filter((each) => each.id !== stage.id) : []
      const resumed = resume ? (earlier.findLast((each) => each.providerSessionId !== null && each.providerSessionId === stage.providerSessionId) ?? (forkAt ? earlier.at(-1) : undefined))?.id ?? null : undefined
      await this.codingRules?.prepareForStage(current, stage, fixedChars, hasMemory, resumed).catch((error: unknown) => {
        console.warn('[antumi-core] coding rules preparation failed', { conversationId: id, stageId: stage.id, error: error instanceof Error ? error.message : String(error) })
        this.wire?.record(id, stage.id, [{ dir: 'note', text: JSON.stringify({ event: 'coding-rules-unavailable', error: error instanceof Error ? error.message : String(error) }) }])
      })
    }
    // What its agent noted down in earlier runs, read before anything is built: the launch and the
    // chat stage then say the same. Never for a chat platform's asker. Short of room after the
    // profile's own instructions, entries are left out; a memory that cannot be read keeps no agent
    // from starting.
    if (!locked) await this.agentMemory?.prepare(id, { providerSessionId: stage.providerSessionId, resume }, MAX_INSTRUCTION_CHARS - this.roleInstructions(current, agent, null, stage.id).length - 2, Boolean(this.mcp) && !current.discussionId && agentDescriptor(agent).capabilities.antumiMcp !== false, current).catch((error: unknown) => {
      this.wire?.record(id, stage.id, [{ dir: 'note', text: JSON.stringify({ event: 'agent-memory-unavailable', error: error instanceof Error ? error.message : String(error) }) }])
    })
    const knowledgeBase = locked ? undefined : await this.stageKnowledgeBase(current, stage)
    const skills = locked ? null : await this.skillsFor?.(agent, current.profile?.skills).catch((error: unknown) => {
      this.wire?.record(id, stage.id, [{ dir: 'note', text: JSON.stringify({ event: 'skills-unavailable', error: error instanceof Error ? error.message : String(error) }) }])
      return null
    }) ?? null
    let userMcp: AgentMcpServer[] = []
    try {
      userMcp = locked ? [] : this.userMcpFor?.(agent, Boolean(current.discussionId || workspaceReadOnlyFor(current) || stage.planOnly), current.profile?.mcpServers) ?? []
    } catch (error) {
      this.wire?.record(id, stage.id, [{ dir: 'note', text: JSON.stringify({ event: 'user-mcp-unavailable', error: error instanceof Error ? error.message : String(error) }) }])
    }
    // Opened for a chat platform's asker, it keeps the platform's tools its channel gives (and
    // collecting tasks), on a server of their own beside Antumi's full one.
    const platformTools = current.channel && !locked && this.channelTools?.tools(id).length ? this.channelTools : null
    if (platformTools) userMcp = [...userMcp, { name: CHANNEL_MCP_SERVER_NAME, type: 'stdio', ...platformTools.mcp(id) }]
    const previousMode = this.store.chatOptions(id).permissionMode
    const retiredMode = Object.entries(agentDescriptor(agent).legacyPermissionModes ?? {}).find(([mode, replacement]) => mode === previousMode && replacement === null)
    // Only a fresh, provably complete catalog is evidence that a configured model was removed.
    const configuredDefault = !stage.route && !this.store.chatOptions(id)[agent]?.model ? this.agentDefaultModels[agent] : undefined
    const configuredModel = configuredDefault?.model
    const catalog = configuredModel ? await this.chatCatalog(agent, undefined, false, stage.account ?? undefined).catch(() => null) : null
    const effectiveDefault = configuredDefault && (!isAuthoritativeCatalog(catalog) || catalog!.models.some((model) => model.id === configuredModel)) ? configuredDefault : null
    const { options } = this.chatStage(current, stage, forkAt, knowledgeBase, userMcp, skills, effectiveDefault)
    const { launch } = adapterOf(agent)
    const recovery = locked ? undefined : launch?.recovery
    const agentStage = this.agentStage(id, stage)
    const pastedText = this.attachments.pastedTextDir(id)
    const referencePaths = [...current.referencePaths ?? [], ...(current.discussionId ? [pastedText] : [])]
    const nativeMemory = this.withoutNativeMemory(current) ? { nativeMemory: 'off' as const } : {}
    const agentLaunch: AgentLaunch = locked ? {
      ...(stage.backend ? { backend: stage.backend } : {}),
      instructions: channelPrompt(current.profile, locked.instructions?.(id), !current.channel || channelPlatform(current.channel.platform).features.tasks !== false),
      providerSessionId: stage.providerSessionId,
      resume,
      handoffPath: null,
      cwd: options.cwd,
      extraProjects: [],
      preferred: { model: options.preferred?.model, effort: options.preferred?.effort },
      mcp: options.mcp,
      todos: false,
      lockdown: { tools: locked.tools(id) },
      ...nativeMemory,
      ...(provider ? { provider } : {}),
      ...(account?.env ? { account: { id: account.id, env: account.env } } : {})
    } : {
      ...(stage.backend ? { backend: stage.backend } : {}),
      instructions: this.roleInstructions(current, agent, undefined, stage.id),
      providerSessionId: stage.providerSessionId,
      resume,
      handoffPath: handoff?.path ?? null,
      cwd: options.cwd,
      extraProjects: options.extraDirs,
      preferred: options.preferred,
      allowBypass: options.allowBypass,
      planOnly: options.planOnly ? { dirs: [options.cwd, ...options.extraDirs] } : undefined,
      readOnly: options.readOnly ? { dirs: [options.cwd, ...options.extraDirs] } : undefined,
      // What the user pasted as files into this conversation, which the agent reads without asking.
      readable: [...readable, `${pastedText}/**`, ...(isHelper(current) ? [this.helperContextPath(id)] : [])],
      ...(referencePaths.length ? { references: referencePaths } : {}),
      forkAt,
      // As its adapter starts it, for an agent that takes it on its command (OpenCode's config).
      ...(this.mcp ? { mcp: launch ? launch.mcp(this.mcp(id), agentStage) : this.mcp(id) } : {}),
      ...(userMcp.length ? { userMcp } : {}),
      ...(this.userBrowser === undefined ? {} : { userBrowser: this.userBrowser }),
      ...(!current.channel && this.claudeAutoCompactWindow !== null ? { claudeAutoCompactWindow: this.claudeAutoCompactWindow } : {}),
      todos: this.userTodos && !current.discussionId && !current.parentConversationId,
      // Delegated sub-conversations still show their own step progress, while group panelists only chat.
      stepProgress: !current.discussionId,
      ...(stage.isolatedHistory ? { isolatedHistory: true } : {}),
      ...(knowledgeBase ? { knowledgeBase } : {}),
      ...(skills ? { skills } : {}),
      ...nativeMemory,
      ...(provider ? { provider } : {}),
      ...(account?.env ? { account: { id: account.id, env: account.env } } : {})
    }
    const command = adapterOf(agent).command(agentLaunch)
    const launched: StageRef = { sessionsRoot: this.sessionsRoot, conversationId: id, stageId: stage.id }
    // How far the launch got, for the report should it fail.
    const attempt: StartAttempt = { command, env: null, unsetEnv: [], spawnedAt: null, preferred: options.preferred, backend: stage.backend ?? null }
    let sessionId: string
    this.preparing.add(stage.id)
    try {
      if (!locked && this.mcp) await this.previewDirectory(id)
      // The daemon outlives core, so it keeps the PATH of its own start, while the CLI was found
      // on core's: a script's `#!/usr/bin/env node` would look its interpreter up on the former.
      // Not on Windows, which has no shebang and whose Path a PATH beside it would only shadow.
      const corePath: Record<string, string> = process.platform !== 'win32' && process.env.PATH ? { PATH: process.env.PATH } : {}
      let env: Record<string, string> = { ...corePath, ...command.env }
      let unsetEnv = [...(command.unsetEnv ?? [])]
      if (launch) {
        const prepared = recovery && recoveryFailure
          ? await recovery.prepare(agentStage, agentLaunch, recoveryFailure)
          : await launch.prepare(agentStage, options.mcp, agentLaunch)
        if (prepared.command) command.command = prepared.command
        command.args = [...prepared.leadingArgs ?? [], ...command.args, ...prepared.args ?? []]
        if (prepared.env) env = { ...env, ...prepared.env }
        if (prepared.unsetEnv?.length) unsetEnv = [...new Set([...unsetEnv, ...prepared.unsetEnv])]
      }
      await refreshActiveAgentProxy()
      const proxy = applyActiveAgentProxy(agent, env, unsetEnv, Boolean(locked))
      env = proxy.env
      unsetEnv = proxy.unsetEnv
      attempt.env = env
      attempt.unsetEnv = unsetEnv
      this.wire?.record(id, stage.id, [{ dir: 'spawn', text: JSON.stringify({ command: command.command, args: command.args, cwd: current.workspacePath }) }])
      if (unsetEnv.length && !(await this.daemon.request('info', {})).features?.includes('unset-env')) {
        ({ env, unsetEnv } = blankProxyUnset({ env, unsetEnv }))
        if (unsetEnv.length) throw new Rejection('daemon-outdated', '当前运行的 Antumi 后台版本过旧，无法安全隔离环境变量，请重启后台后重试')
      }
      // Locked down, it gets none of the daemon's own environment either (the user's keys and tokens).
      const spawned = await agentCliAccess.use(agent, () => {
        // A key rotation that could not stop this start's process yet refuses it here, where nothing has spawned
        // on the key it has already resolved, rather than leaving it to come up on that key.
        const refused = this.launching.get(id)?.cancel
        if (refused) throw refused
        beforeStart?.()
        this.store.markLaunchPending(stage.id, Date.now())
        attempt.spawnedAt = Date.now()
        return this.daemon.request(locked ? 'spawnPipeClean' : 'spawnPipe', { agent, command: command.command, args: command.args, cwd: current.workspacePath, env: { ...env, [PROCESS_OWNER_ENV]: processOwner({ kind: 'conversation', id, stageId: stage.id }) }, ...(unsetEnv.length ? { unsetEnv } : {}) })
      })
      sessionId = spawned.sessionId
      this.launches.set(sessionId, { ...launched, at: Date.now() })
      this.preparing.delete(stage.id)
      // A rotation that landed while this was spawning: the process exists now, so it is stopped on the
      // key it came up with, and the start refuses rather than opening on it.
      const refused = this.launching.get(id)?.cancel
      if (refused) {
        await this.daemon.request('kill', { sessionId, force: true }).catch(() => {})
        throw refused
      }
    } catch (error) {
      this.recordStartFailure(id, agent, error, attempt, null)
      // What the launch wrote goes, unless the daemon may have started the process all the same
      // (its answer lost with the connection): then the sweep after reconnecting weighs it.
      if (!(error instanceof Rejection && error.reason === 'daemon-unavailable') || !this.store.pendingLaunch(id)) {
        this.store.deleteStage(stage.id)
        await removeLaunch(launched).catch((failure: unknown) => this.launchStuck(launched, failure))
      }
      this.preparing.delete(stage.id)
      throw error instanceof Rejection && error.reason === 'unknown-method'
        ? new Rejection('daemon-outdated', 'the running daemon predates chat mode; restart it')
        : error
    }
    const pending = this.launching.get(id)
    const opening: OpeningChat = { sessionId, stop: null, abort: new AbortController() }
    let retry: Rejection | undefined
    let checkingReady = false
    try {
      this.store.attachStage(stage.id, sessionId)
      this.changed(this.store.update(id, { agent, sessionId }))
      if (launch) {
        this.wire?.record(id, stage.id, [{
          dir: 'note',
          text: JSON.stringify({ event: `${agent}-lifecycle`, phase: 'process-spawned', sessionId })
        }])
      }
      const opened = this.chatStage(current, stage, forkAt, knowledgeBase, userMcp, skills, effectiveDefault)
      if (pending) pending.opening = opening
      try {
        await this.chats.open(opened, sessionId, 0, true)
        checkingReady = true
        await launch?.ready(agentStage, opening.abort.signal)
        checkingReady = false
      } finally {
        // Authentication can finish just as stop arrives. Honour a confirmed stop before any
        // handoff or first message, and keep the launch reserved until its cleanup is done.
        if (opening.stop && await opening.stop.then(() => true, () => false)) {
          throw new Rejection('chat-start-cancelled', '智能体启动已取消')
        }
      }
      if (pending) pending.opening = null
      const retired = this.rememberedOnProvider(this.store.chatOptions(id)[agent], opened.options.providerModels, adapterOf(agent))
      if (retired.dropped) this.chats.updateNotice(opened, { dir: 'note', at: Date.now(), level: 'info', id: `provider-model:${stage.id}`, text: `服务商不再提供上次用的模型 ${retired.dropped}，这次改用它的默认模型 ${retired.instead ?? ''}`.trim() })
      if (retiredMode) this.chats.updateNotice(opened, { dir: 'note', at: Date.now(), level: 'warning',
        text: '旧的「自动」权限已停用。当前使用 workspace-write，请在权限菜单确认或重新选择。' })
      if (recoveryFailure && recovery) this.chats.updateNotice(opened, { dir: 'note', at: Date.now(), level: 'info', text: recovery.notice })
      this.store.markLaunchPending(stage.id, null)
      if (handoff && !handoff.deferred) {
        const message = handoffMessage(handoff.path, handoff.note)
        await this.chats.send(id, message, handoff.images ?? [], false, false, handoff.ref, chatReferencesFor(handoff.note, message, handoff.references))
      }
    } catch (error) {
      // Taken now: the stage is torn down below.
      const snapshot = this.chats.startSnapshot(error, sessionId)
      if (current.autoInvestigationId && handoff?.ref && this.sourceDeliveryReceipt(id, handoff.ref, 'uncertain')) throw error
      const retryFailure = checkingReady && !recoveryFailure && recovery && error instanceof Rejection && error.reason === recovery.reason ? error : undefined
      try {
        this.store.markLaunchPending(stage.id, Date.now())
      } finally {
        this.chats.forget(sessionId, stage.id)
        // The daemon acknowledges a kill before the process exits. Wait for the exit before starting a replacement.
        if (retryFailure) await this.stopAgent(sessionId).catch((failure: unknown) => this.failedLaunchRecovery(id, failure))
        await this.stopFailedLaunch(stage, sessionId).catch((failure: unknown) => this.failedLaunchRecovery(id, failure))
      }
      if (opening.stop && await opening.stop.then(() => true, () => false)) throw new Rejection('chat-start-cancelled', '智能体启动已取消')
      this.recordStartFailure(id, agent, error, attempt, snapshot)
      if (!retryFailure || this.store.stage(stage.id) || this.store.pendingLaunch(id) || this.store.get(id)?.sessionId) throw error
      retry = retryFailure
    } finally {
      if (pending) pending.opening = null
    }
    if (retry) {
      const replacement = this.store.startStage(id, agent, stage.providerSessionId, stage.receivedSequence, randomUUID(), stage.planOnly, stage.route, stage.account, stage.backend, stage.workspacePath, stage.isolatedHistory)
      return this.startChat(current, replacement, resume, handoff, readable, forkAt, provider, account, beforeStart, retry)
    }
    // Only move queued messages after startup can no longer delete the new stage on rollback.
    const previous = this.store.stages(id).filter((candidate) => candidate.id !== stage.id).at(-1)
    if (previous) this.chats.restoreQueue(id, this.chatStage(current, previous))
    this.startReports.clear(id)
    // Announced again now that the agent can take a message: clients learn it is idle.
    return this.changed(this.store.touch(id))
  }

  private recordStartFailure(id: string, agent: AgentKind, error: unknown, attempt: StartAttempt, snapshot: ChatStartSnapshot | null): void {
    if (error instanceof Rejection && error.reason === 'chat-start-cancelled') return
    this.startReports.record(id, {
      at: Date.now(),
      version: packageJson.version,
      agent,
      label: agentDescriptor(agent).label,
      backend: attempt.backend,
      cli: this.agentCli?.(agent) ?? null,
      preferred: attempt.preferred,
      reason: error instanceof Rejection ? error.reason : 'internal',
      message: error instanceof Error ? error.message : String(error),
      spawnedAt: attempt.spawnedAt,
      command: attempt.command,
      env: attempt.env && { ...attempt.env, [PROCESS_OWNER_ENV]: '' },
      unsetEnv: attempt.unsetEnv,
      snapshot
    })
  }

  private async stopFailedLaunch(stage: ConversationStage, sessionId: string): Promise<void> {
    // Recording the session ID can fail after spawn. Only an ended stage proves its exit locally.
    if (this.store.stage(stage.id)?.endedAt == null) {
      await this.daemon.request('kill', { sessionId, force: true }).catch(() => {})
      try {
        if (!(await this.daemon.request('attach', { sessionId })).exited) return
      } catch (error) {
        if (error instanceof Rejection && error.reason === 'session-not-found') this.discardFailedLaunch(stage, sessionId)
        return
      }
    }
    await this.releaseFailedLaunch(stage, sessionId)
  }

  private releaseFailedLaunch(stage: ConversationStage, sessionId: string): Promise<void> {
    const releasing = this.pendingLaunchReleases.get(stage.id)
    if (releasing) return releasing
    const release = Promise.resolve().then(async () => {
      const pending = this.store.pendingLaunch(stage.conversationId)?.stage
      if (pending?.id !== stage.id) return
      // An exit and a release reply can arrive on different connections.
      if (!pending.sessionId) this.store.attachStage(stage.id, sessionId)
      try {
        await this.daemon.request('release', { sessionId })
      } catch (error) {
        if (!(error instanceof Rejection && error.reason === 'session-not-found')) throw error
      }
      this.discardFailedLaunch(stage, sessionId)
    }).finally(() => this.pendingLaunchReleases.delete(stage.id))
    this.pendingLaunchReleases.set(stage.id, release)
    return release
  }

  private failedLaunchRecovery(id: string, error: unknown): void {
    console.error(`[antumi-core] recovering pending launch of ${id} failed`, error)
  }

  private discardFailedLaunch(stage: ConversationStage, sessionId = stage.sessionId): void {
    const id = stage.conversationId
    if (this.store.pendingLaunch(id)?.stage.id !== stage.id) return
    // If core stops between writes, the stage still identifies the process on restart.
    const conversation = sessionId && this.store.bySession(sessionId)?.id === id
      ? this.store.update(id, { sessionId: null }) : null
    this.store.deleteStage(stage.id)
    void rm(ChatLog.of(this.sessionsRoot, id, stage.id).file, { force: true }).catch((error: unknown) =>
      console.error(`[antumi-core] removing failed launch log ${stage.id} failed`, error))
    const ref = { sessionsRoot: this.sessionsRoot, conversationId: id, stageId: stage.id }
    if (!sessionId || !this.launches.has(sessionId)) {
      void removeLaunch(ref).catch((error: unknown) => this.launchStuck(ref, error))
    }
    if (!sessionId) return
    this.chats.forget(sessionId, stage.id)
    this.releaseLaunch(sessionId)
    if (conversation) this.changed(conversation)
    this.exitWaiters.get(sessionId)?.()
    this.capacityReleased?.()
  }

  private async recoverPendingLaunch(id: string, sessions: readonly SessionInfo[], listedAt: number, fresh = false): Promise<void> {
    const pending = this.store.pendingLaunch(id)
    if (!pending || (!fresh && pending.at >= listedAt)) return
    const recovering = this.pendingLaunchRecovery.get(pending.stage.id)
    if (recovering) return recovering
    const recovery = this.recoverLaunch(pending, sessions).finally(() => this.pendingLaunchRecovery.delete(pending.stage.id))
    this.pendingLaunchRecovery.set(pending.stage.id, recovery)
    return recovery
  }

  private async recoverLaunch(pending: { stage: ConversationStage; at: number }, sessions: readonly SessionInfo[]): Promise<void> {
    const { stage } = pending
    const releasing = this.pendingLaunchReleases.get(stage.id)
    if (releasing) return releasing
    const id = stage.conversationId
    const owner = processOwner({ kind: 'conversation', id, stageId: stage.id })
    const legacyOwner = processOwner({ kind: 'conversation', id })
    const sessionId = stage.sessionId ?? [...this.launches].find(([, launch]) => launch.stageId === stage.id)?.[0]
    const info = sessionId ? sessions.find((each) => each.sessionId === sessionId)
      : sessions.find((each) => each.owner === owner) ??
        // An old owner can identify a live unclaimed process, but cannot prove which stage exited.
        sessions.find((each) => !each.exited && each.owner === legacyOwner &&
          !this.store.stages(id).some((prior) => prior.sessionId === each.sessionId))
    if (!info) {
      this.discardFailedLaunch(stage, sessionId)
      return
    }
    if (info.exited) return this.releaseFailedLaunch(stage, info.sessionId)
    try {
      if (!stage.sessionId) this.store.attachStage(stage.id, info.sessionId)
      if (!this.store.bySession(info.sessionId)) this.changed(this.store.update(id, { agent: stage.agent, sessionId: info.sessionId }))
    } finally {
      this.launches.set(info.sessionId, { sessionsRoot: this.sessionsRoot, conversationId: id, stageId: stage.id, at: pending.at })
      if (!this.agentStops.has(info.sessionId)) await this.stopFailedLaunch(stage, info.sessionId)
    }
  }

  // A picture a tool returned in its bytes (an MCP screenshot), kept so the chat can show it after
  // the log has left the bytes out. One the store refuses (too large, not an image) stays a placeholder.
  private keepImage(data: string): ChatImage | null {
    try {
      const { id, width, height } = this.attachments.putSync(Buffer.from(data, 'base64'))
      return { id, width, height }
    } catch {
      return null
    }
  }

  // forkAt: only while the stage is being opened as a fork; a stage taken back later resumes the
  // session the fork made, which the stage then holds. knowledgeBase, userMcp and skills: only at
  // a start, as its process was given them; a stage taken back keeps what its process started with.
  // memory: the note its agent's saved notes make, by default the one its process was started with.
  private roleInstructions(
    conversation: Conversation,
    agent: AgentKind,
    memory: string | null = this.agentMemory?.given(conversation.id) ?? null,
    stageId: string | null = null
  ): string {
    const profile = conversation.profile
    // By the name its model sees them under, which for some agents is no longer the tool's own.
    const tool = (name: string) => adapterOf(agent).mcpToolName?.(name) ?? name
    // Platform rules come first (most static across turns/sessions for prompt cache stability).
    const rules = stageId ? this.codingRules?.given(conversation.id, stageId) ?? null : null
    const notes = [rules ?? '', profile ? `你是用户配置的智能体「${profile.name}」。\n${profile.instructions}` : '']
    const delegates = this.delegatesFrom(conversation)
    // Opened for a chat platform's asker (a locked one has channelPrompt instead): whom it answers there.
    if (conversation.channel && !isLocked(conversation)) {
      notes.push(openChannelNote(conversation.channel, this.channelTools?.instructions?.(conversation.id), this.channelTools?.tools(conversation.id).includes('task_create'), delegates))
    }
    // One of an agent that only reads, as its own: told so, as no mode holds it to reading.
    if (conversation.readOnlyByInstruction && conversation.profile?.capability === 'readOnly' && ownEntry(conversation)) notes.push(READ_ONLY_NOTE)
    const coordination = this.coordination(conversation, agent)
    if (coordination) notes.push(coordination)
    if (delegates) {
      notes.push(agentCallsNote(tool, this.agentMemory ? MEMORY_NOTE_TOOL : null))
      notes.push(callerQuestionsNote(tool))
      notes.push(teamCallsNote(tool))
      notes.push(handedOutNote(tool, this.handsOutTasks))
    }
    if (agentDescriptor(agent).capabilities.antumiMcp !== false && (conversation.agentCallId || (conversation.taskId && this.handedOutTask?.(conversation)))) notes.push(askCallerNote(tool))
    if (memory) notes.push(memory)
    return notes.filter(Boolean).join('\n\n')
  }

  private delegatesFrom(conversation: Conversation): boolean {
    return !this.automaticInvestigation?.owns(conversation.id) && Boolean(this.delegationAvailable?.(conversation.id)) && !conversation.parentConversationId && !conversation.discussionId && !conversation.squadRunId && (!conversation.routineId || this.delegatesUnattended(conversation)) && !isHelper(conversation)
  }

  // What a conversation of an agent that only coordinates is told of it; null for any other.
  private coordination(conversation: Conversation, agent: AgentKind): string | null {
    if (!coordinating(conversation)) return null
    const tool = (name: string) => adapterOf(agent).mcpToolName?.(name) ?? name
    return coordinatorNote(tool, { delegates: this.delegatesFrom(conversation), tasks: this.handsOutTasks })
  }

  // Whether a run of its agent nobody watches may delegate, as the user has the agent now (canDelegate).
  private delegatesUnattended(conversation: Conversation): boolean {
    const profile = conversation.profile ? this.profileFor?.(conversation.profile.id) : null
    return Boolean(profile && delegatesUnattended(profile))
  }

  // Running as an agent (a profile's, a squad's member or its leader, a chat platform's asker), it
  // starts without its CLI's own memory, which is the user's; a conversation of the user's own keeps it.
  private withoutNativeMemory(conversation: Conversation): boolean {
    return Boolean(isLocked(conversation) || conversation.profile || conversation.squadRunId || this.squadLeader?.(conversation))
  }

  private chatStage(conversation: Conversation, stage: ConversationStage, forkAt: string | null = null, knowledgeBase?: KnowledgeBase, userMcp: readonly AgentMcpServer[] = [], skills: { dir: string } | null = null, launchDefault?: AgentDefaultModel | null): ChatStage {
    const chosen = this.store.chatOptions(conversation.id)
    // Locked down for an asker: the channel it answers, whose tools and prompt it runs with.
    const locked = isLocked(conversation) ? conversation.channel : null
    const mcp = locked ? this.channelTools?.mcp(conversation.id) : this.mcp?.(conversation.id)
    let permissionMode = isHelper(conversation) && chosen.permissionMode && !helperAllowsMode(chosen.permissionMode) ? 'ask' : chosen.permissionMode
    const adapter = adapterOf(stage.agent)
    if (permissionMode) permissionMode = restorePermissionMode(stage.agent, permissionMode)
    const { fallbackMode, launch, providerModels } = adapter
    // A member read-only by its instructions runs as its caller does, bypass included.
    const fenced = hasReadOnlyFence(conversation)
    const protectedReferences = agentDescriptor(stage.agent).bypassWithReferences === false &&
      Boolean(conversation.discussionId || conversation.referencePaths?.length || knowledgeBase?.write === false)
    const allowBypass = !locked && !stage.planOnly && !fenced && !protectedReferences && (chosen.allowBypass ?? false)
    const permissionModes = adapter.permissionModesFor?.(stage.backend, Boolean(stage.route)) ?? adapter.permissionModes
    const descriptor = agentDescriptor(stage.agent)
    const nativeAuto = permissionMode === 'auto' && descriptor.runtimeAutoMode
    if ((permissionMode === agentBypassMode(stage.agent) || nativeAuto) &&
        (protectedReferences || (descriptor.bypassMode && !allowBypass))) {
      permissionMode = unattendedPermission(stage.agent, 'acceptEdits', permissionModes) ?? fallbackMode ?? 'ask'
    }
    const restartModes: readonly string[] = adapter.restartForModes?.(stage.backend) ?? []
    if (!allowBypass && permissionMode === 'bypass' && restartModes.includes('bypass')) permissionMode = fallbackMode ?? 'ask'
    if (fallbackMode && (!permissionMode || !permissionModes.includes(permissionMode))) permissionMode = fallbackMode
    const onProvider = stage.route ? providerModels?.({
      providerId: stage.route.providerId, models: stage.route.models, defaultModel: stage.route.defaultModel,
      endpoint: { wire: stage.route.wire, baseUrl: stage.route.baseUrl }
    }) ?? [] : undefined
    const defaultChoice = stage.route ? undefined : launchDefault === undefined ? this.agentDefaultModels[stage.agent] : launchDefault ?? undefined
    const picked = chosen[stage.agent]
    const stageChoice = picked?.model
      ? picked
      : defaultChoice
        ? { ...picked, model: defaultChoice.model, ...(picked?.effort ? { effort: picked.effort } : defaultChoice.effort ? { effort: defaultChoice.effort } : {}) }
        : picked
    const remembered = this.rememberedOnProvider(stageChoice, onProvider, adapter)
    // Auto only where the model on this route takes it (a run nobody watches chose it by the
    // agent's own catalog, not knowing the route): the next mode such a run would take instead.
    if (permissionMode === 'auto' && onProvider && !nativeAuto) {
      const offered = startModes(stage.agent, onProvider.find((each) => remembered.preferred.model ? each.id === remembered.preferred.model : each.isDefault), stage.backend, true)
      if (!offered.includes('auto')) permissionMode = unattendedPermission(stage.agent, 'acceptEdits', offered) ?? fallbackMode ?? 'ask'
    }
    const accountHome = !stage.route && stage.account ? this.accounts?.home?.(stage.agent, stage.account) : undefined
    return {
      conversationId: conversation.id,
      stageId: stage.id,
      agent: stage.agent,
      ended: stage.endedAt != null,
      cutAt: stage.rewoundAt ?? null,
      ...(accountHome ? { accountHome } : {}),
      ...(stage.route ? { route: { providerId: stage.route.providerId, baseUrl: stage.route.baseUrl } } : {}),
      options: {
        ...(stage.backend ? { backend: stage.backend } : {}),
        ...(locked ? { lockdown: true } : {}),
        ...(this.withoutNativeMemory(conversation) ? { nativeMemory: 'off' as const } : {}),
        // Replaying a finished stage never sends startup instructions.
        instructions: stage.endedAt != null ? undefined : locked ? channelPrompt(conversation.profile, this.channelTools?.instructions?.(conversation.id), channelPlatform(locked.platform).features.tasks !== false) : this.roleInstructions(conversation, stage.agent, undefined, stage.id),
        cwd: stage.workspacePath ?? conversation.workspacePath,
        ...(mcp ? { mcp: launch ? launch.mcp(mcp, this.agentStage(conversation.id, stage)) : mcp } : {}),
        extraDirs: [
          ...(stage.workspacePath && stage.workspacePath !== conversation.workspacePath ? [] : conversation.projectPaths.slice(1)),
          ...(!locked && this.mcp ? [this.previewRoot(conversation.id).path] : [])
        ],
        ...(conversation.referencePaths?.length ? { references: conversation.referencePaths } : {}),
        resume: stage.providerSessionId,
        fork: forkAt,
        // Both constraints survive a restart; coordination is not task planning.
        planOnly: Boolean(stage.planOnly),
        readOnly: !stage.planOnly && fenced,
        allowBypass,
        promptSuggestions: this.promptSuggestions,
        preferred: { permissionMode, ...remembered.preferred },
        keepImage: (data) => this.keepImage(data),
        todos: this.userTodos && !conversation.discussionId && !conversation.parentConversationId && !locked,
        ...(knowledgeBase ? { knowledgeBase } : {}),
        ...(userMcp.length ? { userMcp } : {}),
        ...(skills ? { skills } : {}),
        ...(onProvider ? { providerModels: onProvider } : {})
      }
    }
  }

  // The model and effort the conversation last ran with, as a stage on a provider can take them: one
  // the provider no longer serves is dropped, so the stage starts on its default model rather than
  // fail, and its effort goes too unless that model takes it. Never another provider's or the
  // agent's own account: the stage stays on its provider's models.
  private rememberedOnProvider(remembered: { model?: string; effort?: string; serviceTier?: string } | undefined, offered: readonly ChatModel[] | undefined, adapter?: AgentAdapter): { preferred: { model?: string; effort?: string; serviceTier?: string }; dropped: string | null; instead: string | null } {
    const preferred = remembered ?? {}
    if (!offered) return { preferred, dropped: null, instead: null }
    const selected = offered.find((model) => preferred.model ? model.id === preferred.model : model.isDefault)
    const serviceTier = keptServiceTier(selected, preferred.serviceTier)
    if (!preferred.model) return { preferred: { ...preferred, serviceTier }, dropped: null, instead: null }
    const matched = selected ?? adapter?.matchProviderModel?.(preferred.model, offered)
    if (matched) return { preferred: { ...preferred, model: matched.id, serviceTier }, dropped: null, instead: null }
    const fallback = offered.find((model) => model.isDefault) ?? offered[0]
    const effort = preferred.effort && fallback?.efforts.includes(preferred.effort) ? { effort: preferred.effort } : {}
    return { preferred: effort, dropped: preferred.model, instead: fallback ? fallback.label : null }
  }

  private agentStage(conversationId: string, stage: ConversationStage): AgentStage {
    return { sessionsRoot: this.sessionsRoot, conversationId, stageId: stage.id, planOnly: Boolean(stage.planOnly || workspaceReadOnlyFor(this.get(conversationId))) }
  }

  // Remembered for the conversation's next start once the stage took it: a model or effort here,
  // a permission mode when the stage reports it (see rememberMode). With no agent running, only
  // remembered, from what the last chat stage offered.
  // squadMember: a team member's mode, switched by the user for the rest of its run (SquadService.setMemberMode).
  async setOption(id: string, option: ChatOption, value: string, squadMember = false): Promise<void> {
    if (this.configurationChanges.has(id)) throw new Rejection('chat-busy')
    const conversation = this.get(id)
    const memberMode = squadMember && option === 'permissionMode' && Boolean(conversation.squadRunId)
    if ((conversation.squadRunId && !memberMode) || conversation.parentConversationId || readOnlyManaged(conversation)) throw new Rejection(conversation.profile ? 'profile-managed' : 'squad-managed', conversation.profile ? '本次运行沿用智能体配置' : '本次运行沿用团队配置')
    if (memberMode) {
      const stage = this.store.activeStage(id)
      const state = stage ? this.chats.items(this.chatStage(conversation, stage)).findLast((item) => item.kind === 'state') : undefined
      const adapter = adapterOf(conversation.agent)
      const allowed = state?.kind === 'state' && state.permissionModes.length ? state.permissionModes
        : adapter.permissionModesFor?.(stage?.backend, Boolean(stage?.route)) ?? adapter.permissionModes
      if (!allowed.includes(value)) throw new Rejection('chat-option-invalid', `${conversation.agent} offers no permission mode ${value}`)
    }
    if (isHelper(conversation) && option === 'permissionMode' && !helperAllowsMode(value)) throw new Rejection('chat-option-invalid', '小助手不能只做规划')
    const { agent } = conversation
    if (option === 'serviceTier' && !agentDescriptor(agent).capabilities.serviceTiers) {
      throw noServiceTier(agent)
    }
    if (isHelper(conversation) && this.chats.activity(id) === null && this.store.stages(id).length === 0) {
      if (option === 'permissionMode') {
        await this.validateStartOptions(conversation.agent, { permissionMode: value })
        this.store.setChatOptions(id, { permissionMode: value })
        this.changed(this.get(id))
        return
      }
      const chosen = this.store.chatOptions(id)[conversation.agent] ?? {}
      const providerId = this.catalogProvider(conversation, agent)
      const choice = option === 'model' ? { model: value }
        : option === 'serviceTier' && providerId && value === 'inherit' ? { ...chosen, serviceTier: undefined }
        : { ...chosen, [option]: value }
      await this.validateStartOptions(conversation.agent, choice, providerId, this.keptAccount(id, agent))
      this.store.setChatOptions(id, { [conversation.agent]: choice })
      this.changed(this.get(id))
      return
    }
    if (option === 'permissionMode') value = restorePermissionMode(agent, value)
    if (this.chats.activity(id) === null) {
      await this.chooseForNextStart(conversation, option, value)
      return
    }
    // A stage takes only the provider's models of its start: one saved since runs from the next
    // start, which goes on with the conversation; one removed since is not the provider's to serve.
    const onProvider = option === 'model' ? await this.providerFit(conversation, value) : null
    if (onProvider === 'removed') throw new Rejection('chat-option-invalid', `the provider no longer lists model ${value}`)
    if (onProvider === 'restart') {
      if (this.launching.has(id) || !this.agentIdle(id) || this.awaitingMessage(id)) throw new Rejection('chat-busy', '请等这一轮和后台任务结束后再换到这个模型')
      await this.stop(id)
      await this.chooseForNextStart(this.get(id), option, value)
      return
    }
    if (option === 'permissionMode') {
      const stage = this.store.activeStage(id)
      const adapter = adapterOf(agent)
      const restartModes: readonly string[] = adapter.restartForModes?.(stage?.backend) ?? []
      if (restartModes.length > 0 && stage) {
        const state = this.chats.items(this.chatStage(conversation, stage)).findLast((item) => item.kind === 'state')
        const currentMode = state?.kind === 'state' ? state.permissionMode : this.store.chatOptions(id).permissionMode ?? null
        if (value === currentMode && restartModes.includes(value)) return
        const transitions = value !== currentMode && (restartModes.includes(value) || (currentMode !== null && restartModes.includes(currentMode)))
        if (transitions) {
          if (this.launching.has(id)) throw new Rejection('conversation-running')
          if (this.chats.activity(id) !== 'idle') throw new Rejection('chat-busy', '请在回合结束后切换模式或模型')
          if (conversation.planOnly && value !== 'plan') throw new Rejection('plan-only', '此阶段只能规划')
          if (value === 'bypass' && !this.allowsBypass(id)) throw new Rejection('chat-option-invalid', '当前会话未开启全部放行授权')
          const allowed = state?.kind === 'state' && state.permissionModes.length
            ? state.permissionModes
            : (adapter.permissionModesFor?.(stage.backend, Boolean(stage.route)) ?? adapter.permissionModes)
          if (!allowed.includes(value)) throw new Rejection('chat-option-invalid', `${agent} offers no permission mode ${value}`)
          const previousOptions = this.store.chatOptions(id)
          const preservedAgentChoice = state?.kind === 'state'
            ? {
                ...previousOptions[agent],
                ...(state.model ? { model: state.model } : {}),
                ...(state.effort ? { effort: state.effort } : {})
              }
            : previousOptions[agent]
          const pinnedBackend = stage.backend ?? agentDescriptor(agent).legacyBackend ?? null
          const pinnedAccount = stage.account ?? undefined
          await this.stop(id)
          this.store.setChatOptions(id, {
            permissionMode: value,
            ...(preservedAgentChoice ? { [agent]: preservedAgentChoice } : {})
          })
          try {
            await this.start(id, agent, '', false, {
              planOnly: conversation.planOnly,
              backend: pinnedBackend,
              ...(pinnedAccount !== undefined ? { account: pinnedAccount } : {})
            })
          } catch (error) {
            this.store.setChatOptions(id, {
              permissionMode: previousOptions.permissionMode,
              ...(previousOptions[agent] !== undefined ? { [agent]: previousOptions[agent] } : {})
            })
            this.changed(this.get(id))
            throw error
          }
          return
        }
      }
    }
    await this.chats.setOption(id, option, value)
    if (option === 'permissionMode') return
    if (adapterOf(agent).optionsFromState) {
      const stage = this.store.activeStage(id)
      const state = stage ? this.chats.items(this.chatStage(conversation, stage)).findLast((item) => item.kind === 'state') : null
      const existing = this.store.chatOptions(id)[agent]
      if (state?.kind === 'state') this.store.setChatOptions(id, { [agent]: { ...existing, model: state.model ?? undefined, effort: state.effort ?? undefined } })
      return
    }
    const chosen = this.store.chatOptions(id)
    const current = chosen[agent] ?? {}
    // The driver drops a tier the new model lacks; so does what is kept for the next start.
    const stage = option === 'model' && current.serviceTier ? this.store.activeStage(id) : null
    const state = stage ? this.chats.items(this.chatStage(conversation, stage)).findLast((item) => item.kind === 'state') : null
    const serviceTier = option === 'serviceTier' ? (value === 'inherit' ? undefined : value)
      : state?.kind === 'state' ? keptServiceTier(state.models.find((each) => each.id === value), current.serviceTier) : current.serviceTier
    this.store.setChatOptions(id, { [agent]: { ...current, [option]: value, serviceTier } })
  }

  // The leader's next start must not depend on the spent model acknowledging a live switch.
  async followSquadLeaderModel(id: string, agent: AgentKind, choice: ModelChoice): Promise<void> {
    const leader = this.get(id)
    if (leader.starting || leader.chat?.request || (leader.sessionId && (!this.agentIdle(id) || this.awaitingMessage(id)))) {
      throw new Rejection('chat-busy', '请等队长当前工作结束或先停止团队')
    }
    if (leader.sessionId) await this.stop(id)
    this.pickModel(id, agent, choice)
    this.changed(this.get(id))
  }

  // A member or the leader follows its run's mode when the user switches it: at once if its agent runs, else
  // from its next start. Not the user's to call on the member itself (see setOption).
  async followSquadMode(id: string, mode: string, allowBypass = false): Promise<void> {
    const conversation = this.get(id)
    // A member, or the leader: its task's conversation, read-only by its brief.
    const leads = Boolean(conversation.taskId && conversation.readOnlyByInstruction)
    if (!(conversation.squadRunId || leads) || (conversation.workspaceReadOnly && !conversation.readOnlyByInstruction)) throw new Rejection('squad-managed')
    await this.followMode(id, mode, allowBypass)
  }

  // A delegated member on its caller's mode follows it as the user switches the caller's
  // (AgentProfileService.followCaller), as a squad member does its run's. One fenced in its agent's
  // read-only mode never does, nor is either the user's to call on the member itself (see setOption).
  async followCallerMode(id: string, mode: string, allowBypass = false): Promise<void> {
    const conversation = this.get(id)
    if (!conversation.agentCallId || hasReadOnlyFence(conversation)) throw new Rejection('profile-managed')
    await this.followMode(id, mode, allowBypass)
  }

  private async followMode(id: string, mode: string, allowBypass: boolean): Promise<void> {
    if (allowBypass) this.store.setChatOptions(id, { allowBypass: true })
    if (this.chats.activity(id) !== null) await this.chats.setOption(id, 'permissionMode', mode)
    this.store.setChatOptions(id, { permissionMode: mode })
    this.changed(this.get(id))
  }

  // On a provider, how the running stage's models (as the provider listed them when it started)
  // compare with the provider's as saved now: a model added since needs a new start, one removed
  // since is refused. Null where the stage can take it as is.
  private async providerFit(conversation: Conversation, model: string): Promise<'restart' | 'removed' | null> {
    const stage = this.store.activeStage(conversation.id)
    const providerId = this.catalogProvider(conversation, conversation.agent)
    if (!stage?.route || stage.agent !== conversation.agent || providerId === undefined || stage.route.providerId !== providerId || conversation.providerChangePending) return null
    const state = this.chats.items(this.chatStage(conversation, stage)).findLast((item) => item.kind === 'state')
    if (state?.kind !== 'state') return null
    const catalog = await this.chatCatalog(conversation.agent, providerId)
    if (!catalog?.models.length) return null
    const listed = catalog.models.some((each) => each.id === model)
    const started = state.models.some((each) => each.id === model)
    return listed && !started ? 'restart' : started && !listed ? 'removed' : null
  }

  private async chooseForNextStart(conversation: Conversation, option: ChatOption, value: string): Promise<void> {
    const { id, agent } = conversation
    const stage = this.store.stages(id).at(-1)
    const providerId = this.catalogProvider(conversation, agent)
    const account = providerId === undefined ? (this.keptAccount(id, agent) ?? this.catalogAccount(agent)) : undefined
    const state = stage?.agent === agent && (account === undefined || stage.account === account)
      ? this.chats.items(this.chatStage(conversation, stage)).findLast((item) => item.kind === 'state')
      : undefined
    const adapter = adapterOf(agent)
    // Imported transcripts have messages but no model catalog until their first resume. A stage
    // that reports levels only for the model it ran cannot offer the next start another model.
    // On a provider the next start runs on its models as saved now, not as the stage started.
    const catalog = state?.models.length && !agentDescriptor(agent).partialStageCatalog && providerId === undefined
      ? null
      : await this.chatCatalog(agent, providerId, false, account)
    const models = catalog?.models.length ? catalog.models : state?.models ?? []
    const latest = this.get(id)
    if (latest.agent !== agent || latest.sessionId !== conversation.sessionId || this.store.stages(id).at(-1)?.id !== stage?.id || this.catalogProvider(latest, agent) !== providerId ||
      (providerId === undefined && account !== (this.keptAccount(id, agent) ?? this.catalogAccount(agent)))) return this.setOption(id, option, value)
    const onProvider = providerId !== undefined
    const backend = stage?.agent === agent
      ? (stage.backend ?? agentDescriptor(agent).legacyBackend ?? null)
      : ((await adapter.resolveBackend?.(onProvider)) ?? null)
    const backendModes: readonly string[] | undefined = onProvider && agentDescriptor(agent).providerModes
      ? agentDescriptor(agent).providerModes
      : backend ? agentDescriptor(agent).backendModes?.[backend] : undefined
    const chosen = this.store.chatOptions(id)
    const current = chosen[agent] ?? {}
    const model = (name: string | null | undefined) => models.find((each) => each.id === name)
    const effectiveCatalog = catalog?.models.length ? catalog : state?.models.length ? { models: state.models, source: 'stage' as const, complete: false } : null
    const effectiveModel = current.model ?? state?.model ? model(current.model ?? state?.model) : this.catalogModel(agent, effectiveCatalog, null, onProvider)
    const permissionModes = !backendModes && state?.permissionModes.length
      ? state.permissionModes
      : conversation.planOnly ? ['plan'] : startModes(agent, effectiveModel, backend, onProvider)
    const bypass = agentBypassMode(agent)
    const canBypass = backendModes ? backendModes.includes(bypass) : agentDescriptor(agent).capabilities.bypass
    if (option === 'permissionMode') {
      // Bypass is for the start to allow, which asks the user's setting again.
      if ((value !== bypass || !canBypass || agentDescriptor(agent).bypassMode) && !permissionModes.includes(value)) throw new Rejection('chat-option-invalid', `${agent} offers no permission mode ${value}`)
      this.store.setChatOptions(id, { permissionMode: value })
    } else if (option === 'model') {
      const picked = model(value)
      if (!picked) throw new Rejection('chat-option-invalid', `${agent} lists no model ${value}`)
      // An effort or a speed tier the new model does not take would stop it from starting.
      const effort = current.effort && picked.efforts.includes(current.effort) ? current.effort : undefined
      this.store.setChatOptions(id, { [agent]: { ...current, model: value, effort, serviceTier: keptServiceTier(picked, current.serviceTier) } })
    } else if (option === 'serviceTier') {
      const inherit = onProvider && value === 'inherit' && effectiveModel?.serviceTiers
      if (!inherit && !offersServiceTier(effectiveModel, value)) throw new Rejection('chat-option-invalid', `the model offers no speed tier ${value}`)
      this.store.setChatOptions(id, { [agent]: { ...current, serviceTier: inherit ? undefined : value } })
    } else {
      if (!effectiveModel?.efforts.includes(value)) throw new Rejection('chat-option-invalid', `the model takes no effort ${value}`)
      this.store.setChatOptions(id, { [agent]: { ...current, effort: value } })
    }
    this.changed(conversation)
  }

  // The account the conversation chose for its agent, while that agent still has it; undefined
  // follows the agent's active account.
  // The account a conversation's agent runs as now: the one it chose, else the agent's active one.
  accountOf(id: string, agent: AgentKind): string {
    return this.keptAccount(id, agent) ?? this.accounts?.activeOf(agent) ?? DEFAULT_ACCOUNT
  }

  private keptAccount(id: string, agent: AgentKind): string | undefined {
    const account = this.store.chatOptions(id)[agent]?.account
    return account && this.accounts?.exists(agent, account) ? account : undefined
  }

  private requireAccount(agent: AgentKind, account: string, modelProvider: string | null): void {
    if (modelProvider) throw new Rejection('account-on-provider', '使用模型服务商的会话不用 Agent 账号')
    if (!this.accounts?.exists(agent, account)) throw new Rejection('account-unknown', '没有这个账号')
  }

  // An idle agent on another account is restarted on this one, resuming its session there; a task's
  // is only stopped, for the task to go on. One at work is left to finish first.
  async setAccount(id: string, account: string | null): Promise<Conversation> {
    if (this.configurationChanges.has(id)) throw new Rejection('chat-busy')
    const conversation = this.get(id)
    if (conversation.squadRunId || conversation.parentConversationId) throw new Rejection('squad-managed', '本次运行沿用团队配置')
    const { agent } = conversation
    if (account !== null) this.requireAccount(agent, account, conversation.modelProvider ?? null)
    if ((this.store.chatOptions(id)[agent]?.account ?? null) === account) return conversation
    const activity = this.chats.activity(id)
    if (activity !== null && activity !== 'idle') throw new Rejection('chat-busy', '请在回合结束后切换账号')
    const { account: _previous, ...rest } = this.store.chatOptions(id)[agent] ?? {}
    this.store.setChatOptions(id, { [agent]: account === null ? rest : { ...rest, account } })
    const stage = this.store.latestStage(id, agent)
    const runsOn = (account ?? this.accounts?.activeOf(agent)) ?? null
    if (activity !== null && stage && !stage.route && (stage.account ?? null) !== runsOn) {
      await this.stop(id)
      return conversation.taskId ? this.get(id) : this.continue(id)
    }
    this.changed(this.get(id))
    return this.get(id)
  }

  async setModelProvider(id: string, modelProvider: string | null): Promise<Conversation> {
    const current = this.writable(id)
    if (current.profile || current.squadRunId || current.parentConversationId || current.discussionId || isHelper(current)) throw new Rejection('profile-managed', '本次会话沿用上级配置')
    if ((current.modelProvider ?? null) === modelProvider) return current
    const busy = () => {
      const latest = this.writable(id)
      return this.configurationChanges.has(id) || this.launching.has(id) || this.retiring.has(id)
        // A launch on the way up has no session yet, but its agent will come with the key it started on.
        || this.store.pendingLaunch(id) !== null
        || Boolean(latest.sessionId && !this.chats.idle(id))
    }
    if (busy()) throw new Rejection('chat-busy', '请在回合、后台任务或启动结束后切换服务商')
    this.pickedProvider(current.agent, modelProvider)
    await this.validateStartOptions(current.agent, {}, modelProvider ?? undefined)
    if (busy()) throw new Rejection('chat-busy')
    this.pickedProvider(current.agent, modelProvider)
    this.configurationChanges.add(id)
    this.changed(this.get(id))
    try {
      if (this.get(id).sessionId) await this.stop(id)
      // The gateway the old route started outlives its ACP process and keeps serving on the old
      // key and address; Hermes attaches to a ready gateway in the same home without comparing its
      // environment, so the new route may not start until the old gateway is proved gone.
      const stage = this.store.latestStage(id, current.agent)
      if (!(await this.releaseLaunchHome(current.agent, id, stage, 'route'))) {
        throw new Rejection('provider-route-busy', '上一个服务商的网关还没退出，请稍后再试')
      }
      const previousOptions = this.store.chatOptions(id)
      const previousProvider = current.modelProvider ?? null
      const { model: _model, effort: _effort, account: _account, serviceTier: _tier, ...rest } = previousOptions[current.agent] ?? {}
      this.store.setChatOptions(id, { [current.agent]: rest, providerExplicit: true })
      this.store.setModelProvider(id, modelProvider)
      this.changed(this.get(id))
      try {
        return await this.start(id, current.agent, '', true, { rerouted: true, providerSwitch: true })
      } catch (error) {
        // A start that never came up would leave the conversation named for a provider it is not on.
        if (error instanceof Rejection && error.reason === 'provider-route-busy') {
          this.store.setChatOptions(id, { ...previousOptions, providerExplicit: previousOptions.providerExplicit ?? false })
          this.store.setModelProvider(id, previousProvider)
          this.changed(this.get(id))
        }
        throw error
      }
    } finally {
      this.configurationChanges.delete(id)
      const latest = this.store.get(id)
      if (latest) this.changed(this.get(id))
    }
  }

  invalidateCli(agent: AgentKind): void { this.catalogs.delete(agent); this.freshCatalogs.add(agent) }

  // What a new chat can pick from before its agent starts: the models the agent listed last,
  // kept as each chat stage reports them, read back from the newest stage after a restart, and
  // asked of the CLI only when it never ran a chat or its tracked config files changed. On a
  // provider, the provider's models; null where it does not serve the agent.
  chatCatalog(agent: AgentKind, providerId?: string, refresh = false, account?: string): Promise<ChatCatalog | null> {
    if (providerId !== undefined) {
      const provider = this.providers?.get(providerId)
      const endpoint = provider ? providerEndpoint(provider, agent) : null
      const offered = provider && endpoint ? adapterOf(agent).providerModels?.({ ...provider, providerId, endpoint }) : undefined
      if (!provider || !offered) return Promise.resolve(null)
      if (adapterOf(agent).providerCatalog) return this.ownLevelsOnProvider(agent, provider, offered)
      const known = offered.some((model) => model.efforts.length === 0) ? this.knownEfforts(agent) : null
      const models = known?.size
        ? offered.map((model) => (model.efforts.length > 0 ? model : { ...model, efforts: [...(known.get(model.id) ?? [])] }))
        : offered
      return Promise.resolve({ models, source: 'provider', complete: true, observedAt: Date.now() })
    }
    if (account !== undefined && !this.accounts?.exists(agent, account)) return Promise.resolve(null)
    const selected = account ?? this.catalogAccount(agent)
    const adapter = adapterOf(agent)
    const configFiles = adapter.catalogConfigFiles?.(process.env)
    return configFiles?.length
      ? latestCatalogConfigMtime(configFiles).then((modifiedAt) => this.resolveNativeCatalog(agent, adapter, modifiedAt, refresh, selected))
      : this.resolveNativeCatalog(agent, adapter, null, refresh, selected)
  }

  private catalogAccount(agent: AgentKind): string | undefined {
    return accountsSupported(agent) ? this.accounts?.activeOf(agent) : undefined
  }

  private resolveNativeCatalog(agent: AgentKind, adapter: AgentAdapter, configModifiedAt: number | null, refresh: boolean, account: string | undefined): Promise<ChatCatalog | null> {
    const scope = this.catalogs.get(agent) ?? new Map<string | undefined, CatalogCacheEntry>()
    this.catalogs.set(agent, scope)
    const known = scope.get(account)
    if (!refresh && known && (configModifiedAt === null || configModifiedAt < known.observedAt)) return known.promise
    const found = refresh || known || this.freshCatalogs.has(agent) || agentDescriptor(agent).partialStageCatalog
      ? null : this.catalogFromStages(agent, configModifiedAt, account)
    const accountContext = async () => {
      if (!this.accounts) return undefined
      const launched = await this.accounts.launch(agent, account)
      if (!launched) return undefined
      const home = this.accounts.home?.(agent, launched.id) ?? launched.env?.GEMINI_HOME
      return { id: launched.id, ...(home ? { home } : {}), ...(launched.env ? { env: launched.env } : {}) }
    }
    const probedAt = Date.now()
    // Why the cache did not answer, logged with how long the probe took: a catalog probed again on
    // every ask (#545) shows here as repeated lines, and the reason says which rule let it go.
    const why = refresh ? 'refresh' : known ? 'config changed' : this.failedCatalogs.has(`${agent}|${account ?? ''}`) ? 'last probe failed' : 'first ask'
    let ranAt = probedAt
    const entry: CatalogCacheEntry = {
      promise: Promise.resolve(null),
      // Advance past configModifiedAt on probes so same-ms edits or ahead-of-clock mtimes reuse the probe instead of looping.
      observedAt: found ? found.startedAt : configModifiedAt !== null ? Math.max(probedAt, configModifiedAt + 1) : probedAt
    }
    const current = () => this.catalogs.get(agent)?.get(account) === entry
    const catalog = found
      ? Promise.resolve({ ...found.catalog, source: 'stage' as const, complete: false, observedAt: found.startedAt })
      : agentCliAccess.use(agent, async () => { ranAt = Date.now(); return adapter.catalog ? adapter.catalog(this.sessionsRoot, await accountContext(), Boolean(this.isolatedHistory[agent])) : this.probeCatalog(agent, account) }).then((result) => {
        if (current() && this.catalogProblems.get(agent)?.account === account) this.catalogProblems.delete(agent)
        if (!result) return null
        this.noteEfforts(agent, result.models)
        return {
          ...result,
          source: result.source ?? 'probe',
          complete: result.complete ?? false,
          observedAt: result.observedAt ?? probedAt
        }
      }, (error: unknown) => {
        if (current() && account === this.catalogAccount(agent)) {
          if (error instanceof Rejection) this.catalogProblems.set(agent, { account, reason: error.reason, message: error.message, ...(error.detail ? { detail: error.detail } : {}) })
          else this.catalogProblems.delete(agent)
        }
        return null
      })
    entry.promise = catalog
    scope.set(account, entry)
    if (!found) {
      void catalog.then((result) => {
        const failedKey = `${agent}|${account ?? ''}`
        if (result) this.failedCatalogs.delete(failedKey)
        else this.failedCatalogs.add(failedKey)
        const problem = this.catalogProblems.get(agent)
        console.log(`[antumi-core] catalog ${agent}: probed (${why}) in ${Date.now() - probedAt} ms, ${ranAt - probedAt} ms of it waiting for the CLI; ${result ? `${result.models.length} models` : `failed${problem ? `: ${problem.reason}` : ''}`}`)
      })
    }
    // A probe that failed is tried again next time rather than remembered.
    void catalog.then((result) => {
      if (!current()) return
      if (result) this.freshCatalogs.delete(agent)
      else scope.delete(account)
    })
    return catalog
  }

  chatCommands(agent: AgentKind, projectPaths: readonly string[], choice: { profile?: AgentProfile; account?: string; modelProvider?: string; cwd?: string } = {}): Promise<ChatCommand[] | null> {
    if (!adapterOf(agent).discoversCommands) return Promise.resolve(null)
    const now = Date.now()
    for (const [key, entry] of this.commandReads) if (now - entry.at > COMMAND_READ_TTL_MS) this.commandReads.delete(key)
    const key = JSON.stringify([agent, projectPaths, choice.cwd, choice.profile?.id, choice.profile?.updatedAt, choice.account, choice.modelProvider])
    const known = this.commandReads.get(key)
    if (known) return known.read
    const read = this.readChatCommands(agent, projectPaths, choice)
    this.commandReads.set(key, { at: now, read })
    // A read that failed or found nothing is tried again next time rather than remembered.
    void read.then((commands) => { if (!commands?.length) this.commandReads.delete(key) }, () => this.commandReads.delete(key))
    return read
  }

  private async readChatCommands(agent: AgentKind, projectPaths: readonly string[], choice: { profile?: AgentProfile; account?: string; modelProvider?: string; cwd?: string }): Promise<ChatCommand[] | null> {
    const adapter = adapterOf(agent)
    const { projects } = await resolveProjects(projectPaths)
    // A deferred worktree is not made just to read commands.
    const cwd = choice.cwd && (await stat(choice.cwd).catch(() => null))?.isDirectory() ? choice.cwd : projects[0] ?? this.sessionsRoot
    if (cwd === this.sessionsRoot) await mkdir(cwd, { recursive: true, mode: 0o700 })
    const providerId = choice.profile?.modelProvider ?? choice.modelProvider ?? null
    const decision = decideRoute(providerId, agent, null, providerId ? this.providers?.resolve(providerId) ?? null : null)
    if (decision.kind === 'unavailable' || (providerId && decision.kind === 'own')) return null
    const provider = decision.kind === 'provider' ? providerLaunch(decision.route, decision.apiKey) : undefined
    const account = provider ? null : await this.accounts?.launch(agent, choice.account)
    const backend = (await adapter.resolveBackend?.()) ?? null
    const skills = await this.skillsFor?.(agent, choice.profile?.skills).catch(() => null)
    const userMcp = this.userMcpFor?.(agent, choice.profile?.capability === 'readOnly', choice.profile?.mcpServers) ?? []
    const launch: AgentLaunch = {
      providerSessionId: null, resume: false, handoffPath: null, extraProjects: projects.slice(1),
      ...(backend ? { backend } : {}), ...(provider ? { provider } : {}), ...(skills ? { skills } : {}),
      ...(userMcp.length ? { userMcp } : {}), ...(account?.env ? { account: { id: account.id, env: account.env } } : {}),
      ...(choice.profile ? { nativeMemory: 'off' as const } : {})
    }
    const stage = { sessionsRoot: this.sessionsRoot, conversationId: 'command-discovery', stageId: randomUUID(), planOnly: false }
    return agentCliAccess.use(agent, async () => {
      try {
        const command = adapter.command(launch)
        const prepared = await adapter.launch?.prepare(stage, undefined, launch)
        if (prepared?.command) command.command = prepared.command
        command.args = [...prepared?.leadingArgs ?? [], ...command.args, ...prepared?.args ?? []]
        command.env = { ...command.env, ...prepared?.env }
        command.unsetEnv = [...new Set([...(command.unsetEnv ?? []), ...(prepared?.unsetEnv ?? [])])]
        return await probeChatCommands(adapter.createDriver(stage.stageId, {
          cwd, extraDirs: launch.extraProjects, resume: null, ...(backend ? { backend } : {}),
          ...(userMcp.length ? { userMcp } : {}), ...(skills ? { skills } : {}),
          ...(provider && adapter.providerModels ? { providerModels: adapter.providerModels(provider) } : {})
        }), command, cwd, undefined, agent)
      } finally {
        await removeLaunch(stage)
      }
    })
  }

  // An agent that sets its own reasoning levels on a provider (adapter.providerCatalog) offers the
  // levels it reported for each model, whatever the provider lists. It is asked once per revision of
  // the provider, as an edit may change them (ZCode takes an OpenAI endpoint's efforts as its
  // levels); a model it never reported any for keeps the provider's.
  private async ownLevelsOnProvider(agent: AgentKind, provider: ModelProvider, offered: readonly ChatModel[]): Promise<ChatCatalog> {
    await this.probeProviderLevels(agent, provider)
    const known = this.knownEfforts(agent)
    return {
      models: offered.map((model) => {
        const levels = known.get(model.id)
        return levels ? { ...model, efforts: [...levels] } : model
      }),
      source: 'provider',
      complete: true,
      observedAt: Date.now()
    }
  }

  private probeProviderLevels(agent: AgentKind, provider: ModelProvider): Promise<void> {
    const key = `${agent}\0${provider.id}`
    const probed = this.providerLevelProbes.get(key)
    if (probed?.revision === provider.revision) return probed.done
    const done = this.readProviderCatalog(agent, provider.id).then((catalog) => {
      if (catalog) this.noteEfforts(agent, catalog.models)
      // A probe that failed is tried again next time rather than remembered.
      else if (this.providerLevelProbes.get(key)?.done === done) this.providerLevelProbes.delete(key)
    })
    this.providerLevelProbes.set(key, { revision: provider.revision, done })
    return done
  }

  // The key goes only into the probe's own private folder, removed as soon as it is done.
  private async readProviderCatalog(agent: AgentKind, providerId: string): Promise<ChatCatalog | null> {
    const adapter = adapterOf(agent)
    const decision = decideRoute(providerId, agent, null, this.providers?.resolve(providerId) ?? null)
    if (decision.kind !== 'provider' || !adapter.providerCatalog) return null
    const stage = { sessionsRoot: this.sessionsRoot, conversationId: 'catalog-probe', stageId: randomUUID(), planOnly: false }
    // Kept from the sweep of leftover launch folders while it runs.
    this.preparing.add(stage.stageId)
    try {
      await mkdir(this.sessionsRoot, { recursive: true, mode: 0o700 })
      const provider = providerLaunch(decision.route, decision.apiKey)
      return await agentCliAccess.use(agent, async () => (await adapter.providerCatalog?.(stage, provider, this.sessionsRoot)) ?? null)
    } catch {
      return null
    } finally {
      await removeLaunch(stage).catch((error: unknown) => this.launchStuck(stage, error))
      this.preparing.delete(stage.stageId)
    }
  }

  // What the last probe that failed said, so a picker with no models can say why.
  chatCatalogProblem(agent: AgentKind): { reason: string; message: string; detail?: string } | null {
    const found = this.catalogProblems.get(agent)
    if (!found || found.account !== this.catalogAccount(agent)) return null
    const { account: _account, ...problem } = found
    return problem
  }

  private async probeCatalog(agent: AgentKind, accountId?: string): Promise<ChatCatalog | null> {
    const account = await this.accounts?.launch(agent, accountId)
    const adapter = adapterOf(agent)
    const backend = (await adapter.resolveBackend?.()) ?? null
    return probeChatCatalog(
      adapter.createDriver('catalog', { cwd: this.sessionsRoot, extraDirs: [], resume: null, ...(backend ? { backend } : {}) }),
      chatCommand(agent, null, false, null, [], { ...(backend ? { backend } : {}), ...(account?.env ? { account: { id: account.id, env: account.env } } : {}) }),
      this.sessionsRoot, undefined, agent
    )
  }

  private catalogFromStages(agent: AgentKind, configModifiedAt: number | null, account: string | undefined): { catalog: ChatCatalog; startedAt: number } | null {
    const stage = this.store.latestChatStage(agent, Boolean(this.isolatedHistory[agent]))
    if (!stage || (account !== undefined && stage.account !== account)) return null
    if (configModifiedAt !== null && configModifiedAt >= stage.startedAt) return null
    const conversation = this.store.get(stage.conversationId)
    const catalog = conversation ? catalogOf(this.chats.items(this.chatStage(this.withChat(conversation), stage))) : null
    // A catalog from before the agent advertised speed tiers is asked again.
    if (adapterOf(agent).tiersOnEveryModel && !catalog?.models.some((model) => model.serviceTiers)) return null
    return catalog ? { catalog, startedAt: stage.startedAt } : null
  }

  private noteEfforts(agent: AgentKind, models: readonly ChatModel[]): void {
    const byModel = this.observedEfforts.get(agent) ?? new Map<string, readonly string[]>()
    for (const model of models) {
      if (model.efforts.length > 0) byModel.set(model.id, [...model.efforts])
    }
    if (byModel.size > 0) this.observedEfforts.set(agent, byModel)
  }

  private knownEfforts(agent: AgentKind): ReadonlyMap<string, readonly string[]> {
    if (!this.loadedEfforts.has(agent)) {
      this.loadedEfforts.add(agent)
      const stages = this.store.recentChatStages(agent)
      for (const stage of [...stages].reverse()) {
        const conversation = this.store.get(stage.conversationId)
        const catalog = conversation ? catalogOf(this.chats.items(this.chatStage(this.withChat(conversation), stage))) : null
        if (catalog) this.noteEfforts(agent, catalog.models)
      }
    }
    return this.observedEfforts.get(agent) ?? new Map()
  }

  // Only the agent's own catalog: one on a provider lists the provider's models.
  private rememberCatalog(conversationId: string, items: readonly ChatItem[]): void {
    const catalog = catalogOf(items)
    const agent = this.store.get(conversationId)?.agent
    if (!catalog || !agent) return
    this.noteEfforts(agent, catalog.models)
    const active = this.store.activeStage(conversationId)
    if (!active || active.route || Boolean(active.isolatedHistory) !== Boolean(this.isolatedHistory[agent]) || agentDescriptor(agent).partialStageCatalog) return
    const activeAccount = this.catalogAccount(agent)
    const account = activeAccount === undefined ? undefined : active.account ?? undefined
    if (account === undefined && activeAccount !== undefined) return
    const scope = this.catalogs.get(agent) ?? new Map<string | undefined, CatalogCacheEntry>()
    const existing = scope.get(account)
    // Do not let an older running stage overwrite a fresher probe or newer stage's catalog.
    if (existing && existing.observedAt > active.startedAt) return
    scope.set(account, { promise: Promise.resolve({ ...catalog, source: 'stage', complete: false, observedAt: active.startedAt }), observedAt: active.startedAt })
    this.catalogs.set(agent, scope)
  }

  // Lists read a small saved summary instead of replaying every conversation's chat log.
  private rememberContext(conversationId: string, items: readonly ChatItem[]): void {
    let changed = false
    let checkpointDue = false
    for (const item of items) {
      if (item.kind !== 'state') continue
      if (item.context) {
        const level = contextGuard(item.context.used, item.context.window)
        if (level === 'compact' || level === 'hard') checkpointDue = true
      }
      if (this.store.setStageContext(item.stageId, item.context)) changed = true
    }
    if (changed && checkpointDue) {
      try { this.taskCheckpointHook?.(conversationId, []) } catch (error) {
        console.error('[antumi-core] proactive task checkpoint failed:', error instanceof Error ? error.message : error)
      }
    }
    if (!changed) return
    const conversation = this.store.get(conversationId)
    if (conversation) this.changed(conversation)
  }

  // An idle chat agent goes after a while, so the ones open all day do not pile up; the next
  // message starts it again on the same session. Idle means the agent says so: a turn, a question
  // for the user or a command left running in the background keeps it.
  async releaseIdle(now = Date.now()): Promise<number> {
    let released = 0
    for (const id of this.chats.idleSince(now - CHAT_IDLE_MS)) {
      if (this.launching.has(id)) continue
      try {
        await this.stop(id)
        released++
      } catch (error) {
        console.error('[antumi-core] releasing an idle chat agent failed', error)
      }
    }
    return released
  }

  // The mode the stage runs in, however it got there: a plan approved to carry out with edits
  // accepted leaves the conversation in acceptEdits, not in the plan mode the user picked.
  private rememberMode(conversationId: string, items: readonly ChatItem[]): void {
    const mode = items.findLast((item) => item.kind === 'state')
    const conversation = this.store.get(conversationId)
    if (!conversation || mode?.kind !== 'state' || !mode.permissionMode || (isHelper(conversation) && !helperAllowsMode(mode.permissionMode))) return
    if (this.store.chatOptions(conversationId).permissionMode !== mode.permissionMode) {
      this.store.setChatOptions(conversationId, { permissionMode: mode.permissionMode })
    }
  }

  // A retry may resume in a new stage; its ref still names the original message. byUser: the user
  // sent it themselves, see setSquadGuard.
  async send(id: string, text: string, imageIds: readonly string[] = [], queue = false, steer = false, ref?: string, references?: ChatReference[], byUser = false, beforeSend?: () => void, deliveryAttempt?: string): Promise<void> {
    this.cancelStreamIdleRetry(id, true)
    const conversation = this.writable(id)
    if (this.configurationChanges.has(id)) throw new Rejection('chat-busy')
    if (this.preparingOf(conversation)) throw new Rejection('conversation-preparing', 'the issue is still being fetched')
    const writing = this.squadGuard?.(conversation, byUser) ?? null
    const restarting = byUser ? this.restartAfterLetGo(id) : null
    if (restarting) await restarting
    if (adapterOf(conversation.agent).turns?.serialized) {
      return this.serially(id, () => this.sendNow(id, text, imageIds, { queue, steer, writing, byUser, beforeSend, deliveryAttempt }, ref, references))
    }
    return this.sendNow(id, text, imageIds, { queue, steer, writing, byUser, beforeSend, deliveryAttempt }, ref, references)
  }

  // An idle agent being let go as the user sends (an edited home restarting, a slot made for
  // another start) takes the message once it has gone and started again, rather than refusing it.
  // Null where nothing is going, so nothing waits and no stop can begin before the send is counted.
  private restartAfterLetGo(id: string): Promise<unknown> | null {
    const sessionId = this.store.get(id)?.sessionId
    const stopping = sessionId ? this.agentStops.get(sessionId) : undefined
    if (!stopping || this.store.get(id)?.taskId) return null
    return stopping.catch(() => {}).then(() => {
      // One that would not go is sent to as it is, and refused as before.
      if (this.store.get(id)?.sessionId || this.launching.has(id)) return
      return this.continue(id, undefined, undefined, false, true)
    })
  }

  // The user's message into the turn a conversation another one manages is running (a delegation's
  // member, a squad's): for that turn alone, refused where it would start one (ChatHost.steerInto).
  async steer(id: string, text: string, imageIds: readonly string[] = [], ref?: string, references?: ChatReference[], deliveryAttempt?: string): Promise<void> {
    const conversation = this.writable(id)
    if (this.configurationChanges.has(id)) throw new Rejection('chat-busy')
    this.squadGuard?.(conversation, false)
    return this.sendNow(id, text, imageIds, { strict: true, deliveryAttempt }, ref, references)
  }

  // Whether such a message may still change which of the conversation's turns is its last.
  steerUnsettled(id: string): boolean { return this.chats.steerUnsettled(id) }
  turnReply(id: string, turn: { stageId: string; id: string }): string { return this.chats.turnReply(id, turn) }
  activeTurnRef(id: string): string | null { return this.chats.activeTurnRef(id) }

  // strict: into the running turn or not at all. writing: the members editing the directories it
  // shares, which the message tells its agent of.
  private async sendNow(id: string, text: string, imageIds: readonly string[], how: { queue?: boolean; steer?: boolean; byUser?: boolean; strict?: boolean; writing?: string[] | null; beforeSend?: () => void; deliveryAttempt?: string; retry?: { literalSlashPrompt: boolean } }, ref?: string, references?: ChatReference[]): Promise<void> {
    this.gitSending.set(id, (this.gitSending.get(id) ?? 0) + 1)
    try {
      await this.gitGuard?.(this.get(id).projectPaths)
      if (ref && this.checkSentRef(id, ref, 0, true)) return
      const note = this.switchNote(id)
      const context = how.strict || parseHandoffMessage(text) ? null : await this.pendingHelperContext(id)
      const opened = context ? handoffMessage(context, text) : text
      // What its agent was edited to since the session it goes on with began (followingHome).
      const update = this.homeUpdates.get(id)
      // A renewed home or a returning leader carries its handoff with the first message.
      const renewal = how.strict || (how.retry && hasRenewedHomeNote(withoutWorkNote(text))) ? null : this.renewalHandoffs.get(id) ?? null
      // Where what it handed out stands, when that changed since it was last told: before a turn of
      // its own, not into one running.
      const work = how.strict || (how.retry && hasWorkNote(text)) ? null : this.workNotes?.note(id) ?? null
      // What changed in its memory since its session was given it: never in the way of the message.
      const memory = how.strict || (how.retry && hasMemoryUpdateNote(withoutWorkNote(text))) ? null
        : await this.agentMemory?.changes?.(id).catch((error: unknown) => { console.error('[antumi-core] reading memory changes failed', error); return null }) ?? null
      const literal = how.retry?.literalSlashPrompt
        ?? (note || update || renewal || work || memory || how.writing?.length ? isLiteralSlashPrompt(text, references) : undefined)
      const prefix = note && branchSwitchMessage(note, '')
      const switched = prefix && (!how.retry || !withoutAgentUpdateNote(withoutDelegationWritingNote(text)).startsWith(prefix)) ? prefix + opened : opened
      const renewing = renewal ? renewal(switched) : switched
      const updated = update && !(how.retry && hasAgentUpdateNote(withoutDelegationWritingNote(text))) ? agentUpdateMessage(update, renewing) : renewing
      const written = how.writing?.length ? delegationWritingMessage(how.writing, updated) : updated
      const remembered = memory ? memoryUpdateMessage(memory.changes, written) : written
      const message = work ? workNoteMessage(work.text, remembered) : remembered
      const images = await this.chatImages(imageIds)
      const placed = how.retry && message === text ? references : chatReferencesFor(text, message, references)
      // A message written to an agent being stopped would fail its turn when the process goes.
      const sessionId = this.store.get(id)?.sessionId
      how.beforeSend?.()
      if ((sessionId && this.stopping.has(sessionId)) || this.store.pendingLaunch(id)) throw new Rejection('chat-busy', '智能体正在启动或停止，请稍后再发送')
      if (sessionId) this.readied.delete(sessionId)
      if (how.strict) await this.chats.steerInto(id, message, images, ref, placed, how.deliveryAttempt, literal)
      else {
        // The client sends unqueued only when it saw the agent idle; a turn begun since (a
        // delegation's result, an automation) would make the agent refuse it, so it waits instead.
        const queue = how.queue || (how.byUser && !how.steer)
        await this.chats.send(id, message, images, queue, how.steer, ref, placed, how.deliveryAttempt, literal)
      }
      if (note) this.store.setSwitchedBranches(id, {})
      if (update && this.homeUpdates.get(id) === update) this.homeUpdates.delete(id)
      if (renewal && this.renewalHandoffs.get(id) === renewal) this.renewalHandoffs.delete(id)
      if (work) this.workNotes?.told(id, work.signature)
      if (memory) this.agentMemory?.told?.(id, memory.known)
    } finally { const pending = (this.gitSending.get(id) ?? 1) - 1; if (pending) this.gitSending.set(id, pending); else this.gitSending.delete(id) }
  }

  private async serially<T>(id: string, action: () => Promise<T>): Promise<T> {
    const previous = this.serialActions.get(id) ?? Promise.resolve()
    const result = previous.catch(() => {}).then(action)
    const tail = result.then(() => {}, () => {})
    this.serialActions.set(id, tail)
    try {
      return await result
    } finally {
      if (this.serialActions.get(id) === tail) this.serialActions.delete(id)
    }
  }

  // Goes on for a scheduled run, with nobody there to answer: a plan waiting for approval is
  // approved, or the agent is readied in the unattended mode (`ready` starts it: a task's chat goes
  // through its task) and told to go ahead. A turn still running has the message wait behind it.
  // images go with the text; a message of pictures alone is sent as it is, not as the go-ahead.
  // held: a run of an agent that does not go as the mode says: it only reads (what only reads is
  // let through, the rest refused), or it waits for the user in the mode they hold it to, where
  // nothing is answered for them and a plan waiting stays theirs to approve.
  // lookOnly: the run is told to only look (LOOK_ONLY_NOTE), whatever its mode lets it do.
  // routine: the title of the routine it runs, named in the message for clients to show.
  async runScheduled(id: string, text: string, images: readonly string[], mode: UnattendedMode, ready: () => Promise<unknown>, ref: string, references?: ChatReference[], idleOnly = false,
    held?: { permission: ChatPermissionMode; reads?: 'only'; waits?: true }, lookOnly = false, routine?: string): Promise<void> {
    const conversation = this.get(id)
    if (isHelper(conversation)) throw new Rejection('chat-option-invalid', '小助手不能无人值守执行')
    // A run that only reads keeps the fence: it goes in the agent's read-only mode.
    if (hasReadOnlyFence(conversation) && held?.reads !== 'only') throw new Rejection('chat-option-invalid', '只读会话不能无人值守执行')
    checkUnattended(conversation.agent)
    const permission = held?.permission ?? await this.unattendedChatMode(conversation, mode)
    const requireIdle = () => {
      if (this.launching.has(id) || this.chats.request(id) || (this.chats.activity(id) !== null && !this.chats.idle(id))) {
        throw new Rejection('previous-running')
      }
    }
    if (idleOnly) requireIdle()
    const run: UnattendedRun = held ? heldRun({ ...held, permission }) : { mode, permission }
    const note = `${held?.waits ? UNATTENDED_WAITS_NOTE : UNATTENDED_NOTE}${lookOnly ? LOOK_ONLY_NOTE : ''}`
    const plan = idleOnly || held?.waits ? null : this.waitingPlan(conversation)
    if (plan) {
      const rollback = this.installUnattended(id, run)
      try {
        await this.chats.respond(id, plan.requestId, { decision: 'allowForSession' })
        // Carried out in the run's mode, not the one approving leaves it in; bypass only where the
        // stage was started allowing it.
        await this.chats.setOption(id, 'permissionMode', permission)
        if (text || images.length) {
          const message = scheduledRunMessage(note, text, routine)
          await this.send(id, message, images, true, false, ref, chatReferencesFor(text, message, references))
        }
      } catch (error) { rollback(); throw error }
      return
    }
    const live = this.chats.activity(id) !== null
    const busy = live && !this.chats.idle(id)
    const stage = busy ? this.store.activeStage(id) : null
    const state = stage ? this.chats.items(this.chatStage(conversation, stage)).findLast((item) => item.kind === 'state') : null
    // A queued run must not change the permissions of the turn ahead of it, nor start in a mode it
    // cannot see: it waits for the turn to end.
    if (busy && (state?.kind !== 'state' || state.permissionMode !== permission) && !conversation.planOnly) {
      throw new Rejection('chat-busy', `the chat cannot switch to ${permission} while its agent works`)
    }
    const switched = live && (busy || await this.chats.setOption(id, 'permissionMode', permission).then(() => true, () => false))
    // A stage that cannot switch (one started without bypass allowed, say) never works on in the
    // mode it had, which may allow more than the run: an idle one starts again in the run's, a busy
    // one is tried again later. A planning stage changes nothing whatever its mode.
    if (live && !switched && !conversation.planOnly) {
      if (idleOnly) requireIdle()
      if (!this.chats.idle(id)) throw new Rejection('chat-busy', `the chat cannot switch to ${permission} while its agent works`)
      await this.stop(id)
    }
    if (this.chats.activity(id) === null) {
      this.store.setChatOptions(id, { permissionMode: permission, ...(mode === 'bypass' && !held && agentDescriptor(conversation.agent).capabilities.bypass ? { allowBypass: true } : {}) })
      await ready()
    }
    const message = scheduledRunMessage(note, text || (images.length ? '' : SCHEDULED_GO_TEXT), routine)
    const pending = this.scheduledPrompts.get(id) ?? new Map<string, UnattendedRun>()
    pending.set(ref, run)
    this.scheduledPrompts.set(id, pending)
    try {
      await this.send(id, message, images, !idleOnly && !this.chats.idle(id), false, ref, chatReferencesFor(text, message, references), false, idleOnly ? requireIdle : undefined)
    } catch (error) {
      if (pending.get(ref) === run) pending.delete(ref)
      if (pending.size === 0 && this.scheduledPrompts.get(id) === pending) this.scheduledPrompts.delete(id)
      throw error
    }
  }

  // The request id of the plan the conversation waits on the user to approve, if any.
  waitingPlanRequest(id: string): string | null {
    return this.waitingPlan(this.get(id))?.requestId ?? null
  }

  // The plan the live stage waits on the user to approve, if any.
  private waitingPlan(conversation: Conversation): { requestId: string } | null {
    const stage = this.chats.activity(conversation.id) === null ? null : this.store.activeStage(conversation.id)
    if (!stage) return null
    const item = this.chats.items(this.chatStage(conversation, stage))
      .findLast((each) => each.kind === 'approval' && isPlanApproval(each) && each.resolution === null)
    return item?.kind === 'approval' ? { requestId: item.requestId } : null
  }

  // Whether a message with this ref went to the agent in a chat stage still open at `since` or later.
  sentRef(id: string, ref: string, since: number, executionOnly = false, requireCertain = false): boolean {
    return this.checkSentRef(id, ref, since, requireCertain, executionOnly)
  }

  delegationReceipt(id: string, ref: string): ReturnType<typeof chatDeliveryStatus> {
    const conversation = this.get(id)
    for (const stage of this.store.stages(id).reverse()) {
      if (stage.endedAt !== null && !this.chats.mayHaveMessage(stage.id, ref)) continue
      const receipt = this.chats.deliveryReceipt(this.chatStage(conversation, stage), ref)
      if (receipt !== null) return receipt
    }
    return null
  }

  sendDeliveryStatus(id: string, ref: string, attempt: string): NonNullable<ReturnType<typeof chatSendAttempt>> {
    this.get(id)
    for (const stage of this.store.stages(id).reverse()) {
      const records = ChatLog.of(this.sessionsRoot, id, stage.id).read().records
      const status = chatSendAttempt(records, ref, attempt)
      if (status !== null) return status
    }
    return 'uncertain'
  }

  private checkSentRef(id: string, ref: string, since: number, checkUncertain: boolean, executionOnly = false): boolean {
    const conversation = this.get(id)
    const stages = this.store.stages(id)
    let rejected = false
    for (const stage of stages) {
      if (executionOnly && (stage.planOnly || stage.startedAt < since)) continue
      if (stage.endedAt !== null && (stage.endedAt < since || !this.chats.mayHaveMessage(stage.id, ref))) continue
      const chat = this.chatStage(conversation, stage)
      if (checkUncertain) this.chats.assertDelivery(chat, ref)
      if (this.chats.submitted(chat, ref)) return true
      if (this.chats.items(chat).some((item) => item.id === `u:${ref}`) && !this.chats.undelivered(chat, ref)) return true
      if (checkUncertain && this.chats.deliveryReceipt(chat, ref) === 'undelivered') rejected = true
    }
    return rejected && stages.some((stage) => this.chats.queueEditRecorded(this.chatStage(conversation, stage), ref))
  }

  sourceDeliveryReceipt(id: string, ref: string, known: import('@antumi/protocol').SourceDelivery['state']): import('./source-updates').SourceDeliveryReceipt | null {
    const conversation = this.store.get(id)
    if (!conversation) return { state: 'cancelled' }
    let result: import('./source-updates').SourceDeliveryReceipt | null = null
    for (const stage of this.store.stages(id)) {
      const records = ChatLog.of(this.sessionsRoot, id, stage.id).read().records
      const delivery = chatDeliveryStatus(records, ref)
      if (delivery === 'undelivered') result = { state: 'failed' }
      else if (delivery !== null) result = { state: known === 'submitted' || delivery === 'submitted' ? 'submitted' : 'uncertain' }
      else if (records.some((record) => record.dir === 'queue' && record.ref === ref && record.text !== null)) {
        const state = this.stageChatItems(id, stage.id).findLast((item) => item.kind === 'state')
        const entry = state?.kind === 'state' ? state.queue.find((entry) => entry.ref === ref) : undefined
        result = entry ? { state: entry.held || stage.endedAt !== null ? 'held' : 'queued' } : { state: 'cancelled' }
      }
    }
    return result
  }

  // One item as the stage holds it now, for whoever has news about it; null once it is gone.
  chatItem(id: string, stageId: string, itemId: string): ChatItem | null {
    return this.stageChatItems(id, stageId).find((item) => item.id === itemId) ?? null
  }

  endedWithUnfinishedTurn(id: string): boolean {
    const conversation = this.get(id)
    const stage = this.store.stages(id).at(-1)
    return !!stage && this.chats.endedWithUnfinishedTurn(this.chatStage(conversation, stage))
  }

  // A chat stage's items, live or rebuilt from its log; none once the stage is gone.
  stageChatItems(id: string, stageId: string): ChatItem[] {
    const conversation = this.store.get(id)
    const stage = conversation ? this.store.stages(id).find((each) => each.id === stageId) : undefined
    const items = conversation && stage ? this.chats.items(this.chatStage(conversation, stage)) : []
    return items
  }

  // Who ran a chat stage, for what, and on which model as its state item last said; null once gone.
  stageFacts(id: string, stageId: string): { taskId: string | null; agent: AgentKind; model: string | null } | null {
    const conversation = this.store.get(id)
    const stage = conversation ? this.store.stages(id).find((each) => each.id === stageId) : undefined
    if (!conversation || !stage) return null
    const state = this.stageChatItems(id, stageId).findLast((item) => item.kind === 'state')
    return { taskId: conversation.taskId ?? null, agent: stage.agent, model: state?.kind === 'state' ? state.model : null }
  }

  costBaseline(id: string): CostBaseline {
    const source = this.get(id)
    const conversation = source.helperOf ? this.get(source.helperOf) : source
    const stage = this.store.stages(conversation.id).at(-1)
    const state = stage ? this.stageChatItems(conversation.id, stage.id).findLast((item) => item.kind === 'state') : undefined
    const model = state?.kind === 'state' ? state.billingModel ?? state.model : conversation.chatOptions?.model ?? null
    const context = state?.kind === 'state' ? state.context?.used ?? null : null
    // A provider's plan is not priced like the agent's own models, even where a name matches.
    return { model, context, price: stage?.route ? null : modelPrice(agentDescriptor(conversation.agent).prices, model, Date.now()) }
  }

  // Every chat stage of every conversation, task chats included, oldest first.
  chatStageRefs(): ChatStageRef[] {
    return this.store.list().flatMap((conversation) => this.store.stages(conversation.id)
      .map((stage) => ({ conversationId: conversation.id, taskId: conversation.taskId ?? null, stageId: stage.id, agent: stage.agent, ended: stage.endedAt !== null })))
  }

  supportsImageInput(id: string): boolean {
    const conversation = this.get(id)
    const route = this.store.activeStage(id)?.route
    const model = route?.models.find((model) => model.id === (conversation.chatOptions?.model ?? route.defaultModel))
    return model?.images !== false && this.chats.supportsImageInput(id)
  }

  // Each image once, checked to be in the store before the agent is asked to look at it.
  private async chatImages(ids: readonly string[]): Promise<ChatImage[]> {
    const images: ChatImage[] = []
    for (const id of new Set(ids)) {
      const info = await this.attachments.info(id)
      if (!info) throw new Rejection('attachment-not-found', `no image ${id}`)
      images.push({ id, width: info.width, height: info.height })
    }
    return images
  }

  moveQueued(id: string, ref: string, direction: 'up' | 'down'): void {
    this.get(id)
    this.chats.moveQueued(id, ref, direction)
  }

  cancelQueued(id: string, ref?: string, requireQueued = false): void {
    const conversation = this.get(id)
    if (requireQueued && ref && this.store.stages(id).some((stage) => this.chats.queueEditRecorded(this.chatStage(conversation, stage), ref))) return
    if (requireQueued && this.chats.activity(id) === null) {
      throw new Rejection('chat-nothing-queued', 'the message is no longer waiting in the queue')
    }
    this.chats.cancelQueued(id, ref, requireQueued)
    if (ref) this.scheduledPrompts.get(id)?.delete(ref)
    else this.scheduledPrompts.delete(id)
  }

  async sendQueued(id: string, ref?: string, now = false): Promise<void> {
    this.gitSending.set(id, (this.gitSending.get(id) ?? 0) + 1)
    try {
      await this.gitGuard?.(this.get(id).projectPaths)
      await this.chats.sendQueued(id, ref, now)
    } finally { const pending = (this.gitSending.get(id) ?? 1) - 1; if (pending) this.gitSending.set(id, pending); else this.gitSending.delete(id) }
  }

  // Asks the user, in the running chat, whether the browser may open a site; the card stays
  // until they answer, the agent leaves, or the turn is interrupted.
  askHost(id: string, host: string, url: string): Promise<ChatDecision | typeof ALLOW_SITE_ALWAYS> {
    // With no agent left in the conversation, what takes its tab elsewhere is the user or the page
    // itself (a form's redirect), which the gate is not there to stop; and there is no chat to ask
    // in, so asking would refuse it and leave the tab on a blank error page.
    if (!this.store.get(id)?.sessionId && !this.launching.has(id)) return Promise.resolve('allow')
    const requestId = this.chats.ask(id, { kind: 'browser-host', host, url })
    return new Promise((resolve, reject) => this.asks.set(requestId, {
      resolve: (answer) => resolve(answer.choice === ALLOW_SITE_ALWAYS && answer.decision !== 'deny' ? ALLOW_SITE_ALWAYS : answer.decision),
      reject
    }))
  }

  // Asks the user, in the running chat, whether a command the agent wants may run in a terminal
  // of its own; the same card, and the same answers, as a site the browser would open.
  askTerminal(id: string, command: string, cwd: string): Promise<ChatDecision> {
    const requestId = this.chats.ask(id, { kind: 'terminal-run', command, cwd })
    return new Promise((resolve, reject) => this.asks.set(requestId, { resolve: (answer) => resolve(answer.decision), reject }))
  }

  // Asks the user, in the running chat, whether the agent may open the pull request it drafted
  // (its title, and branch → base); the same card and answers again.
  askPullRequest(id: string, title: string, detail: string): Promise<ChatDecision> {
    const requestId = this.chats.ask(id, { kind: 'pull-request', title, detail })
    return new Promise((resolve, reject) => this.asks.set(requestId, { resolve: (answer) => resolve(answer.decision), reject }))
  }

  // A question of Antumi's answered as cancelled (the agent went, the stage was replayed) has
  // nobody left to tell; its waiter learns so here.
  private settleAsks(items: readonly ChatItem[]): void {
    for (const item of items) {
      if (item.kind !== 'approval' || item.resolution !== 'cancelled' || !isAntumiRequest(item.requestId)) continue
      this.asks.get(item.requestId)?.reject(new Rejection('chat-request-gone', 'the question was withdrawn'))
      this.asks.delete(item.requestId)
    }
  }

  // A run nobody watches starting here, or going on (see unattended).
  // waits: its agent is one the user holds to a mode that asks, so nothing is answered for them.
  markUnattended(id: string, mode: UnattendedMode, permission: ChatPermissionMode, waits = false): void {
    this.unattended.set(id, waits ? { permission, waits: true } : { mode, permission })
  }

  // The same for a run that does not go as a mode says (runScheduled's held): it only reads, or it
  // waits for the user in the mode they hold its agent to.
  markHeld(id: string, held: { permission: ChatPermissionMode; reads?: 'only'; waits?: true }): void {
    this.unattended.set(id, heldRun(held))
  }

  // A task's chat no longer runs as the saved agent it began as: the task was given to another, or to none.
  dropProfile(id: string): void {
    if (!this.get(id).profile) return
    this.store.clearProfile(id)
    this.changed(this.get(id))
  }

  private installUnattended(id: string, run: UnattendedRun): () => void {
    const previous = this.unattended.get(id)
    this.unattended.set(id, run)
    return () => {
      if (this.unattended.get(id) !== run) return
      if (previous) this.unattended.set(id, previous)
      else this.unattended.delete(id)
    }
  }

  // Whether nobody watches the run it is in now: what its agent decides there, the user has not seen.
  isUnattended(id: string): boolean {
    return this.unattended.has(id) || Boolean(this.automaticInvestigation?.unattended?.(id))
  }

  // The mode a run nobody watches starts a new chat of `agent` in, by what its model takes there.
  // Agents without a native bypass mode (e.g. Hermes, Kiro) fall back to their unattended careful
  // mode when the global unattended preference is bypass; remaining prompts still follow run.mode.
  async unattendedStartMode(agent: AgentKind, mode: UnattendedMode, model?: string | null, providerId?: string): Promise<ChatPermissionMode> {
    const configured = providerId ? this.providers?.get(providerId) : null
    const onProvider = Boolean(configured && providerEndpoint(configured, agent))
    const backend = await adapterOf(agent).resolveBackend?.(onProvider)
    // Whether it can allow everything takes no catalog: only auto hangs on the model.
    const bypass = agentBypassMode(agent)
    if (mode === 'bypass' && startModes(agent, undefined, backend, onProvider).includes(bypass)) return bypass
    const catalog = await this.chatCatalog(agent, onProvider ? providerId : undefined)
    const permission = unattendedPermission(agent, mode, startModes(agent, this.catalogModel(agent, catalog, model, onProvider), backend, onProvider))
    if (!permission) throw new Rejection('chat-option-invalid', `${agent} has no mode an unattended run can work in`)
    return permission
  }

  // The modes a new conversation of `agent` can start in where it would run now, as
  // validateStartOptions takes them: on its backend and provider, with auto where its model takes
  // it. model: the one it would run, null for its default; left out, the catalog is not read, and
  // auto counts only where the agent always has it.
  async startModesFor(agent: AgentKind, providerId?: string, model?: string | null): Promise<ChatPermissionMode[]> {
    const configured = providerId ? this.providers?.get(providerId) : null
    const onProvider = Boolean(configured && providerEndpoint(configured, agent))
    const backend = await adapterOf(agent).resolveBackend?.(onProvider)
    if (model === undefined || !needsCatalogForMode(agent, 'auto', backend, onProvider)) return startModes(agent, undefined, backend, onProvider)
    const catalog = await this.chatCatalog(agent, onProvider ? providerId : undefined).catch(() => null)
    return startModes(agent, this.catalogModel(agent, catalog, model, onProvider), backend, onProvider)
  }

  async interactiveRepairMode(agent: AgentKind): Promise<ChatPermissionMode> {
    const backend = await adapterOf(agent).resolveBackend?.()
    const offered = startModes(agent, undefined, backend)
    const mode = offered.find((each) => each === 'ask') ?? offered.find((each) => each === 'acceptEdits')
    if (!mode) throw new Rejection('chat-option-invalid', '当前 Agent 无法以确认权限开始执行，请调整任务方案')
    return mode
  }

  // The same for a conversation's chat: of the modes its stage offers, else as it would start.
  private async unattendedChatMode(conversation: Conversation, mode: UnattendedMode): Promise<ChatPermissionMode> {
    const starting = () => this.unattendedStartMode(conversation.agent, mode, this.store.chatOptions(conversation.id)[conversation.agent]?.model, this.catalogProvider(conversation, conversation.agent))
    // Allowing everything is the agent's to offer, not the running stage's: one started without it
    // is started again in it (runScheduled).
    if (mode === 'bypass') return starting()
    const stage = this.store.stages(conversation.id).at(-1)
    const state = stage?.agent === conversation.agent ? this.chats.items(this.chatStage(conversation, stage)).findLast((item) => item.kind === 'state') : undefined
    const offered = state?.kind === 'state' ? unattendedPermission(conversation.agent, mode, state.permissionModes) : null
    return offered ?? starting()
  }

  // The user acting in the conversation: what its agent asks from now on waits for them.
  attend(id: string): void {
    this.unattended.delete(id)
    for (const [key, timer] of this.heldQuestions) {
      if (!key.startsWith(`${id}:`)) continue
      clearTimeout(timer)
      this.heldQuestions.delete(key)
    }
  }

  // The user answering a request: they are here (attend), unless it is a question a run nobody
  // watches held for them, which is no sign they stay, so the run goes on unattended.
  userAnswers(id: string, requestId: string): void {
    const stage = this.store.activeStage(id)
    if (!stage || !this.heldQuestions.has(`${id}:${stage.id}:${requestId}`)) this.attend(id)
  }

  // Answered before ChatHost works out whether the stage waits on the user, so a run nobody
  // watches never shows, or notifies, as waiting: respond applies its answer at once. A question
  // is the exception: only the user can settle what the agent cannot tell, so it waits and
  // notifies as any would, and is answered for them only once nobody has.
  // An automatic investigation is such a run for as long as it owns its conversation, restarts included.
  private answerUnattended(conversationId: string, items: readonly ChatItem[]): void {
    if (!items.some((item) => item.kind === 'approval' || item.kind === 'question')) return
    const run = this.unattended.get(conversationId) ?? this.automaticInvestigation?.unattended?.(conversationId)
    if (!run || run.waits) return
    for (const item of items) {
      if (item.kind !== 'approval' && item.kind !== 'question') continue
      const answer = unattendedAnswer(item, run.mode, run.reads, run.reads && item.kind === 'approval' ? this.approvedCommand(conversationId, items, item) : null)
      const key = `${conversationId}:${item.stageId}:${item.requestId}`
      if (!answer || this.autoAnswered.has(key)) continue
      this.autoAnswered.add(key)
      if (item.kind === 'question') {
        const timer = setTimeout(() => {
          this.heldQuestions.delete(key)
          this.answerFor(conversationId, item.stageId, item.requestId, answer)
        }, this.questionWaitMs)
        timer.unref()
        this.heldQuestions.set(key, timer)
        continue
      }
      // An approved plan is carried out in the run's mode, not the one approving leaves it in.
      const after = item.kind === 'approval' && isPlanApproval(item) && answer.decision !== 'deny' ? async () => {
        if (this.store.activeStage(conversationId)?.id === item.stageId) await this.chats.setOption(conversationId, 'permissionMode', run.permission)
      } : undefined
      this.answerFor(conversationId, item.stageId, item.requestId, answer, after)
    }
  }

  // An agent the user allows everything, on an agent with no mode for that, is answered for where
  // someone watches as well (answersAttended): its approvals, never a plan or a question, which are
  // the user's to answer. A run nobody watches is answered above.
  private answerAllowed(conversationId: string, items: readonly ChatItem[]): void {
    if (!items.some((item) => item.kind === 'approval') || this.unattended.has(conversationId)) return
    const conversation = this.store.get(conversationId)
    const profile = conversation?.profile && !isLocked(conversation) ? this.profileFor?.(conversation.profile.id) : null
    const stage = profile ? this.store.stages(conversationId).at(-1) : undefined
    if (!conversation || !profile || !stage || stage.agent !== profile.agent) return
    const state = this.chats.items(this.chatStage(conversation, stage)).findLast((item) => item.kind === 'state')
    if (state?.kind !== 'state' || !answersAttended(profile, state.permissionMode, state.permissionModes)) return
    for (const item of items) {
      if (item.kind !== 'approval' || item.resolution !== null || isPlanApproval(item)) continue
      const key = `${conversationId}:${item.stageId}:${item.requestId}`
      if (this.autoAnswered.has(key)) continue
      this.autoAnswered.add(key)
      const choice = item.choices?.find((each) => each.decision === 'allow')
      this.answerFor(conversationId, item.stageId, item.requestId, { decision: 'allow', ...(choice ? { choice: choice.id } : {}) })
    }
  }

  // The full command an approval asks about, from its tool's card: its title holds only the first
  // line. A card shows a command as the command, or, under a name an ACP dialect gave it, as JSON.
  private approvedCommand(conversationId: string, items: readonly ChatItem[], approval: Extract<ChatItem, { kind: 'approval' }>): string | null {
    if (!approval.toolItemId) return null
    const stage = this.store.stages(conversationId).find((each) => each.id === approval.stageId)
    const tool = items.find((each) => each.id === approval.toolItemId)
      ?? (stage ? this.chats.items(this.chatStage(this.get(conversationId), stage)).find((each) => each.id === approval.toolItemId) : undefined)
    if (tool?.kind !== 'tool' || tool.input === null) return null
    if (!tool.input.startsWith('{')) return tool.input
    try { return z.looseObject({ command: z.string() }).safeParse(JSON.parse(tool.input)).data?.command ?? null } catch { return null }
  }

  // Whatever an agent locked down for a chat platform's asker asks for is refused at once: nobody
  // there may grant it, and the user is not asked on a stranger's behalf. A question is refused the
  // same way, so the agent says what it could not settle instead of waiting.
  private refuseForChannel(conversationId: string, items: readonly ChatItem[]): void {
    if (!items.some((item) => channelAnswer(item)) || !isLocked(this.store.get(conversationId) ?? {})) return
    for (const item of items) {
      const answer = channelAnswer(item)
      if (!answer || (item.kind !== 'approval' && item.kind !== 'question')) continue
      const key = `${conversationId}:${item.stageId}:${item.requestId}`
      if (this.autoAnswered.has(key)) continue
      this.autoAnswered.add(key)
      this.answerFor(conversationId, item.stageId, item.requestId, answer)
    }
  }

  // An agent asking to use one of Antumi's own tools is answered for the user (antumiToolAnswer),
  // last: a run nobody watches and a conversation locked for a chat platform have been answered by
  // their own rules above, which this leaves as they are.
  private answerAntumiTools(conversationId: string, items: readonly ChatItem[]): void {
    for (const item of items) {
      const answer = antumiToolAnswer(item)
      if (!answer || item.kind !== 'approval') continue
      const key = `${conversationId}:${item.stageId}:${item.requestId}`
      if (this.autoAnswered.has(key)) continue
      this.autoAnswered.add(key)
      this.answerFor(conversationId, item.stageId, item.requestId, answer)
    }
  }

  // A question its agent asks in a conversation opened for a chat platform's asker, while nobody
  // watches it, is answered at once: nobody there can see it, so waiting only runs the turn out.
  // Once the user acts in it (attend), a question is theirs as in any conversation.
  private answerOpenChannel(conversationId: string, items: readonly ChatItem[]): void {
    if (!items.some((item) => openChannelAnswer(item)) || !this.unattended.has(conversationId)) return
    const conversation = this.store.get(conversationId)
    if (!conversation?.channel || isLocked(conversation)) return
    for (const item of items) {
      const answer = openChannelAnswer(item)
      if (!answer || item.kind !== 'question') continue
      const key = `${conversationId}:${item.stageId}:${item.requestId}`
      if (this.autoAnswered.has(key)) continue
      this.autoAnswered.add(key)
      this.answerFor(conversationId, item.stageId, item.requestId, answer)
    }
  }

  // A plan the agent of a task a conversation handed out waits on is carried out in the mode the
  // task runs in (planRun): its planning waits on nobody, the user judges the result at review.
  // Approved plainly first, which is the lowest mode an agent goes on in, so it never runs above
  // that mode even where switching fails.
  private planRun: ((conversation: Conversation) => ChatPermissionMode | null) | null = null
  setPlanRun(planRun: (conversation: Conversation) => ChatPermissionMode | null): void { this.planRun = planRun }
  private carryOutPlans(conversationId: string, items: readonly ChatItem[]): void {
    const plans = items.filter((item) => item.kind === 'approval' && isPlanApproval(item) && item.resolution === null && !this.autoAnswered.has(`${conversationId}:${item.stageId}:${item.requestId}`))
    const conversation = plans.length && this.planRun ? this.store.get(conversationId) : null
    const mode = conversation ? this.planRun?.(conversation) : null
    if (!mode) return
    for (const item of plans) {
      if (item.kind !== 'approval') continue
      this.autoAnswered.add(`${conversationId}:${item.stageId}:${item.requestId}`)
      this.answerFor(conversationId, item.stageId, item.requestId, { decision: 'allow' }, () => this.chats.setOption(conversationId, 'permissionMode', mode))
    }
  }
  // Whether a task's conversation works for the conversation that handed the task out, and asks it.
  private handedOutTask: ((conversation: Conversation) => boolean) | null = null
  setHandedOutTask(handedOut: (conversation: Conversation) => boolean): void { this.handedOutTask = handedOut }
  // The note a caller's message carries of what it handed out (WorkNotes); and whether it may
  // hand code work out as board tasks, which its instructions then say.
  private workNotes: { note(id: string): { text: string; signature: string } | null; told(id: string, signature: string): void } | null = null
  setWorkNotes(notes: NonNullable<ConversationService['workNotes']>): void { this.workNotes = notes }
  private handsOutTasks = false
  setHandsOutTasks(handsOut: boolean): void { this.handsOutTasks = handsOut }

  // Whether an approval its agent asked for waits on the user now: open, and none Antumi answers.
  awaitsApproval(id: string): boolean {
    const conversation = this.store.get(id)
    const stage = conversation?.sessionId ? this.store.activeStage(id) : null
    if (!conversation || !stage) return false
    return this.chats.items(this.chatStage(conversation, stage)).some((item) =>
      item.kind === 'approval' && item.resolution === null && !this.autoAnswered.has(`${id}:${item.stageId}:${item.requestId}`))
  }

  private answerFor(conversationId: string, stageId: string, requestId: string, answer: ChatAnswer, after?: () => Promise<unknown>): void {
    void this.respond(conversationId, requestId, answer, stageId).then(after).catch((error: unknown) => {
      this.wire?.record(conversationId, stageId, [{ dir: 'note', text: JSON.stringify({ event: 'unattended-answer-failed', requestId, error: error instanceof Error ? error.message : String(error) }) }])
    })
  }

  pendingRemoteRequest(id: string, stageId: string, requestId: string): Extract<ChatItem, { kind: 'approval' | 'question' }> | null {
    const conversation = this.get(id)
    const stage = this.store.activeStage(id)
    if (!conversation.sessionId || stage?.id !== stageId) return null
    const item = this.chats.items(this.chatStage(conversation, stage)).find((item) =>
      (item.kind === 'approval' || item.kind === 'question') && item.requestId === requestId && item.resolution === null)
    return item?.kind === 'approval' || item?.kind === 'question' ? item : null
  }

  async respond(id: string, requestId: string, answer: ChatAnswer, expectedStageId?: string): Promise<void> {
    const active = this.store.activeStage(id)
    if (expectedStageId !== undefined && active?.id !== expectedStageId) throw new Rejection('chat-request-gone', 'the question belongs to an earlier stage')
    const key = `${id}:${active?.id}:${requestId}`
    clearTimeout(this.heldQuestions.get(key))
    this.heldQuestions.delete(key)
    const conversation = this.get(id)
    if (isHelper(conversation)) {
      const stage = this.store.activeStage(id)
      const request = stage ? this.chats.items(this.chatStage(conversation, stage)).find((item) => item.kind === 'approval' && item.requestId === requestId) : null
      const choice = request?.kind === 'approval' ? request.choices?.find((item) => item.id === answer.choice) : null
      if (answer.decision === 'allowForSession' || (answer.mode && !helperAllowsMode(answer.mode)) || choice?.grants.some((grant) => grant.behavior === 'allow')) throw new Rejection('chat-option-invalid', '小助手的写操作需要逐次批准')
    }
    if (isAntumiRequest(requestId)) {
      const resolution = answer.decision === 'allow' ? 'allowed' : answer.decision === 'allowForSession' ? 'allowedForSession' : 'denied'
      this.chats.answer(id, requestId, resolution, answer.message, answer.choice)
      this.asks.get(requestId)?.resolve(answer)
      this.asks.delete(requestId)
      return
    }
    const stage = this.store.activeStage(id)
    const item = conversation.taskId && stage
      ? this.chats.items(this.chatStage(conversation, stage)).find((each) => each.kind === 'approval' && each.requestId === requestId)
      : undefined
    await this.chats.respond(id, requestId, answer)
    if (stage && this.store.activeStage(id)?.id !== stage.id) return
    if (stage && adapterOf(stage.agent).turns?.denialAsMessage && answer.decision === 'deny' && answer.message) await this.chats.send(id, answer.message, [], true)
    if (conversation.taskId && stage && item?.kind === 'approval' && isPlanApproval(item) && item.detail && answer.decision !== 'deny') {
      this.emit({ type: 'planApproved', taskId: conversation.taskId, plan: { markdown: item.detail, agent: stage.agent, stageId: stage.id, requestId } })
    }
  }

  // Once the turn an interrupt stopped has ended, and an agent stopped with it has gone, so what is
  // sent next starts a turn of its own; or after timeoutMs, when the agent never says.
  settled(id: string, timeoutMs = SETTLE_TIMEOUT_MS): Promise<void> {
    this.get(id)
    if (this.turnSettled(id)) return Promise.resolve()
    return new Promise((resolve) => {
      const waiting = this.settleWaiters.get(id) ?? new Set<() => void>()
      const done = () => {
        clearTimeout(timer)
        waiting.delete(done)
        if (!waiting.size) this.settleWaiters.delete(id)
        resolve()
      }
      const timer = setTimeout(done, timeoutMs)
      timer.unref()
      waiting.add(done)
      this.settleWaiters.set(id, waiting)
    })
  }

  matchesInterruptTurn(id: string, sessionId: string, key: string): boolean {
    const current = this.get(id)
    return current.sessionId === sessionId && current.chat?.interruptTurnKey === key
  }

  async interrupt(id: string, target?: { sessionId: string; interruptTurnKey: string }): Promise<void> {
    if (target) {
      if (!this.matchesInterruptTurn(id, target.sessionId, target.interruptTurnKey)) return
      this.chats.cancelAsks(id)
      // A failed write is not consent to end this process. Only the explicit follow-up may do so.
      await this.chats.interrupt(id)
      return
    }
    if (this.launching.get(id)?.opening) {
      await this.stop(id)
      return
    }
    const current = this.get(id)
    this.chats.cancelAsks(id)
    const grace = adapterOf(current.agent).turns?.stopAfterCancel
    if (!grace || !current.sessionId) {
      try { await this.chats.interrupt(id) }
      catch {
        if (!current.sessionId || this.get(id).sessionId !== current.sessionId) return
        await this.stop(id)
      }
      return
    }
    await this.stopAfterCancel(current.sessionId, grace, () => this.chats.interrupt(id))
  }

  async stopBackground(id: string, itemId: string): Promise<void> {
    this.get(id)
    await this.chats.stopBackground(id, itemId)
  }

  // A plugin's card (chat.card) after what the conversation shows now, in its newest stage: for the
  // user alone, so nothing starts, wakes or is sent to the agent. A conversation with no stage yet,
  // or whose newest was taken back by an edit, has nowhere to show it.
  async addPluginCard(id: string, card: { plugin: string; view: PluginView; fallback: string }): Promise<string> {
    return this.serially(id, async () => {
      const conversation = this.get(id)
      const stage = this.store.stages(id).at(-1)
      if (!stage || stage.rewoundAt != null) throw new Rejection('conversation-not-started', '这个会话还没有开始，没有地方放卡片；等用户发出第一条消息、会话开始后再试')
      const itemId = `plugin-card:${randomUUID()}`
      this.chats.addItem(this.chatStage(conversation, stage), { id: itemId, stageId: stage.id, revision: 1, at: Date.now(), kind: 'pluginCard', plugin: card.plugin, view: card.view, fallback: card.fallback })
      return itemId
    })
  }

  async retryTurn(id: string, stageId: string, itemId: string, task?: { resume: () => Promise<unknown>; checkSend: () => void }, syncOnly = false): Promise<void> {
    this.cancelStreamIdleRetry(id, true)
    await this.serially(id, async () => {
      const conversation = this.get(id)
      const { agent } = conversation
      const stage = this.store.stages(id).find((candidate) => candidate.id === stageId)
      if (!stage) throw new Rejection('stage-not-found', `no chat stage ${stageId}`)
      const origin = this.chatStage(conversation, stage)
      const log = ChatLog.of(this.sessionsRoot, id, stageId)
      const { records } = log.read()
      const attempt = records.findLast((record) => record.dir === 'retry' && record.noticeId === itemId)
      const items = this.chats.items(origin)
      const notice = items.find((item) => item.id === itemId)
      const confirmed = () => this.chats.updateNotice(origin, {
        dir: 'note', at: Date.now(), id: itemId, level: 'info', text: '这条消息已在重新连接后送达。', action: null
      })
      if (attempt?.dir === 'retry') {
        const delivery = this.delegationReceipt(id, attempt.ref)
        if (delivery === 'submitted') {
          if (notice?.kind === 'notice' && notice.action) confirmed()
          return
        }
        if (delivery === 'uncertain') {
          throw new Rejection('delivery-uncertain', '重试消息的提交结果尚未确认，请查看本轮输出。')
        }
      }
      if (notice?.kind !== 'notice' || notice.action?.kind !== 'retryTurn') {
        throw new Rejection('chat-item-not-found', `no retry action ${itemId}`)
      }
      const action = notice.action
      if (syncOnly) {
        if (action.sync) this.chats.updateNotice(origin, {
          dir: 'note', at: Date.now(), id: notice.id, level: 'warning',
          text: '重试消息未送达，可以再次重试。', action: { kind: 'retryTurn', userItemId: action.userItemId }
        })
        return
      }
      const user = items.find((item) => item.id === action.userItemId)
      if (user?.kind !== 'user') throw new Rejection('chat-item-not-found', 'the message to retry is no longer available')
      const ref = user.id.slice(2)
      const undelivered = this.chats.undelivered(origin, ref)
      if (!adapterOf(agent).turns?.retryByRestart && !undelivered) throw new Rejection('chat-option-invalid', `${agent} turns cannot reconnect this way`)
      if (undelivered) {
        const delivery = this.delegationReceipt(id, ref)
        if (delivery === 'submitted') {
          confirmed()
          return
        }
        if (delivery === 'uncertain') throw new Rejection('delivery-uncertain', '重试消息的提交结果尚未确认，请查看本轮输出。')
      }
      this.writable(id)
      if (conversation.taskId && !task) throw new Rejection('task-conversation')

      // A notice owns one attempt, including across stops and restarts of core.
      const attemptRef = attempt?.dir === 'retry' ? attempt.ref : undelivered ? ref : randomUUID()
      if (!attempt) log.append([{ dir: 'retry', at: Date.now(), noticeId: itemId, ref: attemptRef }])
      const silent = this.chats.silentTurn(id)
      if (action.stop && silent !== null && `u:${silent}` === action.userItemId) await this.interrupt(id)
      const active = this.get(id)
      if (active.sessionId) await this.agentStops.get(active.sessionId)
      const ready = this.get(id)
      if (ready.sessionId && !this.chats.idle(id)) throw new Rejection('chat-busy', `${agent} is already working on another turn`)
      if (ready.sessionId) await this.stop(id)
      if (task) await task.resume()
      else await this.start(id, agent, '', false, { planOnly: ready.planOnly })
      try {
        const marked = records.findLast((record) => (record.dir === 'out' || record.dir === 'queue') && record.ref === ref && record.literalSlashPrompt !== undefined)
        const literal = marked?.dir === 'out' || marked?.dir === 'queue' ? marked.literalSlashPrompt : undefined
        // Old logs can still identify quotes and leading references after removing core's notes.
        const originalText = withoutMessageNotes(user.text)
        const literalSlashPrompt = literal ?? isLiteralSlashPrompt(originalText, chatReferencesIn(user.text, originalText, user.references))
        await this.sendNow(id, user.text, user.images.map((image) => image.id), { beforeSend: task?.checkSend, retry: { literalSlashPrompt } }, attemptRef, user.references)
      } catch (error) {
        if (error instanceof Rejection && error.reason === 'delivery-uncertain') {
          this.chats.updateNotice(origin, {
            dir: 'note', at: Date.now(), id: itemId, level: 'warning',
            text: '重试消息的提交结果尚未确认，请同步状态或查看本轮输出。',
            action: { kind: 'retryTurn', userItemId: action.userItemId, sync: true }
          })
        }
        throw error
      }
      confirmed()
    })
  }

  // The newest chat stages' items, oldest first; `before` pages further back. With a limit, only
  // the newest that many (limitChatPage). beforeItem: stage `before` up to that item comes first,
  // where a page cut that stage short goes on (resume).
  chatPage(id: string, before?: string, limit?: number, beforeItem?: string): { items: ChatItem[]; before: string | null; truncated?: boolean; resume?: { stage: string; item: string } } {
    const conversation = this.get(id)
    const stages = this.store.stages(id)
    const until = before === undefined ? stages.length : stages.findIndex((stage) => stage.id === before)
    if (until < 0) throw new Rejection('stage-not-found', `no chat stage ${before}`)
    const pages: ChatItem[][] = []
    const most = Math.min(limit ?? CHAT_PAGE_ITEMS, CHAT_PAGE_ITEMS)
    let count = 0
    let index = until
    if (beforeItem !== undefined && index < stages.length) {
      const items = this.chats.items(this.chatStage(conversation, stages[index]!))
      const at = items.findIndex((item) => item.id === beforeItem)
      if (at < 0) throw new Rejection('chat-item-not-found', `no chat item ${beforeItem} in stage ${before}`)
      pages.push(items.slice(0, at))
      count = at
    }
    while (index > 0 && (pages.length === 0 || count < most)) {
      index--
      const items = this.chats.items(this.chatStage(conversation, stages[index]!))
      pages.unshift(items)
      count += items.length
    }
    if (limit === undefined || count <= limit) return { items: pages.flat(), before: index > 0 ? stages[index]!.id : null }
    const cut = limitChatPage(pages, index, limit, (item) => item.kind === 'state')
    return {
      items: cut.items, before: cut.first > 0 ? stages[cut.first]!.id : null,
      ...(cut.resume ? { truncated: true, resume: { stage: stages[cut.first]!.id, item: cut.resume.id } } : {})
    }
  }

  async stop(id: string): Promise<Conversation> {
    // A user stop cancels the pending continuation. The attempt count is kept: only a new message
    // or a completed turn starts the count over.
    this.cancelStreamIdleRetry(id, false)
    this.deferredOpenings.delete(id)
    const pending = this.launching.get(id)
    if (pending) {
      const { opening } = pending
      if (!opening) throw new Rejection('conversation-running')
      opening.stop ??= this.stopAgent(opening.sessionId).then(() => opening.abort.abort()).catch((error: unknown) => {
        opening.stop = null
        throw error
      })
      await opening.stop
      await pending.finished
      return this.get(id)
    }
    let current = this.get(id)
    if (!current.sessionId && this.store.pendingLaunch(id)) {
      const listedAt = Date.now()
      await this.recoverPendingLaunch(id, (await this.daemon.request('list', {})).sessions, listedAt, true)
      current = this.get(id)
    }
    if (current.sessionId) await this.stopAgent(current.sessionId)
    if (this.store.pendingLaunch(id)) throw new Rejection('chat-stop-timeout', '尚未确认智能体已停止，请重试')
    if (current.sessionId) await this.importHooks?.after(id)
    return this.get(id)
  }

  private stopAgent(sessionId: string, grace?: CancelGrace, cancel?: () => Promise<void>): Promise<void> {
    const pending = this.agentStops.get(sessionId)
    if (pending) return pending
    if (!this.store.bySession(sessionId)) return Promise.resolve()
    const exited = new Promise<void>((resolve) => this.exitWaiters.set(sessionId, resolve))
    this.stopping.add(sessionId)
    const stopping = Promise.resolve().then(async () => {
      if (!this.store.bySession(sessionId)) return
      // The grace starts even if the cancel write's acknowledgement is delayed.
      if (cancel) void cancel().catch(() => {})
      if (grace && await settles(exited, grace.cancelGraceMs)) return
      if (!this.store.bySession(sessionId)) return
      await this.killWhileStopping(sessionId, false)
      if (!this.store.bySession(sessionId) || await settles(exited, grace?.termGraceMs ?? STOP_GRACE_MS)) return
      await this.killWhileStopping(sessionId, true)
      if (this.store.bySession(sessionId) && !(await settles(exited, KILL_GRACE_MS))) {
        throw new Rejection('chat-stop-timeout', '尚未确认智能体已停止，请重试')
      }
    }).finally(() => {
      this.exitWaiters.delete(sessionId)
      this.stopping.delete(sessionId)
      this.agentStops.delete(sessionId)
    })
    this.agentStops.set(sessionId, stopping)
    return stopping
  }

  private async killWhileStopping(sessionId: string, force: boolean): Promise<void> {
    try {
      await this.daemon.request('kill', { sessionId, ...(force ? { force: true } : {}) })
    } catch (error) {
      if (error instanceof Rejection && error.reason === 'session-not-found') this.handleExit(sessionId, null)
      else if (!force) throw error
    }
  }

  private async stopAfterCancel(sessionId: string, grace: CancelGrace, cancel?: () => Promise<void>): Promise<void> {
    try {
      await this.stopAgent(sessionId, grace, cancel)
    } catch (error) {
      if (!(error instanceof Rejection && error.reason === 'chat-stop-timeout')) throw error
    }
  }

  async delete(id: string): Promise<void> {
    this.free(id)
    await this.remove(id)
  }

  // Lets the images a deleted conversation used go, unless something else still refers to them.
  useAttachmentSweeper(sweeper: Pick<AttachmentSweeper, 'mentionedBy' | 'sweep'>): void {
    this.sweeper = sweeper
  }

  // A task's chat goes with its task; the worktrees it worked in stay.
  async deleteForTask(taskId: string): Promise<void> {
    const conversation = this.store.byTask(taskId)
    if (conversation) await this.remove(conversation.id)
  }

  // Lets a task's agent go, as a task given up or closed no longer needs it.
  async stopForTask(taskId: string): Promise<void> {
    const conversation = this.store.byTask(taskId)
    if (conversation) await this.callCleanup?.(conversation.id)
    if (conversation && (conversation.sessionId || this.store.pendingLaunch(conversation.id))) await this.stop(conversation.id)
  }

  private async remove(id: string): Promise<void> {
    this.deferredOpenings.delete(id)
    if (this.configurationChanges.has(id)) throw new Rejection('chat-busy')
    if (this.launching.has(id)) throw new Rejection('conversation-running')
    this.fetchingIssues.delete(id)
    this.retiring.add(id)
    this.attend(id)
    this.scheduledPrompts.delete(id)
    try {
      const current = this.get(id)
      await this.callCleanup?.(id)
      const helper = this.store.helper(id)
      if (helper) await this.remove(helper.id)
      for (const child of this.store.children(id)) await this.remove(child.id)
      if (current.sessionId || this.store.pendingLaunch(id)) await this.stop(id)
      // What the agent started on the home goes before the home does: a gateway still running under it would
      // keep serving on the key this conversation started it with. One that will not come down keeps its home,
      // since its files are still under it.
      let released = true
      const agents = new Set(this.store.stages(id).map((stage) => stage.agent))
      // The agent the conversation runs on now, even where a failed start left no stage of its own behind.
      agents.add(current.agent)
      for (const agent of agents) {
        if (!(await this.releaseLaunchHome(agent, id, this.store.latestStage(id, agent), 'delete'))) released = false
      }
      // Read before the logs go: what else still refers to these is for the sweep to say.
      const mentioned = await this.sweeper?.mentionedBy(id).catch(() => null)
      const directory = path.join(this.sessionsRoot, id)
      await rm(path.join(directory, 'handoffs'), { recursive: true, force: true })
      await rm(this.previewRoot(id).path, { recursive: true, force: true })
      await rm(path.join(directory, 'stages'), { recursive: true, force: true })
      await rm(path.join(directory, 'antigravity-provider'), { recursive: true, force: true })
      if (released) await rm(path.join(directory, 'hermes-home'), { recursive: true, force: true })
      await rm(WireLog.directory(this.sessionsRoot, id), { recursive: true, force: true })
      // A confirmed exit may already be removing its launch files. Wait before trying to remove
      // their parent; a Windows sweep cannot tell that this known process has finished.
      await this.launchReleases.get(id)
      // Only folders no process is shown to use; the others stay until one is.
      await this.settleLaunches().catch((error: unknown) => console.error('[antumi-core] settling launch files failed', error))
      await rmdir(launchRoot(this.sessionsRoot, id)).catch(() => {})
      // The folder goes too, unless it still holds the workspace Antumi made, which stays.
      await rmdir(directory).catch(() => {})
      await rm(this.attachments.pastedTextDir(id), { recursive: true, force: true }).catch(() => {})
      this.codingRules?.dropConversation(id)
      this.store.delete(id)
      this.emit({ type: 'deleted', id })
      if (mentioned?.size) {
        void this.sweeper?.sweep(FREED_ATTACHMENT_GRACE_MS, mentioned)
          .catch((error: unknown) => console.error('[antumi-core] freeing a deleted conversation\'s images failed', error))
      }
    } finally { this.retiring.delete(id) }
  }

  // The message itself, then what it says about the rest.
  private recordChatMessage(chat: ChatStage, message: StageMessage): void {
    const conversation = this.store.get(chat.conversationId)
    const stage = this.store.stage(chat.stageId)
    if (!conversation || !stage) return
    const said = message.role === 'user' ? this.userPart(conversation.id, message.text) : message.text
    const text = said.trim()
    if (!text) return
    const saved = this.store.addMessage({
      conversationId: conversation.id, stageId: stage.id, role: message.role, agent: stage.agent,
      text, eventKey: message.eventKey, complete: message.complete
    })
    if (!saved) return
    if (message.role === 'assistant' && message.complete) this.store.completePendingUsers(stage.id)
    if (message.role === 'user' && !conversation.titleLocked && conversation.title === '新会话') {
      // The user's own words name it, not Antumi's note of a branch switch before them.
      const titleText = plainTeamMentions(withoutMessageNotes(text))
      const first = titleText.split(/\r?\n/).map((line) => line.trim().replace(/\s+/g, ' ')).find(Boolean)
      if (first) {
        this.changed(this.store.update(conversation.id, { title: [...first].slice(0, 40).join('') }))
        return
      }
    }
    this.changed(this.store.touch(conversation.id))
  }

  // Output before the host has opened the stage (core just restarted) is left: open() reads it from
  // the daemon's buffer.
  handleData(event: Extract<DaemonEvent, { event: 'data' }>): void {
    this.chats.handleData(event.sessionId, event.offset, event.data)
  }

  handleStderr(sessionId: string, data: string): void {
    this.chats.handleStderr(sessionId, data)
  }

  handleExit(sessionId: string, exitCode: number | null): void {
    // On Windows taskkill /F exits with code 1; mask intentional stops so stderr diagnostics are not reported as crashes.
    const stopped = this.stopping.has(sessionId)
    this.chats.handleExit(sessionId, stopped ? null : exitCode)
    this.readied.delete(sessionId)
    const current = this.store.bySession(sessionId)
    const pending = current && this.store.pendingLaunch(current.id)?.stage
    if (pending && pending.sessionId === sessionId && !this.launching.has(pending.conversationId)) {
      void this.releaseFailedLaunch(pending, sessionId).catch((error: unknown) => this.failedLaunchRecovery(pending.conversationId, error))
      return
    }
    this.releaseLaunch(sessionId)
    if (current) {
      if (current.taskId) this.renewalHandoffs.delete(current.id)
      const stage = this.store.activeStage(current.id)
      if (stage?.sessionId === sessionId) this.store.endStage(stage.id, stopped ? null : exitCode)
      void this.importHooks?.after(current.id).catch((error: unknown) => console.error('[antumi-core] observing imported session failed:', error))
      this.changed(this.store.update(current.id, { sessionId: null }))
    }
    this.exitWaiters.get(sessionId)?.()
    if (current) this.capacityReleased?.()
  }

  workingCount(): number {
    return this.store.list().reduce((count, conversation) =>
      count + (conversation.sessionId && this.chats.activity(conversation.id) === 'running' ? 1 : 0), 0)
  }

  // Every session the daemon still knows is drained before it counts as ended, so output from
  // while core was down is kept; only one the daemon never heard of ended unseen.
  // listedAt: when the daemon was asked for its sessions. A stage started since is not in the list,
  // and is no business of this one.
  async reconcile(sessions: readonly SessionInfo[], listedAt = Date.now()): Promise<void> {
    const known = new Map(sessions.map((session) => [session.sessionId, session]))
    const pending = new Set<string>()
    for (const conversation of this.store.list()) {
      if (!this.store.pendingLaunch(conversation.id)) continue
      pending.add(conversation.id)
      if (!this.launching.has(conversation.id)) {
        await this.recoverPendingLaunch(conversation.id, sessions, listedAt).catch((error: unknown) =>
          this.failedLaunchRecovery(conversation.id, error))
      }
    }
    // A chat's process no conversation holds (its start failed, or its answer was lost, with the
    // daemon away) has no one to stop it but this; one whose start is still under way is left to it.
    const claimed = new Set(this.store.list().flatMap((conversation) => (conversation.sessionId ? [conversation.sessionId] : [])))
    for (const info of sessions) {
      const owner = info.owner ? parseProcessOwner(info.owner) : null
      if (info.exited || owner?.kind !== 'conversation' || claimed.has(info.sessionId) || pending.has(owner.id) || this.launching.has(owner.id)) continue
      await this.daemon.request('kill', { sessionId: info.sessionId, force: true }).catch((error: unknown) => console.error(`[antumi-core] stopping unclaimed agent ${info.sessionId} failed`, error))
    }
    // A launch whose process exited while core was away goes now; one the daemon no longer knows
    // (a daemon that restarted) is the sweep's to weigh, as the process may still be leaving.
    for (const [sessionId, launched] of [...this.launches]) {
      const info = known.get(sessionId)
      if ((info && !info.exited) || launched.at >= listedAt) continue
      this.launches.delete(sessionId)
      if (info) await removeLaunch(launched).catch(() => {})
    }
    for (const conversation of this.store.list()) {
      if (!conversation.sessionId || pending.has(conversation.id)) continue
      const info = known.get(conversation.sessionId)
      try {
        const stage = this.store.activeStage(conversation.id)
        // Started, or spawned, since the list was taken.
        if (!info && stage && (stage.startedAt >= listedAt || (this.launches.get(conversation.sessionId)?.at ?? -Infinity) >= listedAt)) continue
        if (!info || !stage) {
          this.handleExit(conversation.sessionId, null)
        } else {
          // Still its process's, until it exits; one the daemon says exited goes whatever else fails.
          const launched = { sessionsRoot: this.sessionsRoot, conversationId: conversation.id, stageId: stage.id }
          if (info.exited) await removeLaunch(launched).catch((error: unknown) => console.error(`[antumi-core] removing launch files of stage ${stage.id} failed`, error))
          else this.launches.set(info.sessionId, { ...launched, at: stage.startedAt })
          // Only a deferred leader handoff is named after its stage. The first message consumes it.
          if (!info.exited && conversation.readOnlyByInstruction && this.squadLeader?.(conversation)
            && this.store.maxSequence(conversation.id) === stage.receivedSequence) {
            const file = path.join(this.sessionsRoot, conversation.id, 'handoffs', `${stage.id}.md`)
            const saved = await stat(file).catch((error: NodeJS.ErrnoException) => {
              if (error.code !== 'ENOENT') throw error
              return null
            })
            if (saved) this.renewalHandoffs.set(conversation.id, handoffMessage.bind(null, file))
          }
          await this.chats.open(this.chatStage(conversation, stage), info.sessionId, this.store.chatOffset(stage.id), false)
          // A question left open across a restart has no browser navigation waiting on it now.
          if (!info.exited) this.chats.cancelAsks(conversation.id)
          if (info.exited) this.handleExit(info.sessionId, info.exitCode ?? -1)
        }
      } catch (error) {
        console.error(`[antumi-core] recovering conversation ${conversation.id} failed`, error)
      }
    }
    await this.settleLaunches(sessions).catch((error: unknown) => console.error('[antumi-core] settling launch files failed', error))
    // Upgrade old summaries once, yielding between logs so lists remain responsive.
    for (const stage of this.store.missingContextStages()) {
      try {
        const items = this.stageChatItems(stage.conversationId, stage.id)
        this.rememberContext(stage.conversationId, items)
        if (!items.some((item) => item.kind === 'state')) this.store.setStageContext(stage.id, null)
      } catch (error) {
        console.error(`[antumi-core] restoring context of stage ${stage.id} failed`, error)
      }
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
  }

  // A stage's launch files go with its process.
  private releaseLaunch(sessionId: string): void {
    const launched = this.launches.get(sessionId)
    if (!launched) return
    this.launches.delete(sessionId)
    const id = launched.conversationId
    const removing = removeLaunch(launched).catch((error: unknown) => this.launchStuck(launched, error))
    const releases = Promise.all([this.launchReleases.get(id), removing]).then(() => {})
    this.launchReleases.set(id, releases)
    void releases.then(() => { if (this.launchReleases.get(id) === releases) this.launchReleases.delete(id) })
  }

  // One that would not go (a file Windows holds) is tried again with the rest.
  private launchStuck(launched: StageRef, error: unknown): void {
    console.error(`[antumi-core] removing launch files of stage ${launched.stageId} failed`, error)
    if (!this.doubtTimer) void this.settleLaunches().catch((failure: unknown) => console.error('[antumi-core] settling launch files failed', failure))
  }

  // Every stage folder no session here accounts for (one a stage running or starting here holds is
  // left alone) goes once it is shown no process uses it: none names it in its environment, where
  // the platform shows that (macOS, Linux). Where it cannot (Windows), one goes a grace after it was
  // first found unaccounted for, and not while the daemon runs an agent no conversation claims if no
  // stage owns the folder (a start whose answer was lost). Looked at again, against the daemon as it
  // is then, for as long as any is left: a process may take its time to go.
  private async settleLaunches(known?: readonly SessionInfo[]): Promise<void> {
    if (this.doubtTimer) clearTimeout(this.doubtTimer)
    this.doubtTimer = null
    const kept = new Set<string>()
    let failed = false
    try {
      const left = (await launchLeftovers(this.sessionsRoot)).filter((each) => !this.launchBusy(each.stageId))
      if (left.length) {
        const inUse = await this.inspectLaunches(left.map(launchDir))
        const sessions = inUse === null ? known ?? (await this.daemon.request('list', {})).sessions : []
        const claimed = new Set(this.store.list().flatMap((conversation) => (conversation.sessionId ? [conversation.sessionId] : [])))
        const unclaimed = sessions.some((session) => !session.exited && session.io === 'pipe' && !claimed.has(session.sessionId))
        const now = Date.now()
        for (const each of left) {
          const dir = launchDir(each)
          // A start may have begun on it while this looked.
          if (this.launchBusy(each.stageId)) continue
          if (inUse === null) {
            const since = !this.store.stage(each.stageId) && unclaimed ? now : this.doubtful.get(dir) ?? now
            if (now - since < LAUNCH_SWEEP_GRACE_MS) { this.doubtful.set(dir, since); kept.add(dir); continue }
          } else if (inUse.has(dir)) {
            kept.add(dir)
            continue
          }
          // One that will not go now (a file Windows holds) is tried again with the rest.
          await removeLaunch(each).catch((error: unknown) => {
            kept.add(dir)
            console.error(`[antumi-core] removing launch files of stage ${each.stageId} failed`, error)
          })
        }
      }
    } catch (error) {
      failed = true
      throw error
    } finally {
      for (const dir of this.doubtful.keys()) if (!kept.has(dir) && !failed) this.doubtful.delete(dir)
      if (kept.size || failed) {
        this.doubtTimer = setTimeout(() => {
          this.doubtTimer = null
          void this.settleLaunches().catch((error: unknown) => console.error('[antumi-core] settling launch files failed', error))
        }, LAUNCH_SWEEP_GRACE_MS)
        this.doubtTimer.unref()
      }
    }
  }

  // The parent's latest messages, as they stand when the helper is opened with them; its first
  // message points its agent at them, as a handoff does (pendingHelperContext).
  private async writeHelperContext(id: string, parent: Conversation): Promise<void> {
    const file = this.helperContextPath(id)
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    await writeFile(file, buildHelperContext(parent, this.store.latestMessages(parent.id, HELPER_CONTEXT_MESSAGES)), { mode: 0o600 })
  }

  private helperContextPath(id: string): string {
    return path.join(this.sessionsRoot, id, 'handoffs', 'main-context.md')
  }

  // A helper opened with its parent's context, before its first message has gone.
  private async pendingHelperContext(id: string): Promise<string | null> {
    const conversation = this.store.get(id)
    if (!conversation || !isHelper(conversation) || this.store.maxSequence(id) > 0) return null
    const file = this.helperContextPath(id)
    return await stat(file).then(() => file, () => null)
  }

  private launchBusy(stageId: string): boolean {
    return this.preparing.has(stageId) || [...this.launches.values()].some((launched) => launched.stageId === stageId)
  }

  // What the user said in a message: of a handoff's, only their note, as Antumi's instruction to read
  // the file is not theirs and stays out of the title, search and later handoffs.
  private userPart(id: string, text: string): string {
    const handoff = parseHandoffMessage(text)
    return handoff && path.dirname(handoff.path) === path.join(this.sessionsRoot, id, 'handoffs') ? handoff.note : text
  }

  private withChat(conversation: Conversation): Conversation {
    const turn = conversation.sessionId ? this.chats.activity(conversation.id) : null
    const chosen = this.store.chatOptions(conversation.id)
    const chatOptions = {
      permissionMode: chosen.permissionMode ?? null,
      model: chosen[conversation.agent]?.model ?? null,
      effort: chosen[conversation.agent]?.effort ?? null,
      account: chosen[conversation.agent]?.account ?? null,
      ...(chosen[conversation.agent]?.serviceTier ? { serviceTier: chosen[conversation.agent]?.serviceTier } : {})
    }
    // A suggestion is for the idle composer; one the settings turned off since is not shown.
    const suggestion = turn === 'idle' && this.promptSuggestions ? this.chats.suggestion(conversation.id) : null
    const request = turn ? this.chats.request(conversation.id) : null
    const doing = turn === 'running' ? this.chats.doing(conversation.id) : null
    // Also while it awaits: a background subagent may ask after the turn that sent it has ended.
    const betweenTurns = (turn === 'running' || turn === 'awaiting') && this.chats.betweenTurns(conversation.id)
    const starting = this.launching.has(conversation.id) || this.configurationChanges.has(conversation.id)
    const activeKey = turn && turn !== 'idle' && !betweenTurns && !starting ? this.chats.interruptTurnKey(conversation.id) : null
    // Managed calls, teams and startup cancellation keep their existing stop workflows.
    const interruptTurnKey = activeKey && !conversation.agentCallId && !conversation.squadRunId && !this.squadLeader?.(conversation) ? activeKey : null
    const providerId = conversation.modelProvider ?? null
    const route = providerId === null ? null : conversationRoute(providerId, this.routeFor(conversation, conversation.agent), this.providers?.get(providerId)?.name ?? this.store.latestStage(conversation.id, conversation.agent)?.route?.name ?? null)
    const preparing = this.preparingOf(conversation)
    const providerChangePending = Boolean(chosen.providerExplicit && (this.store.latestStage(conversation.id, conversation.agent)?.route?.providerId ?? null) !== providerId)
    return {
      ...conversation, providerChangePending,
      ...(this.delegationStatus ? { delegation: this.delegationStatus(conversation.id) } : {}),
      ...(this.delegationDelivery ? {
        delegationDelivery: this.delegationDelivery.status(conversation.id),
        delegationWaiting: this.delegationDelivery.waitingStatus?.(conversation.id) ?? null
      } : {}),
      ...(preparing ? { preparing } : {}),
      starting,
      lastTurn: this.chats.lastTurn(conversation.id),
      chat: turn ? {
        turn, ...(interruptTurnKey ? { interruptTurnKey } : {}), ...(turn !== 'idle' ? { turnStartedAt: this.chats.turnStartedAt(conversation.id) } : {}),
        ...(suggestion ? { suggestion } : {}),
        ...(request ? { request } : {}), ...(doing ? { doing } : {}), ...(betweenTurns ? { betweenTurns } : {})
      } : null,
      chatOptions, route
    }
  }

  private hasOwnFailureNotice(conversation: Conversation): boolean {
    return this.listed(conversation, true) && conversation.archivedAt == null && !conversation.routineId && !this.squadLeader?.(conversation)
  }

  private changed(value: Conversation): Conversation {
    const decorated = this.withChat(value)
    this.emit({ type: 'changed', conversation: decorated })
    const waiting = this.settleWaiters.get(value.id)
    if (waiting?.size && this.turnSettled(value.id)) for (const done of [...waiting]) done()
    return decorated
  }

  // No turn under way, and no agent being stopped after a cancel.
  private turnSettled(id: string): boolean {
    const sessionId = this.store.get(id)?.sessionId
    if (sessionId && this.stopping.has(sessionId)) return false
    const activity = this.chats.activity(id)
    return activity === null || activity === 'idle'
  }
}

function turnFailureId(stageId: string, turnId: string): string {
  return createHash('sha256').update(JSON.stringify([stageId, turnId])).digest('hex')
}

function quickProviderOf(decision: RouteDecision): QuickProvider | undefined {
  if (decision.kind === 'unavailable') throw new Rejection('model-provider-unavailable', decision.message)
  if (decision.kind === 'own') return undefined
  const { route, apiKey } = decision
  // The user may keep these off a provider whose accounts must not see more than the agent sends.
  if (route.smallJobs === 'account') return undefined
  if (route.smallJobs === 'off') throw new Rejection('model-provider-small-jobs-off', `服务商「${route.name}」设置了不做标题、翻译这类小任务`)
  return { endpoint: { wire: route.wire, baseUrl: route.baseUrl, anthropic: route.anthropic }, apiKey, model: route.smallModel, routeKey: route.key, headers: route.headers ?? {} }
}

// What was said in a lost provider session that never got an answer is left out of the handoff:
// the agent did not answer it, and a retry sends it again.
function withoutUnanswered(messages: ConversationMessage[], stages: readonly ConversationStage[], lost: string | null): ConversationMessage[] {
  if (lost === null) return messages
  const inLost = new Set(stages.filter((stage) => stage.providerSessionId === lost).map((stage) => stage.id))
  if (messages.some((message) => message.role === 'assistant' && inLost.has(message.stageId))) return messages
  return messages.filter((message) => !inLost.has(message.stageId))
}
