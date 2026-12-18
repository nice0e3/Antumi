import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CommentableDiff } from './components/DiffComments'
import { diffCommentDraft, forgetDiffCommentDrafts, resolveDiffCommentDraft, saveDiffCommentDraft } from './diff-comment-drafts'
import { diffRowId, diffRows } from './unified-diff'

const SAMPLE_PATCH = [
  'diff --git a/src/app.ts b/src/app.ts',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -1,3 +1,4 @@',
  ' const a = 1',
  '-const b = 2',
  '+const b = 3',
  '+const c = 4',
  ' export { a, b, c }',
  '@@ -10,2 +11,3 @@',
  ' function run() {',
  '+  return a + b + c',
  ' }'
].join('\n')

afterEach(() => {
  saveDiffCommentDraft('conv-1', 'src/app.ts', null)
  saveDiffCommentDraft('conv-1', 'src/other.ts', null)
  saveDiffCommentDraft('conv-2', 'src/app.ts', null)
})

describe('diff comment drafts', () => {
  it('stores drafts per conversation and diffKey and drops empty notes', () => {
    saveDiffCommentDraft('conv-1', 'src/app.ts', { originId: 'n2:+const b = 3', reachId: 'n3:+const c = 4', rowIds: ['n2:+const b = 3', 'n3:+const c = 4'], note: '先检查边界条件' })
    saveDiffCommentDraft('conv-2', 'src/app.ts', { originId: 'n2:+const b = 3', reachId: 'n2:+const b = 3', rowIds: ['n2:+const b = 3'], note: '另一个会话的评论' })

    expect(diffCommentDraft('conv-1', 'src/app.ts')).toEqual({
      originId: 'n2:+const b = 3',
      reachId: 'n3:+const c = 4', rowIds: ['n2:+const b = 3', 'n3:+const c = 4'],
      note: '先检查边界条件'
    })
    expect(diffCommentDraft('conv-2', 'src/app.ts')?.note).toBe('另一个会话的评论')
    expect(diffCommentDraft('conv-1', 'src/other.ts')).toBeNull()

    saveDiffCommentDraft('conv-1', 'src/app.ts', { originId: 'n2:+const b = 3', reachId: 'n3:+const c = 4', rowIds: ['n2:+const b = 3', 'n3:+const c = 4'], note: '' })
    expect(diffCommentDraft('conv-1', 'src/app.ts')).toBeNull()
    expect(diffCommentDraft('conv-2', 'src/app.ts')?.note).toBe('另一个会话的评论')
  })

  it('resolves anchored ranges within the same hunk and rejects missing or cross-hunk anchors', () => {
    const rows = diffRows(SAMPLE_PATCH)
    const ids = rows.map(diffRowId)
    const bAdded = ids.indexOf('n2:+const b = 3')
    const cAdded = ids.indexOf('n3:+const c = 4')
    const secondHunkLine = ids.indexOf('n12:+  return a + b + c')

    expect(resolveDiffCommentDraft({ originId: 'n2:+const b = 3', reachId: 'n3:+const c = 4', rowIds: ['n2:+const b = 3', 'n3:+const c = 4'] }, rows, ids)).toEqual({
      hunk: 0,
      origin: bAdded,
      reach: cAdded
    })
    expect(resolveDiffCommentDraft({ originId: 'n2:+const b = 3', reachId: 'n12:+  return a + b + c', rowIds: ['n2:+const b = 3', 'n12:+  return a + b + c'] }, rows, ids)).toBeNull()
    expect(secondHunkLine).toBeGreaterThan(cAdded)
    expect(resolveDiffCommentDraft({ originId: 'n99:+missing', reachId: 'n99:+missing', rowIds: ['n99:+missing'] }, rows, ids)).toBeNull()
  })

  it('shows the note for reselection when the lines inside its range change', () => {
    saveDiffCommentDraft('conv-1', 'src/app.ts', {
      originId: 'n2:+const b = 3',
      reachId: 'n4: export { a, b, c }',
      rowIds: ['n2:+const b = 3', 'n3:+const c = 4', 'n4: export { a, b, c }'],
      note: '请检查这个范围'
    })
    const html = renderToStaticMarkup(createElement(CommentableDiff, {
      patch: SAMPLE_PATCH.replace('+const c = 4', '+const c = 9'),
      path: 'src/app.ts',
      conversationId: 'conv-1',
      diffKey: 'src/app.ts'
    }))
    expect(html).toContain('value="请检查这个范围"')
    expect(html).not.toContain('data-picked')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>[^<]+<\/button>/)
  })

  it('cleans up only the deleted conversation', () => {
    const draft = { originId: 'n1:+x', reachId: 'n1:+x', rowIds: ['n1:+x'], note: 'draft' }
    saveDiffCommentDraft('conv-1', 'src/app.ts', draft)
    saveDiffCommentDraft('conv-1', 'src/other.ts', draft)
    saveDiffCommentDraft('conv-2', 'src/app.ts', draft)
    forgetDiffCommentDrafts('conv-1')
    expect(diffCommentDraft('conv-1', 'src/app.ts')).toBeNull()
    expect(diffCommentDraft('conv-1', 'src/other.ts')).toBeNull()
    expect(diffCommentDraft('conv-2', 'src/app.ts')).toEqual(draft)
  })

  it('restores valid drafts and skips malformed entries after module reload', async () => {
    const stored = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value)
    })
    try {
      localStorage.setItem('antumi.diff-comment-drafts', JSON.stringify({
        [JSON.stringify(['conv-reload', 'src/app.ts'])]: { originId: 'n2:+const b = 3', reachId: 'n2:+const b = 3', rowIds: ['n2:+const b = 3'], note: '重载后仍在' },
        [JSON.stringify(['conv-empty', 'src/app.ts'])]: { originId: 'n2:+const b = 3', reachId: 'n2:+const b = 3', rowIds: ['n2:+const b = 3'], note: '' },
        bad: { originId: 123 }
      }))
      vi.resetModules()
      const reloaded = await import('./diff-comment-drafts')
      expect(reloaded.diffCommentDraft('conv-reload', 'src/app.ts')).toEqual({
        originId: 'n2:+const b = 3',
        reachId: 'n2:+const b = 3', rowIds: ['n2:+const b = 3'],
        note: '重载后仍在'
      })
      expect(reloaded.diffCommentDraft('conv-empty', 'src/app.ts')).toBeNull()
      reloaded.saveDiffCommentDraft('conv-reload', 'src/app.ts', null)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('renders a persisted diff comment draft when CommentableDiff mounts again', () => {
    saveDiffCommentDraft('conv-1', 'src/app.ts', {
      originId: 'n2:+const b = 3',
      reachId: 'n3:+const c = 4', rowIds: ['n2:+const b = 3', 'n3:+const c = 4'],
      note: '切走文件后草稿还在'
    })
    const html = renderToStaticMarkup(createElement(CommentableDiff, {
      patch: SAMPLE_PATCH,
      path: 'src/app.ts',
      conversationId: 'conv-1',
      diffKey: 'src/app.ts'
    }))
    expect(html).toContain('diff-comment-draft')
    expect(html).toContain('value="切走文件后草稿还在"')
    expect(html).not.toContain('autofocus')
  })
})
