import { describe, expect, it, vi } from 'vitest'
import type { PluginEvent } from '@antumi/protocol'
import { createPageEventHub, type PageEventHolder, type PageEventTransport } from './plugin-page-events'

const ref = { plugin: 'acme.live', page: 'live' }
const event = (name: string): PluginEvent => ({ name: name as PluginEvent['name'], at: 1, data: {} })
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

function setup(refuse: string[] = []) {
  const calls: string[] = []
  const transport: PageEventTransport = {
    subscribe: async (_ref, events) => { calls.push(`subscribe ${events.join(',')}`); return { granted: events.filter((name) => !refuse.includes(name)), refused: events.filter((name) => refuse.includes(name)) } },
    unsubscribe: async () => { calls.push('unsubscribe') }
  }
  const holder = () => { const events: string[] = []; const status = vi.fn(); return { events, status, holder: { event: (each) => events.push(each.name), subscribed: status } satisfies PageEventHolder } }
  return { hub: createPageEventHub(transport), calls, holder }
}

describe('the frames on screen and what core is asked', () => {
  it('subscribes the union of what visible frames want, tells each what it was granted, and routes by name', async () => {
    const { hub, calls, holder } = setup(['quota.alert'])
    const a = holder(); const b = holder()
    const heldA = hub.hold(ref, ['task.created', 'quota.alert'], a.holder)
    await settle()
    expect(calls).toEqual(['subscribe quota.alert,task.created'])
    expect(a.status).toHaveBeenCalledWith(['task.created'], ['quota.alert'], false)
    const heldB = hub.hold(ref, ['task.created', 'turn.ended'], b.holder)
    await settle()
    expect(calls.at(-1)).toBe('subscribe quota.alert,task.created,turn.ended')
    expect(b.status).toHaveBeenLastCalledWith(['task.created', 'turn.ended'], [], false)
    hub.deliver({ plugin: ref.plugin, page: ref.page, events: [event('task.created'), event('turn.ended'), event('quota.alert')] })
    expect(a.events).toEqual(['task.created', 'quota.alert'])
    expect(b.events).toEqual(['task.created', 'turn.ended'])
    heldA.release()
    await settle()
    expect(calls.at(-1)).toBe('subscribe task.created,turn.ended')
    heldB.release()
    await settle()
    expect(calls.at(-1)).toBe('unsubscribe')
    expect(hub.size).toBe(0)
    hub.deliver({ plugin: ref.plugin, page: ref.page, events: [event('task.created')] })
    expect(a.events).toHaveLength(2)
  })

  it('does not ask core again for a frame that joins what is already subscribed, and tells it the answer', async () => {
    const { hub, calls, holder } = setup()
    hub.hold(ref, ['task.created'], holder().holder)
    await settle()
    const late = holder()
    hub.hold(ref, ['task.created'], late.holder)
    expect(calls).toEqual(['subscribe task.created'])
    expect(late.status).toHaveBeenCalledWith(['task.created'], [], false)
  })

  it('subscribes again with the same set on a new hold after a release (hidden, then shown)', async () => {
    const { hub, calls, holder } = setup()
    const frame = holder()
    hub.hold(ref, ['turn.ended'], frame.holder).release()
    await settle()
    hub.hold(ref, ['turn.ended'], frame.holder)
    await settle()
    expect(calls).toEqual(['subscribe turn.ended', 'unsubscribe', 'subscribe turn.ended'])
  })

  it('says a refused call reached no event, and passes on that core cannot send any', async () => {
    const calls = { n: 0 }
    const hub = createPageEventHub({ subscribe: async () => { calls.n += 1; if (calls.n === 1) throw new Error('limit'); return { granted: [], refused: ['task.created'], unsupported: true } }, unsubscribe: async () => {} })
    const first = vi.fn(); const second = vi.fn()
    hub.hold(ref, ['task.created'], { event: () => {}, subscribed: first })
    await settle()
    expect(first).toHaveBeenCalledWith([], ['task.created'], false)
    hub.hold({ plugin: 'acme.other', page: 'live' }, ['task.created'], { event: () => {}, subscribed: second })
    await settle()
    expect(second).toHaveBeenCalledWith([], ['task.created'], true)
  })

  it('asks for a changed set on update', async () => {
    const { hub, calls, holder } = setup()
    const held = hub.hold(ref, ['task.created'], holder().holder)
    await settle()
    held.update(['turn.ended'])
    await settle()
    expect(calls).toEqual(['subscribe task.created', 'subscribe turn.ended'])
  })
})
