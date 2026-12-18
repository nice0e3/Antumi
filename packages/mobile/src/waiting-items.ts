import { conversationAsking, conversationWaiting, type Conversation, type ConversationRequest, type Task } from '@antumi/protocol'
import { t } from './i18n'
import { folderName, isCommandRequest, relativePath, where } from './labels'
import { isListedMobileConversation } from './listed-conversations'

// What waits on the user: the conversations the list puts first, the tasks handed back for review,
// and how each waiting conversation is told and answered. The list, the tab badges and the
// needs-you sheet all read it from here.

export function waitsOnUser(conversation: Conversation): boolean {
  return conversationWaiting(conversation) || conversationAsking(conversation)
}

// Listed conversations waiting on the user, latest first.
export function waitingConversations(conversations: Readonly<Record<string, Conversation>>, tasks: Readonly<Record<string, Pick<Task, 'status'>>>): Conversation[] {
  return Object.values(conversations)
    .filter((conversation) => waitsOnUser(conversation) && isListedMobileConversation(conversation, conversation.taskId ? tasks[conversation.taskId]?.status : undefined))
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

export function tasksToReview(tasks: Readonly<Record<string, Pick<Task, 'status'>>>): number {
  return Object.values(tasks).filter((task) => task.status === 'review').length
}

function plainApproval(request: ConversationRequest | null | undefined): request is ConversationRequest {
  return request?.kind === 'approval' && request.decisions.includes('allow') && request.tool !== null && !/ExitPlanMode|plan/i.test(request.tool)
}

// A plain approval answered with allow or deny where it is shown; a plan, or a phone that only
// views, goes to the chat instead. Nobody allows a command they were not shown in full, so a
// command is answered in place only when all of it fits there: room is how many characters the
// place shows (unlimited where the command can be unfolded).
export function quickAnswer(request: ConversationRequest | null | undefined, operates: boolean, room = Infinity): boolean {
  return operates && plainApproval(request) && (!isCommandRequest(request.tool) || commandFits(request.title, room))
}

// A plain approval that quickAnswer leaves to the chat for its length: the place offers to open it.
export function opensToAnswer(request: ConversationRequest | null | undefined, operates: boolean, room = Infinity): boolean {
  return operates && plainApproval(request) && !quickAnswer(request, operates, room)
}

// Whether a command shows whole in room characters on one line. The title core sends stops at the
// command's first line, marked with an ellipsis when there was more, so that much is never whole.
export function commandFits(command: string, room: number): boolean {
  return !command.includes('\n') && !command.endsWith('…') && textWidth(command) <= room
}

// Wide characters (CJK, full-width forms) take two columns of a monospaced line.
function textWidth(text: string): number {
  let width = 0
  for (const char of text) width += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|[\u{20000}-\u{3fffd}]/u.test(char) ? 2 : 1
  return width
}

// What the request asks, its paths shown from the project.
export function requestText(conversation: Conversation): string {
  const request = conversation.chat?.request
  return request ? relativePath(request.title, conversation.projectPaths) : t('waitingShort')
}

export function requestIsCommand(conversation: Conversation): boolean {
  return isCommandRequest(conversation.chat?.request?.tool)
}

// Where a waiting conversation comes from: the conversation that delegated it, else its project.
export function waitingContext(conversation: Conversation, caller: Conversation | undefined): string {
  if (caller) return t('delegatedBy', { name: caller.title || where(caller) })
  const project = conversation.projectPaths[0]
  const place = project ? folderName(project) : where(conversation)
  // A team's or a group chat's member is listed only while it waits: said, so it does not read as
  // a conversation of the user's own.
  const member = conversation.squadRunId ? t('teamMember') : conversation.discussionId ? t('groupMember') : null
  return member ? `${member} · ${place}` : place
}
