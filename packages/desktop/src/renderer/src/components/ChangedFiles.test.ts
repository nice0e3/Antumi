import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ChangedFile, FolderChanges, RepoChanges } from '@antumi/protocol'
import { ChangedFiles, fetchFolderChanges, fetchTaskChanges, FileDiffView } from './Inspector'

const preference = vi.hoisted(() => ({ view: 'list' as 'list' | 'tree' }))
vi.mock('../preferences', () => ({ usePreferences: (select: (state: { changedFilesView: 'list' | 'tree'; diffLayout: 'auto' | 'unified' | 'split'; panelShortcuts: { version: 1 } }) => unknown) => select({ changedFilesView: preference.view, diffLayout: 'auto', panelShortcuts: { version: 1 } }), setPreference: () => {} }))

const file = (path: string, patch: Partial<ChangedFile> = {}): ChangedFile => ({ path, oldPath: null, kind: 'modified', additions: 39, deletions: 0, ...patch })
const render = (files: ChangedFile[]) => renderToStaticMarkup(createElement(ChangedFiles, { label: '未提交的改动', files, empty: '没有未提交的改动', onOpen: () => {} }))

describe('changed files', () => {
  it('lists the files open under a row that folds them, counts in their colours', () => {
    const html = render([file('a/DraftRepository.java'), file('docs/design.md', { kind: 'untracked', additions: null, deletions: null })])
    expect(html).toMatch(/^<details class="inspector-fold" open="">/)
    expect(html).toContain('<span class="chat-diff-added">+39</span> <span class="chat-diff-removed">−0</span>')
    expect(html).toContain('2 个文件')
    expect(html).toContain('新文件')
  })

  it('says so, with nothing to fold, when there are none', () => {
    const html = render([])
    expect(html).not.toContain('<details')
    expect(html).toContain('没有未提交的改动')
  })

  it('shows the files under their folders once switched to the tree', () => {
    preference.view = 'tree'
    try {
      const html = render([file('packages/core/src/task-store.ts'), file('CHANGELOG.md')])
      expect(html).toContain('<summary title="packages/core/src">')
      expect(html).toContain('<span class="changed-file-name">task-store.ts</span>')
      expect(html).toContain('aria-label="平铺显示"')
    } finally {
      preference.view = 'list'
    }
  })

  it('coalesces same-tick change reads per connection and reads fresh on the next tick', async () => {
    const folderResult: FolderChanges[] = [{ path: '/repo', branch: 'main', head: '1234567', commits: [], files: [] }]
    const repoResult: RepoChanges[] = [{ path: '/repo', branch: 'main', base: '1234567', commits: [], files: [] }]
    const folderCall = vi.fn(async () => folderResult)
    const taskCall = vi.fn(async () => repoResult)
    const folderRpc = { call: folderCall }
    const taskRpc = { call: taskCall }

    const [a, b] = await Promise.all([fetchFolderChanges(folderRpc, 'c1'), fetchFolderChanges(folderRpc, 'c1')])
    expect(a).toBe(folderResult)
    expect(b).toBe(folderResult)
    expect(folderCall).toHaveBeenCalledTimes(1)

    await fetchFolderChanges(folderRpc, 'c1')
    expect(folderCall).toHaveBeenCalledTimes(2)

    await Promise.all([fetchTaskChanges(taskRpc, 't1'), fetchTaskChanges(taskRpc, 't1')])
    expect(taskCall).toHaveBeenCalledTimes(1)
  })
})

describe('FileDiffView navigation', () => {
  const renderDiff = (navigation?: { index: number; total: number; onPrevious: (() => void) | null; onNext: (() => void) | null } | null) =>
    renderToStaticMarkup(createElement(FileDiffView, {
      file: 'src/app.ts',
      loadKey: 'k1',
      load: async () => ({ diff: '', truncated: false }),
      onBack: () => {},
      navigation
    }))

  it('omits file stepping controls when absent or only one file exists', () => {
    expect(renderDiff()).not.toContain('file-diff-nav')
    expect(renderDiff(null)).not.toContain('file-diff-nav')
    expect(renderDiff({ index: 0, total: 1, onPrevious: null, onNext: null })).not.toContain('file-diff-nav')
  })

  it('shows position and disables boundary buttons at the first and last file', () => {
    const first = renderDiff({ index: 0, total: 3, onPrevious: null, onNext: () => {} })
    expect(first).toContain('<span class="file-diff-count" aria-live="polite">1 / 3</span>')
    expect(first).toMatch(/aria-label="上一个文件"[^>]*disabled=""/)
    expect(first).not.toMatch(/aria-label="下一个文件"[^>]*disabled=""/)

    const last = renderDiff({ index: 2, total: 3, onPrevious: () => {}, onNext: null })
    expect(last).toContain('<span class="file-diff-count" aria-live="polite">3 / 3</span>')
    expect(last).not.toMatch(/aria-label="上一个文件"[^>]*disabled=""/)
    expect(last).toMatch(/aria-label="下一个文件"[^>]*disabled=""/)
  })
})
