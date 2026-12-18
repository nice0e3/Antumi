import {
  isHelper, isLocked, squadWorkActive,
  type AgentKind, type Conversation, type DanmakuEventKind, type DanmakuMode,
  type DanmakuSnapshot, type Discussion, type SquadRun, type Task
} from '@antumi/protocol'
import { doingText, memberProgress } from './squad-progress'
import { agentLabel } from './labels'
import type { DanmakuScope } from './danmaku-preferences'
import type { Section } from './core-store'

export type DanmakuJumpTarget =
  | { kind: 'task'; id: string }
  | { kind: 'conversation'; id: string }
  | { kind: 'discussion'; id: string }

export type DanmakuActivity = {
  key: string
  mode: DanmakuMode
  title: string
  agent?: AgentKind
  actor?: string
  action: string | null
  state: 'running' | 'awaiting' | 'completed' | 'failed'
  elapsedSec: number
  extra?: string
  conversationId?: string
  // Distinct identifier for the current confirmation prompt (detects back-to-back or multi-member waits).
  awaitingId?: string
  // Last settled turn id (detects fast turns that start and finish within one observe throttle window).
  turnId?: string
  target: DanmakuJumpTarget
  isCurrent: boolean
}

export type DanmakuEvent = {
  id: string
  kind: DanmakuEventKind
  activity: DanmakuActivity
  recentDone: string[]
  // True when a background item outside the active view needs an explicit reminder.
  fromBackground: boolean
  at: number
}

// Something finished or now waits on the user: worth telling them even after they were away.
export const SETTLED_DANMAKU_KINDS = ['awaiting', 'failed', 'completed'] as const satisfies readonly DanmakuEventKind[]
export type SettledDanmakuKind = (typeof SETTLED_DANMAKU_KINDS)[number]
export const isSettledDanmakuKind = (kind: DanmakuEventKind): kind is SettledDanmakuKind => SETTLED_DANMAKU_KINDS.some((each) => each === kind)

export type DanmakuCoreSlice = {
  section: Section
  selectedId: string | null
  selectedConversationId: string | null
  selectedDiscussionId: string | null
  splitPanes: readonly string[]
  tasks: Readonly<Record<string, Task>>
  conversations: Readonly<Record<string, Conversation>>
  squadRuns: Readonly<Record<string, SquadRun>>
  discussions: Readonly<Record<string, Discussion>>
}

function clampText(text: string | null | undefined, limit: number): string {
  const cleaned = (text ?? '').replace(/\s+/g, ' ').trim()
  return [...cleaned].slice(0, limit).join('').trim()
}

function currentIds(slice: DanmakuCoreSlice): { tasks: Set<string>; conversations: Set<string>; discussions: Set<string> } {
  const tasks = new Set<string>()
  const conversations = new Set<string>()
  const discussions = new Set<string>()

  if (slice.section === 'tasks' && slice.selectedId) {
    tasks.add(slice.selectedId)
    const convId = slice.tasks[slice.selectedId]?.conversationId
    if (convId) conversations.add(convId)
  } else if (slice.section === 'discussions' && slice.selectedDiscussionId) {
    discussions.add(slice.selectedDiscussionId)
  } else if (slice.section === 'conversations') {
    if (slice.selectedConversationId) conversations.add(slice.selectedConversationId)
    for (const id of slice.splitPanes) conversations.add(id)
    // Include delegated child conversations belonging to active panes.
    for (const conv of Object.values(slice.conversations)) {
      if (conv.parentConversationId && conversations.has(conv.parentConversationId)) conversations.add(conv.id)
    }
  }
  return { tasks, conversations, discussions }
}

function elapsedSince(startedAt: number | null | undefined, now: number): number {
  if (!startedAt || startedAt <= 0 || startedAt > now) return 0
  return Math.min(86_400, Math.floor((now - startedAt) / 1000))
}

// Each task's latest squad run, found in one pass over the runs rather than one per task.
export function latestSquadRuns(runs: Readonly<Record<string, SquadRun>>): Map<string, SquadRun> {
  const latest = new Map<string, SquadRun>()
  for (const run of Object.values(runs)) {
    const before = latest.get(run.taskId)
    if (!before || run.createdAt > before.createdAt) latest.set(run.taskId, run)
  }
  return latest
}

function requestAwaitingId(conv: Conversation | undefined, fallback: string): string {
  const req = conv?.chat?.request
  if (req && !req.async) return `${conv.id}:${req.requestId}`
  return conv ? `${conv.id}:${fallback}` : fallback
}

function conversationState(conv: Conversation): DanmakuActivity['state'] | null {
  const turn = conv.chat?.turn
  if (conv.sessionId && turn === 'awaiting') return 'awaiting'
  if (conv.sessionId && (turn === 'running' || conv.starting)) return 'running'
  if (conv.lastTurn?.state === 'failed') return 'failed'
  if (conv.lastTurn?.state === 'completed') return 'completed'
  return null
}

