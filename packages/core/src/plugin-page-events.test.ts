import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MOBILE_METHODS, MOBILE_NOTIFICATIONS, PLUGIN_BADGES_READ, PLUGIN_CHAT_CARDS_READ, PLUGIN_NOTIFICATIONS_READ, PLUGIN_PAGE_EVENTS_READ, PLUGIN_VIEWS_READ, PluginManifest, type PluginAccessScope, type PluginPageEvents } from '@antumi/protocol'
import { PluginEvents, type PluginEventHost, type PluginPageClient } from './plugin-events'
import { pluginPageEventMethods } from './plugin-page-events'

const ALL: PluginAccessScope[] = ['tasks:read', 'conversations:read', 'workspace:read', 'usage:read', 'sources:read']
// held: the scopes its access list ends up with (a manifest cannot declare fewer than its events need).
const manifest = (id: string, events: string[], held: PluginAccessScope[] = ['tasks:read', 'conversations:read', 'usage:read'], pages = ['live']): PluginManifest => {
  const parsed = PluginManifest.parse({
    id, version: '1.0.0', engines: { antumi: '>=0.15.0 <1.0.0' }, entry: { runtime: 'node', main: 'main.mjs' },
    contributes: { sources: [], pages: pages.map((page) => ({ id: page, label: page, entry: `${page}/index.html` })), events },
    access: { antumi: ALL.map((scope) => ({ scope })) }
  })
  return { ...parsed, access: parsed.access && { ...parsed.access, antumi: held.map((scope) => ({ scope })) } }
}

function harness(initial: PluginManifest[] = [manifest('acme.live', ['task.created', 'task.statusChanged', 'turn.ended', 'quota.alert'])]) {
  let enabled = initial
  const delivered: string[] = []
  const logs: string[] = []
  const host: PluginEventHost = {
    targets: () => [], manifestOf: (id) => enabled.find((entry) => entry.id === id) ?? null,
    deliverEvents: async (id) => { delivered.push(id) }, deliverSchedule: async () => {}, changed: () => {}
  }
  const events = new PluginEvents(host, Date.now, (line) => logs.push(line))
  events.rebuild()
  const client = () => { const notify = vi.fn<(name: 'plugins.pageEvents', params: PluginPageEvents) => void>(); return { notify } satisfies PluginPageClient }
  return { events, delivered, logs, client, set: (next: PluginManifest[]) => { enabled = next; events.rebuild() } }
}
const created = (taskId: string) => ({ key: taskId, data: { taskId } })
const batches = (client: { notify: { mock: { calls: Array<[string, PluginPageEvents]> } } }) => client.notify.mock.calls.map(([, params]) => params.events.map((event) => event.name === 'task.created' ? `created:${(event.data as { taskId: string }).taskId}` : event.name))

describe('what a page may subscribe to', () => {
  it('grants the events the manifest lists and the access list allows, and says what it refused', () => {
    const { events, client } = harness([manifest('acme.live', ['task.created', 'turn.ended', 'plugin.installed'], ['tasks:read'])])
    expect(events.subscribePage(client(), 'acme.live', 'live', ['task.created', 'turn.ended', 'quota.alert', 'task.deleted', 'plugin.installed', 'task.created', 'made.up']))
      .toEqual({ granted: ['task.created'], refused: ['turn.ended', 'quota.alert', 'task.deleted', 'plugin.installed', 'made.up'] })
  })

  it('refuses a plugin that is not enabled and a page it does not declare', () => {
    const { events, client } = harness()
    expect(() => events.subscribePage(client(), 'acme.other', 'live', ['task.created'])).toThrow(expect.objectContaining({ reason: 'plugin-not-found' }))
    expect(() => events.subscribePage(client(), 'acme.live', 'nope', ['task.created'])).toThrow(expect.objectContaining({ reason: 'page-not-found' }))
  })

  it('holds a connection to eight subscriptions, a new set for the same page replacing the old', () => {
    const all = ['a', 'b', 'c'].map((name) => manifest(`acme.${name}`, ['task.created'], undefined, ['p0', 'p1', 'p2']))
    const { events, client } = harness(all)
    const pages = all.flatMap((each) => ['p0', 'p1', 'p2'].map((page) => [each.id, page] as const))
    const one = client()
    for (const [id, page] of pages.slice(0, 8)) events.subscribePage(one, id, page, ['task.created'])
    const [extraId, extraPage] = pages[8]!
    expect(() => events.subscribePage(one, extraId, extraPage, ['task.created'])).toThrow(expect.objectContaining({ reason: 'page-subscription-limit' }))
    expect(events.subscribePage(one, pages[0]![0], pages[0]![1], ['task.created']).granted).toEqual(['task.created'])
    events.unsubscribePage(one, pages[0]![0], pages[0]![1])
    expect(events.subscribePage(one, extraId, extraPage, ['task.created']).granted).toEqual(['task.created'])
    // Another connection has its own eight.
    expect(events.subscribePage(client(), extraId, extraPage, ['task.created']).granted).toEqual(['task.created'])
  })
})

