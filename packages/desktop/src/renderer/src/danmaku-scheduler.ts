import {
  danmakuPersonaKey,
  type AgentKind,
  type DanmakuCorpusEntry,
  type DanmakuEventKind,
  type DanmakuTone,
  type DanmakuVariant,
  type RpcParams,
  type RpcResult,
  type UiLocale
} from '@antumi/protocol'
import { DanmakuAwaitingQueue, type AwaitingQueueUpdate } from './danmaku-awaiting'
import { isSettledDanmakuKind, toDanmakuSnapshot, type DanmakuActivity, type DanmakuEvent, type DanmakuJumpTarget } from './danmaku-events'
import { pickDanmakuSkin } from './danmaku-lanes'
import { fillDanmakuLine, LocalDanmakuBank, type DanmakuVoice } from './danmaku-local'
import type { DanmakuDensity, DanmakuItemSkin, DanmakuPreferences, DanmakuPresentation } from './danmaku-preferences'
import { t } from './i18n'

export type DanmakuItemPresentation = 'scroll' | 'popup'

export type DanmakuRenderItem = {
  id: string
  text: string
  variant: DanmakuVariant
  tone: DanmakuTone
  skin: DanmakuItemSkin
  presentation: DanmakuItemPresentation
  // Visual pop accent (0..3) so everyday scrolling lines stay colorful rather than flat.
  popAccent: 0 | 1 | 2 | 3
  spark: boolean
  badge?: string
  agent?: AgentKind
  sourceLabel?: string
  jumpTarget?: DanmakuJumpTarget
  // Present on serialized background confirmation banners so stage updates/dismissals stay surgical.
  awaitingKey?: string
  queueMore?: number
  pinned: 'top' | 'bottom' | null
  createdAt: number
}

export type AwaitingStageEffect = {
  dismissKeys: string[]
  updateCount: { key: string; queueMore: number } | null
}

// What the scheduler reads on every call.
export type DanmakuContext = {
  prefs: DanmakuPreferences
  locale: UiLocale
  reduced: boolean
}

const MAX_QUEUE_SIZE = 32
const MAX_AI_SNAPSHOTS = 3
const NUDGE_INTERVAL_MS: Record<DanmakuDensity, number> = {
  quiet: 11_000,
  medium: 5_000,
  lively: 2_200,
  flood: 1_050
}
const DRAIN_INTERVAL_MS: Record<DanmakuDensity, number> = {
  quiet: 3_000,
  medium: 1_500,
  lively: 800,
  flood: 420
}
const AI_COOLDOWN_MS = { hybrid: 55_000, ai: 35_000 } as const

// Core counts requests by the clock hour, so once it says the hour is spent, asking again before
// the next one only gets the same answer.
export function nextClockHour(now: number): number {
  const at = new Date(now)
  at.setMinutes(60, 0, 0)
  return at.getTime()
}

export function danmakuVoice(prefs: DanmakuPreferences): DanmakuVoice {
  return { tone: prefs.tone, persona: prefs.tone === 'custom' ? danmakuPersonaKey(prefs.customPrompt) : '' }
}

// Resolves whether an individual non-pinned line glides across a lane or pops up as a floating card.
// Current-view settled lines stay scrolling in mixed mode so they never feel like a pinned alert.
export function pickDanmakuPresentation(
  mode: DanmakuPresentation,
  variant: DanmakuVariant,
  seq: number,
  currentSettled = false,
  reduced = false
): DanmakuItemPresentation {
  if (mode === 'scroll') return 'scroll'
  // Less motion asked of the system: nothing glides unless the user picked gliding themselves.
  if (mode === 'popup' || reduced) return 'popup'
  if (currentSettled) return 'scroll'
  if (variant === 'spotlight' || variant === 'highlight') return 'popup'
  if (variant === 'progress' && seq % 3 === 0) return 'popup'
  return 'scroll'
}

export type DanmakuSchedulerDeps = {
  requestAi?(params: RpcParams<'danmaku.generate'>): Promise<RpcResult<'danmaku.generate'> | null>
  aiSupported?(): boolean
  // Lines a model wrote arrive after the event that asked for them, so whoever drains the queue
  // may have gone to sleep since.
  onQueued?(): void
  now?: () => number
  random?: () => number
}

