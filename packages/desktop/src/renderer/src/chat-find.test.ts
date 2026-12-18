import { describe, expect, it } from 'vitest'
import { nextFindIndex, targetFindIndex, textMatches } from './chat-find'

describe('chat text matching', () => {
  it('matches literal text without interpreting a regular expression', () => {
    expect(textMatches('a.b aXb a.b', 'a.b')).toEqual([{ start: 0, end: 3 }, { start: 8, end: 11 }])
    expect(textMatches('[a+b] and [a+b]', '[a+b]')).toEqual([{ start: 0, end: 5 }, { start: 10, end: 15 }])
    expect(textMatches('price: $x?', '$x?')).toEqual([{ start: 7, end: 10 }])
  })

  it('ignores case while retaining the original UTF-16 offsets', () => {
    expect(textMatches('İX x', 'x')).toEqual([{ start: 1, end: 2 }, { start: 3, end: 4 }])
    expect(textMatches('😀CHAT chat', 'chat')).toEqual([{ start: 2, end: 6 }, { start: 7, end: 11 }])
  })

  it('supports Chinese, spaces within phrases, and non-overlapping occurrences', () => {
    expect(textMatches('当前聊天：聊天', '聊天')).toEqual([{ start: 2, end: 4 }, { start: 5, end: 7 }])
    expect(textMatches('one two, one two', 'one two')).toHaveLength(2)
    expect(textMatches('aaaa', 'aa')).toEqual([{ start: 0, end: 2 }, { start: 2, end: 4 }])
  })

  it.each(['', '   ', '\n'])('does not create matches for a blank query (%j)', (query) => {
    expect(textMatches('chat content', query)).toEqual([])
  })
})

describe('chat find navigation', () => {
  it('wraps in both directions and handles an empty result set', () => {
    expect(nextFindIndex(2, 1, 3)).toBe(0)
    expect(nextFindIndex(0, -1, 3)).toBe(2)
    expect(nextFindIndex(0, 1, 1)).toBe(0)
    expect(nextFindIndex(0, -1, 0)).toBe(0)
  })
})

describe('chat find start', () => {
  // Entries hold the matches whose names they list; a match is named by its text node.
  const entry = (dataset: { entryKey?: string; user?: string; itemKind?: string }, holds: string[]) => ({ dataset, contains: (node: string) => holds.includes(node) })
  const chat = [
    entry({ entryKey: 'item:s/u:1', user: '', itemKind: 'user' }, ['a']),
    entry({ entryKey: 'item:s/r1', itemKind: 'assistant' }, ['b']),
    entry({ entryKey: 'item:s/t1', itemKind: 'tool' }, ['c']),
    entry({ entryKey: 'item:s/r2', itemKind: 'assistant' }, ['d', 'e']),
    entry({ entryKey: 'item:s/u:2', user: '', itemKind: 'user' }, ['f']),
    entry({ entryKey: 'item:s/r3', itemKind: 'assistant' }, ['g'])
  ]
  const ranges = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((startContainer) => ({ startContainer }))

  it('starts in the user message it was found in', () => {
    expect(targetFindIndex(ranges, chat, { entryKey: 'item:s/u:2', role: 'user' })).toBe(5)
  })

  it('starts in the last of the turn\'s replies that holds a match', () => {
    expect(targetFindIndex(ranges, chat, { entryKey: 'item:s/u:1', role: 'assistant' })).toBe(3)
    expect(targetFindIndex(ranges.filter((range) => range.startContainer !== 'd' && range.startContainer !== 'e'), chat, { entryKey: 'item:s/u:1', role: 'assistant' })).toBe(1)
    expect(targetFindIndex(ranges, chat, { entryKey: 'item:s/u:2', role: 'assistant' })).toBe(6)
  })

  it('waits while the turn is not in the chat or holds no match', () => {
    expect(targetFindIndex(ranges, chat, { entryKey: 'item:s/u:9', role: 'user' })).toBe(-1)
    expect(targetFindIndex([{ startContainer: 'c' }], chat, { entryKey: 'item:s/u:1', role: 'assistant' })).toBe(-1)
  })
})
