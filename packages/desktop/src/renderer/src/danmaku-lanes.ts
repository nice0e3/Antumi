import { DANMAKU_SKINS, type DanmakuItemSkin, type DanmakuSkinMode } from './danmaku-preferences'
import type { Rect } from './pet-path'

export type SafeBounds = {
  left: number
  top: number
  width: number
  height: number
  // True when a native browser view sits immediately to the right, so the right edge feathers cleanly.
  clippedRight: boolean
}

export type LaneReservation = {
  clearAt: number
  exitAt: number
}

const TOP_INSET = 18
const SIDE_MARGIN = 12
const HORIZONTAL_GAP = 32
const MIN_STAGE_WIDTH = 280
const MIN_STAGE_HEIGHT = 40

// Computes the window rectangle where danmaku may glide without colliding with the native
// WebContentsView (.browser-stage), which sits above DOM elements in Electron.
export function computeSafeBounds(viewport: { width: number; height: number }, browserRects: readonly Rect[]): SafeBounds {
  let left = 0
  let top = 0
  let right = viewport.width
  let bottom = viewport.height
  let clippedRight = false

  for (const box of browserRects) {
    const bw = box.right - box.left
    const bh = box.bottom - box.top
    if (bw <= 0 || bh <= 0) continue

    // Native browser docked on the right side (the standard Antumi utility dock layout).
    const rightSpace = box.left
    const topSpace = box.top
    if (box.left >= viewport.width * 0.25 && rightSpace >= MIN_STAGE_WIDTH) {
      if (box.left < right) {
        right = box.left
        clippedRight = true
      }
    } else if (box.right <= viewport.width * 0.75 && viewport.width - box.right >= MIN_STAGE_WIDTH) {
      left = Math.max(left, box.right)
    } else if (topSpace >= 80) {
      bottom = Math.min(bottom, box.top)
    }
  }

  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
    clippedRight
  }
}

export function laneCountFor(stageHeight: number, areaPercent: number, fontSize: number, sizeScale = 1): { count: number; laneHeight: number; usableHeight: number } {
  const clampedArea = Math.min(90, Math.max(20, areaPercent))
  const effectiveFont = Math.round(fontSize * Math.max(0.85, sizeScale))
  const laneHeight = Math.max(36, Math.round(effectiveFont * 1.45 + 18))
  const usableHeight = Math.max(MIN_STAGE_HEIGHT, Math.floor((stageHeight * clampedArea) / 100) - TOP_INSET)
  const count = Math.max(1, Math.floor(usableHeight / laneHeight))
  return { count, laneHeight, usableHeight }
}

// Collision-free lane allocator: prevents overlap at spawn and guarantees a faster item never
// overtakes a slower item in the same lane before the leader leaves the left edge.
export class DanmakuLaneAllocator {
  private readonly lanes = new Map<number, LaneReservation>()

  reset(): void {
    this.lanes.clear()
  }

  allocate(params: {
    stageWidth: number
    stageHeight: number
    areaPercent: number
    fontSize: number
    sizeScale?: number
    itemWidth: number
    durationMs: number
    now: number
  }): { lane: number; y: number } | null {
    const { stageWidth, stageHeight, areaPercent, fontSize, sizeScale = 1, itemWidth, durationMs, now } = params
    if (stageWidth < MIN_STAGE_WIDTH || durationMs <= 0) return null

    const { count, laneHeight } = laneCountFor(stageHeight, areaPercent, fontSize, sizeScale)
    const speed = (stageWidth + itemWidth + SIDE_MARGIN * 2) / durationMs
    const enterTime = (itemWidth + HORIZONTAL_GAP) / speed
    const travelToLeftEdge = stageWidth / speed

    // Drop stale lane slots if the user narrowed the vertical display zone.
    for (const index of this.lanes.keys()) {
      if (index >= count) this.lanes.delete(index)
    }

    for (let i = 0; i < count; i++) {
      const prev = this.lanes.get(i)
      const tailCleared = !prev || prev.clearAt <= now
      const willNotOvertake = !prev || prev.exitAt <= now + travelToLeftEdge
      if (tailCleared && willNotOvertake) {
        this.lanes.set(i, { clearAt: now + enterTime, exitAt: now + durationMs })
        return { lane: i, y: TOP_INSET + i * laneHeight }
      }
    }
    return null
  }
}

export function pickDanmakuSkin(mode: DanmakuSkinMode, lastSkin: DanmakuItemSkin | null, random = Math.random): DanmakuItemSkin {
  if (mode !== 'mixed') return mode
  const candidates = lastSkin ? DANMAKU_SKINS.filter((skin) => skin !== lastSkin) : [...DANMAKU_SKINS]
  const index = Math.floor(random() * candidates.length)
  return candidates[index] ?? DANMAKU_SKINS[0]
}