describe('delivering to a page', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('builds no payload when neither a backend nor a page subscribes, and one lookup is all it costs', () => {
    const { events, client } = harness()
    const make = vi.fn(() => created('t1'))
    events.emit('task.created', make)
    expect(make).not.toHaveBeenCalled()
    const one = client()
    events.subscribePage(one, 'acme.live', 'live', ['turn.ended'])
    events.emit('task.created', make)
    expect(make).not.toHaveBeenCalled()
    expect(events.listening('task.created')).toBe(false)
    events.subscribePage(one, 'acme.live', 'live', ['task.created'])
    expect(events.listening('task.created')).toBe(true)
    events.emit('task.created', make)
    expect(make).toHaveBeenCalledTimes(1)
    events.unsubscribePage(one, 'acme.live', 'live')
    expect(events.listening('task.created')).toBe(false)
  })

  it('sends to the subscribing connection alone, with no backend call', async () => {
    const { events, client, delivered } = harness()
    const mine = client()
    const other = client()
    events.subscribePage(mine, 'acme.live', 'live', ['task.created'])
    events.emit('task.created', () => created('t1'))
    await vi.advanceTimersByTimeAsync(0)
    expect(mine.notify).toHaveBeenCalledWith('plugins.pageEvents', { plugin: 'acme.live', page: 'live', events: [expect.objectContaining({ name: 'task.created', data: { taskId: 't1' } })] })
    expect(other.notify).not.toHaveBeenCalled()
    expect(delivered).toEqual([])
  })

  it('keeps the visibility and loop-guard rules of backend delivery', async () => {
    const { events, client } = harness()
    const mine = client()
    events.subscribePage(mine, 'acme.live', 'live', ['turn.ended', 'task.created'])
    const turn = { outcome: 'completed', failure: null, durationMs: null, usage: null }
    events.emit('turn.ended', () => ({ key: 'c1', conversation: { channel: { channelId: 'ch', platform: 'slack', asker: 'U', place: 'P' } }, data: { conversationId: 'c1', taskId: null, ...turn } }))
    events.emit('turn.ended', () => ({ key: 'c2', conversation: { helperOf: 'c9' } as never, data: { conversationId: 'c2', taskId: null, ...turn } }))
    events.emit('turn.ended', () => ({ key: 'c3', skip: 'acme.live', data: { conversationId: 'c3', taskId: null, ...turn } }))
    events.emit('task.created', () => ({ key: 't1', same: 'a', data: { taskId: 't1' } }))
    events.emit('task.created', () => ({ key: 't1', same: 'a', data: { taskId: 't1' } }))
    await vi.advanceTimersByTimeAsync(300)
    expect(batches(mine)).toEqual([['created:t1']])
  })

  it('coalesces by key, sends at most one notification per 250 ms and at most 20 events', async () => {
    const { events, client } = harness()
    const mine = client()
    events.subscribePage(mine, 'acme.live', 'live', ['task.created', 'task.statusChanged'])
    events.emit('task.created', () => created('first'))
    await vi.advanceTimersByTimeAsync(0)
    expect(batches(mine)).toEqual([['created:first']])
    for (let index = 0; index < 45; index++) events.emit('task.created', () => created(`t${index}`))
    // Two events about one object while waiting become one, and the same status going and coming back cancel out.
    events.emit('task.created', () => created('t0'))
    events.emit('task.statusChanged', () => ({ key: 'x', data: { taskId: 'x', before: 'todo', after: 'doing' } }))
    events.emit('task.statusChanged', () => ({ key: 'x', data: { taskId: 'x', before: 'doing', after: 'todo' } }))
    await vi.advanceTimersByTimeAsync(249)
    expect(mine.notify).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(mine.notify).toHaveBeenCalledTimes(2)
    expect(mine.notify.mock.calls[1]![1].events).toHaveLength(20)
    await vi.advanceTimersByTimeAsync(250)
    expect(mine.notify.mock.calls[2]![1].events).toHaveLength(20)
    await vi.advanceTimersByTimeAsync(250)
    expect(mine.notify.mock.calls[3]![1].events).toHaveLength(5)
    await vi.advanceTimersByTimeAsync(1000)
    expect(mine.notify).toHaveBeenCalledTimes(4)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps at most 100 pending, dropping the oldest', async () => {
    const { events, client, logs } = harness()
    const mine = client()
    events.subscribePage(mine, 'acme.live', 'live', ['task.created'])
    events.emit('task.created', () => created('lead'))
    await vi.advanceTimersByTimeAsync(0)
    for (let index = 0; index < 130; index++) events.emit('task.created', () => created(`t${index}`))
    await vi.advanceTimersByTimeAsync(5000)
    const names = batches(mine).slice(1).flat()
    expect(names).toHaveLength(100)
    expect(names[0]).toBe('created:t30')
    expect(logs.some((line) => line.includes('oldest dropped'))).toBe(true)
  })

  it('stops at unsubscribe, at the connection closing, and when the plugin goes or loses the event', async () => {
    const { events, client, set } = harness()
    const a = client()
    const b = client()
    const c = client()
    events.subscribePage(a, 'acme.live', 'live', ['task.created'])
    events.subscribePage(b, 'acme.live', 'live', ['task.created'])
    events.subscribePage(c, 'acme.live', 'live', ['task.created'])
    events.emit('task.created', () => created('t1'))
    events.unsubscribePage(a, 'acme.live', 'live')
    events.dropClient(b)
    await vi.advanceTimersByTimeAsync(300)
    expect([a, b, c].map((each) => each.notify.mock.calls.length)).toEqual([0, 0, 1])
    // A plugin updated to list fewer events, then one disabled.
    set([manifest('acme.live', ['turn.ended'])])
    events.emit('task.created', () => created('t2'))
    await vi.advanceTimersByTimeAsync(300)
    expect(c.notify).toHaveBeenCalledTimes(1)
    expect(events.listening('task.created')).toBe(false)
    events.subscribePage(c, 'acme.live', 'live', ['turn.ended'])
    set([])
    expect(events.listening('turn.ended')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('drops what waited for a page once an update took away the scope it needed', async () => {
    const { events, client, set } = harness()
    const page = client()
    events.subscribePage(page, 'acme.live', 'live', ['task.created', 'turn.ended'])
    events.emit('task.created', () => created('t1'))
    events.emit('turn.ended', () => ({ key: 'c1', data: { conversationId: 'c1', taskId: null, outcome: 'completed', failure: null, durationMs: 1, usage: null } }))
    // Updated before the batch went: tasks:read is gone, the page keeps turn.ended.
    set([manifest('acme.live', ['task.created', 'turn.ended'], ['conversations:read'])])
    await vi.advanceTimersByTimeAsync(300)
    expect(batches(page)).toEqual([['turn.ended']])
  })

  it('leaves no timer once closed', async () => {
    const { events, client } = harness()
    events.subscribePage(client(), 'acme.live', 'live', ['task.created'])
    events.emit('task.created', () => created('t1'))
    events.close()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('plugins.subscribe as an RPC server serves it', () => {
  const connection = (reads: string[], mobile?: object) => {
    const closers: Array<() => void> = []
    return { reads: new Set(reads), ...(mobile ? { mobile } : {}), notify: vi.fn(), onClose: (listener: () => void) => { closers.push(listener); return () => {} }, close: () => closers.forEach((each) => each()) }
  }

  it('serves only a client that reads page events, never a phone, and drops its subscriptions when it closes', async () => {
    vi.useFakeTimers()
    try {
      const { events } = harness()
      const methods = pluginPageEventMethods(events)
      expect(() => methods.subscribe(connection([]), 'acme.live', 'live', ['task.created'])).toThrow(expect.objectContaining({ reason: 'plugins-unavailable' }))
      expect(() => methods.subscribe(connection([PLUGIN_PAGE_EVENTS_READ], { deviceId: 'd' }), 'acme.live', 'live', ['task.created'])).toThrow(expect.objectContaining({ reason: 'plugins-unavailable' }))
      const desktop = connection([PLUGIN_PAGE_EVENTS_READ])
      const other = connection([PLUGIN_PAGE_EVENTS_READ])
      expect(methods.subscribe(desktop, 'acme.live', 'live', ['task.created']).granted).toEqual(['task.created'])
      methods.subscribe(desktop, 'acme.live', 'live', ['task.created', 'turn.ended'])
      methods.subscribe(other, 'acme.live', 'live', ['task.created'])
      events.emit('task.created', () => created('t1'))
      await vi.advanceTimersByTimeAsync(300)
      expect(desktop.notify).toHaveBeenCalledTimes(1)
      expect(other.notify).toHaveBeenCalledTimes(1)
      desktop.close()
      events.emit('task.created', () => created('t2'))
      await vi.advanceTimersByTimeAsync(300)
      expect(desktop.notify).toHaveBeenCalledTimes(1)
      expect(other.notify).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })

  it('is not offered to a phone, and has its own read', () => {
    for (const method of ['plugins.subscribe', 'plugins.unsubscribe']) expect(Object.keys(MOBILE_METHODS)).not.toContain(method)
    expect(MOBILE_NOTIFICATIONS.has('plugins.pageEvents')).toBe(false)
    expect(new Set([PLUGIN_PAGE_EVENTS_READ, PLUGIN_VIEWS_READ, PLUGIN_BADGES_READ, PLUGIN_CHAT_CARDS_READ, PLUGIN_NOTIFICATIONS_READ]).size).toBe(5)
  })
})
