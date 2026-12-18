// An agent's reply as blocks and styled runs the chat draws as native text, as the Android app
// draws marked's tokens (packages/mobile/src/components/markdown.tsx). marked itself does not go
// through the ArkTS compiler, so this reads what replies use: paragraphs, headings, lists (with
// tasks), quotes, fenced code, tables, rules, and inline bold, italic, strikethrough, code and
// links. Anything else stays as its text.

export interface Run {
  text: string
  bold: boolean
  italic: boolean
  strike: boolean
  code: boolean
  // A link's target; the run is its label.
  link: string | null
}

export interface Block {
  // paragraph, heading, code, quote, list, table or rule
  kind: string
  // heading: 1–6
  level: number
  runs: Run[]
  // code: the code as written; its language, if given
  code: string
  language: string
  // list: each item's runs, its marker, and its depth under the list's first
  items: ListItem[]
  // quote: the quoted blocks
  children: Block[]
  // table: header then rows, each cell its runs, every row as many cells as the header
  rows: Run[][][]
  // table: each column's alignment from the divider row: left, center, right, or '' when unsaid
  aligns: string[]
}

export interface ListItem {
  marker: string
  depth: number
  runs: Run[]
}

function block(kind: string): Block {
  return { kind: kind, level: 0, runs: [], code: '', language: '', items: [], children: [], rows: [], aligns: [] }
}

function run(text: string, bold: boolean, italic: boolean, strike: boolean, code: boolean, link: string | null): Run {
  return { text: text, bold: bold, italic: italic, strike: strike, code: code, link: link }
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': '\'' }

function decode(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|#39);/g, (match: string) => ENTITIES[match] ?? match)
}

