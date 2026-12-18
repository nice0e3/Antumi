import { describe, expect, it } from 'vitest'
import { AgentCall, AgentProfile, CallerQuestion, Conversation, TaskCall, type ChatItem } from '@antumi/protocol'
import { askedIn, homeOf, listedAgents, nextReviewId, openCallerQuestions, waitersOf } from './handed-out'

const CALLER = '11111111-1111-4111-8111-111111111111'
const MEMBER_CHAT = '22222222-2222-4222-8222-222222222222'
const TASK_CHAT = '33333333-3333-4333-8333-333333333333'
const CALL = '44444444-4444-4444-8444-444444444444'
const TASK_CALL = '55555555-5555-4555-8555-555555555555'
const PROFILE = '66666666-6666-4666-8666-666666666666'

const profile = AgentProfile.parse({ id: PROFILE, name: '审查员', agent: 'codex', archivedAt: null, createdAt: 1, updatedAt: 1 })
const request = { requestId: 'r', tool: 'Bash', title: 'rm', decisions: ['allow', 'deny'], open: 1 }
const chat = (id: string, fields: Record<string, unknown> = {}) => Conversation.parse({
  id, title: `会话 ${id.slice(0, 2)}`, titleLocked: false, agent: 'claude', workspacePath: '/p', projectPaths: ['/p'], managedWorkspace: false, sessionId: 's',
  chat: { turn: 'idle' }, createdAt: 1, updatedAt: 1, ...fields
})
const waiting = (id: string, fields: Record<string, unknown> = {}) => chat(id, { chat: { turn: 'awaiting', request: { kind: 'approval', ...request } }, ...fields })
const question = (fields: Record<string, unknown> = {}) => CallerQuestion.parse({ id: crypto.randomUUID(), text: '用哪个库？', options: ['zod', 'yup'], askedAt: 1, ...fields })
const member = (fields: Record<string, unknown> = {}) => AgentCall.parse({
  id: CALL, parentId: CALLER, conversationId: MEMBER_CHAT, profile, instruction: '审查', permissionMode: 'readOnly', readOnly: true,
  state: 'running', result: null, error: null, delivered: false, createdAt: 1, updatedAt: 1, ...fields
})
const task = (fields: Record<string, unknown> = {}) => TaskCall.parse({
  id: TASK_CALL, parentId: CALLER, taskId: 't1', ref: 'r', title: '修登录', brief: '修好', profileId: null, name: '开发', agent: 'claude',
  plan: false, planning: false, permissionMode: 'acceptEdits', allowBypass: false, conversationId: TASK_CHAT, state: 'running', createdAt: 1, updatedAt: 1, ...fields
})
const asked = (ids: string, line: unknown): ChatItem => ({ kind: 'user', id: `u:agent-question:${ids}`, stageId: 's', at: 1, revision: 0, text: `委派成员的提问：\n${JSON.stringify(line)}\n请回答`, images: [] })

describe('waitersOf', () => {
  it('lists the caller\'s members and handed-out tasks waiting on the user, by their names', () => {
    const conversations = {
      [MEMBER_CHAT]: waiting(MEMBER_CHAT, { parentConversationId: CALLER, updatedAt: 5 }),
      [TASK_CHAT]: waiting(TASK_CHAT, { taskId: 't1', updatedAt: 2 })
    }
    expect(waitersOf(CALLER, conversations, [member({ state: 'awaiting' })], [task({ state: 'awaiting' })]).map((each) => [each.conversation.id, each.name]))
      .toEqual([[TASK_CHAT, '开发'], [MEMBER_CHAT, '审查员']])
  })

  it.each([
    ['a member of another conversation', { [MEMBER_CHAT]: waiting(MEMBER_CHAT, { parentConversationId: TASK_CALL }) }, [], []],
    ['a member at work', { [MEMBER_CHAT]: chat(MEMBER_CHAT, { parentConversationId: CALLER }) }, [], []],
    ['an archived member', { [MEMBER_CHAT]: waiting(MEMBER_CHAT, { parentConversationId: CALLER, archivedAt: 3 }) }, [], []],
    ['a task waiting on the caller\'s own answer', { [TASK_CHAT]: waiting(TASK_CHAT) }, [task({ state: 'awaiting', questions: [question()] })], []],
    ['a task whose chat the phone has not got', {}, [task({ state: 'awaiting' })], []]
  ])('leaves out %s', (_name, conversations, tasks, expected) => {
    expect(waitersOf(CALLER, conversations, [], tasks)).toEqual(expected)
  })
})

