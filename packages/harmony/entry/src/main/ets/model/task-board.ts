import type { AgentProfile } from './agents'
import { agentName, folderName } from './conversation'
import type { Task } from './task'
import { checkCancel, checkChatResume, checkMove } from './task'
import { dependenciesOf, startBlockerOf } from './task-start'

// How the 任务 tab lays out the board and what a task's page offers, as the Android app's
// task-board.ts: what is back for review first, then what runs, then what is still to start;
// finished and given-up tasks fold together at the end, each latest first. Whether an action is
// allowed is protocol's rule (task.ts), never decided here.

export interface TaskSections {
  review: Task[]
  running: Task[]
  pending: Task[]
  finished: Task[]
}

// The project a task is filed under, as a path: its first repo, as on Android.
export function taskProjectPath(task: Task): string | null {
  return task.repos.length > 0 ? task.repos[0] : null
}

// The projects the board can be narrowed to, by folder name.
export function taskProjects(tasks: Iterable<Task>): string[] {
  const paths: string[] = []
  for (const task of tasks) {
    const project = taskProjectPath(task)
    if (project !== null && paths.indexOf(project) < 0) paths.push(project)
  }
  return paths.sort((a: string, b: string) => folderName(a).localeCompare(folderName(b)) || a.localeCompare(b))
}

// project: a path to show only its tasks, or null for all.
export function taskSections(tasks: Iterable<Task>, project: string | null = null): TaskSections {
  const sections: TaskSections = { review: [], running: [], pending: [], finished: [] }
  const all: Task[] = []
  for (const task of tasks) {
    if (project === null || taskProjectPath(task) === project) all.push(task)
  }
  all.sort((a: Task, b: Task) => b.updatedAt - a.updatedAt)
  for (const task of all) {
    if (task.status === 'review') sections.review.push(task)
    else if (task.status === 'running') sections.running.push(task)
    else if (task.status === 'pending') sections.pending.push(task)
    else sections.finished.push(task)
  }
  return sections
}

export function tasksToReview(tasks: Iterable<Task>): number {
  let count = 0
  for (const task of tasks) {
    if (task.status === 'review') count += 1
  }
  return count
}

// The fold's own line says 已完成 when every finished task was accepted, 已结束 when some were given up.
export function allAccepted(finished: Task[]): boolean {
  return finished.every((task: Task) => task.status === 'done')
}

// Pending tasks shown before the rest fold behind a row, and finished ones per tap on theirs.
export const PENDING_SHOWN = 5
export const FINISHED_SHOWN = 30

// The saved agent a task is given to, where the phone holds it.
export function taskProfile(task: Task, profiles: AgentProfile[] | null): AgentProfile | null {
  if (task.profileId === null || profiles === null) return null
  return profiles.find((each: AgentProfile) => each.id === task.profileId) ?? null
}

// Who does it: the saved agent it is given to, else the agent; '' for one not given out yet.
export function taskAssignee(task: Task, profiles: AgentProfile[] | null): string {
  const profile = taskProfile(task, profiles)
  if (profile !== null) return profile.name
  return task.agent !== null ? agentName(task.agent) : ''
}

// "assignee · repo folders", the line under a task's title.
export function taskByline(task: Task, profiles: AgentProfile[] | null): string {
  return [taskAssignee(task, profiles)].concat(task.repos.map(folderName)).filter((part: string) => part.length > 0).join(' · ')
}

// The chat a task's page leads to: the one it runs in, else the one its issue was analysed in.
export function taskConversationId(task: Task): string | null {
  return task.conversationId ?? task.sourceInvestigationConversationId ?? null
}

// action: start · open · sendBack · accept
export interface TaskAction {
  action: string
  primary: boolean
}

// The one or two main actions at the bottom of a task's page, primary last. A phone that only
// views gets none.
export function taskActions(task: Task, tasks: Map<string, Task>, operates: boolean): TaskAction[] {
  if (!operates) return []
  const chat = taskConversationId(task) !== null
  if (task.status === 'pending') {
    if (startBlockerOf(task, tasks) === null) return [{ action: 'start', primary: true }]
    return chat ? [{ action: 'open', primary: true }] : []
  }
  if (task.status === 'running') return chat ? [{ action: 'open', primary: true }] : []
  if (task.status === 'review') {
    const out: TaskAction[] = []
    // Sending back is a message to its chat, which goes on with the task as continuing does.
    if (task.conversationId !== null && checkChatResume(task, dependenciesOf(task, tasks)) === null) out.push({ action: 'sendBack', primary: false })
    if (checkMove(task, 'done') === null) out.push({ action: 'accept', primary: true })
    return out
  }
  return chat ? [{ action: 'open', primary: false }] : []
}

// The rarer ones, behind the page's ellipsis: markDone, closing a task by hand (accepting is the
// main action under review), and cancel.
export function taskMenu(task: Task, operates: boolean): string[] {
  if (!operates) return []
  const out: string[] = []
  if (task.status !== 'review' && checkMove(task, 'done') === null) out.push('markDone')
  if (checkCancel(task) === null) out.push('cancel')
  return out
}

// A task's page to open, with its send-back box already open when the board's 打回 opened it.
export class TaskRoute {
  id: string
  sendBack: boolean

  constructor(id: string, sendBack: boolean) {
    this.id = id
    this.sendBack = sendBack
  }
}
