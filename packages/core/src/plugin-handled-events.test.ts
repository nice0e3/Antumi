import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backendService, pluginFixture } from './plugin-fixtures'
import { PluginEvents } from './plugin-events'
import type { PluginServiceOptions } from './plugin-service'

const ACCESS = { antumi: [{ scope: 'tasks:read' }] }
const PAGES = [{ id: 'live', label: 'Live', entry: 'live/index.html' }]
const until = async (check: () => Promise<boolean>) => { for (let n = 0; n < 200; n++) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 25)) } throw new Error('timed out') }
const quiet = () => new Promise((resolve) => setTimeout(resolve, 150))

// A backend handling fewer events than its manifest lists, the rest for its pages alone.
describe('events a plugin\'s backend does not handle', () => {
  let root: string
  let backend: Awaited<ReturnType<typeof backendService>>
  let events: PluginEvents
  const start = async () => {
    const options: PluginServiceOptions = {
      events: { installed() {}, updated() {}, uninstalling: async () => {}, reset: (id) => events.reset(id), paused: (id) => events.paused(id), learned: () => events.rebuild() }
    }
    backend = await backendService(root, options, () => events?.rebuild())
    events = new PluginEvents({
      targets: () => backend.plugins.eventTargets(), manifestOf: (id) => backend.plugins.enabledManifest(id), deliverEvents: (id, batch, signal) => backend.plugins.deliverEvents(id, batch, signal),
      deliverSchedule: (id, schedule) => backend.plugins.deliverSchedule(id, schedule), changed: () => backend.plugins.refresh()
    }, () => Date.now(), () => {}, 300)
    events.rebuild()
  }
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'antumi-plugin-handled-'))
    await start()
  })
  afterEach(async () => { events.close(); await backend.close(); await rm(root, { recursive: true, force: true }) })

  const install = async (id: string, behavior: Record<string, unknown>) => {
    const from = path.join(root, `input-${id}`)
    await pluginFixture(from, { id, source: null, pages: PAGES, behavior: { features: ['event'], ...behavior }, extra: { access: ACCESS, contributes: { events: ['task.created', 'task.deleted'] } } })
    return backend.plugins.install({ kind: 'local', path: from })
  }
  const delivered = async (id: string) => (await readFile(path.join(root, 'plugins', id, '1.0.0', 'calls.log'), 'utf8').catch(() => '')).split('\n').filter(Boolean)
    .flatMap((line) => (JSON.parse(line) as { params: { events?: Array<{ name: string }> } }).params.events?.map((event) => event.name) ?? [])
  const restart = async () => {
    events.close()
    await backend.close()
    await start()
  }

  it('starts no process for an event only its pages hear, and delivers the one it handles', async () => {
    const info = await install('acme.pages', { handledEvents: ['task.created'] })
    expect(events.listening('task.deleted')).toBe(false)
    events.emit('task.deleted', () => ({ key: 't1', data: { taskId: 't1' } }))
    await quiet()
    expect(await delivered(info.id)).toEqual([])
    events.emit('task.created', () => ({ key: 't2', data: { taskId: 't2' } }))
    await until(async () => (await delivered(info.id)).length === 1)
    // Its page still hears both: they are granted from the manifest.
    expect(events.subscribePage({ notify: vi.fn() }, info.id, 'live', ['task.created', 'task.deleted']).granted).toEqual(['task.created', 'task.deleted'])
    expect(events.listening('task.deleted')).toBe(true)
  })

  it('delivers as before until the first start after a restart says what it handles, then stops', async () => {
    const info = await install('acme.pages', { handledEvents: ['task.created'] })
    await restart()
    // Not started since core began: what it handles is not known yet.
    expect(backend.plugins.eventTargets()[0]).toMatchObject({ features: undefined })
    expect(events.listening('task.deleted')).toBe(true)
    events.emit('task.deleted', () => ({ key: 't1', data: { taskId: 't1' } }))
    await until(async () => (await delivered(info.id)).length === 1)
    await until(async () => !events.listening('task.deleted'))
    events.emit('task.deleted', () => ({ key: 't3', data: { taskId: 't3' } }))
    await quiet()
    expect(await delivered(info.id)).toEqual(['task.deleted'])
  })

  it('delivers every event the manifest lists to a plugin whose SDK says nothing of them', async () => {
    const info = await install('acme.older', {})
    await restart()
    events.emit('task.deleted', () => ({ key: 't1', data: { taskId: 't1' } }))
    await until(async () => (await delivered(info.id)).length === 1)
    await quiet()
    expect(events.listening('task.deleted')).toBe(true)
    events.emit('task.created', () => ({ key: 't2', data: { taskId: 't2' } }))
    await until(async () => (await delivered(info.id)).length === 2)
  })
})