// Collects every live or recently-settled work item across conversations, tasks, delegations, squads and group chats.
export function collectActivities(slice: DanmakuCoreSlice, scope: DanmakuScope, now: number): Map<string, DanmakuActivity> {
  const active = currentIds(slice)
  const map = new Map<string, DanmakuActivity>()
  const claimedConversations = new Set<string>()

  // 1. Group chats (Discussions)
  for (const discussion of Object.values(slice.discussions)) {
    if (discussion.archivedAt != null) continue
    for (const member of discussion.members) claimedConversations.add(member.conversationId)
    const isCurrent = active.discussions.has(discussion.id)
    if (scope === 'current' && !isCurrent) continue

    const awaiting = discussion.members.find((m) => m.status === 'awaiting')
    const working = discussion.members.filter((m) => m.status === 'working')
    let state: DanmakuActivity['state'] | null = null
    let action: string | null = null
    let actor: string | undefined
    let agent: AgentKind | undefined
    let awaitingId: string | undefined

    if (awaiting) {
      state = 'awaiting'
      actor = awaiting.name
      agent = awaiting.agent
      const waitingConv = slice.conversations[awaiting.conversationId]
      action = waitingConv?.chat?.request?.title ?? `${awaiting.name}`
      awaitingId = requestAwaitingId(waitingConv, `${awaiting.id}:${action}`)
    } else if (discussion.state === 'running' || working.length > 0) {
      state = 'running'
      const first = working[0] ?? discussion.members[0]
      actor = first?.name
      agent = first?.agent
      const conv = first ? slice.conversations[first.conversationId] : undefined
      const doing = doingText(conv?.chat?.doing)
      action = doing ?? (discussion.step === 'summary' ? 'summary' : `${working.map((m) => m.name).join(' / ') || first?.name || ''}`)
    } else if (discussion.state === 'done') {
      state = 'completed'
      const chair = discussion.members.find((m) => m.id === discussion.chairId) ?? discussion.members[0]
      actor = chair?.name
      agent = chair?.agent
      action = 'summary'
    }

    if (!state) continue
    const roundLabel = discussion.step === 'summary'
      ? 'summary'
      : `R${Math.max(1, discussion.round)}/${discussion.maxRounds}`
    map.set(`discussion:${discussion.id}`, {
      key: `discussion:${discussion.id}`,
      mode: 'discussion',
      title: clampText(discussion.title || discussion.topic, 80) || 'Group chat',
      agent,
      actor: clampText(actor, 60) || undefined,
      action: clampText(action, 100) || null,
      state,
      elapsedSec: elapsedSince(discussion.updatedAt, now),
      extra: roundLabel,
      conversationId: awaiting?.conversationId ?? working[0]?.conversationId,
      ...(awaitingId ? { awaitingId } : {}),
      target: { kind: 'discussion', id: discussion.id },
      isCurrent
    })
  }

  // 2. Tasks (Single-agent tasks & Squad tasks)
  const runs = latestSquadRuns(slice.squadRuns)
  for (const task of Object.values(slice.tasks)) {
    if (task.conversationId) claimedConversations.add(task.conversationId)
    const run = task.squadId ? runs.get(task.id) ?? null : null
    if (run) {
      if (run.leaderConversationId) claimedConversations.add(run.leaderConversationId)
      for (const work of run.works) {
        if (work.conversationId) claimedConversations.add(work.conversationId)
      }
    }

    const isCurrent = active.tasks.has(task.id) || (task.conversationId ? active.conversations.has(task.conversationId) : false)
    if (scope === 'current' && !isCurrent) continue

    if (run) {
      const progress = memberProgress(run, slice.conversations)
      const asking = progress.find((m) => m.state === 'awaiting')
      const busy = progress.filter((m) => m.state === 'running' || m.state === 'starting')
      const doneWorks = run.works.filter((w) => w.state === 'completed').length
      const totalWorks = run.works.length
      let state: DanmakuActivity['state'] | null = null
      let actor: string | undefined
      let agent: AgentKind | undefined
      let action: string | null = null
      let convId: string | undefined
      let awaitingId: string | undefined

      if (asking) {
        state = 'awaiting'
        actor = asking.member.name
        agent = asking.member.agent
        action = asking.detail
        convId = asking.conversationId ?? undefined
        const askingConv = convId ? slice.conversations[convId] : undefined
        awaitingId = requestAwaitingId(askingConv, `${asking.member.id}:${action ?? ''}`)
      } else if (run.state === 'running' && (busy.length > 0 || run.works.some(squadWorkActive))) {
        state = 'running'
        const lead = busy.find((m) => !m.leader && m.detail) ?? busy[0] ?? progress[0]
        actor = lead?.member.name
        agent = lead?.member.agent
        action = lead?.detail ?? null
        convId = lead?.conversationId ?? run.leaderConversationId ?? undefined
      } else if (run.state === 'review' || task.status === 'review' || task.status === 'done') {
        state = 'completed'
        const leader = run.squad.members.find((m) => m.id === run.squad.leaderId)
        actor = leader?.name
        agent = leader?.agent
        action = run.summary ? clampText(run.summary, 80) : null
        convId = run.leaderConversationId ?? undefined
      } else if (run.works.some((w) => w.state === 'failed')) {
        state = 'failed'
        const failedWork = run.works.findLast((w) => w.state === 'failed')
        const member = run.squad.members.find((m) => m.id === failedWork?.memberId)
        actor = member?.name
        agent = member?.agent
        action = failedWork?.error ?? null
      }

      if (!state) continue
      map.set(`task:${task.id}`, {
        key: `task:${task.id}`,
        mode: 'squad',
        title: clampText(task.title, 80) || 'Squad task',
        agent,
        actor: clampText(actor, 60) || undefined,
        action: clampText(action, 100) || null,
        state,
        elapsedSec: elapsedSince(run.createdAt, now),
        extra: totalWorks > 0 ? `${doneWorks}/${totalWorks}` : run.squad.name,
        conversationId: convId,
        ...(awaitingId ? { awaitingId } : {}),
        target: { kind: 'task', id: task.id },
        isCurrent
      })
      continue
    }

    const conv = task.conversationId ? slice.conversations[task.conversationId] : undefined
    if (!conv) continue
    const state = conversationState(conv)
    if (!state) continue
    const action = state === 'awaiting'
      ? conv.chat?.request?.title ?? null
      : doingText(conv.chat?.doing)
    const awaitingId = state === 'awaiting' ? requestAwaitingId(conv, action ?? '') : undefined
    const turnId = conv.lastTurn?.id
    map.set(`task:${task.id}`, {
      key: `task:${task.id}`,
      mode: 'task',
      title: clampText(task.title, 80) || 'Task',
      agent: conv.agent,
      actor: clampText(conv.profile?.name ?? agentLabel(conv.agent), 60) || undefined,
      action: clampText(action, 100) || null,
      state,
      elapsedSec: elapsedSince(conv.chat?.turnStartedAt ?? conv.updatedAt, now),
      extra: task.status,
      conversationId: conv.id,
      ...(awaitingId ? { awaitingId } : {}),
      ...(turnId ? { turnId } : {}),
      target: { kind: 'task', id: task.id },
      isCurrent
    })
  }

  // 3. Free conversations & delegations
  for (const conv of Object.values(slice.conversations)) {
    if (conv.archivedAt != null || isHelper(conv) || isLocked(conv) || claimedConversations.has(conv.id)) continue
    const isDelegated = Boolean(conv.parentConversationId)
    const isCurrent = active.conversations.has(conv.id) || (conv.parentConversationId ? active.conversations.has(conv.parentConversationId) : false)
    if (scope === 'current' && !isCurrent) continue

    const state = conversationState(conv)
    if (!state) continue
    const action = state === 'awaiting'
      ? conv.chat?.request?.title ?? null
      : doingText(conv.chat?.doing)
    const awaitingId = state === 'awaiting' ? requestAwaitingId(conv, action ?? '') : undefined
    const turnId = conv.lastTurn?.id
    const parent = conv.parentConversationId ? slice.conversations[conv.parentConversationId] : undefined
    const title = isDelegated && parent ? parent.title || conv.title : conv.title
    const openDelegations = conv.delegation?.open ?? 0
    map.set(`conversation:${conv.id}`, {
      key: `conversation:${conv.id}`,
      mode: isDelegated || openDelegations > 0 ? 'delegation' : 'conversation',
      title: clampText(title, 80) || agentLabel(conv.agent),
      agent: conv.agent,
      actor: clampText(conv.profile?.name ?? agentLabel(conv.agent), 60) || undefined,
      action: clampText(action, 100) || null,
      state,
      elapsedSec: elapsedSince(conv.chat?.turnStartedAt ?? conv.updatedAt, now),
      extra: openDelegations > 0 ? `${openDelegations} sub-agents` : undefined,
      conversationId: conv.id,
      ...(awaitingId ? { awaitingId } : {}),
      ...(turnId ? { turnId } : {}),
      target: { kind: 'conversation', id: conv.parentConversationId ?? conv.id },
      isCurrent
    })
  }

  return map
}

