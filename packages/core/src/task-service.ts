import { randomUUID } from 'node:crypto'
import { squadReaderMode, agentBypassMode, restorePermissionMode, TASK_BRIEF_TOOLS, type ChatPermissionMode, type TaskReviewNotice } from '@antumi/protocol'
import type { TaskCreationLink, TaskWriteLink } from './task-store'
import type { AgentProfile } from '@antumi/protocol'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  agentDescriptor,
  checkCancel,
  checkAutoRun,
  checkChatResume,
  checkChangePrimary,
  checkDependencies,
  checkEditReference,
  checkEditProjects,
  checkEditStart,
  checkMove,
  checkRedo,
  checkReopen,
  checkSavePlan,
  checkScheduleTask,
  checkStart,
  checkStartMode,
  checkSubmit,
  checkTaskHandoff,
  checkTaskProfile,
  routineProfileRun,
  imageLabel,
  handoffMessage,
  isStartRef,
  MAX_CHAT_IMAGES,
  MAX_TASK_IMAGES,
  reopenStatus,
  startKind,
  type AgentKind,
  type ChatItem,
  type Conversation,
  type FileDiff,
  type ProjectHead,
  type RepoChanges,
  type RepoStartOptions,
  type RpcParsedParams,
  type SourceSnapshot,
  type SourceTaskProposal,
  type Squad,
  type Task,
  type TaskCheckpoint,
  type TaskChannelSource,
  type TaskLaunchOptions,
  type TaskProfileBlocker,
  type TaskImage,
  type TaskRepo,
  type TaskSource,
  type ScheduleTaskBlocker,
  type TaskStatus,
  type UnattendedMode
} from '@antumi/protocol'
import { agentPrompt, chatPlanDocument, chatPlanPrompt, chatStartPrompt, leaderStartDocument, leaderStartPrompt, taskStartDocument, type PlanBrief, type PreviousAttempt, type PromptImages } from './agent-prompt'
import { compactPromptDocument, type PromptDocument } from './prompt-brief'
import type { AgentRunStore } from './agent-run-store'
import type { AttachmentStore } from './attachment-store'
import type { ConversationService, HandoffChoice, ModelChoice, TaskChatLaunch } from './conversation-service'
import type { ProjectRegistry } from './project-registry'
import { needsSlug } from './branch-slug'
import { Rejection } from './rejection'
import { fileDiff, repoChanges } from './task-changes'
import type { TaskPatch, TaskStore } from './task-store'
import type { TrustedSetup } from './project-config'
import type { WorktreeSetup } from './worktree-setup'
import { gitTopLevel, normalizeRepoPath, prepareRefineWorkspace, prepareWorkspace, projectHead, removePlanningCheckouts, restartBranches, startOptions, withKnownWorktrees, type WorkspaceEntry } from './workspace'
import { prepareSquadWorktree, type SquadWorktree } from './squad-worktree'
import { worktreeRoots, type WorktreeRoots, type WorktreeRootsInput } from './worktree-roots'
import { FREED_ATTACHMENT_GRACE_MS, type AttachmentSweeper } from './attachment-sweep'
import { buildTaskCheckpoint, checkpointContinuationPrompt, clipText, isContextOverflowText, normalizeCheckpointInput } from './task-checkpoint'
import { isStreamIdleTimeoutText } from './stream-idle-timeout'

export type TaskEvent = { type: 'changed'; task: Task; sourceOnly?: boolean; reviewNotice?: TaskReviewNotice } | { type: 'deleted'; id: string }

// English words for a title's branch, from the task's agent; null when it gave none.
// modelProvider: the one the task's agent runs on, which names the branch too.
export type BranchNamer = (agent: AgentKind, title: string, modelProvider: string | null) => Promise<string | null>

// How long a start that makes a branch waits for a slug still on its way, before naming it without.
const SLUG_WAIT_MS = 10_000

// What a task needs of its chat.
export type TaskConversations = Pick<ConversationService, 'startForTask' | 'send' | 'markUnattended' | 'savePlan' | 'stopForTask' | 'deleteForTask' | 'get' | 'runUsage' | 'capacityAvailable' | 'validateStartOptions' | 'pickedProvider' | 'unattendedStartMode'> & Partial<Pick<ConversationService, 'dropProfile' | 'prepareInvestigationHandoff' | 'publishTaskConversation' | 'sourceDeliveryReceipt' | 'takeDeferredOpening' | 'sentRef' | 'messages' | 'stages' | 'stageChatItems' | 'restartFromCheckpoint' | 'setTaskCheckpointHook' | 'setStreamIdleFallbackHook' | 'writePromptBrief' | 'deletePromptBriefs' | 'taskBriefPath'>>

export type TaskProfiles = { saved(id: string): AgentProfile | null; heldMode(profile: AgentProfile): Promise<ChatPermissionMode | null> }
const PROFILE_UNFIT: Record<TaskProfileBlocker, string> = {
  'profile-not-found': '这个智能体已经不存在',
  'profile-archived': '这个智能体已归档',
  'profile-for-channels': '这个智能体只在聊天平台上回答，不能执行任务',
  'profile-read-only': '只读智能体不能执行任务，换一个开发型的',
  'profile-coordinator': '这个智能体只协调，不接任务，请改交给别的智能体'
}

export type TaskSquads = {
  preparing(id: string): boolean
  agent(id: string, claimed?: Squad): AgentKind
  start(id: string, allowBypass?: boolean, options?: TaskLaunchOptions): Promise<Task>
  resume(id: string): Promise<Task>
  cancel(id: string): Promise<void>
  remove(id: string): Promise<void>
  busy(id: string): boolean
  awaiting(id: string): boolean
}

type InvestigationTaskHooks = {
  ref(task: Task): string
  check(task: Task, unattended: boolean): void
  transfer(task: Task, toTask: boolean): TaskWriteLink | null
  transferred?(task: Task): void
  beforeDelete(task: Task): void | Promise<void>
}

type TaskDraftSource = {
  source: TaskSource
  snapshot: SourceSnapshot
  squad?: Squad
  repos: SourceTaskProposal['repos']
  check(): void
  link: TaskCreationLink
}

const openingCancelled = Symbol('opening cancelled')

type SquadOpeningHooks = {
  automaticSource?: boolean
  setupKey?: string
  deliveryRef?: string
  shouldSendInitial?: () => boolean
  onSetupDone?: () => void
  onInitialSent?: () => void
}

export class TaskService {
  private investigationTasks: InvestigationTaskHooks | null = null
  setInvestigationTasks(hooks: InvestigationTaskHooks): void { this.investigationTasks = hooks }
  taskForInvestigation(id: string): Task | null { return this.store.taskForInvestigation(id) }
  sourceRepairDraftId(id: string): string | null { return this.store.sourceRepairDraftId(id) }

  ensureInvestigationTask(conversation: Conversation, snapshot?: SourceSnapshot): void {
    const source = conversation.source
    if (!source) return
    const existing = this.store.taskForInvestigation(conversation.id)
    if (existing) {
      if (snapshot && existing.sourceInvestigationOnly) this.changed(this.store.update(existing.id, { source, sourceSnapshot: snapshot }))
      return
    }
    if (this.importedKeys(source.provider, source.instance).has(source.key)) throw new Rejection('source-already-imported', '事项已有任务')
    this.changed(this.store.create(conversation.title, { source, agent: conversation.agent, sourceSnapshot: snapshot }, {
      id: randomUUID(), investigationId: conversation.id, investigationOnly: true, write() {}
    }))
  }

  finishInvestigationTask(conversationId: string, status: 'done' | 'abandoned'): void {
    const task = this.store.taskForInvestigation(conversationId)
    if (task?.sourceInvestigationOnly && task.status === 'pending') this.changed(this.store.update(task.id, { status }))
  }

  private sourcePrompt: ((task: Task, conversationId: string, text: string, ref?: string) => Promise<{ text: string; ref?: string }>) | null = null
  setSourcePrompt(enrich: (task: Task, conversationId: string, text: string, ref?: string) => Promise<{ text: string; ref?: string }>): void { this.sourcePrompt = enrich }
  private async sendInitial(task: Task, conversationId: string, text: string, imageIds: readonly string[], handoff?: { note: string; ref: string }, unattended = false, canSend?: () => boolean, deliveryRef?: string): Promise<boolean> {
    const prompt = handoff ? `${handoff.note}\n\n${text}` : text
    const ref = handoff?.ref ?? deliveryRef
    const initial = await this.sourcePrompt?.(this.get(task.id), conversationId, prompt, ref) ?? { text: prompt }
    if (canSend?.() === false) return false
    const beforeSend = handoff || canSend ? () => {
      if (canSend?.() === false) throw openingCancelled
      if (!handoff) return
      const current = this.get(task.id)
      this.investigationTasks?.check(current, unattended)
      if (unattended) {
        const check = current.squadId ? checkStart : checkScheduleTask
        const blocker = check({ ...current, status: 'pending', conversationId: null }, this.dependenciesOf(current))
        if (blocker) throw new Rejection(blocker)
      }
    } : undefined
    try {
      await this.requireChats().send(conversationId, initial.text, imageIds, false, false, ref ?? initial.ref, undefined, false, beforeSend)
    } catch (error) {
      if (error === openingCancelled) return false
      throw error
    }
    if (handoff) {
      this.store.settleSourceInitial(task.id)
      this.chatChanged(this.requireChats().get(conversationId))
    }
    return true
  }

  private sourceInitial(task: Task): { id: string; ref: string } | undefined {
    const id = task.sourceInvestigationConversationId
    if (!id || !this.store.sourceInitialPending(task.id)) return
    if (!this.investigationTasks || !this.chats?.sourceDeliveryReceipt) throw new Rejection('source-investigate-unavailable')
    const ref = this.investigationTasks.ref(task)
    if (this.chats?.sourceDeliveryReceipt?.(id, ref, 'uncertain')?.state === 'submitted') {
      this.store.settleSourceInitial(task.id)
      return
    }
    return { id, ref }
  }

  capacityConversationId(id: string): string | null {
    const task = this.get(id)
    return this.sourceInitial(task)?.id ?? task.conversationId
  }

  /** Manually set a checkpoint (the agent or user knows the next steps better than a heuristic). */
  saveCheckpoint(id: string, input: { summary: string; nextSteps?: readonly string[] }): Task {
    this.get(id)
    return this.changed(this.store.update(id, { checkpoint: normalizeCheckpointInput(input) }))
  }

  /** Called from ChatHost's settled sink; keeps a compact note after every settled turn. */
  checkpointConversation(conversationId: string, turns: ReadonlyArray<Extract<ChatItem, { kind: 'turn' }>> = []): void {
    const taskId = this.chats?.get?.(conversationId)?.taskId
    if (!taskId) return
    this.checkpointTask(taskId, turns)
  }

  private checkpointTask(id: string, turns: ReadonlyArray<{ state?: string; error?: string | null }> = []): void {
    const task = this.store.get(id)
    if (!task?.conversationId || !this.chats?.messages) return
    const messages = this.chats.messages(task.conversationId)
    const checkpoint = buildTaskCheckpoint(task, messages, turns)
    const previous = task.checkpoint
    if (previous && previous.summary === checkpoint.summary
      && previous.nextSteps.length === checkpoint.nextSteps.length
      && previous.nextSteps.every((step, index) => step === checkpoint.nextSteps[index])) return
    this.changed(this.store.update(id, { checkpoint }))
  }

