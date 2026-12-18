import { z } from 'zod'
import { AgentKind } from './agent'
import { AgentCallWorktreeOutcome } from './agent-profile'
import { answerToSend, CallerQuestion, MAX_CALLER_QUESTIONS, openQuestion } from './caller-question'
import { ChatPermissionMode } from './chat'
import { ModelProviderId } from './model-provider'
import { checkMove, type Task, type TaskStatus } from './task'

// A board task a conversation handed out (feature task-calls): an ordinary task in its own
// worktree and branch, whose outcome comes back to the conversation that handed it out.
// awaiting: on the user (an approval, a tool question), or on the caller where a question is open.
// review: handed back, not accepted yet; done: the user accepted it.
export const TASK_CALL_STATES = ['queued', 'starting', 'running', 'awaiting', 'review', 'done', 'failed', 'cancelled'] as const
export const TaskCallState = z.enum(TASK_CALL_STATES)
export type TaskCallState = z.infer<typeof TaskCallState>

// What a repo of the task held when it was handed back, read from git.
export const TaskCallOutcome = z.object({ path: z.string(), branch: z.string(), base: z.string().nullable(), outcome: AgentCallWorktreeOutcome })
export type TaskCallOutcome = z.infer<typeof TaskCallOutcome>

// What the user said sending the task back after it came back, on the acceptance card or in the
// task's own chat: its caller never saw it, so it is told (handedOutItems, the result handed back).
// attempt: the go it sent the task on.
export const TaskCallSendBack = z.object({ text: z.string(), at: z.number(), attempt: z.number().int().nonnegative() })
export type TaskCallSendBack = z.infer<typeof TaskCallSendBack>
export const MAX_TASK_CALL_SEND_BACKS = 20

export const TaskCall = z.object({
  id: z.string().uuid(), parentId: z.string().uuid(), taskId: z.string(), ref: z.string(),
  title: z.string(), brief: z.string(),
  // Who it is given to: a saved agent, or an agent as it is (profileId null).
  profileId: z.string().uuid().nullable(), name: z.string(), agent: AgentKind,
  model: z.string().nullable().default(null), effort: z.string().nullable().default(null), modelProvider: ModelProviderId.nullable().default(null),
  // plan: asked to plan first; planning: its plan is not carried out yet. planRetried: the turn
  // meant to carry it out came back still in plan mode, and it was switched out once more.
  plan: z.boolean(), planning: z.boolean(), planRetried: z.boolean().default(false),
  permissionMode: ChatPermissionMode, allowBypass: z.boolean(),
  conversationId: z.string().uuid().nullable().default(null),
  state: TaskCallState,
  // The go it is on: sent back after it was handed back, it is another. Questions are of a go.
  attempt: z.number().int().nonnegative().default(0),
  // The message its current step went as, how many were sent, and the last turn already acted on.
  step: z.string().nullable().default(null), steps: z.number().int().nonnegative().default(0),
  handledTurn: z.string().nullable().default(null),
  checkFailures: z.number().int().nonnegative().default(0),
  result: z.string().nullable().default(null), error: z.string().nullable().default(null),
  outcomes: z.array(TaskCallOutcome).default([]),
  questions: z.array(CallerQuestion).max(MAX_CALLER_QUESTIONS).optional(),
  sentBack: z.array(TaskCallSendBack).max(MAX_TASK_CALL_SEND_BACKS).optional(),
  version: z.number().int().nonnegative().default(0), deliveredVersion: z.number().int().nonnegative().default(0),
  createdAt: z.number(), updatedAt: z.number()
})
export type TaskCall = z.infer<typeof TaskCall>

export function taskCallOpen(call: Pick<TaskCall, 'state'>): boolean {
  return ['queued', 'starting', 'running', 'awaiting'].includes(call.state)
}

// Those whose agent waits on the user (an approval, a question of its agent's own), answered
// beside the caller's composer as a member's are. One waiting on the caller's answer is not.
export function taskCallsWaitingOnUser<C extends Pick<TaskCall, 'state' | 'attempt' | 'questions' | 'conversationId'>>(calls: readonly C[]): (C & { conversationId: string })[] {
  return calls.flatMap((call) => taskCallOpen(call) && call.state === 'awaiting' && !openQuestion(call) && call.conversationId ? [{ ...call, conversationId: call.conversationId }] : [])
}

// Those back for the user to accept or send back, by the task's own rules: its task is under
// review. acceptable: the task may be moved to done now.
export function taskCallsToReview<C extends Pick<TaskCall, 'state' | 'taskId' | 'updatedAt'>>(calls: readonly C[], tasks: Readonly<Record<string, Task | undefined>>): { call: C; task: Task; acceptable: boolean }[] {
  return calls.flatMap((call) => {
    const task = tasks[call.taskId]
    return call.state === 'review' && task?.status === 'review' ? [{ call, task, acceptable: checkMove(task, 'done') === null }] : []
  }).sort((a, b) => a.call.updatedAt - b.call.updatedAt)
}

