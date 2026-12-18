// Line-level unified diff for tool edits: Myers O((N+M)D) after trimming common prefix/suffix,
// capped so a huge rewrite degrades to one replacement hunk instead of stalling the event loop.

const CONTEXT_LINES = 3
const MAX_DIFF_STEPS = 1000

type Change = { oldStart: number; oldEnd: number; newStart: number; newEnd: number }

export const diffLines = (text: string): string[] => (text === '' ? [] : text.replace(/\r?\n$/, '').split(/\r?\n/))

function myers(a: readonly string[], b: readonly string[], offset: number): Change[] | null {
  const n = a.length
  const m = b.length
  const limit = Math.min(n + m, MAX_DIFF_STEPS)
  const v = new Int32Array(2 * limit + 1)
  const trace: Int32Array[] = []
  let found = -1

  for (let d = 0; d <= limit; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[limit + k - 1]! < v[limit + k + 1]!)
        ? v[limit + k + 1]!
        : v[limit + k - 1]! + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x++
        y++
      }
      v[limit + k] = x
      if (x === n && y === m) {
        found = d
        break
      }
    }
    if (found >= 0) break
    trace.push(v.slice(limit - d, limit + d + 1))
  }

  if (found < 0) return null

  const changes: Change[] = []
  let x = n
  let y = m
  for (let d = found; d > 0; d--) {
    const prev = trace[d - 1]!
    const base = d - 1
    const k = x - y
    const down = k === -d || (k !== d && prev[k - 1 + base]! < prev[k + 1 + base]!)
    const prevK = down ? k + 1 : k - 1
    const prevX = prev[prevK + base]!
    const prevY = prevX - prevK
    const midX = down ? prevX : prevX + 1
    const midY = down ? prevY + 1 : prevY
    const last = changes.at(-1)
    if (last && last.oldStart === midX + offset && last.newStart === midY + offset) {
      last.oldStart = prevX + offset
      last.newStart = prevY + offset
    } else {
      changes.push({ oldStart: prevX + offset, oldEnd: midX + offset, newStart: prevY + offset, newEnd: midY + offset })
    }
    x = prevX
    y = prevY
  }
  changes.reverse()
  return changes
}

// A file or snippet change as a unified-diff body: only changed lines with brief context.
export function editPatch(before: string, after: string): string {
  if (before === after) return ''
  const a = diffLines(before)
  const b = diffLines(after)
  let prefix = 0
  const minLen = Math.min(a.length, b.length)
  while (prefix < minLen && a[prefix] === b[prefix]) prefix++
  let suffix = 0
  while (suffix < minLen - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++

  const aEnd = a.length - suffix
  const bEnd = b.length - suffix
  if (prefix === aEnd && prefix === bEnd) return ''

  const changes = prefix === aEnd || prefix === bEnd
    ? [{ oldStart: prefix, oldEnd: aEnd, newStart: prefix, newEnd: bEnd }]
    : myers(a.slice(prefix, aEnd), b.slice(prefix, bEnd), prefix)
      ?? [{ oldStart: prefix, oldEnd: aEnd, newStart: prefix, newEnd: bEnd }]

  const hunks: Change[][] = []
  for (const change of changes) {
    const current = hunks.at(-1)
    const prev = current?.at(-1)
    if (current && prev && change.oldStart - prev.oldEnd <= CONTEXT_LINES * 2) current.push(change)
    else hunks.push([change])
  }

  const output: string[] = []
  for (const hunk of hunks) {
    const first = hunk[0]!
    const last = hunk.at(-1)!
    const startOld = Math.max(0, first.oldStart - CONTEXT_LINES)
    const endOld = Math.min(a.length, last.oldEnd + CONTEXT_LINES)
    output.push('@@')
    let cursor = startOld
    for (const change of hunk) {
      for (let i = cursor; i < change.oldStart; i++) output.push(` ${a[i]}`)
      for (let i = change.oldStart; i < change.oldEnd; i++) output.push(`-${a[i]}`)
      for (let i = change.newStart; i < change.newEnd; i++) output.push(`+${b[i]}`)
      cursor = change.oldEnd
    }
    for (let i = cursor; i < endOld; i++) output.push(` ${a[i]}`)
  }
  return output.join('\n')
}

// A file written whole: every line added.
export function addedPatch(content: string): string {
  return diffLines(content).map((line) => `+${line}`).join('\n')
}
