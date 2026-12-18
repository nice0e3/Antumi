import { describe, expect, it } from 'vitest'
import { noticeExcerpt } from './notice-excerpt'

describe('noticeExcerpt', () => {
  it('reads a reply as plain prose on one line', () => {
    const reply = [
      '## 改好了',
      '',
      '- 把 **导出** 改成了 `exportAll()`，见 [说明](https://example.com/doc)。',
      '- 测试 ~~全过~~ 过了 12 个',
      '',
      '> 还剩一个：',
      '1. 要不要发版？'
    ].join('\n')
    expect(noticeExcerpt(reply)).toBe('改好了 把 导出 改成了 exportAll()，见 说明。测试 过了 12 个 还剩一个：要不要发版？')
  })

  it('leaves code blocks out, closed or not, and tables as their words', () => {
    expect(noticeExcerpt('Run this:\n\n```bash\npnpm test\n```\n\nThen push.')).toBe('Run this: Then push.')
    expect(noticeExcerpt('Here:\n~~~\nsecret code\n')).toBe('Here:')
    expect(noticeExcerpt('| file | lines |\n| --- | ---: |\n| a.ts | 12 |\n\n---\nDone.')).toBe('file lines a.ts 12 Done.')
  })

  it('keeps stars and underscores that mark nothing, and code as it is', () => {
    expect(noticeExcerpt('2*3*4 is 24, see snake_case_name and *this*')).toBe('2*3*4 is 24, see snake_case_name and this')
    expect(noticeExcerpt('Edited `__init__.py` and [`a_b.ts:3`](src/a_b.ts#L3), **twice**')).toBe('Edited __init__.py and a_b.ts:3, twice')
  })

  it('cuts a long reply at the limit, by characters, with an ellipsis', () => {
    const cut = noticeExcerpt('好'.repeat(500), 200)
    expect([...cut]).toHaveLength(200)
    expect(cut.endsWith('…')).toBe(true)
    expect(noticeExcerpt('😀'.repeat(10), 5)).toBe('😀😀😀😀…')
    expect(noticeExcerpt('short', 200)).toBe('short')
  })

  it('reads a long reply only as far as the notice reaches, never cutting inside a character', () => {
    expect(noticeExcerpt('a\n'.repeat(100_000), 10)).toBe('a a a a a…')
    expect(noticeExcerpt(`${'a'.repeat(39)}😀${'b'.repeat(100)}`, 10)).toBe(`${'a'.repeat(9)}…`)
    // A link that takes up the start of a line leaves nothing of an emoji the cut fell inside.
    expect(noticeExcerpt(`[](${'a'.repeat(795)})😀 more`)).toBe('')
    // On a huge line, unclosed brackets or a run of backticks would take the patterns quadratic time.
    const started = Date.now()
    expect(noticeExcerpt('['.repeat(1_000_000))).toHaveLength(200)
    expect(noticeExcerpt('`'.repeat(1_000_000))).toBe('')
    expect(noticeExcerpt(`ok\n${'```\n'.repeat(200_001)}`)).toBe('ok')
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it('has nothing to say for a reply of only code or rules', () => {
    expect(noticeExcerpt('```\nls\n```')).toBe('')
    expect(noticeExcerpt('---\n\n***\n')).toBe('')
  })
})
