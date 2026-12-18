import YAML from 'yaml'

export type FrontmatterValue =
  | { kind: 'text'; text: string }
  | { kind: 'list'; items: readonly string[] }

export type FrontmatterEntry = {
  key: string
  value: FrontmatterValue
}

// Bound the preview's scan so a large Markdown file starting with a horizontal rule cannot trigger a huge YAML parse.
const MAX_FRONTMATTER_CHARS = 16384

// Claude Code accepts unquoted top-level values that strict YAML rejects, such as the
// `description: Use this agent when ... Examples: <example>Context: ...` it writes itself.
function quotePlainTopLevelValues(raw: string): string {
  return raw.split('\n').map((line) => {
    const match = /^([A-Za-z_][\w-]*):[ \t]+(.*?)\s*$/.exec(line)
    const value = match?.[2] ?? ''
    if (!match || !value || /^["'[{|>&*!#]/.test(value)) return line
    return `${match[1]}: ${JSON.stringify(value)}`
  }).join('\n')
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isPrimitive(value: unknown): value is string | number | boolean | null | undefined | Date {
  return value === null || value === undefined || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value instanceof Date
}

function formatPrimitive(value: string | number | boolean | null | undefined | Date): string {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? String(value) : value.toISOString()
  if (typeof value === 'string') return value.replace(/\r?\n$/, '')
  return String(value)
}

function formatValue(value: unknown): FrontmatterValue {
  if (isPrimitive(value)) return { kind: 'text', text: formatPrimitive(value) }
  if (Array.isArray(value)) {
    if (value.length === 0) return { kind: 'text', text: '[]' }
    if (value.every((item) => item !== null && item !== undefined && isPrimitive(item))) {
      const items = value.map(formatPrimitive)
      if (items.every((item) => item.length > 0)) return { kind: 'list', items }
    }
  }
  return { kind: 'text', text: YAML.stringify(value).trim() }
}

// The block a document opens with, between a `---` line and the next `---` or `...` line.
export function frontmatterFence(text: string): { raw: string; body: string } | null {
  const open = /^\uFEFF?---[ \t]*(?:\r?\n|$)/.exec(text)
  if (!open) return null
  const close = /^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/gm
  close.lastIndex = open[0].length
  const end = close.exec(text)
  if (!end) return null
  return { raw: text.slice(open[0].length, end.index).replace(/\r?\n$/, ''), body: text.slice(end.index + end[0].length) }
}

function parseMapping(raw: string): Record<string, unknown> | null {
  try {
    const doc = YAML.parseDocument(raw, { logLevel: 'silent', uniqueKeys: false })
    if (doc.errors.length > 0) return null
    const parsed: unknown = doc.toJS({ maxAliasCount: 25 })
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

// Strict YAML first, then with plain top-level values quoted; null unless it is a mapping.
export function parseFrontmatter(raw: string): Record<string, unknown> | null {
  return parseMapping(raw) ?? parseMapping(quotePlainTopLevelValues(raw))
}

// For imports: keys lowercased, and an empty fence still separates the body.
export function splitFrontmatter(text: string): { fields: Record<string, unknown>; body: string; emptyFence: boolean } {
  const fields: Record<string, unknown> = Object.create(null)
  const fence = frontmatterFence(text)
  if (!fence) return { fields, body: text, emptyFence: false }
  if (!fence.raw.trim()) return { fields, body: fence.body, emptyFence: true }
  const parsed = parseFrontmatter(fence.raw)
  if (!parsed) return { fields, body: text, emptyFence: false }
  for (const [key, value] of Object.entries(parsed)) fields[key.toLowerCase()] = value
  return { fields, body: fence.body, emptyFence: false }
}

// Extracts a leading YAML mapping so files like SKILL.md or notes do not turn `---` into a setext heading.
export function extractFrontmatter(text: string): { entries: readonly FrontmatterEntry[]; body: string } {
  const untouched = { entries: [], body: text }
  const head = text.length > MAX_FRONTMATTER_CHARS ? text.slice(0, MAX_FRONTMATTER_CHARS) : text
  const fence = frontmatterFence(head)
  // A rule followed by a blank line is Markdown, and an empty block shows nothing.
  if (!fence || !fence.raw.trim() || /^[ \t]*\r?\n/.test(fence.raw)) return untouched
  // A closing line cut at the scan boundary is not a real one.
  if (head.length < text.length && !fence.body && !head.endsWith('\n')) return untouched
  const parsed = parseFrontmatter(fence.raw)
  if (!parsed) return untouched
  const entries = Object.entries(parsed)
    .filter(([key]) => key.trim().length > 0)
    .map(([key, value]) => ({ key, value: formatValue(value) }))
  if (entries.length === 0) return untouched
  return { entries, body: text.slice(head.length - fence.body.length) }
}
