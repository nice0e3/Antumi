import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginManifest, Task } from '@antumi/protocol'
import { PluginProcess, type PluginHostCall } from './plugin-process'
import { backendService, pluginFixture } from './plugin-fixtures'
import { PluginHost, PluginHostError } from './plugin-host'
import { PluginData } from './plugin-data'
import { pluginStorageMethods } from './plugin-storage'
import { pluginTaskMethods } from './plugin-tasks'
import { PluginRateLimits, PLUGIN_RATE_LIMITS } from './plugin-rate-limits'

const sdk = new URL('../../plugin-sdk/dist/index.js', import.meta.url).href
const context = (dataDir: string) => ({ settings: { loud: true }, secrets: { token: 's3cret' }, locale: 'en' as const, dataDir })
const declared = { access: { antumi: [] }, contributes: { events: ['plugin.installed'], schedules: [{ id: 'sync', every: 5 }], commands: [{ id: 'remember', title: 'Remember' }] } }

describe('plugin host channel', () => {
  let directory: string
  let data: PluginData
  let host: PluginHost
  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'antumi-plugin-host-'))
    data = new PluginData(path.join(directory, 'plugin-data'))
    host = new PluginHost()
    host.register(pluginStorageMethods(data, new PluginRateLimits()))
  })
  afterEach(async () => { vi.restoreAllMocks(); await rm(directory, { recursive: true, force: true }) })

  const bound = (manifest: PluginManifest): PluginHostCall => (method, params, signal) => host.call({ manifest, signal }, method, params)
  // A plugin built on this SDK: pages, an event, a schedule and a command that use the host.
  const sdkPlugin = async (extra: Record<string, unknown> = declared) => {
    const manifest = await pluginFixture(path.join(directory, 'plugin'), { source: null, pages: [{ id: 'demo', label: 'Demo', entry: 'page/index.html' }], extra })
    await writeFile(path.join(directory, 'plugin/main.mjs'), `import { runPlugin, PluginHostError } from ${JSON.stringify(sdk)};
const tryHost = async (run) => { try { return await run() } catch (error) { return { code: error.code, message: error.message } } }
runPlugin({ manifest: ${JSON.stringify(manifest)},
  pages: { demo: {
    roundTrip: async (params, { host }) => { await host.storage.set(params.key, params.value); return { value: await host.storage.get(params.key), keys: await host.storage.keys() } },
    raw: (params, { host }) => tryHost(() => host.call(params.method, params.params)),
    many: async (count, { host }) => {
      const settled = await Promise.allSettled(Array.from({ length: count }, (_, index) => host.storage.set('k' + index, index)))
      const refused = settled.find((outcome) => outcome.status === 'rejected')
      return refused ? { code: refused.reason.code } : settled.length
    },
    context: (_params, { settings, secrets, locale, dataDir }) => ({ settings, secrets, locale, dataDir })
  } },
  events: { 'plugin.installed': async (event, { host }) => { await host.storage.set('installed', event.data) } },
  schedules: { sync: async ({ host }) => { await host.storage.set('synced', true) } },
  commands: { remember: async (args, { host, secrets }) => { await host.storage.set('args', args ?? null); return { notice: 'kept ' + Object.keys(secrets).length } } }
});\n`)
    return { manifest, runtime: new PluginProcess(manifest, path.join(directory, 'plugin/main.mjs')) }
  }

  it('answers storage calls during a page, an event, a schedule and a command', async () => {
    const { manifest, runtime } = await sdkPlugin()
    const call = bound(manifest)
    await expect(runtime.call('page', { page: 'demo', method: 'roundTrip', params: { key: 'a', value: { n: 1 } }, context: context(directory) }, undefined, undefined, undefined, call)).resolves.toEqual({ result: { value: { n: 1 }, keys: ['a'] } })
    await expect(runtime.call('event', { events: [{ name: 'plugin.installed', at: 1, data: { previous: null } }], context: context(directory) }, undefined, undefined, undefined, call)).resolves.toEqual({})
    await expect(runtime.call('schedule', { id: 'sync', context: context(directory) }, undefined, undefined, undefined, call)).resolves.toEqual({})
    await expect(runtime.call('command', { id: 'remember', args: { taskId: 't1' }, context: context(directory) }, undefined, undefined, undefined, call)).resolves.toEqual({ notice: 'kept 1' })
    expect(await data.keys(manifest.id)).toEqual(['a', 'args', 'installed', 'synced'])
    expect(await data.get(manifest.id, 'args')).toEqual({ taskId: 't1' })
    expect(await data.get(manifest.id, 'installed')).toEqual({ previous: null })
  })

  it('hands a page its context, and a fallback under a core that sends none', async () => {
    const { manifest, runtime } = await sdkPlugin()
    await expect(runtime.call('page', { page: 'demo', method: 'context', params: null, context: context(directory) }, undefined, undefined, undefined, bound(manifest))).resolves.toEqual({ result: context(directory) })
    await expect(runtime.call('page', { page: 'demo', method: 'context', params: null })).rejects.toThrow('升级 Antumi')
  })

  it('refuses in the SDK a host call when core did not offer the host', async () => {
    const { runtime } = await sdkPlugin()
    await expect(runtime.call('page', { page: 'demo', method: 'raw', params: { method: 'storage.get', params: { key: 'a' } } })).resolves.toEqual({ result: { code: 'unsupported', message: expect.stringContaining('升级 Antumi') } })
  })

  it('answers unknown methods, bad params and a plugin with no access list with their codes', async () => {
    const { manifest, runtime } = await sdkPlugin()
    const call = bound(manifest)
    const raw = (method: string, params: unknown) => runtime.call('page', { page: 'demo', method: 'raw', params: { method, params }, context: context(directory) }, undefined, undefined, undefined, call)
    await expect(raw('tasks.everything', {})).resolves.toMatchObject({ result: { code: 'unknown-method' } })
    // The SDK checks params it knows before sending; core checks them again.
    await expect(raw('storage.get', { key: '' })).resolves.toMatchObject({ result: { code: 'invalid-params' } })
    await expect(host.call({ manifest, signal: AbortSignal.timeout(1000) }, 'storage.get', { key: 7 })).resolves.toMatchObject({ error: { code: 'invalid-params' } })
    await expect(host.call({ manifest: { ...manifest, access: undefined }, signal: AbortSignal.timeout(1000) }, 'storage.get', { key: 'a' })).resolves.toMatchObject({ error: { code: 'access-denied' } })
    // In the table, but nothing registered it.
    await expect(new PluginHost().call({ manifest, signal: AbortSignal.timeout(1000) }, 'storage.get', { key: 'a' })).resolves.toMatchObject({ error: { code: 'unknown-method' } })
  })

  it('counts writes to a plugin\'s own data toward its hourly limit, reads free', async () => {
    const manifest = await pluginFixture(path.join(directory, 'plugin'), { source: null, extra: declared })
    const limited = new PluginHost()
    limited.register(pluginStorageMethods(data, new PluginRateLimits(Date.now, { ...PLUGIN_RATE_LIMITS, storage: 2 })))
    const call = (method: string, params: unknown) => limited.call({ manifest, signal: AbortSignal.timeout(1000) }, method, params)
    expect(await call('storage.set', { key: 'a', value: 1 })).toEqual({ result: {} })
    expect(await call('storage.delete', { key: 'a' })).toEqual({ result: { deleted: true } })
    expect(await call('storage.set', { key: 'b', value: 2 })).toMatchObject({ error: { code: 'rate-limited' } })
    expect(await call('storage.get', { key: 'b' })).toEqual({ result: {} })
    expect(await call('storage.keys', {})).toEqual({ result: { keys: [] } })
  })

  it('reads a handler\'s refusal by its code and anything else as failed', async () => {
    const { manifest } = await sdkPlugin()
    const custom = new PluginHost()
    custom.register({ 'storage.get': async () => { throw new PluginHostError('rate-limited', 'slow down') }, 'storage.keys': async () => { throw new Error('disk gone') } })
    expect(() => custom.register({ 'storage.get': async () => ({}) })).toThrow('已有处理者')
    const caller = { manifest, signal: AbortSignal.timeout(1000) }
    await expect(custom.call(caller, 'storage.get', { key: 'a' })).resolves.toEqual({ error: { code: 'rate-limited', message: 'slow down' } })
    await expect(custom.call(caller, 'storage.keys', {})).resolves.toEqual({ error: { code: 'failed', message: 'disk gone' } })
  })

  it('queues more than four calls at once in the SDK and caps one call at 64', async () => {
    const { manifest, runtime } = await sdkPlugin()
    const call = bound(manifest)
    const many = (count: number) => runtime.call('page', { page: 'demo', method: 'many', params: count, context: context(directory) }, undefined, undefined, undefined, call)
    await expect(many(64)).resolves.toEqual({ result: 64 })
    await expect(many(65)).resolves.toMatchObject({ result: { code: 'rate-limited' } })
  })

  it('fails a call whose plugin breaks the limits or calls the host where it may not', async () => {
    const manifest = await pluginFixture(directory, { source: 'demo', pages: [{ id: 'demo', label: 'Demo', entry: 'page/index.html' }], extra: { access: { antumi: [] } } })
    const main = path.join(directory, 'main.mjs')
    const runtime = new PluginProcess(manifest, main)
    // Slow enough that every call of a burst is still in flight when the next arrives.
    const slow: PluginHostCall = async (method, params, signal) => { await new Promise((resolve) => setTimeout(resolve, 100)); return host.call({ manifest, signal }, method, params) }
    const call = bound(manifest)
    const page = (via = call) => runtime.call('page', { page: 'demo', method: 'x', params: null, context: context(directory) }, undefined, undefined, undefined, via)
    const get = { method: 'storage.get', params: { key: 'a' } }
    await pluginFixture(directory, { source: 'demo', pages: [{ id: 'demo', label: 'Demo', entry: 'page/index.html' }], extra: { access: { antumi: [] } }, behavior: { hostCalls: Array.from({ length: 4 }, () => get), hostAtOnce: true } })
    await expect(page(slow)).resolves.toMatchObject({ result: [{ type: 'hostResult', result: {} }, {}, {}, {}] })
    await pluginFixture(directory, { source: 'demo', pages: [{ id: 'demo', label: 'Demo', entry: 'page/index.html' }], extra: { access: { antumi: [] } }, behavior: { hostCalls: Array.from({ length: 5 }, () => get), hostAtOnce: true } })
    await expect(page(slow)).rejects.toThrow('无效的协议消息')
    await pluginFixture(directory, { source: 'demo', pages: [{ id: 'demo', label: 'Demo', entry: 'page/index.html' }], extra: { access: { antumi: [] } }, behavior: { hostCalls: Array.from({ length: 64 }, () => get) } })
    await expect(page()).resolves.toMatchObject({ result: expect.any(Array) })
    await pluginFixture(directory, { source: 'demo', pages: [{ id: 'demo', label: 'Demo', entry: 'page/index.html' }], extra: { access: { antumi: [] } }, behavior: { hostCalls: Array.from({ length: 65 }, () => get) } })
    await expect(page()).rejects.toThrow('无效的协议消息')
    // Never during a source's methods or a login, even with a host at hand.
    await pluginFixture(directory, { source: 'demo', pages: [{ id: 'demo', label: 'Demo', entry: 'page/index.html' }], extra: { access: { antumi: [] } }, behavior: { hostCalls: [get] } })
    await expect(runtime.call('normalizeKey', { source: 'demo', key: '1' }, undefined, undefined, undefined, call)).rejects.toThrow('无效的协议消息')
    const session = { prompt: async () => 'x', notify: () => {} }
    await expect(runtime.call('login', { source: 'demo', settings: {} }, undefined, session, undefined, call)).rejects.toThrow('无效的协议消息')
    // Nor during a page call that was offered no host.
    await expect(runtime.call('page', { page: 'demo', method: 'x', params: null })).rejects.toThrow('无效的协议消息')
  })

  it('keeps an older plugin working: it ignores the context and is never sent a method it does not answer', async () => {
    const manifest = await pluginFixture(directory, { source: null, pages: [{ id: 'demo', label: 'Demo', entry: 'page/index.html' }], extra: declared })
    const runtime = new PluginProcess(manifest, path.join(directory, 'main.mjs'))
    const call = bound(manifest)
    await expect(runtime.call('page', { page: 'demo', method: 'echo', params: { ok: true }, context: context(directory) }, undefined, undefined, undefined, call)).resolves.toEqual({ result: { ok: true } })
    await expect(runtime.call('command', { id: 'remember', context: context(directory) }, undefined, undefined, undefined, call)).rejects.toThrow('不支持 command')
    await expect(runtime.call('event', { events: [{ name: 'plugin.installed', at: 1, data: {} }], context: context(directory) }, undefined, undefined, undefined, call)).rejects.toThrow('不支持 event')
  })
})

