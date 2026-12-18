import { randomUUID } from 'node:crypto'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import {
  AGENT_KINDS,
  agentDescriptor,
  checkRoutineProfile,
  isValidSchedule,
  latestOccurrenceAtOrBefore,
  nextOccurrence,
  pausesForFailures,
  rankAgents,
  ROUTINE_PAUSED_BY_FAILURES,
  routineRunVerdict,
  routineProfileRun,
  Routine,
  RoutineConversationMode,
  RoutineSchedule,
  RoutineTarget,
  type AgentKind,
  type AgentProfile,
  type RoutineProfileBlocker,
  type AgentUsage,
  type ChatItem,
  type Conversation,
  type RoutineFields,
  CRON_PREVIEW_COUNT,
  type CronPreview,
  type RoutineSummary,
  type ScheduledRun
} from '@antumi/protocol'
import { adapterOf, checkUnattended } from './agents'
import { turnReply } from './chat-items'
import type { ConversationService } from './conversation-service'
import { Rejection } from './rejection'
import type { ScheduleService } from './schedule-service'

const SELECT = `SELECT id, title, enabled, schedule, target, next_run_at AS nextRunAt, last_fired_at AS lastFiredAt,
  conversation_mode AS conversationMode, conversation_id AS conversationId, paused_reason AS pausedReason, patrol, created_at AS createdAt, updated_at AS updatedAt FROM routines`
// How far back a routine's history is read for failures in a row: far more than pausing takes.
const FAILURE_HISTORY = 50

type Row = Omit<Routine, 'unread' | 'lastRun'>

// Why a routine cannot run the agent it names, as the user is told.
const PROFILE_BLOCKED: Record<RoutineProfileBlocker, string> = {
  'profile-not-found': '这个智能体已经不存在',
  'profile-archived': '这个智能体已归档',
  'profile-for-channels': '这个智能体只在聊天平台上回答，不能由例程运行',
  'agent-unattended-unsupported': '这个智能体用的外部智能体不支持无人值守运行',
  'routine-home-unsupported': '还不能把定时任务发到智能体的常驻会话'
}

export type RoutineDeps = {
  schedules: Pick<ScheduleService,
    'insertRoutineRun' | 'recordSkippedRun' | 'hasBlockingRun' | 'unfinishedRoutineRuns' | 'runsFor' | 'lastRunFor' | 'unreadCount'
    | 'markFinished' | 'markSeen' | 'markConversationSeen' | 'markAllSeen' | 'cancelRoutineRuns' | 'deleteRoutineRuns' | 'runNow' | 'openFor' | 'find' | 'routineRunForTurn' | 'routineRunsIn' | 'reopenAwaiting'>
  conversations: Pick<ConversationService, 'get' | 'chatPage' | 'clearRoutine' | 'listAll' | 'agentIdle' | 'turnReply' | 'activeTurnRef'>
  usage: { list(): AgentUsage[] }
  // The saved agents a routine may run, each as it is now; without them no routine runs one.
  // home: whether an agent has a home conversation a run can be sent into.
  profiles?: { saved(id: string): AgentProfile | null; home?: boolean }
  // The tasks and teams a conversation handed out: which one a task's or a team's conversation
  // works for, and whether any of a conversation's waits on the user. A run waits on them as on its members.
  handedOut?: { by(conversation: Conversation): string | null; ownerWaits(callerId: string): boolean }
  emit: (routines: Routine[]) => void
}

// Only a routine that runs a saved agent is one's patrol; the mark goes once it runs a bare agent.
function patrols(patrol: boolean | undefined, target: RoutineTarget): boolean {
  return patrol === true && target.kind === 'profile'
}

