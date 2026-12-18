// Pure detector, vertical-border snapper, and crisp vector SVG renderer for Unicode box-drawing
// diagrams (┌─┐│└─┘, ╔═╗║╚═╝, ╭─╮│╰─╯, ┏━┓┃┗━┛) inside plain/text Markdown code fences.
// Keeps mixed CJK, emoji, and ASCII aligned on an exact 2:1 cell grid across all platforms.

const ALLOWED_LANGUAGES = new Set([
  '',
  'text',
  'txt',
  'plaintext',
  'ascii',
  'diagram',
  'wireframe',
  'box',
  'boxdrawing'
])

const MAX_SOURCE_CHARS = 32_768
const MIN_LINES = 3
const MAX_LINES = 200
const MAX_COLS = 240
const MIN_BOX_CHARS = 10
const WALL_SNAP_TOLERANCE = 3

// At 13px font size, 1 ASCII char (~7.8px) < CELL_W (8.4px) and 1 CJK/emoji (~13-16px) < 2*CELL_W (16.8px),
// so text runs never overflow their cell budget on Windows, macOS, or Linux.
const CELL_W = 8.4
const CELL_H = 22
const PAD_X = 14
const PAD_Y = 12
const FONT_SIZE = 13

type Stroke = 'none' | 'single' | 'heavy' | 'double' | 'round'
type BoxArms = { up: Stroke; down: Stroke; left: Stroke; right: Stroke }

const BOX_ARMS: Readonly<Record<string, BoxArms>> = {
  // Single light
  '─': { up: 'none', down: 'none', left: 'single', right: 'single' },
  '│': { up: 'single', down: 'single', left: 'none', right: 'none' },
  '┌': { up: 'none', down: 'single', left: 'none', right: 'single' },
  '┐': { up: 'none', down: 'single', left: 'single', right: 'none' },
  '└': { up: 'single', down: 'none', left: 'none', right: 'single' },
  '┘': { up: 'single', down: 'none', left: 'single', right: 'none' },
  '├': { up: 'single', down: 'single', left: 'none', right: 'single' },
  '┤': { up: 'single', down: 'single', left: 'single', right: 'none' },
  '┬': { up: 'none', down: 'single', left: 'single', right: 'single' },
  '┴': { up: 'single', down: 'none', left: 'single', right: 'single' },
  '┼': { up: 'single', down: 'single', left: 'single', right: 'single' },
  '╴': { up: 'none', down: 'none', left: 'single', right: 'none' },
  '╵': { up: 'single', down: 'none', left: 'none', right: 'none' },
  '╶': { up: 'none', down: 'none', left: 'none', right: 'single' },
  '╷': { up: 'none', down: 'single', left: 'none', right: 'none' },
  // Rounded
  '╭': { up: 'none', down: 'round', left: 'none', right: 'round' },
  '╮': { up: 'none', down: 'round', left: 'round', right: 'none' },
  '╰': { up: 'round', down: 'none', left: 'none', right: 'round' },
  '╯': { up: 'round', down: 'none', left: 'round', right: 'none' },
  // Heavy
  '━': { up: 'none', down: 'none', left: 'heavy', right: 'heavy' },
  '┃': { up: 'heavy', down: 'heavy', left: 'none', right: 'none' },
  '┏': { up: 'none', down: 'heavy', left: 'none', right: 'heavy' },
  '┓': { up: 'none', down: 'heavy', left: 'heavy', right: 'none' },
  '┗': { up: 'heavy', down: 'none', left: 'none', right: 'heavy' },
  '┛': { up: 'heavy', down: 'none', left: 'heavy', right: 'none' },
  '┣': { up: 'heavy', down: 'heavy', left: 'none', right: 'heavy' },
  '┫': { up: 'heavy', down: 'heavy', left: 'heavy', right: 'none' },
  '┳': { up: 'none', down: 'heavy', left: 'heavy', right: 'heavy' },
  '┻': { up: 'heavy', down: 'none', left: 'heavy', right: 'heavy' },
  '╋': { up: 'heavy', down: 'heavy', left: 'heavy', right: 'heavy' },
  // Double
  '═': { up: 'none', down: 'none', left: 'double', right: 'double' },
  '║': { up: 'double', down: 'double', left: 'none', right: 'none' },
  '╔': { up: 'none', down: 'double', left: 'none', right: 'double' },
  '╗': { up: 'none', down: 'double', left: 'double', right: 'none' },
  '╚': { up: 'double', down: 'none', left: 'none', right: 'double' },
  '╝': { up: 'double', down: 'none', left: 'double', right: 'none' },
  '╠': { up: 'double', down: 'double', left: 'none', right: 'double' },
  '╣': { up: 'double', down: 'double', left: 'double', right: 'none' },
  '╦': { up: 'none', down: 'double', left: 'double', right: 'double' },
  '╩': { up: 'double', down: 'none', left: 'double', right: 'double' },
  '╬': { up: 'double', down: 'double', left: 'double', right: 'double' },
  // Mixed single/double joins
  '╞': { up: 'single', down: 'single', left: 'none', right: 'double' },
  '╡': { up: 'single', down: 'single', left: 'double', right: 'none' },
  '╟': { up: 'double', down: 'double', left: 'none', right: 'single' },
  '╢': { up: 'double', down: 'double', left: 'single', right: 'none' },
  '╤': { up: 'none', down: 'single', left: 'double', right: 'double' },
  '╧': { up: 'single', down: 'none', left: 'double', right: 'double' },
  '╪': { up: 'single', down: 'single', left: 'double', right: 'double' },
  '╥': { up: 'none', down: 'double', left: 'single', right: 'single' },
  '╨': { up: 'double', down: 'none', left: 'single', right: 'single' },
  '╫': { up: 'double', down: 'double', left: 'single', right: 'single' }
}

