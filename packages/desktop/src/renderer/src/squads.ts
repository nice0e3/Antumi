import { useEffect } from 'react'
import { agentDescriptor, agentSupportsReadOnly, permissionModesForClient, squadMemberMode, squadMemberOwnMode, squadReadOnlyIssues, squadTeamModes, startModes, type AgentKind, type ChatPermissionMode, type AgentProfile, type Squad, type SquadFields, type SquadMember, type SquadReadOnlyIssue, type SquadRun } from '@antumi/protocol'
import { perform, selectSquad, useCore } from './core-store'
import { isPluginPanel } from './utility-panel-order'
import { setPreference, usePreferences } from './preferences'
import { replaySummaryChanges } from './attention-summaries'
import { t } from './i18n'
import { agentLabel } from './labels'

// Mirrors SquadService.resolve: linked roles supply the engine, provider and model while each squad slot keeps its name and capability.
export function resolveSquadMembers(members: readonly SquadMember[], profiles: Readonly<Record<string, AgentProfile>>): SquadMember[] {
  return members.map((member) => {
    const profile = member.profileId ? profiles[member.profileId] : undefined
    if (!profile) return member
    return { ...member, agent: profile.agent, model: profile.model, effort: profile.effort, modelProvider: profile.modelProvider }
  })
}

export function resolveSquadRoster(squad: Pick<Squad, 'members' | 'leaderId'>, profiles: Readonly<Record<string, AgentProfile>>): SquadMember[] {
  return resolveSquadMembers(squad.members, profiles)
}

export function defaultSquadMembers(installed: readonly AgentKind[], providerFor: (agent: AgentKind) => string | null, labels: {
  leader: string; leaderRole: string; developer: string; developerRole: string; reviewer: string; reviewerRole: string
}, createId: () => string = () => crypto.randomUUID()): SquadMember[] {
  const [leader = 'claude', reviewer = leader] = installed.filter(agentSupportsReadOnly)
  const developer = installed[0] ?? 'claude'
  return [
    { id: createId(), name: labels.leader, agent: leader, modelProvider: providerFor(leader), model: null, effort: null, role: labels.leaderRole, capability: 'readOnly' },
    { id: createId(), name: labels.developer, agent: developer, modelProvider: providerFor(developer), model: null, effort: null, role: labels.developerRole, capability: 'develop' },
    { id: createId(), name: labels.reviewer, agent: reviewer, modelProvider: providerFor(reviewer), model: null, effort: null, role: labels.reviewerRole, capability: 'readOnly' }
  ]
}

export function defaultAddedMember(installed: readonly AgentKind[], providerFor: (agent: AgentKind) => string | null, name: string, createId: () => string = () => crypto.randomUUID()): SquadMember {
  const reader = installed.find(agentSupportsReadOnly)
  const agent = reader ?? installed[0] ?? 'claude'
  return { id: createId(), name, agent, modelProvider: providerFor(agent), model: null, effort: null, role: '', capability: reader ? 'readOnly' : 'develop' }
}

// Each developer of a team with the mode it works in, as core settles it when the team starts with
// leave to bypass, which a launch gives (squadMemberMode). runtimeOf: the backend an agent runs on
// here; onProvider: whether a member runs on a model provider. Whether its model takes auto is not
// known without its catalog, so a pick of auto, which core checked on save, counts as offered.
export function squadMemberModes(squad: Pick<Squad, 'members' | 'leaderId'>, profiles: Readonly<Record<string, AgentProfile>>,
  runtimeOf: (agent: AgentKind) => string | null, onProvider: (member: SquadMember) => boolean): { member: SquadMember; mode: ChatPermissionMode }[] {
  return squad.members.filter((member) => member.id !== squad.leaderId && member.capability === 'develop').map((each) => {
    const profile = each.profileId ? profiles[each.profileId] : undefined
    const member = profile ? { ...resolveSquadMembers([each], profiles)[0]!, profile } : each
    const provider = onProvider(member)
    const offered = startModes(member.agent, undefined, (provider ? agentDescriptor(member.agent).providerBackend : undefined) ?? runtimeOf(member.agent), provider)
    const own = squadMemberOwnMode(member)
    return { member, mode: squadMemberMode(member, own === 'auto' && !offered.includes('auto') ? [...offered, own] : offered) }
  })
}

