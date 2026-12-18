import { t, tr, useLocale } from '../i18n'
import { createContext, memo, useContext, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import Markdown, { defaultUrlTransform, type Components } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import rehypeRaw from 'rehype-raw'
import { rehypeMath, remarkChatHtml, remarkMathSyntax, remarkPlugins } from '../markdown-syntax'
import { codeBlockOf, type HastElement } from '../markdown-code-block'
import { remarkChatLinks } from '../markdown-links'
import { perform, showError, useCore, useFindFileSupported } from '../core-store'
import { canRevealFile, revealFile } from '../desktop-bridge'
import { openWebPage } from '../browser-state'
import { fileCandidates, fileReference, isAbsolutePath, isImagePath, linkTarget, previewUrl, type FileReference, type LinkTarget } from '../file-links'
import { CopyButton } from './CopyButton'
import { ChatCodeRun, ChatRunnable } from './ChatCodeRun'
import { ChatBoxDiagram } from './ChatBoxDiagram'
import { ChatDiagram } from './ChatDiagram'
import { blockCommand } from '../code-commands'
import { FILE_MANAGER, showChatFile, useFilePreviewSupported } from '../file-actions'
import { useChatFiles } from './ChatContextMenu'
import { ImageViewer, type ViewerImage } from './ImageViewer'
import { ExternalIcon } from './icons'
import { codexVisualizations, conversationReferenceId } from '@antumi/protocol'
import { ConversationReferenceLink } from './ConversationReferenceLink'
import { usePreferences } from '../preferences'
import { useMarkdownThemePacks } from '../markdown-theme-choices'
import { MarkdownSurface } from './MarkdownSurface'
import { ChatVisualization, type VisualizationScope } from './ChatVisualization'

// The folders a conversation works in, the primary first: where a file a reply names is looked for.
export const ChatRoots = createContext<readonly string[]>([])

// Files open in the chat inspector; outside a chat, or on older cores, they are revealed.
function FileLink({ reference, code = true, children }: { reference: FileReference; code?: boolean; children: ReactNode }) {
  const roots = useContext(ChatRoots)
  const searchable = useFindFileSupported()
  const scope = useChatFiles()
  const supported = useFilePreviewSupported()
  const candidates = fileCandidates(reference.path, roots)
  if ((!canRevealFile() && !(scope && supported)) || candidates.length === 0) return code ? <code>{children}</code> : <>{children}</>
  // A reply from a former workspace must keep resolving relative paths there.
  const target = scope && roots !== scope.roots && candidates.length === 1 ? { ...reference, path: candidates[0]! } : reference
  const reveal = async () => {
    if (scope) return showChatFile(scope, target)
    if (await revealFile(candidates)) return
    const found = searchable && roots.length > 0 && !isAbsolutePath(reference.path)
      ? await perform((rpc) => rpc.call('projects.findFile', { roots: [...roots], path: reference.path }))
      : null
    if (found && found.length > 0 && await revealFile(found)) return
    showError(t('ChatMarkdown.fileNotFound', { value1: reference.path }))
  }
  return (
    <button
      type="button"
      className={code ? 'chat-file-link' : 'chat-link'}
      title={scope && supported ? t('ChatMarkdown.preview', { value1: reference.path, value2: reference.line ? `:${reference.line}` : '' }) : t('ChatMarkdown.showIn', { FILE_MANAGER: FILE_MANAGER(), value2: reference.path })}
      data-file-path={target.path}
      data-file-line={reference.line ?? undefined}
      onClick={() => void reveal()}
    >
      {code ? <code>{children}</code> : children}
    </button>
  )
}

export type LocalImage = { path: string; src: string }

// An image file a reply names, read through main's preview protocol: one with an absolute path, or
// a relative one under the conversation's primary folder, where the agent works.
function localImage(target: LinkTarget | null, roots: readonly string[]): LocalImage | null {
  if (target?.kind !== 'file' || !isImagePath(target.path) || !canRevealFile()) return null
  const [path] = fileCandidates(target.path, roots)
  return path && isAbsolutePath(path) ? { path, src: previewUrl(path) } : null
}

function viewerImage(image: LocalImage): ViewerImage {
  return { id: image.src, name: image.path, width: 0, height: 0, src: image.src }
}

// The viewer is a modal of its own; portaled, it never ends up inside the paragraph that opened it.
export function LocalImageViewer({ images, index, onIndex, onClose }: {
  images: readonly LocalImage[]
  index: number
  onIndex: (index: number) => void
  onClose: () => void
}) {
  return createPortal(<ImageViewer images={images.map(viewerImage)} index={index} onIndex={onIndex} onClose={onClose} />, document.body)
}

function LocalImageStrip({ images }: { images: readonly LocalImage[] }) {
  const [viewing, setViewing] = useState<number | null>(null)
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set())
  return (
    <span className="chat-images chat-reply-images">
      {images.map((image, index) =>
        missing.has(image.src) ? (
          <span key={image.src} className="muted chat-image-missing" title={image.path}>{tr('ChatMarkdown.imageIsNoLongerAvailable', { value1: image.path.split(/[\\/]/).at(-1) })}</span>
        ) : (
          <span key={image.src} className="chat-image">
            <button type="button" className="chat-image-button" data-file-path={image.path} title={image.path} aria-label={t('ChatMarkdown.viewImage', { value1: image.path })} onClick={() => setViewing(index)}>
              <img src={image.src} alt="" draggable={false} onError={() => setMissing((current) => new Set(current).add(image.src))} />
            </button>
          </span>
        )
      )}
      {viewing !== null && <LocalImageViewer images={images} index={viewing} onIndex={setViewing} onClose={() => setViewing(null)} />}
    </span>
  )
}

