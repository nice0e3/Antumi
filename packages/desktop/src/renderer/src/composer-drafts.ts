import { z } from 'zod'
import { useSyncExternalStore } from 'react'
import { ChatImage, ChatQueued, ChatReference } from '@antumi/protocol'
import type { ChatQuote } from './chat-quotes'
import type { MentionedText } from './chat-mentions'

// Unsent input belongs to the conversation it was written in. The new-conversation page has its
// own slot. Kept locally so changing pages, closing the window, or a renderer reload loses none of
// what the user has typed or attached; a successful send removes it. Images are kept by their ids
// in core's attachment store, which holds them already once uploaded.

// Drafts kept before images were have none.
const Quote = z.object({
  id: z.string(), source: z.string().nullable(), text: z.string(), note: z.string(),
  anchor: z.object({ diff: z.string(), rows: z.array(z.string()) }).optional()
})
const Draft = z.object({
  text: z.string(), mentions: z.array(ChatReference), images: z.array(ChatImage).default([]),
  quotes: z.array(Quote).optional(), queueEdits: z.array(ChatQueued).optional()
}).refine(
  (draft) => draft.mentions.every((mention) => mention.start <= mention.end && mention.end <= draft.text.length)
)
const Drafts = z.record(z.string(), Draft)

const STORAGE_KEY = 'antumi.composer-drafts'
const NEW_CONVERSATION = 'new-conversation'
export type ComposerDraft = MentionedText & { images: readonly ChatImage[]; quotes?: readonly ChatQuote[] }
type StoredDraft = ComposerDraft & { queueEdits?: readonly ChatQueued[] }
const NO_EDITS: readonly ChatQueued[] = []
const listeners = new Set<() => void>()
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const EMPTY_DRAFT: ComposerDraft = { text: '', mentions: [], images: [] }

function keyOf(conversationId: string | null): string {
  return conversationId === null ? NEW_CONVERSATION : `conversation:${conversationId}`
}

function load(): Record<string, StoredDraft> {
  try {
    const parsed = Drafts.safeParse(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'))
    return parsed.success ? parsed.data : {}
  } catch {
    return {}
  }
}

let drafts = load()

export function composerDraft(conversationId: string | null): ComposerDraft {
  return drafts[keyOf(conversationId)] ?? EMPTY_DRAFT
}

export function useComposerDraft(conversationId: string): ComposerDraft {
  const snapshot = () => composerDraft(conversationId)
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

export function queueEditsOf(conversationId: string | null): readonly ChatQueued[] {
  return drafts[keyOf(conversationId)]?.queueEdits ?? NO_EDITS
}

export function useQueuedEdits(conversationId: string): readonly ChatQueued[] {
  const snapshot = () => queueEditsOf(conversationId)
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

function storeDraft(conversationId: string | null, value: ComposerDraft, queueEdits: readonly ChatQueued[], durable: boolean): boolean {
  const key = keyOf(conversationId)
  const { [key]: _removed, ...next } = drafts
  if (value.text || value.images.length || value.quotes?.length || queueEdits.length) {
    next[key] = { text: value.text, mentions: value.mentions, images: value.images, quotes: value.quotes, ...(queueEdits.length ? { queueEdits } : {}) }
  }
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)) } catch {
    if (durable) return false
  }
  drafts = next
  listeners.forEach((listener) => listener())
  return true
}

export function saveComposerDraft(conversationId: string | null, value: ComposerDraft): void {
  storeDraft(conversationId, value, queueEditsOf(conversationId), false)
}

export function rememberQueuedEdit(id: string, entry: ChatQueued): boolean {
  const pending = queueEditsOf(id)
  return pending.some(({ ref }) => ref === entry.ref) || storeDraft(id, composerDraft(id), [...pending, entry], true)
}

export function forgetQueuedEdit(id: string, ref: string): void {
  const pending = queueEditsOf(id)
  if (pending.some((entry) => entry.ref === ref)) storeDraft(id, composerDraft(id), pending.filter((entry) => entry.ref !== ref), true)
}

// Inserting the recovered content and consuming the withdrawal ref are one storage write.
export function saveComposerEdit(id: string, draft: ComposerDraft, ref?: string): boolean {
  const pending = queueEditsOf(id)
  if (ref === undefined) return storeDraft(id, draft, pending, true)
  if (!pending.some((entry) => entry.ref === ref)) return false
  return storeDraft(id, draft, pending.filter((entry) => entry.ref !== ref), true)
}
