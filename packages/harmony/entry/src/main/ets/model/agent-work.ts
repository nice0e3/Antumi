import { flagOf, numberOf, recordOrNull, recordsOf, textOf, textOrNull } from '../link/json'
import type { JsonRecord, JsonValue } from '../link/json'
import type { Conversation } from './conversation'
import { TASK_STATUSES, taskStatusName } from './task'
import { say } from './words'

// What a saved agent has on its hands (protocol's agent-work.ts, from agentProfiles.work), grouped
// as the Android app's agent-work.ts groups it for the agent's page: what waits on the user, then
// what is under way, pulled up into one list; the rest in their own groups; finished tasks last.
// Each piece is read into one row's worth: its title, its line, its mark and what it opens.

export interface WorkEntry {
  // task, thread, call, handedOut or run
  kind: string
  key: string
  title: string
  line: string
  // waiting or running while it waits on the user or is under way; '' when it does neither
  active: string
  // The mark it leads with: a task's status for a task (taskGlyph), else a conversation's.
  glyph: string
  taskGlyph: boolean
  at: number
  // What it stands for, as each kind has it (entryTarget).
  taskId: string | null
  conversationId: string | null
  parentId: string | null
}

export interface AgentWork {
  open: WorkEntry[]
  threads: WorkEntry[]
  calls: WorkEntry[]
  handedOut: WorkEntry[]
  runs: WorkEntry[]
  done: WorkEntry[]
}

export interface WorkSections {
  onHands: WorkEntry[]
  tasks: WorkEntry[]
  threads: WorkEntry[]
  calls: WorkEntry[]
  handedOut: WorkEntry[]
  runs: WorkEntry[]
  done: WorkEntry[]
}

function entry(kind: string, key: string, title: string, line: string, active: string, glyph: string, at: number): WorkEntry {
  return { kind: kind, key: key, title: title, line: line, active: active, glyph: glyph, taskGlyph: kind === 'task', at: at, taskId: null, conversationId: null, parentId: null }
}

function taskEntry(task: JsonRecord): WorkEntry | null {
  const id = textOrNull(task['id'])
  if (id === null) return null
  const read = textOf(task['status'], 'pending')
  const status = TASK_STATUSES.indexOf(read) >= 0 ? read : 'pending'
  const awaiting = flagOf(task['awaitingInput'])
  const active = awaiting || status === 'review' ? 'waiting' : status === 'running' ? 'running' : ''
  const made = entry('task', `task:${id}`, textOf(task['title'], ''), awaiting ? say('work_awaiting') : taskStatusName(status), active, status, numberOf(task['updatedAt'], 0))
  made.taskId = id
  return made
}

// A delegated member's state, as its work entry and the 委派 page name it.
export function delegationStateName(state: string): string {
  switch (state) {
    case 'queued': return say('delegation_queued')
    case 'starting': return say('delegation_starting')
    case 'running': return say('run_running')
    case 'awaiting': return say('run_awaiting')
    case 'completed': return say('state_done')
    case 'failed': return say('state_failed')
    case 'cancelled': return say('run_cancelled')
    default: return state
  }
}

function callEntry(call: JsonRecord): WorkEntry | null {
  const id = textOrNull(call['id'])
  const conversationId = textOrNull(call['conversationId'])
  if (id === null || conversationId === null) return null
  const state = textOf(call['state'], '')
  const active = state === 'awaiting' ? 'waiting' : state === 'queued' || state === 'starting' || state === 'running' ? 'running' : ''
  const settled = state === 'completed' ? 'done' : state === 'failed' ? 'failed' : 'idle'
  const parentTitle = textOf(call['parentTitle'], '')
  const line = parentTitle.length > 0 ? `${delegationStateName(state)} · ${say('work_asked_by', parentTitle)}` : delegationStateName(state)
  const made = entry('call', `call:${id}`, textOf(call['instruction'], ''), line, active, active.length > 0 ? active : settled, numberOf(call['updatedAt'], 0))
  made.conversationId = conversationId
  return made
}

// How a routine's run of it went, in a word, as the computer says it.
export function workRunText(status: string, outcome: string | null): string {
  switch (status) {
    case 'waiting':
    case 'starting':
      return say('run_waiting')
    case 'failed':
      return say('work_run_not_started')
    case 'cancelled':
      return say('work_run_skipped')
  }
  if (outcome === 'completed') return say('state_done')
  if (outcome === 'failed') return say('state_failed')
  if (outcome === 'interrupted') return say('work_run_interrupted')
  if (outcome === 'awaiting') return say('run_awaiting')
  return say('run_running')
}

const RUN_STATUSES = ['waiting', 'starting', 'started', 'failed', 'cancelled']
const RUN_OUTCOMES = ['completed', 'failed', 'interrupted', 'awaiting']

function runEntry(run: JsonRecord): WorkEntry | null {
  const id = textOrNull(run['id'])
  if (id === null) return null
  // As protocol reads them: a status it does not know is cancelled, an outcome it does not know none.
  const read = textOf(run['status'], 'cancelled')
  const status = RUN_STATUSES.indexOf(read) >= 0 ? read : 'cancelled'
  const told = textOrNull(run['outcome'])
  const outcome = told !== null && RUN_OUTCOMES.indexOf(told) >= 0 ? told : null
  const waits = status === 'started' && outcome === 'awaiting'
  const active = waits ? 'waiting' : status === 'started' && outcome === null ? 'running' : ''
  const settled = outcome === 'completed' ? 'done' : outcome === 'failed' || status === 'failed' ? 'failed' : 'idle'
  const made = entry('run', `run:${id}`, textOf(run['title'], ''), workRunText(status, outcome), active, active.length > 0 ? active : settled, numberOf(run['at'], 0))
  made.conversationId = textOrNull(run['conversationId'])
  return made
}

