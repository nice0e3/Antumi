import { describe, expect, it } from 'vitest'
import type { Task } from '@antumi/protocol'
import { agentName } from './labels'
import { taskActions, taskByline, taskMenu, taskProjects, taskSections } from './task-board'

let next = 0
function task(overrides: Partial<Task> = {}): Task {
  next += 1
  return {
    id: `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`,
    title: 'Coupon check', details: '', status: 'pending',
    repos: [{ path: '/shop', worktreePath: null, branch: null, startRef: null, start: null }],
    dependsOn: [], agent: 'claude', slug: null, derivedFrom: null, abandonReason: null, attempts: [],
    source: null, sourceSnapshot: null, images: [], awaitingInput: false, conversationId: null, plan: null,
    launch: {}, createdAt: 0, updatedAt: 0,
    ...overrides
  }
}

describe('the task board', () => {
  it('puts review first, then running, then pending, folding finished and abandoned together', () => {
    const tasks = [
      task({ status: 'done', updatedAt: 5 }), task({ status: 'pending', updatedAt: 1 }), task({ status: 'review', updatedAt: 2 }),
      task({ status: 'abandoned', updatedAt: 9 }), task({ status: 'running', updatedAt: 3 }), task({ status: 'pending', updatedAt: 4 })
    ]
    const sections = taskSections(tasks, null)
    expect(sections.review.map((each) => each.status)).toEqual(['review'])
    expect(sections.running).toHaveLength(1)
    expect(sections.pending.map((each) => each.updatedAt)).toEqual([4, 1])
    expect(sections.finished.map((each) => each.status)).toEqual(['abandoned', 'done'])
  })

  it('narrows to the primary project, which the filter lists by folder name', () => {
    const other = { path: '/web', worktreePath: null, branch: null, startRef: null, start: null }
    const tasks = [task(), task({ repos: [other] }), task({ repos: [] })]
    expect(taskSections(tasks, '/web').pending).toHaveLength(1)
    expect(taskProjects(tasks, 'en')).toEqual(['/shop', '/web'])
  })
})

describe('who does a task', () => {
  it('names the saved agent it is given to, else its agent, before its folders', () => {
    const profileId = '00000000-0000-4000-8000-0000000000aa'
    expect(taskByline(task({ profileId }), [{ id: profileId, name: 'Reviewer' }])).toBe('Reviewer · shop')
    expect(taskByline(task({ profileId }), null)).toBe(`${agentName('claude')} · shop`)
    expect(taskByline(task({ agent: null, repos: [] }), null)).toBe('')
  })
})

describe('the actions of a task page', () => {
  const kinds = (each: Task, operates = true) => taskActions(each, { [each.id]: each }, operates).map(({ action, primary }) => `${action}${primary ? '!' : ''}`)

  it('starts a pending task, or opens its planning chat when it cannot start', () => {
    expect(kinds(task())).toEqual(['start!'])
    expect(kinds(task({ repos: [], conversationId: 'c1' }))).toEqual(['open!'])
    expect(kinds(task({ repos: [] }))).toEqual([])
  })

  it('opens the chat of a running task', () => {
    expect(kinds(task({ status: 'running', conversationId: 'c1' }))).toEqual(['open!'])
  })

  it('sends back or accepts one under review', () => {
    expect(kinds(task({ status: 'review', conversationId: 'c1' }))).toEqual(['sendBack', 'accept!'])
    expect(kinds(task({ status: 'review' }))).toEqual(['accept!'])
  })

  it('only reopens the chat of a finished one', () => {
    expect(kinds(task({ status: 'done', conversationId: 'c1' }))).toEqual(['open'])
    expect(kinds(task({ status: 'abandoned' }))).toEqual([])
  })

  it('offers nothing to a phone that only views', () => {
    expect(kinds(task({ status: 'review', conversationId: 'c1' }), false)).toEqual([])
    expect(taskMenu(task(), false)).toEqual([])
  })

  it('keeps closing by hand and cancelling behind the menu', () => {
    expect(taskMenu(task(), true)).toEqual(['markDone', 'cancel'])
    expect(taskMenu(task({ status: 'review' }), true)).toEqual(['cancel'])
    expect(taskMenu(task({ status: 'done' }), true)).toEqual([])
  })
})
