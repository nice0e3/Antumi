import { describe, expect, it } from 'vitest'
import { AgentWork } from '@antumi/protocol'
import { Conversation } from '@antumi/protocol'
import { handedOutKey, handedOutTarget, workEmpty, workGroups, workHandedOutText, workHandedOutWaits, workRunText, workRunWaits, workSections } from './agent-work'
import { strings } from './i18n'

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const task = (n: number, status: string) => ({ id: `t${n}`, title: 't', status, awaitingInput: false, via: 'assigned', updatedAt: n })

describe('an agent\'s work on the phone', () => {
  it('groups it as the computer\'s page does', () => {
    const work = AgentWork.parse({
      tasks: [task(1, 'running'), task(2, 'done'), task(3, 'review')],
      calls: [{ id: id(5), parentId: id(6), parentTitle: '主会话', conversationId: id(9), instruction: '查一下', state: 'running', updatedAt: 1 }],
      runs: [{ id: id(7), routineId: id(8), title: '晨报', status: 'started', outcome: 'completed', conversationId: null, at: 1 }]
    })
    const groups = workGroups(work)
    expect(groups.open.map((each) => each.id)).toEqual(['t1', 't3'])
    expect(groups.done.map((each) => each.id)).toEqual(['t2'])
    expect([groups.calls.length, groups.runs.length, groups.threads.length]).toEqual([1, 1, 0])
    expect(workEmpty(work)).toBe(false)
    expect(workEmpty(AgentWork.parse({ tasks: [], calls: [], runs: [] }))).toBe(true)
  })

  it('pulls what waits on the user, then what runs, up to the top of its page', () => {
    const work = AgentWork.parse({
      tasks: [task(1, 'running'), task(2, 'done'), task(3, 'review'), task(4, 'pending')],
      calls: [{ id: id(5), parentId: id(6), parentTitle: '主会话', conversationId: id(9), instruction: '查一下', state: 'completed', updatedAt: 1 }],
      runs: [{ id: id(7), routineId: id(8), title: '晨报', status: 'started', outcome: 'awaiting', conversationId: null, at: 1 }]
    })
    const sections = workSections(work)
    expect(sections.onHands.map((entry) => `${entry.kind}:${entry.active}`)).toEqual(['task:waiting', 'run:waiting', 'task:running'])
    expect(sections.tasks.map((entry) => entry.kind === 'task' && entry.item.id)).toEqual(['t4'])
    expect([sections.calls.length, sections.runs.length, sections.done.length]).toEqual([1, 0, 1])
  })

  it.each([
    [{ status: 'waiting', outcome: null }, 'waiting', false],
    [{ status: 'failed', outcome: null }, 'notStarted', false],
    [{ status: 'cancelled', outcome: null }, 'skipped', false],
    [{ status: 'started', outcome: 'completed' }, 'completed', false],
    [{ status: 'started', outcome: 'awaiting' }, 'awaiting', true],
    [{ status: 'started', outcome: null }, 'running', false]
  ] as const)('says a run %o went as %s', (run, word, waits) => {
    expect(workRunText(run)).toBe(strings.workRun[word])
    expect(workRunWaits(run)).toBe(waits)
  })
})

const handed = (n: number, waits: string, fields: object = {}) => ({
  kind: 'agent', id: `h${n}`, name: '审阅员', title: '审阅报告', state: 'running', waits, parentId: id(6), parentTitle: '主会话', taskId: null, conversationId: null, updatedAt: n, ...fields
})

describe('what an agent handed out, on the phone', () => {
  it('groups it, and counts it as work where nothing else is', () => {
    const work = AgentWork.parse({ tasks: [], calls: [], runs: [], handedOut: [handed(1, 'owner'), handed(2, 'running')] })
    expect(workGroups(work).handedOut.map((each) => each.id)).toEqual(['h1', 'h2'])
    expect(workEmpty(work)).toBe(false)
    expect(workGroups(AgentWork.parse({ tasks: [], calls: [], runs: [] })).handedOut).toEqual([])
    expect(workEmpty(AgentWork.parse({ tasks: [], calls: [], runs: [], handedOut: [] }))).toBe(true)
  })

  it.each([
    ['owner', true],
    ['review', true],
    ['caller', false],
    ['running', false]
  ] as const)('says %s in its own word, tinted for the user only where it waits on them', (waits, onUser) => {
    expect(workHandedOutText(waits)).toBe(strings.workHandedOutStates[waits])
    expect(workHandedOutWaits({ waits })).toBe(onUser)
  })

  const chat = (n: number, fields: object = {}) => Conversation.parse({
    id: id(n), title: 'c', titleLocked: false, agent: 'claude', workspacePath: '/p', projectPaths: ['/p'], managedWorkspace: false, sessionId: 's',
    chat: { turn: 'idle' }, createdAt: 1, updatedAt: 1, ...fields
  })

  it('opens its task, else the member, else the conversation that handed it out', () => {
    const known = { [id(9)]: chat(9), [id(6)]: chat(6) }
    expect(handedOutTarget(handed(1, 'review', { taskId: 't1', conversationId: id(9) }), known)).toEqual({ kind: 'task', id: 't1' })
    expect(handedOutTarget(handed(2, 'running', { conversationId: id(9) }), known)).toEqual({ kind: 'chat', id: id(9) })
    expect(handedOutTarget(handed(3, 'running', { conversationId: id(8) }), known)).toEqual({ kind: 'member', id: id(8) })
    expect(handedOutTarget(handed(4, 'caller'), known)).toEqual({ kind: 'chat', id: id(6) })
    expect(handedOutTarget(handed(5, 'caller'), {})).toBeNull()
  })

  it('reads again as a member\'s turn or question changes, and not for other conversations', () => {
    const member = chat(9, { parentConversationId: id(6) })
    const before = handedOutKey({ [id(9)]: member, [id(5)]: chat(5) })
    expect(handedOutKey({ [id(9)]: member, [id(5)]: chat(5, { updatedAt: 9 }) })).toBe(before)
    expect(handedOutKey({ [id(9)]: { ...member, chat: { ...member.chat, turn: 'running' } }, [id(5)]: chat(5) })).not.toBe(before)
  })
})
