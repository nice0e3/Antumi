import { afterEach, describe, expect, it, vi } from 'vitest'
import { getCloseBehavior, setCloseBehavior, respondCloseConfirm, onCloseBehaviorChanged, onCloseConfirmRequest } from './desktop-bridge'

afterEach(() => vi.unstubAllGlobals())

describe('close behavior bridge', () => {
  it('degrades outside Electron and with an older preload', async () => {
    for (const antumi of [undefined, {}]) {
      vi.stubGlobal('window', { antumi })
      expect(await getCloseBehavior()).toEqual({ supported: false, behavior: 'ask' })
      expect(await setCloseBehavior('tray')).toEqual({ supported: false, behavior: 'ask' })
      await respondCloseConfirm({ action: 'cancel', remember: false })
      onCloseBehaviorChanged(vi.fn())()
      onCloseConfirmRequest(vi.fn())()
    }
  })
  it('validates state returned by main and handles unavailable IPC', async () => {
    const get = vi.fn<() => Promise<unknown>>()
    const set = vi.fn<(behavior: unknown) => Promise<unknown>>()
    vi.stubGlobal('window', { antumi: { getCloseBehavior: get, setCloseBehavior: set } })
    get.mockResolvedValue({ supported: true, behavior: 'ask' })
    expect(await getCloseBehavior()).toEqual({ supported: true, behavior: 'ask' })
    set.mockResolvedValue({ supported: true, behavior: 'quit' })
    expect(await setCloseBehavior('quit')).toEqual({ supported: true, behavior: 'quit' })
    expect(set).toHaveBeenCalledWith('quit')
    get.mockResolvedValue({ supported: true, behavior: 'bad' })
    set.mockResolvedValue(null)
    expect(await getCloseBehavior()).toEqual({ supported: false, behavior: 'ask' })
    expect(await setCloseBehavior('tray')).toEqual({ supported: false, behavior: 'ask' })
    get.mockRejectedValue(new Error('disconnected'))
    set.mockRejectedValue(new Error('disconnected'))
    expect(await getCloseBehavior()).toEqual({ supported: false, behavior: 'ask' })
    expect(await setCloseBehavior('tray')).toEqual({ supported: false, behavior: 'ask' })
  })
  it('forwards only valid confirmation responses and propagates IPC failure', async () => {
    const respond = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('window', { antumi: { respondCloseConfirm: respond } })
    await respondCloseConfirm({ action: 'tray', remember: true })
    expect(respond).toHaveBeenCalledWith({ action: 'tray', remember: true })
    // Reflect models an untyped caller without bypassing TypeScript with an assertion.
    await expect(Reflect.apply(respondCloseConfirm, undefined, [{ action: 'invalid', remember: true }])).rejects.toThrow()
    expect(respond).toHaveBeenCalledOnce()
    respond.mockRejectedValue(new Error('disconnected'))
    await expect(respondCloseConfirm({ action: 'cancel', remember: false })).rejects.toThrow('disconnected')
  })
  it('rejects invalid behavior before invoking IPC', async () => {
    const set = vi.fn()
    vi.stubGlobal('window', { antumi: { setCloseBehavior: set } })
    await expect(Reflect.apply(setCloseBehavior, undefined, ['invalid'])).rejects.toThrow()
    expect(set).not.toHaveBeenCalled()
  })
  it('filters change events and returns both unsubscribe functions', () => {
    const unsubscribeBehavior = vi.fn()
    const unsubscribeRequest = vi.fn()
    let changed: ((behavior: unknown) => void) | undefined
    let requested: (() => void) | undefined
    vi.stubGlobal('window', { antumi: {
      onCloseBehaviorChanged: (listener: (behavior: unknown) => void) => { changed = listener; return unsubscribeBehavior },
      onCloseConfirmRequest: (listener: () => void) => { requested = listener; return unsubscribeRequest }
    } })
    const behavior = vi.fn()
    const request = vi.fn()
    const stopBehavior = onCloseBehaviorChanged(behavior)
    const stopRequest = onCloseConfirmRequest(request)
    changed?.('invalid')
    changed?.('ask')
    requested?.()
    expect(behavior).toHaveBeenCalledExactlyOnceWith('ask')
    expect(request).toHaveBeenCalledOnce()
    stopBehavior()
    stopRequest()
    expect(unsubscribeBehavior).toHaveBeenCalledOnce()
    expect(unsubscribeRequest).toHaveBeenCalledOnce()
  })
})
