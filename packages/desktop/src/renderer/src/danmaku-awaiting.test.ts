import { describe, expect, it } from 'vitest'
import type { DanmakuActivity, DanmakuEvent } from './danmaku-events'
import { DanmakuAwaitingQueue } from './danmaku-awaiting'

function activity(key: string, overrides: Partial<DanmakuActivity> = {}): DanmakuActivity {
  return {
    key,
    mode: 'task',
    title: key,
    action: `approve ${key}`,
    state: 'awaiting',
    elapsedSec: 10,
    awaitingId: `${key}:req-1`,
    target: { kind: 'task', id: key },
    isCurrent: false,
    ...overrides
  }
}

function awaitingEvent(key: string, at: number, overrides: Partial<DanmakuActivity> = {}): DanmakuEvent {
  const act = activity(key, overrides)
  return {
    id: `ev-${key}-${at}`,
    kind: 'awaiting',
    activity: act,
    recentDone: [],
    fromBackground: !act.isCurrent,
    at
  }
}

describe('DanmakuAwaitingQueue', () => {
  it('shows only one confirmation at a time and promotes the next once the active one is resolved', () => {
    const queue = new DanmakuAwaitingQueue()
    const first = queue.enqueue(awaitingEvent('a', 1))
    expect(first.show?.event.activity.key).toBe('a')
    expect(first.show?.queueMore).toBe(0)

    const second = queue.enqueue(awaitingEvent('b', 2))
    expect(second.show).toBeNull()
    expect(second.updateCount).toEqual({ key: 'a', queueMore: 1 })

    const third = queue.enqueue(awaitingEvent('c', 3))
    expect(third.show).toBeNull()
    expect(third.updateCount).toEqual({ key: 'a', queueMore: 2 })

    // Resolve 'a' (transitions back to running): dismisses 'a' and immediately promotes 'b'.
    const afterA = queue.sync(new Map([
      ['a', activity('a', { state: 'running' })],
      ['b', activity('b')],
      ['c', activity('c')]
    ]))
    expect(afterA.dismissKeys).toEqual(['a'])
    expect(afterA.show?.event.activity.key).toBe('b')
    expect(afterA.show?.queueMore).toBe(1)

    // Resolve 'c' externally before its turn: pruned silently and 'b' badge drops to 0.
    const afterExternalC = queue.sync(new Map([
      ['b', activity('b')],
      ['c', activity('c', { state: 'completed' })]
    ]))
    expect(afterExternalC.show).toBeNull()
    expect(afterExternalC.updateCount).toEqual({ key: 'b', queueMore: 0 })

    // Resolve 'b': queue is now empty.
    const afterB = queue.sync(new Map([
      ['b', activity('b', { state: 'running' })]
    ]))
    expect(afterB.dismissKeys).toEqual(['b'])
    expect(afterB.show).toBeNull()
    expect(queue.hasPending()).toBe(false)
  })

  it('hides the banner while the user jumps in to handle it, and promotes the next once handled or deferred', () => {
    const queue = new DanmakuAwaitingQueue()
    queue.enqueue(awaitingEvent('a', 1))
    queue.enqueue(awaitingEvent('b', 2))

    // User switches to 'a' to approve it: banner hides, 'b' waits until 'a' is handled.
    const jumped = queue.sync(new Map([
      ['a', activity('a', { isCurrent: true })],
      ['b', activity('b', { isCurrent: false })]
    ]))
    expect(jumped.dismissKeys).toEqual(['a'])
    expect(jumped.show).toBeNull()

    // User navigates away from 'a' without resolving it: 'a' moves to back and 'b' takes the front.
    const deferred = queue.sync(new Map([
      ['a', activity('a', { isCurrent: false })],
      ['b', activity('b', { isCurrent: false })]
    ]))
    expect(deferred.show?.event.activity.key).toBe('b')
    expect(deferred.show?.queueMore).toBe(1)
  })

  it('re-emits when the active task raises a brand-new confirmation id and advances on manual dismiss', () => {
    const queue = new DanmakuAwaitingQueue()
    queue.enqueue(awaitingEvent('a', 1, { awaitingId: 'a:req-1' }))
    queue.enqueue(awaitingEvent('b', 2, { awaitingId: 'b:req-1' }))

    const replaced = queue.sync(new Map([
      ['a', activity('a', { awaitingId: 'a:req-2', action: 'run pnpm build' })],
      ['b', activity('b', { awaitingId: 'b:req-1' })]
    ]))
    expect(replaced.dismissKeys).toEqual(['a'])
    expect(replaced.show?.event.activity.action).toBe('run pnpm build')
    expect(replaced.show?.queueMore).toBe(1)

    const dismissed = queue.dismiss('a')
    expect(dismissed.dismissKeys).toEqual(['a'])
    expect(dismissed.show?.event.activity.key).toBe('b')
    expect(dismissed.show?.queueMore).toBe(0)
  })
})
