import { randomUUID } from 'node:crypto'
import path from 'node:path'
import {
  CallerQuestion, MAX_TASK_CALL_CHECKS, TaskCall, agentBypassMode, agentDescriptor, agentMode, answerRef, answerToSend, callerAnswerMessage, callerReadOnly, checkAnswerQuestion,
  checkAskCaller, checkTaskDispatch, handedOutMode, type DelegationMode, checkTaskMessage, checkTaskProfile, latestQuestion, openQuestion, sendBackOf, taskCallOpen, taskCallStep, taskFollowUpMessage, taskOutcomeText,
  withSendBack, withoutMessageNotes,
  type AgentProfile, type AnswerQuestionBlocker, type AskCallerBlocker, type CallerQuestionAnswerer, type ChatPermissionMode, type Conversation, type Task,
  type TaskCallFacts, type TaskCallOutcome, type TaskDispatchBlocker, type TaskMessageBlocker, type TaskProfileBlocker
} from '@antumi/protocol'
import { adapterOf } from './agents'
import { handedOutTaskNote } from './agent-prompt'
import { requirePickedMode, type AgentProfileService } from './agent-profile-service'
import type { ConversationService } from './conversation-service'
import type { DelegationResultSource } from './delegation-delivery-service'
import { readWorktreeOutcome } from './delegation-worktree'
import { PLAN_RUN } from './plan-replies'
import { Rejection } from './rejection'
import type { TaskCallStore } from './task-call-store'
import type { TaskService } from './task-service'
import { gitTopLevel } from './workspace'

type Tasks = Pick<TaskService, 'find' | 'createLinkedTask' | 'start' | 'submitChecked' | 'cancel' | 'resumeChat'>
type Chats = Pick<ConversationService, 'get' | 'chatPage' | 'messages' | 'capacityAvailable' | 'allowsBypass' | 'send' | 'turnOver' | 'steerUnsettled' | 'waitingPlanRequest' | 'setOption' | 'validateStartOptions'>
type Profiles = Pick<AgentProfileService, 'mayDelegate' | 'available' | 'directAgents' | 'saved'>
type Options = {
  changed(call: TaskCall): void
  // The projects' setup must be trusted before a worktree of theirs is laid out.
  trust(paths: string[]): Promise<unknown>
  // What else the conversation handed out and has open (delegations, teams), against the same limit.
  openElsewhere(id: string): number
}
export type TaskDispatch = {
  title: string; brief: string; projects?: string[] | undefined; profileId?: string | undefined; plan?: boolean | undefined; ref: string
  // The mode the caller names for the task, never wider than its own (handedOutMode).
  permissionMode?: DelegationMode | undefined
  agent?: Task['agent'] | undefined; model?: string | undefined; effort?: string | undefined; modelProvider?: string | null | undefined
}

// Why a start goes back to the queue rather than failing: something to wait for, not a reason.
const WAIT_TO_START = new Set(['agent-capacity', 'run-in-progress', 'git-busy', 'provider-route-busy'])
// How long a call waits before asking again after a route was still shutting down: the old gateway takes
// that long to go, so asking at once would only queue up refusals.
const ROUTE_RETRY_MS = 5_000
// Why handing a turn in waits for another try: the task or its conversation is busy with something.
const WAIT_TO_SUBMIT = new Set(['agent-working', 'run-in-progress', 'check-running', 'agent-call-writing', 'squad-busy', 'not-running'])
const reasonOf = (error: unknown) => error instanceof Rejection ? error.reason : null
const failure = (error: unknown) => error instanceof Error ? error.message : String(error)
// The call failed on its project's check: what the caller is told, the last failure's output with it.
const checksFailed = (count: number, error: unknown) => {
  const output = failure(error)
  return `项目检查连续 ${count} 次没有通过，没有再退回给任务修改${output && output !== 'check-failed' ? `。最后一次：\n\n${output.slice(0, 4000)}` : ''}`
}
// Nothing can change it again: a done or cancelled call, or a failed one whose task is gone (a
// failed one whose task is there goes on when the user sets that task going), its caller told.
const settled = (call: TaskCall, task: Task | null) => call.version <= call.deliveredVersion && openQuestion(call)?.question.delivered !== false
  && (call.state === 'done' || call.state === 'cancelled' || (call.state === 'failed' && !task))
const sameProject = (a: string, b: string) => path.resolve(a) === path.resolve(b)

