import { t, tr } from '../i18n'
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { isDarkTheme, onThemeChange } from '../appearance'
import { tokenColor } from '../css-color'
import { isDiagramClickActivation } from '../diagram-view'
import type { Point } from '../image-view'
import { CopyButton } from './CopyButton'
import { DiagramViewer } from './DiagramViewer'

type Drawn = { svg: string; width: number; height: number } | { error: string }
type DiagramCssVars = CSSProperties & { '--diagram-w'?: string }

const FALLBACK_DIAGRAM_SIZE = { width: 800, height: 480 }
const WIDE_DIAGRAM_PX = 760
const TALL_DIAGRAM_PX = 620

let drawn = 0
// Mermaid is configured globally, so one diagram is drawn at a time, each with the colours of now.
let queue: Promise<unknown> = Promise.resolve()

// Mermaid lays a diagram out in a scratch element before handing back its SVG. Left in <body>, a
// tall one makes the page taller than the window for a moment, and the scroll bar that flashes up
// shifts the whole app sideways; a fixed element adds nothing to what the page can scroll.
let scratch: HTMLElement | null = null
function scratchArea(): HTMLElement {
  if (!scratch?.isConnected) {
    scratch = document.createElement('div')
    scratch.className = 'chat-diagram-scratch'
    scratch.setAttribute('aria-hidden', 'true')
    document.body.append(scratch)
  }
  return scratch
}

