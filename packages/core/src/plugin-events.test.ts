import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_PLUGIN_EVENT_BATCH, PluginManifest, type PluginAccessScope, type PluginEvent } from '@antumi/protocol'
import { BREAKER_LIMIT } from './plugin-event-queue'
import { MAX_EVENT_PROCESSES, PluginEvents, subscriptions, UNINSTALLING_WAIT_MS, type PluginEventHost, type PluginEventTarget } from './plugin-events'

const ALL: PluginAccessScope[] = ['tasks:read', 'conversations:read', 'workspace:read', 'usage:read', 'sources:read']
// held: the scopes its access list ends up with, which a manifest could not declare short of what its events need.
const target = (id: string, events: string[], features?: string[], held: PluginAccessScope[] = ALL, schedules: object[] = []): PluginEventTarget => {
  const parsed = PluginManifest.parse({
    id, version: '1.0.0', engines: { antumi: '>=0.15.0 <1.0.0' }, contributes: { sources: [], pages: [], events, ...(schedules.length > 0 ? { schedules } : {}) },
    entry: { runtime: 'node', main: 'main.mjs' }, access: { antumi: ALL.map((scope) => ({ scope })) }
  })
  return { id, manifest: { ...parsed, access: parsed.access && { ...parsed.access, antumi: held.map((scope) => ({ scope })) } }, features }
}

describe('who hears which event', () => {
  it('lists the enabled plugins that declare an event and hold its scope', () => {
    const table = subscriptions([
      target('acme.a', ['task.created', 'turn.ended']),
      target('acme.b', ['task.created'], undefined, ['conversations:read']),
      target('acme.c', ['quota.alert'], undefined, ['tasks:read']),
      target('acme.d', ['plugin.installed'], undefined, [])
    ])
    expect(table.get('task.created')).toEqual(['acme.a'])
    expect(table.get('turn.ended')).toEqual(['acme.a'])
    expect(table.has('quota.alert')).toBe(false)
    expect(table.get('plugin.installed')).toEqual(['acme.d'])
  })

  it('leaves out a plugin whose SDK did not announce events, and keeps one not started yet', () => {
    const table = subscriptions([target('acme.old', ['task.created'], []), target('acme.sched', ['task.created'], ['schedule']), target('acme.new', ['task.created'], ['event']), target('acme.cold', ['task.created'], undefined)])
    expect(table.get('task.created')).toEqual(['acme.new', 'acme.cold'])
  })
})

