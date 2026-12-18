import { t } from './i18n'
import { isHelper } from '@antumi/protocol'
import { PLAN_TOOLS, type Conversation, type ConversationRequest } from '@antumi/protocol'
import { actionableItems, named, squadMemberName, waiting, working, type ActionableTarget, type Snapshot } from './attention'
import type { AgentKind } from '@antumi/protocol'

// One conversation on the card of waiting requests, under its task's name when it has one.
export type PopupEntry = { conversationId: string; title: string; target: ActionableTarget; request: ConversationRequest }

// What a close puts away: the conversation's requests as they stood, so one more coming up, or
// the oldest answered elsewhere, brings it back.
export const popupKey = (conversationId: string, request: ConversationRequest): string =>
  `${conversationId}:${request.requestId}:${request.open}`

// A turn held up on the user, not a question asked in passing that nothing waits on.
const blocking = (conversation: Conversation): boolean => waiting(conversation) && conversation.chat?.request?.async !== true

// What the card offers, longest waiting first: every chat whose turn waits on the user, a task's
// under the task (and a squad member's under its task + member name, opening that member's chat),
// less those the user closed the card on.
export function popupQueue(s: Pick<Snapshot, 'tasks' | 'conversations' | 'squadRuns'>, closed: ReadonlySet<string>): PopupEntry[] {
  return actionableItems(s).flatMap((item) => {
    const { conversationId, request } = item
    if (item.primaryReason !== 'awaiting' || !conversationId || !request || request.async) return []
    if (closed.has(popupKey(conversationId, request))) return []
    const conversation = s.conversations[conversationId]
    const isSquadMember = item.target.kind === 'task' && Boolean(conversation?.squadRunId) && s.tasks[item.target.id]?.conversationId !== conversationId
    const target: ActionableTarget = isSquadMember ? { kind: 'conversation', id: conversationId } : item.target
    return [{ conversationId, title: item.title, target, request }]
  })
}

// One chat on the island while nothing is asked: its agent at work, or a reply the user has not
// looked at (as the main window says, which alone knows). Under its task's name when it has
// one, most recently active first. A chat held up on the user is on the card instead.
export type ActivityEntry = { conversationId: string; title: string; target: ActionableTarget; agent: AgentKind; state: 'running' | 'replied' }

export function islandActivity(s: Pick<Snapshot, 'tasks' | 'conversations' | 'squadRuns'>, unseen: ReadonlySet<string>): ActivityEntry[] {
  // A task the user closed has nothing left to read, as in the inbox.
  const closed = (task: Snapshot['tasks'][string] | undefined) => task?.status === 'done' || task?.status === 'abandoned'
  const settled = new Set(Object.values(s.tasks).flatMap((task) => closed(task) && task.conversationId ? [task.conversationId] : []))
  return Object.values(s.conversations)
    .flatMap((conversation) => {
      if (isHelper(conversation) || conversation.archivedAt != null || waiting(conversation)) return []
      const run = conversation.squadRunId ? s.squadRuns?.[conversation.squadRunId] : undefined
      const taskId = conversation.taskId ?? run?.taskId
      const read = settled.has(conversation.id) || closed(taskId ? s.tasks[taskId] : undefined)
      const state: ActivityEntry['state'] | null = working(conversation) ? 'running' : unseen.has(conversation.id) && !read ? 'replied' : null
      if (!state) return []
      const { title, target } = named(conversation, s.tasks, s.squadRuns)
      const isSquadMember = Boolean(conversation.squadRunId && (!taskId || s.tasks[taskId]?.conversationId !== conversation.id))
      const entryTitle = isSquadMember && target.kind === 'task' ? `${title} · ${run ? squadMemberName(run, conversation) : conversation.profile?.name || conversation.title}` : title
      const entryTarget: ActionableTarget = isSquadMember ? { kind: 'conversation', id: conversation.id } : target.kind === 'task' ? target : { kind: 'conversation', id: conversation.id }
      return [{ conversation, entry: { conversationId: conversation.id, title: entryTitle, target: entryTarget, agent: conversation.agent, state } }]
    })
    .sort((a, b) => b.conversation.updatedAt - a.conversation.updatedAt)
    .map(({ entry }) => entry)
}

// What the card's header marks the request as: a question, a plan to approve, or a permission.
export type PopupKind = 'question' | 'plan' | 'permission'
export function popupKind(request: ConversationRequest): PopupKind {
  if (request.kind === 'question') return 'question'
  return request.tool !== null && PLAN_TOOLS.has(request.tool) ? 'plan' : 'permission'
}

export function popupLabel(request: ConversationRequest): string {
  const kind = popupKind(request)
  return kind === 'question' ? t('requestPopup.hasAQuestion') : kind === 'plan' ? t('requestPopup.planAwaitingApproval') : t('requestPopup.awaitingYourPermission')
}

// Whether the card is worth bringing up: a chat now held up on the user, or held up on something
// more than before. A chat seen for the first time is not news (the list arriving on connect).
export function newlyWaiting(prev: Snapshot['conversations'], next: Snapshot['conversations']): boolean {
  return Object.values(next).some((conversation) => {
    if (isHelper(conversation) || conversation.archivedAt != null) return false
    const before = prev[conversation.id]
    if (!before || before === conversation || !blocking(conversation)) return false
    if (!blocking(before)) return true
    const was = before.chat?.request
    const is = conversation.chat?.request
    return was?.requestId !== is?.requestId || (is?.open ?? 0) > (was?.open ?? 0)
  })
}

export function followPopupComposition(report: (composing: boolean) => void, target: EventTarget = window): () => void {
  let composing = false
  const start = () => {
    if (composing) return
    composing = true
    report(true)
  }
  const end = () => {
    if (!composing) return
    composing = false
    report(false)
  }
  target.addEventListener('compositionstart', start)
  target.addEventListener('compositionend', end)
  target.addEventListener('blur', end, true)
  return () => {
    target.removeEventListener('compositionstart', start)
    target.removeEventListener('compositionend', end)
    target.removeEventListener('blur', end, true)
    end()
  }
}
