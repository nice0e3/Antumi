import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown, { type Components } from 'react-markdown'
import { describe, expect, it, vi } from 'vitest'
import { codeBlockOf, type CodeBlock } from './markdown-code-block'
import { fileRehypePlugins, fileRemarkPlugins } from './components/FileMarkdown'

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
})

function inspectBlocks(markdown: string): CodeBlock[] {
  const blocks: CodeBlock[] = []
  const pre: Components['pre'] = ({ node, children }) => {
    blocks.push(codeBlockOf(node))
    return createElement('pre', null, children)
  }
  renderToStaticMarkup(createElement(Markdown, {
    remarkPlugins: fileRemarkPlugins,
    rehypePlugins: fileRehypePlugins,
    components: { pre }
  }, markdown))
  return blocks
}

describe('codeBlockOf', () => {
  it('reads standard fences and strips only one trailing newline', () => {
    expect(inspectBlocks('```js\nconst ready = true\n```')).toEqual([
      { language: 'js', source: 'const ready = true', diagram: false, boxDiagram: false }
    ])
  })

  it('reconstructs highlighted TypeScript source across hljs spans', () => {
    expect(inspectBlocks('```ts\nexport function add(a: number, b: number): number {\n  return a + b\n}\n```')).toEqual([
      { language: 'ts', source: 'export function add(a: number, b: number): number {\n  return a + b\n}', diagram: false, boxDiagram: false }
    ])
  })

  it('preserves ampersands, angle brackets and internal blank lines verbatim', () => {
    const code = 'const ok = a < b && b > c\n\nconst tag = "<div>&amp;</div>"'
    expect(inspectBlocks(`\`\`\`ts\n${code}\n\`\`\``)).toEqual([
      { language: 'ts', source: code, diagram: false, boxDiagram: false }
    ])
  })

  it('copies full text for raw HTML <pre> with mixed children and keeps them out of diagram renderers', () => {
    expect(inspectBlocks('<pre>$ npm i <code>antumi</code>\n# done</pre>')).toEqual([
      { language: null, source: '$ npm i antumi\n# done', diagram: false, boxDiagram: false }
    ])
    expect(inspectBlocks('<pre><code>a</code>\n<code>b</code></pre>')).toEqual([
      { language: null, source: 'a\nb', diagram: false, boxDiagram: false }
    ])
    expect(inspectBlocks('<pre>$ <code class="language-mermaid">graph TD\n  A --> B</code></pre>')).toEqual([
      { language: 'mermaid', source: '$ graph TD\n  A --> B', diagram: false, boxDiagram: false }
    ])
    expect(inspectBlocks('<pre><code class="language-mermaid">graph TD</code>\n<code>extra</code></pre>')).toEqual([
      { language: 'mermaid', source: 'graph TD\nextra', diagram: false, boxDiagram: false }
    ])
  })

  it('copies all text for a bare <pre> without a <code> child', () => {
    expect(inspectBlocks('<pre>line 1\nline 2</pre>')).toEqual([
      { language: null, source: 'line 1\nline 2', diagram: false, boxDiagram: false }
    ])
  })

  it('handles empty code fences with or without a language', () => {
    expect(inspectBlocks('```\n```\n\n```ts\n```')).toEqual([
      { language: null, source: '', diagram: false, boxDiagram: false },
      { language: 'ts', source: '', diagram: false, boxDiagram: false }
    ])
  })

  it('marks case-insensitive Mermaid fences as diagrams', () => {
    expect(inspectBlocks('```Mermaid\ngraph TD\n  A --> B\n```')).toEqual([
      { language: 'Mermaid', source: 'graph TD\n  A --> B', diagram: true, boxDiagram: false }
    ])
  })

  it('marks sanitized raw HTML <pre><code class="language-mermaid"> as a diagram', () => {
    expect(inspectBlocks('<pre><code class="language-mermaid">graph TD\n  A --&gt; B</code></pre>')).toEqual([
      { language: 'mermaid', source: 'graph TD\n  A --> B', diagram: true, boxDiagram: false }
    ])
    expect(inspectBlocks('<pre>\n<code class="language-mermaid">graph TD\n  A --&gt; B</code>\n</pre>')).toEqual([
      { language: 'mermaid', source: 'graph TD\n  A --> B', diagram: true, boxDiagram: false }
    ])
  })

  it('marks plain/text framed Unicode box diagrams as boxDiagram while excluding code and file trees', () => {
    const box = '┌──────┐\n│ Core │\n└──────┘'
    const tree = 'root/\n├── a.ts\n└── b.ts'
    expect(inspectBlocks(`\`\`\`text\n${box}\n\`\`\`\n\n\`\`\`\n${box}\n\`\`\`\n\n\`\`\`ts\n${box}\n\`\`\`\n\n\`\`\`text\n${tree}\n\`\`\``)).toEqual([
      { language: 'text', source: box, diagram: false, boxDiagram: true },
      { language: null, source: box, diagram: false, boxDiagram: true },
      { language: 'ts', source: box, diagram: false, boxDiagram: false },
      { language: 'text', source: tree, diagram: false, boxDiagram: false }
    ])
  })

  it('preserves line breaks from <br> elements inside raw HTML <pre> blocks', () => {
    expect(inspectBlocks('<pre>echo one<br>echo two</pre>')).toEqual([
      { language: null, source: 'echo one\necho two', diagram: false, boxDiagram: false }
    ])
    expect(inspectBlocks('<pre><code>a<br/>b</code></pre>')).toEqual([
      { language: null, source: 'a\nb', diagram: false, boxDiagram: false }
    ])
    expect(inspectBlocks('<pre><code class="language-mermaid">graph TD<br>  A --&gt; B</code></pre>')).toEqual([
      { language: 'mermaid', source: 'graph TD\n  A --> B', diagram: true, boxDiagram: false }
    ])
  })
})
