import { randomUUID } from 'node:crypto'
import {
  AutoInvestigationConfig, AutoInvestigationRun, ChatPermissionMode, SOURCE_RUN_AWAITING_REPLY, SOURCE_RUN_STOPPED, agentDescriptor, answersUnattended, checkHubProfile, checkHubSquad, hubLeader, isStartRef, savedHubProfile, sourceHubConfig, sourceHubRun, sourceRunStop, type AgentKind, type AgentProfile, type ChatItem,
  type Squad, type SourceReport, type SourceTaskDraft, type SourceTaskProposal, type SourceFixInfo, type Task, type UnattendedMode, type AutoInvestigationInfo, type AutoInvestigationSummary, type Conversation, type RpcResult, type SourceIssue, type SourceOutcome
} from '@antumi/protocol'
import type { TaskCreationLink } from './task-store'
import { Rejection } from './rejection'
import { normalizeRepoPath } from './workspace'
import { SourceInvestigationStore, investigationInstance, type InvestigationRun, type InvestigationSettings } from './source-investigation-store'
import { CONTINUE_INSTRUCTION, continueRefFor, reconcile, runFacts, type SourceRunChecks, type SourceRunFacts } from './source-run-reconcile'
import { SOURCE_RUN_EVENT, type SourceRunEvents } from './source-run-events'
import { EXPIRED_MESSAGE, REPLY_GOING_ON, blockedMessage, retryingMessage, unaskedMessage, undeliveredMessage, waitingMessage, type QuestionDesk } from './source-question-loop'
import type { SourceQuestion } from './source-question-store'
import { HUB_UNFIT } from './source-hub'

export type InvestigationSnapshot = {
  provider: string; instance: string; binding: string; scope: string
  issues: readonly SourceIssue[]; handled: ReadonlySet<string>; healthy: boolean; refreshedAt: number
}
type Deps = {
  snapshot(provider: string, instance: string): InvestigationSnapshot | null
  validate(config: AutoInvestigationConfig, squad?: Squad): Promise<void>
  hubSquad?(id: string): Squad
  // The saved agent a hub may run as, as it is now (feature source-profiles).
  hubProfile?(id: string): AgentProfile | null
  available(config: AutoInvestigationConfig): string | null
  capacity(config: AutoInvestigationConfig): boolean
  getConversation(id: string): Conversation | null
  idle(id: string): boolean
  pendingDelivery?(id: string): boolean
  receipt(id: string, ref: string): 'submitted' | 'uncertain' | null
  launch(run: InvestigationRun): Promise<void>
  retry(run: InvestigationRun): Promise<void>
  resumeImages?(run: InvestigationRun): Promise<void>
  importedKeys?(provider: string, instance: string, excludeTaskId?: string): ReadonlySet<string>
  investigationTask?(id: string): Task | null
  reportOutcome?(id: string): SourceOutcome | undefined
  finishTask?(id: string, status: 'done' | 'abandoned'): void
  createTask?(proposal: SourceTaskProposal, run: InvestigationRun): Promise<Task>
  // The proposal as the saved agent it names would carry it out, or why that one cannot (source-hub.ts).
  executor?(proposal: SourceTaskProposal, run: InvestigationRun): SourceTaskProposal
  // The user going on with a conversation themselves: stops a task core advances there.
  takeoverFix?(id: string): void
  // Whether the task core advances in this conversation is stopped for its issue's change.
  fixHalted?(id: string): boolean
  changed(provider: string, instance: string, info: AutoInvestigationInfo, run?: AutoInvestigationRun): void
  // Reading the issue while the run goes on, and keeping what came of it.
  checks?: SourceRunChecks
  events?: SourceRunEvents
  // Core's own stop and go-ahead when the issue changed: never through the user's entry points,
  // which would count as taking the run over.
  stopTurn?(id: string): Promise<void>
  send?(id: string, text: string, ref: string): Promise<void>
  sent?(id: string, ref: string): boolean
  // Starts the agent again where core's stop ended its process.
  resume?(id: string): Promise<void>
  continueFix?(id: string): Promise<void>
  // The analysis went on from these facts: a task it opened starts from them too.
  analysisContinued?(id: string, startFacts: SourceRunFacts | undefined): void
  // Asking on the issue when the analysis needs input, by the report it saved.
  questions?: QuestionDesk
  report?(id: string): SourceReport | null
}
const BACKOFF = [60_000, 5 * 60_000, 15 * 60_000]
const QUEUED = new Set(['queued', 'retry-wait'])
const ACTIVE = new Set(['preparing', 'running'])
const CONNECTION_BLOCKED = new Set(['source-auth-failed', 'source-not-configured', 'source-bad-query', 'source-invalid-settings'])
const READ_ONLY_UNSUPPORTED = 'agent-read-only-unsupported'
const FATAL = new Set(['invalid-configuration', 'source-not-found', 'source-forbidden', 'source-invalid-key', 'source-auth-failed', 'source-bad-query', 'source-not-configured', 'missing-repo', 'agent-unavailable', READ_ONLY_UNSUPPORTED, 'chat-option-invalid', 'model-provider-unavailable',
  ...Object.keys(HUB_UNFIT)])
function waitingOnDelegation(conversation: Conversation): boolean {
  // A member may be waiting for an answer from the caller while the caller is at work.
  if (conversation.chat?.turn === 'running' && !conversation.chat.betweenTurns) return false
  return Boolean(conversation.delegationDelivery || conversation.delegationWaiting || conversation.delegation?.awaiting)
}

// Only an instruction from the user's own chat turn can authorize a repair.
export function repairReply(text: string): 'as-proposed' | 'with-scope' | null {
  const value = text.trim()
  if (/[?？]|[吗么呢][。！!\s]*$|(?:不(?:用|要|需要)?|无需|别)(?:新建|创建|建)任务/u.test(value)) return null
  const start = /^(?:(?:请|麻烦)?(?:帮我)?(?:直接|现在|可以)?(?:开始(?:修复|执行)|确认(?:修复|执行)|修复这个(?:问题|缺陷|Bug)|修复它|修一下|(?:就)?按(?:这个|当前|以上)?方案(?:修(?:复)?|执行))|(?:please\s+)?(?:start (?:the )?(?:repair|work)|fix (?:this|it|the issue|the bug))(?=$|[\s,.:;!]))/iu.exec(value)
  const scoped = start ? null : /^(?:(?:请|麻烦|帮我|直接)\s*)*(?:[只仅](?:改|修改|修复)|(?:请|麻烦|帮我|直接)\s*修复)/u.exec(value)
  const prefix = start ?? scoped
  if (!prefix) return null
  const rest = value.slice(prefix[0].length).replace(/^(?:吧|了)?[\s,，.。!！:：;；]*/u, '')
  if (/^(?:如果|的话|吗|是否|会不会|能不能|值不值得|之前|(?:但(?:是)?[，,\s]*)?先(?:等等|别|不)|if\b|whether\b|only if\b|later\b)/iu.test(rest)
    || /(?:的话|是否|会不会|能不能|怎么做|什么影响|的方案是什么)/u.test(rest)) return null
  return rest ? 'with-scope' : start ? 'as-proposed' : null
}

