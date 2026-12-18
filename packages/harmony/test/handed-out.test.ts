import { beforeAll, describe, expect, it } from 'vitest'
import {
  AgentCall as ProtocolAgentCall, AgentProfile as ProtocolProfile, CallerQuestion as ProtocolQuestion, Conversation as ProtocolConversation,
  TaskCall as ProtocolTaskCall, agentQuestionCallIds as protocolQuestionIds, agentResultCallIds as protocolResultIds,
  deliveredQuestions as protocolQuestions, deliveredResults as protocolResults, openQuestion as protocolOpenQuestion,
  taskCallsToReview as protocolToReview, taskCallsWaitingOnUser as protocolWaitingOnUser, type ChatItem as ProtocolItem, type Task as ProtocolTask
} from '@antumi/protocol'
import {
  LiveList, askedIn, delegationOrder, delegationSummary, delegationsOffered, openCallerQuestions, openQuestion, parseAgentCall, parseTaskCall,
  resultSummary, taskCallsToReview, taskCallsWaitingOnUser, waitersOf, type AgentCall, type TaskCall
} from '../entry/src/main/ets/model/handed-out'
import { agentQuestionCallIds, agentResultCallIds, deliveredQuestions, deliveredResults } from '../entry/src/main/ets/model/delegation-delivery'
import { parseChatItem, type ChatItem } from '../entry/src/main/ets/model/chat'
import { parseConversation, type Conversation } from '../entry/src/main/ets/model/conversation'
import { parseTask, type Task } from '../entry/src/main/ets/model/task'
import { useResourceWords } from './words'

// What a conversation handed out, as the Android app's handed-out.test.ts states it; the rules
// ported from protocol are checked against protocol itself.

beforeAll(() => useResourceWords())

const CALLER = '11111111-1111-4111-8111-111111111111'
const MEMBER_CHAT = '22222222-2222-4222-8222-222222222222'
const TASK_CHAT = '33333333-3333-4333-8333-333333333333'
const CALL = '44444444-4444-4444-8444-444444444444'
const TASK_CALL = '55555555-5555-4555-8555-555555555555'
const PROFILE = '66666666-6666-4666-8666-666666666666'

const profile = ProtocolProfile.parse({ id: PROFILE, name: '审查员', agent: 'codex', archivedAt: null, createdAt: 1, updatedAt: 1 })
const request = { requestId: 'r', tool: 'Bash', title: 'rm', decisions: ['allow', 'deny'], open: 1 }
const rawChat = (id: string, fields: Record<string, unknown> = {}) => ProtocolConversation.parse({
  id, title: `会话 ${id.slice(0, 2)}`, titleLocked: false, agent: 'claude', workspacePath: '/p', projectPaths: ['/p'], managedWorkspace: false, sessionId: 's',
  chat: { turn: 'idle' }, createdAt: 1, updatedAt: 1, ...fields
})
const chat = (id: string, fields: Record<string, unknown> = {}): Conversation => parseConversation(JSON.parse(JSON.stringify(rawChat(id, fields))))!
const waiting = (id: string, fields: Record<string, unknown> = {}) => chat(id, { chat: { turn: 'awaiting', request: { kind: 'approval', ...request } }, ...fields })
const question = (fields: Record<string, unknown> = {}) => ProtocolQuestion.parse({ id: crypto.randomUUID(), text: '用哪个库？', options: ['zod', 'yup'], askedAt: 1, ...fields })
const rawMember = (fields: Record<string, unknown> = {}) => ProtocolAgentCall.parse({
  id: CALL, parentId: CALLER, conversationId: MEMBER_CHAT, profile, instruction: '审查', permissionMode: 'readOnly', readOnly: true,
  state: 'running', result: null, error: null, delivered: false, createdAt: 1, updatedAt: 1, ...fields
})
const rawTask = (fields: Record<string, unknown> = {}) => ProtocolTaskCall.parse({
  id: TASK_CALL, parentId: CALLER, taskId: 't1', ref: 'r', title: '修登录', brief: '修好', profileId: null, name: '开发', agent: 'claude',
  plan: false, planning: false, permissionMode: 'acceptEdits', allowBypass: false, conversationId: TASK_CHAT, state: 'running', createdAt: 1, updatedAt: 1, ...fields
})
const wire = <T>(value: T) => JSON.parse(JSON.stringify(value))
const member = (fields: Record<string, unknown> = {}): AgentCall => parseAgentCall(wire(rawMember(fields)))!
const task = (fields: Record<string, unknown> = {}): TaskCall => parseTaskCall(wire(rawTask(fields)))!
const rawAsked = (ids: string, line: unknown): ProtocolItem => ({ kind: 'user', id: `u:agent-question:${ids}`, stageId: 's', at: 1, revision: 0, text: `委派成员的提问：\n${JSON.stringify(line)}\n请回答`, images: [] })
const item = (raw: ProtocolItem): ChatItem => parseChatItem(wire(raw))!
const asked = (ids: string, line: unknown): ChatItem => item(rawAsked(ids, line))
const map = (record: Record<string, Conversation>) => new Map(Object.entries(record))

