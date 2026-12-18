import { describe, expect, it } from 'vitest'
import { marked } from 'marked'
import { inline, parseMarkdown, plainText, safeMarkdownLink } from '../entry/src/main/ets/model/markdown'
import { fitColumns } from '../entry/src/main/ets/model/table-columns'

// The HarmonyOS app reads replies' Markdown itself, since marked does not go through the ArkTS
// compiler; what it draws should be what the Android app draws with marked.

const REPLY = `## 手机现在的状态

已全部配置：LSPosed **正常**、HMA *激活*。改了 \`config.json\`，见 [文档](https://example.com/doc)。

1. **换 LSPosed 构建**：上游 1.9.2
2. 保持现状
3. 第三项

- [x] 已完成
- [ ] 没做
  - 子项

> 引用一行
> 第二行

\`\`\`bash
pnpm test
echo done
\`\`\`

| 列 A | 列 B |
| --- | :-: |
| 1 | \`x\` |

---
最后一段，第一行
第二行 https://antumi.app/path。`

describe('the HarmonyOS app\'s Markdown', () => {
  it('reads a reply into the same blocks marked finds', () => {
    const ours = parseMarkdown(REPLY).map((block) => block.kind)
    const theirs = marked.lexer(REPLY, { gfm: true, breaks: true }).filter((token) => token.type !== 'space').map((token) =>
      token.type === 'hr' ? 'rule' : token.type === 'blockquote' ? 'quote' : token.type)
    expect(ours).toEqual(theirs)
  })

  it('keeps headings, lists, quotes, code and tables as marked does', () => {
    const [heading, paragraph, ordered, tasks, quote, code, table, rule, last] = parseMarkdown(REPLY)
    expect(heading).toMatchObject({ kind: 'heading', level: 2 })
    expect(plainText(heading!.runs)).toBe('手机现在的状态')
    expect(paragraph!.runs).toEqual([
      { text: '已全部配置：LSPosed ', bold: false, italic: false, strike: false, code: false, link: null },
      { text: '正常', bold: true, italic: false, strike: false, code: false, link: null },
      { text: '、HMA ', bold: false, italic: false, strike: false, code: false, link: null },
      { text: '激活', bold: false, italic: true, strike: false, code: false, link: null },
      { text: '。改了 ', bold: false, italic: false, strike: false, code: false, link: null },
      { text: 'config.json', bold: false, italic: false, strike: false, code: true, link: null },
      { text: '，见 ', bold: false, italic: false, strike: false, code: false, link: null },
      { text: '文档', bold: false, italic: false, strike: false, code: false, link: 'https://example.com/doc' },
      { text: '。', bold: false, italic: false, strike: false, code: false, link: null }
    ])
    expect(ordered!.items.map((item) => [item.marker, plainText(item.runs)])).toEqual([['1.', '换 LSPosed 构建：上游 1.9.2'], ['2.', '保持现状'], ['3.', '第三项']])
    expect(tasks!.items.map((item) => [item.marker, item.depth, plainText(item.runs)])).toEqual([['☑', 0, '已完成'], ['☐', 0, '没做'], ['◦', 1, '子项']])
    expect(quote!.children.map((child) => plainText(child.runs))).toEqual(['引用一行\n第二行'])
    expect(code).toMatchObject({ kind: 'code', language: 'bash', code: 'pnpm test\necho done' })
    expect(table!.rows.map((row) => row.map(plainText))).toEqual([['列 A', '列 B'], ['1', 'x']])
    expect(table!.rows[1]![1]![0]!.code).toBe(true)
    expect(rule!.kind).toBe('rule')
    expect(plainText(last!.runs)).toBe('最后一段，第一行\n第二行 https://antumi.app/path。')
    expect(last!.runs.find((each) => each.link !== null)?.link).toBe('https://antumi.app/path')
  })

  it('gives every table row the header\'s cells and reads each column\'s alignment, as marked does', () => {
    const text = '| 字段 | 填什么 | 备注 |\n| :-- | :-: | --: |\n| 应用类型 | HarmonyOS应用 |\n| 应用名称 | Antumi | a | 多出来的 |'
    const [table] = parseMarkdown(text)
    const theirs = marked.lexer(text, { gfm: true })[0] as { header: { text: string }[]; rows: { text: string }[][]; align: (string | null)[] }
    expect(table!.rows.map((row) => row.map(plainText))).toEqual([theirs.header.map((cell) => cell.text), ...theirs.rows.map((row) => row.map((cell) => cell.text))])
    expect(table!.aligns).toEqual(theirs.align.map((align) => align ?? ''))
    expect(table!.rows.every((row) => row.length === 3)).toBe(true)
  })

  it('fits a table\'s columns to the width there is, keeping narrow ones whole', () => {
    // Room for all: each column as wide as its widest cell.
    expect(fitColumns([80, 120, 60], 400, 72, 260)).toEqual([80, 120, 60])
    // Too wide: the narrow columns keep their width, the wide ones share the rest and wrap.
    expect(fitColumns([90, 300, 80], 340, 72, 260)).toEqual([90, 170, 80])
    expect(fitColumns([90, 300, 280], 340, 72, 260)).toEqual([90, 125, 125])
    // Too many columns to fit even narrow: none below the floor, and the table scrolls.
    expect(fitColumns([200, 200, 200, 200, 200, 200], 300, 72, 260)).toEqual([72, 72, 72, 72, 72, 72])
    // A column narrower than the floor keeps its own width.
    expect(fitColumns([40, 400, 400], 200, 72, 260)).toEqual([40, 80, 80])
    // Not laid out yet: as measured, up to the cap.
    expect(fitColumns([80, 400], 0, 72, 260)).toEqual([80, 260])
  })

  it('leaves what is not Markdown as it is', () => {
    expect(plainText(inline('snake_case_name and 2 * 3 * 4'))).toBe('snake_case_name and 2 * 3 * 4')
    expect(inline('snake_case_name').every((each) => !each.italic)).toBe(true)
    expect(plainText(inline('**never closed'))).toBe('**never closed')
    expect(plainText(inline('a \\*star\\* &amp; &lt;tag&gt;'))).toBe('a *star* & <tag>')
    expect(parseMarkdown('```\nunclosed fence\nstill code')).toMatchObject([{ kind: 'code', code: 'unclosed fence\nstill code' }])
    expect(parseMarkdown('')).toEqual([])
  })

  it('opens only web pages and Obsidian notes from links, other schemes stay text', () => {
    expect(safeMarkdownLink('HTTPS://EXAMPLE.COM/Docs')).toBe('https://EXAMPLE.COM/Docs')
    expect(safeMarkdownLink('http://localhost:3000/test')).toBe('http://localhost:3000/test')
    expect(safeMarkdownLink('obsidian://open?vault=notes')).toBe('obsidian://open?vault=notes')
    for (const bad of ['', 'javascript:alert(1)', '&#106;avascript:alert(1)', 'tel:10086', 'file:///etc/passwd', 'intent://open', '//evil.example', './local.md', 'https:///path', 'https://\\evil']) {
      expect(safeMarkdownLink(bad)).toBeNull()
    }
    const runs = inline('看 [安全](HTTPS://example.com/Doc)、[**电话**](tel:10086)、[脚本](javascript:void0)、[实体](&#106;avascript:void0)、[文件](file:///etc/passwd) 和 https:///broken')
    expect(runs.filter((each) => each.link !== null)).toEqual([
      { text: '安全', bold: false, italic: false, strike: false, code: false, link: 'https://example.com/Doc' }
    ])
    expect(plainText(runs)).toBe('看 安全、电话、脚本、实体、文件 和 https:///broken')
    expect(runs.find((each) => each.text === '电话')).toMatchObject({ bold: true, link: null })
  })
})
