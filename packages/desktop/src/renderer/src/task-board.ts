import { getLocale } from './i18n'
import { checkMove, shortTaskId, type AgentKind, type Task, type TaskStatus } from '@antumi/protocol'
import type { Preferences } from './preferences'

export type TaskSort = Preferences['taskSort']
export type BoardView = Preferences['taskBoardView']

// What the board is narrowed to; null shows every project or agent. `profile`: one saved agent's
// tasks, by its id, rather than all that run on its agent.
export type BoardFilter = { query: string; project: string | null; agent: AgentKind | null; profile?: string | null }

export type BoardColumn = { status: TaskStatus; tasks: Task[]; total: number }

// Cancelled tasks stay out of the way unless asked for.
const COLUMNS: readonly TaskStatus[] = ['pending', 'running', 'review', 'done']

// Done only grows; the rest is a click away.
export const DONE_SHOWN = 10

const COMPARE: Record<TaskSort, (a: Task, b: Task) => number> = {
  recent: (a, b) => b.updatedAt - a.updatedAt,
  created: (a, b) => b.createdAt - a.createdAt,
  title: (a, b) => a.title.localeCompare(b.title, getLocale())
}

// Dragging changes status only. A cell in a different project is never a drop target.
export function canDropOn(tasks: Readonly<Record<string, Task>>, id: string, target: TaskStatus, lane?: string | null): boolean {
  const task = tasks[id]
  return task !== undefined && (lane === undefined || lane === (task.repos[0]?.path ?? null)) && checkMove(task, target) === null
}

// By title, issue key or the start of the task id, ignoring case.
export function matchesQuery(task: Task, query: string): boolean {
  const needle = query.trim().toLowerCase()
  return !needle || [task.title, task.source?.key ?? '', shortTaskId(task.id)].some((text) => text.toLowerCase().includes(needle))
}

export function matchesFilter(task: Task, filter: BoardFilter): boolean {
  return matchesQuery(task, filter.query)
    && (filter.project === null || task.repos.some((repo) => repo.path === filter.project))
    && (filter.agent === null || task.agent === filter.agent)
    && (filter.profile == null || task.profileId === filter.profile)
}

// Cut done tasks once, before grouping, so every view shows the same tasks in the chosen order.
export function boardTasks(tasks: readonly Task[], filter: BoardFilter, sort: TaskSort, options: { abandoned: boolean; allDone: boolean }) {
  const statuses = options.abandoned ? [...COLUMNS, 'abandoned' as const] : COLUMNS
  const shown = tasks.filter((task) => statuses.includes(task.status) && matchesFilter(task, filter)).sort(COMPARE[sort])
  let done = 0
  const rows = shown.filter((task) => {
    if (task.status !== 'done') return true
    done++
    return options.allDone || done <= DONE_SHOWN
  })
  const columns = statuses.map((status) => {
    const tasks = rows.filter((task) => task.status === status)
    return { status, tasks, total: status === 'done' ? done : tasks.length }
  })
  return { columns, rows, hidden: shown.length - rows.length }
}

// A task can span projects, but belongs to exactly one lane, even with no project yet.
export function boardLanes(rows: readonly Task[]) {
  const lanes = new Map<string | null, Partial<Record<TaskStatus, Task[]>>>()
  for (const task of rows) {
    const project = task.repos[0]?.path ?? null
    const lane = lanes.get(project) ?? {}
    const cell = lane[task.status] ??= []
    cell.push(task)
    lanes.set(project, lane)
  }
  return [...lanes]
}

// Every project a task works in, for the filter: the ones with the most tasks first.
export function boardProjects(tasks: readonly Task[]): string[] {
  const counts = new Map<string, number>()
  for (const task of tasks) for (const repo of task.repos) counts.set(repo.path, (counts.get(repo.path) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([path]) => path)
}

// A task written on the board goes where the latest one went, as its agent does (see defaultAgent).
export function latestProjects(tasks: readonly Task[]): string[] {
  const latest = [...tasks].sort((a, b) => b.createdAt - a.createdAt).find((task) => task.repos.length > 0)
  return latest ? latest.repos.map((repo) => repo.path) : []
}
