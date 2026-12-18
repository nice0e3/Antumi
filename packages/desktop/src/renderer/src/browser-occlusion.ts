import { useEffect } from 'react'
import { create } from 'zustand'
import { browserSnapshot, setBrowserOccluded } from './desktop-bridge'

// While a dialog, menu or the settings page is up, the native view is taken down so the menu can be
// seen; counted, as several may be. The picture keeps the page visible behind the menu instead of a
// blank stage: main takes a still of the tab, the renderer paints it under the view, and takes it back
// once the native view returns.
type Backdrop = { tabId: string; image: string }

export const useBrowserOcclusion = create<{ covering: number; backdrop: Backdrop | null }>()(() => ({ covering: 0, backdrop: null }))

export function useBrowserBackdrop(tabId: string | null): string | null {
  return useBrowserOcclusion((state) => (tabId !== null && state.backdrop?.tabId === tabId ? state.backdrop.image : null))
}

// One still is taken per covering, whichever caller raised it first; a new cover replaces it when a
// tab changes under it. The count only drives the transition, so a nested dialog does not take a
// second picture while one is already up.
let token = 0

function cover(delta: number): void {
  const was = useBrowserOcclusion.getState().covering > 0
  const next = Math.max(0, useBrowserOcclusion.getState().covering + delta)
  useBrowserOcclusion.setState({ covering: next })
  if (!was && next > 0) void occlude()
  else if (was && next === 0) unocclude()
}

// For anything that draws over the workspace: the view is down while it is mounted and active.
export function useOccludesBrowser(active = true): void {
  useEffect(() => {
    if (!active) return
    return holdBrowserCover()
  }, [active])
}

// Holds the cover for as long as it is kept, releasing it when the caller lets go. DOM-free, so a
// test can drive it without mounting anything.
export function holdBrowserCover(): () => void {
  cover(1)
  return () => cover(-1)
}

// Takes a still of the tab, paints it under the native view, then takes the view down. Gives up when
// the count falls back to zero while it is waiting, and puts the view straight back if the cover was
// released before main could take it down.
async function occlude(): Promise<void> {
  const mine = ++token
  const shot = await browserSnapshot().catch(() => null)
  if (mine !== token || useBrowserOcclusion.getState().covering === 0) return
  if (shot) {
    // Decoded first, so the frames waited on below paint the picture rather than an empty box.
    if (typeof Image === 'function') {
      const image = new Image()
      image.src = shot.image
      await image.decode().catch(() => {})
      if (mine !== token || useBrowserOcclusion.getState().covering === 0) return
    }
    useBrowserOcclusion.setState({ backdrop: shot })
    // Two frames so the picture is painted before the native view comes down.
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    if (mine !== token || useBrowserOcclusion.getState().covering === 0) return
  }
  await setBrowserOccluded(true)
  // Closed while main was taking the view down: put it back at once.
  if (useBrowserOcclusion.getState().covering === 0) await setBrowserOccluded(false)
}

// Keeps the still picture until the native view is back over it, then takes it down.
function unocclude(): void {
  const mine = ++token
  void setBrowserOccluded(false).then(() => {
    if (mine === token && useBrowserOcclusion.getState().covering === 0) useBrowserOcclusion.setState({ backdrop: null })
  })
}