// A link in a reply opens as a web page (a dev server's http:// too) or an Obsidian note, as on
// desktop; any other scheme could dial, open a local file or start an app, so it stays plain text.
export function safeMarkdownLink(raw: string): string | null {
  const link = raw.trim()
  if (/[\u0000-\u001f\u007f-\u009f]/.test(link)) return null
  if (!/^https?:\/\/[^/?#\s\\]/i.test(link) && !/^obsidian:/i.test(link)) return null
  // Android matches an intent's scheme case-sensitively, and apps register theirs in lowercase.
  return link.replace(/^[a-z]+/i, (scheme: string) => scheme.toLowerCase())
}

// Runs of one line or paragraph. Markers that never close stay as text.
export function inline(source: string): Run[] {
  const out: Run[] = []
  parseInline(source, false, false, false, null, out)
  // Neighbouring runs styled alike become one, so the text draws as few spans as it needs.
  const merged: Run[] = []
  for (const each of out) {
    const last = merged.length > 0 ? merged[merged.length - 1] : null
    if (last !== null && last.bold === each.bold && last.italic === each.italic && last.strike === each.strike && last.code === each.code && last.link === each.link) {
      last.text += each.text
    } else if (each.text.length > 0) {
      merged.push(run(each.text, each.bold, each.italic, each.strike, each.code, each.link))
    }
  }
  return merged
}

function parseInline(source: string, bold: boolean, italic: boolean, strike: boolean, link: string | null, out: Run[]): void {
  let plain = ''
  const flush = (): void => {
    if (plain.length > 0) out.push(run(decode(plain), bold, italic, strike, false, link))
    plain = ''
  }
  let i = 0
  while (i < source.length) {
    const rest = source.slice(i)
    const ch = source[i]
    if (ch === '\\' && i + 1 < source.length && /[\\`*_{}\[\]()#+\-.!~|>]/.test(source[i + 1])) {
      plain += source[i + 1]
      i += 2
      continue
    }
    if (ch === '`') {
      const ticks = /^`+/.exec(rest)
      const fence = ticks !== null ? ticks[0] : '`'
      const end = source.indexOf(fence, i + fence.length)
      if (end > i) {
        flush()
        let code = source.slice(i + fence.length, end)
        if (code.startsWith(' ') && code.endsWith(' ') && code.trim().length > 0) code = code.slice(1, -1)
        out.push(run(code, bold, italic, strike, true, link))
        i = end + fence.length
        continue
      }
    }
    if (link === null && ch === '[') {
      const found = /^\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(rest)
      if (found !== null) {
        flush()
        parseInline(found[1], bold, italic, strike, safeMarkdownLink(found[2]), out)
        i += found[0].length
        continue
      }
    }
    if (link === null && (rest.startsWith('https://') || rest.startsWith('http://')) && (i === 0 || /[\s(（]/.test(source[i - 1]))) {
      const found = /^https?:\/\/[^\s<>()（）]+[^\s<>()（）.,;:!?，。；：！？)]/.exec(rest)
      if (found !== null) {
        const target = safeMarkdownLink(found[0])
        if (target !== null) {
          flush()
          out.push(run(found[0], bold, italic, strike, false, target))
          i += found[0].length
          continue
        }
      }
    }
    if (ch === '!' && source[i + 1] === '[') {
      const found = /^!\[([^\]]*)\]\([^)]*\)/.exec(rest)
      if (found !== null) {
        plain += `[${found[1]}]`
        i += found[0].length
        continue
      }
    }
    if (rest.startsWith('**') || rest.startsWith('__')) {
      const marker = rest.slice(0, 2)
      const end = source.indexOf(marker, i + 2)
      if (end > i + 2 && source[i + 2] !== ' ') {
        flush()
        parseInline(source.slice(i + 2, end), true, italic, strike, link, out)
        i = end + 2
        continue
      }
    }
    if (rest.startsWith('~~')) {
      const end = source.indexOf('~~', i + 2)
      if (end > i + 2) {
        flush()
        parseInline(source.slice(i + 2, end), bold, italic, true, link, out)
        i = end + 2
        continue
      }
    }
    if ((ch === '*' || ch === '_') && source[i + 1] !== ch && source[i + 1] !== ' ' && source[i + 1] !== undefined) {
      // An underscore inside a word (snake_case) is not emphasis.
      const inWord = ch === '_' && i > 0 && /[A-Za-z0-9]/.test(source[i - 1])
      const end = source.indexOf(ch, i + 1)
      if (!inWord && end > i + 1 && source[end - 1] !== ' ' && !(ch === '_' && /[A-Za-z0-9]/.test(source[end + 1] ?? ''))) {
        flush()
        parseInline(source.slice(i + 1, end), bold, true, strike, link, out)
        i = end + 1
        continue
      }
    }
    plain += ch
    i += 1
  }
  flush()
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)/
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/
const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/
const QUOTE = /^ {0,3}>\s?(.*)$/
const TABLE_DIVIDER = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/

function cells(line: string): string[] {
  let text = line.trim()
  if (text.startsWith('|')) text = text.slice(1)
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1)
  const out: string[] = []
  let current = ''
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\' && text[i + 1] === '|') {
      current += '|'
      i += 1
    } else if (text[i] === '|') {
      out.push(current.trim())
      current = ''
    } else {
      current += text[i]
    }
  }
  out.push(current.trim())
  return out
}

// As GFM has it: a row with fewer cells than the header gets empty ones, extra cells are dropped.
function widened(row: string[], width: number): string[] {
  const out = row.slice(0, width)
  while (out.length < width) out.push('')
  return out
}

function columnAligns(divider: string, width: number): string[] {
  return widened(cells(divider), width).map((cell: string) => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    return left && right ? 'center' : right ? 'right' : left ? 'left' : ''
  })
}

function startsBlock(line: string, next: string | undefined): boolean {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || LIST_ITEM.test(line) || QUOTE.test(line) ||
    (line.includes('|') && next !== undefined && TABLE_DIVIDER.test(next) && next.includes('-'))
}

export function parseMarkdown(text: string): Block[] {
  return blocks(text.replace(/\r\n?/g, '\n').split('\n'))
}

