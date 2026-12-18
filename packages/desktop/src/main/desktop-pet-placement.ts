import type { DesktopPetGeometry, PetEdge, PetOverlayRequest, PetSavedPosition } from '../shared/desktop-pet'

export type Rect = { x: number; y: number; width: number; height: number }
export type PetDisplay = { id: number; bounds: Rect; workArea: Rect }
export type PetAnchor = { x: number; y: number; displayId: number }
export type PetLayout = { bounds: Rect; geometry: DesktopPetGeometry }
export const PET_PAD_X = 28
export const PET_PAD_TOP = 32
export const PET_PAD_BOTTOM = 16
export const EDGE_SNAP_THRESHOLD = 36
export const MINI_PEEK_RATIO = 0.56
export const OVERLAY_GAP = 10
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(Math.max(lo, hi), n))
const contains = (p: { x: number; y: number }, r: Rect) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height
const peek = (size: number) => Math.max(48, Math.round(size * MINI_PEEK_RATIO))

export function defaultPetAnchor(primary: PetDisplay, petSize: number): PetAnchor {
  const a = primary.workArea
  return { x: a.x + a.width - 24 - petSize / 2, y: a.y + a.height - 20 - petSize / 2, displayId: primary.id }
}

export function findDisplayForPoint(point: { x: number; y: number }, displays: readonly PetDisplay[], primary: PetDisplay): PetDisplay {
  const containing = displays.find((d) => contains(point, d.bounds))
  if (containing) return containing
  let nearest = primary
  let distance = Infinity
  for (const display of displays) {
    const r = display.bounds
    const d = (point.x - clamp(point.x, r.x, r.x + r.width)) ** 2 + (point.y - clamp(point.y, r.y, r.y + r.height)) ** 2
    if (d < distance) { nearest = display; distance = d }
  }
  return nearest
}

export function clampAnchorToWorkArea(anchor: { x: number; y: number }, a: Rect, petSize: number, miniEdge: PetEdge | null): { x: number; y: number } {
  const half = petSize / 2
  return {
    x: miniEdge === 'left' ? a.x + peek(petSize) - half : miniEdge === 'right' ? a.x + a.width - peek(petSize) + half : clamp(anchor.x, a.x + half + 4, a.x + a.width - half - 4),
    y: clamp(anchor.y, a.y + half + 4, a.y + a.height - half - 4)
  }
}

export function resolvePetAnchor(saved: PetSavedPosition | null, rememberPosition: boolean, displays: readonly PetDisplay[], primary: PetDisplay, petSize: number, miniEdge: PetEdge | null): PetAnchor {
  if (!rememberPosition || !saved) {
    const fallback = defaultPetAnchor(primary, petSize)
    return { ...clampAnchorToWorkArea(fallback, primary.workArea, petSize, miniEdge), displayId: fallback.displayId }
  }
  const display = displays.find((d) => d.id === saved.displayId) ?? displays.find((d) => contains(saved, d.workArea))
  const target = display ?? primary
  const point = display ? saved : { x: primary.workArea.x + saved.relX * primary.workArea.width, y: primary.workArea.y + saved.relY * primary.workArea.height }
  return { ...clampAnchorToWorkArea(point, target.workArea, petSize, miniEdge), displayId: target.id }
}

export function toSavedPosition(anchor: PetAnchor, workArea: Rect): PetSavedPosition {
  return { x: Math.round(anchor.x), y: Math.round(anchor.y), displayId: anchor.displayId,
    relX: clamp((anchor.x - workArea.x) / Math.max(1, workArea.width), 0, 1), relY: clamp((anchor.y - workArea.y) / Math.max(1, workArea.height), 0, 1) }
}