// A line waiting its turn, still a template: it is filled from the activity as it is when shown.
type Queued = {
  item: DanmakuRenderItem
  activity?: DanmakuActivity
  recentDone: readonly string[]
  settled: boolean
  fromAi: boolean
}

const NO_EFFECT: AwaitingStageEffect = { dismissKeys: [], updateCount: null }

// Picks what to say and when: built-in and saved lines for free, serialized background
// confirmations one at a time, and now and then a batch written by a model within core's limit.
export class DanmakuScheduler {
  private readonly local = new LocalDanmakuBank()
  private readonly awaiting = new DanmakuAwaitingQueue()
  private readonly queue: Queued[] = []
  private lastSkin: DanmakuItemSkin | null = null
  private lastAiRequestAt = 0
  private aiBlockedUntil = 0
  private aiBlockedLimit: number | null = null
  private lastEmitAt = 0
  private lastNudgeAt = 0
  private aiBusy = false
  private aiBufferCount = 0
  private generation = 0
  private nudgeCursor = 0
  private popCounter = 0
  private seq = 0

  constructor(private readonly deps: DanmakuSchedulerDeps) {}

  clear(keepAwaiting = false): void {
    this.generation += 1
    this.queue.length = 0
    this.aiBufferCount = 0
    if (!keepAwaiting) this.awaiting.clear()
  }

  hydrateCorpus(entries: readonly DanmakuCorpusEntry[], replace = false): void {
    if (replace) this.local.replaceSavedCorpus(entries)
    else this.local.mergeSavedCorpus(entries)
  }

  pendingCount(): number {
    return this.queue.length
  }

  hasPendingAwaiting(): boolean {
    return this.awaiting.hasPending()
  }

  handleEvents(events: readonly DanmakuEvent[], running: readonly DanmakuActivity[], ctx: DanmakuContext): AwaitingStageEffect {
    const { prefs, locale } = ctx
    if (!prefs.enabled || prefs.paused) return NO_EFFECT
    const now = this.now()
    const voice = danmakuVoice(prefs)
    const willAskAi = this.canAskAiNow(ctx, now)
    // Never drop concrete task progress transitions while AI is on cooldown, busy, or unavailable.
    const localProgress = prefs.source === 'local' || !willAskAi || (prefs.source === 'hybrid' && this.aiBufferCount === 0)
    const dismissKeys: string[] = []
    let updateCount: AwaitingStageEffect['updateCount'] = null

    for (const event of events) {
      if (event.kind === 'awaiting' && event.fromBackground) {
        const effect = this.applyAwaitingUpdate(this.awaiting.enqueue(event), ctx, now)
        dismissKeys.push(...effect.dismissKeys)
        if (effect.updateCount) updateCount = effect.updateCount
        continue
      }

      if (isSettledDanmakuKind(event.kind)) {
        const draft = this.local.pick(voice, event.kind, event.activity, locale, event.recentDone)
        // A pinned banner with a way there is for work out of sight; what the user is looking at
        // gets a line like any other, only brighter.
        const banner = event.fromBackground
        const variant = banner ? (event.kind === 'completed' ? 'milestone' : 'alert') : 'highlight'
        this.enqueue({
          item: this.buildItem({
            text: draft.template,
            variant,
            tone: prefs.tone,
            skinMode: prefs.skin,
            presentationMode: prefs.presentation,
            reduced: ctx.reduced,
            currentSettled: !banner,
            badge: banner && event.kind === 'completed' ? t('Danmaku.badgeBackgroundDone') : draft.badge,
            spark: banner,
            agent: event.activity.agent,
            sourceLabel: banner ? event.activity.title : undefined,
            jumpTarget: banner ? event.activity.target : undefined,
            pinned: banner ? (event.kind === 'completed' ? 'top' : 'bottom') : null,
            now
          }),
          activity: event.activity,
          recentDone: event.recentDone,
          settled: true,
          fromAi: false
        }, true)
      } else if (localProgress) {
        const draft = this.local.pick(voice, event.kind, event.activity, locale, event.recentDone)
        this.enqueue({
          item: this.buildItem({
            text: draft.template,
            variant: draft.variant,
            tone: prefs.tone,
            skinMode: prefs.skin,
            presentationMode: prefs.presentation,
            reduced: ctx.reduced,
            badge: draft.badge,
            spark: Boolean(draft.spark),
            agent: event.activity.agent,
            sourceLabel: event.fromBackground ? event.activity.title : undefined,
            pinned: null,
            now
          }),
          activity: event.activity,
          recentDone: event.recentDone,
          settled: false,
          fromAi: false
        }, false)
      }
    }

    if (events.length > 0) void this.maybeRefillAi(events, running, ctx, now)
    return { dismissKeys, updateCount }
  }