function ImageLink({ image, children }: { image: LocalImage; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="chat-link" data-file-path={image.path} title={t('ChatMarkdown.viewImage', { value1: image.path })} onClick={() => setOpen(true)}>
        {children}
      </button>
      {open && <LocalImageViewer images={[image]} index={0} onIndex={() => {}} onClose={() => setOpen(false)} />}
    </>
  )
}

// Web links open in the browser, text files in the inspector, images in the viewer.
function ChatLink({ href, title, className, children }: { href?: string; title?: string; className?: string; children: ReactNode }) {
  const roots = useContext(ChatRoots)
  const conversationId = href ? conversationReferenceId(href) : null
  if (conversationId) return <ConversationReferenceLink id={conversationId}>{children}</ConversationReferenceLink>
  const target = href ? linkTarget(href) : null
  const image = localImage(target, roots)
  if (image) return <ImageLink image={image}>{children}</ImageLink>
  if (target?.kind === 'file') return <FileLink reference={target} code={false}>{children}</FileLink>
  const standalone = className?.split(' ').includes('chat-link-standalone')
  // The Harmony shell hosts its own browser, so a page opens in the app's own tab instead of a window.
  // Only a page: an obsidian link, a mailto or an anchor keeps the scheme the reply wrote.
  const page = typeof window !== 'undefined' && window.antumi?.platform === 'ohos' && target?.kind === 'web' ? target.href : null
  return <a href={href} title={title ?? href} className={className} target="_blank" rel="noreferrer" onClick={page ? (event) => { event.preventDefault(); void openWebPage(page) } : undefined}>{standalone ? <><span className="chat-web-link-label">{children}</span><ExternalIcon /></> : children}</a>
}

// An image a reply embeds. One on this machine is shown; one on the web is not fetched, which would
// tell its server the reply was read, but offered as a link.
function ReplyImage({ src, alt }: { src?: string; alt?: string }) {
  const roots = useContext(ChatRoots)
  const target = src ? linkTarget(src) : null
  const image = localImage(target, roots)
  if (image) return <LocalImageStrip images={[image]} />
  if (target?.kind === 'web') return <a href={target.href} title={target.href} target="_blank" rel="noreferrer">{tr('ChatMarkdown.image', { value1: alt || target.href })}</a>
  return <>{alt}</>
}

const streamingRehypePlugins = [rehypeRaw, rehypeMath]
const rehypePlugins = [...streamingRehypePlugins, rehypeHighlight]
const chatRemarkPlugins = [...remarkPlugins, remarkMathSyntax, remarkChatHtml, remarkChatLinks]

// Whether the text is final: a reply still streaming draws no diagram, it would redraw at every delta.
const ChatSettled = createContext(true)

// Blocks show their own linked images; a paragraph or list item looks only at its inline content.
const BLOCKS = new Set(['p', 'ul', 'ol', 'pre', 'blockquote', 'table', 'div'])

// The images a paragraph's links lead to, shown under it, so the link keeps its place in the sentence.
function LinkedImages({ node }: { node: HastElement | undefined }) {
  const roots = useContext(ChatRoots)
  const found = new Map<string, LocalImage>()
  const walk = (element: HastElement) => {
    for (const child of element.children) {
      if (child.type !== 'element' || BLOCKS.has(child.tagName)) continue
      const href = child.properties.href
      const image = child.tagName === 'a' && typeof href === 'string' ? localImage(linkTarget(href), roots) : null
      if (image) found.set(image.src, image)
      walk(child)
    }
  }
  if (node) walk(node)
  return found.size > 0 ? <LocalImageStrip images={[...found.values()]} /> : null
}

// react-markdown drops what it cannot tell is safe, a.ts:12 and file:// among it; a file is shown
// by Antumi rather than followed, so its link is kept, as is a note's, which main opens in Obsidian.
function urlTransform(url: string, windowsPaths: boolean): string {
  if (conversationReferenceId(url)) return url
  const kind = linkTarget(url)?.kind
  if (kind === 'file') {
    // Some replies put a bare drive path in a Markdown link with the leading slash of a file URL.
    return windowsPaths ? url.replace(/^\/(?=[a-z](?::|%3a)[\\/])/i, '') : url
  }
  return kind === 'app' ? url : defaultUrlTransform(url)
}

