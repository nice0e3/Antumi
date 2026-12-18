import { describe, expect, it } from 'vitest'
import { CallerQuestion } from './caller-question'
import { Task } from './task'
import { MOBILE_METHODS, MOBILE_NOTIFICATIONS } from './mobile-access'
import { CORE_FEATURES, isRpcMethod, rpcSchemas } from './rpc'
import { answerRef, checkTaskDispatch, checkTaskMessage, MAX_OPEN_HANDED_OUT, MAX_TASK_CALL_SEND_BACKS, sendBackOf, TASK_CALL_GONE, TASK_CALL_NOT_SENT, TASK_CALL_RESET, TASK_CALL_STILL_PLANNING, TaskCall, taskCallOpen, taskCallsToReview, taskCallsWaitingOnUser, taskCallStep, taskFollowUpMessage, taskOutcomeText, withSendBack, type TaskCallFacts } from './task-call'

const ID = '22222222-2222-4222-8222-222222222222'
const call = (over: Partial<TaskCall> = {}): TaskCall => TaskCall.parse({
  id: ID, parentId: '11111111-1111-4111-8111-111111111111', taskId: 'task-1', ref: 'r1', title: '修登录', brief: '修好登录，测试通过',
  profileId: null, name: 'Claude Code', agent: 'claude', plan: false, planning: false, permissionMode: 'acceptEdits', allowBypass: false,
  state: 'running', step: 'task-call:x', createdAt: 1, updatedAt: 1, ...over
})
const question = (over: Partial<CallerQuestion> = {}) => CallerQuestion.parse({ id: crypto.randomUUID(), text: '用哪个库？', askedAt: 1, ...over })
const chat = (over: Partial<NonNullable<TaskCallFacts['chat']>> = {}): NonNullable<TaskCallFacts['chat']> => ({
  working: false, waitsOnOwner: false, planWaiting: false, planMode: false, stepSent: true, ended: null, ...over
})
const facts = (over: Partial<TaskCallFacts> = {}): TaskCallFacts => ({ task: { status: 'running', conversationId: 'c1' }, starting: false, chat: chat(), ...over })
const ended = (state = 'completed', id = 'turn:1', error: string | null = null) => ({ id, state, error })