  // Reconciles the serialized confirmation queue against live work state: resolving the current
  // confirmation dismisses it and immediately surfaces the next queued confirmation.
  syncActivities(activities: ReadonlyMap<string, DanmakuActivity>, ctx: DanmakuContext): AwaitingStageEffect {
    return this.applyAwaitingUpdate(this.awaiting.sync(activities), ctx, this.now())
  }

  markAwaitingJumped(key: string): void {
    this.awaiting.markJumped(key)
  }

  dismissAwaiting(key: string, ctx: DanmakuContext): AwaitingStageEffect {
    return this.applyAwaitingUpdate(this.awaiting.dismiss(key), ctx, this.now())
  }

  // A banner the caller wrote (what happened while the user was away): shown as it is, no way there.
  pushBanner(text: string, variant: 'milestone' | 'alert', edge: 'top' | 'bottom', ctx: DanmakuContext): void {
    this.enqueue({
      item: this.buildItem({
        text,
        variant,
        tone: ctx.prefs.tone,
        skinMode: ctx.prefs.skin,
        presentationMode: ctx.prefs.presentation,
        reduced: ctx.reduced,
        spark: true,
        pinned: edge,
        now: this.now()
      }),
      recentDone: [],
      settled: true,
      fromAi: false
    }, true)
  }