const OPEN_CORNERS = new Set(['┌', '╔', '╭', '┏'])
const CLOSE_CORNERS = new Set(['┐', '┘', '╗', '╝', '╮', '╯', '┓', '┛'])
const OPEN_CORNER_RE = new RegExp(`[${[...OPEN_CORNERS].join('')}]`)
const CLOSE_CORNER_RE = new RegExp(`[${[...CLOSE_CORNERS].join('')}]`)
const HORIZONTAL_CHARS = new Set(['─', '━', '═'])
const VERTICAL_CHARS = new Set(['│', '┃', '║', '├', '┤', '╠', '╣', '┬', '┴', '┼', '╦', '╩', '╬', '┣', '┫', '┳', '┻', '╋'])
const CONTENT_VERTICAL_CHARS = new Set(['│', '┃', '║'])
const TABLE_BORDERS = {
  top: {
    left: new Set(['┌', '╔', '╭', '┏']),
    right: new Set(['┐', '╗', '╮', '┓']),
    junction: new Set(['┬', '╦', '┳'])
  },
  middle: {
    left: new Set(['├', '╠', '┣']),
    right: new Set(['┤', '╣', '┫']),
    junction: new Set(['┼', '╬', '╋'])
  },
  bottom: {
    left: new Set(['└', '╚', '╰', '┗']),
    right: new Set(['┘', '╝', '╯', '┛']),
    junction: new Set(['┴', '╩', '┻'])
  }
} as const

// A plain box-drawn table (e.g. CLI output) is not a diagram. It must be one rectangular grid:
// full border rows with the same column junctions, and content rows with matching outer walls
// and the same number of inner dividers. Boxes side by side or nested cards fail these checks.
// A table holding CJK or emoji is drawn anyway: its walls drift in a monospace font too.
function isPlainBoxTable(source: readonly string[]): boolean {
  if (source.length < 3) return false
  if (source.some(hasWideGrapheme)) return false
  const indent = Math.min(...source.map((line) => line.length - line.replace(/^ +/, '').length))
  const lines = source.map((line) => line.slice(indent))

  const borderColumns = (line: string, edge: keyof typeof TABLE_BORDERS): number | null => {
    const chars = [...line]
    if (chars.length < 3) return null
    const border = TABLE_BORDERS[edge]
    if (!border.left.has(chars[0]!) || !border.right.has(chars[chars.length - 1]!)) return null
    let junctions = 0
    for (let i = 1; i < chars.length - 1; i++) {
      const ch = chars[i]!
      if (HORIZONTAL_CHARS.has(ch)) continue
      if (!border.junction.has(ch)) return null
      junctions++
    }
    return junctions > 0 ? junctions + 1 : null
  }
  const contentDividers = (line: string): number | null => {
    const chars = [...line]
    if (chars.length < 2) return null
    if (!CONTENT_VERTICAL_CHARS.has(chars[0]!) || !CONTENT_VERTICAL_CHARS.has(chars[chars.length - 1]!)) return null
    let dividers = 0
    for (let i = 1; i < chars.length - 1; i++) {
      const ch = chars[i]!
      if (CONTENT_VERTICAL_CHARS.has(ch)) dividers++
      else if (isBoxChar(ch)) return null
    }
    return dividers
  }

  const columns = borderColumns(lines[0]!, 'top')
  if (columns === null) return false
  if (borderColumns(lines[lines.length - 1]!, 'bottom') !== columns) return false
  let contentRows = 0
  for (let i = 1; i < lines.length - 1; i++) {
    const line = lines[i]!
    if (contentDividers(line) === columns - 1) contentRows++
    else if (borderColumns(line, 'middle') !== columns) return false
  }
  return contentRows > 0
}

const graphemeSegmenter = new Intl.Segmenter('en', { granularity: 'grapheme' })

