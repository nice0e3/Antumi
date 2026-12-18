import { AGENT_KINDS, agentDescriptor, type AgentKind, type AgentProfile, type AgentReadiness, type PluginAgents, type Squad } from '@antumi/protocol'
import type { PluginHostHandlers } from './plugin-host'

// Agents not on this machine are left out: a plugin is told of what the user could start.
const ABSENT = new Set<AgentReadiness['state']>(['checking', 'unsupported', 'missing', 'cli-missing'])

// The one place agents, saved agents and teams become what a plugin reads: names and kinds, never
// instructions, accounts, providers or keys.
export function pluginAgents(readiness: (agent: AgentKind) => AgentReadiness, profiles: readonly AgentProfile[], squads: readonly Squad[]): PluginAgents {
  return {
    agents: AGENT_KINDS.flatMap((kind) => {
      const { state } = readiness(kind)
      return ABSENT.has(state) ? [] : [{ kind, label: agentDescriptor(kind).label, ready: state === 'ready', disabled: state === 'disabled' }]
    }),
    saved: profiles.filter((profile) => profile.archivedAt === null).map((profile) => ({ id: profile.id, name: profile.name, agent: profile.agent, model: profile.model, capability: profile.capability })),
    teams: squads.filter((squad) => squad.archivedAt === null).map((squad) => ({ id: squad.id, name: squad.name }))
  }
}

export type PluginAgentDeps = { readiness(agent: AgentKind): AgentReadiness; profiles(): readonly AgentProfile[]; squads(): readonly Squad[] }

export function pluginAgentMethods(deps: PluginAgentDeps): PluginHostHandlers {
  return { 'agents.list': async () => pluginAgents((agent) => deps.readiness(agent), deps.profiles(), deps.squads()) }
}
