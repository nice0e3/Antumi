import { t, tr, useLocale } from '../i18n'
import { createContext, useContext, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import Markdown, { type Components } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import type { ResolvedFile } from '@antumi/protocol'
import { rehypeMath, remarkFileGenerics, remarkMathSyntax, remarkPlugins } from '../markdown-syntax'
import { codeBlockOf } from '../markdown-code-block'
import { findMarkdownAnchor, rehypeHeadingAnchors } from '../markdown-anchors'
import { extractFrontmatter, type FrontmatterEntry } from '../markdown-frontmatter'
import { showChatFile } from '../file-actions'
import type { FileScope } from '../file-tabs'
import type { MarkdownThemeChoice } from '../markdown-theme-packs'
import { ChatBoxDiagram } from './ChatBoxDiagram'
import { ChatDiagram } from './ChatDiagram'
import { CopyButton } from './CopyButton'
import { ImageViewer } from './ImageViewer'
import { MarkdownSurface } from './MarkdownSurface'
import { readingStyle, useReadingStyle, type ReadingPreferences } from '../reading-style'
import { isAbsolutePath, isSafePreviewImagePath, linkTarget, previewUrl, urlPath, type FileReference } from '../file-links'

// Relative links and images belong to this document, including on Windows.
export function markdownFileReference(href: string, path: string): FileReference | null {
  const target = linkTarget(href)
  if (target?.kind !== 'file') return null
  if (isAbsolutePath(target.path)) return target
  const relative = target.path.split(/[\\/]/).map(encodeURIComponent).join('/')
  const resolved = linkTarget(new URL(relative, `file://${urlPath(path)}`).href)
  return resolved?.kind === 'file' ? { path: resolved.path, line: target.line } : null
}

type HastNode = {
  type: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

// Preserve verified local file targets across rehype-sanitize, which strips schemes like file:, C:, or app.ts:12.
function rehypePreserveFileLinks() {
  return (tree: HastNode): void => {
    const walk = (node: HastNode): void => {
      if (node.type === 'element' && node.properties) {
        delete node.properties.dataFileHref
        delete node.properties.dataFileSrc
        if (node.tagName === 'a' && typeof node.properties.href === 'string') {
          const href = node.properties.href.trim()
          if (linkTarget(href)?.kind === 'file') node.properties.dataFileHref = href
        }
        if (node.tagName === 'img' && typeof node.properties.src === 'string') {
          const src = node.properties.src.trim()
          const target = linkTarget(src)
          if (target?.kind === 'file' && isSafePreviewImagePath(target.path)) node.properties.dataFileSrc = src
        }
      }
      for (const child of node.children ?? []) walk(child)
    }
    walk(tree)
  }
}

export const fileRemarkPlugins = [...remarkPlugins, remarkFileGenerics, remarkMathSyntax]
const schema: typeof defaultSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    a: [...(defaultSchema.attributes?.a ?? []), 'dataFileHref'],
    img: [...(defaultSchema.attributes?.img ?? []), 'dataFileSrc'],
    blockquote: [...(defaultSchema.attributes?.blockquote ?? []), ['className', 'chat-alert'], ['dataAlert', 'note', 'tip', 'important', 'warning', 'caution']],
    code: [['className', /^language-./, 'math-inline', 'math-display']]
  }
}
const sanitizeFile = () => rehypeSanitize(schema)
export const fileRehypePlugins = [rehypeRaw, rehypePreserveFileLinks, rehypeHeadingAnchors, sanitizeFile, rehypeMath, rehypeHighlight]
// rehype-sanitize prefixes ids itself; a second prefix from remark-rehype would break footnote links.
export const fileRemarkRehypeOptions = { clobberPrefix: '' }

type FileMarkdownScope = {
  file: ResolvedFile
  scope: FileScope
  surface: RefObject<HTMLDivElement | null>
}

const FileMarkdownContext = createContext<FileMarkdownScope | null>(null)
// A zoom <button> may not go inside <a>, <summary> or <picture>; images there stay plain.
const InsideRestrictedImageParent = createContext(false)