// A conversation's board tasks (feature task-calls): it hands a task out, the task runs as any
// does, and what it comes to goes back through DelegationDeliveryService. A sibling of
// SquadCallService rather than part of it: a team's call freezes its roster and has its leader
// hand in, where this one starts the task itself, carries a plan out, answers questions and hands
// a turn's end in.
export class TaskCallService {
  private chain: Promise<unknown> = Promise.resolve()
  private readonly starting = new Set<string>()
  private scheduled = false
  private closed = false
  constructor(private readonly store: TaskCallStore, private readonly tasks: Tasks, private readonly chats: Chats,
    private readonly profiles: Profiles, private readonly options: Options) {}

  list(id: string, read = false): TaskCall[] {
    this.chats.get(id)
    if (read) {
      for (const call of this.store.list(id)) {
        if (call.deliveredVersion < call.version) this.patch(call.id, { deliveredVersion: call.version })
        const asked = openQuestion(call)
        if (asked && !asked.question.delivered) this.patch(call.id, { questions: markDelivered(call, asked.question.id) })
      }
    }
    return this.store.list(id)
  }
  // Whether this id is a task call's: an answer to its question goes here.
  owns(callId: string): boolean { return this.store.find(callId) !== null }
  // The call a task's conversation works on.
  ofConversation(id: string): TaskCall | null {
    const conversation = this.chats.get(id)
    return conversation.taskId ? this.store.forTask(conversation.taskId) : null
  }
  // The conversation that handed out the task this one works on, null for any other.
  handedOutBy(conversation: Pick<Conversation, 'taskId'>): string | null {
    return conversation.taskId ? this.store.forTask(conversation.taskId)?.parentId ?? null : null
  }
  openCount(id: string): number { return this.store.list(id).filter(taskCallOpen).length }
  summary(id: string): { open: number; awaiting: number } {
    const open = this.store.list(id).filter(taskCallOpen)
    return { open: open.length, awaiting: open.filter((call) => call.state === 'awaiting').length }
  }
  // Whether a task the conversation handed out waits on the user: an approval or a tool question.
  ownerWaits(id: string): boolean {
    return this.store.list(id).some((call) => taskCallOpen(call) && !openQuestion(call) && this.conversationOf(call)?.chat?.turn === 'awaiting')
  }
  // Whether the task's caller has it now: a question to it is open, or the call is open and its
  // turn's end on the way to review. A task that fails or comes back is the user's again.
  withCaller(taskId: string): boolean {
    const call = this.store.forTask(taskId)
    return Boolean(call && taskCallOpen(call))
  }
  // The mode a plan its agent waits on is carried out in, while the call still plans; taken once.
  planRun(conversation: Pick<Conversation, 'taskId'>): ChatPermissionMode | null {
    const call = conversation.taskId ? this.store.forTask(conversation.taskId) : null
    if (!call?.planning || !taskCallOpen(call)) return null
    this.patch(call.id, { planning: false })
    return call.permissionMode
  }
  // What the task's first message says it is and how it goes, in place of how a task starts.
  note(task: Pick<Task, 'id'>): string | null {
    const call = this.store.forTask(task.id)
    return call ? handedOutTaskNote(this.lookup(call.parentId)?.title ?? '', call.plan) : null
  }