function isBoxChar(ch: string): boolean {
  return Object.prototype.hasOwnProperty.call(BOX_ARMS, ch)
}

function armsOf(ch: string): BoxArms | undefined {
  return Object.prototype.hasOwnProperty.call(BOX_ARMS, ch) ? BOX_ARMS[ch] : undefined
}

function isVerticalAnchor(ch: string): boolean {
  const arms = armsOf(ch)
  return arms !== undefined && (arms.up !== 'none' || arms.down !== 'none')
}

function isWideCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  )
}

export function graphemeDisplayWidth(grapheme: string): number {
  if (!grapheme) return 0
  if (isBoxChar(grapheme)) return 1
  const cp = grapheme.codePointAt(0)
  if (cp === undefined) return 0
  if (cp === 0x200b || cp === 0x200c || cp === 0x200d || cp === 0xfeff) return 0
  // Emoji_Presentation covers default color emoji (📌 🔄 📝 🔀); \uFE0F covers text-default emoji (🗂️ ⚖️ ⚠️).
  // Plain dingbats like ✓ ✕ ↩ ▸ ▾ stay width 1.
  if (/\p{Emoji_Presentation}/u.test(grapheme) || grapheme.includes('\uFE0F')) return 2
  return isWideCodePoint(cp) ? 2 : 1
}

function expandTabs(line: string): string {
  if (!line.includes('\t')) return line
  let col = 0
  let out = ''
  for (const { segment } of graphemeSegmenter.segment(line)) {
    if (segment === '\t') {
      const spaces = 4 - (col % 4)
      out += ' '.repeat(spaces)
      col += spaces
    } else {
      out += segment
      col += graphemeDisplayWidth(segment)
    }
  }
  return out
}

function normalizeLines(source: string): string[] {
  const raw = source.replace(/\r\n?/g, '\n').split('\n').map((line) => expandTabs(line).replace(/[ ]+$/, ''))
  let start = 0
  let end = raw.length
  while (start < end && raw[start] === '') start++
  while (end > start && raw[end - 1] === '') end--
  return raw.slice(start, end)
}

function hasWideGrapheme(line: string): boolean {
  for (const { segment } of graphemeSegmenter.segment(line)) {
    if (graphemeDisplayWidth(segment) > 1) return true
  }
  return false
}

function lineDisplayWidth(line: string): number {
  let width = 0
  for (const { segment } of graphemeSegmenter.segment(line)) {
    width += graphemeDisplayWidth(segment)
  }
  return width
}

// Conservative detector: only matches plain/text fences containing closed Unicode box-drawing
// frames, leaving normal code blocks and simple ├── / └── file trees untouched.
export function isBoxDiagram(language: string | null, source: string): boolean {
  const normalizedLang = (language ?? '').trim().toLowerCase()
  if (!ALLOWED_LANGUAGES.has(normalizedLang)) return false
  if (!source || source.length > MAX_SOURCE_CHARS) return false
  // Cheap reject before normalising and grapheme-segmenting every line on each streaming render.
  if (!OPEN_CORNER_RE.test(source) || !CLOSE_CORNER_RE.test(source)) return false

  const lines = normalizeLines(source)
  if (lines.length < MIN_LINES || lines.length > MAX_LINES) return false
  if (isPlainBoxTable(lines)) return false

  let openCorners = 0
  let closeCorners = 0
  let horizontalRuns = 0
  let verticalLines = 0
  let totalBoxChars = 0

  for (const line of lines) {
    if (lineDisplayWidth(line) > MAX_COLS) return false
    let hasVertical = false
    let runLen = 0
    for (const ch of line) {
      if (isBoxChar(ch)) {
        totalBoxChars++
        if (OPEN_CORNERS.has(ch)) openCorners++
        if (CLOSE_CORNERS.has(ch)) closeCorners++
        if (VERTICAL_CHARS.has(ch)) hasVertical = true
      }
      if (HORIZONTAL_CHARS.has(ch)) {
        runLen++
      } else {
        if (runLen >= 2) horizontalRuns++
        runLen = 0
      }
    }
    if (runLen >= 2) horizontalRuns++
    if (hasVertical) verticalLines++
  }

  return (
    openCorners >= 1 &&
    closeCorners >= 1 &&
    horizontalRuns >= 2 &&
    verticalLines >= 1 &&
    totalBoxChars >= MIN_BOX_CHARS
  )
}

type CellToken = {
  grapheme: string
  col: number
  width: number
}

type RowAnchor = {
  row: number
  tokenIndex: number
  rawCol: number
  ch: string
  arms: BoxArms
  trackId: number
}

type WallTrack = {
  id: number
  anchors: RowAnchor[]
  lastRow: number
  lastRawCol: number
  endsDown: boolean
  prefCol: number
  finalCol: number
}