export function squadModeLabel(mode: ChatPermissionMode): string {
  return mode === 'ask' ? t('ChatPlan.askEachTime') : mode === 'acceptEdits' ? t('ChatPlan.acceptEditsAutomatically') : mode === 'bypass' ? t('ChatPlan.allowEverything') : t('SquadLaunchDialog.automatic')
}

// Tracks explicit per-squad permission writes (including same-value writes) so a slow launch
// response cannot overwrite a newer choice switched from the live run panel during setup.
const squadModeWrites = new Map<string, number>()

export function squadModeVersion(squadId: string): number {
  return squadModeWrites.get(squadId) ?? 0
}

export function rememberSquadMode(squadId: string, mode: ChatPermissionMode): void {
  squadModeWrites.set(squadId, squadModeVersion(squadId) + 1)
  setPreference('squadModes', { ...usePreferences.getState().squadModes, [squadId]: mode })
}

// A squad that started shows its run beside the task's chat, if the user is still there; an open
// tool panel (terminal, browser…) is left in place, as the user may be watching setup in it.
export function showSquadRun(taskId: string): void {
  const state = useCore.getState()
  if (state.section !== 'tasks' || state.selectedId !== taskId || state.view !== 'chat') return
  const toolOpen = state.browserPanelOpen || state.terminalPanelOpen || state.portsPanelOpen || state.filesPanelOpen || state.gitPanelOpen || state.utilityPanelOrder.some(isPluginPanel)
  useCore.setState({ taskInspectorTab: 'squad', ...(toolOpen ? {} : { inspectorOpen: true }) })
}

export function squadReadOnlyIssueText(issue: SquadReadOnlyIssue): string {
  return t('SquadLaunchDialog.memberReadOnlyUnsupported', {
    name: issue.memberName, agent: agentLabel(issue.agent)
  })
}

export async function saveSquad(fields: SquadFields, id?: string, shouldOpen: () => boolean = () => true, onError?: (message: string) => void): Promise<Squad | null> {
  const squad = await perform((rpc) => id ? rpc.call('squads.update', { id, ...fields }) : rpc.call('squads.create', fields), onError)
  if (squad) {
    useCore.setState((state) => ({ squads: { ...state.squads, [squad.id]: squad } }))
    if (shouldOpen()) selectSquad(squad.id)
  }
  return squad
}

export function useSquadRuns(taskId: string): SquadRun[] {
  const rpc = useCore((state) => state.rpc)
  const runs = useCore((state) => state.squadRuns)
  useEffect(() => {
    if (!rpc?.features.includes('squads')) return
    let current = true
    const changes = new Map<string, SquadRun | null>()
    const off = rpc.on('squads.runChanged', ({ run }) => { if (run.taskId === taskId) changes.set(run.id, run) })
    void rpc.call('squads.runs', { id: taskId }).then((list) => {
      if (!current) return
      useCore.setState((state) => ({ squadRuns: { ...state.squadRuns, ...replaySummaryChanges(list, changes) } }))
    }, (error: unknown) => {
      if (current) useCore.setState({ error: error instanceof Error ? error.message : String(error) })
    }).finally(off)
    return () => { current = false; off() }
  }, [rpc, taskId])
  return Object.values(runs).filter((run) => run.taskId === taskId).sort((a, b) => b.createdAt - a.createdAt)
}

// A member's fallback agent has no seat on this team: the third round's reroute would have nowhere
// to land, so that work stays failed instead of being handed on.
export function fallbackWithoutSeat(members: readonly SquadMember[], profile: AgentProfile | null | undefined): boolean {
  return Boolean(profile?.fallbackProfileId) && !members.some((each) => each.profileId === profile?.fallbackProfileId)
}

// What keeps a team's read-only member off its agent kind: nothing on a core that holds them
// to their role by their instructions (feature read-only-by-instruction); else a kind with no read-only mode.
export function squadSeatIssues(squad: Pick<Squad, 'members' | 'leaderId'>, byInstruction: boolean): SquadReadOnlyIssue[] {
  return byInstruction ? [] : squadReadOnlyIssues(squad)
}

// The permission choices a team member editor can offer. A member's saved mode is a
// delegation mode, so translate an agent's native presets (DSH) to those common names first.
export function teamMemberModes(agent: AgentKind, modes: readonly ChatPermissionMode[]): ChatPermissionMode[] {
  return permissionModesForClient(agent, modes, false).filter((mode) => squadTeamModes(true).includes(mode))
}
export function readOnlySeat(agent: AgentKind, byInstruction: boolean): boolean {
  return byInstruction || agentSupportsReadOnly(agent)
}
