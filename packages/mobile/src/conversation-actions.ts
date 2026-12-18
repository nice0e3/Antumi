import type { Conversation } from '@antumi/protocol'

export function canManageConversation(conversation: Conversation): boolean {
  return !conversation.taskId && !conversation.parentConversationId && !conversation.squadRunId && !conversation.discussionId && !conversation.helperOf
}

export function canArchiveConversation(conversation: Conversation): boolean {
  return canManageConversation(conversation) && !conversation.starting
    && (!conversation.sessionId || conversation.chat?.turn === 'idle')
}

// Whether a turn is under way, as the computer's composer reads it: the conversation's own turn
// and nothing else. An open delegation is a member working, not this conversation, so it neither
// shows the working line nor turns send into queue and stop (conversationWorking counts it, as a
// list's status dot should).
export function turnRunning(conversation: Conversation): boolean {
  return conversation.chat?.turn === 'running' || conversation.chat?.turn === 'awaiting'
}

// Whether the composer queues a message and offers to stop: a turn is under way, not just
// background work left running between two turns, where a message starts the next one.
export function composerBusy(conversation: Conversation): boolean {
  return turnRunning(conversation) && !conversation.chat?.betweenTurns
}