  private lastTurn(task: Task): Extract<ChatItem, { kind: 'turn' }> | null {
    if (!task.conversationId || !this.chats?.stages || !this.chats?.stageChatItems) return null
    const stage = this.chats.stages(task.conversationId).at(-1)
    if (!stage) return null
    const items = this.chats.stageChatItems(task.conversationId, stage.id)
    const turn = items.findLast((item) => item.kind === 'turn')
    return turn?.kind === 'turn' ? turn : null
  }

  /** Continue a task in a brand-new provider session from its durable checkpoint. */
  async continueFromCheckpoint(id: string, allowBypass?: boolean): Promise<Task> {
    const task = this.get(id)
    if (!task.conversationId) throw new Rejection('no-chat')
    if (!task.checkpoint) this.checkpointTask(id, this.lastTurn(task) ? [this.lastTurn(task)!] : [])
    const checkpoint = this.get(id).checkpoint
    if (!checkpoint) throw new Rejection('task-no-checkpoint', '这个任务还没有可继续的进度检查点')
    if (!this.chats?.restartFromCheckpoint) throw new Rejection('chat-unavailable')
    const briefPath = await this.chats.taskBriefPath?.(task.id, 'task')
    const continuation = checkpointContinuationPrompt(checkpoint, task)
    const prompt = briefPath
      ? `${continuation}\n\n任务说明书（含执行清单与已保存进度）：${briefPath}。继续前先用 ${TASK_BRIEF_TOOLS.status} 或读取该文件查看已完成项，从第一个未勾选的小任务继续，不要重复已完成的工作。`
      : continuation
    await this.chats.restartFromCheckpoint(task.conversationId, prompt)
    return this.changed(this.save(id, { status: 'running', awaitingInput: false }))
  }

  squadSourceOpeningDelivered(id: string, conversationId: string, since: number): boolean {
    const task = this.get(id)
    if (task.sourceInvestigationConversationId !== conversationId || !this.investigationTasks) return false
    const ref = this.investigationTasks.ref(task)
    // The investigation can hand off to planning before a squad run exists.
    if (!this.chats?.sentRef?.(conversationId, ref, since, true)) return false
    this.store.settleSourceInitial(id)
    return true
  }

  private checkSourceInitial(task: Task, initial: { id: string; ref: string }, unattended: boolean): void {
    if (this.delegationBusy?.(initial.id)) throw new Rejection('source-investigation-busy', '请等待分析委派结束')
    if (unattended && this.store.sourceInitialSetup(task.id) === 'running') {
      throw new Rejection('source-setup-interrupted', '工作区初始化中断，请打开任务检查后继续')
    }
    if (this.chats?.sourceDeliveryReceipt?.(initial.id, initial.ref, 'uncertain')) {
      throw new Rejection('delivery-uncertain', '执行指令可能已经送达，请打开原会话确认')
    }
    this.investigationTasks?.check(task, unattended)
  }

  private async startTaskChat(
    task: Task, agent: AgentKind, launch: TaskChatLaunch, initial: { id: string; ref: string } | undefined,
    unattended = false, beforeLaunch?: (id: string) => Promise<void>, canLaunch?: () => boolean
  ) {
    const chats = this.requireChats()
    const target = { id: task.id, title: task.title, agent }
    if (!initial) return { conversation: await chats.startForTask(target, launch), handoff: undefined }
    if (!chats.prepareInvestigationHandoff) throw new Rejection('chat-unavailable')
    this.checkSourceInitial(this.get(task.id), initial, unattended)
    const handoff = await chats.prepareInvestigationHandoff(initial.id, agent, () => {
      const current = this.get(task.id)
      this.checkSourceInitial(current, initial, unattended)
      if (!current.conversationId) {
        this.store.adoptInvestigation(task.id, initial.id, this.investigationTasks?.transfer(current, true) ?? null)
        this.changed(this.get(task.id))
      } else if (current.conversationId !== initial.id) throw new Rejection('source-chat-taken')
    })
    this.investigationTasks?.transferred?.(this.get(task.id))
    if (beforeLaunch) await beforeLaunch(initial.id)
    if (canLaunch?.() === false) throw openingCancelled
    if (beforeLaunch) this.checkSourceInitial(this.get(task.id), initial, unattended)
    // The analysis may have run as its hub's saved agent: the task runs as its own, or as none.
    if (!launch.profile) chats.dropProfile?.(initial.id)
    const { modelProvider, ...options } = launch
    const conversation = await chats.startForTask(target, {
      ...options, opening: undefined, session: 'new', handoffProvider: modelProvider ?? null,
      readable: [...(launch.readable ?? []), handoff.path]
    })
    return { conversation, handoff: { note: handoff.note, ref: initial.ref } }
  }

  private squads: TaskSquads | null = null
  setSquads(squads: TaskSquads): void { this.squads = squads }
  // A task a conversation handed out (TaskCallService): what its first message says to start
  // with, and whether its caller has it now (an open question, its turn's end being handed in),
  // so it does not read as waiting on the user.
  private handedOut: { note(task: Task): string | null; withCaller(taskId: string): boolean } | null = null
  setHandedOut(handedOut: NonNullable<TaskService['handedOut']>): void { this.handedOut = handedOut }
  // The saved agents a task may be given to, each as it is now, and the mode the user holds one to
  // as its agent has it; without them a task given to one does not start.
  private profiles: TaskProfiles | null = null
  setProfiles(profiles: TaskProfiles): void { this.profiles = profiles }
  // The saved agent the task is given to, as it is now: null once it is gone, undefined for a task
  // given to none.
  private givenTo(task: Pick<Task, 'profileId'>): AgentProfile | null | undefined {
    return task.profileId ? this.profiles?.saved(task.profileId) ?? null : undefined
  }
  // One a task can be given to, or the reason it cannot.
  private taking(profileId: string): AgentProfile {
    const profile = this.profiles?.saved(profileId) ?? null
    const blocker = checkTaskProfile(profile)
    if (!profile || blocker) throw new Rejection(blocker ?? 'profile-not-found', PROFILE_UNFIT[blocker ?? 'profile-not-found'])
    return profile
  }
  // A saved agent moved to another agent takes the tasks still waiting for it along, so each shows
  // and starts on the one it will run on.
  profileChanged(profile: AgentProfile): void {
    for (const task of this.store.list()) {
      if (task.profileId === profile.id && task.status === 'pending' && task.agent !== profile.agent && !this.isLaunching(task.id)) this.changed(this.store.update(task.id, { agent: profile.agent, launch: {} }))
    }
  }
  // Told of every status change, after it is saved; it must not throw or block (source writeback).
  private statusListener: ((before: Task, after: Task) => void) | undefined
  setStatusListener(listener: (before: Task, after: Task) => void): void { this.statusListener = listener }
  // Told of every task made for the user to see (an issue's hidden investigation task is not one),
  // as the status listener is: it must not throw or block.
  private createdListener: ((task: Task) => void) | undefined
  setCreatedListener(listener: (task: Task) => void): void { this.createdListener = listener }
  private created(task: Task): Task {
    try { this.createdListener?.(task) } catch (error) { console.error('[antumi-core] a creation listener failed:', error instanceof Error ? error.message : error) }
    return task
  }
  // What else is to be saved with a status change, in its transaction: the change and the note of
  // it are there together after a crash, or neither is (source writeback's intents).
  private statusJournal: ((before: Task, status: TaskStatus) => TaskWriteLink | null) | undefined
  setStatusJournal(journal: (before: Task, status: TaskStatus) => TaskWriteLink | null): void { this.statusJournal = journal }

  private readonly launching = new Set<string>()
  private gitGuard: ((dirs: readonly string[]) => Promise<void>) | null = null
  setGitGuard(guard: (dirs: readonly string[]) => Promise<void>): void { this.gitGuard = guard }
  private setup: Pick<WorktreeSetup, 'requireTrusted' | 'setUp' | 'check'> | null = null
  private readonly checking = new Set<string>()
  // Setup and its first message belong to the launch that started them.
  private readonly settingUp = new Map<string, { key: string | null; controller: AbortController }>()
  setWorktreeSetup(setup: Pick<WorktreeSetup, 'requireTrusted' | 'setUp' | 'check'>): void { this.setup = setup }
  private namer: BranchNamer | null = null
  private readonly naming = new Map<string, Promise<void>>()
  setBranchNamer(namer: BranchNamer): void { this.namer = namer }
  isLaunching(id: string): boolean { return this.launching.has(id) || (this.squads?.preparing(id) ?? false) }

  private sweeper: Pick<AttachmentSweeper, 'sweep'> | null = null
  private readonly roots: WorktreeRoots

  constructor(
    private readonly store: TaskStore,
    private readonly projects: ProjectRegistry,
    worktreesRoot: WorktreeRootsInput,
    private readonly emit: (event: TaskEvent) => void,
    private readonly attachments: AttachmentStore,
    // Where a task's agent runs; null when core has no chat to offer.
    private readonly chats: TaskConversations | null = null,
    // Where each run and the user's verdict on it are kept; null keeps none.
    private readonly runs: AgentRunStore | null = null
  ) {
    this.roots = worktreeRoots(worktreesRoot)
    this.chats?.setTaskCheckpointHook?.((conversationId, turns) => this.checkpointConversation(conversationId, turns))
    this.chats?.setStreamIdleFallbackHook?.((conversationId) => {
      const taskId = this.chats?.get?.(conversationId)?.taskId
      const task = taskId ? this.store.get(taskId) : null
      if (!task || task.status !== 'running') return false
      return this.continueFromCheckpoint(task.id).then(() => true)
    })
  }

  // The root a task's worktrees and planning checkouts go under: where it has any already.
  private taskRoot(task: Pick<Task, 'id' | 'repos'>): Promise<string> {
    return this.roots.forId(task.id, task.repos.map((repo) => repo.worktreePath))
  }

  // A squad developer with a directory scope gets private Git worktrees of its own. The task's
  // shared worktree stays the integration workspace; the member reaches it only through the
  // serial merge queue in SquadService.
  async prepareSquadWorktrees(conversationId: string, id: string): Promise<SquadWorktree> {
    const task = this.get(id)
    await this.gitGuard?.(task.repos.flatMap((repo) => [repo.path, ...(repo.worktreePath ? [repo.worktreePath] : [])]))
    return prepareSquadWorktree(task, conversationId, await this.taskRoot(task))
  }

  async setUpSquadWorktrees(conversationId: string, id: string, worktree: SquadWorktree): Promise<string[]> {
    if (!this.setup) return []
    const task = this.get(id)
    const setups = await this.setup.requireTrusted(worktree.repos.map((repo) => repo.path))
    const made: { topLevel: string; dir: string }[] = []
    for (const repo of worktree.repos) {
      const topLevel = await gitTopLevel(repo.path)
      if (topLevel) made.push({ topLevel, dir: repo.dir })
    }
    return made.length ? this.setup.setUp(conversationId, made, setups) : []
  }

