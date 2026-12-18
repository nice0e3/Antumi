import { describe, expect, it } from 'vitest'
import { GIVE_UP_AFTER, START, afterLook, type PollState } from './sign-in-link-poll'

describe('looking for a sign-in\'s address', () => {
  it('keeps looking, quickly, until one is found', () => {
    let state: PollState = START
    for (let i = 0; i < 5; i++) {
      const step = afterLook(state, null)
      expect(step.next).toBe('wait-short')
      expect(step.state.url).toBeNull()
      state = step.state
    }
  })

  it('shows the address once found and keeps watching it, more slowly', () => {
    const step = afterLook({ url: null, misses: 7 }, 'https://a.test/x')
    expect(step).toEqual({ state: { url: 'https://a.test/x', misses: 0 }, next: 'wait-long' })
    expect(afterLook(step.state, 'https://a.test/x').next).toBe('wait-long')
  })

  it('takes the buttons away, and stops, when an address that was showing is no longer found', () => {
    const shown: PollState = { url: 'https://a.test/x', misses: 0 }
    expect(afterLook(shown, null)).toEqual({ state: { url: null, misses: 0 }, next: 'stop' })
  })

  it('gives up on a sign-in that never prints one, after the allowed looks and not before', () => {
    let state: PollState = START
    let step = afterLook(state, null)
    for (let i = 1; i < GIVE_UP_AFTER; i++) {
      state = step.state
      step = afterLook(state, null)
      expect(step.next).toBe('wait-short')
    }
    step = afterLook(step.state, null)
    expect(step.next).toBe('stop')
  })

  it('does not count the looks before an address as misses once one has been found', () => {
    const found = afterLook({ url: null, misses: GIVE_UP_AFTER }, 'https://a.test/x')
    expect(found.state.misses).toBe(0)
    expect(found.next).toBe('wait-long')
  })
})
