import { describe, expect, it } from 'vitest'
import { rowChanges, uniqueKeys } from '../entry/src/main/ets/model/row-changes'

const row = (key: string, version = '1') => ({ key, version })

// What the lazily built chat list is told as its rows change.
describe('the chat list\'s row changes', () => {
  it('tells of rows added at the end and rows changed in place, one by one', () => {
    expect(rowChanges([row('a'), row('b')], [row('a'), row('b', '2'), row('c'), row('d')])).toEqual({ reload: false, changed: [1], added: [2, 3] })
    expect(rowChanges([row('a')], [row('a')])).toEqual({ reload: false, changed: [], added: [] })
    expect(rowChanges([], [row('a')])).toEqual({ reload: false, changed: [], added: [0] })
  })

  it('reads everything again when a row goes, rows move, or older ones come in front', () => {
    expect(rowChanges([row('a'), row('b')], [row('a')]).reload).toBe(true)
    expect(rowChanges([row('a'), row('b')], [row('b'), row('a')]).reload).toBe(true)
    expect(rowChanges([row('b')], [row('a'), row('b')]).reload).toBe(true)
    // The working line at the end turning into a reply: its key changes in place.
    expect(rowChanges([row('a'), row('working')], [row('a'), row('reply'), row('working')]).reload).toBe(true)
  })
})

describe('the chat list\'s keys', () => {
  it('keeps the keys that are their own and numbers the repeats', () => {
    expect(uniqueKeys(['a', 'b', 'c'])).toEqual(['a', 'b', 'c'])
    expect(uniqueKeys(['a', 'b', 'a', 'a'])).toEqual(['a', 'b', 'a~1', 'a~2'])
    expect(uniqueKeys([])).toEqual([])
  })
  it('gives the same keys when the same rows are read again, so they are not taken for changes', () => {
    const rows = ['a', 'a', 'b'].map((key: string) => ({ key, version: '1' }))
    const once = uniqueKeys(rows.map((row) => row.key)).map((key, index) => ({ key, version: rows[index].version }))
    const again = uniqueKeys(rows.map((row) => row.key)).map((key, index) => ({ key, version: rows[index].version }))
    expect(rowChanges(once, again)).toEqual({ reload: false, changed: [], added: [] })
  })
})
