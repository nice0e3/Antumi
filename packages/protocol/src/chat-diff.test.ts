import { describe, expect, it } from 'vitest'
import { addedPatch, diffLines, editPatch } from './chat-diff'
import { diffCounts } from './tool-calls'

describe('chat-diff', () => {
  it('emits only changed lines with context for a whole-file edit instead of deleting and re-adding the file', () => {
    const original = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'
    const updated = Array.from({ length: 200 }, (_, i) => (i === 99 ? 'line 100 updated' : `line ${i + 1}`)).join('\n') + '\n'
    const patch = editPatch(original, updated)
    expect(patch).toBe([
      '@@',
      ' line 97',
      ' line 98',
      ' line 99',
      '-line 100',
      '+line 100 updated',
      ' line 101',
      ' line 102',
      ' line 103'
    ].join('\n'))
    expect(diffCounts([{ patch }])).toEqual({ added: 1, removed: 1 })
  })

  it('splits distant edits into separate hunks and merges nearby edits', () => {
    const base = Array.from({ length: 30 }, (_, i) => `row ${i + 1}`)
    const far = [...base]
    far[2] = 'row 3 changed'
    far[25] = 'row 26 changed'
    const farPatch = editPatch(base.join('\n'), far.join('\n'))
    expect(farPatch.match(/^@@$/gm)).toHaveLength(2)
    expect(diffCounts([{ patch: farPatch }])).toEqual({ added: 2, removed: 2 })

    const near = [...base]
    near[2] = 'row 3 changed'
    near[7] = 'row 8 changed'
    const nearPatch = editPatch(base.join('\n'), near.join('\n'))
    expect(nearPatch.match(/^@@$/gm)).toHaveLength(1)
    expect(diffCounts([{ patch: nearPatch }])).toEqual({ added: 2, removed: 2 })
  })

  it('handles empty, identical, pure insert/delete, CRLF, and trailing newlines without off-by-one counts', () => {
    expect(diffLines('')).toEqual([])
    expect(diffLines('a\nb\n')).toEqual(['a', 'b'])
    expect(diffLines('a\r\nb\r\n')).toEqual(['a', 'b'])
    expect(editPatch('same\n', 'same\n')).toBe('')
    expect(editPatch('same\r\n', 'same\n')).toBe('')
    expect(editPatch('', 'first\nsecond\n')).toBe('@@\n+first\n+second')
    expect(editPatch('gone\n', '')).toBe('@@\n-gone')
    expect(addedPatch('one\ntwo\n')).toBe('+one\n+two')
    expect(diffCounts([{ patch: addedPatch('one\ntwo\n') }])).toEqual({ added: 2, removed: 0 })
  })

  it('counts removed -- comments and added ++ lines inside hunks', () => {
    const patch = editPatch('select 1\n-- old sql comment\nfrom t\n', 'select 1\n++count\nfrom t\n')
    expect(patch).toContain('--- old sql comment')
    expect(patch).toContain('+++count')
    expect(diffCounts([{ patch }])).toEqual({ added: 1, removed: 1 })
  })

  it('falls back cleanly when a rewrite exceeds the Myers step cap', () => {
    const before = Array.from({ length: 1200 }, (_, i) => `old ${i}`).join('\n')
    const after = Array.from({ length: 1200 }, (_, i) => `new ${i}`).join('\n')
    const patch = editPatch(before, after)
    expect(diffCounts([{ patch }])).toEqual({ added: 1200, removed: 1200 })
  })
})
