import { useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { isDiagramClickActivation } from '../diagram-view'
import { t } from '../i18n'
import type { Point } from '../image-view'
import { renderBoxDiagramSvg } from '../markdown-box-diagram'
import { CopyButton } from './CopyButton'
import { DiagramViewer } from './DiagramViewer'

type DiagramCssVars = CSSProperties & { '--diagram-w'?: string }
const WIDE_DIAGRAM_PX = 760
const TALL_DIAGRAM_PX = 620

// Renders a Unicode box-drawing diagram (┌─┐│└─┘) as a crisp, cell-aligned vector SVG with
// 100%/fit sizing, source toggle, verbatim copy, and click-to-zoom fullscreen viewer.
export function ChatBoxDiagram({
  language,
  source,
  code
}: {
  language: string | null
  source: string
  code: ReactNode
}) {
  const rendered = useMemo(() => renderBoxDiagramSvg(source), [source])
  const [showSource, setShowSource] = useState(false)
  const [actualSize, setActualSize] = useState(false)
  const [viewerOpen, setViewerOpen] = useState(false)
  const pointerDownRef = useRef<Point | null>(null)

  if (!rendered) {
    return (
      <div className="chat-code">
        <div className="chat-code-header">
          <span className="chat-code-language">{language ?? ''}</span>
          <span className="chat-code-actions">
            <CopyButton text={source} label={t('ChatContextMenu.copyCode')} />
          </span>
        </div>
        {code}
      </div>
    )
  }

  const label = t('ChatDiagram.boxDiagram')
  const isLarge = rendered.width > WIDE_DIAGRAM_PX || rendered.height > TALL_DIAGRAM_PX
  const figureStyle: DiagramCssVars = { '--diagram-w': `${rendered.width}px` }
  const openViewer = () => {
    window.getSelection()?.removeAllRanges()
    setViewerOpen(true)
  }

  return (
    <div className="chat-code chat-diagram chat-box-diagram">
      <div className="chat-code-header">
        <span className="chat-code-language">{language || 'diagram'}</span>
        <span className="chat-code-actions">
          {!showSource && (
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
          <button type="button" className="chat-diagram-toggle" onClick={() => setShowSource((prev) => !prev)}>
            {showSource ? t('ChatDiagram.viewImage') : t('ChatDiagram.viewSource')}
          </button>
          <CopyButton text={source} label={t('ChatContextMenu.copyCode')} />
        </span>
      </div>
      {!showSource
        ? (
          <div className="chat-diagram-figure-wrap">
            <div
              className="chat-diagram-figure chat-box-diagram-figure"
              data-fit={actualSize ? 'actual' : 'readable'}
              style={figureStyle}
              role="button"
              tabIndex={0}
              title={t('ChatDiagram.clickToZoom')}
              aria-label={`${label} · ${t('ChatDiagram.zoomDiagram')}`}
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
              // Produced by pure renderBoxDiagramSvg with strict XML escaping of every text node.
              dangerouslySetInnerHTML={{ __html: rendered.svg }}
            />
            <span className="chat-diagram-zoom-hint" aria-hidden="true">
              {t('ChatDiagram.zoomDiagram')}
            </span>
          </div>
        )
        : code}
      {viewerOpen && createPortal(
        <DiagramViewer
          title={label}
          svg={rendered.svg}
          source={source}
          natural={{ width: rendered.width, height: rendered.height }}
          onClose={() => setViewerOpen(false)}
        />,
        document.body
      )}
    </div>
  )
}
