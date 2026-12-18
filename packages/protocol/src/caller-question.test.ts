import { describe, expect, it } from 'vitest'
import { AgentCall } from './agent-profile'
import { agentQuestionMessage, answerToSend, callerAnswerMessage, CallerQuestion, checkAnswerQuestion, checkAskCaller, latestQuestion, MAX_CALLER_QUESTIONS, openQuestion, type QuestionedWork } from './caller-question'
import { agentQuestionCallIds, agentResultCallIds, deliveredQuestions, deliveredResults } from './delegation-delivery'

const CALL = '11111111-1111-4111-8111-111111111111'
const question = (over: Partial<CallerQuestion> = {}): CallerQuestion => CallerQuestion.parse({ id: crypto.randomUUID(), text: '用哪个分支？', askedAt: 1, ...over })
const work = (over: Partial<QuestionedWork> = {}): QuestionedWork => ({ state: 'running', attempt: 0, readOnly: false, ...over })

describe('a member\'s question to its caller', () => {
  it('is open while unanswered, in the current go of work still open', () => {
    const asked = question()
    expect(openQuestion(work({ state: 'awaiting', questions: [asked] }))?.question.id).toBe(asked.id)
    expect(openQuestion(work({ state: 'awaiting', questions: [question({ answer: 'main' }), asked] }))?.number).toBe(2)
    // Cancelled, finished, or taken up again: nothing waits on it.
    for (const state of ['cancelled', 'completed', 'failed']) expect(openQuestion(work({ state, questions: [asked] }))).toBeNull()
    expect(openQuestion(work({ attempt: 1, questions: [asked] }))).toBeNull()
    expect(openQuestion(work())).toBeNull()
  })

  it('leaves the answer of the current go to be sent, and none from an earlier go', () => {
    const answered = question({ answer: 'main', answeredBy: 'caller' })
    expect(answerToSend(work({ state: 'queued', questions: [answered] }))?.number).toBe(1)
    expect(answerToSend(work({ state: 'queued', attempt: 1, questions: [answered] }))).toBeNull()
    expect(latestQuestion(work({ attempt: 1, questions: [answered, question({ attempt: 1 })] }))?.number).toBe(2)
  })

  it.each([
    ['nothing handed out', null, 'not-delegated'],
    ['work that ended', work({ state: 'completed' }), 'closed'],
    ['work not started', work({ state: 'queued' }), 'not-working'],
    ['work starting', work({ state: 'starting' }), 'not-working'],
    ['one already open', work({ state: 'awaiting', questions: [question()] }), 'asking'],
    ['the cap reached', work({ questions: Array.from({ length: MAX_CALLER_QUESTIONS }, () => question({ answer: 'ok' })) }), 'limit'],
    ['a member at work', work(), null],
    ['a member waiting on the user', work({ state: 'awaiting', questions: [question({ answer: 'ok' })] }), null],
    ['one asked before going on again', work({ attempt: 1, questions: [question()] }), null]
  ] as const)('may be asked of %s: %s', (_case, asked, blocker) => {
    expect(checkAskCaller(asked)).toBe(blocker)
  })

  const open = question()
  it.each([
    ['an unknown question', work({ questions: [open] }), 'caller', crypto.randomUUID(), { readOnly: false }, 'not-found'],
    ['no question at all', work(), 'user', null, { readOnly: false }, 'not-found'],
    ['one answered already', work({ questions: [{ ...open, answer: 'x' }] }), 'user', open.id, { readOnly: false }, 'answered'],
    ['the latest unnamed, answered', work({ questions: [{ ...open, answer: 'x' }] }), 'caller', null, { readOnly: false }, 'answered'],
    ['the latest unnamed, of cancelled work', work({ state: 'cancelled', questions: [open] }), 'caller', null, { readOnly: false }, 'closed'],
    ['work that was cancelled',work({ state: 'cancelled', questions: [open] }), 'user', open.id, { readOnly: false }, 'closed'],
    ['work taken up again since', work({ attempt: 1, questions: [open] }), 'user', open.id, { readOnly: false }, 'superseded'],
    ['by a caller that is gone', work({ state: 'awaiting', questions: [open] }), 'caller', open.id, null, 'parent-gone'],
    ['by the user with the caller gone', work({ state: 'awaiting', questions: [open] }), 'user', open.id, null, null],
    ['to an editing member of a caller now reading', work({ state: 'awaiting', questions: [open] }), 'caller', null, { readOnly: true }, 'read-only'],
    ['to a reading member of a caller now reading', work({ state: 'awaiting', readOnly: true, questions: [open] }), 'caller', null, { readOnly: true }, null],
    ['by the caller', work({ state: 'awaiting', questions: [open] }), 'caller', open.id, { readOnly: false }, null]
  ] as const)('answers %s: %s', (_case, asked, by, id, caller, blocker) => {
    expect(checkAnswerQuestion(asked, id, by, caller)).toBe(blocker)
  })
})