function restricted(children: ReactNode): ReactNode {
  return <InsideRestrictedImageParent.Provider value={true}>{children}</InsideRestrictedImageParent.Provider>
}

function FileMarkdownImage({ path, src, alt, width, height }: {
  path: string
  src: string
  alt?: string
  width?: string | number
  height?: string | number
}) {
  const [openSrc, setOpenSrc] = useState<string | null>(null)
  const [missingSrc, setMissingSrc] = useState<string | null>(null)
  if (missingSrc === src) {
    return <span className="muted chat-image-missing" title={path}>{tr('ChatMarkdown.imageIsNoLongerAvailable', { value1: path.split(/[\\/]/).at(-1) || path })}</span>
  }
  const name = alt?.trim()
  return (
    <>
      <button
        type="button"
        className="file-markdown-image"
        title={t('FileImage.clickToViewFullImage')}
        aria-label={name ? t('FileImage.viewFullImage', { name }) : t('FileImage.clickToViewFullImage')}
        onClick={() => {
          // A click on a button keeps an earlier text selection, which would reopen the selection comment behind the viewer.
          window.getSelection()?.removeAllRanges()
          setOpenSrc(src)
        }}
      >
        <img src={src} alt={alt ?? ''} width={width} height={height} loading="lazy" draggable={false} onError={() => { setMissingSrc(src); setOpenSrc(null) }} />
      </button>
      {openSrc === src && createPortal(
        <ImageViewer images={[{ id: src, name: path, width: 0, height: 0, src }]} index={0} onIndex={() => {}} onClose={() => setOpenSrc(null)} />,
        document.body
      )}
    </>
  )
}

