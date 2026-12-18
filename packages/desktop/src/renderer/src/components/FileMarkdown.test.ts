import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { FileMarkdown, markdownFileReference } from './FileMarkdown'
import { MARKDOWN_THEMES } from '../markdown-themes'
import { MarkdownThemePack } from '../markdown-theme-packs'

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
})

const { copyText } = vi.hoisted(() => ({ copyText: vi.fn() }))
vi.mock('./CopyButton', async (importOriginal) => {
  const { CopyButton } = await importOriginal<typeof import('./CopyButton')>()
  return {
    CopyButton: (props: Parameters<typeof CopyButton>[0]) => {
      copyText(props.text)
      return createElement(CopyButton, props)
    }
  }
})

const render = (text: string, theme?: string, packs?: readonly MarkdownThemePack[]) => renderToStaticMarkup(createElement(FileMarkdown, {
  text,
  theme,
  packs,
  file: { path: '/project/docs/guide.md', root: '/project', relative: 'docs/guide.md', kind: 'file' },
  scope: { conversationId: 'chat', roots: ['/project'] }
}))

describe('Markdown file preview', () => {
  it('renders an installed theme through the same sanitized file renderer', () => {
    const pack = MarkdownThemePack.parse({ format: 'antumi-markdown-theme', version: 1, id: '5dde10ce-045e-42d5-b2d7-3510edf38fc1', name: 'Custom', base: 'quiet', css: 'h2 { border-left: 3px solid var(--md-primary-color); }' })
    const html = render('## Custom\n\n[Next](next.md)\n\n<script>alert(1)</script>', `user:${pack.id}`, [pack])
    expect(html).toContain('data-md-theme="quiet"')
    expect(html).toContain('data-md-scope=')
    expect(html).toContain('@scope')
    expect(html).toContain('title="/project/docs/next.md"')
    expect(html).not.toContain('<script')
    expect(render('# Fallback', `user:${pack.id}`)).toContain('data-md-theme="default"')
  })
  it.each(MARKDOWN_THEMES)('keeps GFM, highlighting and safe file links in the %s theme', (theme) => {
    const html = render('# Heading\n\n- [x] Read\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```js\nconst ready = true\n```\n\n[Next](next.md)\n\n<script>alert(1)</script>', theme)
    expect(html).toContain(`data-md-theme="${theme}"`)
    expect(html).toContain('<h1 id="user-content-heading">Heading</h1>')
    expect(html).toContain('type="checkbox"')
    expect(html).toContain('<table>')
    expect(html).toContain('hljs-keyword')
    expect(html).toContain('title="/project/docs/next.md"')
    expect(html).not.toContain('<script')
  })
  it('renders headings, tables, code and safe HTML used by README files', () => {
    const html = render('<div align="center">\n\n# Guide\n\n</div>\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```js\nconst ready = true\n```')
    expect(html).toContain('<h1 id="user-content-guide">Guide</h1>')
    expect(html).toContain('<table>')
    expect(html).toContain('hljs-keyword')
    expect(html).not.toContain('&lt;div')
  })

  it('keeps alerts, HTML line breaks and both forms of math through the file sanitizer', () => {
    const html = render('> [!TIP]\n> Let $K$ be a constant.<br>See below.\n\n$$E = mc^2$$\n\n$$\n\\frac{1}{2}\n$$')
    expect(html).toContain('class="chat-alert" data-alert="tip"')
    expect(html).toContain('<br/>See below.')
    expect(html).toContain('<mi>K</mi>')
    expect(html.match(/display="block"/g)).toHaveLength(2)
    expect(render('Vec<T> is generic.<BR>Next line.')).toContain('Vec&lt;T&gt; is generic.<br/>Next line.')
  })

  it('resolves local links and images against the document folder, including Windows and escaped filenames', () => {
    expect(markdownFileReference('../README.md#L12', '/project/docs/guide.md')).toEqual({ path: '/project/README.md', line: 12 })
    expect(markdownFileReference('images/a%20b.png', '/project/docs/guide.md')).toEqual({ path: '/project/docs/images/a b.png', line: null })
    expect(markdownFileReference('..\\README.md', 'C:\\project\\docs\\guide.md')).toEqual({ path: 'C:/project/README.md', line: null })
    expect(markdownFileReference('https://example.com/a', '/project/docs/guide.md')).toBeNull()
    expect(render('[Next](next.md)')).toContain('title="/project/docs/next.md"')
    expect(render('![Diagram](images/diagram.png)')).toContain('src="antumi-preview://file/project/docs/images/diagram.png"')
  })

  it('removes executable HTML, numeric schemes, control chars, forged attributes, and network share images', () => {
    const html = render([
      '<script>alert(1)</script>',
      '<iframe src="https://example.com"></iframe>',
      '<img src="images/a.png" onerror="alert(2)" />',
      '[bad](javascript:alert(3))',
      '[num-js](javascript:123)',
      '[num-data](data:123)',
      '[num-vb](vbscript:1)',
      '[num-tel](tel:12345)',
      '<a href="java&#x09;script:alert(4)">tab</a>',
      '<a href="  javascript:alert(5)">spaced</a>',
      '<a data-file-href="C:/secret.md">forged only</a>',
      '<a href="https://example.com" data-file-href="C:/secret.md">real web</a>',
      '<a href="file:///project/real.md" data-file-href="C:/secret.md">real file</a>',
      '<img data-file-src="C:/secret.png" alt="forged img" />',
      '<img src="https://example.com/badge.png" data-file-src="C:/secret.png" alt="Badge" />'
    ].join('\n\n'))
    expect(html).not.toMatch(/<script|<iframe|onerror|javascript:|vbscript:|alert\(|secret\.md|secret\.png|data-file-/)
    expect(html).not.toContain('src="https://example.com')
    expect(html).not.toContain('title="/project/docs/javascript"')
    expect(html).not.toContain('title="/project/docs/data"')
    expect(html).not.toContain('title="/project/docs/vbscript"')
    expect(html).not.toContain('title="/project/docs/tel"')
    expect(html).toContain('<a>num-js</a>')
    expect(html).toContain('<a>num-data</a>')
    expect(html).toContain('<a>tab</a>')
    expect(html).toContain('<a>forged only</a>')
    expect(html).toContain('<a href="https://example.com" target="_blank" rel="noreferrer">real web</a>')
    expect(html).toContain('title="/project/real.md">real file</button>')
    expect(html).toContain('<span>forged img</span>')
    expect(html).toContain('<a href="https://example.com/badge.png" target="_blank" rel="noreferrer">Badge</a>')

    const shares = render([
      '![Share1](file://evil.example/share/a.png)',
      '<img src="\\\\evil.example\\share\\b.png" alt="Share2" />',
      '![Share3](//evil.example/share/c.png)',
      '![Share4](\\\\\\\\evil.example\\\\share\\\\d.png)',
      '<img src="/\\evil.example/share/e.png" alt="Share5" />',
      '<img src="\\/evil.example\\share\\f.png" alt="Share6" />',
      '![Share7](/%5Cevil.example/share/g.png)',
      '![Share8](%5C/evil.example/share/h.png)',
      '![Share9](/a/..//evil.example/share/i.png)',
      '<img src="/a/../\\evil.example/share/j.png" alt="Share10" />',
      '![Share11](file:///a/..//evil.example/share/k.png)',
      '![Share12](/C:/../..//evil.example/share/l.png)'
    ].join('\n\n'))
    expect(shares).not.toContain('<img')
    expect(shares).not.toContain('antumi-preview://')
    expect(shares).not.toContain('href=')
    expect(shares).not.toContain('<button')
    for (const label of ['Share1', 'Share2', 'Share3', 'Share4', 'Share5', 'Share6', 'Share7', 'Share8', 'Share9', 'Share10', 'Share11', 'Share12']) {
      expect(shares).toContain(`<span>${label}</span>`)
    }
  })

  it('keeps manual anchors, GFM footnote back-links, and in-document links in rendered markup', () => {
    const html = render([
      '[Top](#) · [跳转](#快速开始) · [Custom](#custom) · [Legacy](#legacy) · [Manual](#manual-heading)',
      '',
      '## 快速开始',
      '',
      '<a id="custom"></a>',
      '',
      '<a name="legacy"></a>',
      '',
      '<h2 id="manual-heading">Manual</h2>',
      '',
      'See footnote[^1].',
      '',
      '[^1]: Footnote body.'
    ].join('\n'))
    expect(html).toContain('<a href="#">Top</a>')
    expect(html).toContain('<a href="#%E5%BF%AB%E9%80%9F%E5%BC%80%E5%A7%8B">跳转</a>')
    expect(html).not.toContain('target="_blank">跳转</a>')
    expect(html).toContain('<h2 id="user-content-快速开始">快速开始</h2>')
    expect(html).toContain('<a id="user-content-custom"></a>')
    expect(html).toContain('<a id="user-content-legacy"></a>')
    expect(html).toContain('<h2 id="user-content-manual-heading">Manual</h2>')
    expect(html).toContain('href="#fn-1" id="user-content-fnref-1"')
    expect(html).toContain('aria-describedby="user-content-footnote-label"')
    expect(html).toContain('data-footnote-ref=""')
    expect(html).toContain('id="user-content-fn-1"')
    expect(html).toContain('href="#fnref-1"')
    expect(html).toContain('aria-label="Back to reference 1"')
    expect(html).toContain('data-footnote-backref=""')
  })

  it('preserves file://, Windows drive, and slashless line-number links through sanitize', () => {
    const html = render([
      '[File URL](file:///project/README.md#L10)',
      '[Windows](C:/project/README.md)',
      '[WinBackslash](C:\\project\\README.md)',
      '[Line](app.ts:12)',
      '[Docker](Dockerfile:12)',
      '![Local](file:///project/docs/a.png)',
      '![WinImg](C:/project/docs/b.png)'
    ].join('\n\n'))
    expect(html).toContain('title="/project/README.md">File URL</button>')
    expect(html).toContain('title="C:/project/README.md">Windows</button>')
    expect(html).toContain('title="C:\\project\\README.md">WinBackslash</button>')
    expect(html).toContain('title="/project/docs/app.ts">Line</button>')
    expect(html).toContain('title="/project/docs/Dockerfile">Docker</button>')
    expect(html).toContain('src="antumi-preview://file/project/docs/a.png"')
    expect(html).toContain('src="antumi-preview://file/C:/project/docs/b.png"')
    expect(html).not.toContain('data-file-')
  })

  it('renders mermaid fences through ChatDiagram and adds a header with copy action to code blocks', () => {
    const html = render('```mermaid\ngraph TD\n  A --> B\n```\n\n```Mermaid\nsequenceDiagram\n  Alice->>Bob: Hi\n```\n\n```ts\nconst answer = 42\n```\n\n```\nplain text\n```')
    expect(html.match(/class="chat-code chat-diagram"/g)).toHaveLength(2)
    expect(html).toContain('<span class="chat-code-language">mermaid</span>')
    expect(html).toContain('A --&gt; B')
    expect(html).toContain('<span class="chat-code-language">ts</span>')
    expect(html).toContain('<span class="chat-code-language"></span>')
    expect(html).toContain('hljs-keyword')
    expect(html.match(/class="code__pre"/g)).toHaveLength(4)
    expect(html.match(/class="copy-button"/g)).toHaveLength(4)
  })

  it('keeps a trailing blank line in the text copied from Mermaid and regular fences', () => {
    copyText.mockClear()
    render('```mermaid\ngraph TD\n  A --> B\n\n```\n\n```text\nhello\n\n```')
    expect(copyText.mock.calls).toEqual([['graph TD\n  A --> B\n'], ['hello\n']])
  })

  it('wraps standalone local images in zoom buttons while keeping linked, summary, and picture images unnested', () => {
    const html = render([
      '![Diagram](images/diagram.png)',
      '![   ](images/blank-alt.png)',
      '[![Logo](images/logo.png)](https://example.com)',
      '[![RemoteBadge](https://example.com/badge.png)](https://example.com/docs)',
      '[![LocalLink](images/next.png)](next.md)',
      '<details><summary><img src="images/icon.png" alt="Icon" /> Summary</summary><img src="images/body.png" alt="Body" /></details>',
      '<picture><source media="(prefers-color-scheme: dark)" srcset="images/dark.png" /><img src="images/light.png" alt="Picture" /></picture>'
    ].join('\n\n'))
    expect(html.match(/class="file-markdown-image"/g)).toHaveLength(3)
    expect(html).toContain('aria-label="查看大图 Diagram"')
    expect(html).toContain('aria-label="点击查看大图"><img src="antumi-preview://file/project/docs/images/blank-alt.png"')
    expect(html).toContain('aria-label="查看大图 Body"')
    expect(html).toContain('href="https://example.com" target="_blank" rel="noreferrer"><img src="antumi-preview://file/project/docs/images/logo.png"')
    expect(html).toContain('href="https://example.com/docs" target="_blank" rel="noreferrer"><span>RemoteBadge</span></a>')
    expect(html).toContain('title="/project/docs/next.md"><img src="antumi-preview://file/project/docs/images/next.png"')
    expect(html).toContain('<summary><img src="antumi-preview://file/project/docs/images/icon.png"')
    expect(html).toContain('<picture><source media="(prefers-color-scheme: dark)" srcSet="images/dark.png"/><img src="antumi-preview://file/project/docs/images/light.png"')
    expect(html).not.toMatch(/<picture>[\s\S]*?<button/)
  })

  it('renders YAML frontmatter outside MarkdownSurface so custom @scope themes do not style it and escapes HTML', () => {
    const pack = MarkdownThemePack.parse({ format: 'antumi-markdown-theme', version: 1, id: '5dde10ce-045e-42d5-b2d7-3510edf38fc1', name: 'Scoped', base: 'quiet', css: 'dl { display: block; } div { display: block; }' })
    const html = render([
      '---',
      'name: my-skill',
      'description: <script>alert(1)</script>',
      'tags:',
      '  - alpha',
      '  - beta',
      '---',
      '',
      '# Guide'
    ].join('\n'), `user:${pack.id}`, [pack])
    expect(html).toContain('<details class="file-frontmatter"')
    expect(html.indexOf('<details class="file-frontmatter"')).toBeLessThan(html.indexOf('data-md-scope='))
    expect(html).toContain('<dt title="name">name</dt><dd>my-skill</dd>')
    expect(html).toContain('<dt title="description">description</dt><dd>&lt;script&gt;alert(1)&lt;/script&gt;</dd>')
    expect(html).toContain('<span class="file-frontmatter-tag">alpha</span>')
    expect(html).toContain('<span class="file-frontmatter-tag">beta</span>')
    expect(html).toContain('<h1 id="user-content-guide">Guide</h1>')
    expect(html).not.toContain('<h2>')
    expect(html).not.toContain('<script')
  })

  it('renders Unicode box-drawing diagrams as aligned vector SVGs with zoom/source controls and verbatim copy', () => {
    copyText.mockClear()
    const box = '┌────────┐\n│ 核心服务 │\n└────────┘'
    const tree = 'project/\n├── src/\n└── README.md'
    const html = render(`\`\`\`text\n${box}\n\n\`\`\`\n\n\`\`\`text\n${tree}\n\`\`\``)
    expect(html.match(/class="chat-code chat-diagram chat-box-diagram"/g)).toHaveLength(1)
    expect(html).toContain('class="box-diagram-svg"')
    expect(html).toContain('放大查看')
    expect(html).toContain('看源码')
    expect(html).toContain('>核心服务</text>')
    // Simple file tree stays a regular code block.
    expect(html).toContain('├── src/')
    expect(copyText.mock.calls).toEqual([[`${box}\n`], [tree]])
  })
})
