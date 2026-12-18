import { describe, expect, it } from 'vitest'
import type { Task } from '@antumi/protocol'
import { boardLanes, boardProjects, boardTasks, canDropOn, DONE_SHOWN, latestProjects, type BoardFilter } from './task-board'

const task = (id: string, patch: Partial<Task> = {}): Task => ({
  id,
  title: `任务 ${id}`,
  details: '',
  status: 'pending',
  repos: [],
  dependsOn: [],
  agent: 'claude',
  slug: null,
  derivedFrom: null,
  abandonReason: null,
  attempts: [],
  source: null,
  sourceSnapshot: null,
  images: [],
  awaitingInput: false,
  conversationId: null,
  plan: null,
  launch: {},
  createdAt: 0,
  updatedAt: 0,
  ...patch
})

const repo = (path: string) => ({ path, worktreePath: null, branch: null, startRef: null, start: null })
const all: BoardFilter = { query: '', project: null, agent: null }
const ids = (tasks: readonly Task[]) => tasks.map((each) => each.id)

describe('task board', () => {
  it('puts each task in its status column, abandoned ones only when asked', () => {
    const tasks = [task('a'), task('b', { status: 'running' }), task('c', { status: 'review' }), task('d', { status: 'abandoned' })]
    const { columns } = boardTasks(tasks, all, 'recent', { abandoned: false, allDone: false })
    expect(columns.map((column) => [column.status, ids(column.tasks)])).toEqual([
      ['pending', ['a']], ['running', ['b']], ['review', ['c']], ['done', []]
    ])
    expect(boardTasks(tasks, all, 'recent', { abandoned: true, allDone: false }).columns.at(-1)).toMatchObject({ status: 'abandoned', total: 1 })
  })

  it('shows the latest done tasks and counts the rest', () => {
    const done = Array.from({ length: DONE_SHOWN + 3 }, (_, index) => task(`d${index}`, { status: 'done', updatedAt: index }))
    const { columns: [, , , cut], rows, hidden } = boardTasks(done, all, 'recent', { abandoned: false, allDone: false })
    expect(cut).toMatchObject({ total: DONE_SHOWN + 3 })
    expect(cut?.tasks[0]?.id).toBe(`d${DONE_SHOWN + 2}`)
    expect(cut?.tasks).toHaveLength(DONE_SHOWN)
    expect(rows).toEqual(cut?.tasks)
    expect(hidden).toBe(3)
    expect(boardTasks(done, all, 'recent', { abandoned: false, allDone: true }).rows).toHaveLength(DONE_SHOWN + 3)
  })

  it('sorts rows across statuses and places each task in one primary project lane', () => {
    const tasks = [
      task('a', { repos: [repo('/web'), repo('/api')], createdAt: 1 }),
      task('b', { repos: [repo('/web')], createdAt: 4 }),
      task('c', { status: 'review', repos: [repo('/api')], createdAt: 3 }),
      task('d', { status: 'done', createdAt: 2 }),
      task('e', { status: 'abandoned', createdAt: 5 })
    ]
    const { rows } = boardTasks(tasks, all, 'created', { abandoned: false, allDone: false })
    expect(ids(rows)).toEqual(['b', 'c', 'd', 'a'])
    expect(boardLanes(rows)).toEqual([
      ['/web', { pending: [tasks[1], tasks[0]] }],
      ['/api', { review: [tasks[2]] }],
      [null, { done: [tasks[3]] }]
    ])
    const filtered = boardTasks(tasks, { ...all, project: '/api' }, 'title', { abandoned: true, allDone: false })
    expect(ids(filtered.rows)).toEqual(['a', 'c'])
  })

  it('narrows by text, project and agent together', () => {
    const saved = '00000000-0000-4000-8000-000000000001'
    const tasks = [
      task('a', { title: 'Fix login', repos: [repo('/code/web')] }),
      task('b', { title: 'Fix build', repos: [repo('/code/api')], agent: 'codex' }),
      task('c', { title: 'Docs', repos: [repo('/code/web')], profileId: saved, source: { provider: 'jira', instance: 'main', name: 'Jira', key: 'WEB-7', url: 'https://x/WEB-7' } })
    ]
    const pending = (filter: Partial<BoardFilter>) => ids(boardTasks(tasks, { ...all, ...filter }, 'title', { abandoned: false, allDone: false }).columns[0]?.tasks ?? [])
    expect(pending({ query: 'fix' })).toEqual(['b', 'a'])
    expect(pending({ query: 'web-7' })).toEqual(['c'])
    expect(pending({ project: '/code/web' })).toEqual(['c', 'a'])
    expect(pending({ query: 'fix', agent: 'codex' })).toEqual(['b'])
    expect(pending({ profile: saved })).toEqual(['c'])
    expect(pending({ agent: 'claude', profile: saved })).toEqual(['c'])
  })

  it('only allows drops to statuses the move rules permit', () => {
    const tasks = {
      a: task('a', { status: 'pending', repos: [repo('/web'), repo('/api')] }),
      b: task('b', { status: 'running' }),
      c: task('c', { status: 'review' }),
      d: task('d', { status: 'done' }),
      e: task('e', { status: 'abandoned' })
    }
    for (const id of ['a', 'b', 'c']) {
      expect(canDropOn(tasks, id, 'done')).toBe(true)
      expect(canDropOn(tasks, id, 'pending')).toBe(false)
      expect(canDropOn(tasks, id, 'running')).toBe(false)
      expect(canDropOn(tasks, id, 'review')).toBe(false)
    }
    expect(canDropOn(tasks, 'd', 'pending')).toBe(false)
    expect(canDropOn(tasks, 'e', 'done')).toBe(false)
    expect(canDropOn(tasks, 'missing', 'done')).toBe(false)
    expect(canDropOn(tasks, 'a', 'done', '/web')).toBe(true)
    expect(canDropOn(tasks, 'a', 'done', '/api')).toBe(false)
    expect(canDropOn(tasks, 'a', 'done', null)).toBe(false)
    expect(canDropOn(tasks, 'b', 'done', null)).toBe(true)
  })

  it('lists the projects with the most tasks first', () => {
    const tasks = [
      task('a', { repos: [repo('/code/web')], status: 'review', updatedAt: 1 }),
      task('b', { repos: [repo('/code/api'), repo('/code/web')], status: 'running', updatedAt: 2 }),
      task('c', { status: 'done', updatedAt: 3 })
    ]
    expect(boardProjects(tasks)).toEqual(['/code/web', '/code/api'])
  })

  it('writes a new task into the projects of the latest task that had any', () => {
    expect(latestProjects([])).toEqual([])
    expect(latestProjects([
      task('a', { repos: [repo('/code/web')], createdAt: 1 }),
      task('b', { repos: [repo('/code/api'), repo('/code/lib')], createdAt: 2 }),
      task('c', { createdAt: 3 })
    ])).toEqual(['/code/api', '/code/lib'])
  })
})
