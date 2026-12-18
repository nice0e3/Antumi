import {
  agentBypassMode, agentDescriptor, hubLeader, checkExecutorProfile, checkHubProfile, checkProposalProfile, executorProposal, routineProfileRun, sourceExecutors, sourceHubRun,
  type AgentKind, type AgentProfile, type AutoInvestigationConfig, type ChatPermissionMode, type SourceExecutorBlocker, type SourceHubBlocker, type SourceTaskProposal, type Squad, type UnattendedMode
} from '@antumi/protocol'
import { Rejection } from './rejection'

export type HubProfiles = { saved(id: string): AgentProfile | null; heldMode(profile: AgentProfile): Promise<ChatPermissionMode | null> }

export const HUB_UNFIT: Record<SourceHubBlocker, string> = {
  'profile-not-found': '中枢智能体已经不存在，请在来源设置里重新选择',
  'profile-archived': '中枢智能体已归档，请在来源设置里重新选择',
  'profile-for-channels': '中枢智能体只在聊天平台上回答，不能做事项自动化',
  'agent-unattended-unsupported': '中枢智能体所用的外部智能体不支持无人值守运行',
  'agent-read-only-unsupported': '中枢智能体是只读的，它所用的外部智能体不支持只读模式'
}

// The saved agent the hub runs as, as it is now; null for a bare hub. One named and gone, or no
// longer fit, stops the run saying why, rather than leaving it to the bare agent.
export function hubProfile(config: Pick<AutoInvestigationConfig, 'profileId'>, profiles: Pick<HubProfiles, 'saved'> | null): AgentProfile | null {
  if (!config.profileId) return null
  const profile = profiles?.saved(config.profileId) ?? null
  const blocker = checkHubProfile(profile)
  if (!profile || blocker) throw new Rejection(blocker ?? 'profile-not-found', HUB_UNFIT[blocker ?? 'profile-not-found'])
  return profile
}

// The agent a hub runs on now, for whether it is ready and has room; null where it cannot be told.
export function hubAgent(config: Pick<AutoInvestigationConfig, 'agent' | 'profileId'>, profiles: Pick<HubProfiles, 'saved'> | null): AgentKind | null {
  return config.profileId ? profiles?.saved(config.profileId)?.agent ?? null : config.agent
}

export type HubLaunch = {
  agent: AgentKind; permissionMode: ChatPermissionMode; allowBypass: boolean; readOnly: boolean
  model?: string; effort?: string; modelProvider?: string; profile?: AgentProfile
}

// How the hub starts: as the saved agent is now, on its agent, model and provider, in the mode
// sourceHubRun gives; a bare hub as its settings say.
export async function sourceHubLaunch(config: AutoInvestigationConfig, profiles: HubProfiles | null, squad?: Squad): Promise<HubLaunch> {
  if (config.squadId) {
    if (squad?.id !== config.squadId) throw new Rejection('invalid-configuration', '中枢团队不可用，请重新选择')
    const leader = hubLeader(squad)
    return {
      agent: leader.agent, permissionMode: agentDescriptor(leader.agent).readOnlyMode, allowBypass: false, readOnly: true,
      model: leader.model ?? undefined, effort: leader.effort ?? undefined, modelProvider: leader.modelProvider ?? undefined, profile: leader.profile
    }
  }
  const profile = hubProfile(config, profiles)
  if (!profile) {
    if (!config.agent) throw new Rejection('invalid-configuration', '请选择中枢 Agent')
    const permissionMode = config.permissionMode ?? agentDescriptor(config.agent).discussionMode
    return { agent: config.agent, permissionMode, allowBypass: permissionMode === 'bypass' || permissionMode === agentBypassMode(config.agent), readOnly: false, model: config.model, effort: config.effort, modelProvider: config.modelProvider }
  }
  const { agent } = profile
  const run = sourceHubRun(profile, config.permissionMode)
  const permissionMode = run.kind === 'reads' ? agentDescriptor(agent).readOnlyMode
    : run.kind === 'picked' ? run.mode
    : run.kind === 'held' ? await profiles?.heldMode(profile) ?? run.mode
    : agentDescriptor(agent).discussionMode
  // Allowing everything is the user's word on the agent, whichever mode its agent has for it.
  const allowBypass = permissionMode === 'bypass' || permissionMode === agentBypassMode(agent) || (run.kind === 'held' && run.mode === 'bypass')
  return {
    agent, permissionMode, allowBypass, readOnly: run.kind === 'reads',
    model: profile.model ?? undefined, effort: profile.effort ?? undefined, modelProvider: profile.modelProvider ?? undefined, profile
  }
}

