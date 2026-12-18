import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_DANMAKU_HOURLY_REQUESTS } from '@antumi/protocol'
import type { DanmakuActivity, DanmakuEvent } from './danmaku-events'
import { DEFAULT_DANMAKU_PREFERENCES, type DanmakuPreferences } from './danmaku-preferences'
import { DanmakuScheduler, nextClockHour, pickDanmakuPresentation, type DanmakuContext } from './danmaku-scheduler'

const ACTIVITY: DanmakuActivity = {
  key: 'task:bg-1',
  mode: 'task',
  title: '登录重构',
  agent: 'claude',
  actor: 'Claude',
  action: '运行 vitest',
  state: 'running',
  elapsedSec: 120,
  target: { kind: 'task', id: 'bg-1' },
  isCurrent: false
}

function makeEvent(kind: DanmakuEvent['kind'], at: number, overrides: Partial<DanmakuEvent> = {}): DanmakuEvent {
  return {
    id: `ev-${kind}-${at}`,
    kind,
    activity: ACTIVITY,
    recentDone: ['修改 auth.ts'],
    fromBackground: true,
    at,
    ...overrides
  }
}

function ctx(overrides: Partial<DanmakuPreferences> = {}, reduced = false): DanmakuContext {
  return { prefs: { ...DEFAULT_DANMAKU_PREFERENCES, enabled: true, ...overrides }, locale: 'zh-CN', reduced }
}