  async checkSquadWorktrees(conversationId: string, id: string, worktree?: Pick<SquadWorktree, 'repos'>): Promise<string[] | null> {
    if (!this.setup) return null
    const task = this.get(id)
    const repos = worktree
      ? worktree.repos.map((repo) => ({ path: repo.path, dir: repo.dir }))
      : task.repos.map((repo) => ({ path: repo.path, dir: repo.worktreePath ?? repo.path }))
    return this.setup.check(conversationId, repos)
  }

  async guardSquadGit(id: string, worktree?: Pick<SquadWorktree, 'repos'>): Promise<void> {
    const task = this.get(id)
    const dirs = task.repos.flatMap((repo) => [repo.path, ...(repo.worktreePath ? [repo.worktreePath] : [])])
    if (worktree) dirs.push(...worktree.repos.map((repo) => repo.source))
    await this.gitGuard?.(dirs)
  }

  // A task's planning checkouts, under whichever root they went.
  private async removePlanning(taskId: string): Promise<void> {
    for (const root of this.roots.all()) await removePlanningCheckouts(taskId, root)
  }

  list(status?: TaskStatus): Task[] {
    return this.store.list(status)
  }

  // By its full id only; null once it is deleted.
  find(id: string): Task | null {
    return this.store.get(id)
  }

  // Accepts a full id or a short prefix of one.
  get(idOrPrefix: string): Task {
    const exact = this.store.get(idOrPrefix)
    if (exact) {
      return exact
    }
    const matches = this.store.findByPrefix(idOrPrefix)
    if (matches.length > 1) {
      throw new Rejection('task-id-ambiguous', `task id "${idOrPrefix}" matches several tasks`)
    }
    const [match] = matches
    if (!match) {
      throw new Rejection('task-not-found', `no task "${idOrPrefix}"`)
    }
    return match
  }

  // The worktree is where this task's agent works; the picked folder is shared with everything else.
  // A reference project is only read, so the task has no branch of its own there.
  branches(id: string): Promise<ProjectHead[]> {
    return Promise.all(this.get(id).repos.filter((repo) => !repo.reference).map(async (repo) => repo.worktreePath
      ? { path: repo.path, ...await projectHead(repo.worktreePath) }
      : { path: repo.path, branch: null, detached: false }))
  }

  changes(id: string): Promise<RepoChanges[]> {
    return Promise.all(this.get(id).repos.map(repoChanges))
  }

  async diff(id: string, repoPath: string, file: string): Promise<FileDiff> {
    const repo = this.get(id).repos.find((each) => each.path === repoPath)
    if (!repo) throw new Rejection('repo-not-found', `${repoPath} is not one of the task's repos`)
    return fileDiff(repo, file)
  }

  private workspaceStarts: (taskId: string) => ReadonlyMap<string, string> = () => new Map()
  setWorkspaceStarts(starts: (taskId: string) => ReadonlyMap<string, string>): void { this.workspaceStarts = starts }
  async createLinkedTask(fields: Pick<Task, 'title' | 'details' | 'repos' | 'agent' | 'squadId' | 'profileId'> & { images?: string[]; source?: Task['source']; sourceSnapshot?: Task['sourceSnapshot']; launch?: Task['launch']; dependsOn?: string[] }, link: TaskCreationLink): Promise<Task> {
    const images = await this.resolveImages((fields.images ?? []).map((id) => ({ id, name: 'image' })))
    if (fields.profileId) this.taking(fields.profileId)
    const existing = link.investigationId ? this.store.taskForInvestigation(link.investigationId) : null
    const dependsOn = fields.dependsOn && this.resolveIds(fields.dependsOn)
    const task = existing?.sourceInvestigationOnly
      ? this.configureInvestigation(existing, { ...fields, images, dependsOn }, link)
      : this.store.create(fields.title, { ...fields, images, dependsOn }, link)
    this.projects.remember(fields.repos.map((repo) => repo.path))
    return this.named(this.changed(this.created(task)))
  }

  // plugin: the plugin creating it (Task.plugin).
  create({ title, details, repos, dependsOn, agent, squadId, profileId, launch }: RpcParsedParams<'tasks.create'>, images?: TaskImage[], draft?: TaskDraftSource, plugin?: string): Task {
    // Validate before the row exists, so a bad repo path or id leaves nothing behind.
    const repoPaths = repos && [...new Set(repos.map(normalizeRepoPath))]
    const dependencyIds = dependsOn && this.resolveIds(dependsOn)
    if (squadId && profileId) throw new Rejection('invalid-params', '任务交给一个智能体或一个团队，不能两者都选')
    const squadAgent = squadId ? this.requireSquads().agent(squadId, draft?.squad) : profileId ? this.taking(profileId).agent : undefined
    const repoOptions = new Map(draft?.repos.map((repo) => [normalizeRepoPath(repo.path), repo]))
    const projects = repoPaths && withKnownWorktrees([], repoPaths).map((repo, index) => {
      const options = repoOptions.get(repo.path)
      return options ? { ...repo, startRef: options.startRef ?? null, reference: index > 0 && !!options.reference } : repo
    })
    draft?.check()
    const fields = { details, squadId, profileId, agent: squadAgent ?? agent, repos: projects, dependsOn: dependencyIds, images,
      launch: squadId ? undefined : launch, source: draft?.source, sourceSnapshot: draft?.snapshot, ...(plugin ? { plugin } : {}) }
    const existing = draft?.link.investigationId ? this.store.taskForInvestigation(draft.link.investigationId) : null
    const task = existing?.sourceInvestigationOnly && draft
      ? this.configureInvestigation(existing, { title, ...fields }, draft.link)
      : this.store.create(title, fields, draft?.link)
    if (repoPaths) this.projects.remember(repoPaths)
    return this.named(this.changed(this.created(task)))
  }

  private configureInvestigation(task: Task, fields: TaskPatch, link: TaskCreationLink): Task {
    const blocker = checkDependencies((id) => this.store.dependsOn(id), task.id, fields.dependsOn ?? task.dependsOn)
    if (blocker) throw new Rejection(blocker, '任务不能直接或间接依赖自己')
    return this.store.configureInvestigation(task.id, fields, link)
  }

  // Synchronous and atomic: retries of a platform message keep the first task, even after restart.
  // agent: the one new work takes here, so the task can be started from its card as it can in Antumi.
  // profileId: the saved agent its connection gives such tasks to. One that cannot take a task any
  // more (archived, or no longer developing) leaves the task with `agent`, for the owner to give out.
  createChannelTask({ title, details, repos, source, agent = null, profileId = null }: { title: string; details: string; repos: string[]; source: TaskChannelSource; agent?: AgentKind | null; profileId?: string | null }): Task {
    const existing = this.store.channelTask(source)
    if (existing) return existing
    const paths = [...new Set(repos.map(normalizeRepoPath))]
    const given = profileId ? this.profiles?.saved(profileId) ?? null : null
    const taking = given && !checkTaskProfile(given) ? given : null
    const task = this.store.create(title, { details, repos: withKnownWorktrees([], paths), channelSource: source, ...(taking ? { agent: taking.agent, profileId: taking.id } : { agent }) })
    this.projects.remember(paths)
    return this.named(this.changed(this.created(task)))
  }

  // A task made from an issue: the issue's text stays in its snapshot and the details start empty,
  // for the user (or a refining agent) to write the plan in. No repos yet: issues rarely say which.
  importTask({ title, agent, source, snapshot }: { title: string; agent: AgentKind | null; source: TaskSource; snapshot: SourceSnapshot }): Task {
    const task = this.store.create(title)
    return this.named(this.changed(this.created(this.store.update(task.id, { agent, source, sourceSnapshot: snapshot }))))
  }

  // Keys of the issues tasks were imported from, abandoned ones included: a redo keeps its source.
  importedKeys(provider: string, instance: string, excludeTaskId?: string): Set<string> {
    return new Set(
      this.store
        .list()
        .flatMap((task) => (task.id !== excludeTaskId && task.source?.provider === provider && task.source.instance === instance ? [task.source.key] : []))
    )
  }

  // Images are checked before the task exists, so a bad one leaves nothing behind.
  async createTask({ images, ...fields }: RpcParsedParams<'tasks.create'>, draft?: TaskDraftSource): Promise<Task> {
    const resolved = await this.resolveImages(images ?? [])
    return this.create(fields, resolved, draft)
  }

  // Appended here rather than sent as a whole list, so images uploaded together all land.
  async addImages(id: string, refs: readonly { id: string; name: string }[]): Promise<Task> {
    const task = this.get(id)
    const added = await this.resolveImages(refs)
    // Read again: another add may have landed while this one checked the files.
    const images = [...this.get(task.id).images]
    for (const image of added) {
      if (!images.some((existing) => existing.id === image.id)) {
        images.push(image)
      }
    }
    if (images.length > MAX_TASK_IMAGES) {
      throw new Rejection('too-many-images', `a task holds at most ${MAX_TASK_IMAGES} images`)
    }
    return this.changed(this.store.update(task.id, { images }))
  }

  private async resolveImages(refs: readonly { id: string; name: string }[]): Promise<TaskImage[]> {
    const images: TaskImage[] = []
    for (const ref of refs) {
      const info = await this.attachments.info(ref.id)
      if (!info) {
        throw new Rejection('attachment-not-found', `no image ${ref.id}`)
      }
      if (!images.some((image) => image.id === ref.id)) {
        images.push({ id: ref.id, name: ref.name.trim(), width: info.width, height: info.height })
      }
    }
    if (images.length > MAX_TASK_IMAGES) {
      throw new Rejection('too-many-images', `a task holds at most ${MAX_TASK_IMAGES} images`)
    }
    return images
  }

  updateImage(id: string, attachmentId: string, name: string): Task {
    const task = this.get(id)
    const images = task.images.map((image) => (image.id === attachmentId ? { ...image, name: name.trim() } : image))
    return this.changed(this.store.update(task.id, { images }))
  }

  removeImage(id: string, attachmentId: string): Task {
    const task = this.get(id)
    // The file stays: other tasks may show the same image, and nothing is deleted automatically yet.
    return this.changed(this.store.update(task.id, { images: task.images.filter((image) => image.id !== attachmentId) }))
  }

  setSnapshot(id: string, snapshot: SourceSnapshot, sourceOnly = false): Task {
    const task = this.get(id)
    const updated = this.store.update(task.id, { sourceSnapshot: snapshot })
    this.emit({ type: 'changed', task: updated, ...(sourceOnly ? { sourceOnly: true } : {}) })
    return updated
  }

