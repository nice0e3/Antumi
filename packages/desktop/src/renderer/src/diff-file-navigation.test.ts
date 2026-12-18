import { describe, expect, it, vi } from 'vitest'
import type { ChangedFile } from '@antumi/protocol'
import {
  createDiffFileNavigation,
  flattenInspectorChanges,
  groupCommitFiles,
  orderedCommitFiles,
  ownsDiffNavigation,
  typingTarget
} from './diff-file-navigation'

const changed = (path: string): ChangedFile => ({
  path,
  oldPath: null,
  kind: 'modified',
  additions: 1,
  deletions: 0
})

describe('diff-file-navigation', () => {
  it('orders commit files by first-seen folder group matching CommitFiles', () => {
    const files = [
      changed('src/b.ts'),
      changed('README.md'),
      changed('src/a.ts'),
      changed('docs/guide.md'),
      changed('CHANGELOG.md')
    ]
    expect(groupCommitFiles(files).map(([folder, items]) => [folder, items.map((item) => item.path)])).toEqual([
      ['src', ['src/b.ts', 'src/a.ts']],
      ['', ['README.md', 'CHANGELOG.md']],
      ['docs', ['docs/guide.md']]
    ])
    expect(orderedCommitFiles(files)).toEqual([
      'src/b.ts',
      'src/a.ts',
      'README.md',
      'CHANGELOG.md',
      'docs/guide.md'
    ])
  })

  it('flattens multi-repo changes according to list vs tree view preference', () => {
    const groups = [
      { project: '/repo-a', files: [changed('z.ts'), changed('src/b.ts'), changed('src/a.ts')] },
      { project: '/repo-b', files: [changed('README.md'), changed('lib/index.ts')] }
    ]
    expect(flattenInspectorChanges(groups, 'list').map((item) => `${item.project}:${item.file}`)).toEqual([
      '/repo-a:z.ts',
      '/repo-a:src/b.ts',
      '/repo-a:src/a.ts',
      '/repo-b:README.md',
      '/repo-b:lib/index.ts'
    ])
    expect(flattenInspectorChanges(groups, 'tree').map((item) => `${item.project}:${item.file}`)).toEqual([
      '/repo-a:src/a.ts',
      '/repo-a:src/b.ts',
      '/repo-a:z.ts',
      '/repo-b:lib/index.ts',
      '/repo-b:README.md'
    ])
  })

  it('builds linear navigation and omits it for single or missing files', () => {
    const select = vi.fn()
    expect(createDiffFileNavigation(['only.ts'], 0, select)).toBeNull()
    expect(createDiffFileNavigation(['a.ts', 'b.ts'], -1, select)).toBeNull()

    const first = createDiffFileNavigation(['a.ts', 'b.ts', 'c.ts'], 0, select)
    expect(first?.index).toBe(0)
    expect(first?.total).toBe(3)
    expect(first?.onPrevious).toBeNull()
    first?.onNext?.()
    expect(select).toHaveBeenLastCalledWith('b.ts')

    const middle = createDiffFileNavigation(['a.ts', 'b.ts', 'c.ts'], 1, select)
    middle?.onPrevious?.()
    expect(select).toHaveBeenLastCalledWith('a.ts')
    middle?.onNext?.()
    expect(select).toHaveBeenLastCalledWith('c.ts')

    const last = createDiffFileNavigation(['a.ts', 'b.ts', 'c.ts'], 2, select)
    expect(last?.onNext).toBeNull()
    last?.onPrevious?.()
    expect(select).toHaveBeenLastCalledWith('b.ts')
  })

  it('leaves keys to text inputs, CodeMirror editors and xterm', () => {
    const originalElement = globalThis.Element
    class FakeElement extends EventTarget {
      constructor(private readonly match: (selector: string) => FakeElement | null, private readonly attrs: Record<string, string> = {}) {
        super()
      }
      closest(selector: string) { return this.match(selector) }
      getAttribute(name: string) { return this.attrs[name] ?? null }
    }
    vi.stubGlobal('Element', FakeElement)
    try {
      const textarea = new FakeElement((s) => (s.includes('textarea') ? textarea : null))
      const textInput = new FakeElement((s) => (s === 'input' ? textInput : null), { type: 'text' })
      const checkbox = new FakeElement((s) => (s === 'input' ? checkbox : null), { type: 'checkbox' })
      const terminal = new FakeElement((s) => (s.includes('.xterm') ? terminal : null))
      const editor = new FakeElement((s) => (s.includes('.cm-editor') ? editor : null))
      const button = new FakeElement(() => null)

      expect(typingTarget(textarea, null)).toBe(true)
      expect(typingTarget(textInput, null)).toBe(true)
      expect(typingTarget(terminal, null)).toBe(true)
      expect(typingTarget(editor, null)).toBe(true)
      expect(typingTarget(button, textarea)).toBe(true)
      expect(typingTarget(checkbox, null)).toBe(false)
      expect(typingTarget(button, null)).toBe(false)
    } finally {
      vi.stubGlobal('Element', originalElement)
    }
  })

  it('routes Alt+Arrow to the focused diff/panel when multiple FileDiffViews are visible', () => {
    const originalElement = globalThis.Element
    const allDiffs: FakeDomElement[] = []
    const fakeDoc = {
      querySelectorAll: () => allDiffs
    }
    class FakeDomElement extends EventTarget {
      ownerDocument = fakeDoc
      constructor(
        private readonly visible = true,
        private readonly closestMap: Record<string, FakeDomElement | null> = {},
        private readonly queryMap: Record<string, FakeDomElement | null> = {}
      ) {
        super()
      }
      getClientRects() { return this.visible ? [{}] : [] }
      closest(selector: string) { return this.closestMap[selector] ?? null }
      querySelector(selector: string) { return this.queryMap[selector] ?? null }
    }
    vi.stubGlobal('Element', FakeDomElement)
    try {
      const diffA = new FakeDomElement(true)
      const diffB = new FakeDomElement(true)
      const panelA = new FakeDomElement(true, {}, { '.file-diff[data-diff-nav]': diffA })
      const panelB = new FakeDomElement(true, {}, { '.file-diff[data-diff-nav]': diffB })
      const buttonInPanelA = new FakeDomElement(true, { '.side-panel': panelA })
      const buttonInDiffB = new FakeDomElement(true, { '.file-diff[data-diff-nav]': diffB, '.side-panel': panelB })
      const outside = new FakeDomElement(true)

      // Only diffA visible: outside focus falls back to diffA.
      allDiffs.push(diffA)
      expect(ownsDiffNavigation(diffA, outside, outside)).toBe(true)

      // Both diffA and diffB visible: route strictly by focused diff/panel, ignore ambiguous outside focus.
      allDiffs.push(diffB)
      expect(ownsDiffNavigation(diffA, buttonInPanelA, buttonInPanelA)).toBe(true)
      expect(ownsDiffNavigation(diffB, buttonInPanelA, buttonInPanelA)).toBe(false)
      expect(ownsDiffNavigation(diffA, buttonInDiffB, buttonInDiffB)).toBe(false)
      expect(ownsDiffNavigation(diffB, buttonInDiffB, buttonInDiffB)).toBe(true)
      expect(ownsDiffNavigation(diffA, outside, outside)).toBe(false)
      expect(ownsDiffNavigation(diffB, outside, outside)).toBe(false)
      // When target is body (outside) but activeElement is inside diffB, still routes to diffB.
      expect(ownsDiffNavigation(diffB, outside, buttonInDiffB)).toBe(true)
    } finally {
      vi.stubGlobal('Element', originalElement)
    }
  })
})
