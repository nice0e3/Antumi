import { conversationWorking, type Conversation } from '@antumi/protocol'
import { t } from './i18n'
import { requestText, waitsOnUser } from './waiting-items'

// What a saved agent is doing now, read from the conversations the phone already holds (those
// running as it carry a copy of it), so the agent list costs no request per agent. lead: the
// conversation the sentence is about.

export type AgentActivity = { status: 'waiting' | 'running' | 'idle'; lead: Conversation; count: number; at: number }

// null when the phone holds none of its conversations, which says nothing either way.
export function agentActivity(profileId: string, conversations: readonly Conversation[]): AgentActivity | null {
  const own = conversations.filter((conversation) => conversation.profile?.id === profileId && conversation.archivedAt == null)
    .sort((a, b) => b.updatedAt - a.updatedAt)
  const latest = own[0]
  if (!latest) return null
  const waiting = own.filter(waitsOnUser)
  const running = own.filter((conversation) => !waitsOnUser(conversation) && conversationWorking(conversation))
  const at = latest.updatedAt
  if (waiting[0]) return { status: 'waiting', lead: waiting[0], count: waiting.length, at }
  if (running[0]) return { status: 'running', lead: running[0], count: running.length, at }
  return { status: 'idle', lead: latest, count: 0, at }
}

// The status sentence under its name: what it asks, what it is at, or that it is idle.
export function activityText(activity: AgentActivity): string {
  if (activity.status === 'waiting') {
    if (activity.count > 1) return t('agentWaitingMany', { count: activity.count })
    const word = t(activity.lead.chat?.request?.kind === 'question' ? 'asksYou' : 'needsApproval')
    return `${word} · ${requestText(activity.lead)}`
  }
  if (activity.status === 'running') {
    const doing = activity.lead.chat?.doing?.title ?? activity.lead.title
    return doing ? `${t('stateWorking')} · ${doing}` : t('stateWorking')
  }
  return t('stateIdle')
}
