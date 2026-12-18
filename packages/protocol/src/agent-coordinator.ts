import { forChannels, type AgentProfile } from './agent-profile'
import { isLocked } from './channel'
import type { Conversation } from './conversation'

// A saved agent set to coordinate only (feature agent-coordinator). Its conversations work in its
// projects as any other's, told not to change their code and to hand code work out as board tasks:
// no mode or folder holds it there. It takes no work from others: no task, delegation or team seat.
// See docs/ARCHITECTURE.md, 只协调.

type Coordinated = Pick<AgentProfile, 'capability' | 'audience'> & { coordinator?: boolean | undefined }

// Only a developing agent coordinates: one that only reads changes nothing anyway, and hands out
// nothing that writes. One that answers chat platforms alone has no conversations of its own.
export function coordinates(profile: Coordinated | null | undefined): boolean {
  return Boolean(profile && profile.coordinator === true && profile.capability === 'develop' && !forChannels(profile))
}

// What a save keeps: the setting named, or the agent's where the writer does not know the field.
// Where it no longer applies it is put back, so it does not come back with a later change.
export function savedCoordinator(existing: { coordinator?: boolean | undefined } | null, incoming: Partial<Coordinated>): boolean | undefined {
  const named = incoming.coordinator ?? existing?.coordinator
  if (incoming.capability !== 'develop' || forChannels(incoming)) return named === undefined ? undefined : false
  return named
}

// Where a conversation of a saved agent runs as its agent's own: home, direct, a routine's run, an
// open chat platform thread. Not a member's, a team's, a task's, a group chat's, a helper's or an
// issue's, which run as something else's part.
type Entry = Pick<Conversation, 'channel' | 'parentConversationId' | 'agentCallId' | 'squadRunId' | 'taskId' | 'discussionId' | 'helperOf' | 'source' | 'autoInvestigationId'>
export function ownEntry(conversation: Partial<Entry>): boolean {
  return !isLocked(conversation) && !conversation.parentConversationId && !conversation.agentCallId && !conversation.squadRunId && !conversation.taskId
    && !conversation.discussionId && !conversation.helperOf && !conversation.source && !conversation.autoInvestigationId
}

// Whether the conversation runs as an agent that coordinates, by the agent it was given.
export function coordinating(conversation: Partial<Entry> & Pick<Conversation, 'profile'>): boolean {
  return coordinates(conversation.profile) && ownEntry(conversation)
}

// Whether a saved agent takes work others hand it: a delegation, a team seat, a task.
export function takesWork(profile: Coordinated): boolean {
  return !coordinates(profile)
}