  async dispatch(id: string, input: TaskDispatch): Promise<TaskCall> {
    return this.serially(async () => {
      if (this.closed) throw new Rejection('core-stopping')
      const title = input.title.trim()
      const brief = input.brief.trim()
      const existing = this.store.list(id).find((call) => call.ref === input.ref)
      if (existing) {
        const same = existing.title === title && existing.brief === brief && existing.plan === Boolean(input.plan)
          && (input.profileId ? existing.profileId === input.profileId : existing.profileId === null && existing.agent === input.agent)
        if (!same) throw new Rejection('invalid-params', '这个 ref 已经用于另一个任务')
        return existing
      }
      const parent = this.chats.get(id)
      if (!this.profiles.mayDelegate(id)) throw new Rejection('task-call-unavailable', '当前会话不能派任务')
      requirePickedMode(input.permissionMode, parent, this.chats.allowsBypass(id))
      const target = this.target(id, input)
      const adapter = adapterOf(target.agent)
      const onProvider = Boolean(target.modelProvider)
      const backend = adapter.resolveBackend ? await adapter.resolveBackend(onProvider) : undefined
      const modes = adapter.permissionModesFor?.(backend, onProvider) ?? adapter.permissionModes
      const permissionMode = handedOutMode({ user: target.profile ? agentMode(target.profile) : null, picked: input.permissionMode, caller: parent.chatOptions?.permissionMode,
        allowsBypass: this.chats.allowsBypass(id), offered: modes.filter((mode) => mode !== 'plan' && mode !== 'readOnly' && mode !== 'read-only') })
      const plan = Boolean(input.plan)
      const blocker = checkTaskDispatch({ callerReadOnly: callerReadOnly(parent), open: this.openCount(id) + this.options.openElsewhere(id), plan, agentPlans: modes.includes('plan') })
      if (blocker) throw new Rejection(DISPATCH_REASON[blocker], DISPATCH_BLOCKED[blocker](target.name))
      const projects = await this.projectsOf(parent, input.projects)
      const allowBypass = permissionMode === agentBypassMode(target.agent) && this.chats.allowsBypass(id)
      await this.chats.validateStartOptions(target.agent, { permissionMode: plan ? 'plan' : permissionMode, model: target.model, effort: target.effort }, target.modelProvider ?? undefined)
      await this.options.trust(projects)
      const at = Date.now()
      const call = TaskCall.parse({
        id: randomUUID(), parentId: id, taskId: randomUUID(), ref: input.ref, title, brief, profileId: target.profile?.id ?? null, name: target.name, agent: target.agent,
        model: target.model, effort: target.effort, modelProvider: target.modelProvider, plan, planning: plan,
        permissionMode, allowBypass, state: 'queued', createdAt: at, updatedAt: at
      })
      await this.tasks.createLinkedTask({
        title, details: brief, agent: target.agent, squadId: null, profileId: call.profileId,
        repos: projects.map((project) => ({ path: project, worktreePath: null, branch: null, startRef: null, start: null })),
        // An agent as it is runs on what was picked; a saved one on its own at each start.
        ...(target.profile ? {} : { launch: { model: target.model, effort: target.effort, modelProvider: target.modelProvider } })
      }, this.store.link(call))
      this.options.changed(call)
      this.tick()
      return call
    })
  }

  // Who the task is given to: a saved agent the conversation may delegate to and that takes tasks,
  // or an agent as it is, for a conversation running as no saved agent. Never anyone else instead.
  private target(id: string, input: TaskDispatch): { profile: AgentProfile | null; name: string; agent: NonNullable<Task['agent']>; model: string | null; effort: string | null; modelProvider: string | null } {
    if (input.profileId && input.agent) throw new Rejection('invalid-params', '请只指定 profileId 或 agent 之一')
    if (input.profileId) {
      const profile = this.profiles.available(id).find((each) => each.id === input.profileId)
      const saved = this.profiles.saved(input.profileId)
      if (!profile && saved && checkTaskProfile(saved) === 'profile-coordinator') throw new Rejection('profile-coordinator', `「${saved.name}」不能接任务：${PROFILE_UNFIT['profile-coordinator']}${this.takers(id)}`)
      if (!profile) throw new Rejection('task-call-forbidden', this.unreachable(id, input.profileId, saved))
      const blocker = checkTaskProfile(this.profiles.saved(profile.id))
      if (blocker) throw new Rejection(blocker, `「${profile.name}」不能接任务：${PROFILE_UNFIT[blocker]}${this.takers(id)}`)
      return { profile, name: profile.name, agent: profile.agent, model: profile.model ?? null, effort: profile.effort ?? null, modelProvider: profile.modelProvider ?? null }
    }
    if (!input.agent) throw new Rejection('invalid-params', '请指定 profileId 或 agent 之一')
    const ready = this.profiles.directAgents(id).find((each) => each.agent === input.agent)
    if (!ready) throw new Rejection('task-call-forbidden', `此会话不能把任务交给这个外部智能体。${this.takers(id)}`)
    return { profile: null, name: agentDescriptor(input.agent).label, agent: input.agent, model: input.model ?? null, effort: input.effort ?? null,
      modelProvider: input.modelProvider !== undefined ? input.modelProvider : ready.modelProvider }
  }

