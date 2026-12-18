import { useMemo } from 'react'
import type { AgentProfile, Conversation, Routine, Task, TaskCall } from '@antumi/protocol'
import { agentHome, useAgentHomeSupported } from './agent-home'
import { conversationGlyph, conversationState } from './conversation-state'
import { useCore } from './core-store'
import { t } from './i18n'
import { tasksToReview, tasksWaitingOnYou, useTaskCalls } from './task-calls'
import { conversationActivity } from './work-activity'

export type PinnedAgentState = 'awaiting' | 'running' | 'idle'
export type PinnedAgentStatus = { state: PinnedAgentState; unread: boolean }

// home: the agent's home conversation, where it has one.
type Facts = {
  conversations: readonly Conversation[]
  tasks: Readonly<Record<string, Task | undefined>>
  handedOut: readonly TaskCall[]
  routines: readonly Pick<Routine, 'target' | 'unread'>[]
  unseen: Readonly<Record<string, true | undefined>>
  home?: string | null
}

const ownConversations = (profileId: string, conversations: readonly Conversation[]) =>
  conversations.filter((conversation) => conversation.profile?.id === profileId && conversation.archivedAt == null)
const givenTasks = (profileId: string, tasks: Facts['tasks']) =>
  Object.values(tasks).filter((task): task is Task => task?.profileId === profileId)

// What a pinned agent's row says of it, from all it has going: its conversations (its home, its
// chats, the delegations to it, its routines' runs, its threads on chat platforms and the chats of
// tasks given to it all run as it), the tasks given to it, what its home handed out, and its
// routines. Anything waiting on the user wins over anything at work.
export function pinnedAgentStatus(profileId: string, facts: Facts): PinnedAgentStatus {
  const own = ownConversations(profileId, facts.conversations)
  const glyphs = own.map((conversation) => conversationGlyph(conversation, false))
  const tasks = givenTasks(profileId, facts.tasks)
  const awaiting = glyphs.includes('awaiting')
    || tasks.some((task) => task.status === 'running' && task.awaitingInput)
    || tasksWaitingOnYou(facts.handedOut).length > 0 || tasksToReview(facts.handedOut, facts.tasks).length > 0
  const unread = own.some((conversation) => facts.unseen[conversation.id])
    || facts.routines.some((routine) => routine.target.kind === 'profile' && routine.target.profileId === profileId && routine.unread > 0)
  return { state: awaiting ? 'awaiting' : glyphs.includes('running') ? 'running' : 'idle', unread }
}

// text: the line under its name, saying the same in words: what waits on the user (the one thing,
// or how many, and the tasks back for review), else what it works on, else that it is idle.
// latest: when anything of its last moved, null before anything has.
export type PinnedAgentSummary = PinnedAgentStatus & { text: string; latest: number | null }

export function pinnedAgentSummary(profileId: string, facts: Facts): PinnedAgentSummary {
  const status = pinnedAgentStatus(profileId, facts)
  const own = ownConversations(profileId, facts.conversations)
  const tasks = givenTasks(profileId, facts.tasks)
  const times = [...own.map((conversation) => conversation.updatedAt), ...tasks.map((task) => task.updatedAt)]
  const latest = times.length > 0 ? Math.max(...times) : null
  // A task's chat goes by the task; the home by nothing more, being the agent itself.
  const taskOf = new Map(tasks.flatMap((task) => task.conversationId ? [[task.conversationId, task] as const] : []))
  const named = (conversation: Conversation) => taskOf.get(conversation.id)?.title ?? (conversation.id === facts.home ? null : conversation.title)
  const what = (conversation: Conversation, label: string) => {
    const detail = conversationActivity(conversation, conversation.agent)?.detail
    return detail && detail !== label ? detail : named(conversation)
  }
  const line = (...parts: (string | null)[]) => parts.filter(Boolean).join(' · ')
  const recent = (a: Conversation, b: Conversation) => b.updatedAt - a.updatedAt
  if (status.state === 'awaiting') {
    const asking = own.filter((conversation) => conversationGlyph(conversation, false) === 'awaiting').sort(recent)
    const waiting = [
      ...asking.map((conversation) => {
        const label = conversationState(conversation).label
        return line(label, what(conversation, label))
      }),
      ...tasks.filter((task) => task.status === 'running' && task.awaitingInput && !asking.some((conversation) => conversation.id === task.conversationId))
        .map((task) => line(t('ChatWorking.waitingForYourAnswer'), task.title)),
      ...tasksWaitingOnYou(facts.handedOut).map((call) => line(t('conversationState.awaitingApproval'), call.title))
    ]
    const review = tasksToReview(facts.handedOut, facts.tasks).length
    const text = line(
      waiting.length === 1 ? waiting[0] ?? null : waiting.length > 1 ? t('PinnedAgentSection.waiting', { count: waiting.length }) : null,
      review > 0 ? t('PinnedAgentSection.toReview', { count: review }) : null
    )
    return { ...status, text: text || t('PinnedAgentSection.awaiting'), latest }
  }
  if (status.state === 'running') {
    const working = own.filter((conversation) => conversationGlyph(conversation, false) === 'running').sort(recent)
    const first = working[0]
    const head = working.length > 1 ? t('PinnedAgentSection.runningMany', { count: working.length }) : t('PinnedAgentSection.running')
    return { ...status, text: line(head, first ? what(first, '') : null), latest }
  }
  return { ...status, text: t('PinnedAgentSection.idle'), latest }
}

function usePinnedAgentFacts(profile: AgentProfile): Facts {
  const conversations = useCore((s) => s.conversations)
  const tasks = useCore((s) => s.tasks)
  const routines = useCore((s) => s.routines)
  const unseen = useCore((s) => s.unseen)
  const home = useAgentHomeSupported() ? agentHome(profile, conversations) : null
  // What its home handed out is read where core keeps one.
  const handedOut = useTaskCalls(home?.id ?? null).calls
  return useMemo(() => ({ conversations: Object.values(conversations), tasks, handedOut: handedOut ?? [], routines, unseen, home: home?.id ?? null }), [conversations, tasks, handedOut, routines, unseen, home?.id])
}

// The same, live from this window's store.
export function usePinnedAgentStatus(profile: AgentProfile): PinnedAgentStatus {
  const facts = usePinnedAgentFacts(profile)
  return useMemo(() => pinnedAgentStatus(profile.id, facts), [profile.id, facts])
}

export function usePinnedAgentSummary(profile: AgentProfile): PinnedAgentSummary {
  const facts = usePinnedAgentFacts(profile)
  return useMemo(() => pinnedAgentSummary(profile.id, facts), [profile.id, facts])
}
