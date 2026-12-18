import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from 'react'
import { useBackgroundRest } from '../background-rest'
import { t } from '../i18n'
import { computeSafeBounds, DanmakuLaneAllocator, pickDanmakuSkin, type SafeBounds } from '../danmaku-lanes'
import type { DanmakuJumpTarget } from '../danmaku-events'
import {
  DANMAKU_FIXED_SIZES,
  DANMAKU_SIZE_SCALE,
  type DanmakuFixedSize,
  type DanmakuItemSkin,
  type DanmakuSizePreset,
  type DanmakuSkinMode
} from '../danmaku-preferences'
import type { DanmakuRenderItem } from '../danmaku-scheduler'
import { hideReason, rectOf } from '../pet-yield'
import { AgentIcon } from './icons'
import './danmaku-stage.css'

export type DanmakuStageHandle = {
  push(item: DanmakuRenderItem): boolean
  clear(): void
  visibleCount(): number
  // Nothing on screen, scrolling, popup or pinned.
  idle(): boolean
  // Fits the stage around the built-in browser and notes a menu or dialog; called by whoever
  // drives the stage, on the timer it already runs, rather than on one of the stage's own.
  measure(): void
  reskin(mode: DanmakuSkinMode): void
  dismissAwaiting(key: string): void
  updateAwaitingCount(key: string, queueMore: number): void
}

type MountedItem = DanmakuRenderItem & {
  tiltDeg: number
  itemScale: number
  y: number | null
}

const MAX_PINNED_PER_EDGE = 2
const MAX_POPUP_VISIBLE = 5
const PINNED_DURATION_MS = 5800
const AWAITING_DURATION_MS = 7200

function pickItemScale(preset: DanmakuSizePreset, lastSize: DanmakuFixedSize | null): { size: DanmakuFixedSize; scale: number } {
  if (preset !== 'mixed') return { size: preset, scale: DANMAKU_SIZE_SCALE[preset] }
  const pool = lastSize ? DANMAKU_FIXED_SIZES.filter((each) => each !== lastSize) : [...DANMAKU_FIXED_SIZES]
  const size = pool[Math.floor(Math.random() * pool.length)] ?? 'md'
  return { size, scale: DANMAKU_SIZE_SCALE[size] }
}

function scrollDurationMs(variant: DanmakuRenderItem['variant'], speedPct: number, stageWidth: number): number {
  const widthFactor = Math.max(0.75, Math.min(1.45, stageWidth / 960))
  const base = variant === 'spotlight' ? 10_600 : variant === 'progress' ? 10_200 : variant === 'highlight' ? 9_200 : 9_600
  return Math.round((base * widthFactor) / Math.max(0.5, speedPct / 100))
}

function popupDurationMs(variant: DanmakuRenderItem['variant'], speedPct: number): number {
  const base = variant === 'spotlight' ? 5_000 : variant === 'highlight' ? 4_600 : variant === 'progress' ? 4_400 : 3_900
  return Math.max(2_400, Math.min(6_800, Math.round(base / Math.max(0.6, speedPct / 100))))
}

function browserAvoidRects() {
  const rects = []
  for (const el of document.querySelectorAll('.browser-stage')) {
    const rect = rectOf(el)
    if (rect.right > rect.left && rect.bottom > rect.top) rects.push(rect)
  }
  return rects
}

