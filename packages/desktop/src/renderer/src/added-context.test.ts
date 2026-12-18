import { describe, expect, it } from 'vitest'
import type { ChatReference } from '@antumi/protocol'
import { withoutAddedContext } from './added-context'

const file = (start: number, end: number, context: boolean): ChatReference => ({
  start, end, target: { kind: 'file', path: '/p/a.txt', relative: null, pasted: { lines: 2, origin: context ? { plugin: 'a.b', title: 'Issue', context: true } : { plugin: 'a.b', title: 'Issue', source: 'issues', item: '1' } } }
})

describe('a message without what plugins added to it', () => {
  it('cuts the added block and the blank line before it, leaving the person\'s words as written', () => {
    const own = 'look at TK-1 please'
    const block = '（插件「A」补充的上下文：\nbody\n补充的上下文到此为止。）'
    const text = `${own}\n\n${block}`
    expect(withoutAddedContext(text, [file(own.length + 2, text.length, true)])).toEqual({ text: own, references: [] })
  })

  it('keeps the references the person attached, at their places', () => {
    const text = '@x then more\n\nADDED'
    const attached = file(0, 2, false)
    expect(withoutAddedContext(text, [attached, file(14, text.length, true)])).toEqual({ text: '@x then more', references: [attached] })
  })

  it('leaves a message with no added context alone', () => {
    const text = 'plain'
    expect(withoutAddedContext(text, [])).toEqual({ text, references: [] })
    const attached = file(0, 2, false)
    expect(withoutAddedContext('@x plain', [attached])).toEqual({ text: '@x plain', references: [attached] })
  })
})
