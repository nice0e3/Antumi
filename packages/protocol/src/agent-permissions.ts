import type { AgentKind } from './agent'
import { agentDescriptor } from './agents'
import type { AgentPermissions, DelegationMode } from './agent-profile'
import { unattendedPermission } from './unattended-permission'

// What the rules below read of a profile. delegationMode: the mode set for delegation before there
// were permissions, which core keeps the same as permissions.mode on every save (savedPermissions).
export type Permitted = { capability?: 'readOnly' | 'develop'; delegationMode?: DelegationMode | null; permissions?: AgentPermissions | null }

// Everything as far open as it goes: what allowing an agent everything sets. Whether its
// conversations on a chat platform are locked is not the agent's but each connection's
// (ChannelFields.open), so it is not here.
export const ALLOW_EVERYTHING = { mode: 'bypass', unattendedDelegation: true, memory: 'direct' } as const satisfies AgentPermissions

export function allowsEverything(profile: Permitted): boolean {
  return agentMode(profile) === 'bypass' && delegatesUnattended(profile) && savesMemoryDirectly(profile)
}

// The mode the user set it to work in, wherever it runs: null where they set none, and it goes by
// the entry's own rule (the caller's mode when delegated to, the one picked for a conversation or a
// task, everything allowed in a run nobody watches). One that only reads may have one too: reading
// is held by its instructions, not by a mode.
export function agentMode(profile: Permitted): DelegationMode | null {
  return profile.permissions?.mode ?? profile.delegationMode ?? null
}

// Most to least left to the agent.
const WIDEST_FIRST = ['bypass', 'auto', 'acceptEdits', 'ask'] as const

// The mode it is held to as its agent has it there: that one, or the next one down where the agent
// lacks it (Hermes, allowed everything, gets the widest it has). Null where the user set none, or
// the agent offers nothing that far down. offered: the modes its agent can start in.
export function heldMode(profile: Permitted, offered: readonly string[]): DelegationMode | null {
  const mode = agentMode(profile)
  return mode ? WIDEST_FIRST.slice(WIDEST_FIRST.indexOf(mode)).find((each) => offered.includes(each)) ?? null : null
}

// Whether Antumi answers for the user in a run of it nobody watches. Not where the user holds it to
// a mode that asks: that is as far as they let it go, watched or not, so it waits for them.
export function answersUnattended(profile: Permitted): boolean {
  const mode = agentMode(profile)
  return mode === null || mode === 'bypass'
}

// Whether Antumi answers its approvals for the user where someone does watch: it is set to allow
// everything, its agent has no mode that does (Hermes asks before a dangerous command in every
// one), and the conversation is in the widest mode the agent has, so the user has not turned it
// down there. An agent that has such a mode is never answered for this way: a conversation of it
// in another mode is one the user put there. mode: the conversation's now. offered: the modes its
// agent has there.
export function answersAttended(profile: Permitted & { agent: AgentKind }, mode: string | null | undefined, offered: readonly string[]): boolean {
  if (agentMode(profile) !== 'bypass' || agentDescriptor(profile.agent).capabilities.bypass) return false
  return mode != null && mode === unattendedPermission(profile.agent, 'bypass', offered)
}

export function delegatesUnattended(profile: Permitted): boolean {
  return profile.permissions?.unattendedDelegation === true
}

export function savesMemoryDirectly(profile: Permitted): boolean {
  return profile.permissions?.memory === 'direct'
}

// What a save keeps of an agent's permissions. A writer that knows them names them all, and null
// takes them away; one that does not (permissions left out) keeps the agent's, and changes the mode
// alone, through delegationMode, the one field it knows. A writer that knows neither (both left
// out, as one from before the field leaves them) keeps the mode too; delegationMode null clears it.
// Either way the two modes come out the same, so a client or core from before reads in
// delegationMode what the agent is held to, whether it develops or only reads.
// channels is no longer written: whether a chat platform is locked is each connection's now
// (ChannelFields.open). What an agent had before stays as it was, for a client from before to read,
// whatever a writer sends.
export function savedPermissions(existing: Permitted | null, incoming: Permitted): { delegationMode: DelegationMode | null; permissions: AgentPermissions | null } {
  const known = incoming.permissions !== undefined
  const { mode: named, channels: _sent, ...rest } = (known ? incoming.permissions : existing?.permissions) ?? {}
  const channels = existing?.permissions?.channels
  const kept = existing ? existing.permissions?.mode ?? existing.delegationMode ?? null : null
  const asked = incoming.delegationMode === undefined && !known ? kept : incoming.delegationMode ?? null
  const mode = (known ? named : undefined) ?? asked
  const permissions: AgentPermissions = { ...rest, ...(channels ? { channels } : {}), ...(mode ? { mode } : {}) }
  return { delegationMode: mode, permissions: Object.keys(permissions).length ? permissions : null }
}
