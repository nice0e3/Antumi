import { checkRoutineProfile, type AgentProfile, type Routine, type RoutineFields, type RoutineProfileBlocker, type RoutineProfileTarget } from '@antumi/protocol'
import { useCore } from './core-store'
import { t } from './i18n'
import { createRoutine, updateRoutine } from './routines'

export function useAgentPatrolSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('agent-patrol') ?? false)
}

// What a patrol is told to do, until the user edits it in the routine editor.
export const PATROL_PROMPT = [
  '巡视一圈，把值得我处理的事记成待办。只看不动手：不改文件，不替我回复、确认或处理任何事。',
  '',
  '看这些地方，用你能用的工具，看不到的就跳过：',
  '- 等我验收的任务：history_list 里状态是「待验收」的任务。',
  '- 在等我回答或确认的会话：history_list 里标着「在等用户回答或确认」的会话。',
  '- 失败的定时任务运行：history_list 里「定时任务的一次运行」，需要时用 history_read 看它是不是失败了。',
  '- 收件箱里指派给我的事项。',
  '- 常驻项目里失败的检查：最近的 CI、测试或构建结果。',
  '有 antumi_work_list 的话，也看看你自己手上的工作。',
  '',
  '记之前先用 user_todo_list 看已有的待办，已经记过的不再记。',
  '最多记 5 条，用 user_todo_add 记在一组「巡视」下，每条一句话，写清是什么、在哪里、为什么值得我看。',
  '没有值得记的就什么都不记。最后用一两句话说明看了哪些地方。'
].join('\n')

// The routine the agent's patrol switch turned on, the first made where there are several.
export function patrolRoutine(routines: readonly Routine[], profileId: string): Routine | null {
  return routines.filter((routine) => routine.patrol && routine.target.kind === 'profile' && routine.target.profileId === profileId)
    .sort((a, b) => a.createdAt - b.createdAt)[0] ?? null
}

// What turning patrol on makes: every weekday at 10:00, told to only look, a conversation of its own each run,
// in the agent's resident projects. Everything about it is the user's to change in the routine editor.
export function patrolFields(profile: Pick<AgentProfile, 'id' | 'name' | 'capability' | 'projectPaths'>): RoutineFields {
  const target: RoutineProfileTarget = {
    kind: 'profile', profileId: profile.id, into: 'new', projectPaths: profile.projectPaths ?? [], text: PATROL_PROMPT,
    ...(profile.capability === 'develop' ? { readOnly: true } : {})
  }
  return { title: t('AgentPatrol.routineTitle', { name: profile.name }), schedule: { kind: 'weekdays', time: '10:00' }, target, patrol: true }
}

// Why the switch cannot turn patrol on: its routine as it stands, or the preset, which only looks.
export function patrolBlocker(profile: Pick<AgentProfile, 'agent' | 'capability' | 'archivedAt' | 'audience'>, routine: Pick<Routine, 'target'> | null, home: boolean): RoutineProfileBlocker | null {
  const target = routine?.target.kind === 'profile' ? routine.target : { into: 'new' as const, readOnly: true }
  return checkRoutineProfile(profile, target, home)
}

export function patrolBlockerText(blocker: RoutineProfileBlocker, agent: string): string {
  switch (blocker) {
    case 'agent-unattended-unsupported': return t('AgentPatrol.unattendedUnsupported', { agent })
    case 'profile-for-channels': return t('AgentPatrol.forChannels')
    case 'profile-archived': return t('AgentPatrol.archived')
    case 'profile-not-found': return t('AgentPatrol.notSaved')
    case 'routine-home-unsupported': return t('AgentPatrol.homeUnsupported')
  }
}

// Turning it on makes the routine, or resumes the one it made before; off pauses it. Null where
// core refused, which says why.
export function setPatrol(profile: Pick<AgentProfile, 'id' | 'name' | 'capability' | 'projectPaths'>, routine: Routine | null, on: boolean): Promise<Routine | null> {
  if (routine) return updateRoutine(routine.id, { enabled: on })
  return on ? createRoutine(patrolFields(profile)) : Promise.resolve(null)
}
