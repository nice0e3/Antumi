import { beforeAll, describe, expect, it } from 'vitest'
import { parseConversation, type Conversation } from '../entry/src/main/ets/model/conversation'
import { commandFits, commandRoom, conversationSections, conversationStatus, elapsed, opensToAnswer, quickAnswer, requestText, stateWord, turnStart,
  waitingConversations } from '../entry/src/main/ets/model/conversation-rows'
import { listedConversations } from '../entry/src/main/ets/model/listed-conversations'
import { parseTask, type Task } from '../entry/src/main/ets/model/task'
import { allAccepted, taskProjects, taskSections, tasksToReview } from '../entry/src/main/ets/model/task-board'
import { useResourceWords } from './words'

// The lists the tabs draw, as the Android app reads them (its conversation-rows.ts, waiting-items.ts
// and task-board.ts): the same states, sections and rules for answering in place.

beforeAll(() => useResourceWords())

function conversation(id: string, fields: Record<string, unknown>): Conversation {
  const parsed = parseConversation(JSON.parse(JSON.stringify({ id, agent: 'claude', title: id, projectPaths: ['/work/app'], updatedAt: 0, ...fields })))
  if (parsed === null) throw new Error('unparsed')
  return parsed
}

const approval = (title: string, tool = 'Bash') => ({ requestId: 'r', kind: 'approval', tool, title, decisions: ['allow', 'deny'] })

describe('the HarmonyOS conversation list', () => {
  it('reads each conversation\'s state and the word its second line leads with', () => {
    const waiting = conversation('w', { sessionId: 's', chat: { turn: 'awaiting', request: approval('npm test') } })
    const asking = conversation('q', { sessionId: 's', chat: { turn: 'awaiting', request: { requestId: 'r', kind: 'question', title: '放哪里？', decisions: [] } } })
    const running = conversation('r', { sessionId: 's', chat: { turn: 'running', turnStartedAt: 1_000 } })
    const done = conversation('d', { sessionId: 's', chat: { turn: 'idle' }, lastTurn: { stageId: 'a', id: 'b', state: 'completed' } })
    const failed = conversation('f', { sessionId: null, lastExit: { code: 2 } })
    const idle = conversation('i', { sessionId: 's', chat: { turn: 'idle' } })
    expect([waiting, asking, running, done, failed, idle].map(conversationStatus)).toEqual(['waiting', 'waiting', 'running', 'done', 'failed', 'idle'])
    expect([waiting, asking, running, done, failed, idle].map(stateWord)).toEqual(['approval', 'question', 'working', 'done', 'failed', ''])
    expect(turnStart(running)).toBe(1_000)
    expect(turnStart(done)).toBeNull()
    expect(requestText(waiting)).toBe('npm test')
  })

  it('times a turn as minutes and seconds, hours past an hour', () => {
    expect(elapsed(0)).toBe('0:00')
    expect(elapsed(192_000)).toBe('3:12')
    expect(elapsed(3_849_000)).toBe('1:04:09')
    expect(elapsed(-5)).toBe('0:00')
  })

  it('puts what waits first, then what works, then the rest, latest first, leaving out what the list hides', () => {
    const list = [
      conversation('old', { updatedAt: 1 }),
      conversation('new', { updatedAt: 9 }),
      conversation('run', { updatedAt: 5, sessionId: 's', chat: { turn: 'running' } }),
      conversation('wait', { updatedAt: 2, sessionId: 's', chat: { turn: 'awaiting', request: approval('ls') } }),
      conversation('archived', { updatedAt: 8, archivedAt: 3 }),
      conversation('helper', { updatedAt: 7, helperOf: 'x' }),
      conversation('member', { updatedAt: 6, parentConversationId: 'new', sessionId: 's', chat: { turn: 'running' } })
    ]
    const sections = conversationSections(listedConversations(list, new Map()))
    expect(sections.waiting.map((each) => each.id)).toEqual(['wait'])
    expect(sections.running.map((each) => each.id)).toEqual(['run'])
    expect(sections.recent.map((each) => each.id)).toEqual(['new', 'old'])
    expect(waitingConversations(list, new Map()).map((each) => each.id)).toEqual(['wait'])
  })

  it('answers a plain approval in place only when the whole command shows, and never for a plan or a phone that views', () => {
    const short = approval('npm test')
    expect(quickAnswer(parseRequest(short), true, 30)).toBe(true)
    expect(quickAnswer(parseRequest(short), false, 30)).toBe(false)
    expect(quickAnswer(parseRequest(approval('rm -rf dist && npm run build && npm test')), true, 20)).toBe(false)
    expect(opensToAnswer(parseRequest(approval('rm -rf dist && npm run build && npm test')), true, 20)).toBe(true)
    expect(quickAnswer(parseRequest(approval('a very long edit of a file somewhere', 'Edit')), true, 5)).toBe(true)
    expect(quickAnswer(parseRequest(approval('plan', 'ExitPlanMode')), true)).toBe(false)
    expect(opensToAnswer(parseRequest(approval('plan', 'ExitPlanMode')), true)).toBe(false)
    expect(commandFits('npm test …', 99)).toBe(false)
    expect(commandFits('echo 你好', 8)).toBe(false)
    expect(commandFits('echo 你好', 9)).toBe(true)
    // A 360 vp phone at the normal size fits a short command beside the buttons; a larger font, less.
    expect(commandRoom(360, 1)).toBeGreaterThan(15)
    expect(commandRoom(360, 1.5)).toBeLessThan(commandRoom(360, 1))
  })
})

function parseRequest(request: ReturnType<typeof approval>) {
  return conversation('x', { sessionId: 's', chat: { turn: 'awaiting', request } }).request
}

function task(id: string, status: string, updatedAt: number, repos: string[] = []): Task {
  const parsed = parseTask(JSON.parse(JSON.stringify({ id, title: id, status, repos: repos.map((path) => ({ path })), updatedAt })))
  if (parsed === null) throw new Error('unparsed')
  return parsed
}

describe('the HarmonyOS task board', () => {
  it('lists review, running and pending, latest first, and folds the finished ones together', () => {
    const tasks = [task('a', 'pending', 1), task('b', 'review', 2), task('c', 'running', 3), task('d', 'done', 4), task('e', 'abandoned', 5), task('f', 'pending', 6)]
    const sections = taskSections(tasks)
    expect(sections.review.map((each) => each.id)).toEqual(['b'])
    expect(sections.running.map((each) => each.id)).toEqual(['c'])
    expect(sections.pending.map((each) => each.id)).toEqual(['f', 'a'])
    expect(sections.finished.map((each) => each.id)).toEqual(['e', 'd'])
    expect(tasksToReview(tasks)).toBe(1)
    expect(allAccepted(sections.finished)).toBe(false)
    expect(allAccepted([task('d', 'done', 4)])).toBe(true)
  })

  it('narrows to the project of a task\'s first repo, and lists those projects by folder name', () => {
    const tasks = [
      task('a', 'pending', 1, ['/w/todo-web']), task('b', 'review', 2, ['/w/notes-app', '/w/todo-web']),
      task('c', 'done', 3, ['/x/notes-app']), task('d', 'running', 4)
    ]
    expect(taskProjects(tasks)).toEqual(['/w/notes-app', '/x/notes-app', '/w/todo-web'])
    const narrowed = taskSections(tasks, '/w/todo-web')
    expect([...narrowed.review, ...narrowed.running, ...narrowed.pending, ...narrowed.finished].map((each) => each.id)).toEqual(['a'])
    expect(taskSections(tasks, null).running.map((each) => each.id)).toEqual(['d'])
  })
})