  // Why a saved agent named for a task is not one this conversation may give it to, said so the
  // agent asking can pick another: itself, or one it may not call, with those that would take it.
  private unreachable(id: string, profileId: string, saved: AgentProfile | null): string {
    const own = this.chats.get(id).profile?.id
    if (profileId === own) return `不能把任务派给自己：自己的活直接做。${this.takers(id)}`
    return `${saved ? `「${saved.name}」` : '这个智能体'}不在这个会话能调用的智能体里。${this.takers(id)}`
  }

  // Those this conversation may give a task to, said after any refusal so its agent can pick one.
  private takers(id: string): string {
    const saved = this.profiles.available(id).filter((each) => checkTaskProfile(this.profiles.saved(each.id)) === null).map((each) => `「${each.name}」（profileId ${each.id}）`)
    const direct = this.profiles.directAgents(id).map((each) => `外部智能体 ${each.agent}`)
    const takers = [...saved, ...direct]
    return takers.length ? `能接任务的：${takers.join('、')}。` : '这个会话能调用的智能体里没有能接任务的（只读和只协调的不接看板任务），改成自己做，或请用户给它加一个能修改的智能体。'
  }

  // The caller's projects the task works in: those named, or its writable ones. Each is a git
  // project, as the task works on a branch of its own in a worktree.
  private async projectsOf(parent: Conversation, wanted: readonly string[] | undefined): Promise<string[]> {
    const references = parent.referencePaths ?? []
    const own = parent.projectPaths
    const writable = own.filter((project) => !references.includes(project))
    const named = wanted?.map((each) => own.find((project) => sameProject(project, each)) ?? each)
    const chosen = [...new Set(named ?? (writable.length ? writable : own))]
    if (!chosen.length) throw new Rejection('missing-repo', '当前会话没有项目；任务要在项目的 worktree 里做，请先给会话加上 Git 项目')
    const roots = new Set<string>()
    for (const project of chosen) {
      if (!own.some((each) => sameProject(each, project))) throw new Rejection('task-call-project', `${project} 不是当前会话的项目`)
      const root = await gitTopLevel(project)
      if (!root) throw new Rejection('worktree-not-git', `${project} 不是 Git 项目，任务需要独立的 worktree 和分支`)
      if (roots.has(root)) throw new Rejection('repo-duplicate', '多个项目指向同一个 Git 仓库')
      roots.add(root)
    }
    return chosen
  }

  async message(id: string, callId: string, text: string, by: CallerQuestionAnswerer): Promise<TaskCall> {
    return this.serially(async () => {
      if (this.closed) throw new Rejection('core-stopping')
      const call = this.own(id, callId)
      const task = this.task(call.taskId)
      const blocker = checkTaskMessage(call, task)
      if (blocker || !task?.conversationId) throw new Rejection(`task-call-message-${blocker ?? 'not-started'}`, MESSAGE_BLOCKED[blocker ?? 'not-started'])
      const reopened = call.state === 'review' || call.state === 'failed'
      if (task.status === 'review' || !this.chats.get(task.conversationId).sessionId) await this.tasks.resumeChat(task.id, call.allowBypass)
      const conversation = this.chats.get(task.conversationId)
      const ref = `task-call:${call.id}#${call.steps + 1}`
      await this.chats.send(conversation.id, taskFollowUpMessage(text, by), [], this.working(conversation), false, ref)
      // The user sending it back is news to the caller, which is told what they said.
      return this.patch(call.id, { step: ref, steps: call.steps + 1, state: 'running', error: null,
        ...(reopened ? { attempt: call.attempt + 1, checkFailures: 0 } : {}), ...(reopened && by === 'user' ? { sentBack: withSendBack(call, text, Date.now()) } : {}) })
    })
  }

  async cancel(id: string, callId: string): Promise<TaskCall> {
    return this.serially(async () => {
      const call = this.own(id, callId)
      if (call.state === 'cancelled') return call
      const task = this.task(call.taskId)
      if (task && task.status !== 'abandoned') await this.tasks.cancel(task.id, '派出它的会话取消了任务')
      return this.patch(call.id, { state: 'cancelled', error: '任务已取消', version: call.version + 1 })
    })
  }