const beginAt = (at: number) => { const d = new Date(at); d.setHours(0, 0, 0, 0); return d.getTime() }
const resetAt = (at: number) => { const d = new Date(at); d.setHours(24, 0, 0, 0); return d.getTime() }
export const investigationRef = (id: string) => `auto-investigate:${id}`
// The mode an automatic investigation runs in: the one picked, else where the agent only reads.
export const investigationPermission = (agent: AgentKind, mode: ChatPermissionMode | undefined): ChatPermissionMode =>
  mode ?? agentDescriptor(agent).discussionMode
// How core answers for the user while an investigation runs in this mode. A mode picked is taken
// literally: allowing everything is answered for, any other waits for the user. None picked leaves
// the agent where it only reads, and an analysis that only reads never waits on anyone: what reads
// goes through (Antumi's own tools among it), the rest, a plan too, is refused.
export function investigationAnswering(agent: AgentKind, picked: ChatPermissionMode | undefined, permission: ChatPermissionMode): { mode?: UnattendedMode; permission: ChatPermissionMode; reads?: 'only' } {
  if (permission === 'bypass') return { mode: 'bypass', permission }
  const { discussionMode, readOnlyMode } = agentDescriptor(agent)
  return !picked && (permission === discussionMode || permission === readOnlyMode) ? { mode: 'acceptEdits', permission, reads: 'only' } : { permission }
}

// A durable discovery ledger and one foreground investigation slot, separate from unattended runs.
export class SourceInvestigationService {
  private timer: ReturnType<typeof setInterval> | undefined
  private ticking: Promise<void> | null = null
  private rerun = false
  private ready = false
  private stopped = false
  private closed = false
  private lastInstance: string | null = null
  private readonly failures = new Map<string, string>()
  private readonly preparing = new Set<string>()
  private readonly imageDownloads = new Set<string>()
  private readonly continuing = new Set<string>()
  // Core's stops still under way, by run: going on waits for them, and a pass does not stop twice.
  private readonly stopping = new Map<string, Promise<void>>()
  // Agents started again to go on from a stop: a pass must not take that start for one behind its back.
  private readonly resuming = new Set<string>()
  // Runs whose question is being looked at, so a pass does not deliver a reply twice.
  private readonly replying = new Set<string>()
  private readonly repairReplies = new Map<string, { ref: string; delivered: boolean; completed: boolean; draftId?: string }>()
  private startConfirmedRepair: ((id: string, draftId: string) => Promise<Task>) | undefined

  configurationsUsingProfile(profileId: string): { provider: string; instance: string }[] {
    return this.store.settings().filter((entry) => entry.config.profileId === profileId).map(({ provider, instance }) => ({ provider, instance }))
  }

  setRepairStarter(start: (id: string, draftId: string) => Promise<Task>): void { this.startConfirmedRepair = start }

  beforeUserReply(id: string, text: string, ref: string, startsTurn = true): ((sent: boolean) => void) | undefined {
    if (this.repairReplies.get(id)?.ref === ref) return
    this.cancelRepairReply(id)
    if (!startsTurn) return
    const intent = repairReply(text)
    if (!intent) return
    const task = this.deps.investigationTask?.(id)
    const conversation = this.deps.getConversation(id)
    const run = this.store.run(id)
    if (!task?.sourceInvestigationOnly || run?.conversationId !== id || this.isPullRequest(run) || !conversation || conversation.archivedAt != null || !this.deps.idle(id)) return
    const draft = intent === 'as-proposed' ? this.taskDraft(id) : null
    const request = { ref, delivered: false, completed: false, draftId: draft?.id }
    this.repairReplies.set(id, request)
    return (sent) => {
      if (this.repairReplies.get(id) !== request) return
      if (!sent) this.repairReplies.delete(id)
      else { request.delivered = true; this.changed() }
    }
  }

  cancelRepairReply(id: string): void { this.repairReplies.delete(id) }

  replyTurn(id: string, items: readonly ChatItem[]): void {
    const request = this.repairReplies.get(id)
    if (!request) return
    const turn = items.find((item) => item.kind === 'turn' && item.id === `turn:${request.ref}`)
    if (turn?.kind !== 'turn') return
    if (turn.state === 'completed') request.completed = true
    else this.repairReplies.delete(id)
  }

  private advanceRepairReplies(): void {
    if (!this.startConfirmedRepair) return
    for (const [id, request] of this.repairReplies) {
      if (!request.delivered) continue
      const chat = this.deps.getConversation(id)
      if (!chat || chat.archivedAt != null || !chat.sessionId) {
        this.repairReplies.delete(id)
        continue
      }
      if (!request.completed || !this.deps.idle(id) || this.downloadingImages(id) || this.store.run(id)?.imagesPending) continue
      this.repairReplies.delete(id)
      const draft = this.taskDraft(id)
      if (!draft || draft.id !== request.draftId) continue
      void this.startConfirmedRepair(id, draft.id).catch((error: unknown) => {
        if (this.stopped) return
        const run = this.store.run(id)
        if (run) this.update(run, { reason: 'repair-start-failed', message: error instanceof Error ? error.message : String(error) })
      })
    }
  }
  constructor(readonly store: SourceInvestigationStore, private readonly deps: Deps, private readonly now: () => number = Date.now) {}

