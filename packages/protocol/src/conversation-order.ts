import { z } from 'zod'
import type { Conversation } from './conversation'

export const ConversationSort = z.enum(['recent', 'created', 'title'])
export type ConversationSort = z.infer<typeof ConversationSort>

type OrderFields = Pick<Conversation, 'title' | 'createdAt' | 'updatedAt'>

export function compareConversations(a: OrderFields, b: OrderFields, sort: ConversationSort, locale: string): number {
  if (sort === 'title') return a.title.localeCompare(b.title, locale)
  return sort === 'created' ? b.createdAt - a.createdAt : b.updatedAt - a.updatedAt
}

// Imported checkouts belong to the original project, and additional read folders stay secondary.
export function conversationProject(conversation: Pick<Conversation, 'projectPaths' | 'projectGroupPath'>): string | undefined {
  return conversation.projectGroupPath ?? conversation.projectPaths[0]
}
