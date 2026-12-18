import { t } from '../i18n'
import { checkTaskProfile, type AgentKind, type AgentProfile, type Squad, type Task } from '@antumi/protocol'
import { updateTask, useCore } from '../core-store'
import { useInstalledAgents } from '../installed-agents'
import { agentLabel } from '../labels'
import { AgentAvatar } from './AgentAvatar'
import { taskProfile } from '../task-profile'
import { useRecommendation } from './AgentQuota'
import { ChatPicker, type PickerOption, type PickerSize } from './ChatPicker'
import { AgentIcon, SquadIcon } from './icons'

const SQUAD = 'squad:'
const PROFILE = 'profile:'

// What a picker's value names: a saved agent, a squad, or one agent by its own name ('' is later).
export function executorValue(executor: { agent: AgentKind | null; squadId?: string | null; profileId?: string | null }): string {
  return executor.squadId ? `${SQUAD}${executor.squadId}` : executor.profileId ? `${PROFILE}${executor.profileId}` : executor.agent ?? ''
}

export function pickedExecutor(value: string): { kind: 'squad'; id: string } | { kind: 'profile'; id: string } | { kind: 'agent'; agent: string } {
  if (value.startsWith(SQUAD)) return { kind: 'squad', id: value.slice(SQUAD.length) }
  if (value.startsWith(PROFILE)) return { kind: 'profile', id: value.slice(PROFILE.length) }
  return { kind: 'agent', agent: value }
}

// The saved agents a task can be given to, by name; none where core does not know of it.
export function useTaskProfiles(): AgentProfile[] {
  const supported = useCore((state) => state.rpc?.features.includes('task-profiles') ?? false)
  const profiles = useCore((state) => state.agentProfiles)
  return supported ? Object.values(profiles).sort((a, b) => a.name.localeCompare(b.name)) : []
}

// The saved agent a task is given to: null once it is gone, undefined for a task given to none.
export function useTaskProfile(task: Pick<Task, 'profileId'>): AgentProfile | null | undefined {
  return useCore((state) => taskProfile(task, state.agentProfiles))
}

// The saved agents a task can be given to (value profile:<id>); one that takes no task any more
// only when it is the one picked.
export function profileOptions(profiles: readonly AgentProfile[], profileId: string | null): PickerOption[] {
  return profiles.filter((each) => checkTaskProfile(each) === null || each.id === profileId).map((each) => ({
    value: `${PROFILE}${each.id}`,
    label: each.name,
    description: t('RoutineEditor.savedAgentOn', { agent: agentLabel(each.agent) }) + (checkTaskProfile(each) === null ? '' : t('TaskExecutorPicker.unavailable')),
    icon: <AgentAvatar id={each.id} />
  }))
}

// Who can carry a task out, as a picker lists them: later, a saved agent, one agent, or a squad
// (value squad:<id>). An archived squad only when it is the one picked.
// `recommended`: the agent best spent now, by its quota (useRecommendation).
export function executorOptions(agents: readonly AgentKind[], squads: Readonly<Record<string, Squad>>, squadId: string | null, recommended: AgentKind | null = null, profiles: readonly AgentProfile[] = [], profileId: string | null = null): PickerOption[] {
  const listed = Object.values(squads).filter((each) => each.archivedAt === null || each.id === squadId)
  return [
    { value: '', label: t('TaskExecutorPicker.chooseLater'), icon: <AgentIcon agent={null} /> },
    ...profileOptions(profiles, profileId),
    ...agents.map((agent) => ({ value: agent, label: agentLabel(agent), description: agent === recommended ? t('TaskExecutorPicker.recommendedSingleAgent') : t('TaskExecutorPicker.singleAgent'), icon: <AgentIcon agent={agent} /> })),
    ...listed.map((each) => ({
      value: `${SQUAD}${each.id}`,
      label: each.name,
      description: t('TaskExecutorPicker.developmentSquadMembers', { value1: each.members.length - 1, value2: each.archivedAt !== null ? t('TaskExecutorPicker.archived') : '' }),
      icon: <SquadIcon />
    }))
  ]
}

// Who carries a pending task out: a saved agent, one agent, or a squad, picked as the app's other pickers pick.
export function TaskExecutorPicker({ task, size }: { task: Task; size?: PickerSize }) {
  const squads = useCore((state) => state.squads)
  const agents = useInstalledAgents()
  const profiles = useTaskProfiles()
  const given = useCore((state) => state.rpc?.features.includes('task-profiles') ?? false)
  const recommended = useRecommendation(agents)?.agent ?? null
  return (
    <span className="task-executor-picker">
      <span className="muted">{t('NewTaskDialog.assignee')}</span>
      <ChatPicker
        label={t('TaskExecutorPicker.taskAssignee')}
        value={executorValue(task)}
        placeholder={task.squadId ? t('NewTaskDialog.developmentSquad') : t('TaskExecutorPicker.chooseLater')}
        options={executorOptions(agents, squads, task.squadId ?? null, recommended, profiles, task.profileId ?? null)}
        size={size}
        placement="below"
        align="end"
        disabled={task.status !== 'pending'}
        onChange={(value) => {
          const picked = pickedExecutor(value)
          if (picked.kind === 'squad') void updateTask(task.id, { squadId: picked.id })
          else if (picked.kind === 'profile') void updateTask(task.id, { profileId: picked.id })
          else void updateTask(task.id, { squadId: null, ...(given ? { profileId: null } : {}), agent: agents.find((agent) => agent === picked.agent) ?? null })
        }}
      />
    </span>
  )
}
