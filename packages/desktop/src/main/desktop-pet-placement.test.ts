import { describe, expect, it } from 'vitest'
import { DesktopPetGeometry, type PetEdge, type PetOverlayRequest } from '../shared/desktop-pet'
import { clampAnchorToWorkArea, computeDesktopPetLayout, defaultPetAnchor, detectSnapEdge, findDisplayForPoint, resolvePetAnchor, toSavedPosition, type PetDisplay } from './desktop-pet-placement'

const primary: PetDisplay = { id: 1, bounds: { x: 0, y: 0, width: 1200, height: 900 }, workArea: { x: 0, y: 24, width: 1200, height: 836 } }
const left: PetDisplay = { id: 2, bounds: { x: -1600, y: -100, width: 1600, height: 1000 }, workArea: { x: -1600, y: -100, width: 1600, height: 960 } }
const displays = [primary, left]
const none: PetOverlayRequest = { kind: 'none', width: 0, height: 0 }
const overlay: PetOverlayRequest = { kind: 'hud', width: 360, height: 240 }
const layout = (x: number, y: number, request = none, miniEdge: PetEdge | null = null) => computeDesktopPetLayout({ anchor: { x, y, displayId: 1 }, petSize: 80, overlay: request, miniEdge, displays, primary })

describe('desktop pet placement', () => {
  it('defaults to the primary bottom right and clamps full bodies', () => {
    expect(defaultPetAnchor(primary, 80)).toEqual({ x: 1136, y: 800, displayId: 1 })
    expect(clampAnchorToWorkArea({ x: -10, y: 9999 }, primary.workArea, 80, null)).toEqual({ x: 44, y: 816 })
    expect(clampAnchorToWorkArea({ x: -9999, y: -9999 }, left.workArea, 80, null)).toEqual({ x: -1556, y: -56 })
  })
  it('finds negative-coordinate monitors and the nearest outside all displays', () => {
    expect(findDisplayForPoint({ x: -10, y: 20 }, displays, primary)).toBe(left)
    expect(findDisplayForPoint({ x: -2000, y: 20 }, displays, primary)).toBe(left)
    expect(findDisplayForPoint({ x: 0, y: 0 }, [], primary)).toBe(primary)
  })
  it('resolves saved positions by id, containment, then normalized unplugged fallback', () => {
    const saved = { x: -500, y: 200, displayId: 2, relX: 0.25, relY: 0.5 }
    expect(resolvePetAnchor(saved, true, displays, primary, 80, null)).toMatchObject({ x: -500, y: 200, displayId: 2 })
    expect(resolvePetAnchor({ ...saved, displayId: 8 }, true, displays, primary, 80, null).displayId).toBe(2)
    expect(resolvePetAnchor(saved, true, [primary], primary, 80, null)).toEqual({ x: 300, y: 442, displayId: 1 })
    expect(resolvePetAnchor(saved, false, displays, primary, 80, null)).toEqual(defaultPetAnchor(primary, 80))
    expect(resolvePetAnchor(null, true, displays, primary, 80, 'left').x).toBe(8)
    expect(toSavedPosition({ x: -2000.2, y: 1000.1, displayId: 2 }, left.workArea)).toEqual({ x: -2000, y: 1000, displayId: 2, relX: 0, relY: 1 })
  })
  it('snaps only outer edges, excluding internal seams on either monitor', () => {
    expect(detectSnapEdge({ x: 44, y: 400, displayId: 1 }, 80, displays, primary)).toBeNull()
    expect(detectSnapEdge({ x: -44, y: 400, displayId: 2 }, 80, displays, primary)).toBeNull()
    expect(detectSnapEdge({ x: -1556, y: 400, displayId: 2 }, 80, displays, primary)).toBe('left')
    expect(detectSnapEdge({ x: 1156, y: 400, displayId: 1 }, 80, displays, primary)).toBe('right')
    // Pushing firmly past the outer edge or touching the edge with the cursor must still snap.
    expect(detectSnapEdge({ x: 1240, y: 400, displayId: 1 }, 80, displays, primary, undefined, { x: 1199, y: 400 })).toBe('right')
    expect(detectSnapEdge({ x: -1640, y: 400, displayId: 2 }, 80, displays, primary, undefined, { x: -1599, y: 400 })).toBe('left')
    expect(detectSnapEdge({ x: 1090, y: 400, displayId: 1 }, 80, displays, primary, undefined, { x: 1195, y: 400 })).toBe('right')
    const upper = { ...left, bounds: { ...left.bounds, y: -1000, height: 900 } }
    expect(detectSnapEdge({ x: 44, y: 400, displayId: 1 }, 80, [primary, upper], primary)).toBe('left')
    expect(detectSnapEdge({ x: 1000, y: 400, displayId: 1 }, 80, displays, primary)).toBeNull()
    // Cursor peeking into an adjacent staggered display's outer edge must not falsely snap an anchor on primary.
    const staggered: PetDisplay = { id: 3, bounds: { x: 400, y: -800, width: 1200, height: 800 }, workArea: { x: 400, y: -800, width: 1200, height: 800 } }
    expect(detectSnapEdge({ x: 420, y: 20, displayId: 1 }, 80, [primary, staggered], primary, undefined, { x: 405, y: -5 })).toBeNull()
  })
  it('flips overlays below near the top and aligns inward at screen edges', () => {
    expect(layout(600, 100, overlay).geometry.overlaySide).toBe('bottom')
    expect(layout(600, 700, overlay).geometry.overlaySide).toBe('top')
    expect(layout(44, 400, overlay).geometry.overlayAlign).toBe('left')
    expect(layout(1156, 400, overlay).geometry.overlayAlign).toBe('right')
    expect(layout(600, 400, overlay).geometry.overlayAlign).toBe('center')
  })
  it.each([[44, 68], [1156, 816], [600, 400], [-500, 200]])('keeps the pet fixed through overlay open, resize and close at %s,%s', (x, y) => {
    for (const request of [none, overlay, { ...overlay, width: 1100, height: 1100 }, none]) {
      const result = layout(x, y, request)
      expect(result.bounds.x + result.geometry.petLeft).toBe(x - 40)
      expect(result.bounds.y + result.geometry.petTop).toBe(y - 40)
      expect(DesktopPetGeometry.safeParse(result.geometry).success).toBe(true)
      for (const value of Object.values(result.bounds)) expect(Number.isInteger(value)).toBe(true)
      const a = (x < 0 ? left : primary).workArea
      expect(result.bounds.x).toBeGreaterThanOrEqual(a.x)
      expect(result.bounds.x + result.bounds.width).toBeLessThanOrEqual(a.x + a.width)
      expect(result.bounds.y).toBeGreaterThanOrEqual(a.y)
      expect(result.bounds.y + result.bounds.height).toBeLessThanOrEqual(a.y + a.height)
    }
  })
  it.each(['left', 'right'] as const)('tucks against %s and expands inward', (edge) => {
    const tucked = layout(edge === 'left' ? 8 : 1192, 400, none, edge)
    expect(tucked.bounds.width).toBe(56)
    if (edge === 'left') { expect(tucked.bounds.x).toBe(0); expect(tucked.geometry.petLeft).toBeLessThan(0) }
    else { expect(tucked.bounds.x + tucked.bounds.width).toBe(1200); expect(tucked.geometry.petLeft + 80).toBeGreaterThan(tucked.bounds.width) }
    for (const request of [{ ...none, peekExpanded: true }, overlay]) {
      const expanded = layout(edge === 'left' ? 8 : 1192, 400, request, edge)
      expect(expanded.geometry.peekExpanded).toBe(true)
      expect(expanded.geometry.overlayAlign).toBe(edge)
      const petX = expanded.bounds.x + expanded.geometry.petLeft
      expect(petX).toBe(edge === 'left' ? 12 : 1108)
      expect(expanded.bounds.width).toBeGreaterThan(tucked.bounds.width)
    }
  })
})