// Whether a reused conversation was launched as the target still reads: the same agent, model and
// projects, or the same saved agent sent the same way. Otherwise a new history starts.
function sameLaunch(before: RoutineTarget, after: RoutineTarget): boolean {
  const samePaths = before.projectPaths.length === after.projectPaths.length && before.projectPaths.every((path, index) => path === after.projectPaths[index])
  if (before.kind === 'profile' || after.kind === 'profile') {
    return before.kind === 'profile' && after.kind === 'profile' && before.profileId === after.profileId && before.into === after.into
      && Boolean(before.readOnly) === Boolean(after.readOnly) && samePaths
  }
  return before.agent === after.agent && before.model === after.model && before.effort === after.effort
    && (before.modelProvider ?? null) === (after.modelProvider ?? null) && samePaths
}

// The phone receives a summary of the latest run and fetches the actual results by page.
export function routineSummary({ id, title, enabled, schedule, nextRunAt, conversationMode, conversationId, lastRun, target }: Routine): RoutineSummary {
  // Older phones reject a schedule kind they don't know, and no phone shows the schedule.
  const summary = { id, title, enabled, schedule: schedule.kind === 'cron' ? { kind: 'manual' } as const : schedule, nextRunAt, conversationMode, conversationId,
    profileId: target.kind === 'profile' ? target.profileId : null }
  if (!lastRun) return { ...summary, lastRun: null }
  const { result: _result, ...run } = lastRun
  return { ...summary, lastRun: run }
}

const RESULT_CHARS = 4000

// Rules that start a run on a schedule. Each time one comes due, a run is made for the latest
// occurrence (a computer that slept through several makes up for one) unless a run of it is
// still at work, which is noted instead; the ScheduleService starts the run when quota allows.
// Each run has its own message ref, even when it shares a conversation with the others (the
// routine's reused one, or an agent's home), and its turn, ending, settles the run: by the turn
// item named after the run's message (or the resume that carried it on after a usage limit), or by
// the agent asking something. Where no turn item comes (the agent was lost with the daemon, the
// resume failed), the run is settled from the conversation's log on the next pass.
// A routine may run a saved agent in place of a bare one. Its run goes as the user holds the agent:
// one held to a mode that asks waits for them where it asks, and while it waits the next occurrence
// is let pass, as it is while a run is at work.
export class RoutineService {
  private readonly db: DatabaseSync
  private pending: ReturnType<typeof setTimeout> | null = null