  update({ id, title, details, repos, dependsOn, agent, squadId, profileId, starts, references, launch, autoRun }: RpcParsedParams<'tasks.update'>): Task {
    const task = this.get(id)
    if ((squadId !== undefined && squadId !== task.squadId) || (profileId && task.squadId)) {
      if (this.isLaunching(task.id) || task.status !== 'pending' || this.squads?.busy(task.id)) throw new Rejection('squad-busy', '开发开始后不能更换团队')
    }
    if (squadId && profileId) throw new Rejection('invalid-params', '任务交给一个智能体或一个团队，不能两者都选')
    // Whom it is given to: the saved agent named, or none once an agent or a squad is named
    // instead. A client from before names an agent alone, and so takes the task off a saved one.
    const givenTo = profileId !== undefined ? profileId : squadId || (agent !== undefined && agent !== task.agent) ? null : task.profileId ?? null
    const regiven = givenTo !== (task.profileId ?? null)
    if (regiven && (this.isLaunching(task.id) || task.status !== 'pending')) throw new Rejection('profile-managed', '任务开始后不能改交给别的智能体')
    if (task.squadId && squadId !== null && !givenTo && agent !== undefined && agent !== task.agent) throw new Rejection('squad-managed')
    if ((autoRun !== undefined || dependsOn !== undefined) && this.isLaunching(task.id)) throw new Rejection('run-in-progress')
    const patch: TaskPatch = { title, details, agent, launch, squadId, autoRun }
    if (squadId) { patch.agent = this.requireSquads().agent(squadId); patch.launch = { permissionMode: 'ask' } }
    if (regiven) {
      patch.profileId = givenTo
      if (givenTo) { patch.agent = this.taking(givenTo).agent; patch.squadId = null }
      // Its chat was the other agent's, with that one's instructions and memory.
      if (task.conversationId) this.chats?.dropProfile?.(task.conversationId)
    }
    // Words for an old title would name the branch after what the task no longer is.
    if (title !== undefined && title !== task.title) patch.slug = null
    // Another agent has models and modes of its own, so what was picked for the last one goes.
    if ((regiven || (patch.agent !== undefined && patch.agent !== task.agent)) && launch === undefined && !squadId) patch.launch = {}
    // Once the task has a conversation, its provider is the conversation's, whatever a launch says.
    if (patch.launch && task.conversationId) patch.launch = { ...patch.launch, modelProvider: this.requireChats().get(task.conversationId).modelProvider ?? null }
    if (repos !== undefined) {
      const blocker = checkEditProjects(task, this.isLaunching(task.id))
      if (blocker) throw new Rejection(blocker)
      patch.repos = withKnownWorktrees(task.repos, repos.map(normalizeRepoPath))
      if (patch.repos[0]?.path !== task.repos[0]?.path) {
        const fixed = checkChangePrimary(task)
        if (fixed) throw new Rejection(fixed)
      }
      const current = new Set(task.repos.map((repo) => repo.path))
      this.projects.remember(patch.repos.map((repo) => repo.path).filter((repoPath) => !current.has(repoPath)))
    }
    // References first: a project taken off them may be given a start in the same update.
    if (references !== undefined) {
      patch.repos = this.withReferences(task, patch.repos ?? task.repos, references)
    }
    if (starts !== undefined) {
      patch.repos = this.withStarts(task, patch.repos ?? task.repos, starts)
    }
    if (dependsOn !== undefined) {
      const ids = this.resolveIds(dependsOn)
      const blocker = checkDependencies((other) => this.store.dependsOn(other), task.id, ids)
      if (blocker) {
        throw new Rejection(blocker, 'a task cannot depend on itself, directly or through others')
      }
      patch.dependsOn = ids
    }
    const blocker = checkAutoRun({
      ...task,
      repos: patch.repos ?? task.repos,
      dependsOn: patch.dependsOn ?? task.dependsOn,
      agent: patch.agent === undefined ? task.agent : patch.agent,
      squadId: patch.squadId === undefined ? task.squadId : patch.squadId
    })
    if (autoRun && blocker) throw new Rejection(blocker)
    if (blocker) patch.autoRun = false
    return this.named(this.changed(this.store.update(task.id, patch)))
  }

  // Asks the task's agent for English words for its branch, ahead of the start that makes it, so the
  // start rarely waits. A failure is tried again at that start.
  private named(task: Task): Task {
    void this.nameBranch(task)
    return task
  }

  private nameBranch(task: Task): Promise<void> {
    const { id, title, slug, agent } = task
    if (!this.namer || !agent || slug !== null || !needsSlug(title)) return Promise.resolve()
    const modelProvider = (task.conversationId ? this.chats?.get(task.conversationId).modelProvider : task.launch.modelProvider) ?? null
    const key = `${id}\n${agent}\n${title}\n${modelProvider ?? ''}`
    const known = this.naming.get(key)
    if (known) return known
    const work = this.namer(agent, title, modelProvider)
      .then((words) => {
        const current = this.store.get(id)
        // The title may have changed meanwhile, and its own words are on their way.
        if (words && current?.title === title && current.slug === null) this.changed(this.store.update(id, { slug: words }))
      })
      .catch((error: unknown) => console.error(`[antumi-core] naming the branch of task ${id} failed:`, error instanceof Error ? error.message : error))
      .finally(() => this.naming.delete(key))
    this.naming.set(key, work)
    return work
  }

  // The task as a start lays its worktrees out: a branch is named once, when first made, so only then
  // are the words worth a short wait.
  private async withSlug(task: Task): Promise<Task> {
    if (task.repos.every((repo) => repo.branch !== null || repo.reference)) return task
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([this.nameBranch(task), new Promise<void>((resolve) => { timer = setTimeout(resolve, SLUG_WAIT_MS) })])
    clearTimeout(timer)
    return this.get(task.id)
  }

  // Only a ref of the form a start takes is kept: whether the repo has it is known when the branch
  // is made, and the picker only offers what it has.
  private withStarts(task: Task, repos: readonly TaskRepo[], starts: NonNullable<RpcParsedParams<'tasks.update'>['starts']>): TaskRepo[] {
    const picked = new Map(starts.map(({ path: repoPath, ref }) => [normalizeRepoPath(repoPath), ref]))
    for (const [repoPath, ref] of picked) {
      const repo = repos.find((each) => each.path === repoPath)
      if (!repo) throw new Rejection('repo-not-found', `${repoPath} is not one of the task's repos`)
      const blocker = checkEditStart(task, repo, this.isLaunching(task.id))
      if (blocker) throw new Rejection(blocker)
      if (ref !== null && !isStartRef(ref)) throw new Rejection('invalid-start', `${ref} is not a branch to start from`)
      if (ref !== null && repo.reference) throw new Rejection('repo-reference', `${repoPath} is only read, where it is`)
    }
    return repos.map((repo) => {
      const ref = picked.get(repo.path)
      return ref === undefined ? repo : { ...repo, startRef: ref }
    })
  }

  // A reference project is read where it is, so it has no start to pick.
  private withReferences(task: Task, repos: readonly TaskRepo[], wanted: NonNullable<RpcParsedParams<'tasks.update'>['references']>): TaskRepo[] {
    const picked = new Map(wanted.map(({ path: repoPath, reference }) => [normalizeRepoPath(repoPath), reference]))
    for (const [repoPath, reference] of picked) {
      const repo = repos.find((each) => each.path === repoPath)
      if (!repo) throw new Rejection('repo-not-found', `${repoPath} is not one of the task's repos`)
      if (reference === Boolean(repo.reference)) continue
      const blocker = checkEditReference({ ...task, repos: [...repos] }, repo, this.isLaunching(task.id))
      if (blocker) throw new Rejection(blocker)
    }
    return repos.map((repo) => {
      const reference = picked.get(repo.path)
      return reference === undefined || reference === Boolean(repo.reference) ? repo : { ...repo, reference, startRef: null }
    })
  }

  // Tasks whose agent is at work in their worktrees.
  async inUse(): Promise<ReadonlySet<string>> {
    return new Set(this.store.list().flatMap((task) =>
      this.isLaunching(task.id) || this.squads?.busy(task.id) || (task.conversationId !== null && this.chatTurn(task.conversationId) === 'running') ? [task.id] : []))
  }

  private chatTurn(conversationId: string): string | null {
    try {
      return this.chats?.get(conversationId).chat?.turn ?? null
    } catch {
      return null
    }
  }

  // A worktree is about to go: the task's chat agent, idle in it, is stopped first. One at work, or
  // a task still starting, keeps it.
  async releaseAgent(id: string): Promise<void> {
    const task = this.get(id)
    if (this.isLaunching(task.id)) throw new Rejection('run-in-progress')
    if (this.squads?.busy(task.id) || (task.conversationId && this.delegationBusy?.(task.conversationId))) throw new Rejection('worktree-in-use')
    if (!task.conversationId || !this.chats) return
    if (this.chats.get(task.conversationId).chat?.turn === 'running') throw new Rejection('worktree-in-use')
    await this.chats.stopForTask(task.id)
  }

  // The worktree was cleaned: running the task again lays it out anew from its branch.
  forgetWorktree(id: string, worktreePath: string): void {
    const task = this.store.get(id)
    if (!task?.repos.some((repo) => repo.worktreePath === worktreePath)) return
    this.changed(this.store.update(task.id, { repos: task.repos.map((repo) => (repo.worktreePath === worktreePath ? { ...repo, worktreePath: null } : repo)) }))
  }

  startOptions(id: string): Promise<RepoStartOptions[]> {
    const task = this.get(id)
    return startOptions(task, this.dependenciesOf(task))
  }

  // Full ids or short prefixes, deduplicated.
  private resolveIds(refs: readonly string[]): string[] {
    return [...new Set(refs.map((ref) => this.get(ref).id))]
  }

  move(id: string, status: TaskStatus): Task {
    const task = this.get(id)
    if (this.isLaunching(task.id)) throw new Rejection('run-in-progress')
    const blocker = checkMove(task, status)
    if (blocker) {
      throw new Rejection(blocker, `cannot move task from ${task.status} to ${status}`)
    }
    if (this.squads?.busy(task.id)) throw new Rejection('squad-busy')
    if (task.conversationId && this.delegationBusy?.(task.conversationId)) throw new Rejection('agent-call-writing', '请先等待委派工作结束')
    return this.changed(this.save(task.id, { status, awaitingInput: false }))
  }

  // Core accepting a task in review whose work was finished elsewhere (its issue closed by someone
  // else, its pull requests merged): not the user's say-so, so nothing that follows the user
  // accepting a task (a source's rule for it) is noted to write back.
  acceptFinished(id: string): Task {
    const task = this.get(id)
    if (task.status !== 'review') throw new Rejection('invalid-transition', `cannot accept a task that is ${task.status}`)
    if (this.isLaunching(task.id)) throw new Rejection('run-in-progress')
    if (this.squads?.busy(task.id)) throw new Rejection('squad-busy')
    if (task.conversationId && this.delegationBusy?.(task.conversationId)) throw new Rejection('agent-call-writing', '请先等待委派工作结束')
    return this.changed(this.save(task.id, { status: 'done', awaitingInput: false }, false))
  }

  // For "wrong approach, start over", in place: the agent stops, the work so far goes on a branch of
  // its own (see restartBranches), and the task is pending again, its plan with the attempt. Its
  // chat stays, and the next start begins there afresh, told why and where the last go is.
  async redo(id: string, reason: string | undefined): Promise<Task> {
    const task = this.get(id)
    const blocker = checkRedo(task)
    if (blocker) {
      throw new Rejection(blocker)
    }
    return this.launchChat(task, async () => {
      await this.squads?.cancel(task.id)
      await this.chats?.stopForTask(task.id)
      // A redo starts fresh: its old checklist progress must not tick items it has not done.
      await this.chats?.deletePromptBriefs?.(task.id)
      const attempt = task.attempts.length + 1
      const { repos, kept } = await restartBranches(task, this.dependenciesOf(task), attempt)
      const attempts = [...task.attempts, { reason: reason || null, branches: kept, at: Date.now() }]
      return this.changed(this.save(task.id, { status: 'pending', repos, attempts, plan: null, awaitingInput: false }))
    })
  }

