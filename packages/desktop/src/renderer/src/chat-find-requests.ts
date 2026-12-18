import { create } from 'zustand'
import { chatItemKey, type ConversationSearchMessage } from '@antumi/protocol'
import type { FindTarget } from './chat-find'

// A search outside a chat that found words in it: the chat opens its find on them when it shows,
// at the message they were found in when the search says which. One at a time, so a request the
// chat never took cannot pile up behind a newer one.
export type ChatFindRequest = { query: string; target: FindTarget | null }

const useRequestStore = create<{ conversationId: string; request: ChatFindRequest } | { conversationId: null; request: null }>()(() => ({ conversationId: null, request: null }))

// A search hit names the turn by the ref of the user's message that opened it.
export function findTarget(message: ConversationSearchMessage | undefined): FindTarget | null {
  return message ? { entryKey: `item:${chatItemKey({ stageId: message.stageId, id: `u:${message.ref}` })}`, role: message.role } : null
}

export function requestChatFind(conversationId: string, query: string, message?: ConversationSearchMessage): void {
  useRequestStore.setState(query.trim()
    ? { conversationId, request: { query, target: findTarget(message) } }
    : { conversationId: null, request: null })
}

export function pendingChatFind(conversationId: string): ChatFindRequest | null {
  const state = useRequestStore.getState()
  return state.conversationId === conversationId ? state.request : null
}

export function useChatFindRequest(conversationId: string): ChatFindRequest | null {
  return useRequestStore((s) => (s.conversationId === conversationId ? s.request : null))
}

export function takeChatFindRequest(conversationId: string): void {
  if (useRequestStore.getState().conversationId === conversationId) useRequestStore.setState({ conversationId: null, request: null })
}