function tokenizeLine(line: string): CellToken[] {
  const tokens: CellToken[] = []
  let col = 0
  for (const { segment } of graphemeSegmenter.segment(line)) {
    const width = graphemeDisplayWidth(segment)
    tokens.push({ grapheme: segment, col, width })
    col += width
  }
  return tokens
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

function tracksOverlapRows(a: WallTrack, b: WallTrack): boolean {
  const rowsA = new Set(a.anchors.map((item) => item.row))
  return b.anchors.some((item) => rowsA.has(item.row))
}

function assignWallTracks(rows: readonly CellToken[][]): { rowAnchors: RowAnchor[][]; tracks: WallTrack[] } {
  const tracks: WallTrack[] = []
  const rowAnchors: RowAnchor[][] = []

  for (let r = 0; r < rows.length; r++) {
    const tokens = rows[r]!
    const anchors: RowAnchor[] = []
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!
      const arms = armsOf(tok.grapheme)
      if (arms && isVerticalAnchor(tok.grapheme)) {
        anchors.push({ row: r, tokenIndex: i, rawCol: tok.col, ch: tok.grapheme, arms, trackId: -1 })
      }
    }

    // Optimal order-preserving matching between active previous-row tracks and upward-connecting anchors.
    // Prevents adjacent walls (e.g. inner card wall at col 104 and outer border at col 106) from
    // swapping when a row shifts +1 due to emoji/CJK padding.
    const prevTracks = tracks
      .filter((t) => t.lastRow === r - 1 && t.endsDown)
      .sort((a, b) => a.lastRawCol - b.lastRawCol)
    const upIndices = anchors
      .map((anchor, idx) => (anchor.arms.up !== 'none' ? idx : -1))
      .filter((idx) => idx >= 0)

    const m = prevTracks.length
    const n = upIndices.length
    // dp[i][j] = best { matched, cost } using prevTracks[0..i) and upIndices[0..j).
    const dp: Array<Array<{ matched: number; cost: number; take: boolean; fromI: number; fromJ: number }>> =
      Array.from({ length: m + 1 }, () =>
        Array.from({ length: n + 1 }, () => ({ matched: 0, cost: 0, take: false, fromI: 0, fromJ: 0 }))
      )

    const isBetter = (a: { matched: number; cost: number }, b: { matched: number; cost: number }): boolean =>
      a.matched !== b.matched ? a.matched > b.matched : a.cost < b.cost

    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        let best = { matched: dp[i - 1]![j]!.matched, cost: dp[i - 1]![j]!.cost, take: false, fromI: i - 1, fromJ: j }
        const left = dp[i]![j - 1]!
        if (isBetter(left, best)) {
          best = { matched: left.matched, cost: left.cost, take: false, fromI: i, fromJ: j - 1 }
        }
        const track = prevTracks[i - 1]!
        const anchor = anchors[upIndices[j - 1]!]!
        const dist = Math.abs(track.lastRawCol - anchor.rawCol)
        if (dist <= WALL_SNAP_TOLERANCE) {
          const diag = dp[i - 1]![j - 1]!
          const cand = { matched: diag.matched + 1, cost: diag.cost + dist, take: true, fromI: i - 1, fromJ: j - 1 }
          if (isBetter(cand, best)) best = cand
        }
        dp[i]![j] = best
      }
    }

    const matchedAnchorToTrack = new Map<number, WallTrack>()
    let ci = m
    let cj = n
    while (ci > 0 && cj > 0) {
      const cell = dp[ci]![cj]!
      if (cell.take) {
        matchedAnchorToTrack.set(upIndices[cj - 1]!, prevTracks[ci - 1]!)
      }
      ci = cell.fromI
      cj = cell.fromJ
    }

    for (let idx = 0; idx < anchors.length; idx++) {
      const anchor = anchors[idx]!
      const matched = matchedAnchorToTrack.get(idx)
      if (matched) {
        anchor.trackId = matched.id
        matched.anchors.push(anchor)
        matched.lastRow = r
        matched.lastRawCol = anchor.rawCol
        matched.endsDown = anchor.arms.down !== 'none'
      } else {
        const track: WallTrack = {
          id: tracks.length,
          anchors: [anchor],
          lastRow: r,
          lastRawCol: anchor.rawCol,
          endsDown: anchor.arms.down !== 'none',
          prefCol: anchor.rawCol,
          finalCol: anchor.rawCol
        }
        anchor.trackId = track.id
        tracks.push(track)
      }
    }
    rowAnchors.push(anchors)
  }

  for (const track of tracks) {
    track.prefCol = median(track.anchors.map((a) => a.rawCol))
    track.finalCol = track.prefCol
  }

  // Gently unify stacked cards / vertically separated boxes whose walls sit within <= 2 columns
  // when wide (CJK/emoji) characters before the wall can explain the drift. Pure ASCII diagrams
  // are exact in a monospace grid, so their authored offsets are kept as columns.
  const hasWidePrefix = (anchor: RowAnchor): boolean =>
    rows[anchor.row]!.slice(0, anchor.tokenIndex).some((tok) => tok.width > 1)
  const mergedInto = new Map<number, number>()
  const rootOf = (id: number): number => {
    let cur = id
    while (mergedInto.has(cur)) cur = mergedInto.get(cur)!
    return cur
  }
  const bySize = [...tracks].sort((a, b) => b.anchors.length - a.anchors.length || a.prefCol - b.prefCol)
  for (let i = 0; i < bySize.length; i++) {
    const primary = bySize[i]!
    if (mergedInto.has(primary.id) || primary.anchors.length < 2) continue
    for (let j = i + 1; j < bySize.length; j++) {
      const other = bySize[j]!
      if (mergedInto.has(other.id) || other.anchors.length < 2) continue
      if (Math.abs(primary.prefCol - other.prefCol) > 2) continue
      if (tracksOverlapRows(primary, other)) continue
      if (!primary.anchors.some(hasWidePrefix) || !other.anchors.some(hasWidePrefix)) continue
      mergedInto.set(other.id, primary.id)
      primary.anchors.push(...other.anchors)
      for (const anchor of other.anchors) anchor.trackId = primary.id
      primary.prefCol = median(primary.anchors.map((a) => a.rawCol))
      primary.finalCol = primary.prefCol
    }
  }

  for (const anchors of rowAnchors) {
    for (const anchor of anchors) anchor.trackId = rootOf(anchor.trackId)
  }

  return { rowAnchors, tracks }
}