  // Gives a task up: its agent stops, its chat and worktrees stay, and it can be reopened.
  async cancel(id: string, reason: string | undefined): Promise<Task> {
    const task = this.get(id)
    const blocker = checkCancel(task)
    if (blocker) {
      throw new Rejection(blocker)
    }
    if (this.isLaunching(task.id)) throw new Rejection('run-in-progress')
    await this.squads?.cancel(task.id)
    await this.chats?.stopForTask(task.id)
    // A planning checkout only ever served a start, which will not come.
    await this.removePlanning(task.id)
    return this.changed(this.save(task.id, { status: 'abandoned', abandonReason: reason || null, awaitingInput: false }))
  }

  // A cancelled task comes back where its work stands: under review with a worktree, else pending.
  reopen(id: string): Task {
    const task = this.get(id)
    const redoneAs = this.store.list().find((each) => each.derivedFrom === task.id) ?? null
    const blocker = checkReopen(task, redoneAs)
    if (blocker) {
      throw new Rejection(blocker)
    }
    return this.changed(this.save(task.id, { status: reopenStatus(task), abandonReason: null }))
  }

  // Planning is the default; direct execution uses the chosen permission mode. Before dependencies
  // are accepted, the task can only plan read-only. Resolves once the first message is on its way.
  // unattended: a scheduled run, which carries the task out in that mode without planning first.
  // What `options` leaves out comes from the task's launch, which a start by hand then keeps.
  // coordinator: a squad leader's brief; resume, when the leader planned the task itself, goes on
  // from that planning with what it read and settled instead of starting over.
  async start(id: string, allowBypass?: boolean, unattended?: UnattendedMode, options: TaskLaunchOptions = {}, coordinator?: string, resume = false, profile?: AgentProfile, hooks?: SquadOpeningHooks & {
    onLeaderReady?: (conversationId: string, handoffPath: string | null, worktrees: string[]) => void
    onAdoptedSetup?: (conversationId: string, worktrees: string[]) => void
    onLaunchSaved?: (launch: Task['launch']) => void
  }): Promise<Task> {
    if (this.get(id).squadId && !coordinator) {
      if (unattended) throw new Rejection('squad-schedule-unsupported')
      return this.requireSquads().start(id, allowBypass, options)
    }
    const chats = this.requireChats()
    // Given to a saved agent, it runs as that agent is saved now, on the agent it runs on now.
    const given = coordinator ? undefined : this.givenTo(this.get(id))
    if (given && !checkTaskProfile(given) && given.agent !== this.get(id).agent && this.get(id).status === 'pending') this.changed(this.store.update(id, { agent: given.agent, launch: {} }))
    const task = this.get(id)
    if (task.sourceInvestigationOnly) throw new Rejection('missing-repo', '请在原分析会话确认要改的项目后启动')
    const initial = this.sourceInitial(task)
    const firstStart = initial && task.status === 'running' ? { ...task, status: 'pending' as const } : task
    const startable = initial ? { ...firstStart, conversationId: null } : firstStart
    const dependencies = this.dependenciesOf(task)
    const blocker = unattended ? checkScheduleTask(startable, dependencies, given) : checkStart(startable, dependencies, given)
    if (blocker) {
      throw new Rejection(blocker)
    }
    const { agent } = task
    if (!agent) {
      throw new Rejection('invalid-task')
    }
    const automatic = unattended !== undefined || hooks?.automaticSource === true
    if (initial) this.checkSourceInitial(task, initial, automatic)
    if (!chats.capacityAvailable(agent, initial?.id ?? task.conversationId)) throw new Rejection('agent-capacity')
    return this.launchChat(task, async () => {
      // What was picked for this task, over what its saved agent brings: the agent's provider
      // always, until the task has a conversation, and its model and effort where no model was
      // picked. A client from before sends null for none picked, which is read the same.
      const picked = { ...task.launch, ...options }
      const launch = {
        ...picked, ...(given && !picked.model ? { model: given.model ?? null, effort: picked.effort ?? given.effort ?? null } : {}),
        ...(given && (!task.conversationId || initial) ? { modelProvider: given.modelProvider ?? null } : {}),
        ...(task.conversationId && !initial ? { modelProvider: chats.get(task.conversationId).modelProvider ?? null } : {}), ...(profile?.modelProvider ? { modelProvider: profile.modelProvider } : {})
      }
      // Unattended: the agent's own mode for how far the run may go, as its model takes it. A saved
      // agent the user holds to a mode that asks runs in that mode, and waits for them where it asks
      // (routineProfileRun); started by hand, it starts in the mode it is held to unless one is picked.
      const provider = initial ? launch.modelProvider ?? undefined : this.providerOf(task, launch)
      const held = given ? await this.profiles?.heldMode(given) ?? null : null
      const run = given && unattended ? routineProfileRun(given, {}) : null
      const waits = run?.kind === 'waits'
      // One held to no mode that asks is allowed everything, whatever unattended runs are set to.
      const going = run?.kind === 'allowed' ? run.mode : unattended
      // By hand with no mode picked, it plans where that is all the task can do yet.
      const unpicked = held && !checkStartMode(dependencies, held) ? held : 'plan'
      const selectedMode = run?.kind === 'waits' ? held ?? run.mode
        : going ? await chats.unattendedStartMode(agent, going, launch.model, provider) : launch.permissionMode ?? unpicked
      const permissionMode = restorePermissionMode(agent, selectedMode)
      const modeBlocker = checkStartMode(dependencies, permissionMode)
      if (modeBlocker) throw new Rejection(modeBlocker)
      // Allowing everything is the user's word on the agent: this start need not bring it again.
      const bypass = agentBypassMode(agent)
      const bypassable = !waits && (Boolean(allowBypass) || run?.kind === 'allowed' || (permissionMode === bypass && held === bypass))
      if (permissionMode === bypass && !bypassable && going !== 'bypass') throw new Rejection('chat-option-invalid', '全部放行需要先在设置中开启')
      const as = profile ?? given ?? undefined
      // A leader coordinates in its run's mode, held to that by its brief (see squadReaderMode).
      const chatMode = coordinator ? squadReaderMode(agent, permissionMode, Boolean(allowBypass)) : permissionMode
      await chats.validateStartOptions(agent, { ...launch, permissionMode: chatMode }, provider)
      if (!unattended) {
        // A task given to a saved agent keeps what was picked for it alone: the rest is the agent's,
        // as it is at each start. Its mode is a pick only where the start could take one, and took
        // another than the agent's.
        const own = startKind(dependencies) === 'plan' ? task.launch.permissionMode : permissionMode === (held ?? 'plan') ? undefined : permissionMode
        const saved = this.store.update(task.id, { launch: given ? { ...picked, permissionMode: own } : { ...launch, permissionMode } })
        hooks?.onLaunchSaved?.(saved.launch)
        this.changed(saved)
      }
      const images = await this.images(task)
      const imageIds = this.chatImageIds(task, images.prompt)
      if (startKind(dependencies) === 'plan') {
        const workspace = await prepareRefineWorkspace(task, dependencies, await this.taskRoot(task))
        const previous = this.previousAttempt(task)
        const brief = await this.promptDocument(task.id, chatPlanDocument(task, workspace, dependencies, previous, images.prompt))
        const { conversation, handoff } = await this.startTaskChat(task, agent, {
          cwd: workspace.cwd, extraDirs: workspace.dirs.filter((dir) => dir !== workspace.cwd && !workspace.references.has(dir)), referenceDirs: [...workspace.references], planOnly: true, session: 'new',
          readable: brief.path ? [...images.readable, brief.path] : images.readable, allowBypass: bypassable || allowBypass, ...launch, permissionMode, profile: as
        }, initial)
        await this.sendInitial(task, conversation.id, chatPlanPrompt(task, workspace, dependencies, previous, images.prompt, null, brief), imageIds, handoff)
        return this.changed(this.get(task.id))
      }
      const setups = await this.trustedSetups(task)
      const checkDependenciesNow = () => {
        if (!automatic) return
        const current = this.get(task.id)
        const startable = initial ? { ...current, status: 'pending' as const, conversationId: null } : current
        const check = hooks?.automaticSource ? checkStart : checkScheduleTask
        const blocker = check(startable, this.dependenciesOf(current))
        if (blocker) throw new Rejection(blocker)
      }
      checkDependenciesNow()
      // The worktrees are kept before the agent starts, so a failed start is retried in the same trees.
      const workspace = await prepareWorkspace(await this.withSlug(task), dependencies, await this.taskRoot(task), Date.now(), this.workspaceStarts(task.id))
      checkDependenciesNow()
      this.store.update(task.id, { repos: workspace.repos })
      const setupWorktrees = workspace.entries.filter((entry) => entry.created && entry.topLevel).map((entry) => entry.dir)
      const setupAbort = new AbortController()
      const setupEntry = { key: hooks?.setupKey ?? null, controller: setupAbort }
      const canLaunch = () => !setupAbort.signal.aborted && hooks?.shouldSendInitial?.() !== false
      const shouldDeliver = () => canLaunch() && this.get(task.id).status === 'running'
      let failures: string[] = []
      const prepareAdoptedWorkspace = async (id: string) => {
        await this.removePlanning(task.id)
        this.settingUp.set(task.id, setupEntry)
        try {
          if (hooks?.onAdoptedSetup) {
            this.changed(this.save(task.id, { status: 'running', awaitingInput: false }))
            hooks.onAdoptedSetup(id, setupWorktrees)
          }
          if (this.store.sourceInitialSetup(task.id) === 'done') {
            failures = await this.setUp(id, workspace, setups, setupAbort.signal)
          } else {
            this.store.setSourceInitialSetup(task.id, 'running')
            // The worktree may already exist if core stopped before this task reached setup.
            const entries = hooks ? workspace.entries : workspace.entries.map((entry) => ({ ...entry, created: !entry.reference }))
            failures = await this.setUp(id, { entries }, setups, setupAbort.signal)
            if (!setupAbort.signal.aborted) this.store.setSourceInitialSetup(task.id, 'done')
          }
          if (!setupAbort.signal.aborted) hooks?.onSetupDone?.()
        } finally {
          if (this.settingUp.get(task.id) === setupEntry) this.settingUp.delete(task.id)
        }
        checkDependenciesNow()
      }
      const previous = this.previousAttempt(task)
      const document = coordinator
        ? leaderStartDocument(task, workspace, dependencies, previous, images.prompt, task.plan)
        : taskStartDocument(task, workspace, dependencies, previous, images.prompt, task.plan)
      const brief = await this.promptDocument(task.id, document)
      const prompt = coordinator
        ? leaderStartPrompt(task, workspace, dependencies, previous, images.prompt, task.plan, coordinator, brief)
        : chatStartPrompt(task, workspace, dependencies, previous, images.prompt, task.plan, waits ? 'waits' : unattended !== undefined, permissionMode, unattended ? null : this.handedOut?.note(task) ?? null, brief)
      const started = await this.startTaskChat(task, agent, {
        cwd: workspace.cwd, extraDirs: workspace.extraDirs, referenceDirs: workspace.referenceDirs, planOnly: false, session: coordinator && resume ? 'resume' : 'new',
        readable: brief.path ? [...images.readable, brief.path] : images.readable,
        allowBypass: waits ? false : going === 'bypass' || bypassable || allowBypass, ...launch,
        permissionMode: chatMode, workspaceReadOnly: Boolean(coordinator), readOnlyByInstruction: Boolean(coordinator), profile: as,
        // A leader going on from its planning reads its brief first, in a handoff if it moved.
        deferOpening: Boolean(coordinator && (resume || initial)),
        ...(coordinator && resume ? { opening: { text: prompt, imageIds } } : {})
      }, initial, automatic, prepareAdoptedWorkspace, canLaunch).catch((error: unknown) => {
        if (error === openingCancelled) return null
        throw error
      })
      if (!started) return this.changed(this.get(task.id))
      const { conversation, handoff } = started
      const deferredOpening = chats.takeDeferredOpening?.(conversation.id) ?? null
      if (unattended) chats.markUnattended(conversation.id, going ?? unattended, permissionMode, waits)
      if (!handoff) await this.removePlanning(task.id)
      this.settingUp.set(task.id, setupEntry)
      try {
        if (!canLaunch()) {
          await chats.stopForTask(task.id)
          return this.changed(this.get(task.id))
        }
        this.changed(this.save(task.id, { status: 'running', awaitingInput: false }))
        hooks?.onLeaderReady?.(conversation.id, deferredOpening?.handoffPath ?? null, setupWorktrees)
        if (!handoff) {
          failures = await this.setUp(conversation.id, workspace, setups, setupAbort.signal)
          if (!setupAbort.signal.aborted) hooks?.onSetupDone?.()
        }
      } finally {
        if (this.settingUp.get(task.id) === setupEntry) this.settingUp.delete(task.id)
      }
      if (!shouldDeliver()) return this.changed(this.get(task.id))
      const firstMessage = deferredOpening?.text ?? prompt
      const sent = await this.sendInitial(task, conversation.id, [firstMessage, projectNote(setups, failures)].filter(Boolean).join('\n\n'), deferredOpening?.imageIds ?? imageIds, handoff, automatic, shouldDeliver, hooks?.deliveryRef)
      if (sent) hooks?.onInitialSent?.()
      return this.changed(this.get(task.id))
    })
  }

