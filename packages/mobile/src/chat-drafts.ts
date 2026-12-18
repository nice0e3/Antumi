import { ChatReference, MAX_CHAT_FILES, MAX_CHAT_IMAGES } from '@antumi/protocol'
import { z } from 'zod'
import type { UploadedFile } from './uploaded-files'

// Persisted per paired computer in the app's own document files. Bounds and expiry keep abandoned
// drafts from growing unboundedly; corrupt data falls back quietly to empty so chat stays usable.

export const DRAFT_TTL_MS = 14 * 86_400_000
export const MAX_STORED_DRAFTS = 50
export const MAX_DRAFT_TEXT_CHARS = 50_000
export const MAX_DRAFTS_BYTES = 256 * 1024

// Images in a draft are already uploaded, so they belong to the computer they went to.
export type DraftImage = { id: string; width: number; height: number }
export type Draft = { text: string; images: DraftImage[]; files?: UploadedFile[]; references?: ChatReference[] }
export type StoredDraft = Draft & { updatedAt: number }
export type StoredDrafts = Record<string, StoredDraft>

export const EMPTY_DRAFT: Draft = { text: '', images: [] }

const StoredDraftImage = z.object({
  id: z.string().min(1),
  width: z.number().finite().positive(),
  height: z.number().finite().positive()
})

const StoredUploadedFile = z.object({
  path: z.string().min(1),
  name: z.string().min(1),
  size: z.number().finite().nonnegative()
})

const RawStoredDraft = z.object({
  text: z.string().catch(''),
  images: z.array(z.unknown()).catch([]),
  files: z.array(z.unknown()).optional(),
  references: z.array(z.unknown()).optional(),
  updatedAt: z.number().finite()
})

const RawDraftStore = z.object({
  version: z.number().int().optional(),
  drafts: z.record(z.string(), z.unknown())
})

const encoder = new TextEncoder()

function utf8Bytes(value: string): number {
  return encoder.encode(value).byteLength
}

export function draftHasContent(draft: Draft): boolean {
  return draft.text.length > 0 || draft.images.length > 0 || (draft.files?.length ?? 0) > 0
}

export function sanitizeDraft(raw: unknown): Draft | null {
  const parsed = RawStoredDraft.omit({ updatedAt: true }).safeParse(raw)
  if (!parsed.success) return null
  const text = parsed.data.text.slice(0, MAX_DRAFT_TEXT_CHARS)
  const images = parsed.data.images
    .flatMap((entry) => {
      const item = StoredDraftImage.safeParse(entry)
      return item.success ? [item.data] : []
    })
    .slice(0, MAX_CHAT_IMAGES)
  const files = (parsed.data.files ?? [])
    .flatMap((entry) => {
      const item = StoredUploadedFile.safeParse(entry)
      return item.success ? [item.data] : []
    })
    .slice(0, MAX_CHAT_FILES)
  const references = (parsed.data.references ?? [])
    .flatMap((entry) => {
      const item = ChatReference.safeParse(entry)
      if (!item.success) return []
      const { start, end } = item.data
      return start >= 0 && end <= text.length && start < end ? [item.data] : []
    })
  const draft: Draft = {
    text,
    images,
    ...(files.length > 0 ? { files } : {}),
    ...(references.length > 0 ? { references } : {})
  }
  return draftHasContent(draft) ? draft : null
}

function liveEntries(drafts: Readonly<Record<string, StoredDraft>>, now: number): Array<[string, StoredDraft]> {
  const entries: Array<[string, StoredDraft]> = []
  for (const [conversationId, raw] of Object.entries(drafts)) {
    if (!conversationId) continue
    if (!Number.isFinite(raw.updatedAt) || now - raw.updatedAt > DRAFT_TTL_MS) continue
    const clean = sanitizeDraft(raw)
    if (!clean) continue
    entries.push([conversationId, { ...clean, updatedAt: raw.updatedAt }])
  }
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt)
  return entries.slice(0, MAX_STORED_DRAFTS)
}

function encodeWithinBudget(entries: Array<[string, StoredDraft]>): { kept: Array<[string, StoredDraft]>; serialized: string } {
  const kept = [...entries]
  while (kept.length > 0) {
    const serialized = JSON.stringify({ version: 1, drafts: Object.fromEntries(kept) })
    if (utf8Bytes(serialized) <= MAX_DRAFTS_BYTES) return { kept, serialized }
    // Drop the oldest draft first so recent work stays intact under the size budget.
    kept.pop()
  }
  return { kept: [], serialized: '' }
}

export function parseStoredDrafts(raw: string, now: number): StoredDrafts {
  if (!raw.trim()) return {}
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return {}
  }
  const parsed = RawDraftStore.safeParse(json)
  if (!parsed.success) return {}
  const candidates: StoredDrafts = {}
  for (const [conversationId, entry] of Object.entries(parsed.data.drafts)) {
    const item = RawStoredDraft.safeParse(entry)
    if (!item.success) continue
    if (now - item.data.updatedAt > DRAFT_TTL_MS) continue
    const clean = sanitizeDraft(item.data)
    if (!clean) continue
    candidates[conversationId] = { ...clean, updatedAt: item.data.updatedAt }
  }
  const { kept } = encodeWithinBudget(liveEntries(candidates, now))
  return Object.fromEntries(kept)
}

export function serializeStoredDrafts(drafts: Readonly<Record<string, StoredDraft>>, now: number): string {
  return encodeWithinBudget(liveEntries(drafts, now)).serialized
}

export function stripDraftMeta(stored: StoredDraft): Draft {
  const { updatedAt: _updatedAt, ...draft } = stored
  return draft
}

// Keep any conversation the user already edited or cleared since opening this computer.
export function mergeRestoredDrafts(
  current: Readonly<Record<string, Draft>>,
  restored: Readonly<Record<string, StoredDraft>>,
  touched: ReadonlySet<string>
): Record<string, Draft> {
  const next: Record<string, Draft> = { ...current }
  for (const [id, stored] of Object.entries(restored)) {
    if (touched.has(id) || id in next) continue
    next[id] = stripDraftMeta(stored)
  }
  return next
}