function harness(targets: PluginEventTarget[], deliver?: (id: string, events: PluginEvent[]) => Promise<void>) {
  const calls: Array<{ id: string; names: string[]; events: PluginEvent[] }> = []
  const schedules: Array<[string, string]> = []
  const changed = vi.fn()
  const logs: string[] = []
  const host: PluginEventHost = {
    targets: () => targets, manifestOf: (id) => targets.find((entry) => entry.id === id)?.manifest ?? null,
    deliverEvents: async (id, events) => { calls.push({ id, names: events.map((event) => event.name), events }); await deliver?.(id, events) },
    deliverSchedule: async (id, schedule) => { schedules.push([id, schedule]); await deliver?.(id, []) },
    changed
  }
  const events = new PluginEvents(host, Date.now, (line) => logs.push(line))
  events.rebuild()
  return { events, calls, schedules, changed, logs }
}
const created = (taskId: string) => ({ key: taskId, data: { taskId } })
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('delivering events', () => {
  afterEach(() => vi.useRealTimers())

  it('builds no payload and calls nothing when no plugin listens', async () => {
    const { events, calls } = harness([target('acme.a', ['turn.ended'])])
    const make = vi.fn(() => created('t1'))
    events.emit('task.created', make)
    await flush()
    expect(make).not.toHaveBeenCalled()
    expect(calls).toEqual([])
    expect(events.listening('task.created')).toBe(false)
  })

  it('does nothing at startup with nobody subscribed: no timer, no call', () => {
    vi.useFakeTimers()
    const { events, calls } = harness([])
    events.rebuild()
    expect(vi.getTimerCount()).toBe(0)
    expect(calls).toEqual([])
  })

  it('delivers the typed payload to a subscriber', async () => {
    const { events, calls } = harness([target('acme.a', ['task.created']), target('acme.b', ['turn.ended'])])
    events.emit('task.created', () => created('t1'))
    await flush()
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ id: 'acme.a', events: [{ name: 'task.created', data: { taskId: 't1' } }] })
  })

  it('holds a conversation\'s events to what a plugin may read', async () => {
    const { events, calls } = harness([target('acme.a', ['conversation.created'])])
    const data = { conversationId: 'c1', taskId: null }
    events.emit('conversation.created', () => ({ key: 'c1', data, conversation: { channel: null, helperOf: 'c0' } }))
    events.emit('conversation.created', () => ({ key: 'c2', data, conversation: { channel: { platform: 'slack', channelId: 'x', place: 'y', asker: 'z' }, helperOf: null } }))
    // A team member, like the list, is reached from its team.
    events.emit('conversation.created', () => ({ key: 'c4', data, conversation: { channel: null, helperOf: null, squadRunId: 'r1' } }))
    events.emit('conversation.created', () => ({ key: 'c3', data: { ...data, conversationId: 'c3' }, conversation: { channel: null, helperOf: null } }))
    await flush()
    expect(calls.flatMap((call) => call.events).map((event) => event.data)).toEqual([{ conversationId: 'c3', taskId: null }])
  })

  it('does not tell the plugin whose own action caused it, and still tells the others', async () => {
    const { events, calls } = harness([target('acme.a', ['turn.ended']), target('acme.b', ['turn.ended'])])
    events.emit('turn.ended', () => ({ key: 'c1', skip: 'acme.a', data: { conversationId: 'c1', taskId: null, outcome: 'completed', failure: null, durationMs: 5, usage: null } }))
    await flush()
    expect(calls.map((call) => call.id)).toEqual(['acme.b'])
  })

  it('skips an emit whose tap has nothing to say', async () => {
    const { events, calls } = harness([target('acme.a', ['task.created'])])
    events.emit('task.created', () => null)
    events.emit('task.created', () => { throw new Error('tap broke') })
    await flush()
    expect(calls).toEqual([])
  })

  it('runs one process at a time per plugin, in order, batching what waited', async () => {
    const release: Array<() => void> = []
    const { events, calls } = harness([target('acme.a', ['task.created'])], () => new Promise<void>((resolve) => release.push(resolve)))
    events.emit('task.created', () => created('t0'))
    await flush()
    for (let n = 1; n <= MAX_PLUGIN_EVENT_BATCH + 5; n++) events.emit('task.created', () => created(`t${n}`))
    await flush()
    expect(calls).toHaveLength(1)
    release[0]!()
    await flush()
    expect(calls).toHaveLength(2)
    expect(calls[1]!.events).toHaveLength(MAX_PLUGIN_EVENT_BATCH)
    expect(calls[1]!.events[0]!.data).toEqual({ taskId: 't1' })
    release[1]!()
    await flush()
    expect(calls[2]!.events.map((event) => event.data)).toEqual([1, 2, 3, 4, 5].map((n) => ({ taskId: `t${MAX_PLUGIN_EVENT_BATCH + n}` })))
    release[2]!()
    await flush()
    expect(release).toHaveLength(3)
  })

  it('runs at most four processes across all plugins', async () => {
    const release: Array<() => void> = []
    const ids = ['acme.a', 'acme.b', 'acme.c', 'acme.d', 'acme.e', 'acme.f']
    const { events, calls } = harness(ids.map((id) => target(id, ['task.created'])), () => new Promise<void>((resolve) => release.push(resolve)))
    events.emit('task.created', () => created('t1'))
    await flush()
    expect(calls).toHaveLength(MAX_EVENT_PROCESSES)
    release[0]!()
    await flush()
    expect(calls).toHaveLength(MAX_EVENT_PROCESSES + 1)
    release.slice(1).forEach((done) => done())
    await flush()
    await flush()
    expect(calls.map((call) => call.id).sort()).toEqual(ids)
  })

  it('merges a task\'s status changes that wait together', async () => {
    const release: Array<() => void> = []
    const { events, calls } = harness([target('acme.a', ['task.created', 'task.statusChanged'])], () => new Promise<void>((resolve) => release.push(resolve)))
    events.emit('task.created', () => created('busy'))
    await flush()
    const change = (before: string, after: string) => () => ({ key: 't1', data: { taskId: 't1', before, after } })
    events.emit('task.statusChanged', change('pending', 'running'))
    events.emit('task.statusChanged', change('running', 'review'))
    release[0]!()
    await flush()
    expect(calls[1]!.events).toMatchObject([{ name: 'task.statusChanged', data: { taskId: 't1', before: 'pending', after: 'review' } }])
  })

  it('leaves a status change out when it is a pending one made equal again', async () => {
    const release: Array<() => void> = []
    const { events, calls } = harness([target('acme.a', ['task.created', 'task.statusChanged'])], () => new Promise<void>((resolve) => release.push(resolve)))
    events.emit('task.created', () => created('busy'))
    await flush()
    events.emit('task.statusChanged', () => ({ key: 't1', data: { taskId: 't1', before: 'running', after: 'review' } }))
    events.emit('task.statusChanged', () => ({ key: 't1', data: { taskId: 't1', before: 'review', after: 'running' } }))
    release[0]!()
    await flush()
    expect(calls).toHaveLength(1)
  })

  it('drops an event identical to the last one told, by its signature', async () => {
    const { events, calls } = harness([target('acme.a', ['pullRequest.changed'])])
    const pr = (same: string) => () => ({ key: 't1', same, data: { taskId: 't1', pullRequests: [] } })
    events.emit('pullRequest.changed', pr('open'))
    events.emit('pullRequest.changed', pr('open'))
    await flush()
    events.emit('pullRequest.changed', pr('merged'))
    await flush()
    expect(calls).toHaveLength(2)
  })

  it('logs once and drops the oldest when a plugin\'s queue is full', async () => {
    const release: Array<() => void> = []
    const { events, calls, logs } = harness([target('acme.a', ['task.created'])], () => new Promise<void>((resolve) => release.push(resolve)))
    events.emit('task.created', () => created('busy'))
    await flush()
    for (let n = 0; n < 101; n++) events.emit('task.created', () => created(`t${n}`))
    expect(logs.filter((line) => line.includes('queue is full'))).toHaveLength(1)
    release[0]!()
    await flush()
    expect(calls[1]!.events[0]!.data).toEqual({ taskId: 't1' })
  })
})

