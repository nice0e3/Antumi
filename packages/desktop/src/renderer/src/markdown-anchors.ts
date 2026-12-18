type HastNode = {
  type: string
  value?: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
// rehype-sanitize puts this before every id and name, so a document's anchors never clash with the app's.
const PREFIX = 'user-content-'

function headingText(node: HastNode): string {
  if (node.type === 'text') return node.value ?? ''
  if (node.type === 'element' && node.tagName === 'br') return ' '
  return (node.children ?? []).map(headingText).join('')
}

// GitHub-style slug so README tables of contents match both Latin and CJK headings.
export function headingSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-')
}

// Gives each heading without an id its slug, deduplicated as GitHub does; runs before rehype-sanitize.
export function rehypeHeadingAnchors() {
  return (tree: HastNode): void => {
    const used = new Set<string>()
    const walk = (node: HastNode): void => {
      if (node.type === 'element' && node.tagName && HEADINGS.has(node.tagName) && !node.properties?.id) {
        const base = headingSlug(headingText(node))
        if (base) {
          let slug = base
          for (let suffix = 1; used.has(slug); suffix += 1) slug = `${base}-${suffix}`
          used.add(slug)
          node.properties = { ...node.properties, id: slug }
        }
      }
      for (const child of node.children ?? []) walk(child)
    }
    walk(tree)
  }
}

export type AnchorElement = {
  getAttribute(name: string): string | null
}

// What #fragment points at in the document: like GitHub, `#x` finds the id `user-content-x` or `x`
// itself, then a case-insensitive match. FileMarkdown gives an old-style <a name> its name as id.
export function findMarkdownAnchor<T extends AnchorElement>(
  root: { querySelectorAll(selectors: string): Iterable<T> },
  fragment: string
): T | null {
  const raw = fragment.replace(/^#/, '')
  if (!raw) return null
  let name = raw
  try {
    name = decodeURIComponent(raw)
  } catch {
    // A stray % is part of the name.
  }
  const elements = [...root.querySelectorAll('[id]')]
  const id = (element: T) => element.getAttribute('id')
  const lower = `${PREFIX}${name}`.toLowerCase()
  return elements.find((element) => id(element) === `${PREFIX}${name}`)
    ?? elements.find((element) => id(element) === name)
    ?? elements.find((element) => id(element)?.toLowerCase() === lower)
    ?? null
}
