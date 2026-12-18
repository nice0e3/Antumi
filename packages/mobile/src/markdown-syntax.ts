import { Marked, type Token } from 'marked'

export type MathToken = { type: 'math'; raw: string; text: string; display: boolean }

const INLINE_MATH = /^(\${1,2})(?!\$)((?:\\[^\n]|[^\\$\n])+)\1(?!\$)/
const BLOCK_MATH = /^ {0,3}\$\$[ \t]*\n([\s\S]+?)\n {0,3}\$\$[ \t]*(?:\n|$)/
const PRICE_IN_PROSE = /^\d+(?:[.,]\d+)*[\p{Script=Han}，。！？；：、（）]/u

function inlineMath(src: string): MathToken | undefined {
  const match = INLINE_MATH.exec(src)
  if (!match) return
  const [raw, delimiter, value = ''] = match
  const display = delimiter === '$$'
  // Apply the same single-dollar rules as desktop so a pair of prices does not open a formula.
  if (!display && (/^\s|\s$/.test(value) || PRICE_IN_PROSE.test(value) || /\d/.test(src.charAt(raw.length)))) return
  return { type: 'math', raw, text: value.trim(), display }
}

function blockMath(src: string): MathToken | undefined {
  const match = BLOCK_MATH.exec(src)
  if (match) return { type: 'math', raw: match[0], text: match[1]?.trim() ?? '', display: true }
  const indent = /^ {0,3}/.exec(src)?.[0] ?? ''
  const inline = inlineMath(src.slice(indent.length))
  if (inline?.display && /^[ \t]*(?:\n|$)/.test(src.slice(indent.length + inline.raw.length))) return { ...inline, raw: indent + inline.raw }
}

const markdown = new Marked({
  gfm: true,
  breaks: true,
  extensions: [
    { name: 'math', level: 'inline', start: (src) => src.indexOf('$'), tokenizer: inlineMath },
    {
      name: 'math',
      level: 'block',
      start: (src) => {
        for (const opening of src.matchAll(/^ {0,3}\$\$/gm)) {
          if (blockMath(src.slice(opening.index))) return opening.index
        }
      },
      tokenizer: blockMath
    }
  ]
})

export function markdownTokens(text: string): Token[] {
  return markdown.lexer(text)
}

export function markdownHtmlBreak(text: string): boolean {
  return /^<br\s*\/?>$/i.test(text.trim())
}