// A web link goes to the browser; a file's link and image are Antumi's to show. A code block
// carries its language and a copy button above it.
const components: Components = {
  a: ({ node: _node, href, title, className, children }) => <ChatLink href={href} title={title} className={className}>{children}</ChatLink>,
  img: ({ node: _node, src, alt }) => <ReplyImage src={typeof src === 'string' ? src : undefined} alt={alt} />,
  p: ({ node, ...props }) => (
    <>
      <p {...props} />
      <LinkedImages node={node} />
    </>
  ),
  li: ({ node, children, ...props }) => (
    <li {...props}>
      {children}
      <LinkedImages node={node} />
    </li>
  ),
  // Inline code is a string with no newline and no language; a block's always ends in one.
  code: ({ node: _node, className, children, ...props }) => {
    const reference = !className && typeof children === 'string' && !children.includes('\n') ? fileReference(children) : null
    return reference ? <FileLink reference={reference}>{children}</FileLink> : <code className={className} {...props}>{children}</code>
  },
  pre: ({ node, ...props }) => {
    const { language, source, diagram, boxDiagram } = codeBlockOf(node)
    const command = blockCommand(language, source)
    if (diagram) return <SettledDiagram source={source} code={<pre className="code__pre" {...props} />} />
    if (boxDiagram) return <SettledBoxDiagram language={language} source={source} code={<pre className="code__pre" {...props} />} />
    return (
      <div className="chat-code">
        <div className="chat-code-header">
          <span className="chat-code-language">{language ?? ''}</span>
          <span className="chat-code-actions">
            {command && <ChatCodeRun command={command} />}
            <CopyButton text={source} label={t('ChatContextMenu.copyCode')} />
          </span>
        </div>
        <pre className="code__pre" {...props} />
      </div>
    )
  }
}

function SettledDiagram({ source, code }: { source: string; code: ReactNode }) {
  return useContext(ChatSettled) ? <ChatDiagram source={source} code={code} /> : <div className="chat-code"><div className="chat-code-header"><span className="chat-code-language">mermaid</span></div>{code}</div>
}

function SettledBoxDiagram({ language, source, code }: { language: string | null; source: string; code: ReactNode }) {
  return useContext(ChatSettled)
    ? <ChatBoxDiagram language={language} source={source} code={code} />
    : <div className="chat-code"><div className="chat-code-header"><span className="chat-code-language">{language ?? ''}</span></div>{code}</div>
}

const transformWindowsUrl = (url: string) => urlTransform(url, true)
const transformPosixUrl = (url: string) => urlTransform(url, false)

type ChatMarkdownProps = {
  text: string
  highlight?: boolean
  runnable?: boolean
  visualization?: VisualizationScope
}

function sameVisualization(a: VisualizationScope | undefined, b: VisualizationScope | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.conversationId === b.conversationId && a.stageId === b.stageId)
}

function sameChatMarkdownProps(prev: ChatMarkdownProps, next: ChatMarkdownProps): boolean {
  return prev.text === next.text
    && prev.highlight === next.highlight
    && prev.runnable === next.runnable
    && sameVisualization(prev.visualization, next.visualization)
}

// A reply still streaming is left uncoloured: it would be highlighted again at every delta.
// runnable: its shell blocks may be run in the conversation's terminal (see ChatRunScope).
export const ChatMarkdown = memo(function ChatMarkdown({ text, highlight = true, runnable = false, visualization }: ChatMarkdownProps) {
  useLocale((state) => state.locale)
  const theme = usePreferences((state) => state.markdownTheme)
  const packs = useMarkdownThemePacks()
  const windowsPaths = useCore((state) => state.rpc?.home?.windows) ?? (globalThis.window?.antumi?.platform === 'win32')
  const transform = windowsPaths ? transformWindowsUrl : transformPosixUrl
  return (
    <MarkdownSurface theme={theme} packs={packs}>
      <ChatRunnable.Provider value={runnable}>
        <ChatSettled.Provider value={highlight}>
          {(visualization ? codexVisualizations(text, !highlight) : [{ kind: 'markdown' as const, text }]).map((part, index) => part.kind === 'visualization' && visualization
            ? <ChatVisualization key={`${index}:${part.reference.path}`} scope={visualization} reference={part.reference} />
            : part.kind === 'markdown' ? <Markdown key={index} remarkPlugins={chatRemarkPlugins} rehypePlugins={highlight ? rehypePlugins : streamingRehypePlugins} components={components} urlTransform={transform}>{part.text}</Markdown> : null)}
        </ChatSettled.Provider>
      </ChatRunnable.Provider>
    </MarkdownSurface>
  )
}, sameChatMarkdownProps)
