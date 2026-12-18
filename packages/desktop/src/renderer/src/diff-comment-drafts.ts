import { z } from 'zod'
import type { DiffRow } from './unified-diff'

// Unsubmitted inline diff comments are keyed by conversation and diffKey and anchored by stable
// diffRowId values so switching files, panels, or reloading does not lose half-written notes.
const DiffCommentDraftSchema = z.object({
  originId: z.string().min(1),
  reachId: z.string().min(1),
  rowIds: z.array(z.string().min(1)).min(1),
  note: z.string()
})

export type DiffCommentDraft = z.infer<typeof DiffCommentDraftSchema>
export type ResolvedDiffLinePick = { hunk: number; origin: number; reach: number }

const STORAGE_KEY = 'antumi.diff-comment-drafts'

function keyOf(conversationId: string, diffKey: string): string {
  return JSON.stringify([conversationId, diffKey])
}

function load(): Map<string, DiffCommentDraft> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    const record = z.record(z.string(), z.unknown()).safeParse(raw)
    if (!record.success) return new Map()
    const parsed = new Map<string, DiffCommentDraft>()
    for (const [key, value] of Object.entries(record.data)) {
      const entry = DiffCommentDraftSchema.safeParse(value)
      if (entry.success && entry.data.note !== '') parsed.set(key, entry.data)
    }
    return parsed
  } catch {
    return new Map()
  }
}

const drafts = load()

export function diffCommentDraft(conversationId: string, diffKey: string): DiffCommentDraft | null {
  return drafts.get(keyOf(conversationId, diffKey)) ?? null
}

export function saveDiffCommentDraft(conversationId: string, diffKey: string, draft: DiffCommentDraft | null): void {
  const key = keyOf(conversationId, diffKey)
  if (draft && draft.note !== '') {
    drafts.set(key, draft)
  } else if (!drafts.delete(key)) return
  persist()
}

export function forgetDiffCommentDrafts(conversationId: string): void {
  const prefix = `${JSON.stringify([conversationId]).slice(0, -1)},`
  const keys = [...drafts.keys()].filter((key) => key.startsWith(prefix))
  if (!keys.length) return
  for (const key of keys) drafts.delete(key)
  persist()
}

function persist(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(drafts)))
  } catch {
    // Keep the in-memory copy when storage is unavailable or full.
  }
}

export function resolveDiffCommentDraft(
  draft: Pick<DiffCommentDraft, 'originId' | 'reachId' | 'rowIds'> | null,
  rows: readonly Pick<DiffRow, 'hunk'>[],
  ids: readonly (string | null)[]
): ResolvedDiffLinePick | null {
  if (!draft) return null
  const origin = ids.indexOf(draft.originId)
  const reach = ids.indexOf(draft.reachId)
  if (origin < 0 || reach < 0) return null
  const originHunk = rows[origin]?.hunk
  const reachHunk = rows[reach]?.hunk
  if (originHunk === null || originHunk === undefined || originHunk !== reachHunk) return null
  const range = diffCommentRowIds(ids, origin, reach)
  if (range.length !== draft.rowIds.length || !range.every((id, index) => id === draft.rowIds[index])) return null
  return { hunk: originHunk, origin, reach }
}

export function diffCommentRowIds(ids: readonly (string | null)[], origin: number, reach: number): string[] {
  return ids.slice(Math.min(origin, reach), Math.max(origin, reach) + 1).filter((id) => id !== null)
}