describe('reading delegations from the wire', () => {
  it('reads a member and a handed-out task as core sends them, and drops what is not one', () => {
    expect(member({ state: 'queued', waiting: 'writer' })).toMatchObject({ id: CALL, parentId: CALLER, conversationId: MEMBER_CHAT, state: 'queued', waiting: 'writer', profile: { name: '审查员', agent: 'codex' } })
    expect(task({ state: 'review', result: '改好了' })).toMatchObject({ id: TASK_CALL, taskId: 't1', conversationId: TASK_CHAT, state: 'review', result: '改好了' })
    expect(parseAgentCall({ id: CALL })).toBeNull()
    expect(parseTaskCall('nope')).toBeNull()
  })
})

describe('openQuestion and taskCallsWaitingOnUser, as protocol', () => {
  const cases = [
    rawMember(), rawMember({ state: 'awaiting', questions: [question()] }), rawMember({ state: 'cancelled', questions: [question()] }),
    rawMember({ questions: [question({ answer: 'zod', answeredAt: 2 })] }), rawMember({ attempt: 1, questions: [question({ attempt: 0 })] }),
    rawMember({ questions: [question({ answer: 'zod', answeredAt: 2 }), question({ text: '下一个' })] })
  ]
  it.each(cases.map((each, index) => [index, each] as const))('agrees on case %i', (_index, raw) => {
    const read = parseAgentCall(wire(raw))!
    expect(openQuestion(read.state, read.attempt, read.questions)?.id ?? null).toBe(protocolOpenQuestion(raw)?.question.id ?? null)
  })

  it('picks the tasks waiting on the user, not on the caller\'s answer', () => {
    const raws = [rawTask({ state: 'awaiting' }), rawTask({ id: crypto.randomUUID(), state: 'awaiting', questions: [question()] }), rawTask({ id: crypto.randomUUID(), state: 'awaiting', conversationId: null }), rawTask({ id: crypto.randomUUID() })]
    expect(taskCallsWaitingOnUser(raws.map((raw) => parseTaskCall(wire(raw))!)).map((each) => each.id)).toEqual(protocolWaitingOnUser(raws).map((each) => each.id))
  })
})

describe('taskCallsToReview', () => {
  const rawTaskOf = (status: ProtocolTask['status']): ProtocolTask => ({
    id: 't1', title: '修登录', details: '', status, repos: [{ path: '/p', worktreePath: null, branch: null, startRef: null, start: null }], dependsOn: [],
    agent: 'claude', slug: null, derivedFrom: null, abandonReason: null, attempts: [], source: null, sourceSnapshot: null, images: [], awaitingInput: false,
    conversationId: TASK_CHAT, plan: null, launch: {}, createdAt: 0, updatedAt: 0
  })
  it.each(['review', 'running', 'done'] as const)('agrees with protocol on a task %s', (status) => {
    const raws = [rawTask({ state: 'review', updatedAt: 5 }), rawTask({ id: crypto.randomUUID(), state: 'running' })]
    const tasks = new Map<string, Task>([['t1', parseTask(wire(rawTaskOf(status)))!]])
    expect(taskCallsToReview(raws.map((raw) => parseTaskCall(wire(raw))!), tasks).map((each) => [each.call.id, each.acceptable]))
      .toEqual(protocolToReview(raws, { t1: rawTaskOf(status) }).map((each) => [each.call.id, each.acceptable]))
  })

  it('sums a result up by its first line that says anything', () => {
    expect(resultSummary('\n  \n改好了登录\n细节')).toBe('改好了登录')
    expect(resultSummary(null)).toBe('')
  })
})

