import { afterEach, describe, expect, it, vi } from 'vitest'
import { BridgeAdmission, type BridgeStateFile } from './bridge-admission'
import { BridgeMeter, TokenBucket, bridgePeriod } from './bridge-meter'
import { sourceKey } from './bridge-server'

const DAY = 86_400_000
// 2026-12-07 12:00 UTC.
const NOW = Date.UTC(2026, 11, 7, 12)

function meter(options: { mode?: 'open' | 'token'; now?: () => number; onDrain?: () => void } = {}) {
  const saved: BridgeStateFile[] = []
  const admission = new BridgeAdmission({
    config: { mode: options.mode ?? 'open' },
    records: { pc: { key: 'k', seenAt: NOW } },
    persist: (file) => saved.push(file)
  })
  const metered = new BridgeMeter({ admission, now: options.now ?? (() => NOW), onDrain: options.onDrain })
  return { meter: metered, admission, saved }
}

describe('the bridge\'s meter', () => {
  afterEach(() => vi.useRealTimers())

  it('lets a second\'s worth through at once, then has the sender wait out its debt', () => {
    let now = 0
    const bucket = new TokenBucket(1_000, now)
    expect(bucket.take(1_000, now)).toBe(0)
    expect(bucket.take(500, now)).toBe(500)
    now += 500
    expect(bucket.take(0, now)).toBe(0)
    // A message larger than a second's worth is let through whole and paid for after.
    now += 10_000
    expect(bucket.take(3_000, now)).toBe(2_000)
  })

  it('leaves an open bridge unlimited, and gives an invited computer 1 Mbps unless told otherwise', () => {
    const open = meter()
    expect(open.meter.rate('pc')).toEqual({ rate: 0, slowed: false })
    for (let index = 0; index < 100; index++) expect(open.meter.charge('pc', 1_000_000)).toBe(0)
    const token = meter({ mode: 'token' })
    expect(token.meter.rate('pc')).toEqual({ rate: 125_000, slowed: false })
    expect(token.meter.charge('pc', 125_000)).toBe(0)
    expect(token.meter.charge('pc', 125_000)).toBe(1_000)
    token.meter.setLimit('pc', { rate: 0 })
    expect(token.meter.charge('pc', 1_000_000)).toBe(0)
  })

  it('slows a computer past its monthly allowance instead of cutting it off, until the next period', () => {
    let now = NOW
    const { meter: metered } = meter({ now: () => now })
    metered.setDefaults({ monthly: 1_000_000, slowRate: 1_000 })
    expect(metered.charge('pc', 999_999)).toBe(0)
    expect(metered.rate('pc')).toEqual({ rate: 0, slowed: false })
    metered.charge('pc', 1)
    expect(metered.rate('pc')).toEqual({ rate: 1_000, slowed: true })
    // The byte that crossed the line already paid at the slow rate.
    expect(metered.charge('pc', 999)).toBe(0)
    expect(metered.charge('pc', 2_000)).toBe(2_000)
    // Its own allowance is above the default.
    metered.setLimit('pc', { monthly: 5_000_000 })
    expect(metered.rate('pc')).toEqual({ rate: 0, slowed: false })
    metered.setLimit('pc', { monthly: null })
    expect(metered.rate('pc').slowed).toBe(true)
    now = Date.UTC(2027, 0, 1, 0, 0, 1)
    expect(metered.usage('pc')).toEqual({ since: Date.UTC(2027, 0, 1), bytes: 0 })
    expect(metered.rate('pc')).toEqual({ rate: 0, slowed: false })
  })

  it('drains at 90% of the bridge\'s cap, says so once, and says when it is over', () => {
    let now = NOW
    const onDrain = vi.fn()
    const { meter: metered } = meter({ now: () => now, onDrain })
    metered.setCap({ monthly: 1_000, resetDay: 15 })
    expect(metered.period()).toEqual({ since: Date.UTC(2026, 10, 15), until: Date.UTC(2026, 11, 15) })
    metered.charge('pc', 899)
    expect(metered.draining()).toBe(false)
    metered.charge('pc', 1)
    expect(metered.draining()).toBe(true)
    metered.charge('pc', 50)
    expect(onDrain).toHaveBeenCalledTimes(1)
    now = Date.UTC(2026, 11, 15)
    expect(metered.draining()).toBe(false)
    expect(metered.bridgeUsage()).toEqual({ since: now, bytes: 0 })
    metered.charge('pc', 1)
    expect(onDrain.mock.calls).toEqual([[true], [false]])
    metered.charge('pc', 899)
    expect(onDrain.mock.calls).toEqual([[true], [false], [true]])
    // Raising the cap ends it at once; lowering it under what is used drains at once.
    metered.setCap({ monthly: 10_000 })
    expect(onDrain.mock.calls.at(-1)).toEqual([false])
    metered.setCap({ monthly: 400 })
    expect(onDrain.mock.calls.at(-1)).toEqual([true])
    expect(onDrain).toHaveBeenCalledTimes(5)
  })

  it('holds the whole bridge to its own rate across computers', () => {
    const { meter: metered, admission } = meter()
    admission.records.set('other', { key: 'o', seenAt: NOW })
    metered.setCap({ rate: 1_000 })
    expect(metered.charge('pc', 1_000)).toBe(0)
    expect(metered.charge('other', 1_000)).toBe(1_000)
  })

  it('writes use at most once a minute, and only after a change', () => {
    vi.useFakeTimers()
    const { meter: metered, saved } = meter()
    for (let index = 0; index < 1_000; index++) metered.charge('pc', 100)
    expect(saved).toEqual([])
    vi.advanceTimersByTime(60_000)
    expect(saved).toEqual(['computers', 'usage'])
    vi.advanceTimersByTime(600_000)
    expect(saved).toHaveLength(2)
    metered.charge('pc', 1)
    metered.flush()
    expect(saved).toHaveLength(4)
  })

  it('starts a period on its reset day at midnight UTC', () => {
    expect(bridgePeriod(Date.UTC(2026, 0, 3), 5)).toEqual({ since: Date.UTC(2025, 11, 5), until: Date.UTC(2026, 0, 5) })
    expect(bridgePeriod(Date.UTC(2026, 0, 5), 5)).toEqual({ since: Date.UTC(2026, 0, 5), until: Date.UTC(2026, 1, 5) })
  })

  it('counts IPv6 addresses by their /64, and IPv4 ones whole', () => {
    expect(sourceKey('2001:db8:1:2:aaaa::1')).toBe('2001:db8:1:2::/64')
    expect(sourceKey('2001:0db8:0001:0002:ffff:ffff:ffff:ffff')).toBe('2001:db8:1:2::/64')
    expect(sourceKey('2001:db8::1')).toBe('2001:db8:0:0::/64')
    expect(sourceKey('fe80::1%eth0')).toBe('fe80:0:0:0::/64')
    expect(sourceKey('::1')).toBe('0:0:0:0::/64')
    expect(sourceKey('::ffff:203.0.113.9')).toBe('203.0.113.9')
    expect(sourceKey('203.0.113.9')).toBe('203.0.113.9')
  })
})
