import type { AgentProfile } from './agent-profile'
import type { DiscussionMemberFields } from './discussion'

// A reason reaches a client as a string, so a client from before shows the message core sends with
// one it does not know.
export type DiscussionProfileBlocker = 'profile-not-found' | 'profile-archived' | 'profile-for-channels'

// Whether this saved agent can sit in a group chat: asked when it is picked and again when a saved
// config is used, since it may have gone or changed in between. A group chat only talks, so one
// that only reads or only coordinates fits as well as one that develops.
export function checkDiscussionProfile(profile: Pick<AgentProfile, 'archivedAt' | 'audience'> | null | undefined): DiscussionProfileBlocker | null {
  if (!profile) return 'profile-not-found'
  if (profile.archivedAt !== null) return 'profile-archived'
  return profile.audience === 'channels' ? 'profile-for-channels' : null
}

// A member that is a saved agent, as the agent is now: its name and where it runs are the agent's,
// whatever the member said; its stance and mode stay the member's.
type Overridden = 'profileId' | 'agent' | 'name' | 'modelProvider' | 'model' | 'effort'
export type ProfileMember<T> = Omit<T, Overridden> & Pick<DiscussionMemberFields, Overridden> & { profileId: string }

export function discussionMemberOf<T extends Partial<Pick<DiscussionMemberFields, Overridden>>>(fields: T, profile: AgentProfile): ProfileMember<T> {
  const { profileId: _id, agent: _agent, name: _name, modelProvider: _provider, model: _model, effort: _effort, ...rest } = fields
  return {
    ...rest,
    profileId: profile.id,
    agent: profile.agent,
    name: profile.name,
    ...(profile.modelProvider ? { modelProvider: profile.modelProvider } : {}),
    ...(profile.model ? { model: profile.model } : {}),
    ...(profile.effort ? { effort: profile.effort } : {})
  }
}

// The first saved agent picked twice among members, or null: each sits in a group chat once.
export function repeatedDiscussionProfile(members: readonly { profileId?: string | null }[]): string | null {
  const seen = new Set<string>()
  for (const { profileId } of members) {
    if (!profileId) continue
    if (seen.has(profileId)) return profileId
    seen.add(profileId)
  }
  return null
}