function blocks(lines: string[]): Block[] {
  const out: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (line.trim().length === 0) {
      i += 1
      continue
    }
    const fence = FENCE.exec(line)
    if (fence !== null) {
      const marker = fence[1]
      const code: string[] = []
      i += 1
      while (i < lines.length && !lines[i].trim().startsWith(marker)) {
        code.push(lines[i])
        i += 1
      }
      i += 1
      const made = block('code')
      made.code = code.join('\n')
      made.language = fence[2]
      out.push(made)
      continue
    }
    const heading = HEADING.exec(line)
    if (heading !== null) {
      const made = block('heading')
      made.level = heading[1].length
      made.runs = inline(heading[2])
      out.push(made)
      i += 1
      continue
    }
    if (RULE.test(line)) {
      out.push(block('rule'))
      i += 1
      continue
    }
    if (QUOTE.test(line)) {
      const quoted: string[] = []
      while (i < lines.length && lines[i].trim().length > 0) {
        const found = QUOTE.exec(lines[i])
        quoted.push(found !== null ? found[1] : lines[i])
        i += 1
      }
      const made = block('quote')
      made.children = blocks(quoted)
      out.push(made)
      continue
    }
    const next = i + 1 < lines.length ? lines[i + 1] : undefined
    if (line.includes('|') && next !== undefined && TABLE_DIVIDER.test(next) && next.includes('-')) {
      const made = block('table')
      const header = cells(line)
      made.rows.push(header.map(inline))
      made.aligns = columnAligns(next, header.length)
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim().length > 0) {
        made.rows.push(widened(cells(lines[i]), header.length).map(inline))
        i += 1
      }
      out.push(made)
      continue
    }
    if (LIST_ITEM.test(line)) {
      const made = block('list')
      let base = -1
      let number = 0
      // A top-level item with the other kind of marker (1. after -) starts a new list, as in marked.
      let ordered: boolean | null = null
      while (i < lines.length) {
        const found = LIST_ITEM.exec(lines[i])
        if (found === null) {
          // A line that continues the item above it.
          const last = made.items.length > 0 ? made.items[made.items.length - 1] : null
          if (last === null || lines[i].trim().length === 0 || startsBlock(lines[i], lines[i + 1])) break
          last.runs = last.runs.concat(inline(` ${lines[i].trim()}`))
          i += 1
          continue
        }
        const indent = found[1].replace(/\t/g, '    ').length
        if (base < 0) base = indent
        const depth = Math.max(0, Math.min(3, Math.floor((indent - base) / 2)))
        const isOrdered = /^\d/.test(found[2])
        if (depth === 0) {
          if (ordered !== null && ordered !== isOrdered) break
          ordered = isOrdered
        }
        let body = found[3]
        let marker = found[2]
        const task = /^\[([ xX])\]\s+(.*)$/.exec(body)
        if (task !== null) {
          marker = task[1] === ' ' ? '☐' : '☑'
          body = task[2]
        } else if (/^\d/.test(marker)) {
          number = depth === 0 ? (number === 0 ? parseInt(marker, 10) : number + 1) : parseInt(marker, 10)
          marker = `${depth === 0 ? number : parseInt(marker, 10)}.`
        } else {
          marker = depth === 0 ? '•' : '◦'
        }
        made.items.push({ marker: marker, depth: depth, runs: inline(body) })
        i += 1
        // A blank line inside a list continues it only when the next line is another item of it.
        if (i + 1 < lines.length && lines[i].trim().length === 0) {
          const after = LIST_ITEM.exec(lines[i + 1])
          if (after !== null && (after[1].length > base || /^\d/.test(after[2]) === ordered)) i += 1
        }
      }
      out.push(made)
      continue
    }
    const paragraph: string[] = []
    while (i < lines.length && lines[i].trim().length > 0 && (paragraph.length === 0 || !startsBlock(lines[i], lines[i + 1]))) {
      paragraph.push(lines[i].trim())
      i += 1
    }
    const made = block('paragraph')
    // A line break in a reply is a line break, as marked's breaks option has it.
    made.runs = inline(paragraph.join('\n'))
    out.push(made)
  }
  return out
}

// What a block reads as for copying or a screen reader.
export function plainText(runs: Run[]): string {
  return runs.map((each: Run) => each.text).join('')
}