  // Called by the drain loop; returns the line to show now, filled.
  tick(
    running: readonly DanmakuActivity[],
    recentDoneFor: (key: string) => string[],
    ctx: DanmakuContext,
    visibleCount: number
  ): DanmakuRenderItem | null {
    const { prefs, locale } = ctx
    if (!prefs.enabled || prefs.paused) return null
    const now = this.now()

    // Banners skip the line: there are only two a side and they do not scroll.
    const pinnedIdx = this.queue.findIndex((entry) => entry.item.pinned !== null)
    if (pinnedIdx >= 0) {
      const [pinned] = this.queue.splice(pinnedIdx, 1)
      return pinned ? this.fill(pinned, running, recentDoneFor, locale) : null
    }

    // Drop stale in-progress lines whose task has already settled or vanished.
    const activeKeys = new Set(running.map((each) => each.key))
    while (this.queue.length > 0) {
      const head = this.queue[0]
      if (!head || head.settled || head.item.pinned !== null || !head.activity || activeKeys.has(head.activity.key)) break
      this.queue.shift()
      if (head.fromAi && this.aiBufferCount > 0) this.aiBufferCount -= 1
    }

    if (visibleCount >= prefs.maxVisible) return null

    // Keep lively companion flow during active work; accelerate refill when the screen is empty.
    const baseNudgeMs = NUDGE_INTERVAL_MS[prefs.density]
    const effectiveNudgeMs = visibleCount === 0 ? Math.min(baseNudgeMs, 1_800) : baseNudgeMs
    // One that waits for the user is not at work on anything: its banner said so already.
    const working = running.filter((activity) => activity.state === 'running')
    if (this.queue.length === 0 && working.length > 0 && now - this.lastNudgeAt >= effectiveNudgeMs) {
      this.lastNudgeAt = now
      // Prefer tasks with concrete in-flight step text and rotate fairly across concurrent tasks.
      const withStep = working.filter((activity) => Boolean(activity.action))
      const pool = withStep.length > 0 ? withStep : working
      const picked = pool[this.nudgeCursor % pool.length]
      this.nudgeCursor = (this.nudgeCursor + 1) % Math.max(1, pool.length)
      if (picked) {
        const recentDone = recentDoneFor(picked.key)
        const draft = this.local.pick(danmakuVoice(prefs), 'nudge', picked, locale, recentDone)
        this.enqueue({
          item: this.buildItem({
            text: draft.template,
            variant: draft.variant,
            tone: prefs.tone,
            skinMode: prefs.skin,
            presentationMode: prefs.presentation,
            reduced: ctx.reduced,
            badge: draft.badge,
            spark: Boolean(draft.spark),
            agent: picked.agent,
            sourceLabel: !picked.isCurrent ? picked.title : undefined,
            pinned: null,
            now
          }),
          activity: picked,
          recentDone,
          settled: false,
          fromAi: false
        }, false)

        if (prefs.source !== 'local') {
          const nudgeEvent: DanmakuEvent = {
            id: `nudge-${now}`,
            kind: 'nudge',
            activity: picked,
            recentDone,
            fromBackground: !picked.isCurrent,
            at: now
          }
          void this.maybeRefillAi([nudgeEvent], running, ctx, now)
        }
      }
    }

    if (this.queue.length === 0) return null
    if (now - this.lastEmitAt < DRAIN_INTERVAL_MS[prefs.density]) return null

    const next = this.queue.shift()
    if (!next) return null
    this.lastEmitAt = now
    if (next.fromAi && this.aiBufferCount > 0) this.aiBufferCount -= 1
    return this.fill(next, running, recentDoneFor, locale)
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  private applyAwaitingUpdate(update: AwaitingQueueUpdate, ctx: DanmakuContext, now: number): AwaitingStageEffect {
    if (update.dismissKeys.length > 0) {
      const dismissed = new Set(update.dismissKeys)
      for (let i = this.queue.length - 1; i >= 0; i--) {
        const key = this.queue[i]?.item.awaitingKey
        if (key && dismissed.has(key)) this.queue.splice(i, 1)
      }
    }

    if (update.updateCount) {
      for (const entry of this.queue) {
        if (entry.item.awaitingKey === update.updateCount.key) {
          entry.item.queueMore = update.updateCount.queueMore
        }
      }
    }

    if (update.show && ctx.prefs.enabled && !ctx.prefs.paused) {
      const { event, queueMore } = update.show
      const voice = danmakuVoice(ctx.prefs)
      const draft = this.local.pick(voice, 'awaiting', event.activity, ctx.locale, event.recentDone)
      // Ensure no duplicate un-emitted confirmation banner for another activity sits in queue.
      for (let i = this.queue.length - 1; i >= 0; i--) {
        if (this.queue[i]?.item.awaitingKey) this.queue.splice(i, 1)
      }
      this.enqueue({
        item: this.buildItem({
          text: draft.template,
          variant: 'alert',
          tone: ctx.prefs.tone,
          skinMode: ctx.prefs.skin,
          presentationMode: ctx.prefs.presentation,
          reduced: ctx.reduced,
          badge: draft.badge,
          spark: true,
          agent: event.activity.agent,
          sourceLabel: event.activity.title,
          jumpTarget: event.activity.target,
          awaitingKey: event.activity.key,
          queueMore,
          pinned: 'bottom',
          now
        }),
        activity: event.activity,
        recentDone: event.recentDone,
        settled: true,
        fromAi: false
      }, true)
      this.deps.onQueued?.()
    }

    return { dismissKeys: update.dismissKeys, updateCount: update.updateCount }
  }

  // Whether a model may be asked at all now, cooldown aside. Raising the hourly limit in Settings
  // lifts a limit lock right away instead of waiting for the next clock hour.
  private aiUsable(ctx: DanmakuContext, now: number): boolean {
    if (ctx.prefs.source === 'local') return false
    if (!this.deps.requestAi || (this.deps.aiSupported && !this.deps.aiSupported())) return false
    if (this.aiBlockedUntil > 0 && (now >= this.aiBlockedUntil || (this.aiBlockedLimit !== null && ctx.prefs.hourlyAiLimit > this.aiBlockedLimit))) {
      this.aiBlockedUntil = 0
      this.aiBlockedLimit = null
    }
    return now >= this.aiBlockedUntil
  }

  private canAskAiNow(ctx: DanmakuContext, now: number): boolean {
    if (ctx.prefs.source === 'local' || !this.aiUsable(ctx, now)) return false
    if (this.aiBusy || this.aiBufferCount >= 3) return false
    return this.lastAiRequestAt === 0 || now - this.lastAiRequestAt >= AI_COOLDOWN_MS[ctx.prefs.source]
  }

  private fill(entry: Queued, running: readonly DanmakuActivity[], recentDoneFor: (key: string) => string[], locale: UiLocale): DanmakuRenderItem {
    const { activity } = entry
    if (!activity) return entry.item
    const live = running.find((each) => each.key === activity.key) ?? activity
    const done = recentDoneFor(activity.key)
    return { ...entry.item, text: fillDanmakuLine(entry.item.text, live, done.length > 0 ? done : entry.recentDone, locale) }
  }

  private async maybeRefillAi(
    events: readonly DanmakuEvent[],
    running: readonly DanmakuActivity[],
    ctx: DanmakuContext,
    now: number
  ): Promise<void> {
    const { prefs, locale } = ctx
    const requestAi = this.deps.requestAi
    if (!requestAi || !this.canAskAiNow(ctx, now)) return

    const selected: { activity: DanmakuActivity; kind: DanmakuEventKind; recentDone: readonly string[] }[] = []
    const seen = new Set<string>()
    for (const ev of events) {
      if (seen.has(ev.activity.key)) continue
      seen.add(ev.activity.key)
      selected.push({ activity: ev.activity, kind: ev.kind, recentDone: ev.recentDone })
      if (selected.length >= MAX_AI_SNAPSHOTS) break
    }
    for (const act of running) {
      if (selected.length >= MAX_AI_SNAPSHOTS) break
      if (seen.has(act.key)) continue
      seen.add(act.key)
      selected.push({ activity: act, kind: 'progress', recentDone: [] })
    }
    if (selected.length === 0) return

    const snapshots = selected.map((entry) => toDanmakuSnapshot(entry.activity, entry.kind, entry.recentDone))
    const primaryConv = selected.find((entry) => entry.activity.conversationId)?.activity.conversationId
    const voice = danmakuVoice(prefs)
    const customPrompt = prefs.tone === 'custom' ? prefs.customPrompt.trim() : ''
    const requestGeneration = this.generation

    this.aiBusy = true
    this.lastAiRequestAt = now

    try {
      const result = await requestAi({
        tone: prefs.tone,
        ...(customPrompt ? { customPrompt } : {}),
        locale,
        count: 6,
        snapshots,
        hourlyLimit: prefs.hourlyAiLimit,
        ...(prefs.agent ? { agent: prefs.agent } : {}),
        ...(prefs.providerId ? { providerId: prefs.providerId } : {}),
        ...(prefs.model.trim() ? { model: prefs.model.trim() } : {}),
        ...(primaryConv && !prefs.providerId && !prefs.agent ? { conversationId: primaryConv } : {})
      })
      if (!result) return
      if (result.skipped === 'limit') {
        this.aiBlockedUntil = nextClockHour(this.now())
        this.aiBlockedLimit = Math.max(prefs.hourlyAiLimit, result.hourRequests ?? prefs.hourlyAiLimit)
        return
      }
      // 'busy': another window's request is still out; the cooldown already spaces the next try.
      if (result.skipped || result.lines.length === 0) return

      const emittedAt = this.now()
      // Always keep what the model wrote under the voice it was asked for, even if the user
      // switched voices while the request was in flight.
      this.local.mergeSavedCorpus(result.lines.map((line) => ({
        text: line.text,
        variant: line.variant,
        ...(line.badge ? { badge: line.badge } : {}),
        tone: prefs.tone,
        ...(voice.persona ? { persona: voice.persona } : {}),
        kind: selected[line.sourceIndex ?? 0]?.kind,
        locale,
        createdAt: emittedAt
      })))

      // If voice/scope was cleared while in flight, do not play stale-voice lines on screen.
      if (requestGeneration !== this.generation) return

      for (const line of result.lines) {
        const source = selected[line.sourceIndex ?? 0] ?? selected[0]
        const linked = source?.activity
        this.enqueue({
          item: this.buildItem({
            text: line.text,
            variant: line.variant,
            tone: prefs.tone,
            skinMode: prefs.skin,
            presentationMode: prefs.presentation,
            reduced: ctx.reduced,
            badge: line.badge,
            spark: line.variant === 'spotlight',
            agent: line.variant === 'progress' ? linked?.agent : undefined,
            sourceLabel: linked && !linked.isCurrent ? linked.title : undefined,
            pinned: null,
            now: emittedAt
          }),
          activity: linked,
          recentDone: source?.recentDone ?? [],
          settled: false,
          fromAi: true
        }, false)
        this.aiBufferCount += 1
      }
      this.deps.onQueued?.()
    } catch {
      // Silent fallback: local commentary keeps flowing without disturbing the user.
    } finally {
      this.aiBusy = false
    }
  }

  private enqueue(entry: Queued, priority: boolean): void {
    // Under concurrent multi-task updates, replace an un-emitted local progress/nudge line for the
    // same task rather than letting one chatty task flood the queue and starve others.
    if (!priority && !entry.settled && !entry.fromAi && entry.item.pinned === null && entry.activity) {
      const existingIdx = this.queue.findIndex((each) =>
        !each.settled
        && !each.fromAi
        && each.item.pinned === null
        && each.activity?.key === entry.activity?.key)
      if (existingIdx >= 0) {
        this.queue[existingIdx] = entry
        return
      }
    }

    if (priority) this.queue.unshift(entry)
    else this.queue.push(entry)
    while (this.queue.length > MAX_QUEUE_SIZE) {
      const dropIndex = this.queue.findIndex((each) => each.item.pinned === null && !each.settled && each.item.variant === 'chatter')
      const fallbackIndex = dropIndex >= 0
        ? dropIndex
        : this.queue.findIndex((each) => each.item.pinned === null && !each.settled)
      const anyScrollIndex = fallbackIndex >= 0
        ? fallbackIndex
        : this.queue.findIndex((each) => each.item.pinned === null)
      if (anyScrollIndex >= 0) {
        const [dropped] = this.queue.splice(anyScrollIndex, 1)
        if (dropped?.fromAi && this.aiBufferCount > 0) this.aiBufferCount -= 1
      } else {
        this.queue.pop()
      }
    }
  }

  private buildItem(input: {
    text: string
    variant: DanmakuVariant
    tone: DanmakuTone
    skinMode: DanmakuPreferences['skin']
    presentationMode: DanmakuPresentation
    reduced: boolean
    currentSettled?: boolean
    badge?: string
    spark: boolean
    agent?: AgentKind
    sourceLabel?: string
    jumpTarget?: DanmakuJumpTarget
    awaitingKey?: string
    queueMore?: number
    pinned: 'top' | 'bottom' | null
    now: number
  }): DanmakuRenderItem {
    const skin = pickDanmakuSkin(input.skinMode, this.lastSkin, this.deps.random)
    this.lastSkin = skin
    this.popCounter = (this.popCounter + 1) % 4
    const popAccent: 0 | 1 | 2 | 3 = input.variant === 'chatter'
      ? (this.popCounter === 1 ? 1 : this.popCounter === 2 ? 2 : this.popCounter === 3 ? 3 : 0)
      : 0
    const seq = ++this.seq
    const presentation = input.pinned !== null
      ? 'popup'
      : pickDanmakuPresentation(input.presentationMode, input.variant, seq, input.currentSettled, input.reduced)

    return {
      id: `dm-${seq}-${input.now}`,
      text: input.text,
      variant: input.variant,
      tone: input.tone,
      skin,
      presentation,
      popAccent,
      spark: input.spark || (input.variant === 'chatter' && popAccent === 2),
      badge: input.badge,
      agent: input.agent,
      sourceLabel: input.sourceLabel,
      jumpTarget: input.jumpTarget,
      ...(input.awaitingKey ? { awaitingKey: input.awaitingKey } : {}),
      ...(input.queueMore !== undefined ? { queueMore: input.queueMore } : {}),
      pinned: input.pinned,
      createdAt: input.now
    }
  }
}
