import { describe, expect, it } from 'vitest'
import { admit, PLUGIN_RATE_LIMITS, PluginRateLimits } from './plugin-rate-limits'

const HOUR = 60 * 60_000

describe('plugin rate limits', () => {
  it.each([
    { name: 'room left', times: [1, 2], now: 10, limit: 3, admitted: true, kept: [1, 2, 10] },
    { name: 'full', times: [1, 2, 3], now: 10, limit: 3, admitted: false, kept: [1, 2, 3] },
    { name: 'the oldest slid out', times: [1, 2, 3], now: 1 + HOUR, limit: 3, admitted: true, kept: [2, 3, 1 + HOUR] },
    { name: 'all slid out', times: [1, 2, 3], now: 10 + HOUR, limit: 3, admitted: true, kept: [10 + HOUR] },
    { name: 'a zero limit', times: [], now: 5, limit: 0, admitted: false, kept: [] }
  ])('admits by a sliding hour: $name', ({ times, now, limit, admitted, kept }) => {
    expect(admit(times, now, limit)).toEqual({ admitted, times: kept })
  })

  it('holds the limits the design names', () => {
    expect(PLUGIN_RATE_LIMITS).toEqual({ message: 30, promptContext: 120, conversation: 10, task: 60, model: 60, notification: 10, routine: 10, refresh: 30, badge: 600, storage: 1200 })
  })

  it('counts each plugin and bucket apart, and answers rate-limited past the limit', () => {
    let now = 0
    const limits = new PluginRateLimits(() => now)
    for (let index = 0; index < 10; index++) limits.take('a.one', 'notification')
    expect(() => limits.take('a.one', 'notification')).toThrow(expect.objectContaining({ code: 'rate-limited' }))
    expect(() => limits.take('a.two', 'notification')).not.toThrow()
    expect(() => limits.take('a.one', 'routine')).not.toThrow()
    now = HOUR + 1
    expect(() => limits.take('a.one', 'notification')).not.toThrow()
  })
})
