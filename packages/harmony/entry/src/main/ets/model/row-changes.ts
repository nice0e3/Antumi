// What a lazily built list must be told when its rows change (common/RowSource.ets): rows added at
// the end and rows changed in place, one by one; anything else (a row gone, rows reordered, a page
// of older ones put in front) has the list read everything again.

export interface KeyedRow {
  key: string
  version: string
}

export interface RowChanges {
  reload: boolean
  changed: number[]
  added: number[]
}

export function rowChanges(before: KeyedRow[], next: KeyedRow[]): RowChanges {
  const sameStart = before.length <= next.length && before.every((row: KeyedRow, index: number) => row.key === next[index].key)
  if (!sameStart) return { reload: true, changed: [], added: [] }
  const changed: number[] = []
  before.forEach((row: KeyedRow, index: number) => {
    if (row.version !== next[index].version) changed.push(index)
  })
  const added: number[] = []
  for (let index = before.length; index < next.length; index++) added.push(index)
  return { reload: false, changed: changed, added: added }
}

// A list wants every row's key to be its own: a second row with a key already taken (two items a
// page holds twice) would make the list build rows it cannot tell apart. The first keeps its key,
// a repeat gets a number after it, the same way each time the same rows are read.
export function uniqueKeys(keys: string[]): string[] {
  const seen = new Map<string, number>()
  return keys.map((key: string): string => {
    const times = seen.get(key) ?? 0
    seen.set(key, times + 1)
    return times === 0 ? key : `${key}~${times}`
  })
}
