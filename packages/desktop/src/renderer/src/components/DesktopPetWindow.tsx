import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { create } from 'zustand'
import type { DesktopPetGeometry, PetEdge, PetMode, PetOverlayKind } from '../../../shared/desktop-pet'
import type { ActionableTarget } from '../attention'
import { useCore } from '../core-store'
import {
  dragDesktopPet,
  layoutDesktopPetOverlay,
  onDesktopPetAttention,
  onDesktopPetGeometry,
  onDesktopPetMainState,
  onDesktopPetMiniChanged,
  onDesktopPetPositionSaved,
  onDesktopPetViewing,
  sendDesktopPetAction,
  setDesktopPetInteractive,
  setDesktopPetMini,
  syncDesktopPet
} from '../desktop-bridge'
import { t, useLocale } from '../i18n'
import { deriveCompanionState, mergeDesktopPetUnseen, resolveEffectiveMiniEdge, selectDesktopPetPendingRequests, shouldClearFailedNotice } from '../pet-companion-state'
import { dismissPetFailures, useDismissedPetFailures } from '../pet-dismissed-failures'
import { PetEventTracker, type PetNoticeEvent } from '../pet-events'
import { playPetSound } from '../pet-sound'
import { setPreference, usePreferences } from '../preferences'
import { useReducedMotion } from '../reduced-motion'
import { popupKey, type PopupEntry } from '../request-popup'
import { PopOutIcon } from './icons'
import type { PetPose } from './pet-skin'
import { PetContextMenu } from './PetContextMenu'
import { PetEventToast } from './PetEventToast'
import { PetHud } from './PetHud'
import { PetPermissionBubble } from './PetPermissionBubble'
import { usePetSkin } from './PetSprite'
import { PetStatusBadge } from './PetStatusBadge'
import './desktop-pet.css'

const useDesktopPetGeometry = create<DesktopPetGeometry | null>()(() => null)
const useDesktopPetUnseen = create<Readonly<Record<string, true>>>()(() => ({}))
const useDesktopPetViewing = create<ReadonlySet<string>>()(() => new Set())
const useDesktopPetMainAlive = create<boolean>()(() => true)

export function followDesktopPet(): () => void {
  const unsubGeometry = onDesktopPetGeometry((geometry) => useDesktopPetGeometry.setState(geometry, true))
  const unsubAttention = onDesktopPetAttention((ids) => {
    const next: Record<string, true> = {}
    for (const id of ids) next[id] = true
    useDesktopPetUnseen.setState(next, true)
    // Authoritative unseen state from the main window supersedes any local fallback accumulated while main was closed.
    useCore.setState({ unseen: {} })
  })
  const unsubViewing = onDesktopPetViewing((ids) => useDesktopPetViewing.setState(new Set(ids), true))
  const unsubMainState = onDesktopPetMainState((alive) => {
    useDesktopPetMainAlive.setState(alive, true)
    if (!alive) useDesktopPetViewing.setState(new Set(), true)
  })
  // When macOS closes the main window, main forwards saved drag/mini updates here so shared localStorage stays current.
  const unsubPosition = onDesktopPetPositionSaved((position) => {
    if (usePreferences.getState().petRememberPosition) setPreference('petSavedPosition', position)
  })
  const unsubMini = onDesktopPetMiniChanged((edge) => setPreference('petMiniEdge', edge))
  return () => {
    unsubGeometry()
    unsubAttention()
    unsubViewing()
    unsubMainState()
    unsubPosition()
    unsubMini()
  }
}

