import { describe, expect, it } from 'vitest'
import { mathSvg } from './markdown-math'
import { markdownHtmlBreak, markdownTokens } from './markdown-syntax'

describe('mobile Markdown', () => {
  it('recognizes table line breaks without interpreting arbitrary HTML or code', () => {
    expect(markdownTokens('| Steps |\n| --- |\n| First<br>Second<BR />Third |')[0]).toMatchObject({
      type: 'table',
      rows: [[{ tokens: [
        { type: 'text', text: 'First' },
        { type: 'html', raw: '<br>' },
        { type: 'text', text: 'Second' },
        { type: 'html', raw: '<BR />' },
        { type: 'text', text: 'Third' }
      ] }]]
    })
    for (const tag of ['<br>', '<br/>', '<BR />']) expect(markdownHtmlBreak(tag)).toBe(true)
    for (const tag of ['<br class="hidden">', '&lt;br&gt;', '<iframe>']) expect(markdownHtmlBreak(tag)).toBe(false)
    expect(markdownTokens('`<br>`')[0]).toMatchObject({ tokens: [{ type: 'codespan', text: '<br>' }] })
  })

  it('keeps prices, escaped dollars and code literal beside math', () => {
    const text = '价格是 $100 或 $200，设$x_1$和$x_2$。 \\$100。`$K$`'
    expect(markdownTokens(text)[0]).toMatchObject({ type: 'paragraph', tokens: [
      { type: 'text', text: '价格是 $100 或 $200，设' },
      { type: 'math', text: 'x_1', display: false },
      { type: 'text', text: '和' },
      { type: 'math', text: 'x_2', display: false },
      { type: 'text', text: '。 ' },
      { type: 'escape', text: '$' },
      { type: 'text', text: '100。' },
      { type: 'codespan', text: '$K$' }
    ] })
    expect(markdownTokens('```text\n$$E = mc^2$$\n```')[0]).toMatchObject({ type: 'code', text: '$$E = mc^2$$' })
  })

  it('recognizes display formulas on one line or several lines', () => {
    const text = 'Before\n$$E = mc^2$$\n\n$$\n\\frac{1}{2}\n$$'
    expect(markdownTokens(text).filter((token) => token.type === 'math')).toMatchObject([
      { text: 'E = mc^2', display: true },
      { text: '\\frac{1}{2}', display: true }
    ])
    expect(markdownTokens('Waiting on $K')[0]).toMatchObject({ tokens: [{ type: 'text', text: 'Waiting on $K' }] })
  })

  it('recognizes indented display math while keeping indented code unchanged', () => {
    expect(markdownTokens('Before\n  $$\nx^2\n  $$')[1]).toMatchObject({ type: 'math', text: 'x^2', display: true })
    expect(markdownTokens('    $$\n    x^2\n    $$')[0]).toMatchObject({ type: 'code', text: '$$\nx^2\n$$' })
  })

  it('draws formulas as local SVG paths and falls back to text for unsupported commands', () => {
    const inline = mathSvg('E = mc^2', false)
    const display = mathSvg('\\frac{1}{2}', true)
    expect(inline?.xml).toMatch(/^<svg [\s\S]+<path /)
    expect(display?.height).toBeGreaterThan(inline?.height ?? 0)
    expect(mathSvg('\\unknownMacro{x}', false)).toBeNull()
    expect(mathSvg('\\href{https://example.test}{x}', false)).toBeNull()
  })

  it('isolates labels between formulas and falls back for oversized input', () => {
    const noReference = mathSvg('x \\ref{equation}', true)
    expect(mathSvg('x \\label{equation}', true)).not.toBeNull()
    expect(mathSvg('y \\label{equation}', true)).not.toBeNull()
    expect(mathSvg('x \\ref{equation}', true)).toEqual(noReference)
    expect(mathSvg('x'.repeat(4097), false)).toBeNull()
  })
})