type BorderSpanAnalysis =
  | { kind: 'border'; stroke: Stroke; title: string | null; titleWidth: number; titleRelCol: number }
  | { kind: 'content'; minGap: number }

function analyzeSpan(
  leftAnchor: RowAnchor,
  rightAnchor: RowAnchor,
  tokens: readonly CellToken[]
): BorderSpanAnalysis {
  const inner = tokens.slice(leftAnchor.tokenIndex + 1, rightAnchor.tokenIndex)

  // A stretchable border span requires matching horizontal connections on both bounding anchors,
  // and must consist of horizontal strokes (optionally interrupted once by a centered label).
  if (leftAnchor.arms.right !== 'none' && rightAnchor.arms.left !== 'none') {
    let leftRuleEnd = 0
    while (leftRuleEnd < inner.length && HORIZONTAL_CHARS.has(inner[leftRuleEnd]!.grapheme)) leftRuleEnd++
    let rightRuleStart = inner.length
    while (rightRuleStart > leftRuleEnd && HORIZONTAL_CHARS.has(inner[rightRuleStart - 1]!.grapheme)) rightRuleStart--

    if (leftRuleEnd === inner.length) {
      const stroke = leftAnchor.arms.right === 'round' ? 'single' : leftAnchor.arms.right
      return { kind: 'border', stroke, title: null, titleWidth: 0, titleRelCol: 0 }
    }
    if (leftRuleEnd >= 1 && inner.length - rightRuleStart >= 1) {
      const middle = inner.slice(leftRuleEnd, rightRuleStart)
      const hasInnerBox = middle.some((tok) => isBoxChar(tok.grapheme))
      if (!hasInnerBox) {
        const title = middle.map((tok) => tok.grapheme).join('').trim()
        const firstNonSpace = middle.find((tok) => tok.grapheme.trim() !== '')
        if (title.length > 0 && firstNonSpace) {
          const stroke = leftAnchor.arms.right === 'round' ? 'single' : leftAnchor.arms.right
          return {
            kind: 'border',
            stroke,
            title,
            titleWidth: lineDisplayWidth(title),
            titleRelCol: firstNonSpace.col - leftAnchor.rawCol
          }
        }
      }
    }
  }

  // Content span: preserve leading indentation and keep at least 1 cell breathing room before the right wall.
  let lastNonSpace = inner.length - 1
  while (lastNonSpace >= 0 && inner[lastNonSpace]!.grapheme === ' ') lastNonSpace--
  if (lastNonSpace < 0) {
    // Empty span (e.g. 1-space gutter between outer border and inner card).
    const rawGap = rightAnchor.rawCol - leftAnchor.rawCol
    return { kind: 'content', minGap: Math.min(rawGap, 2) }
  }
  const lastTok = inner[lastNonSpace]!
  const contentEndRel = lastTok.col + lastTok.width - leftAnchor.rawCol
  return { kind: 'content', minGap: contentEndRel + 1 }
}

