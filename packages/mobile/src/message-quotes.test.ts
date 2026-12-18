import { describe, expect, it } from 'vitest'
import { messageBlocks } from './message-quotes'

describe('the user message’s quotes', () => {
  it('draws the to-do hand-over as a quote and its ask', () => {
    expect(messageBlocks('> 补一条发布前的检查\n\n请处理这一项待办，做完后在待办里把它勾掉。')).toEqual([
      { kind: 'quote', text: '补一条发布前的检查' },
      { kind: 'text', text: '请处理这一项待办，做完后在待办里把它勾掉。' }
    ])
  })

  it('keeps the draft written before a hand-over, and a quote of several lines whole', () => {
    expect(messageBlocks('先看这个\n\n> 第一行\n>\n> 第三行\n\n请处理')).toEqual([
      { kind: 'text', text: '先看这个' },
      { kind: 'quote', text: '第一行\n\n第三行' },
      { kind: 'text', text: '请处理' }
    ])
  })

  it('leaves a > inside a line as text', () => {
    expect(messageBlocks('when a > b, swap them')).toEqual([{ kind: 'text', text: 'when a > b, swap them' }])
    expect(messageBlocks('ls -la >out.txt\nthen read it')).toEqual([{ kind: 'text', text: 'ls -la >out.txt\nthen read it' }])
  })

  it('leaves quotes inside a fenced code block as text', () => {
    const message = '看看这段输出：\n```\n> npm test\nok\n```\n怎么回事'
    expect(messageBlocks(message)).toEqual([{ kind: 'text', text: message }])
  })

  it('keeps a message without quotes as one block, as written', () => {
    expect(messageBlocks('  indented\nsecond line')).toEqual([{ kind: 'text', text: '  indented\nsecond line' }])
    expect(messageBlocks('')).toEqual([])
  })
})
