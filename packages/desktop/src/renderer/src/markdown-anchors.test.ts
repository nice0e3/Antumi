import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import { describe, expect, it, vi } from 'vitest'
import { findMarkdownAnchor, headingSlug, type AnchorElement } from './markdown-anchors'
import { fileRehypePlugins, fileRemarkPlugins, fileRemarkRehypeOptions } from './components/FileMarkdown'

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
})

function fakeElement(attrs: Record<string, string>): AnchorElement & { tag: string } {
  return {
    tag: attrs.tag ?? 'h2',
    getAttribute: (name: string) => attrs[name] ?? null
  }
}

function fakeRoot(elements: readonly (AnchorElement & { tag: string })[]) {
  return { querySelectorAll: () => elements }
}

describe('headingSlug', () => {
  it('generates GitHub-style slugs for Latin, punctuation, and CJK headings', () => {
    expect(headingSlug('Quick Start')).toBe('quick-start')
    expect(headingSlug('1. Setup & Run')).toBe('1-setup--run')
    expect(headingSlug('快速开始（macOS）')).toBe('快速开始macos')
    expect(headingSlug('API: foo_bar-baz')).toBe('api-foo_bar-baz')
    expect(headingSlug('???')).toBe('')
  })
})

describe('rehypeHeadingAnchors', () => {
  it('gives headings unique prefixed ids and keeps manual ones', () => {
    const html = renderToStaticMarkup(createElement(Markdown, {
      remarkPlugins: fileRemarkPlugins,
      remarkRehypeOptions: fileRemarkRehypeOptions,
      rehypePlugins: fileRehypePlugins
    }, '# Notes\n\n## Notes\n\n## Notes-1\n\n### Hello<br>World\n\n<a id="custom"></a>\n\n<h2 id="mine">Mine</h2>\n\n## ???'))
    expect(html).toContain('<h1 id="user-content-notes">Notes</h1>')
    expect(html).toContain('<h2 id="user-content-notes-1">Notes</h2>')
    expect(html).toContain('<h2 id="user-content-notes-1-1">Notes-1</h2>')
    expect(html).toContain('<h3 id="user-content-hello-world">Hello<br/>World</h3>')
    expect(html).toContain('id="user-content-custom"')
    expect(html).toContain('<h2 id="user-content-mine">Mine</h2>')
    expect(html).toContain('<h2>???</h2>')
  })
})

describe('findMarkdownAnchor', () => {
  it('finds prefixed ids by their bare name, encoded CJK and other case, and exact ids', () => {
    const quick = fakeElement({ tag: 'h2', id: 'user-content-quick-start' })
    const cjk = fakeElement({ tag: 'h2', id: 'user-content-快速开始' })
    const footnote = fakeElement({ tag: 'li', id: 'user-content-fn-1' })
    const root = fakeRoot([quick, cjk, footnote])

    expect(findMarkdownAnchor(root, '#quick-start')).toBe(quick)
    expect(findMarkdownAnchor(root, 'Quick-Start')).toBe(quick)
    expect(findMarkdownAnchor(root, '#%E5%BF%AB%E9%80%9F%E5%BC%80%E5%A7%8B')).toBe(cjk)
    expect(findMarkdownAnchor(root, '#fn-1')).toBe(footnote)
    expect(findMarkdownAnchor(root, '#user-content-fn-1')).toBe(footnote)
    expect(findMarkdownAnchor(root, '')).toBeNull()
    expect(findMarkdownAnchor(root, '#')).toBeNull()
    expect(findMarkdownAnchor(root, '#missing')).toBeNull()
    expect(findMarkdownAnchor(root, '#%E0%A4%A')).toBeNull()
  })

  it('prefers the prefixed id over an exact one', () => {
    const heading = fakeElement({ tag: 'h2', id: 'user-content-foo' })
    const literal = fakeElement({ tag: 'h2', id: 'foo' })
    expect(findMarkdownAnchor(fakeRoot([literal, heading]), '#foo')).toBe(heading)
  })
})
