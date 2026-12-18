// Scaling for a plugin's chart, drawn by the app in plain SVG: the plugin sends labelled points and
// nothing here reads a colour, a size or a path from it.
export type ChartSeries = { label: string; points: { x: string; y: number }[] }
export type ChartFrame = { width: number; height: number; left: number; right: number; top: number; bottom: number }
export type ChartLayout = {
  ticks: { value: number; y: number }[]
  labels: { x: number; text: string }[]
  // A line per series: its path and the points it passes through. A bar per point of a series.
  lines: { series: number; path: string; dots: { x: number; y: number; label: string }[] }[]
  bars: { series: number; x: number; y: number; width: number; height: number; label: string }[]
  baseline: number
}

// A step of 1, 2, 2.5 or 5 times a power of ten, so the axis reads in round numbers.
export function niceStep(range: number, ticks: number): number {
  if (!(range > 0)) return 1
  const raw = range / Math.max(1, ticks)
  const power = 10 ** Math.floor(Math.log10(raw))
  const unit = raw / power
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 2.5 ? 2.5 : unit <= 5 ? 5 : 10) * power
}

// The axis's ends and the values between them. A bar chart always includes zero: its height is its value.
export function chartDomain(values: readonly number[], includeZero: boolean, ticks = 4): { min: number; max: number; ticks: number[] } {
  const finite = values.filter(Number.isFinite)
  let low = finite.length ? Math.min(...finite) : 0
  let high = finite.length ? Math.max(...finite) : 1
  if (includeZero) { low = Math.min(low, 0); high = Math.max(high, 0) }
  if (low === high) { low -= 1; high += 1; if (includeZero && low < 0 && finite.every((value) => value >= 0)) low = 0 }
  const step = niceStep(high - low, ticks)
  const min = Math.floor(low / step) * step
  const max = Math.ceil(high / step) * step
  const values2: number[] = []
  // Rounded so 0.1 + 0.2 does not show as 0.30000000000000004.
  for (let value = min, count = 0; value <= max + step / 1e6 && count < 20; value += step, count += 1) values2.push(Number(value.toPrecision(12)))
  return { min: values2[0] ?? min, max: values2.at(-1) ?? max, ticks: values2 }
}

// The categories along the x axis, in the order they first appear across the series.
export function chartCategories(series: readonly ChartSeries[]): string[] {
  const seen = new Set<string>()
  for (const each of series) for (const point of each.points) seen.add(point.x)
  return [...seen]
}

export function chartLayout(kind: 'line' | 'bar', series: readonly ChartSeries[], frame: ChartFrame): ChartLayout {
  const categories = chartCategories(series)
  const domain = chartDomain(series.flatMap((each) => each.points.map((point) => point.y)), kind === 'bar')
  const plotWidth = Math.max(1, frame.width - frame.left - frame.right)
  const plotHeight = Math.max(1, frame.height - frame.top - frame.bottom)
  const y = (value: number) => frame.top + plotHeight * (1 - (value - domain.min) / (domain.max - domain.min || 1))
  // A bar sits in the middle of its slot; a line's points too, so the two share one axis.
  const slot = plotWidth / Math.max(1, categories.length)
  const x = (category: string) => frame.left + slot * (categories.indexOf(category) + 0.5)
  const ticks = domain.ticks.map((value) => ({ value, y: y(value) }))
  // Labels thinned to what fits, the first and every nth: about 44px each.
  const every = Math.max(1, Math.ceil(categories.length / Math.max(1, Math.floor(plotWidth / 44))))
  const labels = categories.flatMap((text, index) => index % every === 0 ? [{ x: x(text), text }] : [])
  const baseline = y(Math.max(domain.min, Math.min(domain.max, 0)))
  const lines = kind === 'line' ? series.map((each, index) => {
    const dots = each.points.map((point) => ({ x: x(point.x), y: y(point.y), label: `${each.label}: ${point.x} ${point.y}` }))
    return { series: index, path: dots.map((dot, at) => `${at === 0 ? 'M' : 'L'}${round(dot.x)} ${round(dot.y)}`).join(' '), dots }
  }) : []
  const group = Math.max(1, series.length)
  const barWidth = Math.max(1, Math.min(28, (slot * 0.7) / group))
  const bars = kind === 'bar' ? series.flatMap((each, index) => each.points.map((point) => {
    const top = y(point.y)
    const center = x(point.x) - (barWidth * group) / 2 + barWidth * (index + 0.5)
    return { series: index, x: center - barWidth / 2, y: Math.min(top, baseline), width: barWidth, height: Math.abs(baseline - top), label: `${each.label}: ${point.x} ${point.y}` }
  })) : []
  return { ticks, labels, lines, bars, baseline }
}

const round = (value: number) => Math.round(value * 10) / 10

// A tick as it reads on an axis: short, with thousands and millions folded.
export function tickLabel(value: number): string {
  const abs = Math.abs(value)
  if (abs >= 1e9) return `${trim(value / 1e9)}B`
  if (abs >= 1e6) return `${trim(value / 1e6)}M`
  if (abs >= 1e4) return `${trim(value / 1e3)}K`
  return trim(value)
}
const trim = (value: number) => String(Number(value.toFixed(2)))