  // The task's agent asks the conversation that handed it out (checkAskCaller), which must still be there.
  async ask(conversationId: string, text: string, options: readonly string[] = []): Promise<CallerQuestion> {
    return this.serially(async () => {
      if (this.closed) throw new Rejection('core-stopping')
      const conversation = this.chats.get(conversationId)
      const call = conversation.taskId ? this.store.forTask(conversation.taskId) : null
      const blocker = checkAskCaller(call)
      if (blocker || !call) throw new Rejection(`agent-call-ask-${blocker ?? 'not-delegated'}`, ASK_BLOCKED[blocker ?? 'not-delegated'])
      const parent = this.lookup(call.parentId)
      if (!parent || parent.archivedAt != null) throw new Rejection('agent-call-ask-parent-gone', '派出这个任务的会话已不在；把问题写在回复里，留给用户')
      const question = CallerQuestion.parse({ id: randomUUID(), text: text.trim(), options: options.map((option) => option.trim()), askedAt: Date.now(), attempt: call.attempt })
      this.patch(call.id, { state: 'awaiting', questions: [...(call.questions ?? []), question] })
      return question
    })
  }

  // The caller's answer, or the user's from the card: sent to the task's conversation once its
  // agent is between turns (taskCallStep's send-answer).
  async reply(id: string, callId: string, answer: string, by: CallerQuestionAnswerer, questionId?: string): Promise<TaskCall> {
    return this.serially(async () => {
      if (this.closed) throw new Rejection('core-stopping')
      const call = this.own(id, callId)
      const parent = this.lookup(id)
      // The task works in its own worktree: a caller that only reads now may still answer it.
      const blocker = checkAnswerQuestion({ ...call, readOnly: false }, questionId ?? null, by, parent && parent.archivedAt == null ? { readOnly: false } : null)
      const question = questionId ? call.questions?.find((each) => each.id === questionId) : latestQuestion(call)?.question
      if (blocker === 'answered' && question) throw new Rejection('agent-call-reply-answered', `这个问题已经由${question.answeredBy === 'user' ? '用户' : '主会话'}回答过：${question.answer ?? ''}`)
      if (blocker || !question) throw new Rejection(`agent-call-reply-${blocker ?? 'not-found'}`, REPLY_BLOCKED[blocker ?? 'not-found'])
      const at = Date.now()
      const questions = (call.questions ?? []).map((each) => each.id === question.id ? { ...each, answer: answer.trim(), answeredAt: at, answeredBy: by, delivered: true } : each)
      const answered = this.patch(call.id, { questions })
      this.tick()
      return answered
    })
  }

  // What came back, failed or was cancelled, after the caller's turn, as any result is.
  deliverySource(): DelegationResultSource {
    return {
      name: 'task', parents: () => [...new Set(this.store.unsettled().filter((call) => taskCallOpen(call) || call.version > call.deliveredVersion).map((call) => call.parentId))],
      pending: (id) => this.store.list(id).filter((call) => call.version > call.deliveredVersion).map((call) => ({
        source: 'task', key: call.id, version: call.version,
        body: { kind: 'task', callId: call.id, name: call.name, title: call.title, state: call.state, result: call.result?.slice(0, 20000) ?? null, error: call.error, taskId: call.taskId,
          ...userSentBack(call) }
      })),
      acknowledge: (entries) => { for (const entry of entries) { const call = this.store.get(entry.key); if (entry.version > call.deliveredVersion) this.patch(call.id, { deliveredVersion: entry.version }) } },
      active: (id) => this.store.list(id).some((call) => ['queued', 'starting', 'running'].includes(call.state)),
      writing: () => false
    }
  }
  // Its agent's open question, handed to the caller as a member's is, under the same kind.
  questionSource(): DelegationResultSource {
    const asking = (calls: readonly TaskCall[]) => calls.flatMap((call) => {
      const asked = openQuestion(call)
      return asked && !asked.question.delivered ? [{ call, ...asked }] : []
    })
    return {
      name: 'task-question', parents: () => [...new Set(asking(this.store.unsettled()).map(({ call }) => call.parentId))],
      pending: (id) => asking(this.store.list(id)).map(({ call, question, number }) => ({
        source: 'agent-question', key: call.id, version: number,
        body: { kind: 'agent-question', callId: call.id, name: `${call.name}（任务「${call.title}」）`, questionId: question.id, number, question: question.text, options: question.options }
      })),
      acknowledge: (entries) => {
        for (const entry of entries) {
          const call = this.store.get(entry.key)
          const asked = openQuestion(call)
          if (asked?.number === entry.version && !asked.question.delivered) this.patch(call.id, { questions: markDelivered(call, asked.question.id) })
        }
      },
      active: () => false,
      writing: () => false
    }
  }

