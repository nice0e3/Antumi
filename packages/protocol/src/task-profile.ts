import type { AgentProfile } from './agent-profile'

// A reason reaches a client as a string (an error's reason, a blocker it computes itself), so a
// client from before shows the message core sends with one it does not know.
export type TaskProfileBlocker = 'profile-not-found' | 'profile-archived' | 'profile-for-channels' | 'profile-read-only' | 'profile-coordinator'

export type TaskTaker = Pick<AgentProfile, 'capability' | 'archivedAt' | 'audience'> & { coordinator?: boolean | undefined }

// Whether a task can be given to this saved agent and carried out by it: asked when the task is
// given to it and again at each start, since the agent may have gone, or changed, in between.
// Only one that develops takes a task: a task is work in its own worktree. One that only
// coordinates hands tasks out and takes none. profile: the saved one, as it is now.
export function checkTaskProfile(profile: TaskTaker | null): TaskProfileBlocker | null {
  if (!profile) return 'profile-not-found'
  if (profile.archivedAt !== null) return 'profile-archived'
  // The same test as forChannels, which is not imported: agent-profile reads this module's task.
  if (profile.audience === 'channels') return 'profile-for-channels'
  if (profile.capability !== 'develop') return 'profile-read-only'
  return profile.coordinator === true ? 'profile-coordinator' : null
}