  start(): void {
    this.timer = setInterval(() => { void this.tick() }, 60_000)
    this.timer.unref()
  }
  async stop(): Promise<void> {
    if (this.closed) return
    this.suspend()
    await this.ticking
    this.store.close()
    this.closed = true
  }
  suspend(): void {
    this.stopped = true
    clearInterval(this.timer)
  }
  reconciled(): void {
    this.ready = true
    for (const run of this.store.runs()) this.settleTask(run)
    void this.tick()
  }
  info(provider: string, instance: string): AutoInvestigationInfo {
    const setting = this.store.setting(provider, instance)
    const config = setting?.config ?? AutoInvestigationConfig.parse({})
    const { today, queued } = this.store.counts(provider, instance, beginAt(this.now()), resetAt(this.now()))
    let reason = setting?.reason === READ_ONLY_UNSUPPORTED ? null : setting?.reason ?? null
    let message = reason ? setting?.message ?? null : null
    const failure = this.failures.get(investigationInstance(provider, instance))
    if (failure) { reason = 'storage-failed'; message = failure }
    if (!reason && config.enabled && today >= config.dailyLimit) reason = 'daily-limit'
    const summary: AutoInvestigationSummary = {
      baselineReady: setting?.baselineReady ?? false, today,
      queued,
      reason, message, resetsAt: resetAt(this.now()), possiblyTruncated: setting?.possiblyTruncated ?? false
    }
    return { config, summary }
  }
  issue(provider: string, instance: string, key: string): AutoInvestigationRun | undefined {
    const binding = this.store.setting(provider, instance)?.binding
    const run = binding ? this.store.byIssue(binding, key) : null
    return run ? AutoInvestigationRun.parse(run) : undefined
  }
  list(provider: string, instance: string, cursor: string | undefined, limit: number) {
    const runs = this.store.runs(provider, instance)
    const offset = cursor === undefined ? 0 : runs.findIndex((run) => run.id === cursor) + 1
    if (cursor !== undefined && offset === 0) throw new Rejection('invalid-params', 'Invalid investigation cursor')
    const items = runs.slice(offset, offset + limit).map((run) => AutoInvestigationRun.parse(run))
    return { items, nextCursor: offset + items.length < runs.length ? items.at(-1)?.id ?? null : null }
  }
  async save(provider: string, instance: string, config: AutoInvestigationConfig): Promise<void> {
    const previous = this.store.setting(provider, instance)
    // Older clients cannot edit repair policy; saving their investigation fields must keep it.
    if (config.autoFix === undefined && previous?.config.autoFix) config = { ...config, autoFix: previous.config.autoFix }
    // A save from an older client keeps the team unless it chose a different agent.
    const { squadId: picked, ...single } = config
    const squadId = picked === undefined && !config.profileId && previous?.config.agent === config.agent ? previous?.config.squadId : picked
    if (squadId && (provider !== 'github' || config.profileId)) throw new Rejection('invalid-params', '只有 GitHub 事项可以选择团队，不能同时选择智能体')
    const squad = squadId && config.enabled ? this.hubSquad(squadId) : undefined
    if (squadId) {
      const { model, effort, modelProvider, permissionMode, profileId, ...rest } = single
      config = { ...rest, squadId, agent: squad ? hubLeader(squad).agent : config.agent }
    } else config = this.hubConfig(previous?.config, single)
    if (config.enabled) {
      if (!config.agent) throw new Rejection('invalid-params', '请选择中枢 Agent')
      await this.deps.validate(config, squad)
      if (config.profileId) {
        const blocker = checkHubProfile(this.deps.hubProfile?.(config.profileId) ?? null)
        if (blocker) throw new Rejection(blocker, HUB_UNFIT[blocker])
      }
    }
    const cancelled = this.store.transaction(() => {
      this.store.saveSetting({ provider, instance, config, binding: previous?.binding ?? null, scope: previous?.scope ?? null,
        baselineReady: config.enabled && previous?.config.enabled ? previous.baselineReady : false,
        reason: null, message: null, possiblyTruncated: previous?.possiblyTruncated ?? false })
      return config.enabled ? [] : this.cancelPending(provider, instance)
    })
    for (const run of cancelled) this.settleTask(run)
    this.failures.delete(investigationInstance(provider, instance))
    const snapshot = this.deps.snapshot(provider, instance)
    if (config.enabled && snapshot?.healthy) this.accept(snapshot)
    this.announce(provider, instance)
    void this.tick()
  }
  private hubSquad(id: string): Squad {
    const squad = this.deps.hubSquad?.(id)
    if (!squad) throw new Rejection('squad-not-found', '中枢团队不存在，请重新选择')
    const blocker = checkHubSquad(squad)
    if (blocker) throw new Rejection(blocker, blocker === 'squad-archived' ? '中枢团队已归档，请重新选择'
      : blocker === 'agent-read-only-unsupported' ? '中枢团队的队长不支持只读分析' : '中枢团队有成员不支持无人值守运行')
    return squad
  }
  // The settings as the hub runs as the saved agent they name, which is checked only where the
  // hub is to run; none named, a bare agent's.
  private hubConfig(previous: AutoInvestigationConfig | undefined, config: AutoInvestigationConfig): AutoInvestigationConfig {
    const { profileId: _named, ...bare } = config
    const profileId = savedHubProfile(previous, config)
    if (!profileId) return bare
    const profile = this.deps.hubProfile?.(profileId) ?? null
    const blocker = checkHubProfile(profile)
    if (config.enabled && blocker) throw new Rejection(blocker, HUB_UNFIT[blocker])
    return profile ? sourceHubConfig(config, profile) : { ...bare, profileId }
  }
  reset(provider: string, instance: string): void {
    const setting = this.store.setting(provider, instance)
    if (!setting) return
    const cancelled = this.store.transaction(() => {
      this.store.saveSetting({ ...setting, baselineReady: false, reason: null, message: null })
      return this.cancelPending(provider, instance)
    })
    for (const run of cancelled) this.settleTask(run)
    this.announce(provider, instance)
  }
  accept(snapshot: InvestigationSnapshot): void {
    const setting = this.store.setting(snapshot.provider, snapshot.instance)
    if (!setting?.config.enabled || !snapshot.healthy) return
    try {
      const cancelled = this.store.transaction(() => {
        const baseline = !setting.baselineReady || setting.binding !== snapshot.binding || setting.scope !== snapshot.scope
        const cancelled = baseline ? this.cancelPending(snapshot.provider, snapshot.instance) : []
        for (const issue of snapshot.issues) {
          if (this.store.seen(snapshot.binding, issue.key)) continue
          const runId = baseline ? undefined : randomUUID()
          this.store.remember(snapshot.binding, issue.key, runId)
          if (baseline) continue
          const skipped = snapshot.handled.has(issue.key)
          const now = this.now()
          this.store.saveRun({ id: runId!, provider: snapshot.provider, instance: snapshot.instance, binding: snapshot.binding,
            scope: snapshot.scope, key: issue.key, title: issue.title, url: issue.url, status: skipped ? 'skipped' : 'queued',
            conversationId: null, config: null, submitted: false, imagesPending: false, aliases: [],
            reason: skipped ? 'already-handled' : null, message: null, attempts: 0, retryAt: null,
            createdAt: now, updatedAt: now, startedAt: null, canRetry: false })
        }
        this.store.saveSetting({ ...setting, binding: snapshot.binding, scope: snapshot.scope, baselineReady: true,
          reason: null, message: null, possiblyTruncated: snapshot.issues.length >= 200 })
        return cancelled
      })
      for (const run of cancelled) this.settleTask(run)
      this.failures.delete(investigationInstance(snapshot.provider, snapshot.instance))
      this.announce(snapshot.provider, snapshot.instance)
      void this.tick()
    } catch (error) {
      this.failures.set(investigationInstance(snapshot.provider, snapshot.instance), error instanceof Error ? error.message : String(error))
      console.error('[antumi-core] automatic investigation discovery failed:', error)
      this.announce(snapshot.provider, snapshot.instance)
    }
  }
  images(id: string, pending: boolean): void {
    if (pending) this.imageDownloads.add(id)
    else this.imageDownloads.delete(id)
    const run = this.store.run(id)
    if (run) this.update(run, { imagesPending: pending })
  }
  preparation(id: string, running: boolean): void {
    if (running) this.preparing.add(id)
    else if (this.preparing.delete(id)) this.changed()
  }
  canonical(id: string, key: string, issueTypeId?: string): void {
    const run = this.require(id)
    const typed = issueTypeId === undefined ? run : { ...run, issueTypeId }
    if (run.key === key || run.aliases.includes(key)) {
      if (typed.issueTypeId !== run.issueTypeId) this.store.saveRun(typed)
      return
    }
    if (this.store.seen(run.binding, key)) throw new Rejection('source-already-investigated', '问题已处理')
    this.store.transaction(() => {
      this.store.remember(run.binding, key, run.id)
      this.store.saveRun({ ...typed, aliases: [...run.aliases, key] })
    })
  }
  submitted(id: string): void {
    const run = this.store.run(id)
    if (run && ACTIVE.has(run.status)) this.update(run, { submitted: true, status: 'running', startedAt: run.startedAt ?? this.now() })
    void this.tick()
  }
  created(id: string, at: number): void {
    const run = this.store.run(id)
    if (run && run.startedAt === null) this.update(run, { startedAt: at })
  }
  owns(id: string): boolean {
    const run = this.store.run(id)
    return !!run && ACTIVE.has(run.status)
  }
  // Keep the approval policy of already-started read-only investigations.
  unattended(id: string): { mode?: UnattendedMode; permission: ChatPermissionMode; reads?: 'only'; waits?: true } | null {
    const run = this.store.run(id)
    const config = run?.config
    // Waiting on a reply on the issue is still unattended: the reply starts its turn before the run runs again.
    if (!run || !config?.agent || !(ACTIVE.has(run.status) || (run.status === 'waiting-user' && (run.reason === 'user-input' || run.reason === SOURCE_RUN_AWAITING_REPLY)))) return null
    const conversation = this.deps.getConversation(id)
    const selected = ChatPermissionMode.safeParse(conversation?.chatOptions?.permissionMode).data
    if (conversation?.workspaceReadOnly) return { mode: 'acceptEdits', permission: selected ?? agentDescriptor(config.agent).readOnlyMode, reads: 'only' }
    // A hub run as a saved agent held to a mode goes as the user holds it: allowed everything, or
    // waiting for them where its mode asks (answersUnattended).
    const profile = conversation?.profile
    const how = sourceHubRun(profile, config.permissionMode)
    if (profile && how.kind === 'held') {
      const permission = selected ?? how.mode
      return answersUnattended(profile) ? { mode: 'bypass', permission } : { permission, waits: true }
    }
    const permission = selected ?? investigationPermission(config.agent, config.permissionMode)
    return investigationAnswering(config.agent, config.permissionMode, permission)
  }
  managed(id: string): boolean {
    const run = this.store.run(id)
    return !!run && (ACTIVE.has(run.status) || run.status === 'waiting-user')
  }
  waiting(id: string, reason: string): void {
    const run = this.store.run(id)
    if (run && ACTIVE.has(run.status)) this.update(run, { status: 'waiting-user', reason, canRetry: false })
  }
  pending(id: string): InvestigationRun | null { return this.store.run(id) }
  // Stopped for its issue's change: nothing is to wake its agent until the user goes on.
  halted(id: string): boolean {
    const run = this.store.run(id)
    return run?.status === 'waiting-user' && run.reason === SOURCE_RUN_STOPPED
  }
  run(id: string): AutoInvestigationRun | null {
    const run = this.store.run(id)
    return run ? AutoInvestigationRun.parse(run) : null
  }
  downloadingImages(id: string): boolean { return this.imageDownloads.has(id) }
  // Only the user going on themselves (their own message, or stopping the agent) ends the run.
  takeover(id: string, reason: 'user-stopped' | null = null): void {
    if (reason === 'user-stopped') this.cancelRepairReply(id)
    this.deps.takeoverFix?.(id)
    const run = this.store.run(id)
    if (run) this.deps.questions?.cancel(run.id, reason ?? 'user-took-over')
    if (run?.conversationId && run.status !== 'handed-over') {
      this.update(run, { status: 'handed-over', reason, message: null, canRetry: false, retryAt: null, stop: undefined })
      void this.tick()
    }
  }
  // The user starting a run's agent again themselves, after core stopped it for its issue's change,
  // takes the run over: a pass would otherwise stop that start too, before anything they send arrives.
  userResuming(id: string): void {
    if (this.halted(id) || this.deps.fixHalted?.(id)) this.takeover(id)
  }
  // An answer to what the agent asked, or a retry of its turn, goes on with the run rather than taking it over.
  answered(id: string): void {
    const run = this.store.run(id)
    if (run) this.resume(run, true)
  }
  deleted(id: string): void {
    this.cancelRepairReply(id)
    const run = this.store.run(id)
    if (!run) return
    this.deps.questions?.cancel(run.id, 'conversation-deleted')
    this.update(run, { status: ACTIVE.has(run.status) || run.status === 'waiting-user' || run.status === 'retry-wait' ? 'cancelled' : run.status,
      conversationId: null, taskDraft: undefined, reason: 'conversation-deleted', retryAt: null, canRetry: false })
    void this.tick()
  }
  failure(id: string, reason: string, message: string): void {
    const run = this.store.run(id)
    if (!run || !ACTIVE.has(run.status)) return
    if (CONNECTION_BLOCKED.has(reason)) {
      const setting = this.store.setting(run.provider, run.instance)
      if (setting) this.store.saveSetting({ ...setting, reason, message })
    }
    const receipt = this.deps.receipt(id, investigationRef(id))
    if (receipt || run.submitted) {
      this.update(run, { status: 'failed', reason: receipt === 'uncertain' ? 'delivery-uncertain' : reason, message, canRetry: false, retryAt: null })
    } else if (reason === 'source-already-investigated') {
      this.update(run, { status: 'skipped', reason: 'already-handled', message, retryAt: null })
    } else if (reason === 'agent-capacity') {
      this.update(run, { status: 'retry-wait', retryAt: this.now(), reason, message })
    } else if (!run.submitted && !FATAL.has(reason) && run.attempts <= BACKOFF.length) {
      this.update(run, { status: 'retry-wait', retryAt: this.now() + BACKOFF[run.attempts - 1]!, reason, message })
    } else {
      this.update(run, { status: 'failed', retryAt: null, reason, message, canRetry: !run.submitted })
    }
    void this.tick()
  }
  retry(id: string): AutoInvestigationRun {
    const run = this.require(id)
    // Expedite the existing schedule without resetting its backoff budget.
    const waiting = run.status === 'retry-wait' && run.conversationId === id
    if (this.draftAlreadyLinked(run) || (!waiting && !run.canRetry) || run.submitted) throw new Rejection('invalid-params', '请打开会话继续处理')
    const setting = this.store.setting(run.provider, run.instance)
    if (!setting?.config.enabled || !setting.baselineReady || run.binding !== setting.binding || run.scope !== setting.scope) throw new Rejection('source-changed', '请检查来源和事项自动化设置')
    this.store.saveSetting({ ...setting, reason: null, message: null })
    const next = this.update(run, { status: 'retry-wait', attempts: waiting ? run.attempts : 0, retryAt: this.now(), canRetry: false, reason: null, message: null })
    void this.tick()
    return AutoInvestigationRun.parse(next)
  }
  cancel(id: string): AutoInvestigationRun {
    const run = this.require(id)
    if (!QUEUED.has(run.status)) throw new Rejection('invalid-params', '只能取消尚未开始的分析')
    return AutoInvestigationRun.parse(this.update(run, { status: 'cancelled', retryAt: null, canRetry: false }))
  }
  async createTask(id: string, proposal: SourceTaskProposal): Promise<Task> {
    // The agent calling proves it went on, even before its answer's items reached a pass.
    const run = this.resume(this.taskProposalRun(id))
    if (this.draftAlreadyLinked(run)) throw new Rejection('source-already-imported', '这个事项已有任务')
    if (!ACTIVE.has(run.status)) throw new Rejection('invalid-configuration', '这个会话已不是进行中的自动分析，不能新建任务')
    if (!this.store.setting(run.provider, run.instance)?.config.autoFix?.enabled) throw new Rejection('invalid-configuration', '这个来源的事项自动化不允许新建任务')
    if (!this.deps.createTask) throw new Rejection('invalid-configuration', '新建任务尚未就绪')
    return this.deps.createTask(this.executor(proposal, run), run)
  }
  private executor(proposal: SourceTaskProposal, run: InvestigationRun): SourceTaskProposal {
    if (!run.squad) return this.deps.executor?.(proposal, run) ?? proposal
    // The proposal chooses the work and repositories, never the team or its model.
    const { title, details, repos, dependsOn } = proposal
    return { title, details, repos, dependsOn, agent: hubLeader(run.squad).agent }
  }
  async proposeTask(id: string, proposal: SourceTaskProposal): Promise<RpcResult<'sources.proposeTask'>> {
    let run = this.taskProposalRun(id)
    const conversation = this.deps.getConversation(id)
    if (conversation?.taskId) throw new Rejection('source-already-imported', '这个会话已成为任务会话')
    if (run.status !== 'handed-over' && run.status !== 'completed' && !this.repairReplies.has(id)) {
      run = this.resume(run)
      if (!ACTIVE.has(run.status) || this.allowsTasks(run.provider, run.instance)) {
        return { kind: 'task', task: await this.createTask(id, proposal) }
      }
    }
    if (run.conversationId !== id || !conversation?.source || conversation.archivedAt != null) throw new Rejection('not-found', '分析会话不存在')
    if (this.draftAlreadyLinked(run)) throw new Rejection('source-already-imported', '这个事项已有任务')
    if (proposal.repos[0]?.reference || proposal.repos.some((repo) => repo.startRef && !isStartRef(repo.startRef))) {
      throw new Rejection('invalid-params', '请指定可写的第一个项目和有效的分支起点')
    }
    const repos = proposal.repos.map((repo) => ({ ...repo, path: normalizeRepoPath(repo.path) }))
    if (new Set(repos.map(({ path }) => path)).size !== repos.length) throw new Rejection('invalid-params', '任务项目重复')
    const taskDraft = { id: randomUUID(), task: { ...this.executor(proposal, run), repos }, ...(run.squad ? { squadId: run.squad.id } : {}) }
    const reply = this.repairReplies.get(id)
    const startsAfterReply = reply && !reply.completed
    if (startsAfterReply) reply.draftId = taskDraft.id
    this.update(run, { taskDraft })
    return startsAfterReply ? { kind: 'draft', startsAfterReply: true } : { kind: 'draft' }
  }

