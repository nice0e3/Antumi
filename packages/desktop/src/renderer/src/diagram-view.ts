// Pure viewport geometry and interaction rules for DiagramViewer and inline diagram cards.
// Keeps readable-first initial zoom, fit-width top alignment, double-click cycling, arrow-key
// panning, and minimap projection completely deterministic and unit-testable.

import { clampPan, FITTED, fitScale, MAX_SCALE, MIN_SCALE, scaleOf, zoomBy, type ImageView, type Point, type Size } from './image-view'

export const DIAGRAM_STAGE_PADDING = 32
export const READABLE_FIT_THRESHOLD = 0.75
export const TALL_DIAGRAM_ASPECT_RATIO = 1.15
export const FIT_WIDTH_MAX_SCALE = 1.15
export const MINIMAP_OVERHANG_RATIO = 1.25
export const DIAGRAM_CLICK_DRAG_THRESHOLD_PX = 5

export type NormalizedRect = {
  left: number
  top: number
  width: number
  height: number
}

function topAlignedPan(natural: Size, stage: Size, scale: number): Point {
  const roomY = Math.max(0, (natural.height * scale - stage.height) / 2)
  return { x: 0, y: roomY }
}

// Moves the current view to an exact display scale, preserving `at` when zooming toward a pointer
// or centering horizontally with top-edge alignment when resetting a tall diagram from the toolbar.
export function zoomToScale(
  view: ImageView,
  natural: Size,
  stage: Size,
  targetScale: number,
  at?: Point
): ImageView {
  const fit = fitScale(natural, stage, view.turns)
  if (fit <= 0 || natural.width <= 0 || natural.height <= 0 || stage.width <= 0 || stage.height <= 0) {
    return FITTED
  }
  const clampedScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, targetScale))
  if (at) {
    const current = scaleOf(view, natural, stage)
    if (current <= 0) return FITTED
    return zoomBy(view, clampedScale / current, natural, stage, at)
  }
  const zoom = clampedScale / fit
  const next = { ...view, zoom }
  return { ...next, pan: clampPan(topAlignedPan(natural, stage, clampedScale), natural, stage, next) }
}

// Scales the diagram to fill the stage width cleanly (capped so small diagrams stay crisp) and
// aligns the top edge for tall vertical diagrams such as state or sequence charts.
export function fitWidthView(natural: Size, stage: Size): ImageView {
  if (natural.width <= 0 || natural.height <= 0 || stage.width <= 0 || stage.height <= 0) {
    return FITTED
  }
  const availableWidth = Math.max(1, stage.width - DIAGRAM_STAGE_PADDING)
  const targetScale = Math.min(FIT_WIDTH_MAX_SCALE, Math.max(MIN_SCALE, availableWidth / natural.width))
  return zoomToScale(FITTED, natural, stage, targetScale)
}

// Fits the diagram inside the stage when legible, or opens tall vertical diagrams at readable width
// aligned to the top so dense labels are immediately legible without hunting for the zoom controls.
export function initialDiagramView(natural: Size, stage: Size): ImageView {
  if (natural.width <= 0 || natural.height <= 0 || stage.width <= 0 || stage.height <= 0) {
    return FITTED
  }
  const fit = fitScale(natural, stage, 0)
  if (fit < READABLE_FIT_THRESHOLD && natural.height > natural.width * TALL_DIAGRAM_ASPECT_RATIO) {
    return fitWidthView(natural, stage)
  }
  return FITTED
}

// Double-clicking zooms toward the clicked point through readable stops: <95% -> 100% -> 150% -> fit.
export function nextDoubleClickView(
  view: ImageView,
  natural: Size,
  stage: Size,
  at: Point
): ImageView {
  const current = scaleOf(view, natural, stage)
  if (current < 0.95) {
    return zoomToScale(view, natural, stage, 1, at)
  }
  if (current < 1.25) {
    return zoomToScale(view, natural, stage, 1.5, at)
  }
  return FITTED
}

export function panByDelta(view: ImageView, delta: Point, natural: Size, stage: Size): ImageView {
  const pan = { x: view.pan.x + delta.x, y: view.pan.y + delta.y }
  return { ...view, pan: clampPan(pan, natural, stage, view) }
}

export function shouldShowMinimap(view: ImageView, natural: Size, stage: Size): boolean {
  if (natural.width <= 0 || natural.height <= 0 || stage.width <= 0 || stage.height <= 0) return false
  const scale = scaleOf(view, natural, stage)
  return (
    natural.width * scale > stage.width * MINIMAP_OVERHANG_RATIO ||
    natural.height * scale > stage.height * MINIMAP_OVERHANG_RATIO
  )
}

// Projects the visible stage window into normalized [0..1] coordinates of the full diagram.
export function minimapViewportRect(view: ImageView, natural: Size, stage: Size): NormalizedRect {
  const scale = scaleOf(view, natural, stage)
  const scaledW = natural.width * scale
  const scaledH = natural.height * scale
  if (scaledW <= 0 || scaledH <= 0 || stage.width <= 0 || stage.height <= 0) {
    return { left: 0, top: 0, width: 1, height: 1 }
  }
  const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v))
  const visLeft = clamp(scaledW / 2 - stage.width / 2 - view.pan.x, scaledW)
  const visRight = clamp(scaledW / 2 + stage.width / 2 - view.pan.x, scaledW)
  const visTop = clamp(scaledH / 2 - stage.height / 2 - view.pan.y, scaledH)
  const visBottom = clamp(scaledH / 2 + stage.height / 2 - view.pan.y, scaledH)
  return {
    left: visLeft / scaledW,
    top: visTop / scaledH,
    width: (visRight - visLeft) / scaledW,
    height: (visBottom - visTop) / scaledH
  }
}

// Centers the stage on a normalized [0..1] point clicked or dragged inside the minimap.
export function panToMinimapFraction(
  view: ImageView,
  natural: Size,
  stage: Size,
  fraction: Point
): ImageView {
  const scale = scaleOf(view, natural, stage)
  const scaledW = natural.width * scale
  const scaledH = natural.height * scale
  if (scaledW <= 0 || scaledH <= 0) return view
  const fx = Math.min(1, Math.max(0, fraction.x))
  const fy = Math.min(1, Math.max(0, fraction.y))
  const pan = { x: (0.5 - fx) * scaledW, y: (0.5 - fy) * scaledH }
  return { ...view, pan: clampPan(pan, natural, stage, view) }
}

// Distinguishes a deliberate click to zoom from dragging a scrollbar or selecting diagram label text.
export function isDiagramClickActivation(down: Point | null, up: Point, selectedText: string): boolean {
  if (selectedText.trim().length > 0) return false
  if (down && Math.hypot(up.x - down.x, up.y - down.y) >= DIAGRAM_CLICK_DRAG_THRESHOLD_PX) {
    return false
  }
  return true
}