  constructor(
    file: string,
    private readonly deps: RoutineDeps,
    private readonly now: () => number = Date.now
  ) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL')
  }

  // What is to come is read off the schedule again: the clocks, or the zone, may have changed
  // since it was written. What is overdue stays so, for the pass to make up for.
  start(): void {
    const now = this.now()
    for (const routine of this.rows('WHERE enabled = 1 AND (next_run_at IS NULL OR next_run_at > ?)', now)) {
      const next = nextOccurrence(routine.schedule, now)
      if (next !== routine.nextRunAt) this.write(routine.id, { next_run_at: next })
    }
  }

  stop(): void {
    if (this.pending) clearTimeout(this.pending)
    this.db.close()
  }

  list(): Routine[] {
    return this.rows('ORDER BY created_at').map((row) => this.describe(row))
  }

  get(id: string): Routine | null {
    const row = this.rows('WHERE id = ?', id)[0]
    return row ? this.describe(row) : null
  }

  create(fields: RoutineFields): Routine {
    const { title, schedule, target } = this.check(fields)
    const enabled = fields.enabled ?? true
    const conversationMode = fields.conversationMode ?? 'new'
    const id = randomUUID()
    const at = this.now()
    this.db.prepare(`INSERT INTO routines (id, title, enabled, schedule, target, conversation_mode, conversation_id, next_run_at, last_fired_at, patrol, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`)
      .run(id, title, Number(enabled), JSON.stringify(schedule), JSON.stringify(target), conversationMode,
        conversationMode === 'reuse' ? randomUUID() : null, enabled ? nextOccurrence(schedule, at) : null, Number(patrols(fields.patrol, target)), at, at)
    this.announce()
    return this.found(id)
  }

  // A changed schedule starts over from now; pausing drops the runs still waiting. Pausing or
  // resuming by hand clears why core paused it, and resuming starts the count of failures over.
  update(id: string, patch: Partial<RoutineFields>): Routine {
    const current = this.found(id)
    const conversationMode = patch.conversationMode ?? current.conversationMode ?? 'new'
    const { title, schedule, target } = this.check({ title: current.title, schedule: current.schedule, target: current.target, ...patch })
    const enabled = patch.enabled ?? current.enabled
    const before = current.target
    // A tracked conversation was launched with these settings; edits to the prompt or time
    // can keep its context. A different workspace or agent configuration starts a new history.
    const conversationId = conversationMode === 'reuse' ? (sameLaunch(before, target) && current.conversationId) || randomUUID() : null
    const values: Record<string, SQLInputValue> = {
      title, schedule: JSON.stringify(schedule), target: JSON.stringify(target), enabled: Number(enabled),
      conversation_mode: conversationMode, conversation_id: conversationId
    }
    if (patch.schedule !== undefined || patch.enabled !== undefined) values.next_run_at = enabled ? nextOccurrence(schedule, this.now()) : null
    if (enabled !== current.enabled) values.paused_reason = null
    if (enabled && !current.enabled) values.resumed_at = this.now()
    values.patrol = Number(patrols(patch.patrol ?? current.patrol, target))
    this.write(id, values)
    if (current.enabled && !enabled) this.deps.schedules.cancelRoutineRuns(id, 'routine-paused')
    this.announce()
    return this.found(id)
  }

  previewCron(expression: string): CronPreview {
    const times: number[] = []
    const checkedAt = this.now()
    let after = checkedAt
    for (let index = 0; index < CRON_PREVIEW_COUNT; index++) {
      const next = nextOccurrence({ kind: 'cron', expression }, after)
      if (next === null) break
      times.push(next)
      after = next
    }
    return { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, checkedAt, times }
  }

  conversationDeleted(id: string): void {
    const routine = this.db.prepare('SELECT id FROM routines WHERE conversation_id = ?').get(id)
    if (!routine) return
    this.write(String(routine.id), { conversation_id: randomUUID() })
    this.announce()
  }

  // Its runs and their history go with it; the conversations they opened stay, as the user's own.
  delete(id: string): void {
    this.found(id)
    this.deps.schedules.cancelRoutineRuns(id, 'routine-not-found')
    this.deps.schedules.deleteRoutineRuns(id)
    this.deps.conversations.clearRoutine(id)
    this.db.prepare('DELETE FROM routines WHERE id = ?').run(id)
    this.announce()
  }

  // Starts a run now, not waiting for the schedule, the quota or the agent's other runs, and while
  // it is paused too, as the user asks for this one run; not while a run of it is still at work.
  async runNow(id: string): Promise<ScheduledRun> {
    const routine = this.found(id)
    this.checkProfile(routine)
    const waits = this.waits(routine)
    if (this.previousRunning(routine)) throw new Rejection('previous-running', 'the last run of this routine has not ended')
    if (waits && this.deps.schedules.hasBlockingRun(id, true)) throw new Rejection('previous-awaiting', 'the last run of this routine still waits for the user')
    const run = this.deps.schedules.insertRoutineRun(routine, this.now(), this.agentFor(routine))
    if (!run) throw new Rejection('schedule-busy', 'a run for this moment already exists')
    this.write(id, { last_fired_at: this.now() })
    return this.deps.schedules.runNow(run.id)
  }

  runs(id: string, before: number | null, limit: number): ScheduledRun[] {
    this.found(id)
    return this.deps.schedules.runsFor(id, before, limit)
  }

  markSeen(runId: string): void {
    this.deps.schedules.markSeen(runId)
  }

  markConversationSeen(id: string): void {
    if (this.deps.schedules.markConversationSeen(id)) this.announce()
  }

  markAllSeen(id: string): void {
    if (this.deps.schedules.markAllSeen(id)) this.announce()
  }

  // Which agent an 'auto' routine's run spends now: the one best spent now (rankAgents), quota
  // about to go unused ahead of quota that keeps. Only an agent whose metered windows Antumi reads
  // and can rank: one paid by whatever provider it is set up with (OpenCode) is picked by name,
  // never by chance, and a reading that is only a wallet (TRAE's) is shown but does not rank it.
  pickAgent(routine: Routine): AgentKind {
    // A saved agent's routine runs on that agent's own; one gone meanwhile fails at its start.
    if (routine.target.kind === 'profile') return this.profile(routine.target.profileId)?.agent ?? 'claude'
    if (routine.target.agent !== 'auto') return routine.target.agent
    const usage = this.deps.usage.list()
    // One that says it is signed out has no quota to run on, however long the others wait.
    const signedOut = (agent: AgentKind) => usage.some((reading) => reading.agent === agent && reading.status === 'signed-out')
    const agents = AGENT_KINDS.filter((agent) => agentDescriptor(agent).capabilities.unattended && agentDescriptor(agent).capabilities.usageRanking === true && adapterOf(agent).usage !== undefined && !signedOut(agent))
    return rankAgents(usage, agents, this.now())[0] ?? 'claude'
  }

  // Called at the start of every scheduler pass: settles what ended without saying so, then
  // makes a run for every routine that has come due.
  async pass(): Promise<void> {
    this.reconcile()
    const now = this.now()
    const due = this.rows('WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at', now)
    for (const routine of due) {
      if (!isValidSchedule(routine.schedule)) {
        this.write(routine.id, { enabled: 0, next_run_at: null })
        continue
      }
      const dueAt = latestOccurrenceAtOrBefore(routine.schedule, now) ?? routine.nextRunAt ?? now
      const described = this.describe(routine)
      const agent = this.agentFor(described)
      // Its agent gone, or no longer one a routine can run: noted once, and the routine paused
      // rather than failing at every occurrence until the user looks.
      const blocker = routine.target.kind === 'profile' ? checkRoutineProfile(this.profile(routine.target.profileId), routine.target, this.deps.profiles?.home) : null
      if (blocker) {
        this.deps.schedules.recordSkippedRun(described, dueAt, blocker, agent)
        this.write(routine.id, { enabled: 0, next_run_at: null, last_fired_at: now, paused_reason: blocker })
        continue
      }
      if (this.previousRunning(described)) this.deps.schedules.recordSkippedRun(described, dueAt, 'previous-running', agent)
      else if (this.waits(described) && this.deps.schedules.hasBlockingRun(routine.id, true)) this.deps.schedules.recordSkippedRun(described, dueAt, 'previous-awaiting', agent)
      else this.deps.schedules.insertRoutineRun(described, dueAt, agent)
      this.write(routine.id, { next_run_at: nextOccurrence(routine.schedule, now), last_fired_at: now })
    }
    if (due.length > 0) this.announce()
  }

  // A turn that ended under a scheduled message's name (the run's own, or a resume's) settles the
  // run it was the turn of, unless it ended on the usage limit, which a resume will carry on from.
  // The conversation may be the run's, the routine's reused one or an agent's home, which carries
  // other turns besides.
  observe(conversationId: string, items: readonly ChatItem[]): void {
    for (const item of items) {
      if (item.kind !== 'turn' || !item.id.startsWith('turn:schedule:')) continue
      const limited = items.some((each) => each.kind === 'usageLimit' && !each.rateLimited && each.id === item.id.replace(/^turn:/, 'limit:'))
      if (limited) continue
      const run = this.deps.schedules.routineRunForTurn(conversationId, item.id)
      if (!run || (run.finishedAt != null && run.outcome !== 'awaiting')) continue
      // A member it delegated to waits on the user: so does the run, until the member goes on.
      if (this.memberWaits(conversationId)) this.deps.schedules.markFinished(run.id, 'awaiting', item.at)
      else this.finishTurn(run.id, item, this.deps.conversations.turnReply(conversationId, item))
    }
  }

  // Whether the turn is the run's: named after its message, or a resume that carried it on. A
  // conversation several runs share (the routine's reused one, an agent's home) carries other turns.
  private turnOf(conversationId: string, run: ScheduledRun, item: Pick<ChatItem, 'id'>): boolean {
    return item.id.startsWith('turn:schedule:') && this.deps.schedules.routineRunForTurn(conversationId, item.id)?.id === run.id
  }

  // An agent asking is as far as an unattended run gets: the user should look. In an agent's home
  // the earliest run not settled is the one whose turn it is, or that waits behind the turn asking.
  // A member's request reaches the run of the conversation it works for, which nobody may be watching.
  conversationChanged(conversation: Conversation): void {
    if (conversation.agentCallId && conversation.parentConversationId) this.memberChanged(conversation.parentConversationId)
    const handedOutBy = this.deps.handedOut?.by(conversation)
    if (handedOutBy) this.memberChanged(handedOutBy)
    if (conversation.chat?.turn !== 'awaiting') return
    const ref = conversation.routineId ? this.deps.conversations.activeTurnRef(conversation.id) : null
    const run = conversation.routineId ? (ref ? this.deps.schedules.routineRunForTurn(conversation.id, 'turn:' + ref) : null) : this.deps.schedules.routineRunsIn(conversation.id)[0] ?? null
    if (run) this.deps.schedules.markFinished(run.id, 'awaiting', this.now())
  }

  // A delegated member of a routine's run waits on the user, or no longer does. Its run reads as
  // waiting meanwhile, even one already settled by its turn (members work on after it); once no
  // member waits, the run is settled again from its turn, if that is over. In an agent's home only
  // a run not settled yet waits on a member: there the user's own turns delegate too.
  private memberChanged(callerId: string): void {
    const caller = this.conversation(callerId)
    if (!caller) return
    const run = this.runIn(caller)
    if (!run?.routineId || (run.status !== 'starting' && run.status !== 'started')) return
    if (this.memberWaits(caller.id)) {
      if (run.outcome === 'awaiting') return
      if (run.finishedAt == null) this.deps.schedules.markFinished(run.id, 'awaiting', this.now())
      else if (caller.routineId) this.deps.schedules.reopenAwaiting(run.id)
      return
    }
    if (run.outcome !== 'awaiting' || caller.chat?.turn === 'awaiting') return
    const items = this.deps.conversations.chatPage(caller.id).items
    const ended = items.findLast((item) => item.kind === 'turn' && this.turnOf(caller.id, run, item))
    if (ended?.kind === 'turn') this.finishTurn(run.id, ended, turnReply(items, ended))
  }

  // The run a conversation works for now: in a routine's own conversation (its run's, or the one
  // it reuses) its latest run there, in an agent's home the earliest of those not settled yet.
  private runIn(conversation: Conversation): ScheduledRun | null {
    const { routineId } = conversation
    if (!routineId) return this.deps.schedules.routineRunsIn(conversation.id)[0] ?? null
    const own = this.deps.schedules.find(conversation.id)
    if (own?.routineId) return own
    return this.deps.schedules.runsFor(routineId, null, 10).find((run) => run.conversationId === conversation.id) ?? null
  }

  private memberWaits(callerId: string): boolean {
    return this.deps.conversations.listAll().some((member) => member.parentConversationId === callerId && member.agentCallId && member.archivedAt == null && member.chat?.turn === 'awaiting')
      || (this.deps.handedOut?.ownerWaits(callerId) ?? false)
  }

  // A run of a routine changed in the scheduler's hands; the routines are read out again, once,
  // after the scheduler is done. One that failed may be the failure too many.
  runChanged(run: ScheduledRun): void {
    if (run.routineId && routineRunVerdict(run) === 'failed') this.pauseIfFailing(run.routineId)
    this.announce()
  }

  // Runs that keep failing would go on failing at every occurrence until the user looks: the routine
  // pauses itself instead (pausesForFailures), saying why, and the clients tell the user.
  private pauseIfFailing(id: string): void {
    const routine = this.rows('WHERE id = ?', id)[0]
    if (!routine) return
    const resumed = this.db.prepare('SELECT resumed_at AS resumedAt FROM routines WHERE id = ?').get(id)?.resumedAt
    const since = resumed === null || resumed === undefined ? null : Number(resumed)
    if (!pausesForFailures(routine, this.deps.schedules.runsFor(id, null, FAILURE_HISTORY), since)) return
    this.write(id, { enabled: 0, next_run_at: null, paused_reason: ROUTINE_PAUSED_BY_FAILURES })
    this.deps.schedules.cancelRoutineRuns(id, 'routine-paused')
  }

  // Recover turns saved to the log before the run was settled. Mark them lost only if their
  // agent is gone and no resume is coming.
  private reconcile(): void {
    for (const run of this.deps.schedules.unfinishedRoutineRuns()) {
      // Its own conversation, under its id, the routine's reused one, or the home it was sent into.
      const conversationId = run.conversationId ?? run.id
      const conversation = this.conversation(conversationId)
      if (!conversation) {
        this.deps.schedules.markFinished(run.id, 'interrupted', this.now(), 'conversation-not-found')
        continue
      }
      if ((conversation.chat && conversation.chat.turn !== 'idle') || this.memberWaits(conversationId)) continue
      if (this.deps.schedules.openFor(conversation.id).some(({ target }) =>
        target.kind === 'resume' || (target.kind === 'conversation' && target.resumes))) continue
      const items = this.deps.conversations.chatPage(conversation.id).items
      const ended = items.findLast((item) => item.kind === 'turn' && this.turnOf(conversation.id, run, item))
      if (ended?.kind === 'turn') this.finishTurn(run.id, ended, turnReply(items, ended))
      else if (!conversation.sessionId) this.deps.schedules.markFinished(run.id, 'interrupted', this.now(), 'agent-lost')
    }
  }

  // The routines that run this agent are paused: it was archived, and each would only fail at its
  // next occurrence. How many there were.
  pauseFor(profileId: string): number {
    const running = this.rows('WHERE enabled = 1').filter((routine) => routine.target.kind === 'profile' && routine.target.profileId === profileId)
    for (const routine of running) {
      this.write(routine.id, { enabled: 0, next_run_at: null, paused_reason: 'profile-archived' })
      this.deps.schedules.cancelRoutineRuns(routine.id, 'routine-paused')
    }
    if (running.length > 0) this.announce()
    return running.length
  }

  private finishTurn(id: string, turn: Extract<ChatItem, { kind: 'turn' }>, reply: string): void {
    this.deps.schedules.markFinished(id, turn.state, turn.at, turn.state === 'completed' ? null : turn.error, reply.slice(0, RESULT_CHARS) || null)
  }

  private previousRunning(routine: Routine): boolean {
    if (this.deps.schedules.hasBlockingRun(routine.id)) return true
    const conversation = routine.conversationId ? this.conversation(routine.conversationId) : null
    return Boolean(conversation && (conversation.starting || conversation.chat?.request || (conversation.sessionId && !this.deps.conversations.agentIdle(conversation.id))))
  }

  private agentFor(routine: Routine): AgentKind {
    const conversation = routine.conversationId ? this.conversation(routine.conversationId) : null
    return conversation?.agent ?? this.pickAgent(routine)
  }

  private profile(id: string): AgentProfile | null {
    return this.deps.profiles?.saved(id) ?? null
  }

  // Whether a run of the routine waits for the user where its agent asks (routineProfileRun).
  private waits(routine: Pick<Routine, 'target'>): boolean {
    if (routine.target.kind !== 'profile') return false
    const profile = this.profile(routine.target.profileId)
    return profile !== null && routineProfileRun(profile, routine.target).kind === 'waits'
  }

  private checkProfile(routine: Pick<Routine, 'target'>): void {
    if (routine.target.kind !== 'profile') return
    const blocker = checkRoutineProfile(this.profile(routine.target.profileId), routine.target, this.deps.profiles?.home)
    if (blocker) throw new Rejection(blocker, PROFILE_BLOCKED[blocker])
  }

  private check(fields: RoutineFields): Pick<RoutineFields, 'title' | 'schedule' | 'target'> {
    const title = fields.title.trim()
    if (!title) throw new Rejection('invalid-params', 'a routine needs a title')
    if (!isValidSchedule(fields.schedule)) throw new Rejection('routine-invalid-schedule', 'the schedule names no time')
    const { target } = fields
    if (!target.text && !target.images?.length) throw new Rejection('routine-no-prompt', 'a routine needs an instruction or images')
    if (target.kind === 'profile') {
      this.checkProfile({ target })
      return { title, schedule: fields.schedule, target }
    }
    if (target.agent !== 'auto') checkUnattended(target.agent)
    // The agent picked at start chooses its own model.
    const cleaned = target.agent === 'auto' ? { ...target, model: undefined, effort: undefined, modelProvider: undefined } : target
    return { title, schedule: fields.schedule, target: cleaned }
  }

  private describe(row: Row): Routine {
    return { ...row, unread: this.deps.schedules.unreadCount(row.id), lastRun: this.deps.schedules.lastRunFor(row.id) }
  }

  private found(id: string): Routine {
    const routine = this.get(id)
    if (!routine) throw new Rejection('routine-not-found', `no routine ${id}`)
    return routine
  }

  private conversation(id: string): Conversation | null {
    try {
      return this.deps.conversations.get(id)
    } catch {
      return null
    }
  }

  private write(id: string, values: Record<string, SQLInputValue>): void {
    const keys = Object.keys(values)
    this.db.prepare(`UPDATE routines SET ${keys.map((key) => `${key} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .run(...keys.map((key) => values[key] ?? null), this.now(), id)
  }

  // Once per turn of the event loop: a pass touches many runs, the clients hear of it once.
  private announce(): void {
    if (this.pending) return
    this.pending = setTimeout(() => {
      this.pending = null
      this.deps.emit(this.list())
    }, 0)
    this.pending.unref()
  }

  private rows(where: string, ...values: SQLInputValue[]): Row[] {
    return this.db.prepare(`${SELECT} ${where}`).all(...values).flatMap((raw) => {
      const schedule = RoutineSchedule.safeParse(JSON.parse(String(raw.schedule)))
      const target = RoutineTarget.safeParse(JSON.parse(String(raw.target)))
      if (!schedule.success || !target.success) {
        console.error(`[antumi-core] routine ${String(raw.id)} cannot be read; skipping it`)
        return []
      }
      return [{
        id: String(raw.id), title: String(raw.title), enabled: Boolean(raw.enabled), schedule: schedule.data, target: target.data,
        conversationMode: RoutineConversationMode.parse(raw.conversationMode),
        conversationId: raw.conversationId === null ? null : String(raw.conversationId),
        nextRunAt: raw.nextRunAt === null ? null : Number(raw.nextRunAt), lastFiredAt: raw.lastFiredAt === null ? null : Number(raw.lastFiredAt),
        pausedReason: raw.pausedReason === null || raw.pausedReason === undefined ? null : String(raw.pausedReason),
        ...(raw.patrol ? { patrol: true } : {}),
        createdAt: Number(raw.createdAt), updatedAt: Number(raw.updatedAt)
      }]
    })
  }
}
