import { validChatReferences, type ChatReference } from '@antumi/protocol'

const isAddedContext = (reference: ChatReference) => reference.target.kind === 'file' && reference.target.pasted?.origin?.context === true

// A sent message as the person wrote it: what plugins added after their text (core's pasted-text
// references with origin context, each after a blank line) cut out, and the other references
// moved to match. Edited and sent again, the message gets fresh context under the usual rules
// instead of carrying the old as if the person had attached it.
export function withoutAddedContext(text: string, references: readonly ChatReference[] = []): { text: string; references: ChatReference[] } {
  const valid = validChatReferences(text, references)
  if (!valid.some(isAddedContext)) return { text, references: valid }
  let kept = ''
  let at = 0
  let removed = 0
  const others: ChatReference[] = []
  for (const reference of valid) {
    if (!isAddedContext(reference)) {
      others.push({ ...reference, start: reference.start - removed, end: reference.end - removed })
      continue
    }
    // The blank line core put before the block goes with it.
    const from = text.slice(Math.max(at, reference.start - 2), reference.start) === '\n\n' ? reference.start - 2 : reference.start
    kept += text.slice(at, from)
    at = reference.end
    removed += reference.end - from
  }
  kept += text.slice(at)
  // A reference that began after a removed block was shifted by what came before it, which the loop above kept in step.
  return { text: kept, references: others }
}
