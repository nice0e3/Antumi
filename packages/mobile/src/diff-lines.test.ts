import { describe, expect, it } from 'vitest'
import { addedPatch, editPatch } from '@antumi/protocol'
import { parseDiffLines } from './diff-lines'

describe('mobile diff line parsing', () => {
  it('strips unified diff file headers while keeping removed -- and added ++ code lines inside hunks', () => {
    const patch = [
      'diff --git a/query.sql b/query.sql',
      'index 1111111..2222222 100644',
      '--- a/query.sql',
      '+++ b/query.sql',
      '@@ -1,3 +1,3 @@',
      ' SELECT 1;',
      '--- old comment',
      '+++ counter',
      ' SELECT 2;',
      'diff --git a/next.sql b/next.sql',
      'index 3333333..4444444 100644',
      '--- a/next.sql',
      '+++ b/next.sql',
      '@@ -1 +1 @@',
      '--- removed line',
      '+++ added line'
    ].join('\n')

    expect(parseDiffLines(patch)).toEqual([
      { text: '@@ -1,3 +1,3 @@', kind: 'hunk' },
      { text: ' SELECT 1;', kind: 'context' },
      { text: '--- old comment', kind: 'removed' },
      { text: '+++ counter', kind: 'added' },
      { text: ' SELECT 2;', kind: 'context' },
      { text: '@@ -1 +1 @@', kind: 'hunk' },
      { text: '--- removed line', kind: 'removed' },
      { text: '+++ added line', kind: 'added' }
    ])
  })

  it('keeps no-newline markers without breaking hunk line counts', () => {
    const patch = [
      '--- a/a.lua',
      '+++ b/a.lua',
      '@@ -1 +1 @@',
      '--- old',
      '\\ No newline at end of file',
      '+++ new'
    ].join('\n')

    expect(parseDiffLines(patch)).toEqual([
      { text: '@@ -1 +1 @@', kind: 'hunk' },
      { text: '--- old', kind: 'removed' },
      { text: '\\ No newline at end of file', kind: 'context' },
      { text: '+++ new', kind: 'added' }
    ])
  })

  it('preserves -- and ++ lines in bare editPatch hunks and plain addedPatch output', () => {
    expect(parseDiffLines(editPatch('-- old note', '++ new note'))).toEqual([
      { text: '@@', kind: 'hunk' },
      { text: '--- old note', kind: 'removed' },
      { text: '+++ new note', kind: 'added' }
    ])

    expect(parseDiffLines(addedPatch('++ first\n-- second'))).toEqual([
      { text: '+++ first', kind: 'added' },
      { text: '+-- second', kind: 'added' }
    ])
  })

  it('strips git headers on binary diffs without hunks', () => {
    const patch = [
      'diff --git a/logo.png b/logo.png',
      'index 111..222 100644',
      'Binary files a/logo.png and b/logo.png differ'
    ].join('\n')

    expect(parseDiffLines(patch)).toEqual([
      { text: 'Binary files a/logo.png and b/logo.png differ', kind: 'context' }
    ])
  })
})
