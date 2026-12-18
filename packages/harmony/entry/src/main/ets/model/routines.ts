import { flagOf, numberOf, numberOrNull, recordOrNull, textOf, textOrNull } from '../link/json'
import type { JsonValue } from '../link/json'
import { say } from './words'
import { conversationAsking, conversationWaiting } from './conversation'
import type { Conversation } from './conversation'

// The computer's routines as a phone is given them (protocol's RoutineSummary from mobile.routines,
// ScheduledRun from routines.runs), and how the Android app's routines.ts words their runs.

export interface RoutineRun {
  id: string
  // waiting, starting, started, failed or cancelled (protocol's ScheduleStatus)
  status: string
  // completed, failed, interrupted or awaiting once a started run's turn ended or waits; null else
  outcome: string | null
  error: string | null
  conversationId: string | null
  createdAt: number
  dueAt: number | null
  finishedAt: number | null
  // The run's last reply, in a run's history only; null in a summary.
  result: string | null
}

export interface RoutineSummary {
  id: string
  title: string
  enabled: boolean
  // new or reuse
  conversationMode: string
  conversationId: string | null
  lastRun: RoutineRun | null
  // The saved agent it runs as; null for a bare agent's, and from an older computer that does not say.
  profileId: string | null
}

const STATUSES = ['waiting', 'starting', 'started', 'failed', 'cancelled']
const OUTCOMES = ['completed', 'failed', 'interrupted', 'awaiting']

// As protocol reads them: a status it does not know is cancelled, an outcome it does not know none.
export function parseRoutineRun(value: JsonValue | undefined): RoutineRun | null {
  const record = recordOrNull(value)
  if (record === null) return null
  const id = textOrNull(record['id'])
  if (id === null) return null
  const status = textOf(record['status'], 'cancelled')
  const outcome = textOrNull(record['outcome'])
  return {
    id: id,
    status: STATUSES.indexOf(status) >= 0 ? status : 'cancelled',
    outcome: outcome !== null && OUTCOMES.indexOf(outcome) >= 0 ? outcome : null,
    error: textOrNull(record['error']),
    conversationId: textOrNull(record['conversationId']),
    createdAt: numberOf(record['createdAt'], 0),
    dueAt: numberOrNull(record['dueAt']),
    finishedAt: numberOrNull(record['finishedAt']),
    result: textOrNull(record['result'])
  }
}

export function parseRoutineRuns(value: JsonValue | undefined): RoutineRun[] | null {
  if (!Array.isArray(value)) return null
  const out: RoutineRun[] = []
  for (const raw of value) {
    const run = parseRoutineRun(raw)
    if (run !== null) out.push(run)
  }
  return out
}

export function parseRoutine(value: JsonValue | undefined): RoutineSummary | null {
  const record = recordOrNull(value)
  if (record === null) return null
  const id = textOrNull(record['id'])
  if (id === null) return null
  return {
    id: id,
    title: textOf(record['title'], ''),
    enabled: flagOf(record['enabled']),
    conversationMode: record['conversationMode'] === 'reuse' ? 'reuse' : 'new',
    conversationId: textOrNull(record['conversationId']),
    lastRun: parseRoutineRun(record['lastRun']),
    profileId: textOrNull(record['profileId'])
  }
}

// One at a time, so one a newer core describes differently drops alone; null for no list at all.
export function parseRoutines(value: JsonValue | undefined): RoutineSummary[] | null {
  if (!Array.isArray(value)) return null
  const out: RoutineSummary[] = []
  for (const raw of value) {
    const routine = parseRoutine(raw)
    if (routine !== null) out.push(routine)
  }
  return out
}

// Those that run as a saved agent; from a computer that does not say which, none.
export function routinesOf(routines: RoutineSummary[], profileId: string): RoutineSummary[] {
  return routines.filter((routine: RoutineSummary) => routine.profileId === profileId)
}

// How a run stands: waiting, starting, running, completed, failed, interrupted, awaiting,
// cancelled, or skipped (cancelled because the one before it still ran).
export function runStatus(run: RoutineRun): string {
  if (run.status === 'cancelled' && run.error === 'previous-running') return 'skipped'
  return run.status === 'started' ? run.outcome ?? 'running' : run.status
}

export function runStatusLabel(run: RoutineRun): string {
  switch (runStatus(run)) {
    case 'waiting': return say('run_waiting')
    case 'starting': return say('run_starting')
    case 'running': return say('run_running')
    case 'completed': return say('state_done')
    case 'failed': return say('state_failed')
    case 'interrupted': return say('run_interrupted')
    case 'awaiting': return say('run_awaiting')
    case 'skipped': return say('run_skipped')
    default: return say('run_cancelled')
  }
}

// The colour a run's word is in: waiting, running, danger, success or muted.
export function runTone(run: RoutineRun): string {
  const status = runStatus(run)
  if (status === 'awaiting') return 'waiting'
  if (status === 'running' || status === 'starting') return 'running'
  if (status === 'failed') return 'danger'
  return status === 'completed' ? 'success' : 'muted'
}

// While the last run is still at work the computer refuses another, so none is offered.
export function runUnderWay(run: RoutineRun | null): boolean {
  if (run === null) return false
  const status = runStatus(run)
  return status === 'running' || status === 'starting' || status === 'awaiting'
}

// Whether a run has more to show than its row: a result, an error, or a conversation of its own.
export function runHasDetail(run: RoutineRun): boolean {
  const status = runStatus(run)
  return (run.result !== null && run.result.length > 0) || (run.error !== null && status !== 'skipped') ||
    (run.conversationId !== null && run.conversationId !== run.id)
}

// The time on its schedule the run stands for, else when it was made.
export function runAt(run: RoutineRun): number {
  return run.dueAt ?? run.createdAt
}

function twoDigits(value: number): string {
  return value < 10 ? `0${value}` : `${value}`
}

// The date and time, in the phone's own zone.
export function runTime(run: RoutineRun): string {
  const at = new Date(runAt(run))
  return say('run_time', at.getFullYear(), at.getMonth() + 1, at.getDate(), `${twoDigits(at.getHours())}:${twoDigits(at.getMinutes())}`)
}

export function runError(run: RoutineRun): string | null {
  if (run.error === 'conversation-archived') return say('routine_conversation_archived')
  return run.error === 'previous-running' ? null : run.error
}

export function routineModeText(routine: RoutineSummary): string {
  return routine.conversationMode === 'reuse' ? say('routine_reuse') : say('routine_new')
}

// A run's conversation, reached from its routine rather than the main list; one waiting on the user
// stays listed, and an older computer, which offers no routines, lists them all.
export function groupedUnderRoutine(conversation: Conversation, routineIds: Set<string>): boolean {
  return conversation.routineId !== null && routineIds.has(conversation.routineId) &&
    !conversationWaiting(conversation) && !conversationAsking(conversation)
}