const DEFAULT_OVERLAY_SIZE: Record<Exclude<PetOverlayKind, 'none'>, { width: number; height: number }> = {
  menu: { width: 244, height: 320 },
  permission: { width: 388, height: 320 },
  hud: { width: 324, height: 300 },
  speech: { width: 284, height: 96 }
}
const MAX_OVERLAY_HEIGHT: Record<Exclude<PetOverlayKind, 'none'>, number> = {
  menu: 380,
  permission: 440,
  hud: 390,
  speech: 180
}
// Breathing room around measured overlay cards for border and drop shadow.
const OVERLAY_MEASUREMENT_PADDING = 8
const DRAG_THRESHOLD = 5
const HOVER_OPEN_MS = 320
const HOVER_CLOSE_MS = 280
const CELEBRATE_MS = 1400

// Measure natural desired height even while --pet-overlay-max-height caps the card to the window's granted space.
function measureDesiredOverlayHeight(container: HTMLElement): number {
  const card = container.firstElementChild
  if (!(card instanceof HTMLElement)) return container.getBoundingClientRect().height
  const scrollable = card.querySelector('.pet-permission-body, .pet-hud-list')
  if (scrollable instanceof HTMLElement) {
    let total = 4
    for (const child of Array.from(card.children)) {
      if (!(child instanceof HTMLElement)) continue
      total += child === scrollable ? child.scrollHeight : child.getBoundingClientRect().height
    }
    return Math.max(total, card.scrollHeight)
  }
  return Math.max(card.getBoundingClientRect().height, card.scrollHeight)
}