function threadEntry(thread: JsonRecord): WorkEntry | null {
  const conversationId = textOrNull(thread['conversationId'])
  if (conversationId === null) return null
  const active = flagOf(thread['awaiting']) ? 'waiting' : flagOf(thread['working']) ? 'running' : ''
  const made = entry('thread', `thread:${conversationId}`, textOf(thread['title'], ''), `${textOf(thread['asker'], '')} · ${textOf(thread['place'], '')}`,
    active, active.length > 0 ? active : 'idle', numberOf(thread['updatedAt'], 0))
  made.conversationId = conversationId
  return made
}

// Where something it handed out stands, in a word: on the user (to answer or accept), on its own
// answer, or at work.
export function handedOutText(waits: string): string {
  if (waits === 'owner') return say('work_awaiting')
  if (waits === 'review') return say('task_status_review')
  if (waits === 'caller') return say('handed_out_caller')
  return say('task_status_running')
}

function handedOutEntry(item: JsonRecord): WorkEntry | null {
  const id = textOrNull(item['id'])
  const parentId = textOrNull(item['parentId'])
  if (id === null || parentId === null) return null
  const waits = textOf(item['waits'], 'running')
  const active = waits === 'owner' || waits === 'review' ? 'waiting' : waits === 'running' ? 'running' : ''
  const line = `${handedOutText(waits)} · ${say('work_handed_out_to', textOf(item['name'], ''), textOf(item['parentTitle'], ''))}`
  const made = entry('handedOut', `handedOut:${textOf(item['kind'], '')}:${id}`, textOf(item['title'], ''), line, active, active.length > 0 ? active : 'idle', numberOf(item['updatedAt'], 0))
  made.taskId = textOrNull(item['taskId'])
  made.conversationId = textOrNull(item['conversationId'])
  made.parentId = parentId
  return made
}

function entries(value: JsonValue | undefined, read: (record: JsonRecord) => WorkEntry | null): WorkEntry[] {
  const out: WorkEntry[] = []
  for (const record of recordsOf(value)) {
    const made = read(record)
    if (made !== null) out.push(made)
  }
  return out
}

// null where the computer did not answer with work; a piece it describes differently drops alone.
export function parseAgentWork(value: JsonValue | undefined): AgentWork | null {
  const record = recordOrNull(value)
  if (record === null) return null
  const tasks = entries(record['tasks'], taskEntry)
  return {
    open: tasks.filter((each: WorkEntry) => each.glyph !== 'done'),
    threads: entries(record['threads'], threadEntry),
    calls: entries(record['calls'], callEntry),
    handedOut: entries(record['handedOut'], handedOutEntry),
    runs: entries(record['runs'], runEntry),
    done: tasks.filter((each: WorkEntry) => each.glyph === 'done')
  }
}

function settled(list: WorkEntry[]): WorkEntry[] {
  return list.filter((each: WorkEntry) => each.active.length === 0)
}

export function workSections(work: AgentWork): WorkSections {
  const all = work.open.concat(work.threads, work.calls, work.handedOut, work.runs)
  return {
    onHands: all.filter((each: WorkEntry) => each.active === 'waiting').concat(all.filter((each: WorkEntry) => each.active === 'running')),
    tasks: settled(work.open),
    threads: settled(work.threads),
    calls: settled(work.calls),
    handedOut: settled(work.handedOut),
    runs: settled(work.runs),
    done: work.done
  }
}

export function workEmpty(work: AgentWork): boolean {
  return work.open.length + work.done.length + work.threads.length + work.calls.length + work.handedOut.length + work.runs.length === 0
}

// What a row opens: a task's page, a conversation the phone holds, or a delegated member's
// conversation, which is fetched first (member). null: nothing to open.
export interface WorkTarget {
  // task, chat or member
  kind: string
  id: string
}

export function entryTarget(item: WorkEntry, conversations: Map<string, Conversation>): WorkTarget | null {
  if (item.kind === 'task' && item.taskId !== null) return { kind: 'task', id: item.taskId }
  if (item.kind === 'call' && item.conversationId !== null) return { kind: 'member', id: item.conversationId }
  if (item.kind === 'handedOut') {
    if (item.taskId !== null) return { kind: 'task', id: item.taskId }
    if (item.conversationId !== null) return { kind: conversations.has(item.conversationId) ? 'chat' : 'member', id: item.conversationId }
    return item.parentId !== null && conversations.has(item.parentId) ? { kind: 'chat', id: item.parentId } : null
  }
  if ((item.kind === 'thread' || item.kind === 'run') && item.conversationId !== null && conversations.has(item.conversationId)) {
    return { kind: 'chat', id: item.conversationId }
  }
  return null
}

// What of the conversations would change what an agent handed out, as one string to compare: a
// member's turn starts, ends or asks, with nothing on the board moving.
export function handedOutKey(conversations: Iterable<Conversation>): string {
  const keys: string[] = []
  for (const conversation of conversations) {
    if (conversation.parentId === null) continue
    keys.push(`${conversation.id}:${conversation.turn ?? ''}:${conversation.request !== null ? 1 : 0}:${conversation.archived ? 1 : 0}`)
  }
  return keys.sort().join(',')
}