describe('askedIn', () => {
  const open = question()
  const line = { kind: 'agent-question', callId: CALL, name: '审查员', questionId: open.id, number: 1, question: '用哪个库？', options: ['zod', 'yup'] }

  it('reads who asked what from the message, open while it is the question still waiting', () => {
    expect(askedIn(asked(`${CALL}#1`, line), [member({ questions: [open] })], [])).toEqual([
      { callId: CALL, parentId: CALLER, name: '审查员', agent: 'codex', text: '用哪个库？', options: ['zod', 'yup'], open: { questionId: open.id } }
    ])
  })

  it.each([
    ['answered since', [member({ questions: [{ ...open, answer: 'zod', answeredBy: 'caller', answeredAt: 2 }] })]],
    ['the call ended', [member({ state: 'cancelled', questions: [open] })]],
    ['a later question open instead', [member({ questions: [{ ...open, answer: 'zod', answeredAt: 2 }, question({ text: '下一个' })] })]],
    ['the call not known to the phone', []]
  ])('is no longer open where %s', (_name, calls) => {
    expect(askedIn(asked(`${CALL}#1`, line), calls, [])[0]?.open).toBeNull()
  })

  it('reads a handed-out task\'s question the same way, and several in one message', () => {
    const taskQuestion = question({ text: '分支名？', options: [] })
    const both = [line, { ...line, callId: TASK_CALL, name: '开发', questionId: taskQuestion.id, question: '分支名？', options: [] }]
    expect(askedIn(asked(`${CALL}#1,${TASK_CALL}#1`, both), [], [task({ state: 'awaiting', questions: [taskQuestion] })]).map((each) => [each.name, each.agent, each.open !== null]))
      .toEqual([['审查员', null, false], ['开发', 'claude', true]])
  })

  it('reads nothing from a message that is not a question', () => {
    expect(askedIn({ kind: 'user', id: 'u:1', stageId: 's', at: 1, revision: 0, text: 'hi', images: [] }, [], [])).toEqual([])
  })
})

describe('the agents a phone shows', () => {
  it('lists the user\'s own, by name, not archived nor only for chat platforms', () => {
    const named = (name: string, fields: Record<string, unknown> = {}) => AgentProfile.parse({ id: crypto.randomUUID(), name, agent: 'claude', archivedAt: null, createdAt: 1, updatedAt: 1, ...fields })
    expect(listedAgents([named('乙'), named('甲'), named('丙', { archivedAt: 2 }), named('丁', { audience: 'channels' }), named('戊', { audience: 'both' })]).map((each) => each.name))
      .toEqual(['乙', '戊', '甲'].sort((a, b) => a.localeCompare(b)))
  })

  it('finds its home where it is still its home', () => {
    const home = chat(MEMBER_CHAT, { agent: 'codex', workspaceReadOnly: false })
    const owner = { ...profile, capability: 'develop' as const, homeConversationId: MEMBER_CHAT }
    expect(homeOf(owner, { [MEMBER_CHAT]: home })?.id).toBe(MEMBER_CHAT)
    expect(homeOf(owner, { [MEMBER_CHAT]: { ...home, archivedAt: 3 } })).toBeNull()
    expect(homeOf({ ...owner, agent: 'claude' }, { [MEMBER_CHAT]: home })).toBeNull()
    expect(homeOf({ ...owner, homeConversationId: undefined }, { [MEMBER_CHAT]: home })).toBeNull()
    expect(homeOf(owner, {})).toBeNull()
  })
})

describe('openCallerQuestions', () => {
  const asking = (id: string, at: number) => question({ id, askedAt: at, attempt: 0 })

  it('lists what members and tasks wait on the user to answer, oldest first, by their names', () => {
    const later = crypto.randomUUID()
    const earlier = crypto.randomUUID()
    const docked = openCallerQuestions(
      [member({ state: 'awaiting', questions: [asking(later, 9)] })],
      [task({ state: 'awaiting', questions: [asking(earlier, 3)] })]
    )
    expect(docked.map((each) => [each.name, each.open?.questionId, each.parentId, each.text, each.options]))
      .toEqual([['开发', earlier, CALLER, '用哪个库？', ['zod', 'yup']], ['审查员', later, CALLER, '用哪个库？', ['zod', 'yup']]])
  })

  it('leaves out one answered, one whose work ended, and work that asked nothing', () => {
    expect(openCallerQuestions([member({ state: 'awaiting', questions: [question({ answer: '用 zod', answeredBy: 'user', attempt: 0 })] })], [])).toEqual([])
    expect(openCallerQuestions([member({ state: 'completed', questions: [question({ attempt: 0 })] })], [])).toEqual([])
    expect(openCallerQuestions([member()], [task()])).toEqual([])
  })
})

describe('nextReviewId', () => {
  it('moves from the shown review to the next, wrapping, and starts at the oldest', () => {
    expect(nextReviewId(['a', 'b', 'c'], null)).toBe('a')
    expect(nextReviewId(['a', 'b', 'c'], 'a')).toBe('b')
    expect(nextReviewId(['a', 'b', 'c'], 'c')).toBe('a')
    expect(nextReviewId(['a'], 'a')).toBe('a')
    expect(nextReviewId(['a', 'b'], 'gone')).toBe('a')
    expect(nextReviewId([], null)).toBeNull()
  })
})
