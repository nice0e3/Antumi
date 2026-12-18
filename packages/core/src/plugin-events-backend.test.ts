import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginInfo } from '@antumi/protocol'
import { backendService, pluginFixture } from './plugin-fixtures'
import { PluginEvents } from './plugin-events'

const ACCESS = { antumi: [{ scope: 'tasks:read' }, { scope: 'conversations:read' }] }
const until = async (check: () => Promise<boolean>) => { for (let n = 0; n < 200; n++) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 25)) } throw new Error('timed out') }

describe('events and schedules through real plugin processes', () => {
  let root: string
  let backend: Awaited<ReturnType<typeof backendService>>
  let events: PluginEvents
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'antumi-plugin-events-'))
    backend = await backendService(root, {
      events: {
        installed: (id) => events.lifecycle(id, 'plugin.installed', {}),
        updated: (id, previousVersion) => events.lifecycle(id, 'plugin.updated', { previousVersion }),
        uninstalling: (id) => events.uninstalling(id),
        reset: (id) => events.reset(id),
        paused: (id) => events.paused(id)
      }
    }, () => events?.rebuild())
    events = new PluginEvents({
      targets: () => backend.plugins.eventTargets(), manifestOf: (id) => backend.plugins.enabledManifest(id), deliverEvents: (id, batch, signal) => backend.plugins.deliverEvents(id, batch, signal),
      deliverSchedule: (id, schedule) => backend.plugins.deliverSchedule(id, schedule), changed: () => backend.plugins.refresh()
    }, () => Date.now(), () => {}, 300)
  })
  afterEach(async () => { events.close(); vi.useRealTimers(); await backend.close(); await rm(root, { recursive: true, force: true }) })

  const install = async (id: string, contributes: Record<string, unknown>, behavior: Record<string, unknown> = {}, version = '1.0.0'): Promise<PluginInfo> => {
    const from = path.join(root, `input-${id}-${version}`)
    await pluginFixture(from, { id, version, source: null, behavior: { features: ['event', 'schedule'], ...behavior }, extra: { access: ACCESS, contributes } })
    return backend.plugins.install({ kind: 'local', path: from })
  }
  const log = async (id: string, version = '1.0.0') => (await readFile(path.join(root, 'plugins', id, version, 'calls.log'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as { method: string; params: { events?: Array<{ name: string; data: unknown }>; id?: string; context: { locale: string; dataDir: string } } })
  const names = async (id: string, version?: string) => (await log(id, version)).flatMap((call) => call.params.events?.map((event) => event.name) ?? [call.method])

  it('hands a subscribed plugin its typed event and context, and lets the handler call the host', async () => {
    const info = await install('acme.watch', { events: ['task.statusChanged'] }, { hostCalls: [{ method: 'storage.set', params: { key: 'seen', value: 1 } }] })
    events.emit('task.statusChanged', () => ({ key: 't1', data: { taskId: 't1', before: 'running', after: 'review' } }))
    await until(async () => (await log(info.id)).length === 1)
    const [call] = await log(info.id)
    expect(call).toMatchObject({ method: 'event', params: { events: [{ name: 'task.statusChanged', data: { taskId: 't1', before: 'running', after: 'review' } }], context: { locale: expect.any(String), dataDir: expect.any(String) } } })
    const manifest = backend.plugins.eventTargets()[0]!.manifest
    await until(async () => JSON.stringify(await backend.host.call({ manifest, signal: AbortSignal.timeout(2000) }, 'storage.get', { key: 'seen' })) === '{"result":{"value":1}}')
  })

  it('spawns nothing and builds nothing for an event nobody takes', async () => {
    const info = await install('acme.watch', { events: ['task.created'] })
    const make = vi.fn(() => ({ key: 'c1', data: { conversationId: 'c1', taskId: null, outcome: 'completed', failure: null, durationMs: 1, usage: null } }))
    events.emit('turn.ended', make)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(make).not.toHaveBeenCalled()
    expect(await log(info.id)).toEqual([])
  })

  it('leaves a plugin out whose SDK announced no events', async () => {
    const info = await install('acme.old', { events: ['task.created'] }, { features: [] })
    events.emit('task.created', () => ({ key: 't1', data: { taskId: 't1' } }))
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(await log(info.id)).toEqual([])
  })

  it('does not tell a plugin of a turn its own message started, and tells the other', async () => {
    const mine = await install('acme.mine', { events: ['turn.ended'] })
    const other = await install('acme.other', { events: ['turn.ended'] })
    events.emit('turn.ended', () => ({ key: 'c1', skip: mine.id, data: { conversationId: 'c1', taskId: null, outcome: 'completed', failure: null, durationMs: 1, usage: null } }))
    await until(async () => (await log(other.id)).length === 1)
    expect(await log(mine.id)).toEqual([])
  })

  it('never delivers a helper conversation\'s turn', async () => {
    const info = await install('acme.watch', { events: ['turn.ended'] })
    events.emit('turn.ended', () => ({ key: 'c1', conversation: { channel: null, helperOf: 'parent' }, data: { conversationId: 'c1', taskId: null, outcome: 'completed', failure: null, durationMs: 1, usage: null } }))
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(await log(info.id)).toEqual([])
  })

  it('pauses a plugin after five failed calls, shows it, and starts again when resumed', async () => {
    const info = await install('acme.broken', { events: ['task.created'] }, { eventError: 'handler broke' })
    for (let n = 0; n < 5; n++) {
      events.emit('task.created', () => ({ key: `t${n}`, data: { taskId: `t${n}` } }))
      await until(async () => (await log(info.id)).length === n + 1)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    await until(async () => backend.plugins.list()[0]!.eventsPaused !== undefined)
    expect(backend.plugins.list()[0]!.eventsPaused).toMatchObject({ error: expect.stringContaining('handler broke') })
    events.emit('task.created', () => ({ key: 'more', data: { taskId: 'more' } }))
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(await log(info.id)).toHaveLength(5)
    expect(backend.plugins.resumeEvents(info.id).eventsPaused).toBeUndefined()
    events.emit('task.created', () => ({ key: 'again', data: { taskId: 'again' } }))
    await until(async () => (await log(info.id)).length === 6)
  })

  it('forgives a paused plugin when it is switched off and on', async () => {
    const info = await install('acme.broken', { events: ['task.created'] }, { eventError: 'handler broke' })
    for (let n = 0; n < 5; n++) {
      events.emit('task.created', () => ({ key: `t${n}`, data: { taskId: `t${n}` } }))
      await until(async () => (await log(info.id)).length === n + 1)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    await until(async () => backend.plugins.list()[0]!.eventsPaused !== undefined)
    await backend.plugins.setEnabled(info.id, false)
    await backend.plugins.setEnabled(info.id, true)
    expect(backend.plugins.list()[0]!.eventsPaused).toBeUndefined()
  })

  it('delivers to a subscribed page without starting the plugin, and drops it with the plugin', async () => {
    const info = await install('acme.page', { events: ['task.created'], pages: [{ id: 'live', label: 'Live', entry: 'live/index.html' }] })
    await backend.close()
    let current = events
    backend = await backendService(root, {}, () => current.rebuild())
    current = new PluginEvents({
      targets: () => backend.plugins.eventTargets(), manifestOf: (id) => backend.plugins.enabledManifest(id), deliverEvents: (id, batch, signal) => backend.plugins.deliverEvents(id, batch, signal),
      deliverSchedule: (id, schedule) => backend.plugins.deliverSchedule(id, schedule), changed: () => backend.plugins.refresh()
    })
    current.rebuild()
    // After a restart the plugin has not been started (its SDK has announced nothing): a subscription asks for no process.
    const started = () => backend.plugins.eventTargets().map((target) => target.features)
    expect(started()).toEqual([undefined])
    const notify = vi.fn()
    expect(current.subscribePage({ notify }, info.id, 'live', ['task.created', 'turn.ended'])).toEqual({ granted: ['task.created'], refused: ['turn.ended'] })
    current.emit('task.created', () => ({ key: 't1', data: { taskId: 't1' } }))
    await until(async () => notify.mock.calls.length === 1)
    expect(started()).toEqual([undefined])
    expect(await log(info.id)).toEqual([])
    await backend.plugins.setEnabled(info.id, false)
    current.rebuild()
    expect(current.listening('task.created')).toBe(false)
    current.close()
  })

  it('tells a plugin it was installed, and updated with the version it came from', async () => {
    await install('acme.life', { events: ['plugin.installed', 'plugin.updated'] })
    await until(async () => (await names('acme.life')).includes('plugin.installed'))
    await install('acme.life', { events: ['plugin.installed', 'plugin.updated'] }, {}, '1.1.0')
    await until(async () => (await names('acme.life', '1.1.0')).includes('plugin.updated'))
    const updated = (await log('acme.life', '1.1.0')).flatMap((call) => call.params.events ?? []).find((event) => event.name === 'plugin.updated')
    expect(updated?.data).toEqual({ previousVersion: '1.0.0' })
    // Turning it off and on again is neither.
    await backend.plugins.setEnabled('acme.life', false)
    await backend.plugins.setEnabled('acme.life', true)
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect((await names('acme.life', '1.1.0')).filter((name) => name === 'plugin.installed')).toEqual([])
  })

  it('tells a plugin it is going before it is removed', async () => {
    const info = await install('acme.bye', { events: ['plugin.uninstalling'] }, { hostCalls: [{ method: 'storage.set', params: { key: 'bye', value: 1 } }] })
    const manifest = backend.plugins.eventTargets()[0]!.manifest
    await backend.plugins.uninstall(info.id)
    expect(await backend.host.call({ manifest, signal: AbortSignal.timeout(2000) }, 'storage.get', { key: 'bye' })).toEqual({ result: { value: 1 } })
  })

  it('never holds an uninstall past the wait for a plugin that does not answer', async () => {
    const info = await install('acme.slow', { events: ['plugin.uninstalling'] }, { eventDelay: 30_000 })
    const started = Date.now()
    await backend.plugins.uninstall(info.id)
    expect(Date.now() - started).toBeLessThan(5000)
    expect(backend.plugins.list()).toEqual([])
  })

  it('creates no timer and starts no process when no plugin subscribes or schedules', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const info = await install('acme.quiet', { events: ['plugin.installed'] })
    const before = vi.getTimerCount()
    const quiet = new PluginEvents({ targets: () => backend.plugins.eventTargets(), manifestOf: () => null, deliverEvents: async () => {}, deliverSchedule: async () => {}, changed: () => {} })
    quiet.rebuild()
    expect(vi.getTimerCount()).toBe(before)
    quiet.close()
    vi.useRealTimers()
    expect(await log(info.id)).toEqual([])
  })

  it('fires a schedule on time through the plugin\'s process, and re-arms as plugins change', async () => {
    const info = await install('acme.tick', { events: ['task.created'], schedules: [{ id: 'sync', every: 5 }] })
    // Timers armed while installing were real: start over under the fake clock.
    events.close()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    events.rebuild()
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    vi.useRealTimers()
    await until(async () => (await log(info.id)).some((call) => call.method === 'schedule' && call.params.id === 'sync'))
    // Gone from the list, the timer goes with it.
    await backend.plugins.setEnabled(info.id, false)
    events.rebuild()
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    expect(vi.getTimerCount()).toBe(0)
  })
})
