import { conversationProject, type Conversation, type Task } from '@antumi/protocol'
import { folderName } from './labels'

type TaskProjects = Readonly<Record<string, Pick<Task, 'repos'>>>

export function conversationListProject(conversation: Conversation, tasks: TaskProjects): string | undefined {
  // The repository the computer lists it under comes first: it is spelled one way for a task's chat
  // and any other, where the task's own path may reach the same folder through a link. A task's
  // chat not placed yet keeps its task's project, its own folder being the task's worktree.
  const task = conversation.taskId ? tasks[conversation.taskId] : undefined
  return conversation.projectGroupPath ?? task?.repos[0]?.path ?? conversationProject(conversation)
}

// The projects a list can be narrowed to, by folder name, the full path parting the same names.
export function listedProjects(conversations: readonly Conversation[], tasks: TaskProjects, locale: string): string[] {
  const paths = new Set<string>()
  for (const conversation of conversations) {
    const path = conversationListProject(conversation, tasks)
    if (path) paths.add(path)
  }
  return [...paths].sort((a, b) => folderName(a).localeCompare(folderName(b), locale) || a.localeCompare(b, locale))
}