describe('when a plugin keeps failing', () => {
  it('pauses it after five failures in a row, drops its queue and says so', async () => {
    let failing = true
    const { events, calls, changed } = harness([target('acme.a', ['task.created'])], async () => { if (failing) throw new Error('handler broke') })
    for (let n = 0; n < BREAKER_LIMIT; n++) {
      events.emit('task.created', () => created(`t${n}`))
      await flush()
    }
    expect(calls).toHaveLength(BREAKER_LIMIT)
    expect(events.paused('acme.a')).toMatchObject({ error: 'handler broke' })
    expect(changed).toHaveBeenCalledTimes(1)
    events.emit('task.created', () => created('after'))
    await flush()
    expect(calls).toHaveLength(BREAKER_LIMIT)
    failing = false
    events.reset('acme.a')
    expect(events.paused('acme.a')).toBeNull()
    events.emit('task.created', () => created('resumed'))
    await flush()
    expect(calls).toHaveLength(BREAKER_LIMIT + 1)
  })

  it('counts schedule calls toward the same breaker', async () => {
    vi.useFakeTimers()
    try {
      const { events, schedules } = harness([target('acme.a', ['task.created'], undefined, undefined, [{ id: 'sync', every: 5 }])], async () => { throw new Error('nope') })
      for (let n = 0; n < BREAKER_LIMIT; n++) await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(schedules).toHaveLength(BREAKER_LIMIT)
      expect(events.paused('acme.a')).not.toBeNull()
    } finally { vi.useRealTimers() }
  })

  it('does not count a plugin whose SDK turns out not to take events', async () => {
    const targets = [target('acme.a', ['task.created'])]
    const { events, calls, changed } = harness(targets, async () => { targets[0] = target('acme.a', ['task.created'], []); throw new Error('不支持 event 调用') })
    events.emit('task.created', () => created('t1'))
    await flush()
    expect(events.paused('acme.a')).toBeNull()
    expect(changed).not.toHaveBeenCalled()
    expect(events.listening('task.created')).toBe(false)
    events.emit('task.created', () => created('t2'))
    await flush()
    expect(calls).toHaveLength(1)
  })
})

