import { flagOf, numberOf, recordOrNull, recordsOf, textOf, textOrNull, textsOf } from '../link/json'
import type { JsonValue } from '../link/json'
import { folderName } from './conversation'
import { say } from './words'

// A task on the computer's board (protocol's task.ts), with the rules a phone acts by, ported from
// protocol rather than decided here: which moves the user may make by hand, whether a task starts,
// is given up, or goes on with a message to its chat.

export const TASK_STATUSES = ['pending', 'running', 'review', 'done', 'abandoned']

export interface Task {
  id: string
  title: string
  details: string
  // pending, running, review, done or abandoned
  status: string
  repos: string[]
  dependsOn: string[]
  agent: string | null
  squadId: string | null
  // The saved agent it is given to; null for an agent called as it is.
  profileId: string | null
  conversationId: string | null
  sourceInvestigationConversationId?: string | null
  sourceInvestigationOnly?: boolean
  // The mode the task keeps for its start; null plans first.
  permissionMode: string | null
  modelProvider: string | null
  model: string | null
  updatedAt: number
}

export function parseTask(value: JsonValue | undefined): Task | null {
  const record = recordOrNull(value)
  if (record === null) return null
  const id = textOrNull(record['id'])
  if (id === null) return null
  const status = textOf(record['status'], 'pending')
  const launch = recordOrNull(record['launch'])
  const repos: string[] = []
  for (const repo of recordsOf(record['repos'])) {
    const path = textOrNull(repo['path'])
    if (path !== null) repos.push(path)
  }
  return {
    id: id,
    title: textOf(record['title'], ''),
    details: textOf(record['details'], ''),
    status: TASK_STATUSES.indexOf(status) >= 0 ? status : 'pending',
    repos: repos,
    dependsOn: textsOf(record['dependsOn']),
    agent: textOrNull(record['agent']),
    squadId: textOrNull(record['squadId']),
    profileId: textOrNull(record['profileId']),
    conversationId: textOrNull(record['conversationId']),
    ...(record['sourceInvestigationConversationId'] !== undefined ? { sourceInvestigationConversationId: textOrNull(record['sourceInvestigationConversationId']) } : {}),
    ...(record['sourceInvestigationOnly'] !== undefined ? { sourceInvestigationOnly: flagOf(record['sourceInvestigationOnly']) } : {}),
    permissionMode: launch === null ? null : textOrNull(launch['permissionMode']),
    modelProvider: launch === null ? null : textOrNull(launch['modelProvider']),
    model: launch === null ? null : textOrNull(launch['model']),
    updatedAt: numberOf(record['updatedAt'], 0)
  }
}

// Each status's moves by hand: only ever to done, accepting a result or closing one finished some
// other way (protocol's manualMoves).
const MANUAL_MOVES: Record<string, string[]> = {
  pending: ['done'],
  running: ['done'],
  review: ['done'],
  done: [],
  abandoned: []
}

// null when the move is the user's to make, else invalid-transition (protocol's checkMove).
export function checkMove(task: Task, to: string): string | null {
  const moves = MANUAL_MOVES[task.status]
  return moves !== undefined && moves.indexOf(to) >= 0 ? null : 'invalid-transition'
}

// Any task not yet accepted can be given up (protocol's checkCancel): task-done · task-cancelled.
export function checkCancel(task: Task): string | null {
  if (task.status === 'done') return 'task-done'
  return task.status === 'abandoned' ? 'task-cancelled' : null
}

// Only an accepted dependency counts: one under review may have failed (protocol's startKind).
function onlyPlans(dependencies: Task[]): boolean {
  return !dependencies.every((each: Task) => each.status === 'done')
}

// A mode other than planning waits until what the task builds on is done (protocol's checkStartMode).
export function checkStartMode(dependencies: Task[], mode: string): string | null {
  return mode !== 'plan' && onlyPlans(dependencies) ? 'dependencies-unfinished' : null
}

// Why a task does not start, or null when it does (protocol's checkStart, less the saved agent's
// check, which core makes as it starts the task).
// not-pending · missing-repo · missing-agent · dependencies-unfinished · planning
export function checkStart(task: Task, dependencies: Task[]): string | null {
  if (task.status !== 'pending') return 'not-pending'
  if (task.sourceInvestigationOnly || task.repos.length === 0) return 'missing-repo'
  if (task.agent === null) return 'missing-agent'
  if (task.squadId !== null && onlyPlans(dependencies)) return 'dependencies-unfinished'
  return task.conversationId !== null && onlyPlans(dependencies) ? 'planning' : null
}

function finished(status: string): boolean {
  return status === 'review' || status === 'done'
}

// Finished work picked up again with the next message of its chat (protocol's checkContinue).
// not-done · missing-repo · missing-agent · blocked
export function checkContinue(task: Task, dependencies: Task[]): string | null {
  if (!finished(task.status)) return 'not-done'
  if (task.repos.length === 0) return 'missing-repo'
  if (task.agent === null) return 'missing-agent'
  return dependencies.some((each: Task) => each.status !== 'done') ? 'blocked' : null
}

// Whether a message to a task's chat goes on with it (protocol's checkChatResume).
// no-chat · abandoned · not-done · missing-repo · missing-agent · blocked
export function checkChatResume(task: Task, dependencies: Task[]): string | null {
  if (task.conversationId === null) return 'no-chat'
  if (task.status === 'abandoned') return 'abandoned'
  if (finished(task.status)) return checkContinue(task, dependencies)
  if (task.repos.length === 0) return 'missing-repo'
  return task.agent !== null ? null : 'missing-agent'
}

export function taskStatusName(status: string): string {
  return say(`task_status_${status}`)
}

// A task's primary project, as the board's rows name it; '' for none.
export function taskProject(task: Task): string {
  return task.repos.length > 0 ? folderName(task.repos[0]) : ''
}