describe('waitersOf', () => {
  it('lists the caller\'s members and handed-out tasks waiting on the user, by their names', () => {
    const conversations = map({
      [MEMBER_CHAT]: waiting(MEMBER_CHAT, { parentConversationId: CALLER, updatedAt: 5 }),
      [TASK_CHAT]: waiting(TASK_CHAT, { taskId: 't1', updatedAt: 2 })
    })
    expect(waitersOf(CALLER, conversations, [member({ state: 'awaiting' })], [task({ state: 'awaiting' })]).map((each) => [each.conversation.id, each.name]))
      .toEqual([[TASK_CHAT, '开发'], [MEMBER_CHAT, '审查员']])
  })

  it.each([
    ['a member of another conversation', { [MEMBER_CHAT]: waiting(MEMBER_CHAT, { parentConversationId: TASK_CALL }) }, []],
    ['a member at work', { [MEMBER_CHAT]: chat(MEMBER_CHAT, { parentConversationId: CALLER }) }, []],
    ['an archived member', { [MEMBER_CHAT]: waiting(MEMBER_CHAT, { parentConversationId: CALLER, archivedAt: 3 }) }, []],
    ['a task waiting on the caller\'s own answer', { [TASK_CHAT]: waiting(TASK_CHAT) }, [{ state: 'awaiting', questions: [question()] }]],
    ['a task whose chat the phone has not got', {}, [{ state: 'awaiting' }]]
  ])('leaves out %s', (_name, conversations, tasks) => {
    expect(waitersOf(CALLER, map(conversations), [], tasks.map((fields) => task(fields)))).toEqual([])
  })
})

describe('askedIn', () => {
  const open = question()
  const line = { kind: 'agent-question', callId: CALL, name: '审查员', questionId: open.id, number: 1, question: '用哪个库？', options: ['zod', 'yup'] }

  it('reads who asked what from the message, open while it is the question still waiting', () => {
    expect(askedIn(asked(`${CALL}#1`, line), [member({ questions: [open] })], [])).toEqual([
      { callId: CALL, parentId: CALLER, name: '审查员', agent: 'codex', text: '用哪个库？', options: ['zod', 'yup'], openId: open.id }
    ])
  })

  it.each([
    ['answered since', [{ questions: [{ ...open, answer: 'zod', answeredBy: 'caller', answeredAt: 2 }] }]],
    ['the call ended', [{ state: 'cancelled', questions: [open] }]],
    ['a later question open instead', [{ questions: [{ ...open, answer: 'zod', answeredAt: 2 }, question({ text: '下一个' })] }]],
    ['the call not known to the phone', []]
  ])('is no longer open where %s', (_name, calls) => {
    expect(askedIn(asked(`${CALL}#1`, line), calls.map((fields) => member(fields)), [])[0]?.openId).toBe('')
  })

  it('reads a handed-out task\'s question the same way, and several in one message', () => {
    const taskQuestion = question({ text: '分支名？', options: [] })
    const both = [line, { ...line, callId: TASK_CALL, name: '开发', questionId: taskQuestion.id, question: '分支名？', options: [] }]
    expect(askedIn(asked(`${CALL}#1,${TASK_CALL}#1`, both), [], [task({ state: 'awaiting', questions: [taskQuestion] })]).map((each) => [each.name, each.agent, each.openId !== '']))
      .toEqual([['审查员', '', false], ['开发', 'claude', true]])
  })

  it('reads nothing from a message that is not a question', () => {
    expect(askedIn(item({ kind: 'user', id: 'u:1', stageId: 's', at: 1, revision: 0, text: 'hi', images: [] }), [], [])).toEqual([])
  })
})

describe('openCallerQuestions', () => {
  const asking = (id: string, at: number) => question({ id, askedAt: at, attempt: 0 })

  it('lists what members and tasks wait on the user to answer, oldest first, by their names', () => {
    const later = crypto.randomUUID()
    const earlier = crypto.randomUUID()
    const docked = openCallerQuestions([member({ state: 'awaiting', questions: [asking(later, 9)] })], [task({ state: 'awaiting', questions: [asking(earlier, 3)] })])
    expect(docked.map((each) => [each.name, each.openId, each.parentId, each.text, each.options]))
      .toEqual([['开发', earlier, CALLER, '用哪个库？', ['zod', 'yup']], ['审查员', later, CALLER, '用哪个库？', ['zod', 'yup']]])
  })

  it('leaves out one answered, one whose work ended, and work that asked nothing', () => {
    expect(openCallerQuestions([member({ state: 'awaiting', questions: [question({ answer: '用 zod', answeredBy: 'user', attempt: 0 })] })], [])).toEqual([])
    expect(openCallerQuestions([member({ state: 'completed', questions: [question({ attempt: 0 })] })], [])).toEqual([])
    expect(openCallerQuestions([member()], [task()])).toEqual([])
  })
})

