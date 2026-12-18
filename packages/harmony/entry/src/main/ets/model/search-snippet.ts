import { recordsOf, textOrNull } from '../link/json'
import type { JsonValue } from '../link/json'

// A search of the conversations' chat text (conversations.search) and how a hit reads in a row, as
// the Android app's search-snippet.ts.

export interface SearchHit {
  conversationId: string
  snippet: string
}

export function parseSearchHits(value: JsonValue | null): SearchHit[] | null {
  if (!Array.isArray(value)) return null
  const hits: SearchHit[] = []
  for (const record of recordsOf(value)) {
    const id = textOrNull(record['conversationId'])
    const snippet = textOrNull(record['snippet'])
    if (id !== null && snippet !== null) hits.push({ conversationId: id, snippet: snippet })
  }
  return hits
}

// The computer sends the message as written, on one line, and a row draws no Markdown, so the marks
// that would only read as noise go. Bullets and quotes stay: flattened to one line they cannot be
// told from a dash or a comparison. A table's rule (| --- | --- |) is unmistakable; without one in
// the hit, a bar stays a bar.
const TABLE_RULE = /\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?|\|\s*:?-{3,}:?\s*\|/g

export function plainSnippet(snippet: string): string {
  const table = snippet.search(TABLE_RULE) !== -1
  const text = table ? snippet.replace(TABLE_RULE, ' ').replace(/\s*\|\s*/g, ' ') : snippet
  return text
    .replace(/!?\[([^\]]*)\]\((?=[^)\s]*[./#])[^)\s]*\)/g, '$1')
    // The computer cuts a long hit with an ellipsis, which can fall inside a link's address.
    .replace(/!?\[([^\]]*)\]\((?=[^)\s]*[./#:])[^)\s]*…$/, '$1…')
    .replace(/(\*\*|__|~~|`+)/g, '')
    // A single star only where it hugs a word on both sides, so 2 * 3 stays.
    .replace(/(^|[^\w*\\])\*(?![\s*])([^*]*?[^\s*\\])\*(?![\w*])/g, '$1$2')
    .replace(/(^|\s|…)#{1,6}\s+/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
}
