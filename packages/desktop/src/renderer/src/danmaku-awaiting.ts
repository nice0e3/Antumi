import type { DanmakuActivity, DanmakuEvent } from './danmaku-events'

export const MAX_DANMAKU_AWAITING_QUEUE = 20

type AwaitingEntry = {
  key: string
  awaitingId: string
  event: DanmakuEvent
  // True once the user navigated to this confirmation; hold the next one until they resolve or leave it.
  inView: boolean
}

export type AwaitingQueueUpdate = {
  // The single confirmation banner that should appear now, plus how many more wait behind it.
  show: { event: DanmakuEvent; queueMore: number } | null
  // Activity keys whose on-screen confirmation banner should be removed immediately.
  dismissKeys: string[]
  // Update the "+N" queued-count badge on the currently visible confirmation banner in place.
  updateCount: { key: string; queueMore: number } | null
}

const EMPTY_UPDATE: AwaitingQueueUpdate = { show: null, dismissKeys: [], updateCount: null }

function awaitingIdentity(activity: DanmakuActivity): string {
  return activity.awaitingId ?? `${activity.key}:${activity.action ?? ''}`
}

// Serializes background confirmation reminders so two approvals never collide or evict each other:
// only one confirmation is active at a time, and resolving or dismissing it promotes the next one.
export class DanmakuAwaitingQueue {
  private active: AwaitingEntry | null = null
  private queue: AwaitingEntry[] = []

  clear(): void {
    this.active = null
    this.queue = []
  }

  activeKey(): string | null {
    return this.active?.key ?? null
  }

  queuedCount(): number {
    return this.queue.length
  }

  hasPending(): boolean {
    return this.active !== null || this.queue.length > 0
  }

  enqueue(event: DanmakuEvent): AwaitingQueueUpdate {
    if (event.kind !== 'awaiting' || !event.fromBackground) return EMPTY_UPDATE
    const key = event.activity.key
    const awaitingId = awaitingIdentity(event.activity)

    if (this.active && this.active.key === key) {
      if (this.active.awaitingId === awaitingId) {
        this.active.event = event
        return EMPTY_UPDATE
      }
      // Same activity raised a new confirmation request (e.g. second approval or next squad member).
      this.active = { key, awaitingId, event, inView: false }
      return { show: { event, queueMore: this.queue.length }, dismissKeys: [key], updateCount: null }
    }

    if (!this.active) {
      this.queue = this.queue.filter((entry) => entry.key !== key)
      this.active = { key, awaitingId, event, inView: false }
      return { show: { event, queueMore: this.queue.length }, dismissKeys: [], updateCount: null }
    }

    const existing = this.queue.find((entry) => entry.key === key)
    if (existing) {
      existing.awaitingId = awaitingId
      existing.event = event
      return EMPTY_UPDATE
    }

    this.queue.push({ key, awaitingId, event, inView: false })
    if (this.queue.length > MAX_DANMAKU_AWAITING_QUEUE) {
      this.queue.shift()
    }
    return {
      show: null,
      dismissKeys: [],
      updateCount: this.active.inView ? null : { key: this.active.key, queueMore: this.queue.length }
    }
  }