// The user's send-back that put the task on the go it is on, if one did.
export function sendBackOf(call: Pick<TaskCall, 'attempt' | 'sentBack'>): TaskCallSendBack | null {
  return call.sentBack?.findLast((each) => each.attempt === call.attempt) ?? null
}

// The call's send-backs with the user's latest, which starts its next go; the oldest give way.
export function withSendBack(call: Pick<TaskCall, 'attempt' | 'sentBack'>, text: string, at: number): TaskCallSendBack[] {
  return [...(call.sentBack ?? []), { text: text.trim(), at, attempt: call.attempt + 1 }].slice(-MAX_TASK_CALL_SEND_BACKS)
}

export const TASK_CALL_TOOLS = {
  dispatch: 'antumi_task_dispatch', status: 'antumi_task_status', message: 'antumi_task_message', cancel: 'antumi_task_cancel'
} as const
// What the caller has handed out, and what its saved agent has on its hands (feature agent-work-tools).
export const WORK_LIST_TOOL = 'antumi_work_list'

// At most this many failed project checks before a turn's end is handed back as a failure.
export const MAX_TASK_CALL_CHECKS = 3
export const TaskCallTitle = z.string().trim().min(1).max(200)
export const TaskCallBrief = z.string().trim().min(1).max(20000)
export const TaskCallMessageText = z.string().trim().min(1).max(4000)

// Delegations, teams and tasks a conversation has open at once, together.
export const MAX_OPEN_HANDED_OUT = 10

export type TaskDispatchBlocker = 'read-only' | 'limit' | 'no-plan-mode'

// Whether a conversation may hand out a task now. open: its delegations, teams and tasks not ended.
// A conversation that only reads or plans hands out nothing that writes; asking for a plan first
// needs an agent with a plan mode, as no plan is written any other way.
export function checkTaskDispatch(facts: { callerReadOnly: boolean; open: number; plan: boolean; agentPlans: boolean }): TaskDispatchBlocker | null {
  if (facts.callerReadOnly) return 'read-only'
  if (facts.open >= MAX_OPEN_HANDED_OUT) return 'limit'
  return facts.plan && !facts.agentPlans ? 'no-plan-mode' : null
}

export type TaskMessageBlocker = 'gone' | 'cancelled' | 'accepted' | 'not-started' | 'asking'

// Whether the caller (or the user sending it back) may send the task a follow-up: one that started
// and is not given up or accepted. One waiting on the caller's answer gets the answer instead.
export function checkTaskMessage(call: Pick<TaskCall, 'state' | 'attempt' | 'questions'>, task: { status: TaskStatus; conversationId: string | null } | null): TaskMessageBlocker | null {
  if (!task) return 'gone'
  if (task.status === 'abandoned') return 'cancelled'
  if (task.status === 'done') return 'accepted'
  if (task.status === 'pending' || !task.conversationId) return 'not-started'
  return openQuestion(call) ? 'asking' : null
}

// What the service reads to take the call's next step.
// task: null once deleted. starting: a start of the call runs in this process now.
// chat: the task's conversation, once it has one. working: starting, or on a turn not over.
// waitsOnOwner: an approval or a tool question is left for the user. planWaiting: one of them is a
// plan. planMode: its mode is plan. stepSent: the call's current step is in the chat. ended: the
// latest turn after that step, ended.
export type TaskCallFacts = {
  task: { status: TaskStatus; conversationId: string | null } | null
  starting: boolean
  chat: {
    working: boolean; waitsOnOwner: boolean; planWaiting: boolean; planMode: boolean; stepSent: boolean
    ended: { id: string; state: string; error: string | null } | null
  } | null
}
export type TaskCallStep =
  | { kind: 'none' }
  | { kind: 'start' }
  | { kind: 'requeue' }
  | { kind: 'state'; state: 'running' | 'awaiting' | 'done' | 'cancelled' }
  | { kind: 'send-answer' }
  | { kind: 'run-plan'; turn: string; again?: true }
  | { kind: 'submit'; turn: string }
  | { kind: 'hand-back' }
  | { kind: 'failed'; error: string; turn?: string }

