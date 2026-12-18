import { z } from 'zod'

// Where a pasted text came from when a plugin gave it: an item picked from its `@` source (source
// and item), or context core added before sending (context). Older clients drop it and show the
// pasted text as any other.
export const PastedTextOrigin = z.object({
  plugin: z.string().min(1).max(120),
  title: z.string().min(1).max(120),
  source: z.string().min(1).max(32).optional(),
  item: z.string().min(1).max(200).optional(),
  url: z.string().max(2048).regex(/^https?:\/\//i).optional(),
  context: z.literal(true).optional()
})
export type PastedTextOrigin = z.infer<typeof PastedTextOrigin>

export const ChatReferenceTarget = z.discriminatedUnion('kind', [
  // pasted: a long paste core keeps as this file, shown by its size rather than its name.
  z.object({
    kind: z.literal('file'), path: z.string(), relative: z.string().nullable(),
    // An origin a later version writes differently is dropped rather than the reference with it.
    pasted: z.object({ lines: z.number().int().positive(), origin: PastedTextOrigin.optional().catch(undefined) }).optional(),
    // A file the user picked on the phone and core keeps for this conversation.
    uploaded: z.object({ name: z.string().min(1).max(255), size: z.number().int().nonnegative() }).optional()
  }),
  z.object({ kind: z.literal('directory'), path: z.string(), relative: z.string().nullable() }),
  z.object({ kind: z.literal('project'), path: z.string(), relative: z.string().nullable() }),
  z.object({ kind: z.literal('conversation'), id: z.string().uuid(), title: z.string() }),
  z.object({ kind: z.literal('agent'), id: z.string().uuid(), name: z.string() }),
  z.object({ kind: z.literal('squad'), id: z.string().uuid(), name: z.string() })
])
export type ChatReferenceTarget = z.infer<typeof ChatReferenceTarget>

// Offsets refer to the text sent to the agent, before the client draws its short names.
export const ChatReference = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  target: ChatReferenceTarget
}).refine((reference) => reference.start < reference.end)
export type ChatReference = z.infer<typeof ChatReference>

export function hasLeadingChatReference(text: string, references: readonly ChatReference[] = []): boolean {
  const start = text.length - text.trimStart().length
  return references.some((reference) => reference.start === start)
}

export function validChatReferences(text: string, references: readonly ChatReference[] = []): ChatReference[] {
  let end = 0
  return [...references].sort((a, b) => a.start - b.start).filter((reference) => {
    if (reference.start < end || reference.end > text.length || reference.start >= reference.end) return false
    end = reference.end
    return true
  })
}

// The unchanged edges of a plain-text edit keep their references.
export function shiftChatReferences(before: string, after: string, references: readonly ChatReference[]): ChatReference[] {
  if (before === after || references.length === 0) return [...references]
  const max = Math.min(before.length, after.length)
  let start = 0
  while (start < max && before[start] === after[start]) start++
  let suffix = 0
  while (start + suffix < max && before[before.length - suffix - 1] === after[after.length - suffix - 1]) suffix++
  const end = before.length - suffix
  const delta = after.length - before.length
  return references.flatMap((reference) => reference.end <= start ? [reference]
    : reference.start >= end ? [{ ...reference, start: reference.start + delta, end: reference.end + delta }] : [])
}

// Quotes and handoff notes wrap the user's text; only references wholly inside a slice survive.
export function chatReferencesIn(text: string, slice: string, references: readonly ChatReference[] = []): ChatReference[] {
  const offset = text.lastIndexOf(slice)
  if (!slice || offset < 0) return []
  return validChatReferences(text, references).filter((reference) => reference.start >= offset && reference.end <= offset + slice.length)
    .map((reference) => ({ ...reference, start: reference.start - offset, end: reference.end - offset }))
}

export function chatReferencesFor(text: string, message: string, references: readonly ChatReference[] = []): ChatReference[] {
  const trimmed = text.trim()
  const offset = message.lastIndexOf(trimmed)
  if (!trimmed || offset < 0) return []
  return chatReferencesIn(text, trimmed, references).map((reference) => ({ ...reference, start: reference.start + offset, end: reference.end + offset }))
}