function solveTrackColumns(rows: readonly CellToken[][], rowAnchors: readonly RowAnchor[][], tracks: WallTrack[]): void {
  const trackById = new Map<number, WallTrack>(tracks.map((t) => [t.id, t]))

  // Propagate left-to-right minimum clearance constraints across all rows until fixed point.
  for (let pass = 0; pass < 8; pass++) {
    let changed = false
    for (let r = 0; r < rows.length; r++) {
      const anchors = rowAnchors[r]!
      const tokens = rows[r]!
      for (let i = 0; i + 1 < anchors.length; i++) {
        const left = anchors[i]!
        const right = anchors[i + 1]!
        const leftTrack = trackById.get(left.trackId)!
        const rightTrack = trackById.get(right.trackId)!
        if (leftTrack === rightTrack) continue

        const span = analyzeSpan(left, right, tokens)
        const minGap = span.kind === 'border'
          ? (span.title ? span.titleWidth + 4 : 2)
          : span.minGap
        const required = leftTrack.finalCol + minGap
        if (rightTrack.finalCol < required) {
          rightTrack.finalCol = required
          changed = true
        }
      }
    }
    if (!changed) break
  }
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
}

function strokeWidthFor(stroke: Stroke): string {
  return stroke === 'heavy' ? '2' : stroke === 'double' ? '1' : '1.25'
}

function pushHorizontalLine(out: string[], x1: number, x2: number, y: number, stroke: Stroke): void {
  if (x2 <= x1) return
  if (stroke === 'double') {
    const d = 1.6
    out.push(`<line x1="${fmt(x1)}" y1="${fmt(y - d)}" x2="${fmt(x2)}" y2="${fmt(y - d)}" stroke="var(--text-3)" stroke-width="1" stroke-linecap="square"/>`)
    out.push(`<line x1="${fmt(x1)}" y1="${fmt(y + d)}" x2="${fmt(x2)}" y2="${fmt(y + d)}" stroke="var(--text-3)" stroke-width="1" stroke-linecap="square"/>`)
    return
  }
  out.push(`<line x1="${fmt(x1)}" y1="${fmt(y)}" x2="${fmt(x2)}" y2="${fmt(y)}" stroke="var(--text-3)" stroke-width="${strokeWidthFor(stroke)}" stroke-linecap="square"/>`)
}

function pushBoxAnchorGlyph(out: string[], col: number, row: number, ch: string, arms: BoxArms): void {
  const x = PAD_X + col * CELL_W
  const y = PAD_Y + row * CELL_H
  const cx = x + CELL_W / 2
  const cy = y + CELL_H / 2
  const x2 = x + CELL_W
  const y2 = y + CELL_H

  // Rounded corners draw a crisp quarter-ellipse bezier connecting adjacent edges.
  if (ch === '╭') {
    out.push(`<path d="M ${fmt(x2)} ${fmt(cy)} Q ${fmt(cx)} ${fmt(cy)} ${fmt(cx)} ${fmt(y2)}" fill="none" stroke="var(--text-3)" stroke-width="1.25"/>`)
    return
  }
  if (ch === '╮') {
    out.push(`<path d="M ${fmt(x)} ${fmt(cy)} Q ${fmt(cx)} ${fmt(cy)} ${fmt(cx)} ${fmt(y2)}" fill="none" stroke="var(--text-3)" stroke-width="1.25"/>`)
    return
  }
  if (ch === '╰') {
    out.push(`<path d="M ${fmt(cx)} ${fmt(y)} Q ${fmt(cx)} ${fmt(cy)} ${fmt(x2)} ${fmt(cy)}" fill="none" stroke="var(--text-3)" stroke-width="1.25"/>`)
    return
  }
  if (ch === '╯') {
    out.push(`<path d="M ${fmt(cx)} ${fmt(y)} Q ${fmt(cx)} ${fmt(cy)} ${fmt(x)} ${fmt(cy)}" fill="none" stroke="var(--text-3)" stroke-width="1.25"/>`)
    return
  }

  const d = 1.6
  const drawVert = (stroke: Stroke, fromY: number, toY: number) => {
    if (stroke === 'none') return
    if (stroke === 'double') {
      out.push(`<line x1="${fmt(cx - d)}" y1="${fmt(fromY)}" x2="${fmt(cx - d)}" y2="${fmt(toY)}" stroke="var(--text-3)" stroke-width="1"/>`)
      out.push(`<line x1="${fmt(cx + d)}" y1="${fmt(fromY)}" x2="${fmt(cx + d)}" y2="${fmt(toY)}" stroke="var(--text-3)" stroke-width="1"/>`)
    } else {
      out.push(`<line x1="${fmt(cx)}" y1="${fmt(fromY)}" x2="${fmt(cx)}" y2="${fmt(toY)}" stroke="var(--text-3)" stroke-width="${strokeWidthFor(stroke)}" stroke-linecap="square"/>`)
    }
  }
  const drawHoriz = (stroke: Stroke, fromX: number, toX: number) => {
    if (stroke === 'none') return
    pushHorizontalLine(out, fromX, toX, cy, stroke)
  }

  if (arms.up !== 'none' && arms.up === arms.down) {
    drawVert(arms.up, y, y2)
  } else {
    drawVert(arms.up, y, cy)
    drawVert(arms.down, cy, y2)
  }
  if (arms.left !== 'none' && arms.left === arms.right) {
    drawHoriz(arms.left, x, x2)
  } else {
    drawHoriz(arms.left, x, cx)
    drawHoriz(arms.right, cx, x2)
  }
}