const noDone = () => []
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('DanmakuScheduler', () => {
  it('never calls a model by default and pins a banner with a way there for background work', () => {
    const now = 10_000
    const requestAi = vi.fn()
    const scheduler = new DanmakuScheduler({ requestAi, aiSupported: () => true, now: () => now })

    scheduler.handleEvents([makeEvent('completed', now)], [], ctx())
    expect(requestAi).not.toHaveBeenCalled()

    const banner = scheduler.tick([], noDone, ctx(), 0)
    expect(banner?.variant).toBe('milestone')
    expect(banner?.pinned).toBe('top')
    expect(banner?.jumpTarget).toEqual({ kind: 'task', id: 'bg-1' })
    expect(banner?.sourceLabel).toBe('登录重构')
    expect(banner?.text).not.toMatch(/[{}]/)
  })

  it('turns what settles in the current view into a scrolling highlight with no jump', () => {
    let now = 10_000
    const scheduler = new DanmakuScheduler({ now: () => now })
    const current = { ...ACTIVITY, isCurrent: true }
    for (const kind of ['completed', 'awaiting', 'failed'] as const) {
      scheduler.handleEvents([makeEvent(kind, now, { activity: current, fromBackground: false })], [], ctx())
    }
    const shown = []
    for (let i = 0; i < 3; i++) {
      now += 5_000
      const item = scheduler.tick([], noDone, ctx(), 0)
      if (item) shown.push(item)
    }
    expect(shown).toHaveLength(3)
    for (const item of shown) {
      expect(item.variant).toBe('highlight')
      expect(item.pinned).toBeNull()
      expect(item.jumpTarget).toBeUndefined()
    }
  })

  it('nudges about work that is running, never about work waiting for the user', () => {
    let now = 10_000
    const scheduler = new DanmakuScheduler({ now: () => now })
    const waiting = { ...ACTIVITY, key: 'task:bg-2', state: 'awaiting' as const, action: '运行 rm -rf dist' }
    now += 20_000
    expect(scheduler.tick([waiting], noDone, ctx(), 0)).toBeNull()
    now += 20_000
    expect(scheduler.tick([waiting, ACTIVITY], noDone, ctx(), 0)?.text).not.toContain('rm -rf')
  })

  it('enforces maxVisible for scrolling lines while letting banners through', () => {
    let now = 20_000
    const scheduler = new DanmakuScheduler({ now: () => now })
    const c = ctx({ maxVisible: 3 })

    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], c)
    now += 5_000
    expect(scheduler.tick([ACTIVITY], noDone, c, 3)).toBeNull()
    expect(scheduler.tick([ACTIVITY], noDone, c, 2)).not.toBeNull()

    scheduler.handleEvents([makeEvent('awaiting', now)], [ACTIVITY], c)
    const alert = scheduler.tick([ACTIVITY], noDone, c, 3)
    expect(alert?.variant).toBe('alert')
    expect(alert?.pinned).toBe('bottom')
    expect(alert?.jumpTarget).toEqual({ kind: 'task', id: 'bg-1' })
  })

  it('sends the hourly limit, respects the cooldown and fills lines from the activity they were written for', async () => {
    let now = 100_000
    const other: DanmakuActivity = { ...ACTIVITY, key: 'task:bg-2', title: '支付页', target: { kind: 'task', id: 'bg-2' } }
    const requestAi = vi.fn().mockResolvedValue({
      lines: [{ text: '「{title}」还在「{step}」里打转', variant: 'progress', sourceIndex: 1 }],
      model: 'small',
      hourRequests: 1
    })
    const scheduler = new DanmakuScheduler({ requestAi, aiSupported: () => true, now: () => now })
    const c = ctx({ source: 'ai', hourlyAiLimit: 30 })

    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY, other], c)
    expect(requestAi).toHaveBeenCalledTimes(1)
    expect(requestAi.mock.calls[0]?.[0]).toMatchObject({ hourlyLimit: 30, tone: 'roast' })
    await flush()

    // Shown later, over that activity as it is by then.
    const moved = { ...other, action: '改 checkout.ts' }
    const line = scheduler.tick([ACTIVITY, moved], noDone, c, 0)
    expect(line?.text).toBe('「支付页」还在「改 checkout.ts」里打转')

    now += 10_000
    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], c)
    expect(requestAi).toHaveBeenCalledTimes(1)
  })

  it('stops asking until the next clock hour once core says the hour is spent', async () => {
    const start = new Date(2026, 11, 3, 10, 20).getTime()
    let now = start
    const requestAi = vi.fn().mockResolvedValue({ lines: [], model: null, skipped: 'limit', hourRequests: DEFAULT_DANMAKU_HOURLY_REQUESTS })
    const scheduler = new DanmakuScheduler({ requestAi, aiSupported: () => true, now: () => now })
    const c = ctx({ source: 'ai' })

    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], c)
    await flush()
    expect(requestAi).toHaveBeenCalledTimes(1)

    // Past the cooldown but within the hour: lines still come, from the bank.
    now = new Date(2026, 11, 3, 10, 59, 59).getTime()
    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], c)
    await flush()
    expect(requestAi).toHaveBeenCalledTimes(1)
    expect(scheduler.tick([ACTIVITY], noDone, c, 0)).not.toBeNull()

    now = nextClockHour(start)
    expect(now).toBe(new Date(2026, 11, 3, 11, 0).getTime())
    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], c)
    expect(requestAi).toHaveBeenCalledTimes(2)
  })

  it('tries again after the cooldown when another request was still out', async () => {
    let now = 300_000
    const requestAi = vi.fn().mockResolvedValue({ lines: [], model: null, skipped: 'busy' })
    const scheduler = new DanmakuScheduler({ requestAi, aiSupported: () => true, now: () => now })
    const c = ctx({ source: 'ai' })

    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], c)
    await flush()
    now += 10_000
    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], c)
    await flush()
    expect(requestAi).toHaveBeenCalledTimes(1)

    now += 40_000
    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], c)
    expect(requestAi).toHaveBeenCalledTimes(2)
  })

  it('still honors explicit AI mode when OS animations are disabled, while default local mode stays 0-token', async () => {
    const now = 400_000
    const requestAi = vi.fn().mockResolvedValue({
      lines: [{ text: '「{title}」推进到 {step}', variant: 'progress', sourceIndex: 0 }],
      model: 'small',
      hourRequests: 1
    })
    const scheduler = new DanmakuScheduler({ requestAi, aiSupported: () => true, now: () => now })

    // Default local mode spends nothing regardless of OS reduced-motion.
    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], ctx({ source: 'local' }, true))
    expect(requestAi).not.toHaveBeenCalled()

    // Explicitly opting into AI works across PC platforms even when OS animations are turned off.
    scheduler.handleEvents([makeEvent('progress', now + 1)], [ACTIVITY], ctx({ source: 'ai' }, true))
    await flush()
    expect(requestAi).toHaveBeenCalledTimes(1)
  })

  it('fills a custom line a model wrote from the activity it was written for', async () => {
    const now = 500_000
    const requestAi = vi.fn().mockResolvedValue({
      lines: [{ text: '{actor} 又把「{title}」盘活了', variant: 'chatter', sourceIndex: 0 }],
      model: 'small'
    })
    const scheduler = new DanmakuScheduler({ requestAi, aiSupported: () => true, now: () => now })
    const c = ctx({ source: 'ai', tone: 'custom', customPrompt: '武侠说书人' })
    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], c)
    await flush()
    expect(requestAi.mock.calls[0]?.[0]).toMatchObject({ tone: 'custom', customPrompt: '武侠说书人' })
    expect(scheduler.tick([ACTIVITY], noDone, c, 0)?.text).toBe('Claude 又把「登录重构」盘活了')
  })

  it('lifts the hourly limit lock right away when the user raises hourlyAiLimit mid-hour', async () => {
    const start = new Date(2026, 11, 3, 10, 20).getTime()
    let now = start
    const requestAi = vi.fn()
      .mockResolvedValueOnce({ lines: [], model: null, skipped: 'limit', hourRequests: 5 })
      .mockResolvedValueOnce({ lines: [{ text: '「{title}」继续冲刺 {step}', variant: 'progress', sourceIndex: 0 }], model: 'small', hourRequests: 6 })
    const scheduler = new DanmakuScheduler({ requestAi, aiSupported: () => true, now: () => now })

    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], ctx({ source: 'ai', hourlyAiLimit: 5 }))
    await flush()
    expect(requestAi).toHaveBeenCalledTimes(1)

    // Still locked at 5/h within the same clock hour.
    now += 60_000
    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], ctx({ source: 'ai', hourlyAiLimit: 5 }))
    await flush()
    expect(requestAi).toHaveBeenCalledTimes(1)

    // Raising the limit to 20/h unlocks immediately without waiting for 11:00.
    now += 60_000
    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], ctx({ source: 'ai', hourlyAiLimit: 20 }))
    await flush()
    expect(requestAi).toHaveBeenCalledTimes(2)
  })

  it('serializes two concurrent background confirmations so the second appears only after the first is resolved', () => {
    let now = 600_000
    const scheduler = new DanmakuScheduler({ now: () => now })
    const actA: DanmakuActivity = { ...ACTIVITY, key: 'task:a', title: '任务A', state: 'awaiting', awaitingId: 'a:1', target: { kind: 'task', id: 'a' } }
    const actB: DanmakuActivity = { ...ACTIVITY, key: 'task:b', title: '任务B', state: 'awaiting', awaitingId: 'b:1', target: { kind: 'task', id: 'b' } }

    const effect = scheduler.handleEvents([
      makeEvent('awaiting', now, { activity: actA }),
      makeEvent('awaiting', now + 1, { activity: actB })
    ], [actA, actB], ctx())

    // Only A is emitted, already carrying queueMore = 1.
    const first = scheduler.tick([actA, actB], noDone, ctx(), 0)
    expect(first?.awaitingKey).toBe('task:a')
    expect(first?.queueMore).toBe(1)
    expect(effect.updateCount).toEqual({ key: 'task:a', queueMore: 1 })
    // No second awaiting banner conflicts while A is still unresolved.
    now += 5_000
    expect(scheduler.tick([actA, actB], noDone, ctx(), 0)).toBeNull()

    // Once A is approved (transitions to running), A is dismissed and B immediately pops up.
    const synced = scheduler.syncActivities(new Map([
      ['task:a', { ...actA, state: 'running', awaitingId: undefined }],
      ['task:b', actB]
    ]), ctx())
    expect(synced.dismissKeys).toEqual(['task:a'])
    const second = scheduler.tick([{ ...actA, state: 'running' }, actB], noDone, ctx(), 0)
    expect(second?.awaitingKey).toBe('task:b')
    expect(second?.queueMore).toBe(0)
  })

  it('lets later confirmations through once the one in turn has faded unanswered', () => {
    const now = 650_000
    const scheduler = new DanmakuScheduler({ now: () => now })
    const actA: DanmakuActivity = { ...ACTIVITY, key: 'task:a', title: '任务A', state: 'awaiting', awaitingId: 'a:1', target: { kind: 'task', id: 'a' } }
    const actB: DanmakuActivity = { ...ACTIVITY, key: 'task:b', title: '任务B', state: 'awaiting', awaitingId: 'b:1', target: { kind: 'task', id: 'b' } }
    const actC: DanmakuActivity = { ...ACTIVITY, key: 'task:c', title: '任务C', state: 'awaiting', awaitingId: 'c:1', target: { kind: 'task', id: 'c' } }

    scheduler.handleEvents([makeEvent('awaiting', now, { activity: actA }), makeEvent('awaiting', now + 1, { activity: actB })], [actA, actB], ctx())
    expect(scheduler.tick([actA, actB], noDone, ctx(), 0)?.awaitingKey).toBe('task:a')

    // The stage reports a banner that faded by itself the way it reports one the user closed.
    scheduler.dismissAwaiting('task:a', ctx())
    expect(scheduler.tick([actA, actB], noDone, ctx(), 0)?.awaitingKey).toBe('task:b')
    scheduler.dismissAwaiting('task:b', ctx())

    // A is still waiting, and a new one is told all the same.
    scheduler.handleEvents([makeEvent('awaiting', now + 2, { activity: actC })], [actA, actB, actC], ctx())
    expect(scheduler.tick([actA, actB, actC], noDone, ctx(), 0)?.awaitingKey).toBe('task:c')
  })

  it('ignores stale in-flight AI lines after voice switch and skips stale progress for finished tasks', async () => {
    let now = 700_000
    let resolveAi!: (value: { lines: { text: string; variant: 'progress'; sourceIndex: number }[]; model: string }) => void
    const requestAi = vi.fn(() => new Promise<{ lines: { text: string; variant: 'progress'; sourceIndex: number }[]; model: string }>((resolve) => {
      resolveAi = resolve
    }))
    const scheduler = new DanmakuScheduler({ requestAi, aiSupported: () => true, now: () => now })

    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], ctx({ source: 'ai', tone: 'roast' }))
    // User switches tone while the AI call is still in flight.
    scheduler.clear(true)
    resolveAi({ lines: [{ text: '旧人设弹幕 {title}', variant: 'progress', sourceIndex: 0 }], model: 'small' })
    await flush()
    expect(scheduler.pendingCount()).toBe(0)
    const next = scheduler.tick([ACTIVITY], noDone, ctx({ source: 'ai', tone: 'encourage' }), 0)
    expect(next?.text).not.toContain('旧人设弹幕')
    expect(next?.tone).toBe('encourage')

    // Enqueue a progress event for ACTIVITY, then ACTIVITY finishes before tick() drains it.
    now += 10_000
    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], ctx({ source: 'local' }))
    expect(scheduler.pendingCount()).toBe(1)
    expect(scheduler.tick([], noDone, ctx({ source: 'local' }), 0)).toBeNull()
  })

  it('supports scroll, popup and mixed presentation modes while keeping current-view settled lines scrolling in mixed', () => {
    expect(pickDanmakuPresentation('scroll', 'spotlight', 1)).toBe('scroll')
    expect(pickDanmakuPresentation('popup', 'chatter', 1)).toBe('popup')
    expect(pickDanmakuPresentation('mixed', 'spotlight', 1)).toBe('popup')
    expect(pickDanmakuPresentation('mixed', 'highlight', 2, true)).toBe('scroll')
    expect(pickDanmakuPresentation('mixed', 'progress', 3)).toBe('popup')
    expect(pickDanmakuPresentation('mixed', 'progress', 4)).toBe('scroll')
    // Less motion asked of the system: only a user who picked scrolling gets it.
    expect(pickDanmakuPresentation('mixed', 'progress', 4, false, true)).toBe('popup')
    expect(pickDanmakuPresentation('mixed', 'highlight', 2, true, true)).toBe('popup')
    expect(pickDanmakuPresentation('scroll', 'progress', 4, false, true)).toBe('scroll')
  })
})