  tick(): void {
    if (this.closed || this.scheduled) return
    this.scheduled = true
    setImmediate(() => {
      this.scheduled = false
      if (this.closed) return
      void this.serially(() => this.advance()).catch((error: unknown) => console.error('[antumi-core] advancing handed-out tasks failed', error))
    })
  }
  reconcile(): Promise<void> { return this.serially(() => this.advance()) }
  async close(): Promise<void> { if (this.closed) return; this.closed = true; await this.chain.catch(() => {}); this.store.close() }

  private async advance(): Promise<void> {
    for (const call of this.store.unsettled()) {
      if (this.closed) return
      const task = this.task(call.taskId)
      const step = taskCallStep(call, this.facts(call, task))
      if (step.kind === 'none' && settled(call, task)) { this.store.settle(call.id); continue }
      try { await this.take(call, task, step) } catch (error) {
        console.error('[antumi-core] a handed-out task\'s step failed', call.id, error)
      }
    }
  }

  private facts(call: TaskCall, task: Task | null): TaskCallFacts {
    const conversation = task?.conversationId ? this.lookup(task.conversationId) : null
    if (!task || !conversation) return { task, starting: this.starting.has(call.id), chat: null }
    const items = this.chats.chatPage(conversation.id).items
    // A task started by hand has no step of the call's: every turn of it counts.
    const at = call.step ? items.findIndex((item) => item.id === `u:${call.step}`) : -1
    const ended = items.slice(at + 1).findLast((item) => item.kind === 'turn')
    return {
      task, starting: this.starting.has(call.id),
      chat: {
        working: this.working(conversation) || this.chats.steerUnsettled(conversation.id),
        waitsOnOwner: conversation.chat?.turn === 'awaiting',
        planWaiting: this.chats.waitingPlanRequest(conversation.id) !== null,
        planMode: conversation.chatOptions?.permissionMode === 'plan',
        stepSent: call.step === null || at >= 0,
        ended: ended?.kind === 'turn' ? { id: `${ended.stageId}/${ended.id}`, state: ended.state, error: ended.error } : null
      }
    }
  }

  private async take(call: TaskCall, task: Task | null, step: ReturnType<typeof taskCallStep>): Promise<void> {
    switch (step.kind) {
      case 'none': return
      case 'start': return this.begin(call, task)
      case 'requeue': this.patch(call.id, { state: 'queued' }); return
      case 'state':
        // Under review, only the user's message in the task's chat sets it going again: sent back there.
        if (step.state === 'running' && call.state === 'review') { this.patch(call.id, this.sentBackInChat(call, task)); return }
        // Set going again after it failed (the user in the task's chat): its checks count afresh.
        if (step.state === 'running' && call.state === 'failed') { this.patch(call.id, { state: 'running', checkFailures: 0 }); return }
        this.patch(call.id, step.state === 'cancelled' ? { state: 'cancelled', version: call.version + 1 } : { state: step.state })
        return
      case 'failed':
        this.patch(call.id, { state: 'failed', error: step.error, version: call.version + 1, ...(step.turn ? { handledTurn: step.turn } : {}) })
        return
      case 'hand-back': return this.handBack(call, task)
      case 'send-answer': {
        const answered = answerToSend(call)
        const conversation = await this.ready(task)
        if (!answered || !conversation) return
        const ref = answerRef(call.id, call.attempt, answered.number)
        await this.chats.send(conversation.id, callerAnswerMessage(answered.question), [], false, false, ref)
        this.patch(call.id, { step: ref, state: 'running' })
        return
      }
      case 'run-plan': {
        const conversation = await this.ready(task)
        if (!conversation) return
        await this.chats.setOption(conversation.id, 'permissionMode', call.permissionMode)
        const ref = `task-call:${call.id}#${call.steps + 1}`
        await this.chats.send(conversation.id, PLAN_RUN, [], false, false, ref)
        this.patch(call.id, { planning: false, step: ref, steps: call.steps + 1, handledTurn: step.turn, state: 'running', ...(step.again ? { planRetried: true } : {}) })
        return
      }
      case 'submit': {
        if (!task) return
        // A check failing goes back to its agent, whose next turn's end is handed in again; the last
        // one the call allows does not, or that turn would be handed in, and so on, past failing.
        const failures = call.checkFailures + 1
        const last = failures >= MAX_TASK_CALL_CHECKS
        try { await this.tasks.submitChecked(task.id, !last) } catch (error) {
          const reason = reasonOf(error)
          if (reason && WAIT_TO_SUBMIT.has(reason)) return
          if (reason === 'check-failed') {
            this.patch(call.id, last
              ? { handledTurn: step.turn, checkFailures: failures, state: 'failed', error: checksFailed(failures, error), version: call.version + 1 }
              : { handledTurn: step.turn, checkFailures: failures })
            return
          }
          this.patch(call.id, { state: 'failed', error: failure(error), handledTurn: step.turn, version: call.version + 1 })
          return
        }
        this.patch(call.id, { handledTurn: step.turn })
        this.tick()
      }
    }
  }

