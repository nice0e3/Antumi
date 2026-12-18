import { describe, expect, it } from 'vitest'
import { Conversation, type ConversationRequest, type Task } from '@antumi/protocol'
import { commandFits, opensToAnswer, quickAnswer, requestIsCommand, requestText, tasksToReview, waitingContext, waitingConversations } from './waiting-items'

const approval: ConversationRequest = { requestId: 'r1', kind: 'approval', tool: 'Bash', title: 'npm test /work/app/src', decisions: ['allow', 'deny'], open: 1 }

const chat = (changes: Record<string, unknown> = {}) => Conversation.parse({
  id: crypto.randomUUID(), title: 'Chat', titleLocked: false, agent: 'codex',
  workspacePath: '/work/app', projectPaths: ['/work/app'], managedWorkspace: false,
  sessionId: 's1', createdAt: 1, updatedAt: 1, ...changes
})

const waiting = (changes: Record<string, unknown> = {}) => chat({ chat: { turn: 'awaiting', request: approval }, ...changes })

const task = (status: Task['status']) => ({ status })

const byId = (...list: Conversation[]) => Object.fromEntries(list.map((each) => [each.id, each]))

describe('what waits on the user', () => {
  it('lists the listed waiting conversations, latest first', () => {
    const older = waiting({ updatedAt: 1 })
    const newer = waiting({ updatedAt: 5 })
    const idle = chat({ updatedAt: 9 })
    const archived = waiting({ archivedAt: 3, updatedAt: 9 })
    expect(waitingConversations(byId(older, idle, newer, archived), {}).map((each) => each.id)).toEqual([newer.id, older.id])
  })

  it('leaves out a task chat once its task is done', () => {
    const taskId = crypto.randomUUID()
    const conversation = waiting({ taskId })
    expect(waitingConversations(byId(conversation), { [taskId]: task('review') })).toHaveLength(1)
    expect(waitingConversations(byId(conversation), { [taskId]: task('done') })).toHaveLength(0)
  })

  it('lists a delegated member only while it waits', () => {
    const parentConversationId = crypto.randomUUID()
    expect(waitingConversations(byId(waiting({ parentConversationId }), chat({ parentConversationId })), {})).toHaveLength(1)
  })

  it('counts the tasks handed back for review', () => {
    expect(tasksToReview({ a: task('review'), b: task('running'), c: task('review') })).toBe(2)
  })
})

describe('answering where a waiting conversation is shown', () => {
  it('answers a plain approval in place only on a phone that operates', () => {
    expect(quickAnswer(approval, true)).toBe(true)
    expect(quickAnswer(approval, false)).toBe(false)
  })

  it('sends plans, questions and approvals without allow to the chat', () => {
    expect(quickAnswer({ ...approval, tool: 'ExitPlanMode' }, true)).toBe(false)
    expect(quickAnswer({ ...approval, decisions: ['deny'] }, true)).toBe(false)
    const question: ConversationRequest = { requestId: 'q', kind: 'question', tool: null, title: 'Which?', decisions: [], open: 1 }
    expect(quickAnswer(question, true)).toBe(false)
    expect(quickAnswer(null, true)).toBe(false)
  })

  it('answers a command in place only when all of it fits there', () => {
    expect(quickAnswer(approval, true, 30)).toBe(true)
    expect(opensToAnswer(approval, true, 30)).toBe(false)
    expect(quickAnswer(approval, true, 10)).toBe(false)
    expect(opensToAnswer(approval, true, 10)).toBe(true)
    // A first line cut by core, or a command running on past it, is never whole.
    const cut = { ...approval, title: 'npm run build…' }
    expect(quickAnswer(cut, true)).toBe(false)
    expect(opensToAnswer(cut, true)).toBe(true)
    expect(opensToAnswer(cut, false)).toBe(false)
    // A file approval is told by its path, which needs no full view to allow.
    expect(quickAnswer({ ...approval, tool: 'Edit', title: '/work/app/a-very-long-folder-name/and-a-file.ts' }, true, 5)).toBe(true)
  })

  it('measures a command by its columns on one line', () => {
    expect(commandFits('npm test', 8)).toBe(true)
    expect(commandFits('npm test', 7)).toBe(false)
    expect(commandFits('echo 你好', 9)).toBe(true)
    expect(commandFits('echo 你好', 8)).toBe(false)
    expect(commandFits('ls\npwd', 50)).toBe(false)
  })

  it('tells the request from the project and marks commands', () => {
    const conversation = waiting()
    expect(requestText(conversation)).toBe('npm test src')
    expect(requestIsCommand(conversation)).toBe(true)
    expect(requestIsCommand(waiting({ chat: { turn: 'awaiting', request: { ...approval, tool: 'Edit' } } }))).toBe(false)
  })

  it('names the delegating conversation before the project', () => {
    const caller = chat({ title: 'Lead' })
    expect(waitingContext(waiting(), undefined)).toBe('app')
    expect(waitingContext(waiting(), caller)).toContain('Lead')
    // A team's or a group chat's member says so, before where it works.
    expect(waitingContext({ ...waiting(), squadRunId: '22222222-2222-4222-8222-222222222222' }, undefined)).toBe('Team member · app')
    expect(waitingContext({ ...waiting(), discussionId: '44444444-4444-4444-8444-444444444444' }, undefined)).toBe('Group chat member · app')
  })
})
