import { afterEach, describe, expect, it, vi } from 'vitest'
import { watchedBackendEndpoint } from './desktop-bridge'
import { startWatchedNotifications } from './watched-notifications'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const endpoint = { port: 4100, token: 't'.repeat(32), pid: 42, protocolVersion: 1 }

describe('the watched backend endpoint', () => {
  it('reads nothing to watch as final, and an unreachable one as worth asking again', async () => {
    vi.stubGlobal('window', {})
    expect(await watchedBackendEndpoint()).toBe('none')
    const ask = vi.fn<() => Promise<unknown>>()
    vi.stubGlobal('window', { antumi: { watchedBackendEndpoint: ask } })
    ask.mockResolvedValue({ watching: false })
    expect(await watchedBackendEndpoint()).toBe('none')
    ask.mockResolvedValue(null)
    expect(await watchedBackendEndpoint()).toBeNull()
    ask.mockRejectedValue(new Error('gone'))
    expect(await watchedBackendEndpoint()).toBeNull()
    ask.mockResolvedValue({ location: { kind: 'local' }, endpoint })
    expect(await watchedBackendEndpoint()).toEqual({ location: { kind: 'local' }, endpoint })
  })
})

describe('the watched backend loop', () => {
  it('asks once and stops when the start left nothing behind', async () => {
    vi.useFakeTimers()
    const ask = vi.fn(async () => ({ watching: false }))
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      antumi: { notify: vi.fn(), setBadge: vi.fn(), onNotificationClick: vi.fn(), backendLocation: vi.fn(async () => null), watchedBackendEndpoint: ask }
    })
    startWatchedNotifications()
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('keeps asking, further apart, while the backend left behind cannot be reached', async () => {
    vi.useFakeTimers()
    const ask = vi.fn(async () => null)
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      antumi: { notify: vi.fn(), setBadge: vi.fn(), onNotificationClick: vi.fn(), backendLocation: vi.fn(async () => null), watchedBackendEndpoint: ask }
    })
    startWatchedNotifications()
    // 10 s, 20 s, 40 s: three retries after the first ask within 70 s, and no fourth before 150 s.
    await vi.advanceTimersByTimeAsync(70_000)
    expect(ask).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(79_000)
    expect(ask).toHaveBeenCalledTimes(4)
  })
})
