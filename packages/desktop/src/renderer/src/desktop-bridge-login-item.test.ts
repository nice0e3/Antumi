import { afterEach, describe, expect, it, vi } from 'vitest'
import { canManageLoginItem, getLoginItem, setLoginItem } from './desktop-bridge'

afterEach(() => vi.unstubAllGlobals())

describe('login item bridge', () => {
  it('degrades outside Electron and with an older preload', async () => {
    for (const antumi of [undefined, {}]) {
      vi.stubGlobal('window', { antumi })
      expect(canManageLoginItem()).toBe(false)
      expect(await getLoginItem()).toEqual({ supported: false, enabled: false })
      expect(await setLoginItem(true)).toEqual({ supported: false, enabled: false })
    }
  })
  it.each([['darwin', true], ['win32', true], ['linux', false]])('offers it on %s: %s', (platform, offered) => {
    const noop = vi.fn()
    vi.stubGlobal('window', { antumi: { platform, getLoginItem: noop, setLoginItem: noop } })
    expect(canManageLoginItem()).toBe(offered)
  })
  it('validates what main returns and handles unavailable IPC', async () => {
    const get = vi.fn<() => Promise<unknown>>()
    const set = vi.fn<(enabled: boolean) => Promise<unknown>>()
    vi.stubGlobal('window', { antumi: { getLoginItem: get, setLoginItem: set } })
    get.mockResolvedValue({ supported: true, enabled: true })
    expect(await getLoginItem()).toEqual({ supported: true, enabled: true })
    set.mockResolvedValue({ supported: true, enabled: false })
    expect(await setLoginItem(false)).toEqual({ supported: true, enabled: false })
    expect(set).toHaveBeenCalledWith(false)
    get.mockResolvedValue({ supported: true })
    set.mockResolvedValue(undefined)
    expect(await getLoginItem()).toEqual({ supported: false, enabled: false })
    expect(await setLoginItem(true)).toEqual({ supported: false, enabled: false })
    get.mockRejectedValue(new Error('disconnected'))
    set.mockRejectedValue(new Error('disconnected'))
    expect(await getLoginItem()).toEqual({ supported: false, enabled: false })
    expect(await setLoginItem(true)).toEqual({ supported: false, enabled: false })
  })
})