export const EXECUTOR_UNFIT: Record<SourceExecutorBlocker, string> = {
  'profile-not-found': '执行任务的智能体已经不存在',
  'profile-archived': '执行任务的智能体已归档',
  'profile-for-channels': '执行任务的智能体只在聊天平台上回答，不能执行任务',
  'profile-read-only': '只读的智能体不能执行任务，换一个开发型的',
  'profile-coordinator': '这个智能体只协调，不接任务，换一个自己动手的',
  'agent-unattended-unsupported': '执行任务的智能体所用的外部智能体不支持无人值守运行',
  'profile-not-offered': '只能交给启动指令里列出的智能体；没有列出时不要填 profileId'
}

// The proposal as the agent it names would carry it out: on that agent's own agent, model and
// provider. Only one the hub is offered (sourceExecutors), and able to take the task now.
// hubProfileId: the saved agent the hub runs as, if any.
export function proposalExecutor(proposal: SourceTaskProposal, hubProfileId: string | null | undefined, profiles: Pick<HubProfiles, 'saved'> | null): SourceTaskProposal {
  const { profileId, ...bare } = proposal
  if (!profileId) return bare
  const saved = (id: string) => profiles?.saved(id) ?? null
  const profile = saved(profileId)
  const blocker = checkProposalProfile(profile, sourceExecutors(hubProfileId ? saved(hubProfileId) : null, saved))
  if (!profile || blocker) throw new Rejection(blocker ?? 'profile-not-found', EXECUTOR_UNFIT[blocker ?? 'profile-not-found'])
  return executorProposal(proposal, profile)
}

export type ExecutorStart = { agent: AgentKind; model?: string; effort?: string; modelProvider?: string; permissionMode: ChatPermissionMode; profile?: AgentProfile }

// How the task of a proposal starts with nobody watching. A bare agent as the proposal says, in the
// mode unattended runs go in; a saved agent as it is saved now, the way a routine's run of it goes
// (routineProfileRun): allowed everything where the user set no mode that asks, else in that mode.
// startMode: the mode a new chat of an agent starts in for an unattended mode, as its model takes it.
export async function sourceExecutorStart(
  proposal: SourceTaskProposal, mode: UnattendedMode, profiles: HubProfiles | null,
  startMode: (agent: AgentKind, mode: UnattendedMode, model?: string | null, provider?: string) => Promise<ChatPermissionMode>
): Promise<ExecutorStart> {
  if (!proposal.profileId) {
    const modelProvider = proposal.modelProvider ?? undefined
    return { agent: proposal.agent, model: proposal.model ?? undefined, effort: proposal.effort ?? undefined, modelProvider, permissionMode: await startMode(proposal.agent, mode, proposal.model, modelProvider) }
  }
  const profile = profiles?.saved(proposal.profileId) ?? null
  const blocker = checkExecutorProfile(profile)
  if (!profile || blocker) throw new Rejection(blocker ?? 'profile-not-found', EXECUTOR_UNFIT[blocker ?? 'profile-not-found'])
  const { agent } = profile
  const model = profile.model ?? undefined
  const modelProvider = profile.modelProvider ?? undefined
  const run = routineProfileRun(profile, {})
  const permissionMode = run.kind === 'waits' ? await profiles?.heldMode(profile) ?? run.mode
    : await startMode(agent, run.kind === 'allowed' ? run.mode : mode, model, modelProvider)
  return { agent, model, effort: profile.effort ?? undefined, modelProvider, permissionMode, profile }
}