describe('the messages a question goes by', () => {
  const asked = { kind: 'agent-question' as const, callId: CALL, name: 'Reviewer', questionId: crypto.randomUUID(), number: 1, question: '用哪个分支？', options: ['main', 'dev'] }

  it('hands the caller the questions as data and tells it who answers what', () => {
    const text = agentQuestionMessage([asked], 'antumi_agent_reply')
    expect(text).toContain('antumi_agent_reply')
    expect(text).toContain('推不出来的不要猜')
    expect(text).toContain('用户批准的操作不归你答')
    expect(deliveredQuestions(text)).toEqual([asked])
    expect(deliveredQuestions(agentQuestionMessage([asked, { ...asked, number: 2 }], 'x'))).toHaveLength(2)
    // A result's line is not taken for a question, nor a question's for a result.
    expect(deliveredResults(text)).toEqual([])
    expect(deliveredQuestions(JSON.stringify({ callId: CALL, name: 'n', state: 'completed', result: 'ok' }))).toEqual([])
  })

  it('reads the calls from the message ref, apart from results', () => {
    const other = '22222222-2222-4222-8222-222222222222'
    expect(agentQuestionCallIds({ kind: 'user', id: `u:agent-question:${CALL}#1,${other}#3` })).toEqual([CALL, other])
    expect(agentQuestionCallIds({ kind: 'user', id: `u:agent-result:${CALL}` })).toEqual([])
    expect(agentResultCallIds({ kind: 'user', id: `u:agent-question:${CALL}#1` })).toEqual([])
    expect(agentQuestionCallIds({ kind: 'assistant', id: `u:agent-question:${CALL}#1` })).toEqual([])
  })

  it('tells the member who answered and to go on', () => {
    expect(callerAnswerMessage({ text: '用哪个分支？', answer: 'main', answeredBy: 'caller' })).toMatch(/^主会话回答了你的问题。[\s\S]*回答：main[\s\S]*接着完成原来的任务/)
    expect(callerAnswerMessage({ text: 'q', answer: 'a', answeredBy: 'user' })).toMatch(/^用户回答了/)
  })
})

describe('a call with questions on an older reader', () => {
  it('still parses where the field is unknown, and where it is left out', () => {
    const call = { id: CALL, parentId: CALL, conversationId: CALL, profile: { id: CALL, name: 'R', agent: 'claude', archivedAt: null, createdAt: 1, updatedAt: 1 },
      instruction: 'do', permissionMode: 'ask', readOnly: true, state: 'awaiting', result: null, error: null, delivered: false, createdAt: 1, updatedAt: 1 }
    expect(AgentCall.parse(call).questions).toBeUndefined()
    const asked = AgentCall.parse({ ...call, questions: [question()] })
    expect(asked.questions).toHaveLength(1)
    // As a reader without the field takes it: the field is dropped, the rest is kept.
    const older = AgentCall.omit({ questions: true })
    expect(older.parse(asked)).not.toHaveProperty('questions')
  })
})
