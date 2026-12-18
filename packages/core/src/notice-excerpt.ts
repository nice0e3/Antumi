// What a push notice quotes of an agent's words: plain prose on one line, short enough for the
// notice. Code blocks go with Markdown's marks; the whole reply is a tap away.

const NOTICE_EXCERPT_CHARS = 200

// A horizontal rule, a table's rule row, or a line with nothing to read.
const RULE = /^[\s|:*_=~-]*$/
const LEAD = /^(?:#{1,6}\s+|>\s?|[-*+]\s+|\d{1,3}[.)]\s+|\[[ xX]\]\s+)/
const FENCE = /^(`{3,}|~{3,})/
const LINK = /!?\[([^\]\n]*)\]\([^)\n]*\)/g
const CODE_SPAN = /(`+[^`\n]+?`+)/

function unmarked(text: string): string {
  return text
    // Struck out is taken back: read plainly, it would say the opposite.
    .replace(/~~\S(?:[^\n]*?\S)?~~/g, '')
    .replace(/(\*\*|__)(\S(?:[^\n]*?\S)?)\1/g, '$2')
    // Alone, a star or an underscore is a mark only around words: 2*3*4 and snake_case stay.
    .replace(/(?<![\w*])\*(\S(?:[^*\n]*?\S)?)\*(?![\w*])/g, '$1')
    .replace(/(?<!\w)_(\S(?:[^_\n]*?\S)?)_(?!\w)/g, '$1')
}

// One line, collapsed, and Chinese with no space after its own punctuation.
const tidy = (text: string) => text.replace(/\s+/g, ' ').replace(/([，。！？：；、）」』]) /g, '$1').trim()

function plainLine(raw: string): string {
  let line = raw
  if (RULE.test(line)) return ''
  for (let lead = LEAD.exec(line); lead; lead = LEAD.exec(line)) line = line.slice(lead[0].length)
  if (line.startsWith('|')) line = line.replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim()).filter(Boolean).join(' ')
  // What a code span holds is read as it is: __init__.py keeps its underscores.
  return tidy(line.replace(LINK, '$1').split(CODE_SPAN).map((part, index) => (index % 2 ? part.replace(/^`+|`+$/g, '') : unmarked(part))).join(''))
}

export function noticeExcerpt(markdown: string, max = NOTICE_EXCERPT_CHARS): string {
  const lines: string[] = []
  let read = 0
  let fence: string | null = null
  // Line by line, and only as far as the notice reaches: a long reply costs no more than a short
  // one, and no pattern runs over more than the start of a line.
  for (const whole of markdown.split('\n')) {
    const raw = (whole.length > max * 4 ? whole.slice(0, max * 4).replace(/[\uD800-\uDBFF]$/, '') : whole).trim()
    const marker = FENCE.exec(raw)?.[1]
    if (fence) {
      // Closed by a run of the same mark, at least as long, with nothing after it.
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && !raw.slice(marker.length).trim()) fence = null
      continue
    }
    if (marker) {
      fence = marker
      continue
    }
    const line = plainLine(raw)
    if (!line) continue
    lines.push(line)
    read += [...line].length
    if (read > max) break
  }
  const chars = [...tidy(lines.join(' '))]
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : chars.join('')
}