  // Started as a task is started by hand, in the mode picked at dispatch, the caller's first message
  // under the call's ref; a start that cannot run yet goes back to the queue.
  private async begin(call: TaskCall, task: Task | null): Promise<void> {
    if (!task?.agent || this.starting.has(call.id) || !this.chats.capacityAvailable(task.agent)) return
    const parent = this.lookup(call.parentId)
    if (parent && parent.archivedAt == null && callerReadOnly(parent)) {
      this.patch(call.id, { state: 'failed', error: '派出它的会话现在只读，任务没有开始', version: call.version + 1 })
      return
    }
    const ref = `task-call:${call.id}`
    let delayed = false
    this.starting.add(call.id)
    this.patch(call.id, { state: 'starting', step: ref, steps: Math.max(call.steps, 1) })
    void this.tasks.start(task.id, call.allowBypass, undefined, { permissionMode: call.planning ? 'plan' : call.permissionMode }, undefined, false, undefined, { deliveryRef: ref })
      .then((started) => this.serially(async () => {
        this.patch(call.id, { state: 'running', conversationId: started.conversationId })
      }), (error: unknown) => this.serially(async () => {
        if (this.closed) return
        const now = this.store.get(call.id)
        const reason = reasonOf(error) ?? ''
        if (WAIT_TO_START.has(reason)) {
          this.patch(call.id, { state: 'queued' })
          // The old gateway is on its way down, so asking again at once would only be refused again.
          delayed = reason === 'provider-route-busy'
        } else {
          this.patch(call.id, { state: 'failed', error: failure(error), version: now.version + 1 })
        }
      }))
      .finally(() => {
        this.starting.delete(call.id)
        if (delayed) setTimeout(() => this.tick(), ROUTE_RETRY_MS).unref()
        else this.tick()
      })
  }

  // Back at review: its agent's last word and what each repo holds, read from git.
  private async handBack(call: TaskCall, task: Task | null): Promise<void> {
    if (!task) return
    const outcomes: TaskCallOutcome[] = await Promise.all(task.repos.filter((repo) => !repo.reference && repo.worktreePath && repo.branch).map(async (repo) => {
      const base = repo.start?.commit ?? null
      const outcome = await readWorktreeOutcome(repo.worktreePath!, base ?? 'HEAD')
      return { path: repo.path, branch: repo.branch!, base, outcome: base ? outcome : { ...outcome, commits: null } }
    }))
    const summary = task.conversationId ? this.chats.messages(task.conversationId).findLast((message) => message.role === 'assistant' && message.complete)?.text.trim() ?? '' : ''
    const result = [summary || '（没有总结）', taskOutcomeText(outcomes)].join('\n\n')
    this.patch(call.id, { state: 'review', result, error: null, outcomes, version: call.version + 1, checkFailures: 0 })
  }

  // Another go, with what the user wrote in the task's chat after it was handed back: their own
  // message (a ref of Antumi's, such as a step or an answer, has a kind before a colon).
  private sentBackInChat(call: TaskCall, task: Task | null): Partial<TaskCall> {
    const items = task?.conversationId ? this.chats.chatPage(task.conversationId).items : []
    const handed = items.findIndex((item) => item.kind === 'turn' && `${item.stageId}/${item.id}` === call.handledTurn)
    const from = handed >= 0 ? handed : items.findIndex((item) => item.id === `u:${call.step}`)
    const said = items.slice(from + 1).findLast((item) => item.kind === 'user' && !item.id.slice(2).includes(':'))
    const text = said?.kind === 'user' ? withoutMessageNotes(said.text).trim().slice(0, 4000) : ''
    return { state: 'running', attempt: call.attempt + 1, checkFailures: 0, ...(text ? { sentBack: withSendBack(call, text, Date.now()) } : {}) }
  }