type Tracked = {
  state: DanmakuActivity['state']
  action: string | null
  extra?: string
  awaitingId?: string
  turnId?: string
  recentDone: string[]
}

// stateful diff tracker: remembers prior steps so commentary can say what just finished.
export class DanmakuActivityTracker {
  private readonly prev = new Map<string, Tracked>()
  private latest = new Map<string, DanmakuActivity>()
  private primed = false
  private seq = 0

  reset(): void {
    this.prev.clear()
    this.latest.clear()
    this.primed = false
  }

  observe(slice: DanmakuCoreSlice, scope: DanmakuScope, now = Date.now()): { events: DanmakuEvent[]; running: DanmakuActivity[]; activities: ReadonlyMap<string, DanmakuActivity> } {
    const current = collectActivities(slice, scope, now)
    this.latest = current
    const running = [...current.values()].filter((item) => item.state === 'running' || item.state === 'awaiting')

    // First snapshot primes baseline so opening Antumi never blasts historical finished tasks.
    if (!this.primed) {
      this.primed = true
      for (const [key, item] of current) {
        this.prev.set(key, {
          state: item.state,
          action: item.action,
          extra: item.extra,
          awaitingId: item.awaitingId,
          turnId: item.turnId,
          recentDone: []
        })
      }
      return { events: [], running, activities: current }
    }

    const events: DanmakuEvent[] = []
    for (const [key, item] of current) {
      const before = this.prev.get(key)
      const recentDone = before ? [...before.recentDone] : []
      let kind: DanmakuEventKind | null = null

      if (!before) {
        if (item.state === 'running') kind = 'started'
        else if (item.state === 'awaiting') kind = 'awaiting'
      } else {
        if (before.state !== 'running' && item.state === 'running') {
          kind = 'started'
        } else if (item.state === 'awaiting' && (before.state !== 'awaiting' || (item.awaitingId && item.awaitingId !== before.awaitingId))) {
          kind = 'awaiting'
        } else if (
          item.state === 'completed'
          && (before.state === 'running' || before.state === 'awaiting' || (item.turnId && before.turnId && item.turnId !== before.turnId))
        ) {
          if (before.action) pushDone(recentDone, before.action)
          kind = 'completed'
        } else if (
          item.state === 'failed'
          && (before.state === 'running' || before.state === 'awaiting' || (item.turnId && before.turnId && item.turnId !== before.turnId))
        ) {
          kind = 'failed'
        } else if (item.state === 'running' && item.mode === 'discussion' && item.extra && item.extra !== before.extra) {
          if (before.extra) pushDone(recentDone, before.extra)
          kind = 'round'
        } else if (item.state === 'running' && item.mode === 'squad' && item.extra && item.extra !== before.extra) {
          if (before.action) pushDone(recentDone, before.action)
          kind = 'progress'
        } else if (item.state === 'running' && item.action && item.action !== before.action) {
          if (before.action) pushDone(recentDone, before.action)
          kind = 'progress'
        }
      }

      this.prev.set(key, {
        state: item.state,
        action: item.action,
        extra: item.extra,
        awaitingId: item.awaitingId,
        turnId: item.turnId,
        recentDone
      })
      if (kind) {
        events.push({
          id: `dm-ev-${++this.seq}`,
          kind,
          activity: item,
          recentDone: [...recentDone],
          fromBackground: !item.isCurrent,
          at: now
        })
      }
    }

    // Forget vanished keys to keep memory bounded.
    for (const key of this.prev.keys()) {
      if (!current.has(key)) this.prev.delete(key)
    }

    return { events, running, activities: current }
  }

