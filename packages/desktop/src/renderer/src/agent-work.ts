import { useEffect, useState } from 'react'
import type { AgentWork, Conversation } from '@antumi/protocol'
import { useCore } from './core-store'
import { t } from './i18n'

type WorkRun = AgentWork['runs'][number]

// Tasks change in bursts as one starts or is handed in; the list is asked for once they settle.
const SETTLE_MS = 300

export function useAgentWorkSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('agent-work') ?? false)
}

// What a saved agent has on its hands. core keeps nothing for it, so there is nothing to follow but
// what it is read from: asked once, each time the list comes into view, and as tasks change while
// it is `shown`. Null until core answers, and where core cannot say.
export function useAgentWork(profileId: string | null, shown: boolean): AgentWork | null {
  const rpc = useCore((s) => s.rpc)
  const supported = useAgentWorkSupported()
  const tasks = useCore((s) => (shown ? s.tasks : null))
  // Its open threads on chat platforms are conversations: asked again as one of them comes, goes,
  // or starts or stops working or waiting.
  const threads = useCore((s) => (shown ? openThreadsKey(s.conversations) : ''))
  // What its conversations handed out moves on without a task changing: a question, a member's turn.
  const [handedOut, setHandedOut] = useState(0)
  useEffect(() => {
    if (!rpc || !supported || !profileId || !shown) return
    const bump = () => setHandedOut((count) => count + 1)
    const off = [rpc.on('agentCalls.changed', bump), rpc.on('squadCalls.changed', bump), rpc.on('taskCalls.changed', bump)]
    return () => { for (const each of off) each() }
  }, [rpc, supported, profileId, shown])
  const [work, setWork] = useState<{ profileId: string; work: AgentWork } | null>(null)
  useEffect(() => {
    if (!rpc || !supported || !profileId) return
    let current = true
    const timer = setTimeout(() => {
      rpc.call('agentProfiles.work', { id: profileId }).then((found) => { if (current) setWork({ profileId, work: found }) }, () => {})
    }, SETTLE_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [rpc, supported, profileId, shown, tasks, threads, handedOut])
  return work && work.profileId === profileId ? work.work : null
}

// What of the conversations would change an agent's open threads, as one string to compare.
export function openThreadsKey(conversations: Record<string, Conversation>): string {
  return Object.values(conversations).filter((conversation) => conversation.channel?.open)
    .map((conversation) => [conversation.id, conversation.chat?.turn ?? '', conversation.chat?.request ? 1 : 0, conversation.archivedAt ?? ''].join(':')).sort().join(',')
}

// Whether its work section has anything to list: its routines' runs are listed with its routines,
// its threads on chat platforms with its connections.
export function hasWork(work: AgentWork): boolean {
  return work.tasks.length + work.calls.length + (work.handedOut?.length ?? 0) > 0
}

// What the section says of itself: how much is under way (running, or queued to start) and how
// much waits on the user (to approve, answer or accept), each counted once. All it handed out is
// listed only until it ends; what waits on its own answer is still its to do.
export function workCounts(work: AgentWork): { underWay: number; waiting: number } {
  let underWay = 0
  let waiting = 0
  const count = (waits: boolean) => { if (waits) waiting += 1; else underWay += 1 }
  for (const task of work.tasks) if (task.status === 'pending' || task.status === 'running' || task.status === 'review') count(task.status === 'review' || task.awaitingInput)
  for (const call of work.calls) count(call.state === 'awaiting')
  for (const item of work.handedOut ?? []) count(item.waits === 'owner' || item.waits === 'review')
  return { underWay, waiting }
}

// Where something it handed out stands, in a word: on the user (to approve, answer or accept), on
// its own answer, or at work.
export function workHandedOutText(waits: NonNullable<AgentWork['handedOut']>[number]['waits']): string {
  return waits === 'owner' ? t('AgentWork.awaiting') : waits === 'review' ? t('HandedOutTasks.review') : waits === 'caller' ? t('AgentWork.handedOutAsking') : t('AgentWork.running')
}

// Where a delegation to it stands, in a word.
export function workCallText(state: string): string {
  return state === 'queued' ? t('AgentWork.queued') : state === 'awaiting' ? t('AgentWork.awaiting') : t('AgentWork.running')
}

// How a routine's run of it went, in a word.
export function workRunText(run: Pick<WorkRun, 'status' | 'outcome'>): string {
  switch (run.status) {
    case 'waiting':
    case 'starting':
      return t('AgentWork.runWaiting')
    case 'failed':
      return t('AgentWork.runNotStarted')
    case 'cancelled':
      return t('AgentWork.runSkipped')
    case 'started':
      return run.outcome === 'completed' ? t('AgentWork.runCompleted') : run.outcome === 'failed' ? t('AgentWork.runFailed')
        : run.outcome === 'interrupted' ? t('AgentWork.runInterrupted') : run.outcome === 'awaiting' ? t('AgentWork.awaiting') : t('AgentWork.running')
  }
}