describe('schedules through the queue', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('runs a schedule that came due after the events already waiting, one process at a time', async () => {
    const order: string[] = []
    const release: Array<() => void> = []
    const { events } = harness([target('acme.a', ['task.created'], undefined, undefined, [{ id: 'sync', every: 5 }])], (_id, batch) => { order.push(batch.length ? 'event' : 'schedule'); return new Promise<void>((resolve) => release.push(resolve)) })
    events.emit('task.created', () => created('t1'))
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(order).toEqual(['event'])
    release[0]!()
    await vi.advanceTimersByTimeAsync(0)
    expect(order).toEqual(['event', 'schedule'])
    release[1]!()
  })

  it('re-arms when the plugins change and holds no timer once none has a schedule', () => {
    const targets = [target('acme.a', ['task.created'], undefined, undefined, [{ id: 'sync', every: 5 }])]
    const { events } = harness(targets)
    expect(vi.getTimerCount()).toBe(1)
    targets.length = 0
    events.rebuild()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('events that waited through an update', () => {
  it('drops a queued event whose scope the plugin no longer holds', async () => {
    let release: () => void = () => {}
    const targets = [target('acme.a', ['task.created', 'turn.ended'])]
    const { events, calls } = harness(targets, async () => { if (calls.length === 1) await new Promise<void>((resolve) => { release = resolve }) })
    events.emit('task.created', () => created('t1'))
    await flush()
    // These wait behind the first delivery, then an update drops tasks:read.
    events.emit('task.created', () => created('t2'))
    events.emit('turn.ended', () => ({ key: 'c1', data: { conversationId: 'c1', taskId: null, outcome: 'completed', failure: null, durationMs: 1, usage: null } }))
    targets[0] = target('acme.a', ['task.created', 'turn.ended'], undefined, ['conversations:read'])
    events.rebuild()
    release()
    await flush(); await flush()
    expect(calls.map((call) => call.names)).toEqual([['task.created'], ['turn.ended']])
  })
})

describe('lifecycle events', () => {
  afterEach(() => vi.useRealTimers())

  it('tells only the plugin it is about, and only if it declared it', async () => {
    const { events, calls } = harness([target('acme.a', ['plugin.installed', 'plugin.updated'], undefined, []), target('acme.b', ['plugin.installed'], undefined, [])])
    events.lifecycle('acme.a', 'plugin.installed', {})
    events.lifecycle('acme.b', 'plugin.updated', { previousVersion: '0.9.0' })
    events.lifecycle('acme.a', 'plugin.updated', { previousVersion: '0.9.0' })
    await flush()
    expect(calls.map((call) => [call.id, call.names])).toEqual([['acme.a', ['plugin.installed']], ['acme.a', ['plugin.updated']]])
    expect(calls[1]!.events[0]!.data).toEqual({ previousVersion: '0.9.0' })
  })

  it('waits for plugin.uninstalling, but at most five seconds', async () => {
    vi.useFakeTimers()
    const { events } = harness([target('acme.a', ['plugin.uninstalling'], undefined, [])], () => new Promise<void>(() => {}))
    const done = vi.fn()
    void events.uninstalling('acme.a').then(done)
    await vi.advanceTimersByTimeAsync(UNINSTALLING_WAIT_MS - 1)
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toHaveBeenCalled()
  })

  it('returns at once for a plugin that did not declare it', async () => {
    const { events, calls } = harness([target('acme.a', ['task.created'])])
    await events.uninstalling('acme.a')
    expect(calls).toEqual([])
  })
})
