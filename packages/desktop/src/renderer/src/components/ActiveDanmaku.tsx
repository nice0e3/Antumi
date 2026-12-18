import { useCallback, useEffect, useRef } from 'react'
import { danmakuPersonaKey, MAX_DANMAKU_CORPUS_LINES } from '@antumi/protocol'
import { useBackgroundRest } from '../background-rest'
import {
  generateDanmaku,
  loadDanmakuCorpus,
  openConversationTarget,
  selectDiscussion,
  selectTask,
  useCore,
  useDanmakuSupported,
  type CoreState
} from '../core-store'
import { danmakuBacklogSummary, holdDanmakuEvents, releaseDanmakuBacklog } from '../danmaku-backlog'
import { DanmakuActivityTracker, type DanmakuActivity, type DanmakuEvent, type DanmakuJumpTarget } from '../danmaku-events'
import { DanmakuScheduler, type AwaitingStageEffect, type DanmakuContext } from '../danmaku-scheduler'
import { useLocale } from '../i18n'
import { hideReason } from '../pet-yield'
import { usePreferences } from '../preferences'
import { useReducedMotion } from '../reduced-motion'
import { DanmakuStage, type DanmakuStageHandle } from './DanmakuStage'

const DRAIN_MS = 300
// Every conversations.changed would otherwise walk every task, chat and squad run again.
const OBSERVE_MS = 400

function navigateToTarget(target: DanmakuJumpTarget): void {
  if (target.kind === 'task') {
    const task = useCore.getState().tasks[target.id]
    selectTask(target.id, task?.conversationId ? 'chat' : 'detail')
    return
  }
  if (target.kind === 'discussion') {
    selectDiscussion(target.id)
    return
  }
  openConversationTarget(target.id)
}

const watched = (next: CoreState, prev: CoreState): boolean =>
  next.tasks !== prev.tasks
  || next.conversations !== prev.conversations
  || next.squadRuns !== prev.squadRuns
  || next.discussions !== prev.discussions
  || next.section !== prev.section
  || next.selectedId !== prev.selectedId
  || next.selectedConversationId !== prev.selectedConversationId
  || next.selectedDiscussionId !== prev.selectedDiscussionId