  // Whether the task could be carried out unattended as it stands (see checkScheduleTask).
  scheduleBlocker(id: string): ScheduleTaskBlocker | null {
    const task = this.get(id)
    const recovering = (task.status === 'pending' || task.status === 'running') && this.sourceInitial(task)
    const startable = recovering ? { ...task, status: 'pending' as const, conversationId: null } : task
    return checkScheduleTask(startable, this.dependenciesOf(task))
  }

  // Readies a chat task's agent before a message goes to it: planning goes on read-only, work goes on
  // in the worktrees (laid out again, so one the user removed comes back), on the same session. A
  // finished task goes back to running, as continuing it does.
  checkResumeChat(id: string, conversationId: string): void {
    const task = this.get(id)
    if (task.conversationId !== conversationId) throw new Rejection('task-conversation')
    const blocker = checkChatResume(task, this.dependenciesOf(task))
    if (blocker) throw new Rejection(blocker)
    if (this.isLaunching(id)) throw new Rejection('run-in-progress')
  }

  // Phone sends (including older apps) can only use an already prepared task chat.
  checkChatSend(taskId: string, conversation: Pick<Conversation, 'id' | 'sessionId' | 'planOnly'>): void {
    this.checkResumeChat(taskId, conversation.id)
    const task = this.get(taskId)
    if (!conversation.sessionId || (task.status === 'pending' ? !conversation.planOnly : task.status !== 'running' || conversation.planOnly)) {
      throw new Rejection('task-chat-needs-resume', 'resume this chat from its task before sending')
    }
  }

  // byUser: the user going on in the chat themselves (ConversationService.setSquadGuard).
  async resumeChat(id: string, allowBypass?: boolean, byUser = false): Promise<Task> {
    const task = this.get(id)
    const initial = task.conversationId ? this.sourceInitial(task) : undefined
    if (initial && (task.status === 'pending' || task.status === 'running')) {
      if (!byUser) throw new Rejection('run-in-progress', '任务正在等待首条指令')
      const receipt = this.chats?.sourceDeliveryReceipt?.(initial.id, initial.ref, 'uncertain')
      if (!receipt && !task.squadId) return this.start(task.id, allowBypass)
      // The user can instruct the new stage after reviewing a possibly delivered opening.
      if (receipt && !this.isLaunching(task.id)) this.store.settleSourceInitial(task.id)
    }
    // Before its squad runs, the leader plans as any task's agent does.
    if (task.squadId && task.status !== 'pending') return this.requireSquads().resume(id)
    const dependencies = this.dependenciesOf(task)
    const blocker = checkChatResume(task, dependencies)
    if (blocker) {
      throw new Rejection(blocker)
    }
    if (!task.agent) {
      throw new Rejection('invalid-task')
    }
    const turn = this.lastTurn(task)
    if (task.conversationId && turn?.state === 'failed' && (isContextOverflowText(turn.error) || isStreamIdleTimeoutText(turn.error))) {
      // The old native transcript overflowed or its gateway stopped answering: keep its checkpoint,
      // not its history.
      this.checkpointTask(id, [turn])
      return this.continueFromCheckpoint(id, allowBypass)
    }
    return this.goOnChatting(task, dependencies, task.agent, allowBypass, undefined, {}, byUser)
  }

  // Gives a chat task to another agent, which goes on at once from a handoff of what was said.
  async handoff(id: string, agent: AgentKind, note: string, allowBypass?: boolean, choice: HandoffChoice = {}): Promise<Task> {
    const chats = this.requireChats()
    const task = this.get(id)
    if (task.squadId) throw new Rejection('squad-managed')
    if (task.profileId) throw new Rejection('profile-managed', '交给智能体的任务沿用它的外部智能体，不能移交；要换人先改交给谁')
    if (agent === task.agent) throw new Rejection('conversation-same-agent')
    const turn = task.conversationId ? (chats.get(task.conversationId).chat?.turn ?? null) : null
    const dependencies = this.dependenciesOf(task)
    const blocker = checkTaskHandoff(task, dependencies, turn)
    if (blocker) throw new Rejection(blocker)
    // A task still being planned only plans, whoever takes it over.
    if (task.status === 'pending' && choice.permissionMode && choice.permissionMode !== 'plan') throw new Rejection('chat-option-invalid', 'a task being planned may only plan')
    const provider = choice.modelProvider === undefined ? this.providerOf(task, {}) : chats.pickedProvider(agent, choice.modelProvider)
    await chats.validateStartOptions(agent, choice, provider)
    return this.goOnChatting(task, dependencies, agent, allowBypass, note, choice)
  }

  // The provider the task's agent runs on: its conversation's once it has one, else as launched.
  private providerOf(task: Task, launch: TaskLaunchOptions): string | undefined {
    const fixed = task.conversationId ? this.requireChats().get(task.conversationId).modelProvider : launch.modelProvider
    return fixed ?? undefined
  }

  // The agent is the task's from here on once it has started.
  private async goOnChatting(task: Task, dependencies: readonly Task[], agent: AgentKind, allowBypass?: boolean, handoffNote?: string, { modelProvider: handoffProvider, ...choice }: HandoffChoice = {}, byUser = false): Promise<Task> {
    const chats = this.requireChats()
    if (!chats.capacityAvailable(agent, task.conversationId)) throw new Rejection('agent-capacity')
    return this.launchChat(task, async () => {
      const images = await this.images(task)
      const kept = () => agent === task.agent ? this.get(task.id) : this.changed(this.store.update(task.id, { agent }))
      if (task.status === 'pending') {
        const workspace = await prepareRefineWorkspace(task, dependencies, await this.taskRoot(task), { refresh: false })
        await chats.startForTask({ id: task.id, title: task.title, agent }, {
          cwd: workspace.cwd, extraDirs: workspace.dirs.filter((dir) => dir !== workspace.cwd && !workspace.references.has(dir)), referenceDirs: [...workspace.references], planOnly: true, session: 'resume',
          readable: images.readable, allowBypass, handoffNote, handoffProvider, byUser, ...choice
        })
        return kept()
      }
      const setups = await this.trustedSetups(task)
      const workspace = await prepareWorkspace(await this.withSlug(task), dependencies, await this.taskRoot(task), Date.now(), this.workspaceStarts(task.id))
      this.store.update(task.id, { repos: workspace.repos })
      const conversation = await chats.startForTask({ id: task.id, title: task.title, agent }, {
        cwd: workspace.cwd, extraDirs: workspace.extraDirs, referenceDirs: workspace.referenceDirs, planOnly: false, session: 'resume', readable: images.readable, allowBypass, handoffNote, handoffProvider, byUser, ...choice
      })
      // A worktree the user removed comes back without what setup put there; a failure shows in its tab.
      await this.setUp(conversation.id, workspace, setups)
      return task.status === 'running' ? kept() : this.changed(this.save(task.id, { agent, status: 'running', awaitingInput: false }))
    })
  }

  // Handed in by the user, the task goes for review only once each project's check passes; a check
  // that fails goes back to the agent to fix, and the task keeps running.
  // tell: a check that fails goes back to the agent to fix; without it the failure is only thrown,
  // its text the rejection's message.
  async submitChecked(id: string, tell = true): Promise<Task> {
    const task = this.get(id)
    const blocker = checkSubmit(task, this.turnOf(task))
    if (blocker) throw new Rejection(blocker)
    if (this.squads?.busy(task.id)) throw new Rejection('squad-busy')
    if (task.conversationId && this.delegationBusy?.(task.conversationId)) throw new Rejection('agent-call-writing', '请先等待委派工作结束')
    const { conversationId } = task
    if (!this.setup || !conversationId) return this.submit(id)
    if (this.checking.has(task.id)) throw new Rejection('check-running')
    this.checking.add(task.id)
    try {
      const failures = await this.setup.check(conversationId, task.repos.map((repo) => ({ path: repo.path, dir: repo.worktreePath ?? repo.path })))
      // The user may have gone on with the agent while it ran.
      const now = this.get(id)
      const after = checkSubmit(now, this.turnOf(now))
      if (after) throw new Rejection(after)
      if (failures?.length) {
        if (tell) await this.requireChats().send(conversationId, checkFailedPrompt(failures))
        throw new Rejection('check-failed', failures.join('\n\n'))
      }
    } finally {
      this.checking.delete(task.id)
    }
    return this.submit(id)
  }

  private turnOf(task: Task) {
    return task.conversationId ? (this.requireChats().get(task.conversationId).chat?.turn ?? null) : null
  }

  async checkTrustedSetups(id: string): Promise<void> {
    await this.trustedSetups(this.get(id))
  }

  abortSetup(id: string, key?: string): void {
    const entry = this.settingUp.get(id)
    if (entry && (key === undefined || entry.key === key)) entry.controller.abort()
  }