  // Reconciles active and queued confirmations against live activity state so external resolutions
  // (sidebar, split pane, phone) never pop stale alerts and immediately advance to the next one.
  sync(activities: ReadonlyMap<string, DanmakuActivity>): AwaitingQueueUpdate {
    const dismissKeys: string[] = []
    const prevQueueLen = this.queue.length

    const refreshed: AwaitingEntry[] = []
    for (const entry of this.queue) {
      const live = activities.get(entry.key)
      if (!live || live.state !== 'awaiting') continue
      refreshed.push({
        key: entry.key,
        awaitingId: awaitingIdentity(live),
        event: { ...entry.event, activity: live, fromBackground: !live.isCurrent },
        inView: false
      })
    }
    this.queue = refreshed

    if (this.active) {
      const live = activities.get(this.active.key)
      if (!live || live.state !== 'awaiting') {
        dismissKeys.push(this.active.key)
        this.active = null
        const promoted = this.promoteNext(activities)
        return {
          show: promoted ? { event: promoted.event, queueMore: this.queue.length } : null,
          dismissKeys,
          updateCount: null
        }
      }

      const nextId = awaitingIdentity(live)
      if (live.isCurrent) {
        if (!this.active.inView) {
          this.active.inView = true
          dismissKeys.push(this.active.key)
        }
        this.active.awaitingId = nextId
        this.active.event = { ...this.active.event, activity: live, fromBackground: false }
        return { show: null, dismissKeys, updateCount: null }
      }

      if (this.active.inView) {
        // User visited the awaiting task and navigated away without resolving it: defer to back if
        // another confirmation is waiting so they can process the next one without getting stuck.
        const deferred: AwaitingEntry = {
          key: this.active.key,
          awaitingId: nextId,
          event: { ...this.active.event, activity: live, fromBackground: true },
          inView: false
        }
        if (this.hasBackgroundQueued(activities)) {
          this.active = null
          this.queue.push(deferred)
          const promoted = this.promoteNext(activities)
          return {
            show: promoted ? { event: promoted.event, queueMore: this.queue.length } : null,
            dismissKeys,
            updateCount: null
          }
        }
        this.active = deferred
        return { show: null, dismissKeys, updateCount: null }
      }

      if (this.active.awaitingId !== nextId) {
        dismissKeys.push(this.active.key)
        this.active = {
          key: this.active.key,
          awaitingId: nextId,
          event: { ...this.active.event, activity: live, fromBackground: true },
          inView: false
        }
        return { show: { event: this.active.event, queueMore: this.queue.length }, dismissKeys, updateCount: null }
      }

      this.active.event = { ...this.active.event, activity: live, fromBackground: true }
      if (this.queue.length !== prevQueueLen) {
        return { show: null, dismissKeys, updateCount: { key: this.active.key, queueMore: this.queue.length } }
      }
      return EMPTY_UPDATE
    }

    const promoted = this.promoteNext(activities)
    if (promoted) {
      return { show: { event: promoted.event, queueMore: this.queue.length }, dismissKeys, updateCount: null }
    }
    return EMPTY_UPDATE
  }

  markJumped(key: string): void {
    if (this.active && this.active.key === key) {
      this.active.inView = true
    }
  }

  dismiss(key: string): AwaitingQueueUpdate {
    if (!this.active || this.active.key !== key) {
      return { show: null, dismissKeys: [key], updateCount: null }
    }
    this.active = null
    const promoted = this.promoteNext()
    return {
      show: promoted ? { event: promoted.event, queueMore: this.queue.length } : null,
      dismissKeys: [key],
      updateCount: null
    }
  }

  private hasBackgroundQueued(activities?: ReadonlyMap<string, DanmakuActivity>): boolean {
    return this.queue.some((entry) => {
      if (!activities) return entry.event.fromBackground
      const live = activities.get(entry.key)
      return Boolean(live && live.state === 'awaiting' && !live.isCurrent)
    })
  }

  private promoteNext(activities?: ReadonlyMap<string, DanmakuActivity>): AwaitingEntry | null {
    for (let i = 0; i < this.queue.length; i++) {
      const candidate = this.queue[i]
      if (!candidate) continue
      if (activities) {
        const live = activities.get(candidate.key)
        if (!live || live.state !== 'awaiting' || live.isCurrent) continue
        this.queue.splice(i, 1)
        this.active = {
          key: candidate.key,
          awaitingId: awaitingIdentity(live),
          event: { ...candidate.event, activity: live, fromBackground: true },
          inView: false
        }
        return this.active
      }
      if (!candidate.event.fromBackground) continue
      this.queue.splice(i, 1)
      this.active = { ...candidate, inView: false }
      return this.active
    }
    return null
  }
}
