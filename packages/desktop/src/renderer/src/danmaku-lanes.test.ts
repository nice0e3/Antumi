import { describe, expect, it } from 'vitest'
import { computeSafeBounds, DanmakuLaneAllocator, laneCountFor, pickDanmakuSkin } from './danmaku-lanes'

describe('computeSafeBounds', () => {
  it('clips the right edge to avoid a docked native browser view', () => {
    const bounds = computeSafeBounds(
      { width: 1280, height: 800 },
      [{ left: 840, top: 40, right: 1280, bottom: 780 }]
    )
    expect(bounds).toEqual({ left: 0, top: 0, width: 840, height: 800, clippedRight: true })
  })

  it('keeps full viewport when no browser view is open', () => {
    const bounds = computeSafeBounds({ width: 1280, height: 800 }, [])
    expect(bounds).toEqual({ left: 0, top: 0, width: 1280, height: 800, clippedRight: false })
  })
})

describe('DanmakuLaneAllocator', () => {
  it('respects top-third area and assigns distinct lanes without overlap', () => {
    const allocator = new DanmakuLaneAllocator()
    const { count } = laneCountFor(600, 33, 14)
    expect(count).toBeGreaterThanOrEqual(4)

    const first = allocator.allocate({
      stageWidth: 960, stageHeight: 600, areaPercent: 33, fontSize: 14,
      itemWidth: 220, durationMs: 9000, now: 1000
    })
    const second = allocator.allocate({
      stageWidth: 960, stageHeight: 600, areaPercent: 33, fontSize: 14,
      itemWidth: 220, durationMs: 9000, now: 1200
    })
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect(first?.lane).toBe(0)
    expect(second?.lane).toBe(1)
  })

  it('prevents a faster item from overtaking a slower item in the same lane', () => {
    const allocator = new DanmakuLaneAllocator()
    // Single lane by constraining area to 20% of a short stage.
    const slow = allocator.allocate({
      stageWidth: 600, stageHeight: 200, areaPercent: 20, fontSize: 14,
      itemWidth: 120, durationMs: 12_000, now: 0
    })
    expect(slow?.lane).toBe(0)

    // Tail cleared at ~3000ms, but a much faster item (4000ms) would collide before left edge.
    const fastCollision = allocator.allocate({
      stageWidth: 600, stageHeight: 200, areaPercent: 20, fontSize: 14,
      itemWidth: 120, durationMs: 4_000, now: 3_500
    })
    expect(fastCollision).toBeNull()

    // Once leader is nearly out, the faster item safely fits.
    const safeLater = allocator.allocate({
      stageWidth: 600, stageHeight: 200, areaPercent: 20, fontSize: 14,
      itemWidth: 120, durationMs: 4_000, now: 9_500
    })
    expect(safeLater?.lane).toBe(0)
  })
})

describe('pickDanmakuSkin', () => {
  it('returns the exact skin when locked and never repeats consecutively in mixed mode', () => {
    expect(pickDanmakuSkin('neon', 'neon')).toBe('neon')
    let last = pickDanmakuSkin('mixed', null, () => 0.1)
    for (let i = 0; i < 12; i++) {
      const next = pickDanmakuSkin('mixed', last, () => (i * 0.27) % 1)
      expect(next).not.toBe(last)
      last = next
    }
  })
})
