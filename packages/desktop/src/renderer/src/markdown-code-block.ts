import type { ExtraProps } from 'react-markdown'
import { isBoxDiagram } from './markdown-box-diagram'

export type HastElement = NonNullable<ExtraProps['node']>
export type HastChild = HastElement['children'][number]

export type CodeBlock = {
  language: string | null
  source: string
  diagram: boolean
  boxDiagram: boolean
}

export function textOf(node: HastElement | HastChild): string {
  if (node.type === 'text') return node.value
  if (node.type === 'element' && node.tagName === 'br') return '\n'
  return 'children' in node ? node.children.map(textOf).join('') : ''
}

export function languageOf(code: HastElement | undefined): string | null {
  const classes = code?.properties.className
  const fence = Array.isArray(classes) ? classes.map(String).find((name) => name.startsWith('language-')) : undefined
  return fence ? fence.slice('language-'.length) : null
}

// Reads a rendered <pre> block: copies the full visible text across mixed children, and routes to
// Mermaid or box-drawing diagram renderers only when a single <code> element is the sole content.
export function codeBlockOf(node: HastElement | undefined): CodeBlock {
  const children = node?.children ?? []
  const code = children.find((child): child is HastElement => child.type === 'element' && child.tagName === 'code')
  const language = languageOf(code)
  const source = (node ? textOf(node) : '').replace(/\n$/, '')
  const onlyCode = code !== undefined && children.every((child) =>
    child === code || (child.type === 'text' && child.value.trim() === ''))
  const diagram = onlyCode && language?.toLowerCase() === 'mermaid'
  return {
    language,
    source,
    diagram,
    boxDiagram: onlyCode && !diagram && isBoxDiagram(language, source)
  }
}
