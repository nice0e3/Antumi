import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { PetMode } from '../../../shared/desktop-pet'
import type { ActionableTarget } from '../attention'
import {
  openConversationDraft,
  openConversationTarget,
  openOverview,
  selectTask,
  setSettingsOpen,
  useCore,
  visibleConversationIds
} from '../core-store'
import { pickFolder } from '../desktop-bridge'
import { useLocale } from '../i18n'
import { computeInAppOverlayBounds, deriveCompanionState, selectDesktopPetPendingRequests, shouldClearFailedNotice } from '../pet-companion-state'
import { dismissPetFailures, useDismissedPetFailures } from '../pet-dismissed-failures'
import { PetEventTracker, type PetNoticeEvent } from '../pet-events'
import type { Spot } from '../pet-path'
import { playPetSound } from '../pet-sound'
import { setPreference, usePreferences } from '../preferences'
import { useReducedMotion } from '../reduced-motion'
import { popupKey, type PopupEntry } from '../request-popup'
import { PetContextMenu } from './PetContextMenu'
import { PetEventToast } from './PetEventToast'
import { PetHud } from './PetHud'
import { PetPermissionBubble } from './PetPermissionBubble'
import { usePetSkin } from './PetSprite'
import { PetStage, type PetStageHandle } from './PetStage'
import { PetStatusBadge } from './PetStatusBadge'

const HOVER_OPEN_MS = 320
const HOVER_CLOSE_MS = 280
const INAPP_OVERLAY_DIMS = {
  permission: { width: 380, maxHeight: 430 },
  hud: { width: 316, maxHeight: 380 },
  speech: { width: 276, maxHeight: 160 }
} as const

type OverlayStyle = CSSProperties & { '--pet-overlay-max-height'?: string }

function toInAppOverlayStyle(
  spot: Spot,
  petSize: number,
  estWidth: number,
  targetHeight: number,
  viewport: { width: number; height: number }
): OverlayStyle {
  const bounds = computeInAppOverlayBounds(spot, petSize, estWidth, targetHeight, viewport)
  return {
    left: bounds.left,
    ...(bounds.bottom !== undefined ? { bottom: bounds.bottom } : { top: bounds.top }),
    '--pet-overlay-max-height': `${bounds.maxHeight}px`
  }
}

