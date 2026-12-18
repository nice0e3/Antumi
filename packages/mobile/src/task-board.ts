import { checkCancel, checkChatResume, checkMove, type AgentProfile, type Task } from '@antumi/protocol'
import { agentName, folderName } from './labels'
import { dependenciesOf, startBlockerOf } from './task-start'

// How the phone lays out the task board and a task's page: the sections by status, and which
// actions a task offers there. Whether an action is allowed is protocol's rule, never decided here.

export type TaskSections = { review: Task[]; running: Task[]; pending: Task[]; finished: Task[] }

// A task's project is its primary repo, as the conversation list files its chat.
export function taskProject(task: Pick<Task, 'repos'>): string | undefined {
  return task.repos[0]?.path
}

export function taskProjects(tasks: readonly Task[], locale: string): string[] {
  const paths = new Set(tasks.flatMap((task) => taskProject(task) ?? []))
  return [...paths].sort((a, b) => folderName(a).localeCompare(folderName(b), locale) || a.localeCompare(b, locale))
}

// Who does it: the saved agent it is given to, else the agent; empty for one not given out yet.
export function taskAssignee(task: Pick<Task, 'agent' | 'profileId'>, profiles: readonly Pick<AgentProfile, 'id' | 'name'>[] | null): string {
  const profile = task.profileId ? profiles?.find((each) => each.id === task.profileId) : undefined
  return profile?.name ?? (task.agent ? agentName(task.agent) : '')
}

// "assignee · repo folders", the line under a task's title.
export function taskByline(task: Pick<Task, 'agent' | 'profileId' | 'repos'>, profiles: readonly Pick<AgentProfile, 'id' | 'name'>[] | null): string {
  return [taskAssignee(task, profiles), ...task.repos.map((repo) => folderName(repo.path))].filter(Boolean).join(' · ')
}

// What waits on the user first, then what is under way, then what is still to start; finished and
// abandoned tasks fold together at the end. Each latest first.
export function taskSections(tasks: readonly Task[], project: string | null): TaskSections {
  const sections: TaskSections = { review: [], running: [], pending: [], finished: [] }
  for (const task of [...tasks].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (project && taskProject(task) !== project) continue
    if (task.status === 'review') sections.review.push(task)
    else if (task.status === 'running') sections.running.push(task)
    else if (task.status === 'pending') sections.pending.push(task)
    else sections.finished.push(task)
  }
  return sections
}

// The chat a task's page leads to: the one it runs in, else the one its issue was analysed in.
function taskConversationId(task: Pick<Task, 'conversationId' | 'sourceInvestigationConversationId'>): string | null {
  return task.conversationId ?? task.sourceInvestigationConversationId ?? null
}

export type TaskAction = 'start' | 'open' | 'sendBack' | 'accept'

// The one or two main actions at the bottom of a task's page, primary last. A phone that only
// views gets none.
export function taskActions(task: Task, tasks: Record<string, Task>, operates: boolean): { action: TaskAction; primary: boolean }[] {
  if (!operates) return []
  const chat = taskConversationId(task) !== null
  switch (task.status) {
    case 'pending':
      if (startBlockerOf(task, tasks) === null) return [{ action: 'start', primary: true }]
      return chat ? [{ action: 'open', primary: true }] : []
    case 'running':
      return chat ? [{ action: 'open', primary: true }] : []
    case 'review': {
      // Sending back is a message to its chat, which goes on with the task as continuing does.
      const back = task.conversationId !== null && checkChatResume(task, dependenciesOf(task, tasks)) === null
      return [
        ...(back ? [{ action: 'sendBack' as const, primary: false }] : []),
        ...(checkMove(task, 'done') === null ? [{ action: 'accept' as const, primary: true }] : [])
      ]
    }
    default:
      return chat ? [{ action: 'open', primary: false }] : []
  }
}

type TaskMenuAction = 'markDone' | 'cancel'

// The rarer ones, behind the page's ellipsis: closing a task by hand (accepting is the main action
// under review), and giving it up.
export function taskMenu(task: Task, operates: boolean): TaskMenuAction[] {
  if (!operates) return []
  return [
    ...(task.status !== 'review' && checkMove(task, 'done') === null ? ['markDone' as const] : []),
    ...(checkCancel(task) === null ? ['cancel' as const] : [])
  ]
}
