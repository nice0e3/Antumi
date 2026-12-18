import { conversationAsking, conversationWaiting } from './conversation'
import type { Conversation } from './conversation'
import type { Task } from './task'

// Which conversations the list shows at all, as the Android app's listed-conversations.ts. Live
// updates deliver internal conversations too, so a request can still open its chat; the list
// mirrors conversations.list(includeTasks, includeDelegates, includeWaitingMembers).

// The status of a conversation's task, null for one without (or one the phone does not hold).
export function taskStatusOf(conversation: Conversation, tasks: Map<string, Task>): string | null {
  if (conversation.taskId === null) return null
  const task = tasks.get(conversation.taskId)
  return task === undefined ? null : task.status
}

// Never helpers, archived ones, locked chat platform conversations or the chats of finished
// tasks; a delegated, team or group chat member only while it waits on the user.
export function listed(conversation: Conversation, taskStatus: string | null = null): boolean {
  if (conversation.helper || conversation.archived || conversation.locked) return false
  if (taskStatus === 'done' || taskStatus === 'abandoned') return false
  if (conversation.parentId !== null || conversation.squadRunId !== null || conversation.discussionId !== null) {
    return conversationWaiting(conversation) || conversationAsking(conversation)
  }
  return true
}

export function listedConversations(conversations: Iterable<Conversation>, tasks: Map<string, Task>): Conversation[] {
  const shown: Conversation[] = []
  for (const conversation of conversations) {
    if (listed(conversation, taskStatusOf(conversation, tasks))) shown.push(conversation)
  }
  return shown
}

// What the app's icon counts: the listed conversations waiting on the user, the list's first
// section. The computer's pushes count the same while the app is closed (protocol's waitingCount,
// which knows no tasks: the two differ only for a finished task's chat still waiting).
export function waitingCount(conversations: Iterable<Conversation>, tasks: Map<string, Task>): number {
  let count = 0
  for (const conversation of listedConversations(conversations, tasks)) {
    if (conversationWaiting(conversation) || conversationAsking(conversation)) count += 1
  }
  return count
}