export function detectSnapEdge(
  anchor: PetAnchor,
  petSize: number,
  displays: readonly PetDisplay[],
  primary: PetDisplay,
  threshold = EDGE_SNAP_THRESHOLD,
  cursor?: { x: number; y: number }
): PetEdge | null {
  // Always match the same display that clampAnchor will clamp into, avoiding cross-display teleports at staggered edges.
  const d = findDisplayForPoint(anchor, displays, primary)
  const cursorOnDisplay = cursor !== undefined && contains(cursor, d.bounds) ? cursor : undefined
  const y = cursorOnDisplay?.y ?? anchor.y
  const seam = (edge: PetEdge) => displays.some((other) => other.id !== d.id && y >= other.bounds.y && y < other.bounds.y + other.bounds.height &&
    Math.abs(edge === 'left' ? other.bounds.x + other.bounds.width - d.bounds.x : other.bounds.x - d.bounds.x - d.bounds.width) <= 8)
  const leftHit = anchor.x - petSize / 2 <= d.workArea.x + threshold || (cursorOnDisplay !== undefined && cursorOnDisplay.x <= d.workArea.x + 16)
  const rightHit = anchor.x + petSize / 2 >= d.workArea.x + d.workArea.width - threshold || (cursorOnDisplay !== undefined && cursorOnDisplay.x >= d.workArea.x + d.workArea.width - 16)
  if (leftHit && !seam('left')) return 'left'
  if (rightHit && !seam('right')) return 'right'
  return null
}

export function computeDesktopPetLayout(params: { anchor: PetAnchor; petSize: number; overlay: PetOverlayRequest; miniEdge: PetEdge | null; displays: readonly PetDisplay[]; primary: PetDisplay }): PetLayout {
  const { anchor, petSize: size, overlay, miniEdge, displays, primary } = params
  const display = findDisplayForPoint(anchor, displays, primary)
  const a = display.workArea
  const expanded = Boolean(miniEdge && (overlay.peekExpanded || overlay.kind !== 'none'))
  const center = miniEdge ? clampAnchorToWorkArea(anchor, a, size, miniEdge) : anchor
  const x = expanded ? (miniEdge === 'left' ? a.x + 12 : a.x + a.width - size - 12) : center.x - size / 2
  const y = center.y - size / 2
  let left = Math.max(a.x, x - PET_PAD_X)
  let right = Math.min(a.x + a.width, x + size + PET_PAD_X)
  let top = Math.max(a.y, y - PET_PAD_TOP)
  let bottom = Math.min(a.y + a.height, y + size + PET_PAD_BOTTOM)
  let overlaySide: DesktopPetGeometry['overlaySide'] = 'top'
  let overlayAlign: DesktopPetGeometry['overlayAlign'] = miniEdge ?? 'center'
  if (miniEdge && !expanded) {
    left = miniEdge === 'left' ? a.x : a.x + a.width - peek(size) - 8
    right = miniEdge === 'left' ? a.x + peek(size) + 8 : a.x + a.width
  }
  if (overlay.kind !== 'none' && overlay.width > 0 && overlay.height > 0) {
    const above = y - OVERLAY_GAP - a.y
    const below = a.y + a.height - y - size - OVERLAY_GAP
    overlaySide = above >= overlay.height || above >= below ? 'top' : 'bottom'
    const width = Math.min(overlay.width, a.width)
    const height = Math.min(overlay.height, Math.max(0, overlaySide === 'top' ? above : below))
    let ox = x + size / 2 - width / 2
    if (miniEdge) { overlayAlign = miniEdge; ox = miniEdge === 'left' ? x : x + size - width }
    else if (ox < a.x) { overlayAlign = 'left'; ox = x }
    else if (ox + width > a.x + a.width) { overlayAlign = 'right'; ox = x + size - width }
    ox = clamp(ox, a.x, a.x + a.width - width)
    const oy = overlaySide === 'top' ? y - OVERLAY_GAP - height : y + size + OVERLAY_GAP
    left = Math.min(left, ox); right = Math.max(right, ox + width)
    top = Math.min(top, oy); bottom = Math.max(bottom, oy + height)
  }
  const width = Math.max(48, Math.round(right - left))
  const height = Math.max(48, Math.round(bottom - top))
  const bx = clamp(Math.round(left), a.x, a.x + Math.max(0, a.width - width))
  const by = clamp(Math.round(top), a.y, a.y + Math.max(0, a.height - height))
  const bounds = { x: bx, y: by, width, height }
  return { bounds, geometry: { windowWidth: bounds.width, windowHeight: bounds.height,
    petLeft: Math.round(x - bounds.x), petTop: Math.round(y - bounds.y), petSize: size, overlaySide, overlayAlign,
    miniEdge, peekExpanded: expanded, displayId: display.id, position: toSavedPosition({ ...center, displayId: display.id }, a) } }
}
