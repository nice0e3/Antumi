import type { AgentWork, Conversation } from '@antumi/protocol'
import { strings } from './i18n'

type WorkTask = AgentWork['tasks'][number]
type WorkThread = NonNullable<AgentWork['threads']>[number]
type WorkCall = AgentWork['calls'][number]
type WorkRun = AgentWork['runs'][number]
type HandedOut = NonNullable<AgentWork['handedOut']>[number]

// What a saved agent has on its hands, grouped as its page on the computer shows them: open
// tasks, threads on chat platforms, delegations under way, its routines' latest runs, then the
// tasks finished. handedOut: what its conversations gave away and has not ended.
export function workGroups(work: AgentWork) {
  return {
    open: work.tasks.filter((task) => task.status !== 'done'),
    threads: work.threads ?? [],
    calls: work.calls,
    runs: work.runs,
    handedOut: work.handedOut ?? [],
    done: work.tasks.filter((task) => task.status === 'done')
  }
}

// Whether a piece of work waits on the user or is under way; null when it does neither.
export type WorkActive = 'waiting' | 'running' | null

export type WorkEntry =
  | { kind: 'task'; item: WorkTask; active: WorkActive }
  | { kind: 'thread'; item: WorkThread; active: WorkActive }
  | { kind: 'call'; item: WorkCall; active: WorkActive }
  | { kind: 'handedOut'; item: HandedOut; active: WorkActive }
  | { kind: 'run'; item: WorkRun; active: WorkActive }

function taskActive(task: WorkTask): WorkActive {
  return task.awaitingInput || task.status === 'review' ? 'waiting' : task.status === 'running' ? 'running' : null
}

function callActive(call: WorkCall): WorkActive {
  return call.state === 'awaiting' ? 'waiting' : call.state === 'queued' || call.state === 'starting' || call.state === 'running' ? 'running' : null
}

function runActive(run: WorkRun): WorkActive {
  return workRunWaits(run) ? 'waiting' : run.status === 'started' && run.outcome === null ? 'running' : null
}

// The same groups for the phone's agent page: what waits on the user, then what is under way,
// pulled up into one list; the rest stays in its own group.
export function workSections(work: AgentWork) {
  const groups = workGroups(work)
  const entries: WorkEntry[] = [
    ...groups.open.map((item) => ({ kind: 'task' as const, item, active: taskActive(item) })),
    ...groups.threads.map((item) => ({ kind: 'thread' as const, item, active: item.awaiting ? 'waiting' as const : item.working ? 'running' as const : null })),
    ...groups.calls.map((item) => ({ kind: 'call' as const, item, active: callActive(item) })),
    ...groups.handedOut.map((item) => ({ kind: 'handedOut' as const, item, active: workHandedOutWaits(item) ? 'waiting' as const : item.waits === 'running' ? 'running' as const : null })),
    ...groups.runs.map((item) => ({ kind: 'run' as const, item, active: runActive(item) }))
  ]
  const rest = (kind: WorkEntry['kind']) => entries.filter((entry) => entry.kind === kind && entry.active === null)
  return {
    onHands: [...entries.filter((entry) => entry.active === 'waiting'), ...entries.filter((entry) => entry.active === 'running')],
    tasks: rest('task'), threads: rest('thread'), calls: rest('call'), handedOut: rest('handedOut'), runs: rest('run'),
    done: groups.done
  }
}

export function workEmpty(work: AgentWork): boolean {
  return work.tasks.length + work.calls.length + work.runs.length + (work.threads?.length ?? 0) + (work.handedOut?.length ?? 0) === 0
}

// How a routine's run of it went, in a word, as the computer says it.
export function workRunText(run: Pick<WorkRun, 'status' | 'outcome'>): string {
  const words = strings.workRun
  switch (run.status) {
    case 'waiting':
    case 'starting':
      return words.waiting
    case 'failed':
      return words.notStarted
    case 'cancelled':
      return words.skipped
    case 'started':
      return run.outcome === 'completed' ? words.completed : run.outcome === 'failed' ? words.failed
        : run.outcome === 'interrupted' ? words.interrupted : run.outcome === 'awaiting' ? words.awaiting : words.running
  }
}

// Whether a run waits on the user, tinted so.
export function workRunWaits(run: Pick<WorkRun, 'status' | 'outcome'>): boolean {
  return run.status === 'started' && run.outcome === 'awaiting'
}

// Where something it handed out stands, in a word, as the computer says it: on the user (to
// answer or accept), on its own answer, or at work.
export function workHandedOutText(waits: HandedOut['waits']): string {
  const words = strings.workHandedOutStates
  return waits === 'owner' ? words.owner : waits === 'review' ? words.review : waits === 'caller' ? words.caller : words.running
}

// Whether it waits on the user, tinted so.
export function workHandedOutWaits(item: Pick<HandedOut, 'waits'>): boolean {
  return item.waits === 'owner' || item.waits === 'review'
}

// What a row opens: the board task of a task or team, else the member's conversation, else the
// conversation that handed it out. A member the phone has not loaded is fetched by its id.
export type HandedOutTarget = { kind: 'task'; id: string } | { kind: 'chat'; id: string } | { kind: 'member'; id: string }

export function handedOutTarget(item: Pick<HandedOut, 'taskId' | 'conversationId' | 'parentId'>, conversations: Readonly<Record<string, Conversation>>): HandedOutTarget | null {
  if (item.taskId) return { kind: 'task', id: item.taskId }
  if (item.conversationId) return conversations[item.conversationId] ? { kind: 'chat', id: item.conversationId } : { kind: 'member', id: item.conversationId }
  return conversations[item.parentId] ? { kind: 'chat', id: item.parentId } : null
}

// What of the conversations would change what an agent handed out, as one string to compare: a
// member's turn starts, ends or asks, with nothing on the board moving.
export function handedOutKey(conversations: Readonly<Record<string, Conversation>>): string {
  return Object.values(conversations).filter((conversation) => conversation.parentConversationId)
    .map((conversation) => [conversation.id, conversation.chat?.turn ?? '', conversation.chat?.request ? 1 : 0, conversation.archivedAt ?? ''].join(':')).sort().join(',')
}