function DanmakuBubble({
  item,
  stageWidth,
  stageHeight,
  areaPercent,
  fontSize,
  sizeScale,
  opacity,
  speed,
  paused,
  reduced,
  isPopup,
  allocator,
  onDone,
  onJump,
  onDismiss
}: {
  item: MountedItem
  stageWidth: number
  stageHeight: number
  areaPercent: number
  fontSize: number
  sizeScale: number
  opacity: number
  speed: number
  paused: boolean
  reduced: boolean
  isPopup: boolean
  allocator: DanmakuLaneAllocator
  onDone(id: string): void
  onJump?(target: DanmakuJumpTarget, itemId: string, awaitingKey?: string): void
  onDismiss?(awaitingKey: string, itemId: string): void
}) {
  const elRef = useRef<HTMLDivElement>(null)
  const animRef = useRef<Animation | null>(null)
  const doneRef = useRef(onDone)
  doneRef.current = onDone
  const [hoverPaused, setHoverPaused] = useState(false)
  const effectivelyPaused = paused || hoverPaused

  useLayoutEffect(() => {
    const el = elRef.current
    if (!el) return

    if (item.pinned !== null) {
      const enterY = item.pinned === 'bottom' ? 14 : -14
      const duration = item.awaitingKey ? AWAITING_DURATION_MS : PINNED_DURATION_MS
      const anim = el.animate(
        [
          { opacity: 0, transform: `translate3d(0, ${enterY}px, 0) scale(0.94)`, offset: 0 },
          { opacity: opacity / 100, transform: 'translate3d(0, 0, 0) scale(1)', offset: 0.08 },
          { opacity: opacity / 100, transform: 'translate3d(0, 0, 0) scale(1)', offset: 0.88 },
          { opacity: 0, transform: `translate3d(0, ${enterY * 0.5}px, 0) scale(0.97)`, offset: 1 }
        ],
        { duration, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' }
      )
      animRef.current = anim
      if (effectivelyPaused) anim.pause()
      anim.onfinish = () => doneRef.current(item.id)
      return () => {
        anim.onfinish = null
        anim.cancel()
        animRef.current = null
      }
    }

    if (isPopup) {
      const duration = popupDurationMs(item.variant, speed)
      const frames: Keyframe[] = reduced
        ? [
            { opacity: 0, offset: 0 },
            { opacity: opacity / 100, offset: 0.1 },
            { opacity: opacity / 100, offset: 0.86 },
            { opacity: 0, offset: 1 }
          ]
        : [
            { opacity: 0, transform: 'translate3d(0, -10px, 0) scale(0.95)', offset: 0 },
            { opacity: opacity / 100, transform: 'translate3d(0, 0, 0) scale(1)', offset: 0.11 },
            { opacity: opacity / 100, transform: 'translate3d(0, 0, 0) scale(1)', offset: 0.86 },
            { opacity: 0, transform: 'translate3d(0, -6px, 0) scale(0.98)', offset: 1 }
          ]
      const anim = el.animate(frames, { duration, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' })
      animRef.current = anim
      if (effectivelyPaused) anim.pause()
      anim.onfinish = () => doneRef.current(item.id)
      return () => {
        anim.onfinish = null
        anim.cancel()
        animRef.current = null
      }
    }

    const width = el.offsetWidth
    const duration = scrollDurationMs(item.variant, speed, stageWidth)
    const slot = allocator.allocate({
      stageWidth,
      stageHeight,
      areaPercent,
      fontSize,
      sizeScale,
      itemWidth: width,
      durationMs: duration,
      now: performance.now()
    })
    if (!slot) {
      doneRef.current(item.id)
      return
    }

    el.style.top = `${slot.y}px`
    const tilt = !reduced && item.skin === 'sticker' && item.variant !== 'spotlight' ? `${item.tiltDeg}deg` : '0deg'
    const anim = el.animate(
      [
        { transform: `translate3d(${stageWidth + 20}px, 0, 0) rotate(${tilt})` },
        { transform: `translate3d(${-width - 32}px, 0, 0) rotate(${tilt})` }
      ],
      { duration, easing: 'linear', fill: 'forwards' }
    )
    animRef.current = anim
    if (effectivelyPaused) anim.pause()
    anim.onfinish = () => doneRef.current(item.id)
    return () => {
      anim.onfinish = null
      anim.cancel()
      animRef.current = null
    }
  }, [item.id])

  useEffect(() => {
    const anim = animRef.current
    if (!anim) return
    if (effectivelyPaused) anim.pause()
    else anim.play()
  }, [effectivelyPaused])

  const itemStyle: (CSSProperties & Record<`--${string}`, string>) | undefined = item.pinned || isPopup
    ? undefined
    : { '--dm-scale': String(item.itemScale) }

  return (
    <div
      ref={elRef}
      className="danmaku-item"
      style={itemStyle}
      data-skin={item.skin}
      data-variant={item.variant}
      data-tone={item.tone}
      data-presentation={item.pinned ? 'pinned' : isPopup ? 'popup' : 'scroll'}
      data-pop={item.popAccent > 0 ? String(item.popAccent) : undefined}
      data-spark={item.spark ? 'true' : undefined}
    >
      {item.spark && item.variant === 'spotlight' && (
        <span className="danmaku-spark-icon" aria-hidden="true">✦</span>
      )}
      {item.agent && (
        <span className="danmaku-agent" aria-hidden="true">
          <AgentIcon agent={item.agent} />
        </span>
      )}
      {item.badge && <span className="danmaku-badge">{item.badge}</span>}
      {item.sourceLabel && <span className="danmaku-source">{item.sourceLabel}</span>}
      <span className="danmaku-text">{item.text}</span>
      {item.pinned && item.queueMore !== undefined && item.queueMore > 0 && (
        <span className="danmaku-queue-more">{t('Danmaku.awaitingMore', { count: item.queueMore })}</span>
      )}
      {item.pinned && item.jumpTarget && onJump && (
        <button
          type="button"
          className="danmaku-jump"
          onMouseEnter={() => setHoverPaused(true)}
          onMouseLeave={() => setHoverPaused(false)}
          onClick={(event) => {
            event.stopPropagation()
            if (item.jumpTarget) onJump(item.jumpTarget, item.id, item.awaitingKey)
          }}
        >
          {t('Danmaku.jumpView')}
        </button>
      )}
      {item.pinned && item.awaitingKey && onDismiss && (
        <button
          type="button"
          className="danmaku-dismiss"
          aria-label={t('Danmaku.dismiss')}
          title={t('Danmaku.dismiss')}
          onMouseEnter={() => setHoverPaused(true)}
          onMouseLeave={() => setHoverPaused(false)}
          onClick={(event) => {
            event.stopPropagation()
            if (item.awaitingKey) onDismiss(item.awaitingKey, item.id)
          }}
        >
          ×
        </button>
      )}
    </div>
  )
}

export function DanmakuStage({
  areaPercent,
  maxVisible,
  fontSize,
  sizePreset = 'mixed',
  opacity,
  speed,
  paused = false,
  reduced = false,
  contained = false,
  suspended = false,
  onJump,
  onDismiss,
  ref
}: {
  areaPercent: number
  maxVisible: number
  fontSize: number
  sizePreset?: DanmakuSizePreset
  opacity: number
  speed: number
  paused?: boolean
  reduced?: boolean
  contained?: boolean
  // Out of sight while the app cannot show it (settings), kept mounted so nothing is lost.
  suspended?: boolean
  onJump?(target: DanmakuJumpTarget, awaitingKey?: string): void
  onDismiss?(awaitingKey: string): void
  ref?: Ref<DanmakuStageHandle>
}) {
  const stageRef = useRef<HTMLDivElement>(null)
  const allocatorRef = useRef(new DanmakuLaneAllocator())
  const lastSizeRef = useRef<DanmakuFixedSize | null>(null)
  const sizePresetRef = useRef(sizePreset)
  sizePresetRef.current = sizePreset
  const resting = useBackgroundRest((s) => s.resting)
  const [items, setItems] = useState<MountedItem[]>([])
  const [hidden, setHidden] = useState(false)
  const [bounds, setBounds] = useState<SafeBounds>({ left: 0, top: 0, width: 960, height: 600, clippedRight: false })
  const itemsRef = useRef(items)
  itemsRef.current = items
  const boundsRef = useRef(bounds)
  boundsRef.current = bounds
  const areaPercentRef = useRef(areaPercent)
  areaPercentRef.current = areaPercent
  const maxVisibleRef = useRef(maxVisible)
  maxVisibleRef.current = maxVisible

  const measure = useCallback(() => {
    const el = stageRef.current
    if (contained) {
      if (!el) return
      setBounds({ left: 0, top: 0, width: el.clientWidth, height: el.clientHeight, clippedRight: false })
      return
    }
    const raw = computeSafeBounds({ width: window.innerWidth, height: window.innerHeight }, browserAvoidRects())
    // On macOS inset titlebars, start the overlay cleanly below the traffic-light window controls.
    const insetTop = document.documentElement.dataset.titlebar === 'inset' && !('fullscreen' in document.documentElement.dataset)
      ? 34
      : 0
    const next: SafeBounds = insetTop > 0 && raw.top < insetTop
      ? { ...raw, top: insetTop, height: Math.max(0, raw.height - (insetTop - raw.top)) }
      : raw
    setBounds((prev) =>
      prev.left === next.left && prev.top === next.top && prev.width === next.width && prev.height === next.height && prev.clippedRight === next.clippedRight
        ? prev
        : next
    )
    setHidden(hideReason(document) !== null)
  }, [contained])

  useEffect(() => {
    measure()
    const onResize = () => measure()
    window.addEventListener('resize', onResize)
    if (contained) {
      const observer = typeof ResizeObserver !== 'undefined' && stageRef.current ? new ResizeObserver(onResize) : null
      if (observer && stageRef.current) observer.observe(stageRef.current)
      return () => {
        window.removeEventListener('resize', onResize)
        observer?.disconnect()
      }
    }
    return () => window.removeEventListener('resize', onResize)
  }, [contained, measure])

  const remove = useCallback((id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id))
  }, [])

  // A confirmation that fades unanswered makes way for the next: left as the one in turn, it would
  // keep every later one off the screen.
  const handleFaded = useCallback((id: string) => {
    const awaitingKey = itemsRef.current.find((item) => item.id === id)?.awaitingKey
    remove(id)
    if (awaitingKey) onDismiss?.(awaitingKey)
  }, [onDismiss, remove])

  const handleJump = useCallback((target: DanmakuJumpTarget, itemId: string, awaitingKey?: string) => {
    remove(itemId)
    onJump?.(target, awaitingKey)
  }, [onJump, remove])

  const handleDismiss = useCallback((awaitingKey: string, itemId: string) => {
    remove(itemId)
    onDismiss?.(awaitingKey)
  }, [onDismiss, remove])

  useImperativeHandle(ref, () => ({
    push(item: DanmakuRenderItem): boolean {
      const current = itemsRef.current
      const isPopupItem = item.pinned === null && item.presentation === 'popup'
      if (!item.pinned && current.filter((each) => each.pinned === null).length >= maxVisibleRef.current) return false
      const tiltDeg = Number(((Math.random() * 2.8) - 1.4).toFixed(2))
      const pickedSize = pickItemScale(sizePresetRef.current, lastSizeRef.current)
      lastSizeRef.current = pickedSize.size
      const mounted: MountedItem = { ...item, tiltDeg, itemScale: pickedSize.scale, y: null }
      setItems((prev) => {
        if (!item.pinned) {
          if (!isPopupItem) return [...prev, mounted]
          // A full stack lets its oldest card go: a line refused here is one nobody ever sees.
          const usableHeight = Math.max(80, Math.floor((boundsRef.current.height * areaPercentRef.current) / 100) - 24)
          const maxPopups = Math.max(1, Math.min(maxVisibleRef.current, Math.floor(usableHeight / 46), MAX_POPUP_VISIBLE))
          const popups = prev.filter((each) => each.pinned === null && each.presentation === 'popup')
          return popups.length >= maxPopups
            ? [...prev.filter((each) => each.id !== popups[0]?.id), mounted]
            : [...prev, mounted]
        }
        // Only one serialized confirmation banner may ever occupy the stage at a time.
        const base = item.awaitingKey
          ? prev.filter((each) => !each.awaitingKey)
          : prev
        const sameEdge = base.filter((each) => each.pinned === item.pinned)
        // Never let a failed/summary banner evict an active confirmation banner.
        const victim = sameEdge.length >= MAX_PINNED_PER_EDGE
          ? (sameEdge.find((each) => !each.awaitingKey) ?? sameEdge[0])
          : undefined
        const trimmed = victim ? base.filter((each) => each.id !== victim.id) : base
        return [...trimmed, mounted]
      })
      return true
    },
    clear() {
      allocatorRef.current.reset()
      setItems([])
    },
    visibleCount() {
      return itemsRef.current.filter((each) => each.pinned === null).length
    },
    idle() {
      return itemsRef.current.length === 0
    },
    measure,
    reskin(mode: DanmakuSkinMode) {
      let last: DanmakuItemSkin | null = null
      setItems((prev) => prev.map((each) => {
        const skin = pickDanmakuSkin(mode, last)
        last = skin
        return { ...each, skin }
      }))
    },
    dismissAwaiting(key: string) {
      setItems((prev) => prev.some((each) => each.awaitingKey === key)
        ? prev.filter((each) => each.awaitingKey !== key)
        : prev)
    },
    updateAwaitingCount(key: string, queueMore: number) {
      setItems((prev) => prev.some((each) => each.awaitingKey === key && each.queueMore !== queueMore)
        ? prev.map((each) => (each.awaitingKey === key ? { ...each, queueMore } : each))
        : prev)
    }
  }), [measure])

  const shownHidden = !contained && (hidden || suspended)
  const effectivePaused = paused || (!contained && (resting || shownHidden))
  const scrolling = items.filter((item) => item.pinned === null && item.presentation === 'scroll')
  const popups = items.filter((item) => item.pinned === null && item.presentation === 'popup')
  const pinnedTop = items.filter((item) => item.pinned === 'top')
  const pinnedBottom = items.filter((item) => item.pinned === 'bottom')

  const sizeScale = sizePreset === 'mixed' ? 1.16 : DANMAKU_SIZE_SCALE[sizePreset]
  const stageStyle: CSSProperties & Record<`--${string}`, string> = {
    '--dm-size': `${fontSize}px`,
    '--dm-scale': String(sizeScale),
    '--dm-opacity': String(opacity / 100),
    '--dm-area': `${areaPercent}%`,
    '--dm-popup-top-offset': `${pinnedTop.length * 52}px`,
    ...(contained ? {} : {
      left: `${bounds.left}px`,
      top: `${bounds.top}px`,
      width: `${bounds.width}px`,
      height: `${bounds.height}px`
    })
  }

  return (
    <div
      ref={stageRef}
      className="danmaku-stage"
      data-contained={contained ? 'true' : undefined}
      data-hidden={shownHidden ? 'true' : undefined}
      data-clipped-right={!contained && bounds.clippedRight ? 'true' : undefined}
      style={stageStyle}
      aria-live="off"
    >
      {scrolling.map((item) => (
        <DanmakuBubble
          key={item.id}
          item={item}
          stageWidth={bounds.width}
          stageHeight={bounds.height}
          areaPercent={areaPercent}
          fontSize={fontSize}
          sizeScale={sizeScale}
          opacity={opacity}
          speed={speed}
          paused={effectivePaused}
          reduced={reduced}
          isPopup={false}
          allocator={allocatorRef.current}
          onDone={remove}
        />
      ))}

      {popups.length > 0 && (
        <div className="danmaku-popup-stack">
          {popups.map((item) => (
            <DanmakuBubble
              key={item.id}
              item={item}
              stageWidth={bounds.width}
              stageHeight={bounds.height}
              areaPercent={areaPercent}
              fontSize={fontSize}
              sizeScale={sizeScale}
              opacity={opacity}
              speed={speed}
              paused={effectivePaused}
              reduced={reduced}
              isPopup
              allocator={allocatorRef.current}
              onDone={remove}
            />
          ))}
        </div>
      )}

      {pinnedTop.length > 0 && (
        <div className="danmaku-pinned-top">
          {pinnedTop.map((item) => (
            <DanmakuBubble
              key={item.id}
              item={item}
              stageWidth={bounds.width}
              stageHeight={bounds.height}
              areaPercent={areaPercent}
              fontSize={fontSize}
              sizeScale={sizeScale}
              opacity={opacity}
              speed={speed}
              paused={effectivePaused}
              reduced={reduced}
              isPopup={false}
              allocator={allocatorRef.current}
              onDone={handleFaded}
              onJump={handleJump}
              onDismiss={handleDismiss}
            />
          ))}
        </div>
      )}

      {pinnedBottom.length > 0 && (
        <div className="danmaku-pinned-bottom">
          {pinnedBottom.map((item) => (
            <DanmakuBubble
              key={item.id}
              item={item}
              stageWidth={bounds.width}
              stageHeight={bounds.height}
              areaPercent={areaPercent}
              fontSize={fontSize}
              sizeScale={sizeScale}
              opacity={opacity}
              speed={speed}
              paused={effectivePaused}
              reduced={reduced}
              isPopup={false}
              allocator={allocatorRef.current}
              onDone={handleFaded}
              onJump={handleJump}
              onDismiss={handleDismiss}
            />
          ))}
        </div>
      )}
    </div>
  )
}
