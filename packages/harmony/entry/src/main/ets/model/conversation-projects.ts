import { folderName } from './conversation'
import type { Conversation } from './conversation'
import type { Task } from './task'

// Which project the list files a conversation under, and the projects it can be narrowed to, as
// the Android app's conversation-projects.ts.

// The repository the computer lists it under comes first: it is spelled one way for a task's chat
// and any other, where the task's own path may reach the same folder through a link. A task's chat
// not placed yet keeps its task's project, its own folder being the task's worktree. null for none.
export function conversationListProject(conversation: Conversation, tasks: Map<string, Task>): string | null {
  if (conversation.projectGroupPath !== null) return conversation.projectGroupPath
  const task = conversation.taskId !== null ? tasks.get(conversation.taskId) : undefined
  if (task !== undefined && task.repos.length > 0) return task.repos[0]
  return conversation.projectPaths.length > 0 ? conversation.projectPaths[0] : null
}

// The projects a list can be narrowed to, by folder name, the full path parting the same names.
export function listedProjects(conversations: Conversation[], tasks: Map<string, Task>): string[] {
  const paths: string[] = []
  for (const conversation of conversations) {
    const path = conversationListProject(conversation, tasks)
    if (path !== null && paths.indexOf(path) < 0) paths.push(path)
  }
  return paths.sort((a: string, b: string) => folderName(a).localeCompare(folderName(b)) || a.localeCompare(b))
}

// The line under a project's name in the picker: its path only where another shares its folder
// name, since that is what tells them apart and otherwise noise.
export function projectDetail(path: string, projects: string[]): string {
  const name = folderName(path)
  return projects.filter((each: string) => folderName(each) === name).length > 1 ? path : ''
}