  stateOf(key: string): DanmakuActivity['state'] | null {
    return this.prev.get(key)?.state ?? null
  }

  activityOf(key: string): DanmakuActivity | null {
    return this.latest.get(key) ?? null
  }

  recentDoneFor(key: string): string[] {
    return [...(this.prev.get(key)?.recentDone ?? [])]
  }
}

function pushDone(list: string[], step: string): void {
  const cleaned = clampText(step, 80)
  if (!cleaned || list[list.length - 1] === cleaned) return
  list.push(cleaned)
  if (list.length > 2) list.shift()
}

export function toDanmakuSnapshot(activity: DanmakuActivity, kind: DanmakuEventKind, recentDone: readonly string[]): DanmakuSnapshot {
  return {
    mode: activity.mode,
    title: clampText(activity.title, 80) || 'Task',
    ...(activity.agent ? { agent: activity.agent } : {}),
    ...(activity.actor ? { actor: clampText(activity.actor, 60) } : {}),
    recentDone: recentDone.slice(-2).map((step) => clampText(step, 80)).filter(Boolean),
    ...(activity.action ? { currentAction: clampText(activity.action, 100) } : {}),
    elapsedSec: activity.elapsedSec,
    eventKind: kind,
    ...(activity.extra ? { extra: clampText(activity.extra, 80) } : {})
  }
}