// Loaded only once danmaku is on, so none of it weighs on the app's first load.
export function ActiveDanmaku({ settingsOpen }: { settingsOpen: boolean }) {
  const prefs = usePreferences((s) => s.danmaku)
  const locale = useLocale((s) => s.locale)
  const aiSupported = useDanmakuSupported()
  const reduced = useReducedMotion()
  const persona = prefs.tone === 'custom' ? danmakuPersonaKey(prefs.customPrompt) : ''

  const stageRef = useRef<DanmakuStageHandle>(null)
  const trackerRef = useRef(new DanmakuActivityTracker())
  const runningRef = useRef<DanmakuActivity[]>([])
  const activitiesRef = useRef<ReadonlyMap<string, DanmakuActivity>>(new Map())
  const backlogRef = useRef<DanmakuEvent[]>([])
  const pendingSyncRef = useRef(false)
  const ctxRef = useRef<DanmakuContext>({ prefs, locale, reduced })
  ctxRef.current = { prefs, locale, reduced }
  const settingsOpenRef = useRef(settingsOpen)
  settingsOpenRef.current = settingsOpen
  const aiSupportedRef = useRef(aiSupported)
  aiSupportedRef.current = aiSupported
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const kickRef = useRef<() => void>(() => {})

  const schedulerRef = useRef<DanmakuScheduler | null>(null)
  if (!schedulerRef.current) {
    schedulerRef.current = new DanmakuScheduler({
      requestAi: (params) => generateDanmaku(params),
      aiSupported: () => aiSupportedRef.current,
      onQueued: () => kickRef.current()
    })
  }
  const scheduler = schedulerRef.current

  const applyStageEffect = useCallback((effect: AwaitingStageEffect) => {
    const stage = stageRef.current
    if (!stage) return
    for (const key of effect.dismissKeys) stage.dismissAwaiting(key)
    if (effect.updateCount) stage.updateAwaitingCount(effect.updateCount.key, effect.updateCount.queueMore)
  }, [])

  // Nothing can be shown: what settles meanwhile waits in the backlog.
  const suspended = useCallback(() =>
    settingsOpenRef.current
    || ctxRef.current.prefs.paused
    || useBackgroundRest.getState().resting
    || hideReason(document) !== null, [])

  const stop = useCallback(() => {
    if (timerRef.current === null) return
    clearInterval(timerRef.current)
    timerRef.current = null
  }, [])

  const release = useCallback(() => {
    const ctx = ctxRef.current
    if (pendingSyncRef.current) {
      pendingSyncRef.current = false
      applyStageEffect(scheduler.syncActivities(activitiesRef.current, ctx))
    }
    if (backlogRef.current.length === 0) return
    const tracker = trackerRef.current
    const { awaiting, shown, folded } = releaseDanmakuBacklog(backlogRef.current, (key) => tracker.stateOf(key))
    backlogRef.current = []
    // Two banners a side fit, so the summary takes the side the others leave room on.
    if (folded) {
      const summary = danmakuBacklogSummary(folded, ctx.locale)
      const hasAwaiting = awaiting.length > 0 || scheduler.hasPendingAwaiting()
      const bottom = shown.filter((event) => event.fromBackground && event.kind !== 'completed').length + (hasAwaiting ? 1 : 0)
      const top = shown.filter((event) => event.fromBackground && event.kind === 'completed').length
      const edge = top === bottom ? (summary.variant === 'milestone' ? 'top' : 'bottom') : top < bottom ? 'top' : 'bottom'
      scheduler.pushBanner(summary.text, summary.variant, edge, ctx)
    }
    // Each goes to the front of the queue, so the most pressing goes last.
    if (shown.length > 0) {
      applyStageEffect(scheduler.handleEvents([...shown].reverse(), runningRef.current, ctx))
    }
    // Serialized confirmations: enqueue in order so only one appears first and the rest follow one by one.
    if (awaiting.length > 0) {
      applyStageEffect(scheduler.handleEvents(awaiting, runningRef.current, ctx))
    }
  }, [applyStageEffect, scheduler])

  const step = useCallback(() => {
    const stage = stageRef.current
    if (!stage) return
    // Each of these wakes the loop again when it ends.
    if (useBackgroundRest.getState().resting || settingsOpenRef.current || ctxRef.current.prefs.paused) {
      stop()
      return
    }
    stage.measure()
    if (hideReason(document) === null) {
      release()
      const tracker = trackerRef.current
      const item = scheduler.tick(runningRef.current, (key) => tracker.recentDoneFor(key), ctxRef.current, stage.visibleCount())
      if (item) stage.push(item)
    }
    const quiet = runningRef.current.length === 0
      && scheduler.pendingCount() === 0
      && backlogRef.current.length === 0
      && !pendingSyncRef.current
    if (quiet && stage.idle()) stop()
  }, [release, scheduler, stop])

  // Asleep while resting, in settings or paused, each of which wakes it when it ends; a menu or
  // dialog ends without telling, so the loop keeps looking while one is up and there is work.
  const kick = useCallback(() => {
    if (timerRef.current !== null || useBackgroundRest.getState().resting) return
    if (settingsOpenRef.current || ctxRef.current.prefs.paused) return
    timerRef.current = setInterval(step, DRAIN_MS)
  }, [step])
  kickRef.current = kick

  const observe = useCallback(() => {
    const core = useCore.getState()
    const { events, running, activities } = trackerRef.current.observe({
      section: core.section,
      selectedId: core.selectedId,
      selectedConversationId: core.selectedConversationId,
      selectedDiscussionId: core.selectedDiscussionId,
      splitPanes: usePreferences.getState().splitPanes,
      tasks: core.tasks,
      conversations: core.conversations,
      squadRuns: core.squadRuns,
      discussions: core.discussions
    }, ctxRef.current.prefs.scope)
    runningRef.current = running
    activitiesRef.current = activities
    if (suspended()) {
      pendingSyncRef.current = true
      if (events.length > 0) backlogRef.current = holdDanmakuEvents(backlogRef.current, events)
    } else {
      applyStageEffect(scheduler.syncActivities(activities, ctxRef.current))
      if (events.length > 0) applyStageEffect(scheduler.handleEvents(events, running, ctxRef.current))
    }
    if (events.length > 0 || running.length > 0 || scheduler.pendingCount() > 0) kick()
  }, [applyStageEffect, kick, scheduler, suspended])

  const handleJump = useCallback((target: DanmakuJumpTarget, awaitingKey?: string) => {
    if (awaitingKey) scheduler.markAwaitingJumped(awaitingKey)
    navigateToTarget(target)
  }, [scheduler])

  const handleDismiss = useCallback((awaitingKey: string) => {
    applyStageEffect(scheduler.dismissAwaiting(awaitingKey, ctxRef.current))
    kick()
  }, [applyStageEffect, kick, scheduler])

  // The store, not hooks on it: a render for every chat update would be the costliest part.
  useEffect(() => {
    let pending: ReturnType<typeof setTimeout> | null = null
    const later = () => {
      if (pending !== null) return
      pending = setTimeout(() => {
        pending = null
        observe()
      }, OBSERVE_MS)
    }
    observe()
    const offCore = useCore.subscribe((next, prev) => {
      if (watched(next, prev)) later()
    })
    const offPrefs = usePreferences.subscribe((next, prev) => {
      if (next.splitPanes !== prev.splitPanes) later()
    })
    const offRest = useBackgroundRest.subscribe((next, prev) => {
      if (prev.resting && !next.resting) kick()
    })
    return () => {
      offCore()
      offPrefs()
      offRest()
      if (pending !== null) clearTimeout(pending)
      stop()
    }
  }, [kick, observe, stop])

  // Back from settings or a pause: tell what happened meanwhile.
  useEffect(() => {
    if (!settingsOpen && !prefs.paused) kick()
  }, [kick, settingsOpen, prefs.paused])

  useEffect(() => {
    stageRef.current?.reskin(prefs.skin)
  }, [prefs.skin])

  // Lines queued in the old voice would play on in it, while pending confirmations stay intact.
  const voiceRef = useRef(`${prefs.tone}:${persona}`)
  useEffect(() => {
    const voice = `${prefs.tone}:${persona}`
    if (voiceRef.current === voice) return
    voiceRef.current = voice
    scheduler.clear(true)
  }, [prefs.tone, persona, scheduler])

  const scopeRef = useRef(prefs.scope)
  useEffect(() => {
    if (scopeRef.current === prefs.scope) return
    scopeRef.current = prefs.scope
    scheduler.clear(false)
    backlogRef.current = []
    pendingSyncRef.current = false
    trackerRef.current.reset()
    observe()
  }, [observe, prefs.scope, scheduler])

  // The saved lines this voice may play. The persona is typed live, so wait for the typing to stop.
  useEffect(() => {
    if (!aiSupported) return
    if (prefs.tone === 'custom' && !persona) {
      scheduler.hydrateCorpus([], true)
      return
    }
    let alive = true
    const timer = setTimeout(() => {
      void loadDanmakuCorpus({ tone: prefs.tone, ...(persona ? { persona } : {}), limit: MAX_DANMAKU_CORPUS_LINES }).then((info) => {
        if (alive && info) scheduler.hydrateCorpus(info.entries, true)
      })
    }, prefs.tone === 'custom' ? 800 : 0)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [aiSupported, persona, prefs.tone, scheduler])

  return (
    <DanmakuStage
      ref={stageRef}
      areaPercent={prefs.areaPercent}
      maxVisible={prefs.maxVisible}
      fontSize={prefs.fontSize}
      sizePreset={prefs.sizePreset}
      opacity={prefs.opacity}
      speed={prefs.speed}
      paused={prefs.paused}
      reduced={reduced}
      suspended={settingsOpen}
      onJump={handleJump}
      onDismiss={handleDismiss}
    />
  )
}