function FileFrontmatter({ entries, reading }: { entries: readonly FrontmatterEntry[]; reading?: ReadingPreferences }) {
  const savedReading = useReadingStyle()
  return (
    <details className="file-frontmatter" style={reading ? readingStyle(reading) : savedReading}>
      <summary className="file-frontmatter-summary">
        <span className="file-frontmatter-label">{t('FileMarkdown.frontmatter')}</span>
        <span className="file-frontmatter-keys">{entries.map((entry) => entry.key).join(', ')}</span>
      </summary>
      <dl className="file-frontmatter-list">
        {entries.map((entry) => (
          <div key={entry.key} className="file-frontmatter-row">
            <dt title={entry.key}>{entry.key}</dt>
            <dd>
              {entry.value.kind === 'list'
                ? <span className="file-frontmatter-tags">{entry.value.items.map((item, index) => <span key={`${index}:${item}`} className="file-frontmatter-tag">{item}</span>)}</span>
                : entry.value.text}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

function scrollToAnchor(surface: HTMLDivElement | null, fragment: string): void {
  if (!surface) return
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const behavior: ScrollBehavior = reduced ? 'auto' : 'smooth'
  const scroller = surface.closest('.file-markdown-scroll, .markdown-theme-preview')
  if (!fragment) {
    if (scroller) scroller.scrollTo({ top: 0, behavior })
    else surface.scrollIntoView({ behavior, block: 'start' })
    return
  }
  const target = findMarkdownAnchor(surface, fragment)
  if (!target) return
  if (scroller) {
    const top = scroller.scrollTop + target.getBoundingClientRect().top - scroller.getBoundingClientRect().top
    scroller.scrollTo({ top: Math.max(0, top), behavior })
    return
  }
  target.scrollIntoView({ behavior, block: 'start' })
}

// Module-level components so parent rerenders do not remount diagram components and reset their state.
const pre: Components['pre'] = ({ node, ...props }) => {
  const { language, source, diagram, boxDiagram } = codeBlockOf(node)
  if (diagram) return <ChatDiagram source={source} code={<pre className="code__pre" {...props} />} />
  if (boxDiagram) return <ChatBoxDiagram language={language} source={source} code={<pre className="code__pre" {...props} />} />
  return (
    <div className="chat-code">
      <div className="chat-code-header">
        <span className="chat-code-language">{language ?? ''}</span>
        <span className="chat-code-actions">
          <CopyButton text={source} label={t('ChatContextMenu.copyCode')} />
        </span>
      </div>
      <pre className="code__pre" {...props} />
    </div>
  )
}

const components: Components = {
  pre,
  a: ({ node, href, id, children, title, 'aria-label': ariaLabel, 'aria-describedby': ariaDescribedBy }) => {
    const context = useContext(FileMarkdownContext)
    const fileHref = typeof node?.properties.dataFileHref === 'string' ? node.properties.dataFileHref : undefined
    const legacyName = typeof node?.properties.name === 'string' ? node.properties.name : undefined
    const footnoteRef = node?.properties.dataFootnoteRef !== undefined ? '' : undefined
    const footnoteBackref = node?.properties.dataFootnoteBackref !== undefined ? '' : undefined
    const anchorId = id ?? legacyName
    const rawHref = href || fileHref
    const reference = context && rawHref ? markdownFileReference(rawHref, context.file.path) : null
    if (context && reference) {
      return <button type="button" id={anchorId} className="chat-link" title={reference.path} onClick={() => void showChatFile(context.scope, reference)}>{restricted(children)}</button>
    }
    if (href?.startsWith('#')) {
      return <a
        href={href}
        id={anchorId}
       
        title={title}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        data-footnote-ref={footnoteRef}
        data-footnote-backref={footnoteBackref}
        onClick={(event) => { event.preventDefault(); scrollToAnchor(context?.surface.current ?? null, href.slice(1)) }}
      >{restricted(children)}</a>
    }
    if (!href) {
      return <a id={anchorId} title={title}>{restricted(children)}</a>
    }
    return <a href={href} id={anchorId} title={title} target="_blank" rel="noreferrer">{restricted(children)}</a>
  },
  summary: ({ node: _node, children, ...props }) => <summary {...props}>{restricted(children)}</summary>,
  picture: ({ node: _node, children, ...props }) => <picture {...props}>{restricted(children)}</picture>,
  img: ({ node, src, alt, width, height }) => {
    const context = useContext(FileMarkdownContext)
    const inside = useContext(InsideRestrictedImageParent)
    const fileSrc = typeof node?.properties.dataFileSrc === 'string' ? node.properties.dataFileSrc : undefined
    const rawSrc = (typeof src === 'string' && src) || fileSrc
    const reference = context && rawSrc ? markdownFileReference(rawSrc, context.file.path) : null
    if (reference && isSafePreviewImagePath(reference.path)) {
      const url = previewUrl(reference.path)
      return inside
        ? <img src={url} alt={alt ?? ''} width={width} height={height} loading="lazy" draggable={false} />
        : <FileMarkdownImage path={reference.path} src={url} alt={alt} width={width} height={height} />
    }
    if (!inside && typeof src === 'string' && linkTarget(src)?.kind === 'web') {
      return <a href={src} target="_blank" rel="noreferrer">{alt || t('FileMarkdown.image')}</a>
    }
    return <span>{alt || t('FileMarkdown.image')}</span>
  }
}

export function FileMarkdown({ text, file, scope, theme = 'default', packs = [], reading }: { text: string; file: ResolvedFile; scope: FileScope; theme?: string; packs?: readonly MarkdownThemeChoice[]; reading?: ReadingPreferences }) {
  useLocale((state) => state.locale)
  const surface = useRef<HTMLDivElement>(null)
  const { entries: frontmatter, body } = useMemo(() => extractFrontmatter(text), [text])
  return <>
    {frontmatter.length > 0 && <FileFrontmatter entries={frontmatter} reading={reading} />}
    <MarkdownSurface ref={surface} className="file-markdown" theme={theme} packs={packs} reading={reading}>
      <FileMarkdownContext.Provider value={{ file, scope, surface }}>
        <Markdown remarkPlugins={fileRemarkPlugins} remarkRehypeOptions={fileRemarkRehypeOptions} rehypePlugins={fileRehypePlugins} components={components}>{body}</Markdown>
      </FileMarkdownContext.Provider>
    </MarkdownSurface>
  </>
}
