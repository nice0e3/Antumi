import { describe, expect, it } from 'vitest'
import { FITTED, scaleOf } from './image-view'
import {
  fitWidthView,
  initialDiagramView,
  isDiagramClickActivation,
  minimapViewportRect,
  nextDoubleClickView,
  panByDelta,
  panToMinimapFraction,
  shouldShowMinimap,
  zoomToScale
} from './diagram-view'

describe('diagram-view pure viewport math', () => {
  const stage = { width: 1200, height: 700 }

  it('opens small/medium diagrams fitted and tall dense diagrams at fit-width aligned to top', () => {
    const small = { width: 640, height: 360 }
    expect(initialDiagramView(small, stage)).toEqual(FITTED)

    // Tall vertical state diagram: fitScale would be 700/1600 = 0.4375 (< 0.75).
    const tall = { width: 960, height: 1600 }
    const init = initialDiagramView(tall, stage)
    const scale = scaleOf(init, tall, stage)
    expect(scale).toBeCloseTo(1.15, 2)
    // Top edge of the scaled diagram should align with the top of the stage (minimap top = 0).
    const rect = minimapViewportRect(init, tall, stage)
    expect(rect.top).toBeCloseTo(0, 4)
    expect(rect.height).toBeLessThan(0.5)
  })

  it('cycles double-click reliably from <95% -> 100% -> 150% -> fit without snapping back prematurely', () => {
    const wide = { width: 2400, height: 400 }
    const center = { x: 0, y: 0 }
    // Initially fitScale = 0.5 (< 0.95); even after wheel zooming slightly to 0.75, double-click goes to 1.0 (not back to fit!).
    const partiallyZoomed = zoomToScale(FITTED, wide, stage, 0.75, center)
    const atOne = nextDoubleClickView(partiallyZoomed, wide, stage, center)
    expect(scaleOf(atOne, wide, stage)).toBeCloseTo(1, 2)

    const atOneFive = nextDoubleClickView(atOne, wide, stage, center)
    expect(scaleOf(atOneFive, wide, stage)).toBeCloseTo(1.5, 2)

    const backToFit = nextDoubleClickView(atOneFive, wide, stage, center)
    expect(backToFit).toEqual(FITTED)
  })

  it('supports keyboard panning and minimap projection / click-to-jump', () => {
    const tall = { width: 1000, height: 2000 }
    const view = fitWidthView(tall, stage)
    expect(shouldShowMinimap(view, tall, stage)).toBe(true)
    expect(shouldShowMinimap(FITTED, { width: 600, height: 400 }, stage)).toBe(false)

    // Panning down moves viewport downward (negative pan.y).
    const panned = panByDelta(view, { x: 0, y: -200 }, tall, stage)
    const rectAfterPan = minimapViewportRect(panned, tall, stage)
    expect(rectAfterPan.top).toBeGreaterThan(0.05)

    // Jumping to bottom of minimap brings viewport to bottom edge.
    const bottom = panToMinimapFraction(view, tall, stage, { x: 0.5, y: 1 })
    const bottomRect = minimapViewportRect(bottom, tall, stage)
    expect(bottomRect.top + bottomRect.height).toBeCloseTo(1, 4)
  })

  it('blocks click-to-zoom when user dragged or selected label text', () => {
    expect(isDiagramClickActivation({ x: 10, y: 10 }, { x: 12, y: 12 }, '')).toBe(true)
    expect(isDiagramClickActivation({ x: 10, y: 10 }, { x: 30, y: 10 }, '')).toBe(false)
    expect(isDiagramClickActivation({ x: 10, y: 10 }, { x: 10, y: 10 }, 'runQuietBatch()')).toBe(false)
  })
})
