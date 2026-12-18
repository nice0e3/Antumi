import { conversationAsking, conversationCrashed, conversationWaiting, conversationWorking, folderName, isCommandRequest, relativePath, where } from './conversation'
import type { Conversation, ConversationRequest } from './conversation'
import { conversationListProject } from './conversation-projects'
import { listedConversations } from './listed-conversations'
import type { Task } from './task'
import { say } from './words'

// How the conversation list reads a conversation, as the Android app's conversation-rows.ts and
// waiting-items.ts: its state, the word for it, its section, and whether a waiting one is answered
// in place. The list, the tab badge and the needs-you bar all read it from here.

// waiting, running, done, failed or idle
export type ConversationStatus = string

export function waitsOnUser(conversation: Conversation): boolean {
  return conversationWaiting(conversation) || conversationAsking(conversation)
}

export function conversationStatus(conversation: Conversation): ConversationStatus {
  if (waitsOnUser(conversation)) return 'waiting'
  if (conversationWorking(conversation)) return 'running'
  if (conversationCrashed(conversation) || conversation.lastTurnState === 'failed') return 'failed'
  // lastTurnState is what this core saw settle; one it did not see reads as idle.
  if (conversation.lastTurnState === 'completed') return 'done'
  return 'idle'
}

// What the second line leads with, in the status colour: approval, question, working, done or
// failed; '' for idle, which says nothing.
export function stateWord(conversation: Conversation): string {
  const status = conversationStatus(conversation)
  if (status === 'waiting') return conversation.request !== null && conversation.request.kind === 'question' ? 'question' : 'approval'
  if (status === 'running') return 'working'
  if (status === 'done' || status === 'failed') return status
  return ''
}

// When the turn under way began, for a live timer; null when the core does not say.
export function turnStart(conversation: Conversation): number | null {
  return conversationStatus(conversation) === 'running' ? conversation.turnStartedAt : null
}

function twoDigits(value: number): string {
  return value < 10 ? `0${value}` : `${value}`
}

// "3:12", or "1:04:09" past an hour.
export function elapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = twoDigits(total % 60)
  return hours > 0 ? `${hours}:${twoDigits(minutes)}:${seconds}` : `${minutes}:${seconds}`
}

export interface ConversationSections {
  waiting: Conversation[]
  running: Conversation[]
  recent: Conversation[]
}

// Recent conversations the list keeps: the rest are on the computer.
export const RECENT_LIMIT = 100

// Inbox order: what waits on the user, then what is at work, then the rest, each latest first; of
// the conversations given, which the caller has narrowed to what the list shows.
export function conversationSections(conversations: Conversation[]): ConversationSections {
  const sections: ConversationSections = { waiting: [], running: [], recent: [] }
  const shown = conversations.slice().sort((a: Conversation, b: Conversation) => b.updatedAt - a.updatedAt)
  for (const conversation of shown) {
    const status = conversationStatus(conversation)
    if (status === 'waiting') sections.waiting.push(conversation)
    else if (status === 'running') sections.running.push(conversation)
    else if (sections.recent.length < RECENT_LIMIT) sections.recent.push(conversation)
  }
  return sections
}

// Listed conversations waiting on the user, latest first: the list's first section, the tab's
// count, the needs-you bar and the app's icon.
export function waitingConversations(conversations: Iterable<Conversation>, tasks: Map<string, Task>): Conversation[] {
  return conversationSections(listedConversations(conversations, tasks).filter((conversation: Conversation) => waitsOnUser(conversation))).waiting
}

// Narrowed to one project (null for all), and to what a search matches by title, project or chat
// text (hits: the conversations its text search found, null before it answers).
export function filterConversations(conversations: Conversation[], project: string | null, query: string, hits: Set<string> | null,
  tasks: Map<string, Task>): Conversation[] {
  const needle = query.trim().toLocaleLowerCase()
  return conversations.filter((conversation: Conversation) => {
    const own = conversationListProject(conversation, tasks)
    if (project !== null && own !== project) return false
    if (needle.length === 0) return true
    const names = [conversation.title].concat(conversation.projectPaths.map(folderName)).concat([folderName(own ?? '')])
    return names.some((value: string) => value.toLocaleLowerCase().indexOf(needle) >= 0) || (hits !== null && hits.has(conversation.id))
  })
}

// Where a waiting conversation comes from, as waiting-items.ts's waitingContext: the conversation
// that delegated it, else where it works. A team's or a group chat's member is listed only while
// it waits, so it says so, lest it read as a conversation of the user's own.
export function waitingContext(conversation: Conversation, caller: Conversation | undefined): string {
  if (caller !== undefined) return say('delegated_by', caller.title.length > 0 ? caller.title : where(caller))
  const member = conversation.squadRunId !== null ? say('team_member') : conversation.discussionId !== null ? say('group_member') : ''
  return member.length > 0 ? `${member} · ${where(conversation)}` : where(conversation)
}

function plainApproval(request: ConversationRequest | null): boolean {
  return request !== null && request.kind === 'approval' && request.decisions.indexOf('allow') >= 0 && request.tool !== null &&
    !/ExitPlanMode|plan/i.test(request.tool)
}

// Wide characters (CJK, full-width forms) take two columns of a monospaced line.
function textWidth(text: string): number {
  let width = 0
  for (const char of text) width += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(char) ? 2 : 1
  return width
}

// Whether a command shows whole in room characters on one line. The title core sends stops at the
// command's first line, marked with an ellipsis when there was more, so that much is never whole.
export function commandFits(command: string, room: number): boolean {
  return command.indexOf('\n') < 0 && !command.endsWith('…') && textWidth(command) <= room
}

// A plain approval answered with allow or deny where it is shown; a plan, or a phone that only
// views, goes to the chat instead. Nobody allows a command they were not shown in full, so a
// command is answered in place only when all of it fits: room is how many characters the place
// shows (unlimited where the command is shown whole).
export function quickAnswer(request: ConversationRequest | null, operates: boolean, room: number = Infinity): boolean {
  if (!operates || request === null || !plainApproval(request)) return false
  return !isCommandRequest(request.tool) || commandFits(request.title, room)
}

// A plain approval that quickAnswer leaves to the chat for its length: the place offers to open it.
export function opensToAnswer(request: ConversationRequest | null, operates: boolean, room: number = Infinity): boolean {
  return operates && plainApproval(request) && !quickAnswer(request, operates, room)
}

// What the request asks, its paths shown from the project.
export function requestText(conversation: Conversation): string {
  return conversation.request !== null ? relativePath(conversation.request.title, conversation.projectPaths) : say('waiting_short')
}

export function requestIsCommand(conversation: Conversation): boolean {
  return isCommandRequest(conversation.request !== null ? conversation.request.tool : null)
}

// How many monospaced characters of a command fit beside a row's two buttons, at 12 vp: what is
// left of the window after the margins, the row's insets and the buttons.
export function commandRoom(windowWidth: number, fontScale: number): number {
  return Math.floor((windowWidth - 2 * 16 - 40 - 14 - 2 * (56 + 6) - 20) / (7.3 * Math.max(1, fontScale)))
}
