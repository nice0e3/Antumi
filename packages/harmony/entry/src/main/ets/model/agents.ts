import { numberOf, numberOrNull, recordOrNull, textOf, textOrNull } from '../link/json'
import type { JsonValue } from '../link/json'
import { conversationWorking } from './conversation'
import type { Conversation } from './conversation'
import { requestText, waitsOnUser } from './conversation-rows'
import type { FaceChoice } from './agent-mascots'
import { say } from './words'

// The computer's saved agents (protocol's agent-profile.ts), the fields a phone shows, and the
// rules the Android app reads them by (handed-out.ts, agent-activity.ts): which are listed, which
// conversation is still one's home, and what one is doing now.

export interface AgentProfile {
  id: string
  name: string
  description: string
  agent: string
  model: string | null
  modelProvider: string | null
  // readOnly or develop
  capability: string
  // The mode it works in whoever calls it (permissions.mode), else its older delegationMode.
  mode: string | null
  // user, channels or both
  audience: string
  archived: boolean
  homeConversationId: string | null
  // The face the user rerolled for it; null for the one its id gives.
  avatar: FaceChoice | null
  updatedAt: number
}

// null for what is not a profile; a field a newer core changes falls back.
export function parseAgentProfile(value: JsonValue | undefined): AgentProfile | null {
  const record = recordOrNull(value)
  if (record === null) return null
  const id = textOrNull(record['id'])
  const name = textOrNull(record['name'])
  const agent = textOrNull(record['agent'])
  if (id === null || name === null || agent === null) return null
  const permissions = recordOrNull(record['permissions'])
  const avatar = recordOrNull(record['avatar'])
  const mascot = avatar === null ? null : textOrNull(avatar['mascot'])
  const color = avatar === null ? null : textOrNull(avatar['color'])
  return {
    id: id,
    name: name,
    description: textOf(record['description'], ''),
    agent: agent,
    model: textOrNull(record['model']),
    modelProvider: textOrNull(record['modelProvider']),
    capability: record['capability'] === 'develop' ? 'develop' : 'readOnly',
    mode: (permissions === null ? null : textOrNull(permissions['mode'])) ?? textOrNull(record['delegationMode']),
    audience: textOf(record['audience'], 'user'),
    archived: numberOrNull(record['archivedAt']) !== null,
    homeConversationId: textOrNull(record['homeConversationId']),
    avatar: mascot !== null && color !== null ? { mascot: mascot, color: color } : null,
    updatedAt: numberOf(record['updatedAt'], 0)
  }
}

// Each one read alone, so one a newer core describes differently drops by itself.
export function parseAgentProfiles(value: JsonValue | undefined): AgentProfile[] {
  const out: AgentProfile[] = []
  if (!Array.isArray(value)) return out
  for (const raw of value) {
    const profile = parseAgentProfile(raw)
    if (profile !== null) out.push(profile)
  }
  return out
}

// The saved agents a phone lists: the user's own, not archived; one that only answers on chat
// platforms has no conversation of the user's to go to. By name.
export function listedAgents(profiles: AgentProfile[]): AgentProfile[] {
  return profiles.filter((profile: AgentProfile) => !profile.archived && profile.audience !== 'channels')
    .sort((a: AgentProfile, b: AgentProfile) => a.name.localeCompare(b.name))
}

// The saved agent a conversation runs as, where the phone holds it: its face then stands where
// the agent's mark would, as useSavedFace does on Android; null shows the mark.
export function conversationProfile(conversation: Conversation, profiles: AgentProfile[] | null): AgentProfile | null {
  if (conversation.profileId === null || profiles === null) return null
  return profiles.find((each: AgentProfile) => each.id === conversation.profileId) ?? null
}

// Whether a conversation is that agent's home now, as protocol's isHome: put away by nobody, on
// the agent the saved one runs on now, reading or developing as it does now, and not reading its
// projects from a folder of its own.
export function isHome(conversation: Conversation, profile: AgentProfile): boolean {
  return profile.homeConversationId === conversation.id && !conversation.archived && !profile.archived && profile.audience !== 'channels' &&
    conversation.agent === profile.agent && conversation.workspaceReadOnly === (profile.capability !== 'develop') && !conversation.referencesOnly
}

// Its home conversation, where the phone has it and it is still its home; only the computer opens
// another.
export function homeOf(profile: AgentProfile, conversations: Map<string, Conversation>): Conversation | null {
  if (profile.homeConversationId === null) return null
  const home = conversations.get(profile.homeConversationId)
  return home !== undefined && isHome(home, profile) ? home : null
}

// What a saved agent is doing now, read from the conversations the phone already holds (those
// running as it carry its id), so the list costs no request per agent. lead: the conversation the
// sentence is about.
export interface AgentActivity {
  // waiting, running or idle
  status: string
  lead: Conversation
  count: number
  at: number
}

// null when the phone holds none of its conversations, which says nothing either way.
export function agentActivity(profileId: string, conversations: Iterable<Conversation>): AgentActivity | null {
  const own: Conversation[] = []
  for (const conversation of conversations) {
    if (conversation.profileId === profileId && !conversation.archived) own.push(conversation)
  }
  if (own.length === 0) return null
  own.sort((a: Conversation, b: Conversation) => b.updatedAt - a.updatedAt)
  const waiting = own.filter((conversation: Conversation) => waitsOnUser(conversation))
  const running = own.filter((conversation: Conversation) => !waitsOnUser(conversation) && conversationWorking(conversation))
  const at = own[0].updatedAt
  if (waiting.length > 0) return { status: 'waiting', lead: waiting[0], count: waiting.length, at: at }
  if (running.length > 0) return { status: 'running', lead: running[0], count: running.length, at: at }
  return { status: 'idle', lead: own[0], count: 0, at: at }
}

// The status sentence under its name: what it asks, what it is at, or that it is idle.
export function activityText(activity: AgentActivity): string {
  if (activity.status === 'waiting') {
    if (activity.count > 1) return say('agent_waiting_many', activity.count)
    const request = activity.lead.request
    const word = request !== null && request.kind === 'question' ? say('asks_you') : say('needs_approval')
    return `${word} · ${requestText(activity.lead)}`
  }
  if (activity.status === 'running') {
    const doing = activity.lead.doing ?? activity.lead.title
    return doing.length > 0 ? `${say('state_working')} · ${doing}` : say('state_working')
  }
  return say('state_idle')
}

// The line under a saved agent's name: what it is doing, or with none of its conversations on the
// phone, what it is for.
export function agentLine(profile: AgentProfile, activity: AgentActivity | null, agentName: string): string {
  if (activity !== null) return activityText(activity)
  const description = profile.description.trim()
  return description.length > 0 ? description : agentName
}

// The mode it works in, by the desktop's names for a saved agent's modes; one a newer core added
// shows as it is.
export function agentModeName(mode: string): string {
  switch (mode) {
    case 'ask': return say('agent_mode_ask')
    case 'acceptEdits': return say('agent_mode_acceptedits')
    case 'auto': return say('agent_mode_auto')
    case 'plan': return say('agent_mode_plan')
    case 'readOnly': return say('agent_mode_readonly')
    case 'bypass': return say('agent_mode_bypass')
    default: return mode
  }
}
