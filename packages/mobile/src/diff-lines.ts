export type DiffLineKind = 'added' | 'removed' | 'hunk' | 'context'
export type DiffLine = { text: string; kind: DiffLineKind }

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/
const FILE_HEADER = /^(diff --git|index |--- |\+\+\+ )/

// Inside a hunk, a line starting with `--- ` or `+++ ` is a deleted `-- ...` or added `++ ...`
// code line, not a unified diff file header.
export function parseDiffLines(patch: string): DiffLine[] {
  const raw = patch.split('\n')
  const hasHeaders = raw.some((line) => line === '@@' || HUNK.test(line)) || Boolean(raw[0]?.startsWith('diff --git '))
  if (!hasHeaders) {
    return raw.map((text) => ({
      text,
      kind: text.startsWith('+') ? 'added' : text.startsWith('-') ? 'removed' : 'context'
    }))
  }
  const rows: DiffLine[] = []
  let oldLeft = 0
  let newLeft = 0
  let bareHunk = false
  for (const text of raw) {
    const header = HUNK.exec(text)
    if (header) {
      oldLeft = header[2] === undefined ? 1 : Number(header[2])
      newLeft = header[4] === undefined ? 1 : Number(header[4])
      bareHunk = false
      rows.push({ text, kind: 'hunk' })
      continue
    }
    if (text === '@@') {
      oldLeft = 0
      newLeft = 0
      bareHunk = true
      rows.push({ text, kind: 'hunk' })
      continue
    }
    const inHunk = oldLeft > 0 || newLeft > 0
    if (inHunk && text.startsWith('+') && newLeft > 0) {
      rows.push({ text, kind: 'added' })
      newLeft--
    } else if (inHunk && text.startsWith('-') && oldLeft > 0) {
      rows.push({ text, kind: 'removed' })
      oldLeft--
    } else if (inHunk && (text.startsWith(' ') || text === '') && oldLeft > 0 && newLeft > 0) {
      rows.push({ text, kind: 'context' })
      oldLeft--
      newLeft--
    } else if (bareHunk) {
      rows.push({ text, kind: text.startsWith('+') ? 'added' : text.startsWith('-') ? 'removed' : 'context' })
    } else if (!FILE_HEADER.test(text)) {
      rows.push({ text, kind: 'context' })
    }
  }
  return rows
}