  // The task's conversation with its agent up, taken up again where it stopped.
  private async ready(task: Task | null): Promise<Conversation | null> {
    if (!task?.conversationId) return null
    if (!this.chats.get(task.conversationId).sessionId) {
      const call = this.store.forTask(task.id)
      await this.tasks.resumeChat(task.id, call?.allowBypass)
    }
    return this.chats.get(task.conversationId)
  }

  private conversationOf(call: TaskCall): Conversation | null {
    const task = this.task(call.taskId)
    return task?.conversationId ? this.lookup(task.conversationId) : null
  }
  private working(conversation: Conversation): boolean {
    return Boolean(conversation.starting) || ((conversation.chat?.turn === 'running' || conversation.chat?.turn === 'awaiting') && !this.chats.turnOver(conversation.id))
  }
  private task(id: string): Task | null { return this.tasks.find(id) }
  private own(parentId: string, callId: string): TaskCall {
    const call = this.store.get(callId)
    if (call.parentId !== parentId) throw new Rejection('task-call-forbidden', '这个任务不是当前会话派出的')
    return call
  }
  private lookup(id: string): Conversation | null {
    try { return this.chats.get(id) } catch (error) {
      if (error instanceof Rejection && error.reason === 'conversation-not-found') return null
      throw error
    }
  }
  private patch(id: string, fields: Partial<TaskCall>): TaskCall {
    const call = this.store.patch(id, fields); this.options.changed(call); return call
  }
  private serially<T>(action: () => Promise<T>): Promise<T> {
    const next = this.chain.catch(() => {}).then(action); this.chain = next; return next
  }
}

// What the user said sending back the go a result is of, for the caller that never saw it.
function userSentBack(call: TaskCall): { userSentBack?: string } {
  const sentBack = call.state === 'review' ? sendBackOf(call) : null
  return sentBack ? { userSentBack: sentBack.text } : {}
}

function markDelivered(call: TaskCall, questionId: string): CallerQuestion[] {
  return (call.questions ?? []).map((each) => each.id === questionId ? { ...each, delivered: true } : each)
}

const DISPATCH_REASON: Record<TaskDispatchBlocker, string> = { 'read-only': 'task-call-read-only', limit: 'agent-call-limit', 'no-plan-mode': 'task-call-no-plan-mode' }
const DISPATCH_BLOCKED: Record<TaskDispatchBlocker, (name: string) => string> = {
  'read-only': () => '当前会话只能规划或读取，不能派会改代码的任务',
  limit: () => '请先等待已有委派、团队或任务完成',
  'no-plan-mode': (name) => `${name} 没有规划模式，不能先规划；去掉 plan 直接执行`
}
const PROFILE_UNFIT: Record<TaskProfileBlocker, string> = {
  'profile-not-found': '这个智能体已经不存在',
  'profile-archived': '这个智能体已归档',
  'profile-for-channels': '这个智能体只在聊天平台上回答',
  'profile-read-only': '只读智能体不能执行任务',
  'profile-coordinator': '这个智能体只协调，不接任务'
}
const MESSAGE_BLOCKED: Record<TaskMessageBlocker, string> = {
  gone: '任务已被删除',
  cancelled: '任务已取消；要接着做请重新派一个',
  accepted: '任务已经验收；要再改请派新的任务',
  'not-started': '任务还没开始，开始后再补充',
  asking: `任务在等你回答它的问题，先用 antumi_agent_reply 回答`
}
const ASK_BLOCKED: Record<AskCallerBlocker, string> = {
  'not-delegated': '这个任务不是会话派出的，没有可以提问的主会话',
  closed: '这个任务已经交回或结束',
  'not-working': '任务还没开始工作',
  asking: '上一个问题还没有回答，先结束这一轮等回答',
  limit: '已经问了太多问题，按最合理的假设继续，并在总结里写明'
}
const REPLY_BLOCKED: Record<AnswerQuestionBlocker, string> = {
  'not-found': '这个任务没有在等回答的问题',
  answered: '这个问题已经回答过',
  closed: '这个任务已经交回或结束',
  superseded: '任务已经接着做了，这个问题不用再回答',
  'parent-gone': '派出它的会话已不在或已归档',
  'read-only': '派出它的会话现在只读'
}
