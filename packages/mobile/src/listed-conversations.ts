import { conversationAsking, conversationWaiting, isHelper, isLocked, type Conversation, type TaskStatus } from '@antumi/protocol'

// Live updates deliver internal conversations so approval alerts can still open their chat;
// the main list mirrors conversations.list(includeTasks, includeDelegates, includeWaitingMembers)
// and shows delegated, squad and group chat members only while they wait on the user. An agent's
// open platform conversations are listed, as they are on the desktop; locked ones only answer
// questions there and are not.
export function isListedMobileConversation(conversation: Conversation, taskStatus?: TaskStatus): boolean {
  if (isHelper(conversation) || conversation.archivedAt != null || isLocked(conversation)) return false
  if (taskStatus === 'done' || taskStatus === 'abandoned') return false
  if (conversation.parentConversationId || conversation.squadRunId || conversation.discussionId) {
    return conversationWaiting(conversation) || conversationAsking(conversation)
  }
  return true
}