export function AppPet() {
  const petMode = usePreferences((s) => s.petMode)
  const style = usePreferences((s) => s.petStyle)
  const size = usePreferences((s) => s.petSize)
  const level = usePreferences((s) => s.petLevel)
  const opacity = usePreferences((s) => s.petOpacity)
  const showHud = usePreferences((s) => s.petShowHud)
  const showPermissionBubble = usePreferences((s) => s.petShowPermissionBubble)
  const notifyEvents = usePreferences((s) => s.petNotifyEvents)
  const notifySound = usePreferences((s) => s.petNotifySound)
  const dnd = usePreferences((s) => s.petDnd)
  const splitPanes = usePreferences((s) => s.splitPanes)

  const settingsOpen = useCore((s) => s.settingsOpen)
  const worktreesOpen = useCore((s) => s.worktreesOpen)
  const routinesOpen = useCore((s) => s.routinesOpen)
  const overviewOpen = useCore((s) => s.overviewOpen)
  const inboxOpen = useCore((s) => s.inboxOpen)
  const conversationDraft = useCore((s) => s.conversationDraft)
  const section = useCore((s) => s.section)
  const selectedConversationId = useCore((s) => s.selectedConversationId)
  const selectedId = useCore((s) => s.selectedId)
  const view = useCore((s) => s.view)
  const taskMemberConversationId = useCore((s) => s.taskMemberConversationId)
  const guiding = usePreferences((s) => s.setup.status === 'active')
  const tasks = useCore((s) => s.tasks)
  const conversations = useCore((s) => s.conversations)
  const unseen = useCore((s) => s.unseen)
  const squadRuns = useCore((s) => s.squadRuns)
  const agentProfiles = useCore((s) => s.agentProfiles)
  const workFailure = useCore((s) => s.workFailure)
  const dismissedFailures = useDismissedPetFailures((s) => s.keys)
  const locale = useLocale((s) => s.locale)
  const reduced = useReducedMotion()

  const activeInApp = petMode === 'in-app' && level !== 'off'
  // Keep art cached while Settings is open so returning from Settings never flashes clay;
  // disable completely when pet is off or running in standalone desktop mode.
  const skin = usePetSkin(style, size, !activeInApp || guiding)
  const stageRef = useRef<PetStageHandle>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const trackerRef = useRef<PetEventTracker | null>(null)
  trackerRef.current ??= new PetEventTracker()

  const [spot, setSpot] = useState<Spot>({ x: 100, y: 680 })
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800
  }))
  const [windowFocused, setWindowFocused] = useState(() => (typeof document !== 'undefined' ? document.hasFocus() : true))
  const [stageHidden, setStageHidden] = useState(false)
  const [dismissedRequests, setDismissedRequests] = useState<ReadonlySet<string>>(() => new Set())
  const [pickedRequestId, setPickedRequestId] = useState<string | null>(null)
  const [permissionForced, setPermissionForced] = useState(false)
  const [hudMode, setHudMode] = useState<'closed' | 'hover' | 'pinned'>('closed')
  const [menuAt, setMenuAt] = useState<Spot | null>(null)
  const [notice, setNotice] = useState<PetNoticeEvent | null>(null)

  const hoverOpenTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hoverCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hoveringPet = useRef(false)
  const hoveringOverlay = useRef(false)

  useEffect(() => () => trackerRef.current?.reset(), [])

  useEffect(() => {
    const onResize = () => setViewport({ width: window.innerWidth, height: window.innerHeight })
    const syncFocus = () => setWindowFocused(!document.hidden && document.hasFocus())
    window.addEventListener('resize', onResize)
    window.addEventListener('focus', syncFocus)
    window.addEventListener('blur', syncFocus)
    document.addEventListener('visibilitychange', syncFocus)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('focus', syncFocus)
      window.removeEventListener('blur', syncFocus)
      document.removeEventListener('visibilitychange', syncFocus)
    }
  }, [])

  useEffect(() => {
    if (!stageHidden) return
    setMenuAt(null)
    setHudMode((mode) => (mode === 'hover' ? 'closed' : mode))
  }, [stageHidden])

  const visibleIds = useMemo(
    () =>
      visibleConversationIds({
        section,
        selectedConversationId,
        selectedId,
        view,
        taskMemberConversationId,
        tasks,
        conversations,
        settingsOpen,
        worktreesOpen,
        routinesOpen,
        overviewOpen,
        inboxOpen,
        conversationDraft
      }, splitPanes),
    [
      section,
      selectedConversationId,
      selectedId,
      view,
      taskMemberConversationId,
      tasks,
      conversations,
      settingsOpen,
      worktreesOpen,
      routinesOpen,
      overviewOpen,
      inboxOpen,
      conversationDraft,
      splitPanes
    ]
  )

  const snapshot = useMemo(
    () => ({ tasks, conversations, unseen, squadRuns, agentProfiles, workFailure }),
    [tasks, conversations, unseen, squadRuns, agentProfiles, workFailure]
  )
  const summary = useMemo(
    () => (activeInApp ? deriveCompanionState(snapshot, dismissedRequests, dismissedFailures) : null),
    [activeInApp, snapshot, dismissedRequests, dismissedFailures, locale]
  )
  const allPendingSummary = useMemo(
    () => (activeInApp ? deriveCompanionState(snapshot) : null),
    [activeInApp, snapshot, locale]
  )

  // Never duplicate PendingRequests for a conversation the user is already viewing in ChatDock,
  // and never navigate to a request the user explicitly dismissed.
  const { backgroundPendingQueue: activePermissionQueue, target: pendingRequestTarget } = useMemo(
    () => selectDesktopPetPendingRequests(summary?.pendingQueue ?? [], visibleIds),
    [summary?.pendingQueue, visibleIds]
  )
  const reopenPendingCount = useMemo(
    () => selectDesktopPetPendingRequests(allPendingSummary?.pendingQueue ?? [], visibleIds).backgroundPendingQueue.length,
    [allPendingSummary?.pendingQueue, visibleIds]
  )
  const permissionVisible = activeInApp && !settingsOpen && !guiding && !stageHidden && activePermissionQueue.length > 0 && (permissionForced || (showPermissionBubble && !dnd))

  // Reset event tracker when leaving in-app mode so re-entering never replays old notices.
  useEffect(() => {
    if (!activeInApp) {
      trackerRef.current?.reset()
      setNotice(null)
      setHudMode('closed')
      setMenuAt(null)
      setPermissionForced(false)
    }
  }, [activeInApp])

  useEffect(() => {
    if (permissionForced && activePermissionQueue.length === 0) setPermissionForced(false)
  }, [permissionForced, activePermissionQueue.length])

  useEffect(() => {
    if (!activeInApp) return
    const events = trackerRef.current?.update(snapshot, {
      dnd,
      notifyEvents,
      permissionBubbleActive: showPermissionBubble && !dnd,
      suppressConversationIds: windowFocused ? visibleIds : undefined
    }) ?? []
    if (events.length === 0) return
    const latest = events[events.length - 1]
    if (!latest) return
    setNotice(latest)
    if (notifySound && !dnd) playPetSound(latest.kind)
    if (latest.kind === 'completed' && !dnd && !reduced) {
      stageRef.current?.play('greet')
    }
  }, [activeInApp, snapshot, dnd, notifyEvents, notifySound, showPermissionBubble, reduced, windowFocused, visibleIds])

  useEffect(() => {
    if (!notice) return
    const holdMs = notice.kind === 'completed' ? 8_500 : 12_000
    const timer = setTimeout(() => setNotice((current) => (current?.id === notice.id ? null : current)), holdMs)
    return () => clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    if (permissionVisible && notice && activePermissionQueue.some((e) => e.conversationId === notice.conversationId)) {
      setNotice(null)
    }
  }, [permissionVisible, notice, activePermissionQueue])

  useEffect(() => {
    if (shouldClearFailedNotice(snapshot, dismissedFailures, notice)) setNotice(null)
  }, [snapshot, dismissedFailures, notice])

  const clearHoverTimers = useCallback(() => {
    if (hoverOpenTimer.current) { clearTimeout(hoverOpenTimer.current); hoverOpenTimer.current = null }
    if (hoverCloseTimer.current) { clearTimeout(hoverCloseTimer.current); hoverCloseTimer.current = null }
  }, [])

  useEffect(() => () => clearHoverTimers(), [clearHoverTimers])

  // Close pinned HUD or context menu on outside click or Escape.
  useEffect(() => {
    if (!menuAt && hudMode !== 'pinned') return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && (overlayRef.current?.contains(target) || target.closest('.pet-walker'))) return
      setMenuAt(null)
      setHudMode((mode) => (mode === 'pinned' ? 'closed' : mode))
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setMenuAt(null)
      setHudMode('closed')
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [menuAt, hudMode])

  const openTarget = useCallback((target: ActionableTarget) => {
    setMenuAt(null)
    setHudMode('closed')
    setNotice(null)
    if (target.kind === 'task') selectTask(target.id)
    else openConversationTarget(target.id)
  }, [])

  const openPendingRequests = useCallback(() => {
    setHudMode('closed')
    setMenuAt(null)
    if (reopenPendingCount === 0) {
      if (pendingRequestTarget) openTarget(pendingRequestTarget)
      return
    }
    setDismissedRequests(new Set())
    setPermissionForced(true)
  }, [reopenPendingCount, pendingRequestTarget, openTarget])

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

  const switchMode = useCallback((nextMode: PetMode) => {
    if (nextMode !== 'off' && usePreferences.getState().petLevel === 'off') {
      setPreference('petLevel', 'medium')
    }
    setPreference('petMode', nextMode)
  }, [])

  const handlePetHover = useCallback((hovering: boolean) => {
    hoveringPet.current = hovering
    clearHoverTimers()
    if (hovering) {
      if (showHud && !stageHidden && !menuAt && !permissionVisible && hudMode === 'closed') {
        hoverOpenTimer.current = setTimeout(() => {
          if (hoveringPet.current) setHudMode('hover')
        }, HOVER_OPEN_MS)
      }
    } else {
      hoverCloseTimer.current = setTimeout(() => {
        if (!hoveringPet.current && !hoveringOverlay.current) {
          setHudMode((mode) => (mode === 'hover' ? 'closed' : mode))
        }
      }, HOVER_CLOSE_MS)
    }
  }, [clearHoverTimers, showHud, stageHidden, menuAt, permissionVisible, hudMode])

  const handlePetClick = useCallback(() => {
    setMenuAt(null)
    if (reopenPendingCount > 0 && showPermissionBubble && !dnd && !permissionVisible) {
      openPendingRequests()
      return
    }
    if (showHud) {
      setHudMode((current) => (current === 'pinned' ? 'closed' : 'pinned'))
      return
    }
    stageRef.current?.play('greet')
  }, [reopenPendingCount, showPermissionBubble, dnd, permissionVisible, openPendingRequests, showHud])

  if (!activeInApp || settingsOpen || guiding || !summary || !allPendingSummary) return null

  const overlayKind = stageHidden
    ? 'none'
    : menuAt
      ? 'menu'
      : permissionVisible
        ? 'permission'
        : hudMode !== 'closed' && showHud
          ? 'hud'
          : notice && !dnd
            ? 'speech'
            : 'none'

  const menuMaxHeight = Math.max(120, Math.min(360, viewport.height - 24))
  const overlayStyle: OverlayStyle = menuAt
    ? {
        left: Math.max(12, Math.min(viewport.width - 248, menuAt.x)),
        top: Math.max(12, Math.min(viewport.height - menuMaxHeight - 12, menuAt.y)),
        '--pet-overlay-max-height': `${menuMaxHeight}px`
      }
    : overlayKind === 'permission'
      ? toInAppOverlayStyle(spot, size, INAPP_OVERLAY_DIMS.permission.width, INAPP_OVERLAY_DIMS.permission.maxHeight, viewport)
      : overlayKind === 'hud'
        ? toInAppOverlayStyle(spot, size, INAPP_OVERLAY_DIMS.hud.width, INAPP_OVERLAY_DIMS.hud.maxHeight, viewport)
        : toInAppOverlayStyle(spot, size, INAPP_OVERLAY_DIMS.speech.width, INAPP_OVERLAY_DIMS.speech.maxHeight, viewport)

  return (
    <>
      <PetStage
        ref={stageRef}
        skin={skin}
        level={level}
        mood={summary.mood}
        message={null}
        reduced={reduced}
        opacity={opacity}
        dnd={dnd}
        overlayOpen={overlayKind !== 'none'}
        statusBadge={<PetStatusBadge summary={summary} dnd={dnd} reduced={reduced} />}
        onPetClick={handlePetClick}
        onPetContextMenu={(at) => { setHudMode('closed'); setMenuAt(at) }}
        onPetHoverChange={showHud ? handlePetHover : undefined}
        onSpotChange={setSpot}
        onHiddenChange={setStageHidden}
      />

      {overlayKind !== 'none' && (
        <div
          ref={overlayRef}
          className="pet-inapp-overlay"
          style={overlayStyle}
          onPointerEnter={() => { hoveringOverlay.current = true; clearHoverTimers() }}
          onPointerLeave={() => {
            hoveringOverlay.current = false
            clearHoverTimers()
            hoverCloseTimer.current = setTimeout(() => {
              if (!hoveringPet.current && !hoveringOverlay.current) {
                setHudMode((mode) => (mode === 'hover' ? 'closed' : mode))
              }
            }, HOVER_CLOSE_MS)
          }}
        >
          {overlayKind === 'menu' && (
            <PetContextMenu
              mode="in-app"
              pendingCount={allPendingSummary.pendingQueue.length}
              hudOpen={hudMode !== 'closed'}
              dnd={dnd}
              miniEdge={null}
              onOpenMain={() => openOverview()}
              onNewConversation={(projectPath) => openConversationDraft(projectPath ? [projectPath] : undefined)}
              onPickProject={() => {
                void pickFolder().then((picked) => { if (picked) openConversationDraft([picked]) }).catch(() => {})
              }}
              onViewPending={openPendingRequests}
              onToggleHud={() => setHudMode((mode) => (mode === 'closed' ? 'pinned' : 'closed'))}
              onToggleDnd={() => setPreference('petDnd', !usePreferences.getState().petDnd)}
              onSwitchMode={switchMode}
              onOpenSettings={() => setSettingsOpen(true, 'pet')}
              onClose={() => setMenuAt(null)}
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
              mode="in-app"
              dnd={dnd}
              miniEdge={null}
              onOpenTarget={openTarget}
              onDismissFailure={dismissFailureEntry}
              onOpenPermission={openPendingRequests}
              onOpenMain={() => openOverview()}
              onNewConversation={() => openConversationDraft()}
              onToggleDnd={() => setPreference('petDnd', !usePreferences.getState().petDnd)}
              onOpenSettings={() => setSettingsOpen(true, 'pet')}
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
    </>
  )
}
