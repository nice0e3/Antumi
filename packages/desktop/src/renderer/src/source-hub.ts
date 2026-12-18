import { checkHubProfile, sourceHubRun, type AgentProfile, type AutoInvestigationConfig, type ChatPermissionMode } from '@antumi/protocol'

export type CoordinatorChoice = Pick<AutoInvestigationConfig, 'agent' | 'modelProvider' | 'model' | 'effort' | 'permissionMode' | 'profileId' | 'squadId'>

// The saved agents a source's hub can be picked to run as, by name: those that can, and the one
// picked, whatever has become of it, so the picker still names it.
export function hubChoices(profiles: readonly AgentProfile[], picked: string | null | undefined): AgentProfile[] {
  return profiles.filter((each) => checkHubProfile(each) === null || each.id === picked).sort((a, b) => a.name.localeCompare(b.name))
}

// The settings with the hub picked in the dialog: every field of the choice, so one it left out
// (a model or mode picked for the bare agent before) does not linger under a saved agent.
export function withCoordinator<T extends CoordinatorChoice>(settings: T, choice: CoordinatorChoice): T {
  const { agent, modelProvider, model, effort, permissionMode, profileId, squadId } = choice
  return { ...settings, agent, modelProvider, model, effort, permissionMode, profileId, squadId }
}

// The mode a saved agent's hub runs in, as the summary names it: the one picked, else the one the
// agent is held to, and null where it only reads (an agent that does, or one with no mode set).
export function hubRunMode(profile: Pick<AgentProfile, 'capability' | 'delegationMode' | 'permissions'>, picked: AutoInvestigationConfig['permissionMode']): string | null {
  const run = sourceHubRun(profile, picked)
  return run.kind === 'picked' || run.kind === 'held' ? run.mode : null
}

// The mode a bare agent's hub runs in, as the summary and the picker name it: the one picked, else
// null where core only reads (answering for the user) because it has no mode of its own to follow.
// A core before that still ran in the agent's discussion mode.
export function bareHubRunMode(picked: AutoInvestigationConfig['permissionMode'], discussion: ChatPermissionMode, readsUnpicked: boolean): ChatPermissionMode | null {
  return picked ?? (readsUnpicked ? null : discussion)
}