describe('a task a conversation handed out', () => {
  it('is open until it comes back, fails or is given up', () => {
    expect(['queued', 'starting', 'running', 'awaiting'].every((state) => taskCallOpen({ state: TaskCall.shape.state.parse(state) }))).toBe(true)
    expect(['review', 'done', 'failed', 'cancelled'].some((state) => taskCallOpen({ state: TaskCall.shape.state.parse(state) }))).toBe(false)
  })

  it.each([
    ['a caller that only reads', { callerReadOnly: true, open: 0, plan: false, agentPlans: true }, 'read-only'],
    ['a caller with ten open', { callerReadOnly: false, open: MAX_OPEN_HANDED_OUT, plan: false, agentPlans: true }, 'limit'],
    ['a plan from an agent with no plan mode', { callerReadOnly: false, open: 0, plan: true, agentPlans: false }, 'no-plan-mode'],
    ['a plan from one with a plan mode', { callerReadOnly: false, open: 9, plan: true, agentPlans: true }, null],
    ['straight work from one without', { callerReadOnly: false, open: 0, plan: false, agentPlans: false }, null]
  ] as const)('may be handed out by %s: %s', (_case, input, blocker) => {
    expect(checkTaskDispatch(input)).toBe(blocker)
  })

  it.each([
    ['a deleted task', call(), null, 'gone'],
    ['a cancelled one', call(), { status: 'abandoned', conversationId: 'c1' }, 'cancelled'],
    ['an accepted one', call(), { status: 'done', conversationId: 'c1' }, 'accepted'],
    ['one not started', call({ state: 'queued' }), { status: 'pending', conversationId: null }, 'not-started'],
    ['one waiting on the caller\'s answer', call({ state: 'awaiting', questions: [question()] }), { status: 'running', conversationId: 'c1' }, 'asking'],
    ['one at work', call(), { status: 'running', conversationId: 'c1' }, null],
    ['one handed back', call({ state: 'review' }), { status: 'review', conversationId: 'c1' }, null]
  ] as const)('takes a follow-up as %s: %s', (_case, work, task, blocker) => {
    expect(checkTaskMessage(work, task)).toBe(blocker)
  })

  it.each<[string, TaskCall, TaskCallFacts, ReturnType<typeof taskCallStep>]>([
    ['queued, it starts', call({ state: 'queued', step: null }), facts({ task: { status: 'pending', conversationId: null }, chat: null }), { kind: 'start' }],
    ['queued while starting, it waits', call({ state: 'queued' }), facts({ task: { status: 'pending', conversationId: null }, starting: true }), { kind: 'none' }],
    ['a start cut short by a restart goes back to the queue', call({ state: 'starting' }), facts({ task: { status: 'pending', conversationId: null }, chat: null }), { kind: 'requeue' }],
    ['a task put back to pending by hand is the user\'s', call(), facts({ task: { status: 'pending', conversationId: 'c1' } }), { kind: 'failed', error: TASK_CALL_RESET }],
    ['a deleted task fails it', call(), facts({ task: null }), { kind: 'failed', error: TASK_CALL_GONE }],
    ['a cancelled task cancels it', call(), facts({ task: { status: 'abandoned', conversationId: 'c1' } }), { kind: 'state', state: 'cancelled' }],
    ['an accepted task is done', call({ state: 'review' }), facts({ task: { status: 'done', conversationId: 'c1' } }), { kind: 'state', state: 'done' }],
    ['a task under review comes back', call(), facts({ task: { status: 'review', conversationId: 'c1' } }), { kind: 'hand-back' }],
    ['one back already stays', call({ state: 'review' }), facts({ task: { status: 'review', conversationId: 'c1' } }), { kind: 'none' }],
    ['an approval waits on the user', call(), facts({ chat: chat({ working: true, waitsOnOwner: true }) }), { kind: 'state', state: 'awaiting' }],
    ['a plan waiting while it plans is carried out elsewhere', call({ planning: true }), facts({ chat: chat({ waitsOnOwner: true, planWaiting: true, planMode: true }) }), { kind: 'none' }],
    ['a plan waiting once it planned is the user\'s', call(), facts({ chat: chat({ waitsOnOwner: true, planWaiting: true }) }), { kind: 'state', state: 'awaiting' }],
    ['a question waits on the caller', call({ questions: [question()] }), facts({ chat: chat({ ended: ended() }) }), { kind: 'state', state: 'awaiting' }],
    ['at work it runs', call({ state: 'awaiting' }), facts({ chat: chat({ working: true }) }), { kind: 'state', state: 'running' }],
    ['answered, the answer goes', call({ state: 'awaiting', questions: [question({ answer: 'zod', answeredBy: 'caller' })] }), facts({ chat: chat({ ended: ended() }) }), { kind: 'send-answer' }],
    ['the answer sent, its turn is what counts', call({ questions: [question({ answer: 'zod', answeredBy: 'caller' })], step: answerRef(ID, 0, 1) }), facts({ chat: chat({ ended: ended('completed', 'turn:2') }) }), { kind: 'submit', turn: 'turn:2' }],
    ['a step that never went fails it', call(), facts({ chat: chat({ stepSent: false }) }), { kind: 'failed', error: TASK_CALL_NOT_SENT }],
    ['no turn over yet, it waits', call(), facts(), { kind: 'none' }],
    ['a turn acted on is not again', call({ handledTurn: 'turn:1' }), facts({ chat: chat({ ended: ended() }) }), { kind: 'none' }],
    ['a turn that failed fails it', call(), facts({ chat: chat({ ended: ended('failed', 'turn:1', 'boom') }) }), { kind: 'failed', error: 'boom', turn: 'turn:1' }],
    ['a turn interrupted says so', call(), facts({ chat: chat({ ended: ended('interrupted') }) }), { kind: 'failed', error: '这一轮被中断了', turn: 'turn:1' }],
    ['planning ended without a plan to approve, it goes on to carry it out', call({ planning: true }), facts({ chat: chat({ planMode: true, ended: ended() }) }), { kind: 'run-plan', turn: 'turn:1' }],
    ['a turn done hands it in', call(), facts({ chat: chat({ ended: ended() }) }), { kind: 'submit', turn: 'turn:1' }],
    ['carried out yet still planning, it is switched out once more', call({ plan: true }), facts({ chat: chat({ planMode: true, ended: ended() }) }), { kind: 'run-plan', turn: 'turn:1', again: true }],
    ['still planning after that, it fails rather than hand in nothing', call({ plan: true, planRetried: true }), facts({ chat: chat({ planMode: true, ended: ended('completed', 'turn:2') }) }), { kind: 'failed', error: TASK_CALL_STILL_PLANNING, turn: 'turn:2' }],
    ['carried out and out of plan mode, it is handed in', call({ plan: true }), facts({ chat: chat({ ended: ended() }) }), { kind: 'submit', turn: 'turn:1' }],
    ['the user going on after it failed hands it in too', call({ state: 'failed', handledTurn: 'turn:1' }), facts({ chat: chat({ ended: ended('completed', 'turn:2') }) }), { kind: 'submit', turn: 'turn:2' }],
    ['given up, nothing more', call({ state: 'cancelled' }), facts({ task: { status: 'running', conversationId: 'c1' } }), { kind: 'none' }]
  ])('steps: %s', (_case, work, input, step) => {
    expect(taskCallStep(work, input)).toEqual(step)
  })

  it.each([
    ['queued', { kind: 'failed', error: TASK_CALL_GONE }],
    ['starting', { kind: 'failed', error: TASK_CALL_GONE }],
    ['running', { kind: 'failed', error: TASK_CALL_GONE }],
    ['awaiting', { kind: 'failed', error: TASK_CALL_GONE }],
    ['review', { kind: 'failed', error: TASK_CALL_GONE }],
    ['failed', { kind: 'none' }],
    ['done', { kind: 'none' }],
    ['cancelled', { kind: 'none' }]
  ] as const)('a deleted task turns %s into a single failure and stops once failed or ended', (state, step) => {
    expect(taskCallStep(call({ state }), facts({ task: null, chat: null }))).toEqual(step)
  })

  it('tells its agent who adds what', () => {
    expect(taskFollowUpMessage(' 也改注册页 ', 'caller')).toContain('派出这个任务的会话补充了要求：\n\n也改注册页')
    expect(taskFollowUpMessage('按钮颜色不对', 'user')).toContain('用户验收时打回了这个任务')
  })

  it('says what each repo holds when it comes back', () => {
    const outcome = { branch: 'antumi/fix-login', head: 'abc', commits: 2, changes: 1, error: null }
    expect(taskOutcomeText([{ path: '/work/app', branch: 'antumi/fix-login', base: 'def', outcome }])).toBe('（app：分支 `antumi/fix-login`，2 个提交，1 个未提交文件）')
    expect(taskOutcomeText([{ path: '/work/app', branch: 'b', base: null, outcome: { ...outcome, branch: 'main', commits: 0, changes: 0 } }])).toBe('（app：分支 `b`，0 个提交，0 个未提交文件，没有改动，当前在分支 `main`）')
    expect(taskOutcomeText([])).toBe('（任务没有可读的分支。）')
  })

  it.each([
    ['one waiting on an approval of its own', call({ state: 'awaiting', conversationId: '33333333-3333-4333-8333-333333333333' }), true],
    ['one waiting on the caller\'s answer', call({ state: 'awaiting', conversationId: '33333333-3333-4333-8333-333333333333', questions: [question()] }), false],
    ['one awaiting with no conversation yet', call({ state: 'awaiting' }), false],
    ['one at work', call({ conversationId: '33333333-3333-4333-8333-333333333333' }), false],
    ['one back for review', call({ state: 'review', conversationId: '33333333-3333-4333-8333-333333333333' }), false]
  ])('waits on the user above the caller\'s composer: %s', (_name, each, waits) => {
    expect(taskCallsWaitingOnUser([each]).length > 0).toBe(waits)
  })

  it('comes back for acceptance while its task is under review, oldest first, by the task\'s own rules', () => {
    const task = (status: Task['status']) => Task.parse({ id: 'task-1', title: '修登录', details: '', status, repos: [], dependsOn: [], agent: 'claude', createdAt: 0, updatedAt: 0 })
    const later = call({ id: '44444444-4444-4444-8444-444444444444', taskId: 'task-2', state: 'review', updatedAt: 9 })
    expect(taskCallsToReview([later, call({ state: 'review' })], { 'task-1': task('review'), 'task-2': { ...task('review'), id: 'task-2' } }).map((each) => [each.call.taskId, each.acceptable]))
      .toEqual([['task-1', true], ['task-2', true]])
    // Sent back or accepted on the board meanwhile, it no longer waits here.
    expect(taskCallsToReview([call({ state: 'review' })], { 'task-1': task('running') })).toEqual([])
    expect(taskCallsToReview([call({ state: 'review' })], {})).toEqual([])
    expect(taskCallsToReview([call()], { 'task-1': task('review') })).toEqual([])
  })

  it('keeps what the user said sending it back, for the go it starts, the oldest giving way', () => {
    const sentBack = withSendBack(call({ state: 'review' }), ' 再加一个 sub ', 5)
    expect(sentBack).toEqual([{ text: '再加一个 sub', at: 5, attempt: 1 }])
    expect(sendBackOf(call({ attempt: 1, sentBack }))?.text).toBe('再加一个 sub')
    expect(sendBackOf(call({ attempt: 2, sentBack }))).toBeNull()
    expect(sendBackOf(call())).toBeNull()
    let many = call()
    for (let n = 0; n <= MAX_TASK_CALL_SEND_BACKS; n++) many = call({ attempt: n + 1, sentBack: withSendBack({ ...many, attempt: n }, `第 ${n} 次`, n) })
    expect(many.sentBack).toHaveLength(MAX_TASK_CALL_SEND_BACKS)
    expect(sendBackOf(many)?.text).toBe(`第 ${MAX_TASK_CALL_SEND_BACKS} 次`)
    // An older call reads without it.
    expect(call().sentBack).toBeUndefined()
  })

  it('is a feature of its own, on phones only to see and to send back (agent-mobile)', () => {
    expect(CORE_FEATURES).toContain('task-calls')
    expect(CORE_FEATURES).toContain('agent-work-tools')
    const methods = Object.keys(rpcSchemas).filter((method) => method.startsWith('taskCalls.'))
    expect(methods.sort()).toEqual(['taskCalls.cancel', 'taskCalls.dispatch', 'taskCalls.list', 'taskCalls.message', 'taskCalls.ofConversation'])
    for (const method of methods) {
      expect(isRpcMethod(method), method).toBe(true)
      expect(Object.hasOwn(MOBILE_METHODS, method), method).toBe(method === 'taskCalls.list' || method === 'taskCalls.message')
    }
    expect(MOBILE_NOTIFICATIONS.has('taskCalls.changed')).toBe(true)
  })
})
