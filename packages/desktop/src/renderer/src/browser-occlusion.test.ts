import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Bridge = {
  browserSnapshot: ReturnType<typeof vi.fn<() => Promise<{ tabId: string; image: string } | null>>>
  setBrowserOccluded: ReturnType<typeof vi.fn<(occluded: boolean) => Promise<void>>>
}

let bridge: Bridge

vi.mock('./desktop-bridge', () => ({
  browserSnapshot: () => bridge.browserSnapshot(),
  setBrowserOccluded: (occluded: boolean) => bridge.setBrowserOccluded(occluded)
}))

const picture = (tabId: string, image: string) => ({ tabId, image })

async function loadModule() {
  vi.resetModules()
  return import('./browser-occlusion')
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('browser occlusion', () => {
  beforeEach(() => {
    bridge = {
      browserSnapshot: vi.fn(async () => picture('tab', 'data:image/jpeg;base64,AAAA')),
      setBrowserOccluded: vi.fn(async () => {})
    }
    // requestAnimationFrame fires immediately, so the two frames resolve on the next microtask.
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { cb(); return 0 })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('takes the still, paints it, then takes the native view down', async () => {
    const mod = await loadModule()
    const release = mod.holdBrowserCover()
    await flushMicrotasks()
    // The picture went in before the view was taken down, and the bridge saw the order it was taken.
    expect(mod.useBrowserOcclusion.getState().backdrop).toEqual(picture('tab', 'data:image/jpeg;base64,AAAA'))
    expect(bridge.browserSnapshot).toHaveBeenCalledOnce()
    expect(bridge.setBrowserOccluded).toHaveBeenCalledWith(true)
    release()
    await flushMicrotasks()
    expect(bridge.setBrowserOccluded).toHaveBeenCalledWith(false)
    expect(mod.useBrowserOcclusion.getState().backdrop).toBeNull()
  })

  it('waits for the still to decode before painting it', async () => {
    let decoded = () => {}
    vi.stubGlobal('Image', class { src = ''; decode() { return new Promise<void>((resolve) => { decoded = resolve }) } })
    const mod = await loadModule()
    mod.holdBrowserCover()
    await flushMicrotasks()
    expect(mod.useBrowserOcclusion.getState().backdrop).toBeNull()
    expect(bridge.setBrowserOccluded).not.toHaveBeenCalled()
    decoded()
    await flushMicrotasks()
    expect(mod.useBrowserOcclusion.getState().backdrop).toEqual(picture('tab', 'data:image/jpeg;base64,AAAA'))
    expect(bridge.setBrowserOccluded).toHaveBeenCalledWith(true)
  })

  it('takes the view down without a picture when the snapshot comes back empty', async () => {
    bridge.browserSnapshot.mockResolvedValue(null)
    const mod = await loadModule()
    const release = mod.holdBrowserCover()
    await flushMicrotasks()
    expect(bridge.setBrowserOccluded).toHaveBeenCalledWith(true)
    expect(mod.useBrowserOcclusion.getState().backdrop).toBeNull()
    release()
    await flushMicrotasks()
    expect(bridge.setBrowserOccluded).toHaveBeenCalledWith(false)
    expect(mod.useBrowserOcclusion.getState().backdrop).toBeNull()
  })

  it('takes the view back up when the cover is let go while the snapshot is still in flight', async () => {
    let settle: ((value: { tabId: string; image: string } | null) => void) | undefined
    bridge.browserSnapshot.mockImplementation(() => new Promise((resolve) => { settle = resolve }))
    const mod = await loadModule()
    const release = mod.holdBrowserCover()
    await flushMicrotasks()
    // The snapshot is still on the wire, so the view has not gone down yet.
    expect(bridge.setBrowserOccluded).not.toHaveBeenCalled()
    release()
    await flushMicrotasks()
    expect(bridge.setBrowserOccluded).toHaveBeenCalledWith(false)
    settle?.(picture('tab', 'data:image/jpeg;base64,AAAA'))
    await flushMicrotasks()
    // The cover fell to zero while the snapshot was in flight, so the view was never taken down and is put back.
    expect(bridge.setBrowserOccluded).not.toHaveBeenCalledWith(true)
    expect(mod.useBrowserOcclusion.getState().backdrop).toBeNull()
  })

  it('keeps the still until the native view is back, then clears it', async () => {
    let settle: ((value: void) => void) | undefined
    bridge.setBrowserOccluded.mockImplementation(() => new Promise((resolve) => { settle = resolve }))
    const mod = await loadModule()
    const release = mod.holdBrowserCover()
    await flushMicrotasks()
    // The view is being taken down; the picture stays up until setBrowserOccluded(false) resolves.
    expect(mod.useBrowserOcclusion.getState().backdrop).toEqual(picture('tab', 'data:image/jpeg;base64,AAAA'))
    expect(bridge.setBrowserOccluded).toHaveBeenCalledWith(true)
    release()
    await flushMicrotasks()
    expect(bridge.setBrowserOccluded).toHaveBeenCalledWith(false)
    expect(mod.useBrowserOcclusion.getState().backdrop).toEqual(picture('tab', 'data:image/jpeg;base64,AAAA'))
    settle?.(undefined)
    await flushMicrotasks()
    expect(mod.useBrowserOcclusion.getState().backdrop).toBeNull()
  })

  it('takes one still for a cover that is already up, and only clears it on the last release', async () => {
    const mod = await loadModule()
    const first = mod.holdBrowserCover()
    await flushMicrotasks()
    expect(mod.useBrowserOcclusion.getState().backdrop).toEqual(picture('tab', 'data:image/jpeg;base64,AAAA'))
    expect(bridge.browserSnapshot).toHaveBeenCalledOnce()
    expect(mod.useBrowserOcclusion.getState().covering).toBe(1)
    // A second cover is already on, so no second picture; only the count rises.
    const second = mod.holdBrowserCover()
    await flushMicrotasks()
    expect(bridge.browserSnapshot).toHaveBeenCalledOnce()
    expect(mod.useBrowserOcclusion.getState().covering).toBe(2)
    first()
    await flushMicrotasks()
    // Still covered by the second, so the view stays down and the picture stays up.
    expect(bridge.setBrowserOccluded).not.toHaveBeenCalledWith(false)
    expect(mod.useBrowserOcclusion.getState().backdrop).toEqual(picture('tab', 'data:image/jpeg;base64,AAAA'))
    second()
    await flushMicrotasks()
    expect(bridge.setBrowserOccluded).toHaveBeenCalledWith(false)
    expect(mod.useBrowserOcclusion.getState().backdrop).toBeNull()
  })

  it('takes a new still when the cover is let go and another raised, a picture replaces it', async () => {
    const mod = await loadModule()
    const first = mod.holdBrowserCover()
    await flushMicrotasks()
    first()
    await flushMicrotasks()
    expect(mod.useBrowserOcclusion.getState().backdrop).toBeNull()
    // A new cover, with a different tab, takes a new picture.
    bridge.browserSnapshot.mockResolvedValue(picture('other', 'data:image/jpeg;base64,BBBB'))
    mod.holdBrowserCover()
    await flushMicrotasks()
    expect(mod.useBrowserOcclusion.getState().backdrop).toEqual(picture('other', 'data:image/jpeg;base64,BBBB'))
    expect(bridge.setBrowserOccluded).toHaveBeenCalledWith(true)
  })
})