  // The config of each project whose worktree this start lays out, refused before anything is laid
  // out when the user has yet to trust its commands; going on in worktrees already there asks nothing.
  private async trustedSetups(task: Task, pendingWorktrees?: ReadonlySet<string>): Promise<TrustedSetup[]> {
    if (!this.setup) return []
    if (pendingWorktrees) {
      const paths = task.repos.flatMap((repo) => !repo.reference && repo.worktreePath && pendingWorktrees.has(repo.worktreePath) ? [repo.path] : [])
      return paths.length ? this.setup.requireTrusted(paths) : []
    }
    // A reference project is only read, where it is, so setup never runs there.
    const laidOut = await Promise.all(task.repos.map(async (repo) => repo.reference || (repo.worktreePath !== null && (await stat(repo.worktreePath).catch(() => null))?.isDirectory() === true)))
    return this.setup.requireTrusted(task.repos.filter((_, index) => !laidOut[index]).map((repo) => repo.path))
  }

  private async setUp(conversationId: string, workspace: { entries: readonly { topLevel: string | null; dir: string; created: boolean }[] }, setups: readonly TrustedSetup[], signal?: AbortSignal): Promise<string[]> {
    if (!this.setup || setups.length === 0) return []
    const made = workspace.entries.flatMap(({ topLevel, dir, created }) => (created && topLevel ? [{ topLevel, dir }] : []))
    return made.length ? this.setup.setUp(conversationId, made, setups, signal) : []
  }

  // A chat task is handed in for review by the user: its agent does not end with the work. A squad
  // hands its task in this way, without the projects' check.
  submit(id: string): Task {
    const task = this.get(id)
    const turn = task.conversationId ? (this.requireChats().get(task.conversationId).chat?.turn ?? null) : null
    if (this.squads?.busy(task.id)) throw new Rejection('squad-busy')
    if (task.conversationId && this.delegationBusy?.(task.conversationId)) throw new Rejection('agent-call-writing', '请先等待委派工作结束')
    const blocker = checkSubmit(task, turn)
    if (blocker) {
      throw new Rejection(blocker)
    }
    const submitted = this.save(task.id, { status: 'review', awaitingInput: false })
    return this.changed(submitted, { taskId: submitted.id, id: randomUUID() })
  }

  // Keeps the plan a task's read-only chat proposed, for when the task can run.
  async savePlan(id: string, stageId: string, requestId: string): Promise<Task> {
    const task = this.get(id)
    const blocker = checkSavePlan(task)
    if (blocker) {
      throw new Rejection(blocker)
    }
    if (!task.conversationId) {
      throw new Rejection('no-chat')
    }
    const kept = await this.requireChats().savePlan(task.conversationId, stageId, requestId)
    return this.changed(this.store.update(task.id, { plan: { ...kept, approved: false, stageId, requestId, createdAt: Date.now() } }))
  }

  // A plan approved in the task's chat is the one it carries out.
  recordPlan(taskId: string, plan: { markdown: string; agent: AgentKind; stageId: string; requestId: string }): void {
    if (this.store.get(taskId)) {
      this.changed(this.store.update(taskId, { plan: { ...plan, approved: true, createdAt: Date.now() } }))
    }
  }

  // Flags a task whose agent waits on the user: a running task whose agent is not working (it may
  // be gone), a planning one whose agent is up and not working.
  private delegationBusy: ((id: string) => boolean) | null = null
  setDelegationBusy(busy: (id: string) => boolean): void { this.delegationBusy = busy }
  chatChanged(conversation: Conversation): void {
    const task = conversation.taskId ? this.store.get(conversation.taskId) : null
    if (!task || this.store.sourceInitialPending(task.id)) {
      return
    }
    const provider = conversation.modelProvider ?? null
    if ((task.launch.modelProvider ?? null) !== provider) {
      this.changed(this.store.update(task.id, { launch: { ...task.launch, modelProvider: provider, model: null, effort: null } }))
    }
    const turn = conversation.chat?.turn ?? null
    const withCaller = turn !== 'awaiting' && (this.handedOut?.withCaller(task.id) ?? false)
    const waiting = this.settingUp.has(task.id) || this.delegationBusy?.(conversation.id) || withCaller ? false : task.squadId && task.status !== 'pending' ? (this.squads?.awaiting(task.id) ?? false) : task.status === 'running' ? turn !== 'running' : task.status === 'pending' && (turn === 'idle' || turn === 'awaiting')
    if (task.awaitingInput !== waiting) {
      this.changed(this.store.update(task.id, { awaitingInput: waiting }))
    }
  }

  async squadContext(id: string, worktree?: Pick<SquadWorktree, 'branch' | 'repos'>): Promise<{ text: string; readable: string[] }> {
    const task = this.get(id)
    const entries: WorkspaceEntry[] = worktree
      ? [
          ...worktree.repos.map((repo) => ({
            name: path.basename(repo.path), source: repo.source, dir: repo.dir, branch: worktree.branch,
            base: null, startRef: null, start: null, topLevel: null, created: false, reference: false
          })),
          ...task.repos.filter((repo) => repo.reference).map((repo) => ({
            name: path.basename(repo.path), source: repo.path, dir: repo.path, branch: null,
            base: null, startRef: repo.startRef, start: repo.start, topLevel: null, created: false, reference: true
          }))
        ]
      : task.repos.map((repo) => ({
          name: path.basename(repo.path), source: repo.path, dir: repo.worktreePath ?? repo.path, branch: repo.branch,
          base: null, startRef: repo.startRef, start: repo.start, topLevel: null, created: false, reference: Boolean(repo.reference)
        }))
    const cwd = entries[0]?.dir
    if (!cwd) throw new Rejection('missing-repo')
    const images = await this.images(task)
    return { readable: images.readable, text: `${agentPrompt(task, { cwd, extraDirs: entries.slice(1).flatMap((entry) => entry.reference ? [] : [entry.dir]), referenceDirs: entries.slice(1).flatMap((entry) => entry.reference ? [entry.dir] : []), multi: entries.length > 1, entries, repos: task.repos }, this.dependenciesOf(task), this.previousAttempt(task), images.prompt)}${task.plan ? `\n\n已确认规划：\n${task.plan.markdown}` : ''}` }
  }

  // launch: the mode the squad will develop in, kept while its leader plans.
  // A task goes to a squad or to a saved agent, never both: the saved agent a squad took it from
  // is put back if the squad's start comes to nothing.
  private readonly takenFrom = new Map<string, string>()
  assignSquad(id: string, squadId: string, agent: AgentKind, launch?: TaskLaunchOptions): Task {
    const given = this.get(id).profileId
    if (given) this.takenFrom.set(id, given)
    else this.takenFrom.delete(id)
    return this.changed(this.store.update(id, { squadId, profileId: null, agent, status: 'pending', ...(launch ? { launch } : {}) }))
  }

  restoreSquadAssignment(id: string, previous: Pick<Task, 'status' | 'squadId' | 'agent' | 'plan' | 'launch'>, expected: Pick<Task, 'squadId' | 'agent' | 'plan' | 'launch'>): void {
    const current = this.store.get(id)
    if (current?.status === 'pending' && current.squadId === expected.squadId && current.agent === expected.agent) {
      const { plan, launch, ...assignment } = previous
      const given = this.takenFrom.get(id)
      this.takenFrom.delete(id)
      this.changed(this.store.update(id, {
        ...assignment,
        ...(given && !assignment.squadId ? { profileId: given } : {}),
        ...(isDeepStrictEqual(current.plan, expected.plan) ? { plan } : {}),
        ...(isDeepStrictEqual(current.launch, expected.launch) ? { launch } : {})
      }))
    }
  }

  // A squad's leader plans the task with the user first, read-only, on its own model; the plan it
  // settles on is carried out when the squad starts (SquadService.start), by the same leader.
  async planForSquad(id: string, choice: ModelChoice & Pick<TaskLaunchOptions, 'modelProvider'>, brief: PlanBrief, profile?: AgentProfile, onStarted?: () => void): Promise<Task> {
    const chats = this.requireChats()
    const task = this.get(id)
    if (task.status !== 'pending') throw new Rejection('not-pending')
    if (!task.repos.length) throw new Rejection('missing-repo')
    const { agent } = task
    if (!agent) throw new Rejection('invalid-task')
    const initial = this.sourceInitial(task)
    if (initial) this.checkSourceInitial(task, initial, false)
    if (!chats.capacityAvailable(agent, initial?.id ?? task.conversationId)) throw new Rejection('agent-capacity')
    return this.launchChat(task, async () => {
      const dependencies = this.dependenciesOf(task)
      const images = await this.images(task)
      const workspace = await prepareRefineWorkspace(task, dependencies, await this.taskRoot(task))
      const previous = this.previousAttempt(task)
      const document = await this.promptDocument(task.id, chatPlanDocument(task, workspace, dependencies, previous, images.prompt))
      const { conversation, handoff } = await this.startTaskChat(task, agent, {
        cwd: workspace.cwd, extraDirs: workspace.dirs.filter((dir) => dir !== workspace.cwd && !workspace.references.has(dir)), referenceDirs: [...workspace.references], planOnly: true, session: 'new',
        readable: document.path ? [...images.readable, document.path] : images.readable, allowBypass: false, permissionMode: 'plan', ...choice, profile, ...(profile?.modelProvider ? { modelProvider: profile.modelProvider } : {})
      }, initial)
      onStarted?.()
      const prompt = chatPlanPrompt(task, workspace, dependencies, previous, images.prompt, brief, document)
      const imageIds = this.chatImageIds(task, images.prompt)
      if (handoff) await this.sendInitial(task, conversation.id, prompt, imageIds, handoff)
      else await chats.send(conversation.id, prompt, imageIds)
      return this.changed(this.get(task.id))
    })
  }

  keepSquadPlan(id: string, plan: NonNullable<Task['plan']>): Task {
    return this.changed(this.store.update(id, { plan }))
  }

