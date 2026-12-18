import type { Conversation } from './conversation'

// What a phone may do to a conversation from the list, as the Android app's conversation-actions.ts:
// a task's chat and a delegated, team, group chat or helper member stay with their owner.

export function canManageConversation(conversation: Conversation): boolean {
  return conversation.taskId === null && conversation.parentId === null && conversation.squadRunId === null &&
    conversation.discussionId === null && !conversation.helper
}

// Deleting is offered while it works; archiving waits for an idle agent.
export function canArchiveConversation(conversation: Conversation): boolean {
  return canManageConversation(conversation) && !conversation.starting && (conversation.sessionId === null || conversation.turn === 'idle')
}
