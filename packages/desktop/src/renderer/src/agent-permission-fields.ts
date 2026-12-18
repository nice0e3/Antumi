import { agentDescriptor, agentMode, checkChannelConnections, checkChannelProfile, heldMode, routineProfileRun, savesMemoryDirectly, type AgentKind, type AgentPermissions, type AgentProfileFields, type ChannelProfileBlocker, type DelegationMode } from '@antumi/protocol'

// What the editor reads and writes of an agent's permissions. It always names them (null for none),
// so core knows this writer knows them, and keeps delegationMode the same as the mode, as core does:
// the file an agent is exported to and a core from before read the mode there.
type Permitted = Pick<AgentProfileFields, 'capability' | 'delegationMode' | 'permissions'>

// Only what is open is kept: closed is how an agent starts, and what leaving it out means. channels,
// what an agent had before each connection chose for itself, is carried as it came: core keeps the
// agent's own whatever is sent, and a core from before reads it still.
function kept(permissions: AgentPermissions): AgentPermissions | null {
  const { mode, channels, unattendedDelegation, memory } = permissions
  const open: AgentPermissions = {
    ...(mode ? { mode } : {}), ...(channels === 'open' ? { channels } : {}),
    ...(unattendedDelegation ? { unattendedDelegation } : {}), ...(memory === 'direct' ? { memory } : {})
  }
  return Object.keys(open).length ? open : null
}

// Held to this mode wherever it runs; null, to none.
export function withMode<T extends Permitted>(fields: T, mode: DelegationMode | null): T {
  return { ...fields, delegationMode: mode, permissions: kept({ ...fields.permissions, mode: mode ?? undefined }) }
}

export function withMemory<T extends Permitted>(fields: T, direct: boolean): T {
  return { ...fields, permissions: kept({ ...fields.permissions, memory: direct ? 'direct' : undefined }) }
}

export function withUnattendedDelegation<T extends Permitted>(fields: T, allowed: boolean): T {
  return { ...fields, permissions: kept({ ...fields.permissions, unattendedDelegation: allowed || undefined }) }
}

// What keeps it from answering on its connections on its agent kind (checkChannelConnections):
// opens, whether each is open; null where this core cannot open one, so every connection is locked.
export function channelBlocker(fields: Permitted & { agent: AgentKind }, opens: readonly boolean[] | null): ChannelProfileBlocker | null {
  return opens ? checkChannelConnections(fields, opens) : checkChannelProfile(fields, false)
}

// The agent kinds offered for an agent on chat platforms: all of them, each with what keeps it off,
// so one that cannot be chosen is seen with its reason rather than missing from the list.
export function channelAgentChoices(fields: Permitted, agents: readonly AgentKind[], opens: readonly boolean[] | null): { agent: AgentKind; blocker: ChannelProfileBlocker | null }[] {
  return agents.map((agent) => ({ agent, blocker: channelBlocker({ ...fields, agent }, opens) }))
}

// How an agent runs on a connection the user opened, as core runs it (ChannelService.openRun), which
// is how a routine's run of it goes (routineProfileRun):
// - allowed: everything allowed, nobody asked; modeSet says whether the user chose that, since an
//   agent held to no mode runs this way too.
// - waits: in the mode it is held to (the next one down its agent has, as heldMode), what it asks
//   waiting for the user in Antumi.
// - reads: one that only reads, held to no mode or to allowing everything: everything allowed as
//   well, told to read and change nothing.
export type OpenChannelRun = { kind: 'allowed'; modeSet: boolean } | { kind: 'waits'; mode: string } | { kind: 'reads' }

export function openChannelRun(fields: Permitted & { agent: AgentKind }): OpenChannelRun {
  const run = routineProfileRun(fields, {})
  if (run.kind === 'allowed' && fields.capability !== 'develop') return { kind: 'reads' }
  if (run.kind === 'allowed') return { kind: 'allowed', modeSet: agentMode(fields) !== null }
  return { kind: 'waits', mode: heldMode(fields, Object.keys(agentDescriptor(fields.agent).modes)) ?? run.mode }
}

// What a save opens that was closed as last saved, each said aloud before it takes effect: the
// agent newly allowed everything, and its memory newly taking what it saves at once.
export function newlyAllowed(saved: Permitted | null, next: Permitted): { bypass: boolean; memory: boolean } {
  return {
    bypass: agentMode(next) === 'bypass' && (!saved || agentMode(saved) !== 'bypass'),
    memory: savesMemoryDirectly(next) && !(saved && savesMemoryDirectly(saved))
  }
}

// Whether saving a connection opens it, which is said aloud first: new and open, or locked as saved and open now.
export function opensConnection(saved: { open?: boolean } | null, open: boolean): boolean {
  return open && saved?.open !== true
}