// The call's next step from where its task and the task's conversation stand. A turn's end goes to
// review once, by its id: whoever ended it (the caller's step, an answer, the user in the task's
// chat), so the task handed in by hand comes back too.
export function taskCallStep(call: Pick<TaskCall, 'id' | 'state' | 'attempt' | 'questions' | 'step' | 'handledTurn' | 'plan' | 'planning' | 'planRetried' | 'conversationId'>, facts: TaskCallFacts): TaskCallStep {
  const { task, chat } = facts
  if (call.state === 'cancelled' || call.state === 'done') return { kind: 'none' }
  if (!task) return call.state === 'failed' ? { kind: 'none' } : { kind: 'failed', error: TASK_CALL_GONE }
  if (task.status === 'abandoned') return { kind: 'state', state: 'cancelled' }
  if (task.status === 'done') return { kind: 'state', state: 'done' }
  if (task.status === 'review') return call.state === 'review' ? { kind: 'none' } : { kind: 'hand-back' }
  if (task.status === 'pending') {
    if (call.state === 'queued') return facts.starting ? { kind: 'none' } : { kind: 'start' }
    if (facts.starting) return { kind: 'none' }
    if (call.state === 'starting' && !task.conversationId) return { kind: 'requeue' }
    return call.state === 'failed' ? { kind: 'none' } : { kind: 'failed', error: TASK_CALL_RESET }
  }
  // Running: its agent at work, or between turns.
  if (!chat || facts.starting) return { kind: 'none' }
  if (chat.waitsOnOwner) return chat.planWaiting && call.planning ? { kind: 'none' } : reflect(call, 'awaiting')
  if (openQuestion(call)) return reflect(call, 'awaiting')
  if (chat.working) return reflect(call, 'running')
  const answer = answerToSend(call)
  if (answer && call.step !== answerRef(call.id, call.attempt, answer.number)) return { kind: 'send-answer' }
  if (!chat.stepSent) return call.state === 'failed' ? { kind: 'none' } : { kind: 'failed', error: TASK_CALL_NOT_SENT }
  const ended = chat.ended
  if (!ended || ended.id === call.handledTurn) return { kind: 'none' }
  if (ended.state !== 'completed') return { kind: 'failed', error: ended.error ?? TURN_ENDED[ended.state] ?? ended.state, turn: ended.id }
  if (call.planning && chat.planMode) return { kind: 'run-plan', turn: ended.id }
  // Carried out, yet its agent still plans (Codex kept in its own plan mode): a turn that could
  // change nothing is not handed in. Switched out once more, then failed with why.
  if (call.plan && chat.planMode) return call.planRetried ? { kind: 'failed', error: TASK_CALL_STILL_PLANNING, turn: ended.id } : { kind: 'run-plan', turn: ended.id, again: true }
  return { kind: 'submit', turn: ended.id }
}
const reflect = (call: Pick<TaskCall, 'state'>, state: 'running' | 'awaiting'): TaskCallStep => call.state === state ? { kind: 'none' } : { kind: 'state', state }
const TURN_ENDED: Record<string, string> = { interrupted: '这一轮被中断了', failed: '这一轮出错结束了', cancelled: '这一轮被停止了' }
export const TASK_CALL_GONE = '任务已被删除'
export const TASK_CALL_RESET = '任务回到了未开始（被重做或改动），交给用户处理'
export const TASK_CALL_STILL_PLANNING = '切换到执行后，智能体仍停在规划模式，什么也没改；没有交去验收。请在任务的会话里切换模式，再让它按计划执行'
export const TASK_CALL_NOT_SENT = '任务的指令没有送达（Antumi 中途重启了），请用 antumi_task_message 让它接着做'

// The message an answer to the call's nth question goes to the task's conversation as.
export function answerRef(callId: string, attempt: number, number: number): string {
  return `task-reply:${callId}#${attempt}.${number}`
}

// What the task's agent is told the caller or the user adds: a follow-up, or the user sending the
// result back at review.
export function taskFollowUpMessage(text: string, by: 'caller' | 'user'): string {
  return by === 'user'
    ? ['用户验收时打回了这个任务，意见如下：', '', text.trim(), '', '按这个意见修改。做完后运行相关检查和测试，在最后一条回复里总结改了什么、怎么验证的。'].join('\n')
    : ['派出这个任务的会话补充了要求：', '', text.trim(), '', '按这个补充接着做。做完后运行相关检查和测试，在最后一条回复里总结做了什么、怎么验证的。'].join('\n')
}

// What the task's repos held when it was handed back, as the caller reads it after the summary.
export function taskOutcomeText(outcomes: readonly TaskCallOutcome[]): string {
  if (!outcomes.length) return '（任务没有可读的分支。）'
  return outcomes.map(({ path, branch, outcome }) => {
    const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
    const parts = [`${name}：分支 \`${branch}\``]
    if (outcome.commits !== null) parts.push(`${outcome.commits} 个提交`)
    if (outcome.changes !== null) parts.push(`${outcome.changes} 个未提交文件`)
    if (outcome.commits === 0 && outcome.changes === 0) parts.push('没有改动')
    if (outcome.branch !== null && outcome.branch !== branch) parts.push(`当前在分支 \`${outcome.branch}\``)
    if (outcome.error) parts.push(`读取 git 状态出错：${outcome.error}`)
    return `（${parts.join('，')}）`
  }).join('\n')
}
