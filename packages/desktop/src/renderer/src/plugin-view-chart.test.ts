import { describe, expect, it } from 'vitest'
import { chartCategories, chartDomain, chartLayout, niceStep, tickLabel } from './plugin-view-chart'

const frame = { width: 300, height: 120, left: 30, right: 8, top: 8, bottom: 20 }

describe('chart scaling', () => {
  it('steps in round numbers', () => {
    expect([niceStep(10, 4), niceStep(7, 4), niceStep(100, 4), niceStep(0.9, 4), niceStep(0, 4)]).toEqual([2.5, 2, 25, 0.25, 1])
  })

  it('puts round numbers at both ends of the axis, and zero in a bar chart', () => {
    expect(chartDomain([3, 47], false)).toMatchObject({ min: 0, max: 60 })
    expect(chartDomain([12, 47], false)).toMatchObject({ min: 10, max: 50 })
    expect(chartDomain([12, 47], true).min).toBe(0)
    expect(chartDomain([-5, 20], true)).toMatchObject({ min: -10, max: 20 })
  })

  it('gives one value a range to stand in, and none at all an empty one', () => {
    const one = chartDomain([5], false)
    expect(one.min).toBeLessThan(5)
    expect(one.max).toBeGreaterThan(5)
    expect(chartDomain([], false).ticks.length).toBeGreaterThan(1)
    expect(chartDomain([Number.NaN], true).ticks.length).toBeGreaterThan(1)
  })

  it('reads the categories in the order they first appear across series', () => {
    expect(chartCategories([{ label: 'a', points: [{ x: 'Mon', y: 1 }, { x: 'Tue', y: 2 }] }, { label: 'b', points: [{ x: 'Tue', y: 1 }, { x: 'Wed', y: 3 }] }])).toEqual(['Mon', 'Tue', 'Wed'])
  })

  it('draws a line through each series with the larger value higher', () => {
    const layout = chartLayout('line', [{ label: 'a', points: [{ x: 'Mon', y: 1 }, { x: 'Tue', y: 9 }] }], frame)
    const [line] = layout.lines
    expect(line?.path).toMatch(/^M[\d.]+ [\d.]+ L[\d.]+ [\d.]+$/)
    expect(line?.dots[1]?.y).toBeLessThan(line?.dots[0]?.y ?? 0)
    expect(layout.bars).toEqual([])
    for (const dot of line?.dots ?? []) {
      expect(dot.x).toBeGreaterThan(frame.left)
      expect(dot.x).toBeLessThan(frame.width - frame.right)
    }
  })

  it('stands bars on the zero line, side by side where there are several series', () => {
    const layout = chartLayout('bar', [{ label: 'a', points: [{ x: 'Mon', y: 4 }, { x: 'Tue', y: 8 }] }, { label: 'b', points: [{ x: 'Mon', y: 2 }] }], frame)
    expect(layout.bars).toHaveLength(3)
    for (const bar of layout.bars) expect(bar.y + bar.height).toBeCloseTo(layout.baseline, 5)
    const [a, , b] = layout.bars
    expect(a && b && a.x + a.width <= b.x + 0.0001).toBe(true)
  })

  it('thins the labels to what fits', () => {
    const points = Array.from({ length: 40 }, (_unused, index) => ({ x: `d${index}`, y: index }))
    const layout = chartLayout('line', [{ label: 'a', points }], frame)
    expect(layout.labels.length).toBeLessThan(10)
    expect(layout.labels[0]?.text).toBe('d0')
  })

  it('abbreviates the big ticks', () => {
    expect([tickLabel(0), tickLabel(2.5), tickLabel(12000), tickLabel(2_500_000), tickLabel(-30000)]).toEqual(['0', '2.5', '12K', '2.5M', '-30K'])
  })
})
