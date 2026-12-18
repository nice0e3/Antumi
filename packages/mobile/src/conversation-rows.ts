import { conversationCrashed, conversationWorking, type Conversation, type Task } from '@antumi/protocol'
import { conversationListProject } from './conversation-projects'
import { folderName } from './labels'
import { waitsOnUser } from './waiting-items'

// How the conversation list reads a conversation: its state, the word for it, and which section it
// sits in. The glyph and row components draw what this says; other lists reuse it.

export type ConversationStatus = 'waiting' | 'running' | 'done' | 'failed' | 'idle'

// What the second line leads with, in the status colour; idle says nothing.
export type StateWord = 'approval' | 'question' | 'working' | 'done' | 'failed' | null

export function conversationStatus(conversation: Conversation): ConversationStatus {
  if (waitsOnUser(conversation)) return 'waiting'
  if (conversationWorking(conversation)) return 'running'
  if (conversationCrashed(conversation) || conversation.lastTurn?.state === 'failed') return 'failed'
  // lastTurn is what this core saw settle; one it did not see reads as idle.
  if (conversation.lastTurn?.state === 'completed') return 'done'
  return 'idle'
}

export function stateWord(conversation: Conversation): StateWord {
  switch (conversationStatus(conversation)) {
    case 'waiting': return conversation.chat?.request?.kind === 'question' ? 'question' : 'approval'
    case 'running': return 'working'
    case 'done': return 'done'
    case 'failed': return 'failed'
    default: return null
  }
}

// When the turn under way began, for a live timer; null when the core does not say.
export function turnStart(conversation: Conversation): number | null {
  return conversationStatus(conversation) === 'running' ? conversation.chat?.turnStartedAt ?? null : null
}

// "3:12", or "1:04:09" past an hour.
export function elapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = String(total % 60).padStart(2, '0')
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`
}

export type ConversationSections = { pinned: Conversation[]; waiting: Conversation[]; running: Conversation[]; recent: Conversation[] }

// Inbox order, each latest first: what waits on the user, pinned or not, then the other pinned
// chats, what is at work and the rest. A pinned chat that waits stays with what waits, so a long
// pinned list never pushes a request down the screen.
export function conversationSections(conversations: readonly Conversation[]): ConversationSections {
  const sections: ConversationSections = { pinned: [], waiting: [], running: [], recent: [] }
  for (const conversation of [...conversations].sort((a, b) => b.updatedAt - a.updatedAt)) {
    const status = conversationStatus(conversation)
    sections[status === 'waiting' ? 'waiting' : conversation.pinnedAt != null ? 'pinned' : status === 'running' ? 'running' : 'recent'].push(conversation)
  }
  return sections
}

type TaskProjects = Readonly<Record<string, Pick<Task, 'repos'>>>

// Narrowed to one project, and to what a search matches by title, project or chat text (hits).
export function filterConversations(conversations: readonly Conversation[], { project, query, hits, tasks }: {
  project: string | null; query: string; hits?: ReadonlySet<string>; tasks: TaskProjects
}): Conversation[] {
  const needle = query.trim().toLocaleLowerCase()
  return conversations.filter((conversation) => {
    const own = conversationListProject(conversation, tasks)
    if (project && own !== project) return false
    if (!needle) return true
    return [conversation.title, ...conversation.projectPaths.map(folderName), folderName(own ?? '')]
      .some((value) => value.toLocaleLowerCase().includes(needle)) || Boolean(hits?.has(conversation.id))
  })
}
