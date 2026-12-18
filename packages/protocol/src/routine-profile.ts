import { agentDescriptor } from './agents'
import { agentMode, answersUnattended, type Permitted } from './agent-permissions'
import { forChannels, type AgentProfile } from './agent-profile'
import type { ChatPermissionMode, UnattendedMode } from './chat'
import type { RoutineProfileTarget } from './routine'

export type RoutineProfileBlocker = 'profile-not-found' | 'profile-archived' | 'profile-for-channels'
  | 'agent-unattended-unsupported' | 'routine-home-unsupported'

// Whether a routine can run this agent: asked when the routine is saved and again at each start,
// since the agent may have gone, or changed, in between. profile: the saved one, as it is now.
// home: whether core has home conversations to send a run into.
export function checkRoutineProfile(
  profile: Pick<AgentProfile, 'agent' | 'capability' | 'archivedAt' | 'audience'> | null,
  target: Pick<RoutineProfileTarget, 'into' | 'readOnly'>, home = false
): RoutineProfileBlocker | null {
  if (!profile) return 'profile-not-found'
  if (profile.archivedAt !== null) return 'profile-archived'
  if (forChannels(profile)) return 'profile-for-channels'
  if (!agentDescriptor(profile.agent).capabilities.unattended) return 'agent-unattended-unsupported'
  // A run into the home that only looks is told so in its message, as any run is.
  return target.into === 'home' && !home ? 'routine-home-unsupported' : null
}

// Whether the run is told to only look, by a line in its message: the agent only reads anywhere, or
// the routine asks it of this run. No mode holds it there (see routineProfileRun).
export function routineReads(profile: Permitted, target: Pick<RoutineProfileTarget, 'readOnly'>): boolean {
  return profile.capability !== 'develop' || target.readOnly === true
}

// How a run of the agent goes with nobody watching, reading or not, as reading is said, not fenced:
// - allowed: it may do anything, as a run of a bare agent may, and what it asks is answered for the
//   user. The agent is held to no mode, or to the one that allows everything.
// - waits: the user holds it to a mode that asks, which is as far as they let it go watched or
//   not: it runs in that mode, and what it asks waits for them.
export type RoutineProfileRun = { kind: 'allowed'; mode: Extract<UnattendedMode, 'bypass'> } | { kind: 'waits'; mode: ChatPermissionMode }

export function routineProfileRun(profile: Permitted, _target: Pick<RoutineProfileTarget, 'readOnly'>): RoutineProfileRun {
  const mode = agentMode(profile)
  return mode && !answersUnattended(profile) ? { kind: 'waits', mode } : { kind: 'allowed', mode: 'bypass' }
}
