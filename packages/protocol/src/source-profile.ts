import { agentDescriptor } from './agents'
import { agentMode, heldMode, type Permitted } from './agent-permissions'
import { forChannels, DelegationMode, type AgentProfile } from './agent-profile'
import type { ChatPermissionMode } from './chat'
import type { AutoInvestigationConfig } from './source'
import type { SourceTaskProposal } from './source-writeback'
import { agentSupportsReadOnly, type Squad, type SquadMember } from './squad'
import { checkTaskProfile, type TaskProfileBlocker } from './task-profile'

// A saved agent at either end of source automation (feature source-profiles): the hub that looks
// into each issue (AutoInvestigationConfig.profileId), and the one a proposal gives the issue's
// task to (SourceTaskProposal.profileId). See docs/SOURCE-AUTOMATION.md.

export type SourceHubBlocker = 'profile-not-found' | 'profile-archived' | 'profile-for-channels' | 'agent-unattended-unsupported' | 'agent-read-only-unsupported'
export type SourceExecutorBlocker = TaskProfileBlocker | 'agent-unattended-unsupported' | 'profile-not-offered'

type Fit = Pick<AgentProfile, 'agent' | 'capability' | 'archivedAt' | 'audience'>

// Whether the hub can run as this agent: asked when the source's settings are saved and at each
// start, since the agent may have gone, or changed, in between. The hub runs with nobody watching.
export function checkHubProfile(profile: Fit | null): SourceHubBlocker | null {
  if (!profile) return 'profile-not-found'
  if (profile.archivedAt !== null) return 'profile-archived'
  if (forChannels(profile)) return 'profile-for-channels'
  if (!agentDescriptor(profile.agent).capabilities.unattended) return 'agent-unattended-unsupported'
  return profile.capability !== 'develop' && !agentSupportsReadOnly(profile.agent) ? 'agent-read-only-unsupported' : null
}

// A GitHub hub reads as its team's leader, including when a developer profile fills that seat.
export function hubLeader(squad: Squad): SquadMember {
  return squad.members.find((member) => member.id === squad.leaderId)!
}

export function checkHubSquad(squad: Squad): 'squad-archived' | 'agent-unattended-unsupported' | 'agent-read-only-unsupported' | null {
  if (squad.archivedAt !== null) return 'squad-archived'
  if (squad.members.some((member) => !agentDescriptor(member.agent).capabilities.unattended)) return 'agent-unattended-unsupported'
  return agentSupportsReadOnly(hubLeader(squad).agent) ? null : 'agent-read-only-unsupported'
}

// Whether a task from an issue can be given to this agent: one that takes a task at all, on an
// agent that can start it with nobody watching.
export function checkExecutorProfile(profile: Fit | null): SourceExecutorBlocker | null {
  const blocker = checkTaskProfile(profile)
  if (blocker || !profile) return blocker ?? 'profile-not-found'
  return agentDescriptor(profile.agent).capabilities.unattended ? null : 'agent-unattended-unsupported'
}

// How the hub runs:
// - reads: its agent only reads, wherever it runs.
// - picked: the mode picked in the source's settings, as for a bare agent.
// - held: none picked, the mode the user holds the agent to. That one is literal with nobody
//   watching: bypass is answered for, any other waits for the user (answersUnattended).
// - discusses: neither, so it only reads as an analysis always did (the agent's discussion mode).
export type SourceHubRun = { kind: 'reads' } | { kind: 'picked'; mode: ChatPermissionMode } | { kind: 'held'; mode: DelegationMode } | { kind: 'discusses' }

export function sourceHubRun(profile: Permitted | null | undefined, picked: ChatPermissionMode | undefined): SourceHubRun {
  if (profile && profile.capability !== 'develop') return { kind: 'reads' }
  if (picked) return { kind: 'picked', mode: picked }
  const mode = profile ? agentMode(profile) : null
  return mode ? { kind: 'held', mode } : { kind: 'discusses' }
}

// The profile a save keeps. A client from before leaves it out and keeps the source's, unless it
// moved the hub to another agent, which is a bare agent picked over the saved one.
export function savedHubProfile(previous: Pick<AutoInvestigationConfig, 'agent' | 'profileId'> | null | undefined, incoming: Pick<AutoInvestigationConfig, 'agent' | 'profileId'>): string | null {
  if (incoming.profileId !== undefined) return incoming.profileId
  return previous?.profileId && previous.agent === incoming.agent ? previous.profileId : null
}

// The settings as the hub runs them as this agent: on its agent, model and provider, and with no
// mode for one that only reads.
export function sourceHubConfig(config: AutoInvestigationConfig, profile: Pick<AgentProfile, 'id' | 'agent' | 'capability'>): AutoInvestigationConfig {
  const { model: _model, effort: _effort, modelProvider: _provider, permissionMode, ...rest } = config
  return { ...rest, profileId: profile.id, agent: profile.agent, ...(permissionMode && profile.capability === 'develop' ? { permissionMode } : {}) }
}

// The agents a hub may give a task to: itself where it develops, and those the user lets it call,
// as each is saved now and able to take one. A bare hub names none.
export function sourceExecutors(hub: Pick<AgentProfile, 'id' | 'capability' | 'callableProfiles'> | null, saved: (id: string) => AgentProfile | null): AgentProfile[] {
  if (!hub) return []
  const ids = [...new Set([...(hub.capability === 'develop' ? [hub.id] : []), ...hub.callableProfiles])]
  return ids.flatMap((id) => {
    const profile = saved(id)
    return profile && !checkExecutorProfile(profile) ? [profile] : []
  })
}

// Whether the proposal may name this executor, and why not. offered: sourceExecutors of its hub.
export function checkProposalProfile(profile: AgentProfile | null, offered: readonly Pick<AgentProfile, 'id'>[]): SourceExecutorBlocker | null {
  const blocker = checkExecutorProfile(profile)
  if (blocker || !profile) return blocker ?? 'profile-not-found'
  return offered.some((each) => each.id === profile.id) ? null : 'profile-not-offered'
}

// A proposal given to a saved agent runs on that agent's own agent, model and provider: what the
// hub put there for them is not the task's.
export function executorProposal(proposal: SourceTaskProposal, profile: Pick<AgentProfile, 'id' | 'agent'>): SourceTaskProposal {
  const { model: _model, effort: _effort, modelProvider: _provider, ...rest } = proposal
  return { ...rest, agent: profile.agent, profileId: profile.id }
}

// The mode a draft given to a saved agent starts in unless the user picks another, by the rule for
// an agent's mode: the user's on the agent, else the caller's (the hub's conversation, and never
// wider than its own), else the external agent's default. Each is held to the modes on offer (what
// the agent starts in, and the task's dependencies allow). The hub's mode counts only where it is
// one a task works in: an analysis in plan or read-only mode says nothing of what the user would
// let the task do.
export type SourceStartMode = { mode: ChatPermissionMode; from: 'agent' | 'hub' | 'default' }

export function sourceStartMode(
  profile: Permitted | null | undefined, hubMode: string | null | undefined, offered: readonly ChatPermissionMode[], fallback: ChatPermissionMode | null
): SourceStartMode | null {
  const held = profile ? heldMode(profile, offered) : null
  if (held) return { mode: held, from: 'agent' }
  const hub = DelegationMode.safeParse(hubMode)
  const inherited = hub.success ? heldMode({ capability: 'develop', permissions: { mode: hub.data } }, offered) : null
  if (inherited) return { mode: inherited, from: 'hub' }
  const mode = fallback && offered.includes(fallback) ? fallback : offered[0]
  return mode ? { mode, from: 'default' } : null
}
