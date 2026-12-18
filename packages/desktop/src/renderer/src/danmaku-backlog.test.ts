import { describe, expect, it } from 'vitest'
import type { DanmakuActivity, DanmakuEvent } from './danmaku-events'
import { danmakuBacklogSummary, holdDanmakuEvents, MAX_DANMAKU_BACKLOG, releaseDanmakuBacklog } from './danmaku-backlog'

function activity(key: string): DanmakuActivity {
  return { key, mode: 'task', title: key, action: null, state: 'running', elapsedSec: 0, target: { kind: 'task', id: key }, isCurrent: false }
}

function event(kind: DanmakuEvent['kind'], key: string, at: number): DanmakuEvent {
  return { id: `${kind}-${key}-${at}`, kind, activity: activity(key), recentDone: [], fromBackground: true, at }
}

const stillAwaiting = (keys: readonly string[]) => (key: string) => (keys.includes(key) ? 'awaiting' : 'running')

describe('danmaku backlog', () => {
  it('keeps what settled and drops the chatter in between', () => {
    const held = holdDanmakuEvents([], [
      event('progress', 'a', 1),
      event('started', 'b', 2),
      event('nudge', 'c', 3),
      event('round', 'd', 4),
      event('completed', 'e', 5),
      event('failed', 'f', 6),
      event('awaiting', 'g', 7)
    ])
    expect(held.map((each) => each.kind)).toEqual(['completed', 'failed', 'awaiting'])
  })

  it('keeps one entry per activity, the newest', () => {
    const held = holdDanmakuEvents([event('awaiting', 'a', 1)], [event('completed', 'a', 2)])
    expect(held).toHaveLength(1)
    expect(held[0]?.kind).toBe('completed')
  })

  it('stays bounded, dropping the oldest', () => {
    const many = Array.from({ length: MAX_DANMAKU_BACKLOG + 5 }, (_, i) => event('completed', `t${i}`, i))
    const held = holdDanmakuEvents([], many)
    expect(held).toHaveLength(MAX_DANMAKU_BACKLOG)
    expect(held[0]?.activity.key).toBe('t5')
  })

  it('drops a wait that was answered meanwhile', () => {
    const released = releaseDanmakuBacklog([event('awaiting', 'a', 1), event('awaiting', 'b', 2)], stillAwaiting(['b']))
    expect(released.awaiting.map((each) => each.activity.key)).toEqual(['b'])
    expect(released.shown).toEqual([])
    expect(released.folded).toBeNull()
  })

  it('separates background confirmations for serialized replay while folding excess completions and failures', () => {
    const backlog = [
      event('completed', 'c1', 1),
      event('failed', 'f1', 2),
      event('completed', 'c2', 3),
      event('awaiting', 'a1', 4),
      event('awaiting', 'a2', 5),
      event('failed', 'f2', 6)
    ]
    const released = releaseDanmakuBacklog(backlog, stillAwaiting(['a1', 'a2']))
    expect(released.awaiting.map((each) => each.activity.key)).toEqual(['a1', 'a2'])
    expect(released.shown.map((each) => each.activity.key)).toEqual(['f2', 'f1'])
    expect(released.folded).toEqual({ awaiting: 0, failed: 0, completed: 2 })
  })

  it('tells the rest in one line, an alert when anything failed or waits', () => {
    expect(danmakuBacklogSummary({ awaiting: 0, failed: 1, completed: 2 }, 'en').variant).toBe('alert')
    const done = danmakuBacklogSummary({ awaiting: 0, failed: 0, completed: 3 }, 'zh-CN')
    expect(done.variant).toBe('milestone')
    expect(done.text).toContain('3')
  })
})
