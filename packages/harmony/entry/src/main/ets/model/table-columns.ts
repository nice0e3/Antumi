// A Markdown table's column widths, so every row lines up: each column as wide as its widest cell
// on one line, fitted to the width there is the way a browser lays out a table. Columns narrower
// than an even share keep their width; the rest share what is left and wrap, none narrower than
// wrapMin, past which the table scrolls sideways. available 0: not laid out yet.

export const TABLE_CELL_PADDING = 8

export function fitColumns(natural: number[], available: number, wrapMin: number, cap: number): number[] {
  const widths: number[] = natural.slice()
  let total = 0
  for (const width of natural) total += width
  if (available <= 0) return widths.map((width: number) => Math.min(width, cap))
  if (total <= available) return widths
  const order: number[] = natural.map((_: number, index: number) => index)
  order.sort((a: number, b: number) => natural[a] - natural[b])
  let remaining = available
  for (let at = 0; at < order.length; at++) {
    const share = remaining / (order.length - at)
    const index = order[at]
    if (natural[index] <= share) {
      remaining -= natural[index]
      continue
    }
    for (let rest = at; rest < order.length; rest++) widths[order[rest]] = Math.max(Math.floor(share), Math.min(wrapMin, natural[order[rest]]))
    break
  }
  return widths
}
