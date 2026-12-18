import { forChannels, type AgentProfile } from './agent-profile'
import type { Conversation } from './conversation'

type Followed = Pick<AgentProfile, 'agent' | 'capability' | 'archivedAt' | 'audience'>
type Home = Pick<Conversation, 'agent' | 'workspaceReadOnly' | 'archivedAt'> & Partial<Pick<Conversation, 'projectPaths' | 'referencePaths'>>

// Whether a conversation opened as a saved agent's home can go on as it: put away by nobody, on
// the agent the saved one runs on now, and reading or developing as it does now. One that cannot
// goes on as the conversation it was, and the agent's home is opened anew. Nor does one that reads
// its projects from a folder of its own, as a coordinator's home was made before coordinating was
// said rather than mounted: opened anew, it works in them. profile: as saved now.
export function homeFollows(conversation: Home, profile: Followed): boolean {
  return conversation.archivedAt == null && profile.archivedAt === null && !forChannels(profile)
    && conversation.agent === profile.agent && Boolean(conversation.workspaceReadOnly) === (profile.capability !== 'develop')
    && !((conversation.projectPaths ?? []).length === 0 && conversation.referencePaths?.length)
}

// Whether the conversation is that agent's home now.
export function isHome(conversation: Home & Pick<Conversation, 'id'>, profile: Followed & Pick<AgentProfile, 'homeConversationId'>): boolean {
  return profile.homeConversationId === conversation.id && homeFollows(conversation, profile)
}