describe('the 委派 page', () => {
  it('is offered on a conversation of the user\'s own that handed work out, where the computer shows it', () => {
    const own = chat(CALLER)
    expect(delegationsOffered(own, true, [member()])).toBe(true)
    expect(delegationsOffered(chat(CALLER, { delegation: { open: 1, awaiting: 0, writing: false } }), true, [])).toBe(true)
    expect(delegationsOffered(own, true, [])).toBe(false)
    expect(delegationsOffered(own, false, [member()])).toBe(false)
    for (const fields of [{ parentConversationId: MEMBER_CHAT }, { discussionId: TASK_CHAT }, { squadRunId: TASK_CHAT }, { helperOf: MEMBER_CHAT }, { routineId: TASK_CHAT }]) {
      expect(delegationsOffered(chat(CALLER, fields), true, [member()])).toBe(false)
    }
  })

  it('lists the latest first and says what each did', () => {
    const second = member({ id: crypto.randomUUID(), createdAt: 5 })
    expect(delegationOrder([member(), second]).map((each) => each.id)).toEqual([second.id, CALL])
    expect([delegationSummary(member()), delegationSummary(member({ result: '没问题' })), delegationSummary(member({ result: '半截', error: '超时' }))]).toEqual(['审查', '没问题', '超时'])
  })
})

describe('LiveList', () => {
  const at = (id: string, state: string) => ({ id, state })

  it('holds changes until the list arrives, and lets those told meanwhile win over it', () => {
    const list = new LiveList<{ id: string; state: string }>()
    expect(list.changed(at('a', 'running'))).toBeNull()
    expect(list.arrived([at('a', 'queued'), at('b', 'queued')])).toEqual([at('a', 'running'), at('b', 'queued')])
    expect(list.changed(at('c', 'starting'))).toEqual([at('a', 'running'), at('b', 'queued'), at('c', 'starting')])
  })
})

describe('the messages core hands a caller, as protocol reads them', () => {
  const result = { callId: CALL, name: '审查员', state: 'completed', result: '没问题' }
  const items: ProtocolItem[] = [
    { kind: 'user', id: `u:agent-result:${CALL}`, stageId: 's', at: 1, revision: 0, text: `委派结果：\n${JSON.stringify(result)}`, images: [] },
    { kind: 'user', id: `u:agent-result:${CALL}#2,${TASK_CALL}`, stageId: 's', at: 1, revision: 0, text: `note\n${JSON.stringify([result, { ...result, callId: TASK_CALL, state: 'review', result: null }])}`, images: [] },
    { kind: 'user', id: `u:agent-question:${CALL}#1`, stageId: 's', at: 1, revision: 0, text: `问：\n${JSON.stringify({ kind: 'agent-question', callId: CALL, name: '审查员', questionId: 'q', number: 1, question: '?', options: [] })}`, images: [] },
    { kind: 'user', id: 'u:plain', stageId: 's', at: 1, revision: 0, text: '{"not":"it"}\n[1,2]', images: [] },
    { kind: 'user', id: `u:agent-question:${CALL}`, stageId: 's', at: 1, revision: 0, text: '', images: [] }
  ]
  it.each(items.map((each) => [each.id, each] as const))('reads %s alike', (_id, raw) => {
    const read = item(raw)
    expect(agentResultCallIds(read)).toEqual(protocolResultIds(raw))
    expect(agentQuestionCallIds(read)).toEqual(protocolQuestionIds(raw))
    const text = raw.kind === 'user' ? raw.text : ''
    expect(deliveredResults(text).map((each) => ({ ...each, result: each.result ?? undefined, error: each.error ?? undefined })))
      .toEqual(protocolResults(text).map((each) => ({ ...each, result: each.result ?? undefined, error: each.error ?? undefined })))
    expect(deliveredQuestions(text)).toEqual(protocolQuestions(text).map(({ kind: _kind, ...each }) => each))
  })
})
