import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionStreamBatcher, type SessionStreamChunk } from './session-stream-batcher'

describe('SessionStreamBatcher', () => {
  afterEach(() => vi.useRealTimers())

  it('forwards the first chunk immediately and coalesces burst follow-ups', () => {
    vi.useFakeTimers()
    let clock = 1000
    const emitted: SessionStreamChunk[] = []
    const batcher = new SessionStreamBatcher((chunk) => emitted.push(chunk), 8, 16, () => clock)

    batcher.push({ sessionId: 's1', offset: 0, data: 'a' })
    expect(emitted).toEqual([{ sessionId: 's1', offset: 0, data: 'a' }])

    clock += 2
    batcher.push({ sessionId: 's1', offset: 1, data: 'bc' })
    clock += 2
    batcher.push({ sessionId: 's1', offset: 3, data: 'de' })
    expect(emitted).toHaveLength(1)

    clock += 6
    vi.advanceTimersByTime(6)
    expect(emitted).toEqual([
      { sessionId: 's1', offset: 0, data: 'a' },
      { sessionId: 's1', offset: 1, data: 'bcde' }
    ])
  })

  it('flushes immediately at maxChars, on offset gaps, and before exit via forget', () => {
    vi.useFakeTimers()
    let clock = 1000
    const emitted: SessionStreamChunk[] = []
    const batcher = new SessionStreamBatcher((chunk) => emitted.push(chunk), 8, 6, () => clock)

    batcher.push({ sessionId: 's1', offset: 0, data: 'a' })
    clock += 1
    batcher.push({ sessionId: 's1', offset: 1, data: '1234' })
    batcher.push({ sessionId: 's1', offset: 5, data: '56' })
    expect(emitted).toEqual([
      { sessionId: 's1', offset: 0, data: 'a' },
      { sessionId: 's1', offset: 1, data: '123456' }
    ])

    clock += 1
    batcher.push({ sessionId: 's1', offset: 7, data: 'xy' })
    batcher.push({ sessionId: 's1', offset: 20, data: 'z' })
    batcher.forget('s1')
    expect(emitted).toEqual([
      { sessionId: 's1', offset: 0, data: 'a' },
      { sessionId: 's1', offset: 1, data: '123456' },
      { sessionId: 's1', offset: 7, data: 'xy' },
      { sessionId: 's1', offset: 20, data: 'z' }
    ])
  })
})
