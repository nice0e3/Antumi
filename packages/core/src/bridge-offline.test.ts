import { afterEach, describe, expect, it, vi } from 'vitest'
import { BridgeOffline, OFFLINE_GRACE_MS, readOfflineArm } from './bridge-offline'

const letter = {
  ticket: 'a'.repeat(64), endpoint: 'https://push.example/subscription',
  authorization: 'vapid t=abc.def.ghi, k=abc', body: 'AQID', expiresAt: 300_000
}
const arm = (letters: unknown[], round = 1) => ({ type: 'arm', round, letters })

describe('bridge offline batches', () => {
  afterEach(() => vi.useRealTimers())

  it('accepts replacements and an empty batch', () => {
    expect(readOfflineArm(arm([letter]), 0)).toEqual({ round: 1, letters: [letter] })
    expect(readOfflineArm(arm([]), 0)).toEqual({ round: 1, letters: [] })
  })

  it('rejects insecure addresses, invalid bodies and expired authorizations', () => {
    for (const change of [{ endpoint: 'http://push.example' }, { endpoint: 'https://name:password@push.example' },
      { endpoint: 'https://127.0.0.1' }, { endpoint: 'https://[::1]' },
      { endpoint: 'https://push.example/#fragment' }, { body: '%%%=' }, { expiresAt: 0 },
      { authorization: 'vapid t=abc.def.ghi, k=abc\r\nInjected: value' }]) {
      expect(readOfflineArm(arm([{ ...letter, ...change }]), 0)).toBeNull()
    }
  })

  it('rejects repeated tickets and oversized batches', () => {
    expect(readOfflineArm(arm([letter, letter]), 0)).toBeNull()
    expect(readOfflineArm(arm(Array.from({ length: 17 }, (_, index) => ({
      ...letter, ticket: String(index).padStart(64, 'a')
    }))), 0)).toBeNull()
  })

  it('posts only the replacement after the grace and reports per-device outcomes once', async () => {
    vi.useFakeTimers()
    const post = vi.fn(async (delivery: typeof letter) => delivery.ticket === letter.ticket)
    const bridge = new BridgeOffline(() => 0, post)
    const rejected = { ...letter, ticket: 'b'.repeat(64) }
    bridge.arm('computer', arm([{ ...letter, ticket: 'c'.repeat(64) }]))
    bridge.arm('computer', arm([letter, rejected], 2))
    bridge.disconnected('computer')
    await vi.advanceTimersByTimeAsync(OFFLINE_GRACE_MS - 1)
    expect(post).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(post.mock.calls.map(([delivery]) => delivery.ticket)).toEqual([letter.ticket, rejected.ticket])
    await vi.advanceTimersByTimeAsync(12 * 60 * 60_000)
    expect(bridge.reconnect('computer')).toEqual([{ round: 2, ticket: letter.ticket }])
    expect(bridge.reconnect('computer')).toEqual([])
  })

  it('cancels an outage on a quick reconnect or explicit retraction', async () => {
    vi.useFakeTimers()
    const post = vi.fn(async () => true)
    const bridge = new BridgeOffline(() => 0, post)
    bridge.arm('computer', arm([letter]))
    bridge.disconnected('computer')
    await vi.advanceTimersByTimeAsync(OFFLINE_GRACE_MS - 1)
    expect(bridge.reconnect('computer')).toEqual([])
    bridge.arm('computer', arm([letter], 2))
    bridge.arm('computer', arm([], 2))
    bridge.disconnected('computer')
    await vi.advanceTimersByTimeAsync(OFFLINE_GRACE_MS)
    expect(post).not.toHaveBeenCalled()
  })
})
