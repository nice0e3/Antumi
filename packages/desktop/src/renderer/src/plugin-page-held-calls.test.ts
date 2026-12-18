import { describe, expect, it } from 'vitest'
import { HeldCalls, HOLD_MS, MAX_HELD_CALLS } from './plugin-page-held-calls'

describe('calls a hidden page makes', () => {
  it('holds up to the cap and turns the rest away at once', () => {
    const held = new HeldCalls<number>()
    for (let call = 0; call < MAX_HELD_CALLS; call++) expect(held.hold(call, 0)).toEqual([])
    expect(held.hold(99, 1)).toEqual([99])
    expect(held.size).toBe(MAX_HELD_CALLS)
    expect(held.release(2).send).toHaveLength(MAX_HELD_CALLS)
    expect(held.size).toBe(0)
  })

  it('turns away what waited too long, making room for new calls', () => {
    const held = new HeldCalls<number>()
    for (let call = 0; call < MAX_HELD_CALLS; call++) held.hold(call, 0)
    expect(held.hold(99, HOLD_MS)).toEqual([...Array(MAX_HELD_CALLS).keys()])
    expect(held.release(HOLD_MS + 1)).toEqual({ send: [99], expired: [] })
  })

  it('on show sends the recent ones and answers the stale ones', () => {
    const held = new HeldCalls<string>()
    held.hold('old', 0)
    held.hold('new', HOLD_MS - 10)
    expect(held.release(HOLD_MS)).toEqual({ send: ['new'], expired: ['old'] })
  })
})
