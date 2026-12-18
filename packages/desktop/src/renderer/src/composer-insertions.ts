import { useLayoutEffect } from 'react'
import { create } from 'zustand'
import { MAX_CHAT_IMAGES, chatReferencesIn, parseQuotes, type ChatImage, type ChatReference } from '@antumi/protocol'
import { saidText } from './chat-state'
import { identifyQuotes, readQuotes } from './chat-quotes'
import { composerDraft, saveComposerEdit, type ComposerDraft } from './composer-drafts'
import { useCore } from './core-store'
import { t } from './i18n'
import type { MentionedText } from './chat-mentions'

export type ComposerInsertion = { text: string; images: readonly ChatImage[]; references?: ChatReference[]; draft?: ComposerDraft }

export function appendComposerInsertion(current: MentionedText, insertion: ComposerInsertion): MentionedText {
  if (!insertion.text) return current
  const prefix = current.text ? `${current.text}\n\n` : ''
  return { text: prefix + insertion.text, mentions: [...current.mentions, ...(insertion.references ?? []).map((reference) => ({ ...reference, start: reference.start + prefix.length, end: reference.end + prefix.length }))] }
}
const EMPTY: readonly ComposerInsertion[] = []
const useInsertions = create<Record<string, readonly ComposerInsertion[]>>(() => ({}))
const keyOf = (id: string | null) => id === null ? 'new-conversation' : `conversation:${id}`

export function insertIntoComposer(id: string | null, insertion: ComposerInsertion): void {
  const key = keyOf(id)
  useInsertions.setState((state) => ({ [key]: [...(state[key] ?? []), insertion] }))
}

function editImages(id: string, incoming: readonly ChatImage[]): ChatImage[] {
  return [...new Map([...composerDraft(id).images, ...incoming].map((image) => [image.id, image])).values()]
}

export function canEditInComposer(id: string, message: ComposerInsertion): boolean {
  if (editImages(id, message.images).length <= MAX_CHAT_IMAGES) return true
  useCore.setState({ error: t('ChatDelivery.editImagesFull') })
  return false
}

export function editInComposer(id: string, message: ComposerInsertion, queuedRef?: string): boolean {
  if (!canEditInComposer(id, message)) return false
  const { body, quotes } = parseQuotes(saidText(message.text))
  const references = chatReferencesIn(message.text, body, message.references)
  const current = composerDraft(id)
  const draft = {
    ...appendComposerInsertion(current, { text: body, images: message.images, references }),
    images: editImages(id, message.images),
    quotes: [...(current.quotes ?? readQuotes(id)), ...identifyQuotes(quotes)]
  }
  if (!saveComposerEdit(id, draft, queuedRef)) {
    useCore.setState({ error: t('ChatDelivery.editStorageUnavailable') })
    return false
  }
  insertIntoComposer(id, { text: '', images: [], draft })
  return true
}

export function takeComposerInsertions(id: string | null): readonly ComposerInsertion[] {
  const key = keyOf(id)
  const pending = useInsertions.getState()[key] ?? EMPTY
  if (pending.length) useInsertions.setState({ [key]: EMPTY })
  return pending
}

// Append to the live input; never replace what the user has typed or automatically send it.
export function useComposerInsertions(id: string | null, receive: (insertion: ComposerInsertion) => void): void {
  const pending = useInsertions((state) => state[keyOf(id)] ?? EMPTY)
  useLayoutEffect(() => {
    if (!pending.length) return
    for (const insertion of takeComposerInsertions(id)) receive(insertion)
  }, [id, pending, receive])
}
