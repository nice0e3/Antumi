import remarkBreaks from 'remark-breaks'
import remarkCjkFriendly from 'remark-cjk-friendly'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import { defaultSchema } from 'rehype-sanitize'
import type {} from 'remark-parse'
import type { Processor } from 'unified'

type MarkdownNode = {
  type: string
  value?: string
  children?: MarkdownNode[]
  data?: { hProperties?: Record<string, unknown> }
  position?: { start: { offset?: number } }
}

// GitHub wants the marker on a line of its own; agents also write the text right after it.
const ALERT = /^\[!(note|tip|important|warning|caution)\](?:[ \t]*\n|[ \t]+|$)/i

// GitHub's alerts: a quote opening with [!NOTE], [!TIP], [!IMPORTANT], [!WARNING] or [!CAUTION]
// is drawn as a callout of that kind, its marker taken out of the text.
function markAlert(quote: MarkdownNode): void {
  const paragraph = quote.children?.[0]
  const text = paragraph?.type === 'paragraph' ? paragraph.children?.[0] : undefined
  if (!paragraph || text?.type !== 'text' || text.value === undefined) return
  const match = ALERT.exec(text.value)
  const kind = match?.[1]?.toLowerCase()
  if (!match || !kind) return
  text.value = text.value.slice(match[0].length)
  // A marker on a line of its own leaves an empty paragraph, which would show as a gap.
  if (text.value === '' && paragraph.children?.length === 1) quote.children?.shift()
  quote.data = { ...quote.data, hProperties: { ...quote.data?.hProperties, className: ['chat-alert'], dataAlert: kind } }
}

function remarkAlerts() {
  const walk = (node: MarkdownNode): void => {
    for (const child of node.children ?? []) {
      if (child.type === 'blockquote') markAlert(child)
      walk(child)
    }
  }
  return walk
}

// The Markdown a reply is read as. A newline is a line break, as it is in the agent's terminal, not
// a space. CommonMark will not close `**加粗：**正文` (punctuation inside, a letter after), which
// Chinese writes all the time: emphasis is relaxed next to CJK text, and only there. Alerts are read
// before line breaks split the marker's line from the text after it.
export const remarkPlugins = [remarkGfm, remarkAlerts, remarkBreaks, remarkCjkFriendly]

const PRICE_IN_PROSE = /^\$\d+(?:[.,]\d+)*[\p{Script=Han}，。！？；：、（）]/u

export function remarkMathSyntax(this: Processor) {
  remarkMath.call(this)
  const math = this.data().micromarkExtensions?.at(-1)
  const dollar = math?.text?.[36]
  if (dollar && !Array.isArray(dollar)) {
    const tokenize = dollar.tokenize
    dollar.tokenize = function (effects, ok, nok) {
      const start = this.events.length
      return tokenize.call(this, effects, (next) => {
        const raw = this.sliceSerialize(this.events[start]![1])
        // A closing dollar can instead be the start of the next price or formula.
        if (/[\r\n]/.test(raw) || /(?<!\\)(?:\\\\)*\\\$$/.test(raw)) return nok(next)
        if (!raw.startsWith('$$') && (/^\$\s|\s\$$/.test(raw) || PRICE_IN_PROSE.test(raw) || (next !== null && next >= 48 && next <= 57))) return nok(next)
        return ok(next)
      }, nok)
    }
  }
  const fence = math?.flow?.[36]
  if (math?.flow && fence && !Array.isArray(fence)) {
    // The upstream construct is shared between processors.
    math.flow[36] = {
      ...fence,
      tokenize(effects, ok, nok) {
        const start = this.events.length
        return fence.tokenize.call(this, effects, (next) => {
          if (this.interrupt) return ok(next)
          const fences = this.events.slice(start).filter(([event, token]) =>
            event === 'enter' && String(token.type) === 'mathFlowFence')
          return fences.length === 2 ? ok(next) : nok(next)
        }, nok)
      }
    }
  }
  return (tree: MarkdownNode, file: { toString(): string }) => {
    const source = file.toString()
    const walk = (node: MarkdownNode): void => {
      const offset = node.position?.start.offset
      if (node.type === 'inlineMath' && offset !== undefined && source.startsWith('$$', offset)) {
        node.data = { ...node.data, hProperties: { className: ['language-math', 'math-display'] } }
      }
      for (const child of node.children ?? []) walk(child)
    }
    walk(tree)
  }
}

export function rehypeMath() {
  const render = rehypeKatex({ output: 'mathml', trust: false, maxSize: 50 })
  type Root = Parameters<typeof render>[0]
  return (tree: Root, file: Parameters<typeof render>[1]) => {
    const skipped: (() => void)[] = []
    const walk = (node: Root | Root['children'][number]): void => {
      if (node.type === 'element' && node.tagName === 'code') {
        const classes = node.properties.className
        if (Array.isArray(classes)) {
          const math = classes.includes('math-inline') || classes.includes('math-display')
          const source = node.children[0]
          // Keep code fences copyable and bound the input sent to KaTeX.
          if ((!math && classes.includes('language-math')) ||
              (math && (node.children.length !== 1 || source?.type !== 'text' || source.value.length > 4096))) {
            node.properties.className = []
            skipped.push(() => { node.properties.className = classes })
          }
        }
      }
      if ('children' in node) for (const child of node.children) walk(child)
    }
    walk(tree)
    render(tree, file)
    for (const restore of skipped) restore()
  }
}

// Leave every other raw tag as text. Only these tags become HTML; their attributes cannot come
// from the reply, except the boolean `open` on details. Markdown links and alerts keep their own properties.
const RAW_TAG = /<!--[\s\S]*?(?:-->|$)|<\/?[a-z](?:[^<>"']|"[^"]*"|'[^']*')*>|</gi
const SAFE_CHAT_TAG = /^<(?:br\s*\/?|\/?(?:sup|sub|kbd|summary)\s*|details(?:\s+open)?\s*|\/details\s*)>$/i

export function remarkChatHtml() {
  const walk = (node: MarkdownNode): void => {
    if (node.type === 'html' && node.value) {
      node.value = node.value.replace(RAW_TAG, (tag) => SAFE_CHAT_TAG.test(tag) ? tag : tag.replaceAll('&', '&amp;').replaceAll('<', '&lt;'))
    }
    for (const child of node.children ?? []) walk(child)
  }
  return walk
}

const FILE_HTML_TAGS = new Set([...defaultSchema.tagNames ?? [], ...defaultSchema.strip ?? []])

export function remarkFileGenerics() {
  return (tree: MarkdownNode, file: { toString(): string }) => {
    const source = file.toString()
    const walk = (node: MarkdownNode): void => {
      const offset = node.position?.start.offset
      if (node.type === 'html' && node.value && offset !== undefined && /\w/.test(source.charAt(offset - 1))) {
        const tagName = /^<([A-Z]\w*)>$/.exec(node.value)?.[1]
        // An unsupported tag adjacent to an identifier can be a type name such as Vec<T>.
        if (tagName && !FILE_HTML_TAGS.has(tagName.toLowerCase())) node.type = 'text'
      }
      for (const child of node.children ?? []) walk(child)
    }
    walk(tree)
  }
}
