import { useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { useOccludesBrowser } from '../browser-occlusion'
import { exportableSvg } from '../diagram-export'
import {
  fitWidthView,
  initialDiagramView,
  minimapViewportRect,
  nextDoubleClickView,
  panByDelta,
  panToMinimapFraction,
  shouldShowMinimap,
  zoomToScale
} from '../diagram-view'
import { t } from '../i18n'
import { clampPan, FITTED, MAX_SCALE, MIN_SCALE, overhangs, scaleOf, ZOOM_STEP, zoomBy, type ImageView, type Point, type Size } from '../image-view'
import { CopyButton } from './CopyButton'
import { ZoomInIcon, ZoomOutIcon } from './icons'

// A wheel notch is about 100 pixels of delta; a trackpad pinch arrives as small ones with ctrlKey.
const WHEEL_ZOOM = 0.0015
const PINCH_ZOOM = 0.01
const ARROW_PAN_PX = 80
const ARROW_PAN_FAST_PX = 240
const MINIMAP_MAX_W = 164
const MINIMAP_MAX_H = 116

function downloadSvgFile(svg: string, title: string): void {
  const safeBase = title.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '') || 'diagram'
  const blob = new Blob([exportableSvg(svg)], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${safeBase}.svg`
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// Shared fullscreen interactive vector SVG viewer for Mermaid and box-drawing diagrams.
// Opens tall vertical diagrams at readable fit-width aligned to top, supports smooth wheel zoom,
// drag/arrow/PageUp-Down panning, 3-step double-click zoom, source toggle, SVG export, and minimap.
export function DiagramViewer({
  title,
  svg,
  source,
  natural,
  onClose
}: {
  title: string
  svg: string
  source: string
  natural: Size
  onClose: () => void
}) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const ids = useId()
  const stageRef = useRef<HTMLDivElement>(null)
  const minimapRef = useRef<HTMLDivElement>(null)
  const [stage, setStage] = useState<Size>({ width: 0, height: 0 })
  const [view, setView] = useState<ImageView>(FITTED)
  const [showSource, setShowSource] = useState(false)
  const [drag, setDrag] = useState<{ pointer: number; from: Point; pan: Point } | null>(null)
  const [minimapDrag, setMinimapDrag] = useState<number | null>(null)
  const initializedRef = useRef(false)
  const sizes = useRef({ natural, stage, showSource })
  sizes.current = { natural, stage, showSource }

  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) {
      element.showModal()
    }
    return () => element?.close()
  }, [])

  useEffect(() => {
    const element = stageRef.current
    if (!element) return
    const update = () => {
      const next = { width: element.clientWidth, height: element.clientHeight }
      setStage(next)
      if (!initializedRef.current && next.width > 0 && next.height > 0) {
        initializedRef.current = true
        setView(initialDiagramView(sizes.current.natural, next))
      }
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [showSource])

  useEffect(() => {
    const element = stageRef.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      const { natural: size, stage: box, showSource: viewingSource } = sizes.current
      if (viewingSource || size.width <= 0 || size.height <= 0) return
      event.preventDefault()
      if (event.shiftKey && !event.ctrlKey) {
        setView((prev) => panByDelta(prev, { x: -event.deltaX - event.deltaY, y: 0 }, size, box))
        return
      }
      const bounds = element.getBoundingClientRect()
      const at = { x: event.clientX - bounds.left - bounds.width / 2, y: event.clientY - bounds.top - bounds.height / 2 }
      const factor = Math.exp(-event.deltaY * (event.ctrlKey ? PINCH_ZOOM : WHEEL_ZOOM))
      setView((prev) => zoomBy(prev, factor, size, box, at))
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [showSource])

  const scale = scaleOf(view, natural, stage)
  const zoom = (factor: number) => setView((prev) => zoomBy(prev, factor, natural, stage))
  const fit = () => setView(FITTED)
  const fitWidth = () => setView(fitWidthView(natural, stage))
  const actualSize = () => setView(zoomToScale(FITTED, natural, stage, 1))
  const movable = overhangs(natural, stage, view)
  const showMinimap = !showSource && shouldShowMinimap(view, natural, stage)
  const minimapRect = showMinimap ? minimapViewportRect(view, natural, stage) : null

  const minimapBoxSize = (() => {
    if (natural.width <= 0 || natural.height <= 0) return { width: MINIMAP_MAX_W, height: MINIMAP_MAX_H }
    const ratio = Math.min(MINIMAP_MAX_W / natural.width, MINIMAP_MAX_H / natural.height)
    return {
      width: Math.max(56, Math.round(natural.width * ratio)),
      height: Math.max(40, Math.round(natural.height * ratio))
    }
  })()

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!movable || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    setDrag({ pointer: event.pointerId, from: { x: event.clientX, y: event.clientY }, pan: view.pan })
  }
  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag || drag.pointer !== event.pointerId) return
    const pan = { x: drag.pan.x + event.clientX - drag.from.x, y: drag.pan.y + event.clientY - drag.from.y }
    setView((prev) => ({ ...prev, pan: clampPan(pan, natural, stage, prev) }))
  }
  const handleDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const bounds = stageRef.current?.getBoundingClientRect()
    const at = bounds
      ? { x: event.clientX - bounds.left - bounds.width / 2, y: event.clientY - bounds.top - bounds.height / 2 }
      : { x: 0, y: 0 }
    setView((prev) => nextDoubleClickView(prev, natural, stage, at))
  }

  const jumpFromMinimap = (clientX: number, clientY: number) => {
    const box = minimapRef.current?.getBoundingClientRect()
    if (!box || box.width <= 0 || box.height <= 0) return
    const fx = (clientX - box.left) / box.width
    const fy = (clientY - box.top) / box.height
    setView((prev) => panToMinimapFraction(prev, natural, stage, { x: fx, y: fy }))
  }

  return (
    <dialog
      ref={dialog}
      className="image-viewer diagram-viewer"
      aria-labelledby={`${ids}-title`}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => event.target === dialog.current && onClose()}
      onKeyDown={(event) => {
        if (showSource) return
        const step = event.shiftKey ? ARROW_PAN_FAST_PX : ARROW_PAN_PX
        if (event.key === '+' || event.key === '=') {
          zoom(ZOOM_STEP)
        } else if (event.key === '-') {
          zoom(1 / ZOOM_STEP)
        } else if (event.key === '0') {
          fit()
        } else if (event.key === '1') {
          actualSize()
        } else if (event.key === 'w' || event.key === 'W') {
          fitWidth()
        } else if (event.key === 'ArrowUp') {
          event.preventDefault()
          setView((prev) => panByDelta(prev, { x: 0, y: step }, natural, stage))
        } else if (event.key === 'ArrowDown') {
          event.preventDefault()
          setView((prev) => panByDelta(prev, { x: 0, y: -step }, natural, stage))
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault()
          setView((prev) => panByDelta(prev, { x: step, y: 0 }, natural, stage))
        } else if (event.key === 'ArrowRight') {
          event.preventDefault()
          setView((prev) => panByDelta(prev, { x: -step, y: 0 }, natural, stage))
        } else if (event.key === 'PageUp') {
          event.preventDefault()
          setView((prev) => panByDelta(prev, { x: 0, y: Math.round(stage.height * 0.75) }, natural, stage))
        } else if (event.key === 'PageDown') {
          event.preventDefault()
          setView((prev) => panByDelta(prev, { x: 0, y: -Math.round(stage.height * 0.75) }, natural, stage))
        }
      }}
    >
      <header className="image-viewer-header">
        <span id={`${ids}-title`} className="image-viewer-title">{title}</span>
        <span className="image-viewer-name-static muted">{t('ChatDiagram.viewerHint')}</span>
        <button
          type="button"
          className="chat-diagram-toggle"
          onClick={() => setShowSource((prev) => !prev)}
        >
          {showSource ? t('ChatDiagram.viewImage') : t('ChatDiagram.viewSource')}
        </button>
        <button
          type="button"
          className="chat-diagram-toggle"
          onClick={() => downloadSvgFile(svg, title)}
        >
          {t('ChatDiagram.downloadSvg')}
        </button>
        <CopyButton text={source} label={t('ChatContextMenu.copyCode')} />
        <button type="button" className="icon-button" aria-label={t('BackdropPicker.close')} onClick={onClose}>
          ×
        </button>
      </header>
      {showSource
        ? (
          <div className="diagram-viewer-source-wrap">
            <pre className="diagram-viewer-source"><code>{source}</code></pre>
          </div>
        )
        : (
          <div
            ref={stageRef}
            className="image-viewer-stage diagram-viewer-stage"
            data-movable={movable || undefined}
            data-dragging={drag ? true : undefined}
            onPointerDown={startDrag}
            onPointerMove={moveDrag}
            onPointerUp={() => setDrag(null)}
            onPointerCancel={() => setDrag(null)}
            onDoubleClick={handleDoubleClick}
          >
            <div
              className="diagram-viewer-canvas"
              role="img"
              aria-label={title}
              style={{
                width: natural.width,
                height: natural.height,
                transform: `translate(-50%, -50%) translate(${view.pan.x}px, ${view.pan.y}px) scale(${scale})`
              }}
              // Safe SVG produced either by Mermaid (securityLevel strict) or renderBoxDiagramSvg (XML-escaped).
              dangerouslySetInnerHTML={{ __html: svg }}
            />
            {showMinimap && minimapRect && (
              <div
                ref={minimapRef}
                className="diagram-viewer-minimap"
                role="region"
                aria-label={t('ChatDiagram.minimapLabel')}
                style={{ width: minimapBoxSize.width, height: minimapBoxSize.height }}
                onPointerDown={(event) => {
                  event.stopPropagation()
                  if (event.button !== 0) return
                  event.currentTarget.setPointerCapture(event.pointerId)
                  setMinimapDrag(event.pointerId)
                  jumpFromMinimap(event.clientX, event.clientY)
                }}
                onPointerMove={(event) => {
                  if (minimapDrag !== event.pointerId) return
                  event.stopPropagation()
                  jumpFromMinimap(event.clientX, event.clientY)
                }}
                onPointerUp={(event) => {
                  if (minimapDrag === event.pointerId) {
                    event.stopPropagation()
                    setMinimapDrag(null)
                  }
                }}
                onPointerCancel={() => setMinimapDrag(null)}
                onDoubleClick={(event) => event.stopPropagation()}
              >
                <div
                  className="diagram-viewer-minimap-svg"
                  aria-hidden="true"
                  dangerouslySetInnerHTML={{ __html: svg }}
                />
                <div
                  className="diagram-viewer-minimap-viewport"
                  aria-hidden="true"
                  style={{
                    left: `${minimapRect.left * 100}%`,
                    top: `${minimapRect.top * 100}%`,
                    width: `${minimapRect.width * 100}%`,
                    height: `${minimapRect.height * 100}%`
                  }}
                />
              </div>
            )}
          </div>
        )}
      <footer className="image-viewer-footer">
        <div className="image-viewer-tools" role="toolbar" aria-label={t('ImageViewer.zoomAndRotate')}>
          <button
            type="button"
            className="icon-button"
            aria-label={t('ImageViewer.zoomOut')}
            data-tooltip={t('ImageViewer.zoomOut_1114')}
            disabled={showSource || scale <= MIN_SCALE}
            onClick={() => zoom(1 / ZOOM_STEP)}
          >
            <ZoomOutIcon />
          </button>
          <button
            type="button"
            className="image-viewer-scale"
            aria-label={t('ImageViewer.fitToWindow')}
            data-tooltip={t('ChatDiagram.fitWindowShortcut')}
            disabled={showSource}
            onClick={fit}
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={t('ChatImages.zoomIn')}
            data-tooltip={t('ImageViewer.zoomIn')}
            disabled={showSource || scale >= MAX_SCALE}
            onClick={() => zoom(ZOOM_STEP)}
          >
            <ZoomInIcon />
          </button>
          <span className="image-viewer-tools-gap" />
          <button
            type="button"
            className="image-viewer-scale"
            aria-label={t('ChatDiagram.fitWindowShortcut')}
            data-tooltip={t('ChatDiagram.fitWindowShortcut')}
            disabled={showSource}
            onClick={fit}
          >
            {t('ChatDiagram.fitWindow')}
          </button>
          <button
            type="button"
            className="image-viewer-scale"
            aria-label={t('ChatDiagram.fitWidthShortcut')}
            data-tooltip={t('ChatDiagram.fitWidthShortcut')}
            disabled={showSource}
            onClick={fitWidth}
          >
            {t('ChatDiagram.fitWidthLabel')}
          </button>
          <button
            type="button"
            className="image-viewer-scale"
            aria-label={t('ChatDiagram.actualSizeShortcut')}
            data-tooltip={t('ChatDiagram.actualSizeShortcut')}
            disabled={showSource}
            onClick={actualSize}
          >
            1:1
          </button>
        </div>
        <span className="muted">{`${Math.round(natural.width)} × ${Math.round(natural.height)}`}</span>
      </footer>
    </dialog>
  )
}
