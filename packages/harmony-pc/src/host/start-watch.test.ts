import { describe, expect, it } from 'vitest'
// The waiting page's clock; plain TypeScript so it runs here while Index.ets uses it.
import { START_TIMEOUT_MS, startExpired } from '../../entry/src/main/ets/host/StartWatch'

describe('startExpired', () => {
  it('keeps a start attempt young', () => {
    expect(startExpired(1000, 1000 + START_TIMEOUT_MS - 1, false)).toBe(false)
  })

  it('expires an attempt that never found a host', () => {
    expect(startExpired(1000, 1000 + START_TIMEOUT_MS, false)).toBe(true)
  })

  it('never expires once a host answers', () => {
    expect(startExpired(1000, 1000 + START_TIMEOUT_MS * 10, true)).toBe(false)
  })
})