  async resumeSquadLeader(id: string, leader?: ModelChoice & { permissionMode: ChatPermissionMode; allowBypass: boolean }, opening?: SquadOpeningHooks & {
    setupWorktrees: readonly string[]
    coordinator: string
    handoffPath: string | null
    profile?: AgentProfile
  }): Promise<Task> {
    const task = this.get(id)
    if (task.status === 'abandoned' || task.status === 'pending') throw new Rejection('not-running')
    const dependencies = this.dependenciesOf(task)
    if (dependencies.some((dependency) => dependency.status !== 'done')) throw new Rejection('dependencies-unfinished')
    const chats = this.requireChats()
    const conversation = task.conversationId ? chats.get(task.conversationId) : null
    if (!conversation) throw new Rejection('no-chat')
    const initial = opening ? this.sourceInitial(task) : undefined
    const automatic = opening?.automaticSource === true
    if (initial) this.checkSourceInitial(task, initial, automatic)
    return this.launchChat(task, async () => {
      const setupAbort = new AbortController()
      const setupEntry = { key: opening?.setupKey ?? null, controller: setupAbort }
      const canLaunch = () => !setupAbort.signal.aborted && opening?.shouldSendInitial?.() !== false
      if (opening) this.settingUp.set(task.id, setupEntry)
      try {
        const setupWorktrees = opening && new Set(opening.setupWorktrees)
        const setups = await this.trustedSetups(task, setupWorktrees)
        const workspace = await prepareWorkspace(task, dependencies, await this.taskRoot(task))
        this.store.update(task.id, { repos: workspace.repos })
        const images = await this.images(task)
        const imageIds = this.chatImageIds(task, images.prompt)
        const agent = initial ? task.agent ?? conversation.agent : conversation.agent
        const handoffPath = opening?.handoffPath
        let readable = handoffPath ? [...images.readable, handoffPath] : images.readable
        let prompt: string | undefined
        if (opening) {
          const document = await this.promptDocument(task.id, leaderStartDocument(task, workspace, dependencies, this.previousAttempt(task), images.prompt, task.plan))
          prompt = leaderStartPrompt(task, workspace, dependencies, this.previousAttempt(task), images.prompt, task.plan, opening.coordinator, document)
          if (document.path) readable = [...readable, document.path]
        }
        if (!canLaunch()) return this.changed(this.get(id))
        const started = await this.startTaskChat(task, agent, {
          cwd: workspace.cwd, extraDirs: workspace.extraDirs, referenceDirs: workspace.referenceDirs, planOnly: false,
          readable,
          // In its run's mode, by its brief alone; with no run to go by, fenced as it always was.
          workspaceReadOnly: true, readOnlyByInstruction: Boolean(leader), session: 'resume', allowBypass: false,
          ...(initial ? { ...task.launch, permissionMode: agentDescriptor(agent).readOnlyMode } : {}),
          ...leader,
          ...(opening?.profile ? { profile: opening.profile } : {}),
          deferOpening: Boolean(opening),
          ...(prompt && !handoffPath ? { opening: { text: prompt, imageIds } } : {})
        }, initial, automatic, undefined, canLaunch).catch((error: unknown) => {
          if (error === openingCancelled) return null
          throw error
        })
        if (!started) return this.changed(this.get(id))
        const deferred = chats.takeDeferredOpening?.(started.conversation.id)
        if (!canLaunch()) {
          await chats.stopForTask(task.id)
          return this.changed(this.get(id))
        }
        if (!opening || !setupWorktrees) {
          await this.setUp(started.conversation.id, workspace, setups)
          return task.status === 'running' ? this.get(id) : this.changed(this.save(task.id, { status: 'running', awaitingInput: false }))
        }
        if (this.get(id).status !== 'running') this.changed(this.save(id, { status: 'running', awaitingInput: false }))
        const shouldDeliver = () => canLaunch() && this.get(id).status === 'running'
        const entries = workspace.entries.map((entry) => ({ ...entry, created: !entry.reference && setupWorktrees.has(entry.dir) }))
        const failures = await this.setUp(started.conversation.id, { entries }, setups, setupAbort.signal)
        if (!setupAbort.signal.aborted) {
          if (initial) this.store.setSourceInitialSetup(id, 'done')
          opening.onSetupDone?.()
        }
        if (this.settingUp.get(task.id) === setupEntry) this.settingUp.delete(task.id)
        if (!shouldDeliver()) return this.changed(this.get(id))
        const text = handoffPath ? handoffMessage(handoffPath, prompt ?? '') : deferred?.text ?? prompt
        const sent = await this.sendInitial(task, started.conversation.id, [text, projectNote(setups, failures)].filter(Boolean).join('\n\n'), deferred?.imageIds ?? imageIds, started.handoff, automatic, shouldDeliver, opening.deliveryRef)
        if (sent) opening.onInitialSent?.()
        return this.changed(this.get(id))
      } finally {
        if (this.settingUp.get(task.id) === setupEntry) this.settingUp.delete(task.id)
      }
    })
  }

  setSquadWaiting(id: string, waiting: boolean): void {
    const task = this.store.get(id)
    if (task && task.awaitingInput !== waiting) this.changed(this.store.update(id, { awaitingInput: waiting }))
  }

  private requireSquads(): TaskSquads {
    if (!this.squads) throw new Rejection('squad-unavailable')
    return this.squads
  }

  private requireChats(): TaskConversations {
    if (!this.chats) {
      throw new Rejection('chat-unavailable', 'this core runs no chat-mode agents')
    }
    return this.chats
  }

  // Every task gets one brief file with its checklist and saved progress. Long documents keep
  // only a bounded digest in the prompt; short ones stay inline with the brief's path and progress.
  private async promptDocument(taskId: string, document: string): Promise<PromptDocument> {
    const chats = this.chats
    if (!chats?.writePromptBrief) {
      const digest = compactPromptDocument(document)
      return digest.compacted ? { text: digest.text, compacted: true } : { text: document, compacted: false }
    }
    return chats.writePromptBrief(taskId, 'task', document)
  }

  // One start at a time per task.
  private async launchChat<T>(task: Task, run: () => Promise<T>): Promise<T> {
    if (this.launching.has(task.id)) {
      throw new Rejection('run-in-progress')
    }
    this.launching.add(task.id)
    try {
      await this.gitGuard?.(task.repos.flatMap((repo) => [repo.path, ...(repo.worktreePath ? [repo.worktreePath] : [])]))
      return await run()
    } finally {
      this.launching.delete(task.id)
    }
  }

  // The user's images still on this machine go with the first message; the prompt lists them too.
  private chatImageIds(task: Task, images: PromptImages): string[] {
    return task.images.filter((_, index) => images.attached[index]?.path).slice(0, MAX_CHAT_IMAGES).map((image) => image.id)
  }

  // Lets the images a deleted task showed go, unless something else still refers to them.
  useAttachmentSweeper(sweeper: Pick<AttachmentSweeper, 'sweep'>): void {
    this.sweeper = sweeper
  }

  async delete(id: string): Promise<void> {
    const task = this.get(id)
    if (this.isLaunching(task.id)) throw new Rejection('run-in-progress')
    const dependents = this.store.dependents(task.id)
    const keepConversation = task.conversationId && task.conversationId === task.sourceInvestigationConversationId
    this.launching.add(task.id)
    try {
      await this.investigationTasks?.beforeDelete(task)
      await this.squads?.remove(task.id)
      if (keepConversation) await this.chats?.stopForTask(task.id)
      else await this.chats?.deleteForTask(task.id)
      await this.chats?.deletePromptBriefs?.(task.id)
      // Worktrees are left on disk: they may hold the only copy of the agent's work.
      if (!keepConversation) await this.removePlanning(task.id)
      this.store.delete(task.id, keepConversation ? this.investigationTasks?.transfer(task, false) : null)
      this.emit({ type: 'deleted', id: task.id })
      if (keepConversation && task.conversationId) this.chats?.publishTaskConversation?.(task.conversationId)
    } finally { this.launching.delete(task.id) }
    const shown = new Set([...task.images, ...(task.sourceSnapshot?.images ?? [])].map((image) => image.id))
    if (shown.size > 0) {
      void this.sweeper?.sweep(FREED_ATTACHMENT_GRACE_MS, shown)
        .catch((error: unknown) => console.error('[antumi-core] freeing a deleted task\'s images failed', error))
    }
    // Their dependency edges went with the task.
    dependents.forEach((dependent) => {
      const updated = this.store.get(dependent.id)
      if (updated) {
        this.changed(updated.autoRun ? this.store.update(updated.id, { autoRun: false }) : updated)
      }
    })
  }

  // The task's images as files on this machine: for the prompt, and for what the agent may read.
  private async images(task: Task): Promise<{ prompt: PromptImages; readable: string[] }> {
    const attached = await Promise.all(
      task.images.map(async (image, index) => ({ label: imageLabel(image, index), path: await this.attachments.pathOf(image.id) }))
    )
    const sourceImages = task.sourceSnapshot?.images ?? []
    const attachedIds = new Set(task.images.map((image) => image.id))
    const uniqueSource = task.sourceInvestigationConversationId
      ? [...new Map(sourceImages.filter((image) => !attachedIds.has(image.id)).map((image) => [image.id, image])).values()]
      : sourceImages
    const source = await Promise.all(
      uniqueSource.map(async (image) => ({ name: image.name, path: await this.attachments.pathOf(image.id) }))
    )
    const present = (list: readonly { path: string | null }[]) => list.flatMap((image) => (image.path ? [image.path] : []))
    return { prompt: { attached, source }, readable: [...present(attached), ...present(source)] }
  }

  private previousAttempt(task: Task): PreviousAttempt | null {
    const last = task.attempts.at(-1)
    if (last) return { reason: last.reason, branches: last.branches.map((kept) => kept.branch), redoneFrom: null }
    const predecessor = task.derivedFrom ? this.store.get(task.derivedFrom) : null
    if (!predecessor) return null
    const branches = predecessor.repos.flatMap((repo) => (repo.branch ? [repo.branch] : []))
    return { reason: predecessor.abandonReason, branches, redoneFrom: predecessor }
  }

  private dependenciesOf(task: Task): Task[] {
    return task.dependsOn.map((id) => this.store.get(id)).filter((dependency) => dependency !== null)
  }

  private changed(task: Task, reviewNotice?: TaskReviewNotice): Task {
    this.emit({ type: 'changed', task, ...(reviewNotice && { reviewNotice }) })
    return task
  }

  // Every status change goes through here, so a run is counted however the task moved. Keeping
  // the record is secondary: failing to never fails the move itself.
  // journal: whether the change is noted for what follows a status change (false only for core's
  // own acceptance, acceptFinished).
  private save(id: string, patch: TaskPatch, journal = true): Task {
    const before = this.store.get(id)
    const link = journal && before && patch.status && patch.status !== before.status ? this.statusJournal?.(before, patch.status) ?? undefined : undefined
    const after = this.store.update(id, patch.status && patch.status !== 'pending' ? { ...patch, autoRun: false } : patch, link)
    if (this.runs && before) {
      try {
        this.runs.transition(before, after, (run, endedAt) =>
          after.conversationId && this.chats ? this.chats.runUsage(after.conversationId, run.startedAt, endedAt) : null)
      } catch (error) {
        console.error('[antumi-core] recording the run failed:', error instanceof Error ? error.message : error)
      }
    }
    if (before && before.status !== after.status) {
      try { this.statusListener?.(before, after) } catch (error) {
        console.error('[antumi-core] a status listener failed:', error instanceof Error ? error.message : error)
      }
    }
    return after
  }
}

// What the agent's first message says of the projects' own commands: that check runs before review,
// and any setup that failed.
function projectNote(setups: readonly TrustedSetup[], failures: readonly string[]): string {
  const checks = [...new Set(setups.flatMap((setup) => (setup.config.check ? [setup.config.check] : [])))]
  return [
    checks.length ? `提交验收时 Antumi 会运行项目配置的检查：${checks.map((check) => `\`${check}\``).join('、')}，没通过就退回给你修复。交付前先自己运行一遍。` : null,
    ...failures.map((failure) => `工作区准备（项目配置的 setup）没有成功，需要的话先处理：${failure}`)
  ].filter(Boolean).join('\n\n')
}

function checkFailedPrompt(failures: readonly string[]): string {
  return `提交验收前运行项目配置的检查，没有通过，任务没有提交：\n\n${failures.join('\n\n')}\n\n请修复后告诉我，我会再提交。`
}