export function parseSvgDimensions(svg: string): { width: number; height: number } {
  const viewBox = /viewBox\s*=\s*["']\s*[-+\d.]+\s+[-+\d.]+\s+([\d.]+)\s+([\d.]+)\s*["']/i.exec(svg)
  if (viewBox) {
    const width = Number(viewBox[1])
    const height = Number(viewBox[2])
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      return { width: Math.ceil(width), height: Math.ceil(height) }
    }
  }
  const openTag = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? ''
  const w = /\bwidth\s*=\s*["']([\d.]+)(?:px)?["']/i.exec(openTag)
  const h = /\bheight\s*=\s*["']([\d.]+)(?:px)?["']/i.exec(openTag)
  const width = w ? Number(w[1]) : 0
  const height = h ? Number(h[1]) : 0
  if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
    return { width: Math.ceil(width), height: Math.ceil(height) }
  }
  return FALLBACK_DIAGRAM_SIZE
}

// Mermaid is large and few replies hold a diagram: it loads the first time one is drawn.
function draw(source: string): Promise<Drawn> {
  const next = queue.then(async (): Promise<Drawn> => {
    const { default: mermaid } = await import('mermaid')
    const font = getComputedStyle(document.body).fontFamily
    const surface = tokenColor('--surface')
    const fill = tokenColor('--fill')
    const bg = tokenColor('--bg')
    const border = tokenColor('--border')
    const text = tokenColor('--text')
    const textMuted = tokenColor('--text-muted')
    mermaid.initialize({
      startOnLoad: false,
      // A diagram that fails says so in the reply; Mermaid's own error picture would be left in <body>.
      suppressErrorRendering: true,
      // No scripts, links or raw HTML from the diagram's text: it comes from an agent.
      securityLevel: 'strict',
      htmlLabels: true,
      theme: 'base',
      fontFamily: font,
      flowchart: {
        useMaxWidth: false,
        padding: 18,
        nodeSpacing: 44,
        rankSpacing: 52,
        wrappingWidth: 320
      },
      sequence: { useMaxWidth: false, actorMargin: 44, messageMargin: 36 },
      state: { useMaxWidth: false, padding: 14 },
      er: { useMaxWidth: false, entityPadding: 14 },
      class: { useMaxWidth: false },
      gantt: { useMaxWidth: false },
      themeVariables: {
        darkMode: isDarkTheme(),
        fontFamily: font,
        fontSize: '14px',
        background: surface,
        mainBkg: surface,
        secondBkg: fill,
        primaryColor: surface,
        primaryTextColor: text,
        primaryBorderColor: textMuted,
        secondaryColor: fill,
        secondaryTextColor: text,
        secondaryBorderColor: border,
        tertiaryColor: bg,
        tertiaryTextColor: text,
        lineColor: textMuted,
        textColor: text,
        edgeLabelBackground: surface,
        labelBackground: surface,
        clusterBkg: fill,
        clusterBorder: border,
        noteBkgColor: fill,
        noteTextColor: text,
        noteBorderColor: border,
        actorBkg: surface,
        actorBorder: textMuted,
        actorTextColor: text,
        signalColor: textMuted,
        signalTextColor: text
      }
    })
    try {
      await mermaid.parse(source)
      const svg = (await mermaid.render(`chat-diagram-${++drawn}`, source, scratchArea())).svg
      const { width, height } = parseSvgDimensions(svg)
      return { svg, width, height }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  })
  queue = next.catch(() => {})
  return next
}

// A mermaid block in a reply, plan, or file preview, drawn; its source is a click away, large
// diagrams offer 100%/fit toggle, and deliberate clicking opens the shared SVG zoom viewer.
export function ChatDiagram({ source, code }: { source: string; code: ReactNode }) {
  const [rendered, setRendered] = useState<{ source: string; result: Drawn } | null>(null)
  const [showSource, setShowSource] = useState(false)
  const [actualSize, setActualSize] = useState(false)
  const [viewerOpen, setViewerOpen] = useState(false)
  const [theme, setTheme] = useState(0)
  const pointerDownRef = useRef<Point | null>(null)
  useEffect(() => onThemeChange(() => setTheme((n) => n + 1)), [])
  useEffect(() => {
    let live = true
    void draw(source).then((result) => { if (live) setRendered({ source, result }) })
    return () => { live = false }
  }, [source, theme])
  const result = rendered?.source === source ? rendered.result : null
  const failed = result !== null && 'error' in result
  const ready = result !== null && 'svg' in result
  const isLarge = ready && (result.width > WIDE_DIAGRAM_PX || result.height > TALL_DIAGRAM_PX)
  const figureStyle: DiagramCssVars | undefined = ready ? { '--diagram-w': `${result.width}px` } : undefined
  const openViewer = () => {
    window.getSelection()?.removeAllRanges()
    setViewerOpen(true)
  }

  return (
    <div className="chat-code chat-diagram">
      <div className="chat-code-header">
        <span className="chat-code-language">mermaid</span>
        <span className="chat-code-actions">
          {ready && !showSource && (
            <>
              <button type="button" className="chat-diagram-toggle" onClick={openViewer}>
                {t('ChatDiagram.zoomDiagram')}
              </button>
              {isLarge && (
                <button type="button" className="chat-diagram-toggle" onClick={() => setActualSize((prev) => !prev)}>
                  {actualSize ? t('ChatDiagram.fitWidth') : t('ChatDiagram.actualSize')}
                </button>
              )}
            </>
          )}
          {result && !failed && (
            <button type="button" className="chat-diagram-toggle" onClick={() => setShowSource(!showSource)}>
              {showSource ? t('ChatDiagram.viewImage') : t('ChatDiagram.viewSource')}
            </button>
          )}
          <CopyButton text={source} label={t('ChatContextMenu.copyCode')} />
        </span>
      </div>
      {ready && !showSource
        ? (
          <div className="chat-diagram-figure-wrap">
            <div
              className="chat-diagram-figure"
              data-fit={actualSize ? 'actual' : 'readable'}
              style={figureStyle}
              role="button"
              tabIndex={0}
              title={t('ChatDiagram.clickToZoom')}
              aria-label={`${t('ChatDiagram.mermaidDiagram')} · ${t('ChatDiagram.zoomDiagram')}`}
              onPointerDown={(event) => {
                pointerDownRef.current = { x: event.clientX, y: event.clientY }
              }}
              onClick={(event) => {
                const selected = window.getSelection()?.toString() ?? ''
                const activated = isDiagramClickActivation(
                  pointerDownRef.current,
                  { x: event.clientX, y: event.clientY },
                  selected
                )
                pointerDownRef.current = null
                if (activated) openViewer()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  openViewer()
                }
              }}
              // Mermaid's own sanitizer (securityLevel strict) has cleaned it.
              dangerouslySetInnerHTML={{ __html: result.svg }}
            />
            <span className="chat-diagram-zoom-hint" aria-hidden="true">
              {t('ChatDiagram.zoomDiagram')}
            </span>
          </div>
        )
        : (
          <>
            {failed && <p className="chat-diagram-error">{tr('ChatDiagram.couldNotRenderDiagramSource', { value1: result.error.split('\n')[0] })}</p>}
            {code}
          </>
        )}
      {viewerOpen && ready && createPortal(
        <DiagramViewer
          title={t('ChatDiagram.mermaidDiagram')}
          svg={result.svg}
          source={source}
          natural={{ width: result.width, height: result.height }}
          onClose={() => setViewerOpen(false)}
        />,
        document.body
      )}
    </div>
  )
}
