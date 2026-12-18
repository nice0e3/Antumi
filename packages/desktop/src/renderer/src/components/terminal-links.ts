// Web addresses in a terminal's text, for a link to click. A long address is wrapped by the terminal at its
// width, and each part is a line of its own that the terminal marks as a continuation of the one above: put
// back together first, so a sign-in address a CLI prints (hundreds of characters) is one link, not five.
export type LinkLine = { text: string; wrapped: boolean }

// One address found: its text, and where it starts and ends in the lines given, as 0-based line index and
// 0-based column (the end column is the one after the last character).
export type FoundLink = { url: string; startLine: number; startCol: number; endLine: number; endCol: number }

// http or https, up to a space, a quote or an angle bracket; what ends a sentence (. , ; : ! ? and a closing
// bracket nothing opened) is not part of it.
const ADDRESS = /https?:\/\/[^\s"'<>`\\]+/gi
// What may end a sentence after an address and so is not part of it. A closing bracket is the address's own
// only when the address opened one that is not yet closed.
const SENTENCE_END = new Set(['.', ',', ';', ':', '!', '?', '\'', '"'])

export function trimTrailing(address: string): string {
  let end = address.length
  while (end > 0) {
    const last = address[end - 1]!
    if (SENTENCE_END.has(last)) {
      end--
      continue
    }
    if (last === ')' || last === ']' || last === '}') {
      const open = last === ')' ? '(' : last === ']' ? '[' : '{'
      const body = address.slice(0, end)
      const opened = body.split(open).length - 1
      const closed = body.split(last).length - 1
      if (closed > opened) {
        end--
        continue
      }
    }
    break
  }
  return address.slice(0, end)
}

// The addresses in `lines`, a paragraph of the terminal's lines where every line after the first is a wrapped
// continuation of the one before it.
export function findLinks(lines: readonly LinkLine[]): FoundLink[] {
  if (lines.length === 0) return []
  const joined = lines.map((line) => line.text).join('')
  const starts: number[] = []
  let offset = 0
  for (const line of lines) {
    starts.push(offset)
    offset += line.text.length
  }
  const where = (index: number): { line: number; col: number } => {
    let line = starts.length - 1
    while (line > 0 && starts[line]! > index) line--
    return { line, col: index - starts[line]! }
  }
  const found: FoundLink[] = []
  for (const match of joined.matchAll(ADDRESS)) {
    const url = trimTrailing(match[0])
    if (url.length <= 'https://'.length) continue
    const start = where(match.index)
    const end = where(match.index + url.length - 1)
    found.push({ url, startLine: start.line, startCol: start.col, endLine: end.line, endCol: end.col + 1 })
  }
  return found
}