  taskDraft(id: string): SourceTaskDraft | null {
    const run = this.store.run(id)
    return run && (run.status === 'handed-over' || run.status === 'completed') && run.conversationId === id && run.taskDraft && !this.isPullRequest(run) && !this.draftAlreadyLinked(run) ? run.taskDraft : null
  }

  private taskProposalRun(id: string): InvestigationRun {
    const run = this.require(id)
    if (this.isPullRequest(run)) throw new Rejection('source-pull-request', 'PR 类事项请在当前会话按用户授权处理，无需新建任务')
    return run
  }

  private isPullRequest(run: InvestigationRun): boolean {
    if (run.issueTypeId === 'pull-request' || /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+(?:\/?[?#]|\/?$)/i.test(run.url)) return true
    if (run.issueTypeId !== undefined) return false
    const snapshot = this.deps.snapshot(run.provider, run.instance)
    return snapshot?.binding === run.binding && snapshot.issues.some((issue) =>
      (issue.key === run.key || run.aliases.includes(issue.key)) && (issue.typeId === 'pull-request' || issue.type === 'Pull Request'))
  }

  private draftAlreadyLinked(run: InvestigationRun): boolean {
    const task = this.deps.investigationTask?.(run.id)
    const imported = this.deps.importedKeys?.(run.provider, run.instance, task?.sourceInvestigationOnly ? task.id : undefined)
    return !!imported && [run.key, ...run.aliases].some((key) => imported.has(key))
  }

  draftLink(id: string, draftId: string): TaskCreationLink {
    return this.store.draftLink(id, draftId)
  }

  draftConsumed(id: string): void {
    const run = this.store.run(id)
    if (run) this.announce(run.provider, run.instance, run)
  }

  allowsTasks(provider: string, instance: string): boolean { return !!this.store.setting(provider, instance)?.config.autoFix?.enabled }
  fixCandidates(): InvestigationRun[] { return this.store.runs() }
  // A task once opened goes on whatever becomes of the investigation, while the source still allows
  // it. Null while the source cannot say: its last refresh failed, or none came yet since a restart.
  fixAllowed(run: InvestigationRun): boolean | null {
    const setting = this.store.setting(run.provider, run.instance)
    if (!setting?.config.enabled || !setting.config.autoFix?.enabled) return false
    const snapshot = this.deps.snapshot(run.provider, run.instance)
    // None yet: the account and scope last seen say whether it is still the run's.
    if (!snapshot) return setting.binding === run.binding && setting.scope === run.scope ? null : false
    if (snapshot.binding !== run.binding || snapshot.scope !== run.scope) return false
    return snapshot.healthy ? true : null
  }
  fixChanged(id: string, fix: SourceFixInfo): void {
    const run = this.store.run(id)
    if (run && JSON.stringify(run.fix) !== JSON.stringify(fix)) this.update(run, { fix })
  }
  changed(): void { void this.tick() }
  tick(): Promise<void> {
    if (this.stopped || !this.ready) return Promise.resolve()
    if (this.ticking) { this.rerun = true; return this.ticking }
    const pass = async () => {
      do { this.rerun = false; await this.pass() } while (this.rerun && !this.stopped)
    }
    this.ticking = pass().catch((error: unknown) => console.error('[antumi-core] automatic investigation pass failed:', error))
      .finally(() => {
        this.ticking = null
        // Asked for between the last pass and here, after the loop stopped looking.
        if (this.rerun && !this.stopped) void this.tick()
      })
    return this.ticking
  }
  private async pass(): Promise<void> {
    for (const run of this.store.waiting()) {
      if (run.reason === SOURCE_RUN_STOPPED) this.restop(run)
      else if (run.reason === SOURCE_RUN_AWAITING_REPLY) void this.awaitReply(run.id).catch((error: unknown) => console.error('[antumi-core] waiting on a reply on the issue failed:', error))
      else this.resume(run)
    }
    for (const run of this.store.active()) this.observe(run)
    this.advanceRepairReplies()
    if (this.store.active().length > 0) return
    if (this.store.uncertain().some((run) => this.deps.getConversation(run.id)?.chat?.turn === 'running')) return
    const settings = this.store.settings().filter((entry) => entry.config.enabled && entry.baselineReady)
    const last = settings.findIndex((entry) => investigationInstance(entry.provider, entry.instance) === this.lastInstance)
    const ordered = [...settings.slice(last + 1), ...settings.slice(0, last + 1)]
    for (const setting of ordered) {
      if (this.stopped) return
      if (this.failures.has(investigationInstance(setting.provider, setting.instance)) || (setting.reason && CONNECTION_BLOCKED.has(setting.reason))) continue
      const snapshot = this.deps.snapshot(setting.provider, setting.instance)
      if (!snapshot?.healthy || snapshot.binding !== setting.binding || snapshot.scope !== setting.scope) continue
      const run = this.store.queued(setting.provider, setting.instance).reverse().find((entry) => entry.retryAt === null || entry.retryAt <= this.now())
      if (!run) continue
      if (run.binding !== snapshot.binding || run.scope !== snapshot.scope || !snapshot.issues.some((issue) => issue.key === run.key || run.aliases.includes(issue.key)) ||
        (!run.conversationId && snapshot.handled.has(run.key))) {
        this.update(run, { status: 'skipped', reason: 'already-handled', retryAt: null }); continue
      }
      const saved = run.config ?? setting.config
      let config = saved
      let squad = run.squad
      try {
        if (saved.squadId) {
          squad ??= this.hubSquad(saved.squadId)
          const leader = hubLeader(squad)
          config = { ...saved, agent: leader.agent, model: leader.model ?? undefined, modelProvider: leader.modelProvider ?? undefined, effort: leader.effort ?? undefined }
        }
        const blocked = this.deps.available(config)
        if (blocked) { this.block(setting, blocked); continue }
        if (!this.deps.capacity(config)) { this.block(setting, 'agent-capacity'); continue }
        if (!run.conversationId && this.info(run.provider, run.instance).summary.today >= setting.config.dailyLimit) {
          this.block(setting, 'daily-limit'); continue
        }
        await this.deps.validate(config, squad)
      } catch (error) {
        this.store.saveSetting({ ...setting, reason: 'invalid-configuration', message: error instanceof Error ? error.message : String(error) })
        this.announce(setting.provider, setting.instance)
        continue
      }
      const current = this.store.run(run.id)
      const latest = this.store.setting(run.provider, run.instance)
      const connection = this.deps.snapshot(run.provider, run.instance)
      if (this.stopped || !current || !QUEUED.has(current.status) || !latest?.config.enabled || !connection?.healthy ||
        connection.binding !== run.binding || connection.scope !== run.scope) continue
      if (!run.config && JSON.stringify(latest.config) !== JSON.stringify(saved)) { this.rerun = true; continue }
      this.block(setting, null)
      const next = this.update(run, { status: 'preparing', config, squad, conversationId: run.id, attempts: run.attempts + 1,
        retryAt: null, reason: null, message: null, canRetry: false })
      this.lastInstance = investigationInstance(run.provider, run.instance)
      try {
        if (this.deps.getConversation(run.id)) await this.deps.retry(next)
        else await this.deps.launch(next)
        const current = this.require(run.id)
        const conversation = this.deps.getConversation(run.id)
        if (conversation && current.startedAt === null) this.update(current, { startedAt: conversation.createdAt })
      } catch (error) {
        const current = this.require(run.id)
        if (!this.deps.getConversation(run.id)) this.update(current, { conversationId: null })
        this.failure(run.id, error instanceof Rejection ? error.reason : 'request-failed', error instanceof Error ? error.message : String(error))
      }
      return
    }
  }
  private observe(run: InvestigationRun): void {
    if (this.preparing.has(run.id)) return
    const conversation = this.deps.getConversation(run.id)
    if (!conversation) {
      if (run.startedAt !== null) this.update(run, { status: 'cancelled', reason: 'conversation-deleted' })
      else this.update(run, { status: 'retry-wait', retryAt: this.now() })
      return
    }
    if (run.startedAt === null) run = this.update(run, { startedAt: conversation.createdAt })
    if (conversation.preparing?.error) {
      this.failure(run.id, conversation.preparing.reason ?? 'request-failed', conversation.preparing.error); return
    }
    if (conversation.preparing || conversation.starting) return
    const receipt = this.deps.receipt(run.id, investigationRef(run.id))
    if (receipt === 'uncertain') {
      this.update(run, { status: 'failed', reason: 'delivery-uncertain', canRetry: false }); return
    }
    if (!run.submitted && receipt === 'submitted') run = this.update(run, { submitted: true, status: 'running' })
    if (!run.submitted) {
      this.update(run, { status: 'retry-wait', reason: 'investigation-interrupted', retryAt: this.now() })
      return
    }
    if (conversation.chat?.turn === 'awaiting' || conversation.chat?.request || waitingOnDelegation(conversation)) {
      this.update(run, { status: 'waiting-user', reason: 'user-input', canRetry: false }); return
    }
    // Delivery can release the idle caller, then wake it for the result. The call
    // stops being open before that result reaches the caller.
    const idle = conversation.sessionId !== null && this.deps.idle(run.id)
    const delegating = conversation.delegation?.open || ((idle || conversation.sessionId === null) && this.deps.pendingDelivery?.(run.id))
    if (conversation.sessionId === null && !delegating) {
      this.update(run, { status: 'failed', reason: 'agent-exited', canRetry: false }); return
    }
    if (run.imagesPending && !this.imageDownloads.has(run.id)) {
      const snapshot = this.deps.snapshot(run.provider, run.instance)
      if (!snapshot?.healthy || snapshot.binding !== run.binding) return
      this.imageDownloads.add(run.id)
      void (this.deps.resumeImages?.(run) ?? Promise.resolve())
        .catch((error: unknown) => console.error('[antumi-core] recovering investigation images failed:', error))
        .finally(() => { this.images(run.id, false); this.changed() })
    }
    // The go-ahead after a stop is not in yet: the agent was not idle because its work was done.
    if (run.continueRef && this.deps.sent && !this.deps.sent(run.id, run.continueRef)) {
      void this.sendContinue(run).catch((error: unknown) => console.error('[antumi-core] going on with an investigation failed:', error))
      return
    }
    if (!run.imagesPending && !delegating && idle) { this.finish(run); return }
    if (run.status === 'running') void this.check(run.id).catch((error: unknown) => console.error('[antumi-core] checking an investigation\'s issue failed:', error))
  }
  // The turn ended with the analysis's answer. One that needs input asks on the issue where the
  // source has that on; off, it ends as it always did, waiting on the user with its task.
  private finish(run: InvestigationRun): void {
    const questions = this.deps.questions
    const report = questions?.wanted(run.provider, run.instance) ? this.deps.report?.(run.id) : null
    if (questions && report?.outcome === 'needs_input' && report.question && !questions.handled(run.id, 'analysis', report.updatedAt)) {
      this.update(run, { status: 'waiting-user', reason: SOURCE_RUN_AWAITING_REPLY, message: '正在事项上提问', canRetry: false })
      void this.awaitReply(run.id).catch((error: unknown) => console.error('[antumi-core] asking on the issue failed:', error))
      return
    }
    if (report?.outcome === 'blocked') { this.update(run, { status: 'completed', reason: 'blocked', message: blockedMessage(report.blocker ?? report.text) }); return }
    this.update(run, { status: 'completed', reason: null })
  }
  // A run waiting on a reply to its question: posted, still waiting, given up, or woken.
  private async awaitReply(id: string): Promise<void> {
    const questions = this.deps.questions
    if (!questions || this.replying.has(id) || this.stopped) return
    this.replying.add(id)
    try { await this.reply(id, questions) }
    finally { this.replying.delete(id) }
  }
  private async reply(id: string, questions: QuestionDesk): Promise<void> {
    const run = this.store.run(id)
    if (run?.status !== 'waiting-user' || run.reason !== SOURCE_RUN_AWAITING_REPLY) return
    const setting = this.store.setting(run.provider, run.instance)
    const conversation = this.deps.getConversation(id)
    const report = this.deps.report?.(id)
    const ended = (reason: string, message: string) => this.update(run, { status: 'completed', reason, message, question: questions.view(id, 'analysis') })
    if (!setting?.config.enabled || setting.binding !== run.binding || setting.scope !== run.scope || !conversation?.source || conversation.archivedAt != null) {
      questions.cancel(id, 'automation-off')
      ended('question-cancelled', '事项自动化已关闭、来源已变更或会话已归档，不再等事项上的回复')
      return
    }
    if (report?.outcome !== 'needs_input' || !report.question) {
      // Rewritten while it waited: the question it asked is no longer the agent's.
      questions.cancel(id, 'report-changed', 'analysis')
      ended('question-not-asked', unaskedMessage('没有找到要问的问题'))
      return
    }
    const state = questions.state({ runId: id, stage: 'analysis', target: { kind: 'conversation', id }, source: conversation.source, report: { ...report, question: report.question } })
    const question = questions.view(id, 'analysis')
    if (state.kind === 'asking' || state.kind === 'waiting' || (state.kind === 'wake' && !state.due)) {
      const message = state.kind === 'waiting' ? waitingMessage(state.question) : state.kind === 'wake' ? retryingMessage(state.question) : '正在事项上提问'
      if (run.message !== message || JSON.stringify(run.question) !== JSON.stringify(question)) this.update(run, { message, question })
    } else if (state.kind === 'unasked') ended('question-not-asked', unaskedMessage(state.reason))
    else if (state.kind === 'expired') ended('reply-expired', EXPIRED_MESSAGE)
    else if (state.kind === 'undelivered') ended('reply-undelivered', undeliveredMessage(state.question))
    else if (state.kind === 'cancelled') ended('question-cancelled', '事项上的提问已取消')
    else if (state.kind === 'answered') this.update(run, { status: 'running', reason: null, message: null, question })
    else await this.wake(run, state.question, questions)
  }
  // Someone answered: the issue is checked against where the run started, the agent is started
  // again if it exited while it waited, and the reply goes to it. Not the user taking over.
  private async wake(run: InvestigationRun, question: SourceQuestion, questions: QuestionDesk): Promise<void> {
    const facts = run.startFacts && this.deps.checks ? await this.deps.checks.facts(run, `analysis:${run.id}`) : null
    if (this.stopped) return
    let current = this.store.run(run.id)
    if (current?.status !== 'waiting-user' || current.reason !== SOURCE_RUN_AWAITING_REPLY) return
    // What comes from outside goes to an agent nobody watches only once the issue is known unchanged.
    if (run.startFacts && this.deps.checks && !facts) { questions.missed(question, '读不到事项，没能核对它有没有变化'); return }
    const verdict = current.startFacts && facts ? reconcile(current.startFacts, facts) : null
    if (verdict?.stop && facts) {
      questions.hold(question, SOURCE_RUN_STOPPED)
      const at = this.now()
      this.update(current, { status: 'waiting-user', reason: SOURCE_RUN_STOPPED, message: verdict.message, canRetry: false, question: questions.view(run.id, 'analysis'),
        stop: { cause: verdict.cause, ...(verdict.assignee ? { assignee: verdict.assignee } : {}), at }, interrupted: false })
      this.event(run.id, SOURCE_RUN_EVENT.reconcileStopped, { stage: 'analysis', cause: verdict.cause, assignee: verdict.assignee, message: verdict.message, interrupted: false, facts: runFacts(facts, at) }, at)
      return
    }
    if (this.deps.getConversation(run.id)?.sessionId == null) {
      if (!this.deps.resume) { questions.missed(question, 'Agent 已退出'); return }
      try { await this.deps.resume(run.id) }
      catch (error) {
        questions.missed(question, `Agent 没能重新启动：${error instanceof Error ? error.message : String(error)}`)
        return
      }
    }
    if (!(await questions.deliver(question)) || this.stopped) return
    current = this.store.run(run.id)
    if (current?.status === 'waiting-user' && current.reason === SOURCE_RUN_AWAITING_REPLY) this.update(current, { status: 'running', reason: null, message: null, question: questions.view(run.id, 'analysis') })
  }
  // The facts the run works from, read once it runs, then whether the issue is still what it was.
  // Not while the source is bound to another account or scope: whose the issue is reads differently there.
  private async check(id: string): Promise<void> {
    const run = this.store.run(id)
    if (!run || !this.sameSource(run)) return
    const facts = await this.deps.checks?.due(`analysis:${id}`, run)
    if (!facts || this.stopped) return
    const current = this.store.run(id)
    if (current?.status !== 'running' || !this.sameSource(current)) return
    if (!current.startFacts) {
      const startFacts = runFacts(facts, this.now())
      this.update(current, { startFacts })
      this.event(id, SOURCE_RUN_EVENT.startFacts, { stage: 'analysis', ...startFacts }, startFacts.at)
      return
    }
    const verdict = reconcile(current.startFacts, facts)
    if (!verdict.stop) return
    const at = this.now()
    const interrupted = !this.deps.idle(id)
    // Waiting before the turn ends, so its end is not read as the analysis being done.
    this.update(current, { status: 'waiting-user', reason: SOURCE_RUN_STOPPED, message: verdict.message, canRetry: false,
      stop: { cause: verdict.cause, ...(verdict.assignee ? { assignee: verdict.assignee } : {}), at }, interrupted })
    this.event(id, SOURCE_RUN_EVENT.reconcileStopped, { stage: 'analysis', cause: verdict.cause, assignee: verdict.assignee, message: verdict.message, interrupted, facts: runFacts(facts, at) }, at)
    if (interrupted) await this.stopTurn(id)
  }
  private sameSource(run: InvestigationRun): boolean {
    const snapshot = this.deps.snapshot(run.provider, run.instance)
    return !!snapshot && snapshot.binding === run.binding && snapshot.scope === run.scope
  }
  // A stopped analysis whose turn runs all the same (core went down before stopping it, or something
  // started one since) is stopped again, and told to go on once the user does.
  private restop(run: InvestigationRun): void {
    if (this.stopping.has(run.id) || this.resuming.has(run.id)) return
    const conversation = this.deps.getConversation(run.id)
    if (!conversation || conversation.sessionId === null || (conversation.chat?.turn !== 'running' && !conversation.starting)) return
    if (!run.interrupted) this.update(run, { interrupted: true })
    void this.stopTurn(run.id)
  }
  private stopTurn(id: string): Promise<void> {
    const stopping: Promise<void> = (this.deps.stopTurn?.(id) ?? Promise.resolve())
      .catch((error: unknown) => console.error('[antumi-core] stopping an investigation whose issue changed failed:', error))
      .finally(() => { if (this.stopping.get(id) === stopping) this.stopping.delete(id) })
    this.stopping.set(id, stopping)
    return stopping
  }
  // The history beside the record: failing to write it never holds up what it records.
  private event(id: string, kind: string, detail: Record<string, unknown>, at?: number): void {
    try { this.deps.events?.append(id, kind, detail, at) }
    catch (error) { console.error('[antumi-core] recording a source run event failed:', error) }
  }
  private async sendContinue(run: InvestigationRun): Promise<void> {
    const ref = run.continueRef
    if (!ref || !this.deps.send || this.continuing.has(run.id)) return
    this.continuing.add(run.id)
    try { await this.deps.send(run.id, CONTINUE_INSTRUCTION, ref) }
    finally { this.continuing.delete(run.id); void this.tick() }
  }
  // The user going on from a stop for the issue's change, in whichever stage it is: the issue as it
  // is now becomes the run's start, so the same change does not stop it again.
  async proceed(id: string): Promise<AutoInvestigationRun> {
    const run = this.require(id)
    if (run.status === 'waiting-user' && run.reason === SOURCE_RUN_STOPPED) await this.proceedAnalysis(run)
    else if (sourceRunStop(AutoInvestigationRun.parse(run)) && this.deps.continueFix) await this.deps.continueFix(id)
    else throw new Rejection('invalid-params', '这个事项的自动处理没有因事项变化而停下')
    return AutoInvestigationRun.parse(this.require(id))
  }
  private async proceedAnalysis(run: InvestigationRun): Promise<void> {
    const setting = this.store.setting(run.provider, run.instance)
    if (!setting?.config.enabled || setting.binding !== run.binding || setting.scope !== run.scope) throw new Rejection('source-changed', '请检查来源和事项自动化设置')
    const conversation = this.deps.getConversation(run.id)
    if (!conversation || conversation.archivedAt != null) throw new Rejection('not-found', '分析会话不存在')
    // Going on into a stop still under way would be cut short with it, or held in its queue.
    await this.stopping.get(run.id)
    if (this.deps.getConversation(run.id)?.sessionId == null) {
      if (!this.deps.resume) throw new Rejection('agent-exited', 'Agent 已退出，请打开会话继续')
      this.resuming.add(run.id)
      try { await this.deps.resume(run.id) }
      catch (error) { throw new Rejection('agent-exited', `Agent 没能重新启动，请稍后再点继续：${error instanceof Error ? error.message : String(error)}`) }
      finally { this.resuming.delete(run.id) }
    }
    if (this.stopped) throw new Rejection('core-stopping', 'Antumi 正在退出')
    const facts = await this.deps.checks?.facts(run, `analysis:${run.id}`) ?? null
    if (this.stopped) return
    const current = this.require(run.id)
    if (current.status !== 'waiting-user' || current.reason !== SOURCE_RUN_STOPPED || !current.stop) return
    const at = this.now()
    // Unread now, the next read becomes the start.
    const startFacts = facts ? runFacts(facts, at) : undefined
    // A reply that came as it stopped goes on with it, under its own request id: it is the go-on.
    const reply = this.deps.questions?.resume(run.id, 'analysis') ?? false
    const ref = current.interrupted && !reply ? continueRefFor(run.id, current.stop.at) : current.continueRef
    const next = this.update(current, { ...(reply ? { status: 'waiting-user', reason: SOURCE_RUN_AWAITING_REPLY, message: REPLY_GOING_ON } : { status: 'running', reason: null, message: null }),
      stop: undefined, interrupted: undefined, startFacts, continueRef: ref })
    this.event(run.id, SOURCE_RUN_EVENT.userContinued, { stage: 'analysis', ...(startFacts ? { startFacts } : {}), ...(ref ? { ref } : {}), ...(reply ? { reply: true } : {}) }, at)
    this.deps.analysisContinued?.(run.id, startFacts)
    if (ref && ref !== run.continueRef) await this.sendContinue(next)
    else void this.tick()
  }
  // Back to running once nothing waits on the user: a usage limit only when the user retried it.
  // The run must still be the source's to automate; a conversation gone or exited is observe's to settle.
  private resume(run: InvestigationRun, retried = false): InvestigationRun {
    if (run.status !== 'waiting-user' || (run.reason !== 'user-input' && !(retried && run.reason === 'quota-exhausted'))) return run
    const conversation = this.deps.getConversation(run.id)
    if (conversation && waitingOnDelegation(conversation)) return run
    const chat = conversation?.chat
    const setting = this.store.setting(run.provider, run.instance)
    if (chat?.turn === 'awaiting' || chat?.request || !setting?.config.enabled || setting.binding !== run.binding || setting.scope !== run.scope) return run
    return this.update(run, { status: 'running', reason: null, message: null })
  }
  private block(setting: InvestigationSettings, reason: string | null): void {
    if (setting.reason === reason) return
    this.store.saveSetting({ ...setting, reason, message: null })
    this.announce(setting.provider, setting.instance)
  }
  private require(id: string): InvestigationRun {
    const run = this.store.run(id)
    if (!run) throw new Rejection('not-found', '分析记录不存在')
    return run
  }
  private cancelPending(provider: string, instance: string): InvestigationRun[] {
    const cancelled = this.store.runs(provider, instance).filter((run) => QUEUED.has(run.status))
      .map((run) => ({ ...run, status: 'cancelled' as const, retryAt: null, canRetry: false, updatedAt: this.now() }))
    for (const run of cancelled) this.store.saveRun(run)
    return cancelled
  }

  reportSaved(id: string, outcome: SourceOutcome): void {
    const run = this.store.run(id)
    if (run) this.settleTask(run, outcome)
  }

  private settleTask(run: InvestigationRun, outcome?: SourceOutcome): void {
    if (!['completed', 'failed', 'cancelled', 'skipped'].includes(run.status) || run.taskDraft) return
    const task = this.deps.investigationTask?.(run.id)
    if (!task?.sourceInvestigationOnly || task.status !== 'pending') return
    if (run.status === 'completed') {
      if ((outcome ?? this.deps.reportOutcome?.(run.id)) === 'answered') this.deps.finishTask?.(run.id, 'done')
    } else if (!run.canRetry && run.reason !== 'delivery-uncertain') {
      this.deps.finishTask?.(run.id, 'abandoned')
    }
  }
  private update(run: InvestigationRun, patch: Partial<InvestigationRun>): InvestigationRun {
    const next = { ...run, ...patch, updatedAt: this.now() }
    this.store.saveRun(next)
    if (next.status !== run.status) this.settleTask(next)
    this.announce(run.provider, run.instance, next)
    return next
  }
  private announce(provider: string, instance: string, run?: InvestigationRun): void {
    this.deps.changed(provider, instance, this.info(provider, instance), run ? AutoInvestigationRun.parse(run) : undefined)
  }
}
