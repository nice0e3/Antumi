import { describe, expect, it } from 'vitest'
import { MAX_PLUGIN_EVENT_BATCH, type PluginEvent } from '@antumi/protocol'
import { BREAKER_LIMIT, EventBreaker, MAX_QUEUED_PER_PLUGIN, mergeEvents, PluginEventQueue, type QueueItem } from './plugin-event-queue'

const status = (before: string, after: string, at = 1): PluginEvent => ({ name: 'task.statusChanged', at, data: { taskId: 't1', before, after } })
const event = (key: string, n = 1): QueueItem => ({ kind: 'event', key, event: { name: 'task.created', at: n, data: { taskId: key } } })
const schedule = (id: string): QueueItem => ({ kind: 'schedule', key: `schedule|${id}`, id })

describe('merging events of one key', () => {
  it('keeps the earliest before and the latest after of a status change', () => {
    expect(mergeEvents(status('pending', 'running', 1), status('running', 'review', 2))).toEqual(status('pending', 'review', 2))
  })

  it('drops a status change that came back to where it started', () => {
    expect(mergeEvents(status('running', 'review'), status('review', 'running'))).toBeNull()
  })

  it('lets the later of any other event stand', () => {
    const earlier: PluginEvent = { name: 'turn.ended', at: 1, data: { n: 1 } }
    const later: PluginEvent = { name: 'turn.ended', at: 2, data: { n: 2 } }
    expect(mergeEvents(earlier, later)).toBe(later)
  })
})

describe('a plugin\'s event queue', () => {
  it('replaces a queued event of the same key where it stands', () => {
    const queue = new PluginEventQueue()
    queue.push(event('a', 1))
    queue.push(event('b', 1))
    queue.push(event('a', 2))
    expect(queue.size).toBe(2)
    expect(queue.take().map((item) => item.kind === 'event' && [item.key, item.event.at])).toEqual([['a', 2], ['b', 1]])
  })

  it('merges queued status changes and removes a pair that cancels', () => {
    const queue = new PluginEventQueue()
    const change = (before: string, after: string): QueueItem => ({ kind: 'event', key: 'task.statusChanged|t1', event: status(before, after) })
    queue.push(change('pending', 'running'))
    queue.push(change('running', 'review'))
    expect(queue.take()).toMatchObject([{ event: { data: { before: 'pending', after: 'review' } } }])
    queue.push(change('running', 'review'))
    queue.push(change('review', 'running'))
    expect(queue.size).toBe(0)
  })

  it('takes a batch of events at most the size of a call, and a schedule alone', () => {
    const queue = new PluginEventQueue()
    for (let n = 0; n < MAX_PLUGIN_EVENT_BATCH + 3; n++) queue.push(event(`e${n}`))
    queue.push(schedule('sync'))
    queue.push(event('late'))
    expect(queue.take()).toHaveLength(MAX_PLUGIN_EVENT_BATCH)
    expect(queue.take()).toHaveLength(3)
    expect(queue.take()).toMatchObject([{ kind: 'schedule', id: 'sync' }])
    expect(queue.take()).toHaveLength(1)
    expect(queue.take()).toEqual([])
  })

  it('does not queue a schedule that already waits', () => {
    const queue = new PluginEventQueue()
    queue.push(schedule('sync'))
    queue.push(schedule('sync'))
    expect(queue.size).toBe(1)
  })

  it('drops the oldest past its cap and says how many', () => {
    const queue = new PluginEventQueue()
    for (let n = 0; n < MAX_QUEUED_PER_PLUGIN; n++) expect(queue.push(event(`e${n}`))).toBe(0)
    expect(queue.push(event('new'))).toBe(1)
    expect(queue.size).toBe(MAX_QUEUED_PER_PLUGIN)
    const taken = queue.take().flatMap((item) => item.kind === 'event' ? [item.key] : [])
    expect(taken[0]).toBe('e1')
  })
})

describe('the breaker', () => {
  it('trips on the fifth failure in a row and only then', () => {
    const breaker = new EventBreaker()
    for (let n = 1; n < BREAKER_LIMIT; n++) expect(breaker.failure('boom', n)).toBe(false)
    expect(breaker.paused).toBeNull()
    expect(breaker.failure('last', 99)).toBe(true)
    expect(breaker.paused).toEqual({ error: 'last', at: 99 })
  })

  it('counts only failures in a row', () => {
    const breaker = new EventBreaker()
    for (let round = 0; round < 3; round++) {
      for (let n = 1; n < BREAKER_LIMIT; n++) breaker.failure('boom', n)
      breaker.success()
    }
    expect(breaker.paused).toBeNull()
  })

  it('resumes on reset', () => {
    const breaker = new EventBreaker()
    for (let n = 0; n < BREAKER_LIMIT; n++) breaker.failure('boom', n)
    breaker.reset()
    expect(breaker.paused).toBeNull()
    expect(breaker.failure('again', 1)).toBe(false)
  })
})