describe('plugin host data methods through a plugin\'s backend', () => {
  let root: string
  let backend: Awaited<ReturnType<typeof backendService>>
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'antumi-plugin-host-data-'))
    backend = await backendService(root)
  })
  afterEach(async () => { await backend.close(); await rm(root, { recursive: true, force: true }) })

  const task: Task = { id: 't1', title: 'Fix', slug: null, details: '', status: 'pending', repos: [], dependsOn: [], agent: 'claude', derivedFrom: null, abandonReason: null, attempts: [], source: null, sourceSnapshot: null, images: [], awaitingInput: false, conversationId: null, plan: null, launch: {}, createdAt: 1, updatedAt: 1 }
  const calls = [{ method: 'tasks.list', params: {} }, { method: 'tasks.create', params: { title: 'From a plugin' } }]
  const install = async (scopes: string[]) => {
    const from = path.join(root, `input-${scopes.join('-').replace(/:/g, '_')}`)
    await pluginFixture(from, { source: null, pages: [{ id: 'demo', label: 'Demo', entry: 'page/index.html' }], behavior: { hostCalls: calls }, extra: { access: { antumi: scopes.map((scope) => ({ scope })) } } })
    return backend.plugins.install({ kind: 'local', path: from })
  }

  it('serves a read and a write during a page call, each only under its scope', async () => {
    const create = vi.fn((fields: { title: string }, plugin: string) => ({ ...task, id: 't2', title: fields.title, plugin }))
    backend.host.register(pluginTaskMethods({ list: () => [task], find: () => task, profileName: () => null, profileAgent: () => null, disabledAgents: () => [], recentProjects: () => [], create, start: async () => task, complete: async () => task, limits: new PluginRateLimits() }))
    const reader = await install(['tasks:read'])
    expect(await backend.plugins.pageCall(reader.id, 'demo', 'x', null)).toMatchObject({ result: [
      { type: 'hostResult', result: { total: 1, tasks: [{ id: 't1', title: 'Fix' }] } },
      { type: 'hostResult', error: { code: 'access-denied' } }
    ] })
    expect(create).not.toHaveBeenCalled()
    await backend.plugins.uninstall(reader.id)
    const writer = await install(['tasks:read', 'tasks:write'])
    expect(await backend.plugins.pageCall(writer.id, 'demo', 'x', null)).toMatchObject({ result: [
      { result: { total: 1 } },
      { result: { ok: true, task: { id: 't2', title: 'From a plugin', plugin: writer.id } } }
    ] })
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ title: 'From a plugin' }), writer.id)
    // A disabled plugin runs nothing, so asks nothing.
    await backend.plugins.setEnabled(writer.id, false)
    await expect(backend.plugins.pageCall(writer.id, 'demo', 'x', null)).rejects.toThrow()
    expect(create).toHaveBeenCalledTimes(1)
  })
})