type TextChunk = {
  text: string
  relCol: number
  width: number
}

function splitContentTokens(tokens: readonly CellToken[], baseRawCol: number): { rules: Array<{ relCol: number; len: number; stroke: Stroke }>; chunks: TextChunk[] } {
  const rules: Array<{ relCol: number; len: number; stroke: Stroke }> = []
  const chunks: TextChunk[] = []

  let i = 0
  while (i < tokens.length) {
    const tok = tokens[i]!
    if (tok.grapheme === ' ') {
      i++
      continue
    }
    if (HORIZONTAL_CHARS.has(tok.grapheme)) {
      const startRel = tok.col - baseRawCol
      const stroke: Stroke = tok.grapheme === '═' ? 'double' : tok.grapheme === '━' ? 'heavy' : 'single'
      let len = 0
      while (i < tokens.length && tokens[i]!.grapheme === tok.grapheme) {
        len += tokens[i]!.width
        i++
      }
      rules.push({ relCol: startRel, len, stroke })
      continue
    }

    // Collect a natural text run until we encounter >= 2 consecutive spaces or a horizontal rule char.
    const startRel = tok.col - baseRawCol
    let text = ''
    let width = 0
    while (i < tokens.length) {
      const cur = tokens[i]!
      if (HORIZONTAL_CHARS.has(cur.grapheme)) break
      if (cur.grapheme === ' ') {
        let spaceRun = 0
        while (i + spaceRun < tokens.length && tokens[i + spaceRun]!.grapheme === ' ') spaceRun++
        if (spaceRun >= 2 || i + spaceRun >= tokens.length) {
          i += spaceRun
          break
        }
        // Single space stays inside the natural text run.
        text += ' '
        width += 1
        i++
        continue
      }
      text += cur.grapheme
      width += cur.width
      i++
    }
    if (text.length > 0) chunks.push({ text, relCol: startRel, width })
  }

  return { rules, chunks }
}

function pushTextElement(out: string[], x: number, y: number, text: string, anchor: 'start' | 'middle' | 'end', weight?: '600'): void {
  const weightAttr = weight ? ` font-weight="${weight}"` : ''
  const anchorAttr = anchor === 'start' ? '' : ` text-anchor="${anchor}"`
  out.push(
    `<text x="${fmt(x)}" y="${fmt(y)}" fill="var(--text)" font-family="var(--mono)" font-size="${FONT_SIZE}"${weightAttr}${anchorAttr} dominant-baseline="central" xml:space="preserve">${escapeXml(text)}</text>`
  )
}

export type RenderedBoxDiagram = {
  svg: string
  width: number
  height: number
}

