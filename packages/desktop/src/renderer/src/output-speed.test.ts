import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@antumi/protocol'
import { estimateOutputTokens, LiveOutputRate, RunningOutputTokens, WorkingOutput } from './output-speed'

type TextItem = Extract<ChatItem, { kind: 'assistant' | 'reasoning' }>
const text = (id: string, kind: TextItem['kind'], body: string): TextItem =>
  ({ id, stageId: 's', revision: 1, at: 0, kind, text: body, streaming: true })
const turn = (id: string): ChatItem => ({ id, stageId: 's', revision: 1, at: 0, kind: 'turn', state: 'completed', error: null, durationMs: 1000 })

// Four Latin letters to a token, and a Han character on its own: 4 Latin = 1, 1 Han = 1.
describe('counting the tokens a reply is worth', () => {
  it('counts a Han character as a token of its own, and four Latin letters as one', () => {
    expect(estimateOutputTokens('')).toBe(0)
    expect(estimateOutputTokens('漢')).toBe(1)
    expect(estimateOutputTokens('abcd')).toBe(1)
    expect(estimateOutputTokens('abc')).toBe(1)
    expect(estimateOutputTokens('abcde')).toBe(2)
  })

  it('counts mixed writing together', () => {
    // 2 Han on their own, and 8 Latin letters as 2 tokens.
    expect(estimateOutputTokens('漢字abcdefgh')).toBe(4)
    // 4 kana on their own, and 4 Latin letters as 1 token.
    expect(estimateOutputTokens('あaいbうcえo')).toBe(5)
  })
})

describe('counting a running reply', () => {
  it('counts only what the current turn has written', () => {
    const counting = new RunningOutputTokens()
    expect(counting.count([turn('t:0'), text('a:0', 'assistant', 'fine')])).toBe(1)
  })

  it('adds what a new delta brings, and nothing for text an agent rewrote', () => {
    const counting = new RunningOutputTokens()
    const items = [text('a:0', 'assistant', 'one')]
    expect(counting.count(items)).toBe(1)
    items[0] = { ...items[0]!, text: 'one two' }
    expect(counting.count(items)).toBe(2)
    // An item that grew shorter was rewritten rather than appended to, and is counted from the top.
    items[0] = { ...items[0]!, text: '99' }
    expect(counting.count(items)).toBe(1)
  })

  it('counts thinking as output, since it is written all the same', () => {
    const counting = new RunningOutputTokens()
    const items = [text('r:0', 'reasoning', 'think'), text('a:0', 'assistant', 'reply')]
    // 5 Latin letters in each, and 10 together, is 2.5 rounded up.
    expect(counting.count(items)).toBe(3)
  })

  it('ignores an earlier turn, and the previous turn is not the current one', () => {
    const counting = new RunningOutputTokens()
    expect(counting.count([text('a:0', 'assistant', 'old'), turn('t:0'), text('a:1', 'assistant', 'new')])).toBe(1)
  })

  it('leaves a previous turn behind, and holds only what is still being written', () => {
    const counting = new RunningOutputTokens()
    expect(counting.count([turn('t:0'), text('a:0', 'assistant', 'one two')])).toBe(2)
    // A second turn under the same item id starts from its top again, and adds what came after.
    expect(counting.count([turn('t:0'), text('a:0', 'assistant', 'one two')])).toBe(2)
    // An item no longer being written is dropped, and cannot be counted a second time.
    expect(counting.count([text('a:1', 'assistant', 'nine')])).toBe(1)
  })
})

describe('reading the speed of a running reply', () => {
  const rate = (samples: [number, number][], now: number) => {
    const meter = new LiveOutputRate()
    for (const [tokens, at] of samples) meter.sample(tokens, at)
    return meter.speed(now)
  }

  it('counts tokens per second over the window it has seen', () => {
    // 100 tokens in 1s, then 300 in 2s: 200 tokens over the 1s between them.
    expect(rate([[100, 1000], [300, 2000]], 2000)).toBe(200)
  })

  it('says nothing while it has only just started, or too briefly to read', () => {
    expect(rate([[100, 1000]], 1000)).toBeNull()
    // 100 tokens in 500ms, less than the 750ms it needs to read a speed.
    expect(rate([[0, 1000], [100, 1500]], 1500)).toBeNull()
  })

  it('stops reading when the reply stops arriving', () => {
    // The last token arrived at 2000; a turn is not measured once it has been silent for 2s.
    expect(rate([[100, 1000], [300, 2000]], 3999)).toBe(200)
    expect(rate([[100, 1000], [300, 2000]], 4001)).toBeNull()
  })

  it('reads no speed out of a reply that did not grow', () => {
    // 100 tokens again a second later: nothing was written in that second, and neither was a speed.
    expect(rate([[100, 1000], [100, 2000]], 2000)).toBeNull()
    // 0 tokens to begin with is no writing either.
    expect(rate([[0, 1000], [0, 2000]], 2000)).toBeNull()
  })

  it('leaves behind what has left its window', () => {
    const meter = new LiveOutputRate(1000, 2000, 750)
    meter.sample(100, 1000)
    meter.sample(300, 2000)
    meter.sample(500, 2900)
    // The window is 1s, so the 100 tokens at 1000 have gone: what is left is the 200 written from
    // 2000 to 2900, and not the 400 of the whole reply.
    expect(meter.speed(2900)).toBeCloseTo(222.2, 1)
  })

  it('starts a new turn again, rather than dividing its last count by the time since', () => {
    const meter = new LiveOutputRate()
    meter.sample(300, 2000)
    // A turn that began again has written less than the last one did, and the last one's speed says
    // nothing about it.
    meter.sample(100, 3000)
    expect(meter.speed(3000)).toBeNull()
  })
})
describe('what the working line shows', () => {
  it('counts the larger of the report and the screen, and reads the speed off the screen alone', () => {
    const output = new WorkingOutput()
    // The screen grows by 20 tokens each half second, 40 a second.
    for (let i = 0; i <= 6; i++) output.sample(null, 400 + i * 20, i * 500)
    expect(output.read(3000)).toEqual({ tokens: 520, speed: 40 })
    // Claude reports a Write call's 8 000 tokens as its block ends: the count takes them, the speed does not
    // read them as written in the last half second.
    output.sample(8000, 540, 3500)
    expect(output.read(3500)).toEqual({ tokens: 8000, speed: 40 })
  })

  it('reads no speed while only the report grows, as an agent writes a tool call it does not show', () => {
    const output = new WorkingOutput()
    output.sample(100, 0, 0)
    output.sample(2000, 0, 1000)
    output.sample(6000, 0, 2000)
    expect(output.read(2000)).toEqual({ tokens: 6000, speed: null })
  })

  it('starts again with a new turn', () => {
    const output = new WorkingOutput()
    output.sample(900, 400, 0)
    output.reset()
    expect(output.read(0)).toEqual({ tokens: 0, speed: null })
  })
})
