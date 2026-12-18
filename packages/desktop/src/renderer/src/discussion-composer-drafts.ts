import { z } from 'zod'
import { create } from 'zustand'
import { ChatImage, DiscussionTextFile, MAX_CHAT_IMAGES, MAX_DISCUSSION_FILES } from '@antumi/protocol'

// Unsent group-chat input belongs to its discussion so changing conversations, opening settings,
// or reloading the renderer does not discard typed text, topic mode, or uploaded attachments.
const DiscussionComposerDraftSchema = z.object({
  text: z.string(),
  asTopic: z.boolean().default(false),
  images: z.array(ChatImage).max(MAX_CHAT_IMAGES).default([]),
  files: z.array(DiscussionTextFile).max(MAX_DISCUSSION_FILES).default([])
})

export type DiscussionComposerDraft = z.infer<typeof DiscussionComposerDraftSchema>

export const EMPTY_DISCUSSION_DRAFT: DiscussionComposerDraft = {
  text: '',
  asTopic: false,
  images: [],
  files: []
}

const STORAGE_KEY = 'antumi.discussion-composer-drafts'
const PERSIST_DELAY_MS = 250

let persistTimer: ReturnType<typeof setTimeout> | null = null

function hasDraftContent(draft: DiscussionComposerDraft): boolean {
  return draft.text !== '' || draft.asTopic || draft.images.length > 0 || draft.files.length > 0
}

function sameAttachmentList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a === b || (a.length === 0 && b.length === 0)
}

function writeStorage(drafts: ReadonlyMap<string, DiscussionComposerDraft>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(drafts)))
  } catch {
    // Keep the in-memory copy when storage is unavailable or full.
  }
}

export function flushDiscussionComposerDrafts(): void {
  if (persistTimer === null) return
  clearTimeout(persistTimer)
  persistTimer = null
  writeStorage(useDiscussionComposer.getState().drafts)
}

function schedulePersist(): void {
  if (persistTimer !== null) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    persistTimer = null
    writeStorage(useDiscussionComposer.getState().drafts)
  }, PERSIST_DELAY_MS)
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', flushDiscussionComposerDrafts)
  window.addEventListener('beforeunload', flushDiscussionComposerDrafts)
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushDiscussionComposerDrafts()
  })
}

function load(): Map<string, DiscussionComposerDraft> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    const record = z.record(z.string(), z.unknown()).safeParse(raw)
    if (!record.success) return new Map()
    const parsed = new Map<string, DiscussionComposerDraft>()
    for (const [id, value] of Object.entries(record.data)) {
      const entry = DiscussionComposerDraftSchema.safeParse(value)
      if (entry.success && hasDraftContent(entry.data)) parsed.set(id, entry.data)
    }
    return parsed
  } catch {
    return new Map()
  }
}

type ComposerState = {
  drafts: ReadonlyMap<string, DiscussionComposerDraft>
  sending: ReadonlySet<string>
  uploading: ReadonlySet<string>
}

export const useDiscussionComposer = create<ComposerState>()(() => ({
  drafts: load(),
  sending: new Set(),
  uploading: new Set()
}))

export function discussionComposerDraft(id: string): DiscussionComposerDraft {
  return useDiscussionComposer.getState().drafts.get(id) ?? EMPTY_DISCUSSION_DRAFT
}

export function saveDiscussionComposerDraft(id: string, draft: DiscussionComposerDraft): void {
  const previousDrafts = useDiscussionComposer.getState().drafts
  const previous = previousDrafts.get(id) ?? EMPTY_DISCUSSION_DRAFT
  const kept = hasDraftContent(draft)
  if (kept && previousDrafts.has(id) && draft.text === previous.text && draft.asTopic === previous.asTopic
    && sameAttachmentList(draft.images, previous.images) && sameAttachmentList(draft.files, previous.files)) {
    return
  }
  const drafts = new Map(previousDrafts)
  if (kept) drafts.set(id, draft)
  else if (!drafts.delete(id)) return
  useDiscussionComposer.setState({ drafts })
  // Debounce text-only edits so typing does not serialize every group draft on each keystroke.
  const textOnly = kept
    && draft.asTopic === previous.asTopic
    && sameAttachmentList(draft.images, previous.images)
    && sameAttachmentList(draft.files, previous.files)
  if (textOnly) {
    schedulePersist()
    return
  }
  if (persistTimer !== null) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  writeStorage(drafts)
}

// A request stays in flight when its composer unmounts.
async function runOnce(id: string, kind: 'sending' | 'uploading', run: () => Promise<void>): Promise<void> {
  const state = useDiscussionComposer.getState()
  if (state.sending.has(id) || state.uploading.has(id)) return
  useDiscussionComposer.setState({ [kind]: new Set([...state[kind], id]) })
  try {
    await run()
  } finally {
    const pending = new Set(useDiscussionComposer.getState()[kind])
    pending.delete(id)
    useDiscussionComposer.setState({ [kind]: pending })
  }
}

export function uploadDiscussionDraft(id: string, upload: () => Promise<void>): Promise<void> {
  return runOnce(id, 'uploading', upload)
}

export function sendDiscussionDraft(
  id: string,
  sent: DiscussionComposerDraft,
  send: () => Promise<unknown>
): Promise<void> {
  return runOnce(id, 'sending', async () => {
    if (discussionComposerDraft(id) !== sent || !await send()) return
    const current = discussionComposerDraft(id)
    saveDiscussionComposerDraft(id, {
      ...EMPTY_DISCUSSION_DRAFT,
      text: current.text === sent.text ? '' : current.text
    })
  })
}