export function DesktopPetWindow() {
  const locale = useLocale((s) => s.locale)
  const geometry = useDesktopPetGeometry()
  const hostUnseen = useDesktopPetUnseen()
  const viewing = useDesktopPetViewing()
  const mainAlive = useDesktopPetMainAlive()
  const coreUnseen = useCore((s) => s.unseen)
  const unseen = useMemo(
    () => mergeDesktopPetUnseen(mainAlive, hostUnseen, coreUnseen),
    [mainAlive, hostUnseen, coreUnseen]
  )
  const petStyle = usePreferences((s) => s.petStyle)
  const petSize = usePreferences((s) => s.petSize)
  const petLevel = usePreferences((s) => s.petLevel)
  const petOpacity = usePreferences((s) => s.petOpacity)
  const petShowHud = usePreferences((s) => s.petShowHud)
  const petShowPermissionBubble = usePreferences((s) => s.petShowPermissionBubble)
  const petNotifyEvents = usePreferences((s) => s.petNotifyEvents)
  const petNotifySound = usePreferences((s) => s.petNotifySound)
  const petDnd = usePreferences((s) => s.petDnd)
  const petMiniEdge = usePreferences((s) => s.petMiniEdge)
  const reduced = useReducedMotion()

  const tasks = useCore((s) => s.tasks)
  const conversations = useCore((s) => s.conversations)
  const squadRuns = useCore((s) => s.squadRuns)
  const agentProfiles = useCore((s) => s.agentProfiles)
  const workFailure = useCore((s) => s.workFailure)
  const dismissedFailures = useDismissedPetFailures((s) => s.keys)

  const skin = usePetSkin(petStyle, petSize, false)
  const [dismissedRequests, setDismissedRequests] = useState<ReadonlySet<string>>(() => new Set())
  const [pickedRequestId, setPickedRequestId] = useState<string | null>(null)
  const [permissionForced, setPermissionForced] = useState(false)
  const [hudMode, setHudMode] = useState<'closed' | 'hover' | 'pinned'>('closed')
  const [menuOpen, setMenuOpen] = useState(false)
  const [notice, setNotice] = useState<PetNoticeEvent | null>(null)
  const [dragging, setDragging] = useState(false)
  const [peekHovered, setPeekHovered] = useState(false)
  const [facing, setFacing] = useState<1 | -1>(1)
  const [look, setLook] = useState({ x: 0, y: 0 })
  const [ambientPose, setAmbientPose] = useState<'idle' | 'sit' | 'nap'>('idle')
  const [oneShotPose, setOneShotPose] = useState<'jumping' | 'waving' | null>(null)

  const trackerRef = useRef<PetEventTracker | null>(null)
  trackerRef.current ??= new PetEventTracker()
  useEffect(() => () => trackerRef.current?.reset(), [])
  const overlayRef = useRef<HTMLDivElement>(null)
  const petRef = useRef<HTMLDivElement>(null)
  const draggingRef = useRef(false)
  const suppressPeekUntil = useRef(0)
  const hoverOpenTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hoverCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pointerOverPet = useRef(false)
  const pointerOverOverlay = useRef(false)
  const focusedInside = useRef(false)
  const lastInteractive = useRef<boolean | null>(null)
  const lastOverlayPayload = useRef('')

  const snapshot = useMemo(
    () => ({ tasks, conversations, unseen, squadRuns, agentProfiles, workFailure }),
    [tasks, conversations, unseen, squadRuns, agentProfiles, workFailure]
  )
  const summary = useMemo(
    () => deriveCompanionState(snapshot, dismissedRequests, dismissedFailures),
    [snapshot, dismissedRequests, dismissedFailures, locale]
  )
  const allPendingSummary = useMemo(
    () => deriveCompanionState(snapshot),
    [snapshot, locale]
  )
  // Active (non-dismissed) requests drive both the bubble and main-window fallback navigation so dismissed requests never navigate.
  const { backgroundPendingQueue: activePermissionQueue, target: pendingRequestTarget } = useMemo(
    () => selectDesktopPetPendingRequests(summary.pendingQueue, viewing),
    [summary.pendingQueue, viewing]
  )
  // Unfiltered background requests allow explicitly reopening a collapsed bubble without duplicating viewed chats.
  const reopenPendingQueue = useMemo(
    () => selectDesktopPetPendingRequests(allPendingSummary.pendingQueue, viewing).backgroundPendingQueue,
    [allPendingSummary.pendingQueue, viewing]
  )
  const permissionVisible = activePermissionQueue.length > 0 && (permissionForced || (petShowPermissionBubble && !petDnd))

  // Release forced permission view once every pending request has been resolved or dismissed.
  useEffect(() => {
    if (permissionForced && activePermissionQueue.length === 0) setPermissionForced(false)
  }, [permissionForced, activePermissionQueue.length])

  // Event notifications & optional sound with deduplication.
  useEffect(() => {
    const events = trackerRef.current?.update(snapshot, {
      dnd: petDnd,
      notifyEvents: petNotifyEvents,
      permissionBubbleActive: petShowPermissionBubble && !petDnd,
      suppressConversationIds: viewing.size > 0 ? viewing : undefined
    }) ?? []
    if (events.length === 0) return
    const latest = events[events.length - 1]
    if (!latest) return
    setNotice(latest)
    if (petNotifySound && !petDnd) playPetSound(latest.kind)
    if (latest.kind === 'completed' && !petDnd && !reduced) {
      setOneShotPose('jumping')
    }
  }, [snapshot, petDnd, petNotifyEvents, petNotifySound, petShowPermissionBubble, reduced, viewing])

  useEffect(() => {
    if (!oneShotPose) return
    const timer = setTimeout(() => setOneShotPose(null), CELEBRATE_MS)
    return () => clearTimeout(timer)
  }, [oneShotPose])

  useEffect(() => {
    if (!notice) return
    const holdMs = notice.kind === 'completed' ? 8_500 : 12_000
    const timer = setTimeout(() => setNotice((current) => (current?.id === notice.id ? null : current)), holdMs)
    return () => clearTimeout(timer)
  }, [notice])

  // Hide stale notice immediately if a permission bubble takes priority for the same conversation.
  useEffect(() => {
    if (permissionVisible && notice && activePermissionQueue.some((e) => e.conversationId === notice.conversationId)) {
      setNotice(null)
    }
  }, [permissionVisible, notice, activePermissionQueue])

  // Clear a failed toast once its failure has been dismissed or resolved in this or another window.
  useEffect(() => {
    if (shouldClearFailedNotice(snapshot, dismissedFailures, notice)) setNotice(null)
  }, [snapshot, dismissedFailures, notice])

  // Gentle idle sit/nap rhythm (paused under DND or reduced motion).
  useEffect(() => {
    if (summary.state !== 'idle' || dragging || menuOpen || hudMode !== 'closed') {
      setAmbientPose('idle')
      return
    }
    if (petDnd) {
      setAmbientPose('sit')
      return
    }
    if (reduced) {
      setAmbientPose('idle')
      return
    }
    const sitDelay = petLevel === 'quiet' ? 18_000 : petLevel === 'lively' ? 50_000 : 32_000
    const napDelay = petLevel === 'quiet' ? 45_000 : petLevel === 'lively' ? 120_000 : 80_000
    const sitTimer = setTimeout(() => setAmbientPose('sit'), sitDelay)
    const napTimer = setTimeout(() => setAmbientPose('nap'), napDelay)
    return () => {
      clearTimeout(sitTimer)
      clearTimeout(napTimer)
    }
  }, [summary.state, dragging, menuOpen, hudMode, petDnd, petLevel, reduced])

  const miniEdge = resolveEffectiveMiniEdge(geometry, petMiniEdge)
  const overlayKind: PetOverlayKind = dragging
    ? 'none'
    : menuOpen
      ? 'menu'
      : permissionVisible
        ? 'permission'
        : hudMode !== 'closed' && petShowHud
          ? 'hud'
          : notice !== null && !petDnd
            ? 'speech'
            : 'none'
  const peekExpanded = Boolean(miniEdge && (peekHovered || overlayKind !== 'none'))

  // Transparent space must keep passing clicks through even while an input inside an overlay holds focus;
  // only an active drag or a pointer directly over an interactive surface enables mouse capture.
  const syncInteractive = useCallback((next: boolean) => {
    const effective = draggingRef.current || next
    if (lastInteractive.current === effective) return
    lastInteractive.current = effective
    setDesktopPetInteractive(effective)
  }, [])

  // When an overlay disappears (for example a permission resolved in main), release any stale hover/focus lock.
  useEffect(() => {
    if (overlayKind === 'none') {
      pointerOverOverlay.current = false
      focusedInside.current = false
      syncInteractive(pointerOverPet.current)
    }
  }, [overlayKind, syncInteractive])

  // On macOS panel windows, focus the window when the user explicitly opens the context menu so clicking elsewhere blurs and closes it.
  useEffect(() => {
    if (menuOpen && typeof window !== 'undefined') window.focus()
  }, [menuOpen])

  // Hit-test transparent regions vs interactive surfaces using forwarded mousemove events.
  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      const hit = event.target instanceof Element && Boolean(event.target.closest('[data-pet-interactive]'))
      syncInteractive(hit)
      if (!draggingRef.current && !reduced && !petDnd && petRef.current && summary.state === 'idle') {
        const rect = petRef.current.getBoundingClientRect()
        const dx = (event.clientX - (rect.left + rect.width / 2)) / Math.max(40, rect.width)
        const dy = ((rect.top + rect.height * 0.35) - event.clientY) / Math.max(40, rect.height)
        if (Math.hypot(dx, dy) < 2.2) {
          setLook({ x: Math.max(-1, Math.min(1, dx * facing)), y: Math.max(-0.7, Math.min(0.8, dy)) })
        }
      }
    }
    const onMouseLeave = () => {
      setLook({ x: 0, y: 0 })
      syncInteractive(false)
    }
    // Only focus inside an overlay holds it open: the pet itself keeps focus after a click, and must not pin a hovered panel.
    const inOverlay = (node: EventTarget | null) => node instanceof Element && Boolean(node.closest('.desktop-pet-overlay'))
    const onFocusIn = (event: FocusEvent) => {
      if (inOverlay(event.target)) focusedInside.current = true
    }
    const onFocusOut = (event: FocusEvent) => {
      const next = inOverlay(event.relatedTarget)
      focusedInside.current = next
      if (!next) syncInteractive(pointerOverPet.current || pointerOverOverlay.current)
    }
    const onBlur = () => {
      focusedInside.current = false
      setMenuOpen(false)
      setHudMode((mode) => (mode === 'hover' ? 'closed' : mode))
      setPeekHovered(false)
      syncInteractive(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return
      if (menuOpen) { setMenuOpen(false); return }
      if (hudMode !== 'closed') { setHudMode('closed'); return }
      if (notice) setNotice(null)
    }
    document.addEventListener('pointermove', onPointerMove)
    document.addEventListener('mouseleave', onMouseLeave)
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('focusout', onFocusOut)
    window.addEventListener('blur', onBlur)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('mouseleave', onMouseLeave)
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [syncInteractive, reduced, petDnd, summary.state, facing, menuOpen, hudMode, notice])

  // Report overlay dimensions to main so window grows around stationary pet without clipping.
  useLayoutEffect(() => {
    const send = (width: number, height: number) => {
      const payload = { kind: overlayKind, width, height, peekExpanded }
      const serialized = JSON.stringify(payload)
      if (serialized === lastOverlayPayload.current) return
      lastOverlayPayload.current = serialized
      layoutDesktopPetOverlay(payload)
    }
    if (overlayKind === 'none') {
      send(0, 0)
      return
    }
    const node = overlayRef.current
    const fallback = DEFAULT_OVERLAY_SIZE[overlayKind]
    if (!node) {
      send(fallback.width, fallback.height)
      return
    }
    const report = () => {
      const rect = node.getBoundingClientRect()
      const w = Math.max(fallback.width, Math.ceil(Math.max(rect.width, node.scrollWidth)) + OVERLAY_MEASUREMENT_PADDING)
      const naturalH = measureDesiredOverlayHeight(node)
      const h = naturalH > 16 ? Math.min(MAX_OVERLAY_HEIGHT[overlayKind], Math.ceil(naturalH) + OVERLAY_MEASUREMENT_PADDING) : fallback.height
      send(w, h)
    }
    report()
    const observer = new ResizeObserver(report)
    observer.observe(node)
    const mutation = new MutationObserver(report)
    mutation.observe(node, { childList: true, subtree: true })
    return () => {
      observer.disconnect()
      mutation.disconnect()
    }
  }, [overlayKind, peekExpanded])

  const clearHoverTimers = useCallback(() => {
    if (hoverOpenTimer.current) { clearTimeout(hoverOpenTimer.current); hoverOpenTimer.current = null }
    if (hoverCloseTimer.current) { clearTimeout(hoverCloseTimer.current); hoverCloseTimer.current = null }
  }, [])

  useEffect(() => () => clearHoverTimers(), [clearHoverTimers])

  const scheduleHoverClose = useCallback(() => {
    clearHoverTimers()
    hoverCloseTimer.current = setTimeout(() => {
      if (pointerOverPet.current || pointerOverOverlay.current || focusedInside.current) return
      setHudMode((mode) => (mode === 'hover' ? 'closed' : mode))
      setPeekHovered(false)
    }, HOVER_CLOSE_MS)
  }, [clearHoverTimers])

  const handlePetEnter = () => {
    pointerOverPet.current = true
    syncInteractive(true)
    clearHoverTimers()
    if (miniEdge && Date.now() >= suppressPeekUntil.current) setPeekHovered(true)
    if (petShowHud && !draggingRef.current && !menuOpen && !permissionVisible && hudMode === 'closed' && Date.now() >= suppressPeekUntil.current) {
      hoverOpenTimer.current = setTimeout(() => {
        if (pointerOverPet.current && !draggingRef.current) setHudMode('hover')
      }, HOVER_OPEN_MS)
    }
  }

  const handlePetLeave = () => {
    pointerOverPet.current = false
    suppressPeekUntil.current = 0
    if (!pointerOverOverlay.current) syncInteractive(false)
    scheduleHoverClose()
  }

  const handleOverlayEnter = () => {
    pointerOverOverlay.current = true
    syncInteractive(true)
    clearHoverTimers()
  }

  const handleOverlayLeave = () => {
    pointerOverOverlay.current = false
    if (!pointerOverPet.current) syncInteractive(false)
    scheduleHoverClose()
  }

  const openTarget = useCallback((target: ActionableTarget) => {
    setMenuOpen(false)
    setHudMode('closed')
    setNotice(null)
    sendDesktopPetAction({ kind: 'open-target', target })
  }, [])

  const openMain = useCallback(() => {
    setMenuOpen(false)
    sendDesktopPetAction({ kind: 'reveal' })
  }, [])

  const newConversation = useCallback((projectPath?: string) => {
    setMenuOpen(false)
    setHudMode('closed')
    sendDesktopPetAction(projectPath ? { kind: 'new-conversation', projectPath } : { kind: 'new-conversation' })
  }, [])

  const pickProject = useCallback(() => {
    setMenuOpen(false)
    setHudMode('closed')
    sendDesktopPetAction({ kind: 'pick-project-new-conversation' })
  }, [])

  const openSettings = useCallback(() => {
    setMenuOpen(false)
    setHudMode('closed')
    sendDesktopPetAction({ kind: 'open-settings', section: 'pet' })
  }, [])

  const toggleDnd = useCallback(() => {
    setPreference('petDnd', !usePreferences.getState().petDnd)
  }, [])

  const toggleMini = useCallback(() => {
    if (miniEdge) {
      setPeekHovered(false)
      setDesktopPetMini(null)
    } else {
      const preferred: PetEdge = (geometry?.position.relX ?? 1) < 0.5 ? 'left' : 'right'
      setHudMode('closed')
      setMenuOpen(false)
      setDesktopPetMini(preferred)
    }
  }, [miniEdge, geometry?.position.relX])

  const switchMode = useCallback((nextMode: PetMode) => {
    const prefs = usePreferences.getState()
    if (nextMode !== 'off' && prefs.petLevel === 'off') {
      setPreference('petLevel', 'medium')
    }
    setPreference('petMode', nextMode)
    // Sync directly to main so closing or switching mode still works on macOS after the main window is closed.
    if (nextMode !== 'desktop') {
      syncDesktopPet({
        mode: nextMode,
        size: prefs.petSize,
        rememberPosition: prefs.petRememberPosition,
        savedPosition: prefs.petSavedPosition,
        edgeSnap: prefs.petEdgeSnap,
        miniEdge: prefs.petMiniEdge
      })
    }
  }, [])

  const openPendingRequests = useCallback(() => {
    setHudMode('closed')
    setMenuOpen(false)
    if (reopenPendingQueue.length === 0) {
      if (pendingRequestTarget) openTarget(pendingRequestTarget)
      return
    }
    setDismissedRequests(new Set())
    setPermissionForced(true)
  }, [reopenPendingQueue.length, pendingRequestTarget, openTarget])

  const dismissPermissionEntry = useCallback((entry: PopupEntry) => {
    const key = popupKey(entry.conversationId, entry.request)
    setDismissedRequests((prev) => new Set([...prev, key]))
    if (activePermissionQueue.length <= 1) setPermissionForced(false)
  }, [activePermissionQueue.length])

  const dismissFailureEntry = useCallback((conversationId: string, failureKeys: readonly string[]) => {
    void dismissPetFailures(failureKeys)
    setNotice((current) => (
      current?.kind === 'failed' &&
      (current.failureKey ? failureKeys.includes(current.failureKey) : current.conversationId === conversationId)
        ? null
        : current
    ))
  }, [])

  const handlePetClick = useCallback(() => {
    setMenuOpen(false)
    if (reopenPendingQueue.length > 0 && petShowPermissionBubble && !petDnd && !permissionVisible) {
      openPendingRequests()
      return
    }
    if (petShowHud) {
      setHudMode((current) => (current === 'pinned' ? 'closed' : 'pinned'))
      return
    }
    if (!reduced) setOneShotPose('waving')
  }, [reopenPendingQueue.length, petShowPermissionBubble, petDnd, permissionVisible, openPendingRequests, petShowHud, reduced])

  const handlePetClickRef = useRef(handlePetClick)
  handlePetClickRef.current = handlePetClick

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const target = event.currentTarget
    event.preventDefault()
    clearHoverTimers()
    const startX = event.clientX
    const startY = event.clientY
    const startScreenX = event.screenX
    let moved = false
    let raf = 0
    let pendingScreen = { x: event.screenX, y: event.screenY }

    const flushMove = () => {
      raf = 0
      dragDesktopPet({ phase: 'move', screenX: pendingScreen.x, screenY: pendingScreen.y })
    }

    const onMove = (e: PointerEvent) => {
      const dx = e.clientX - startX
      const dy = e.clientY - startY
      if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      if (!moved) {
        moved = true
        draggingRef.current = true
        setDragging(true)
        setPeekHovered(false)
        setMenuOpen(false)
        setHudMode('closed')
        dragDesktopPet({ phase: 'start', screenX: e.screenX, screenY: e.screenY })
      }
      const screenDx = e.screenX - startScreenX
      if (Math.abs(screenDx) > 6) setFacing(screenDx >= 0 ? 1 : -1)
      pendingScreen = { x: e.screenX, y: e.screenY }
      if (!raf) raf = requestAnimationFrame(flushMove)
    }

    const finish = (e: PointerEvent) => {
      if (raf) { cancelAnimationFrame(raf); raf = 0 }
      target.removeEventListener('pointermove', onMove)
      target.removeEventListener('pointerup', finish)
      target.removeEventListener('pointercancel', finish)
      if (moved) {
        draggingRef.current = false
        setDragging(false)
        setPeekHovered(false)
        // Prevent a pointerenter fired by post-snap window shrinking from immediately un-tucking the pet.
        suppressPeekUntil.current = Date.now() + 650
        dragDesktopPet({ phase: 'end', screenX: e.screenX, screenY: e.screenY })
      } else {
        handlePetClickRef.current()
      }
    }

    target.setPointerCapture(event.pointerId)
    target.addEventListener('pointermove', onMove)
    target.addEventListener('pointerup', finish)
    target.addEventListener('pointercancel', finish)
  }

  const handleContextMenu = (event: React.MouseEvent) => {
    event.preventDefault()
    clearHoverTimers()
    setHudMode('closed')
    setMenuOpen((open) => !open)
  }

  const tucked = Boolean(miniEdge && !peekExpanded)
  const pose: PetPose = dragging
    ? 'hang'
    : tucked
      ? (summary.mood === 'waiting' || summary.mood === 'failed' ? summary.mood : 'peek')
      : oneShotPose ?? (summary.state === 'idle' ? ambientPose : summary.mood)

  const petLeft = geometry?.petLeft ?? 28
  const petTop = geometry?.petTop ?? 32
  const windowWidth = geometry?.windowWidth ?? petSize + 56
  const windowHeight = geometry?.windowHeight ?? petSize + 48
  const overlaySide = geometry?.overlaySide ?? 'top'
  const overlayAlign = geometry?.overlayAlign ?? 'center'
  const availableOverlayHeight = Math.max(
    96,
    overlaySide === 'top' ? petTop - 10 : windowHeight - petTop - petSize - 10
  )

  const overlayStyle: CSSProperties & { '--pet-overlay-max-height'?: string } = {
    ...(overlaySide === 'top'
      ? { bottom: Math.max(4, windowHeight - petTop + 8) }
      : { top: Math.max(4, petTop + petSize + 8) }),
    ...(overlayAlign === 'left'
      ? { left: 4 }
      : overlayAlign === 'right'
        ? { right: 4 }
        : { left: '50%', transform: 'translateX(-50%)' }),
    '--pet-overlay-max-height': `${availableOverlayHeight}px`
  }

  return (
    <div className="desktop-pet-root">
      <div
        ref={petRef}
        className="desktop-pet-anchor"
        role="button"
        tabIndex={0}
        aria-label={t('Pet.ariaName')}
        data-pet-interactive
        data-dragging={dragging || undefined}
        data-mini-edge={miniEdge ?? undefined}
        data-tucked={tucked || undefined}
        data-facing={facing}
        style={{ left: petLeft, top: petTop, width: petSize, height: petSize }}
        onPointerEnter={handlePetEnter}
        onPointerLeave={handlePetLeave}
        onPointerDown={handlePointerDown}
        onContextMenu={handleContextMenu}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handlePetClick() }
        }}
      >
        <div className="desktop-pet-sprite-wrap" style={{ opacity: petOpacity / 100 }}>
          {skin.render({ pose, walking: false, facing, lookX: look.x, lookY: look.y, reduced })}
        </div>
        <PetStatusBadge summary={summary} dnd={petDnd} reduced={reduced} />
        {miniEdge && peekExpanded && !dragging && (
          <button
            type="button"
            className="desktop-pet-mini-restore"
            data-pet-interactive
            aria-label={t('Pet.miniRestoreTitle')}
            title={t('Pet.miniRestoreTitle')}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); setPeekHovered(false); setDesktopPetMini(null) }}
          >
            <PopOutIcon />
          </button>
        )}
      </div>

      {overlayKind !== 'none' && (
        <div
          ref={overlayRef}
          className="desktop-pet-overlay"
          style={overlayStyle}
          onPointerEnter={handleOverlayEnter}
          onPointerLeave={handleOverlayLeave}
        >
          {overlayKind === 'menu' && (
            <PetContextMenu
              mode="desktop"
              pendingCount={allPendingSummary.pendingQueue.length}
              hudOpen={hudMode !== 'closed'}
              dnd={petDnd}
              miniEdge={miniEdge}
              onOpenMain={openMain}
              onNewConversation={newConversation}
              onPickProject={pickProject}
              onViewPending={openPendingRequests}
              onToggleHud={() => setHudMode((mode) => (mode === 'closed' ? 'pinned' : 'closed'))}
              onToggleMini={toggleMini}
              onToggleDnd={toggleDnd}
              onSwitchMode={switchMode}
              onOpenSettings={openSettings}
              onClose={() => setMenuOpen(false)}
            />
          )}
          {overlayKind === 'permission' && (
            <PetPermissionBubble
              queue={activePermissionQueue}
              pickedId={pickedRequestId}
              onPick={setPickedRequestId}
              onOpenTarget={openTarget}
              onDismiss={dismissPermissionEntry}
            />
          )}
          {overlayKind === 'hud' && (
            <PetHud
              summary={summary}
              mode="desktop"
              dnd={petDnd}
              miniEdge={miniEdge}
              onOpenTarget={openTarget}
              onDismissFailure={dismissFailureEntry}
              onOpenPermission={openPendingRequests}
              onOpenMain={openMain}
              onNewConversation={() => newConversation()}
              onToggleDnd={toggleDnd}
              onToggleMini={toggleMini}
              onOpenSettings={openSettings}
              onClose={() => setHudMode('closed')}
            />
          )}
          {overlayKind === 'speech' && notice && (
            <PetEventToast
              event={notice}
              onOpen={() => openTarget(notice.target)}
              onDismiss={() => setNotice(null)}
            />
          )}
        </div>
      )}
    </div>
  )
}