// Renders a Unicode box-drawing diagram to a theme-aware, cell-aligned vector SVG.
// Returns null if the source is empty or exceeds safety bounds.
export function renderBoxDiagramSvg(source: string): RenderedBoxDiagram | null {
  if (!source || source.length > MAX_SOURCE_CHARS) return null
  const lines = normalizeLines(source)
  if (lines.length === 0 || lines.length > MAX_LINES) return null

  const rows = lines.map(tokenizeLine)
  const { rowAnchors, tracks } = assignWallTracks(rows)
  solveTrackColumns(rows, rowAnchors, tracks)
  const trackCol = new Map<number, number>(tracks.map((t) => [t.id, t.finalCol]))

  // Compute final canvas column width across all snapped walls and trailing content.
  let totalCols = 0
  for (let r = 0; r < rows.length; r++) {
    const tokens = rows[r]!
    const anchors = rowAnchors[r]!
    if (anchors.length === 0) {
      const last = tokens[tokens.length - 1]
      if (last) totalCols = Math.max(totalCols, last.col + last.width)
      continue
    }
    const lastAnchor = anchors[anchors.length - 1]!
    const snappedLast = trackCol.get(lastAnchor.trackId) ?? lastAnchor.rawCol
    let rowEnd = snappedLast + 1
    const tail = tokens.slice(lastAnchor.tokenIndex + 1)
    const lastTok = tail[tail.length - 1]
    if (lastTok) {
      rowEnd = Math.max(rowEnd, snappedLast + (lastTok.col + lastTok.width - lastAnchor.rawCol))
    }
    totalCols = Math.max(totalCols, rowEnd)
  }

  if (totalCols === 0 || totalCols > MAX_COLS + 32) return null

  const width = Math.ceil(PAD_X * 2 + totalCols * CELL_W)
  const height = Math.ceil(PAD_Y * 2 + rows.length * CELL_H)
  const strokes: string[] = []
  const labels: string[] = []

  const renderContentSlice = (
    slice: readonly CellToken[],
    baseRawCol: number,
    baseFinalCol: number,
    row: number,
    rightBound?: { rawCol: number; finalCol: number }
  ) => {
    const cy = PAD_Y + row * CELL_H + CELL_H / 2
    const { rules, chunks } = splitContentTokens(slice, baseRawCol)
    for (const rule of rules) {
      const x1 = PAD_X + (baseFinalCol + rule.relCol) * CELL_W
      const x2 = x1 + rule.len * CELL_W
      pushHorizontalLine(strokes, x1, x2, cy, rule.stroke)
    }
    for (let idx = 0; idx < chunks.length; idx++) {
      const chunk = chunks[idx]!
      const prevChunk = idx > 0 ? chunks[idx - 1]! : null
      const gapFromPrev = prevChunk ? chunk.relCol - (prevChunk.relCol + prevChunk.width) : 0
      const isTrailingRightAligned =
        rightBound !== undefined &&
        idx === chunks.length - 1 &&
        chunks.length >= 2 &&
        (gapFromPrev >= 4 || chunk.width <= 12) &&
        rightBound.rawCol - (baseRawCol + chunk.relCol + chunk.width) <= 3

      if (isTrailingRightAligned) {
        const trailingGap = Math.max(1, Math.min(2, rightBound.rawCol - (baseRawCol + chunk.relCol + chunk.width)))
        const endX = PAD_X + (rightBound.finalCol - trailingGap) * CELL_W
        pushTextElement(labels, endX, cy, chunk.text, 'end')
      } else {
        const startX = PAD_X + (baseFinalCol + chunk.relCol) * CELL_W
        pushTextElement(labels, startX, cy, chunk.text, 'start')
      }
    }
  }

  for (let r = 0; r < rows.length; r++) {
    const tokens = rows[r]!
    const anchors = rowAnchors[r]!
    const cy = PAD_Y + r * CELL_H + CELL_H / 2

    if (anchors.length === 0) {
      renderContentSlice(tokens, 0, 0, r)
      continue
    }

    // Content before the first anchor (e.g. indented diagrams or leading labels).
    const first = anchors[0]!
    const firstCol = trackCol.get(first.trackId) ?? first.rawCol
    if (first.tokenIndex > 0) {
      renderContentSlice(tokens.slice(0, first.tokenIndex), 0, Math.max(0, firstCol - first.rawCol), r)
    }

    // Draw every vertical wall / corner anchor at its exact snapped column.
    for (const anchor of anchors) {
      const col = trackCol.get(anchor.trackId) ?? anchor.rawCol
      pushBoxAnchorGlyph(strokes, col, r, anchor.ch, anchor.arms)
    }

    // Draw spans between adjacent anchors.
    for (let i = 0; i + 1 < anchors.length; i++) {
      const left = anchors[i]!
      const right = anchors[i + 1]!
      const leftCol = trackCol.get(left.trackId) ?? left.rawCol
      const rightCol = trackCol.get(right.trackId) ?? right.rawCol
      const span = analyzeSpan(left, right, tokens)

      if (span.kind === 'border') {
        const xStart = PAD_X + (leftCol + 1) * CELL_W
        const xEnd = PAD_X + rightCol * CELL_W
        if (!span.title) {
          pushHorizontalLine(strokes, xStart, xEnd, cy, span.stroke)
        } else {
          const titleX = PAD_X + (leftCol + span.titleRelCol) * CELL_W
          const titleEndX = titleX + span.titleWidth * CELL_W
          pushHorizontalLine(strokes, xStart, Math.max(xStart, titleX - 6), cy, span.stroke)
          pushHorizontalLine(strokes, Math.min(xEnd, titleEndX + 6), xEnd, cy, span.stroke)
          pushTextElement(labels, titleX, cy, span.title, 'start', '600')
        }
      } else {
        const slice = tokens.slice(left.tokenIndex + 1, right.tokenIndex)
        renderContentSlice(slice, left.rawCol, leftCol, r, { rawCol: right.rawCol, finalCol: rightCol })
      }
    }

    // Content after the last anchor.
    const last = anchors[anchors.length - 1]!
    const lastCol = trackCol.get(last.trackId) ?? last.rawCol
    if (last.tokenIndex + 1 < tokens.length) {
      renderContentSlice(tokens.slice(last.tokenIndex + 1), last.rawCol, lastCol, r)
    }
  }

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" class="box-diagram-svg">`,
    `<g class="box-diagram-strokes">${strokes.join('')}</g>`,
    `<g class="box-diagram-labels">${labels.join('')}</g>`,
    '</svg>'
  ].join('')

  return { svg, width, height }
}
