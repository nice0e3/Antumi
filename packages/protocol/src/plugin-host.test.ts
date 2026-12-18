import { describe, expect, it } from 'vitest'
import { PluginCall, PluginInfo, PluginManifest, PluginMessage, pluginSchemas } from './plugin'
import { isPluginHostMethod, MAX_PLUGIN_STORAGE_VALUE, pluginHostSchemas } from './plugin-host'
import { acceptsValue, missingSetting, PluginSettingField, pluginSettingValues } from './plugin-settings'
import { PLUGIN_EVENT_SCOPES, PLUGIN_EVENTS } from './plugin-events'

const base = { id: 'demo.plugin', version: '1.0.0', engines: { antumi: '>=0.1.0' }, entry: { runtime: 'node', main: 'main.mjs' } }
const page = { id: 'reader', label: 'Reader', entry: 'page/index.html' }
const parse = (contributes: Record<string, unknown>, extra: Record<string, unknown> = {}) => PluginManifest.safeParse({ ...base, contributes, ...extra })
const field = (overrides: Record<string, unknown>) => ({ key: 'webhook', type: 'text', label: 'Webhook', required: false, ...overrides })

describe('plugin manifest declarations', () => {
  it('reads an older manifest back exactly as it was', () => {
    const old = { ...base, contributes: { sources: [], pages: [page] }, env: [] }
    expect(PluginManifest.parse(old)).toEqual(old)
  })

  it('takes settings, events, schedules, commands and menus as contributions of a backend', () => {
    const parsed = parse({
      settings: [field({ type: 'secret', required: true }), field({ key: 'loud', type: 'boolean', default: true }), field({ key: 'channel', type: 'select', options: [{ value: 'a', label: 'A' }], default: 'a' })],
      events: ['task.statusChanged', 'plugin.installed'],
      schedules: [{ id: 'sync', every: 5 }, { id: 'nightly', cron: '0 3 * * *' }],
      commands: [{ id: 'notify.now', title: '发送', translations: { en: { title: 'Send' } } }],
      menus: { task: ['notify.now'] }
    }, { access: { antumi: [{ scope: 'tasks:read' }] } })
    expect(parsed.success).toBe(true)
    // Events, schedules and commands alone are enough to contribute something.
    expect(parse({ commands: [{ id: 'run', title: 'Run' }] }).success).toBe(true)
  })

  it('needs an entry for every declaration that runs code', () => {
    const { entry: _entry, ...noEntry } = base
    for (const contributes of [{ settings: [field({})], skills: [{ path: 'skills/a' }] }, { events: ['plugin.installed'] }, { schedules: [{ id: 'sync', every: 5 }] }, { commands: [{ id: 'run', title: 'Run' }] }]) {
      expect(PluginManifest.safeParse({ ...noEntry, contributes }).success).toBe(false)
    }
  })

  it('refuses an event whose scope the access list does not declare', () => {
    expect(parse({ events: ['task.created'] }).success).toBe(false)
    expect(parse({ events: ['task.created'] }, { access: { antumi: [{ scope: 'tasks:write' }] } }).success).toBe(false)
    expect(parse({ events: ['task.created'] }, { access: { antumi: [{ scope: 'tasks:read' }] } }).success).toBe(true)
    for (const event of PLUGIN_EVENTS.filter((name) => name.startsWith('plugin.'))) expect(PLUGIN_EVENT_SCOPES[event]).toBeNull()
    expect(parse({ events: ['plugin.updated', 'plugin.updated'] }).success).toBe(false)
    expect(parse({ events: ['task.renamed'] }).success).toBe(false)
  })

  it('refuses a menu naming a command that is not declared', () => {
    expect(parse({ commands: [{ id: 'run', title: 'Run' }], menus: { conversation: ['other'] } }).success).toBe(false)
    expect(parse({ pages: [page], menus: { file: ['run'] } }).success).toBe(false)
    expect(parse({ commands: [{ id: 'run', title: 'Run' }], menus: { message: ['run', 'run'] } }).success).toBe(false)
  })

  it('holds each declaration to its limits', () => {
    const many = (count: number, make: (index: number) => unknown) => Array.from({ length: count }, (_, index) => make(index))
    expect(parse({ pages: [page], settings: many(32, (index) => field({ key: `k${index}` })) }).success).toBe(true)
    expect(parse({ pages: [page], settings: many(33, (index) => field({ key: `k${index}` })) }).success).toBe(false)
    expect(parse({ pages: [page], settings: [field({}), field({})] }).success).toBe(false)
    expect(parse({ schedules: many(8, (index) => ({ id: `s${index}`, every: 60 })) }).success).toBe(true)
    expect(parse({ schedules: many(9, (index) => ({ id: `s${index}`, every: 60 })) }).success).toBe(false)
    expect(parse({ commands: many(16, (index) => ({ id: `c${index}`, title: 'C' })) }).success).toBe(true)
    expect(parse({ commands: many(17, (index) => ({ id: `c${index}`, title: 'C' })) }).success).toBe(false)
    expect(parse({ commands: [{ id: 'a', title: 'A' }, { id: 'a', title: 'B' }] }).success).toBe(false)
    for (const schedule of [{ id: 'a', every: 4 }, { id: 'a', every: 5.5 }, { id: 'a', cron: '* * * * *' }, { id: 'a', cron: '0,3 * * * *' }, { id: 'a', cron: '58 * * * *', every: 5 }, { id: 'a', cron: '0 0 * *' }, { id: 'a' }]) {
      expect(parse({ schedules: [schedule] }).success, JSON.stringify(schedule)).toBe(false)
    }
    for (const cron of ['*/5 * * * *', '0,30 * * * *', '2 */2 * * 1-5']) expect(parse({ schedules: [{ id: 'a', cron }] }).success, cron).toBe(true)
  })

  it('checks a settings field against its own type', () => {
    for (const bad of [field({ type: 'secret', default: 'x' }), field({ type: 'boolean', default: 'true' }), field({ default: true }), field({ type: 'select' }), field({ options: [{ value: 'a', label: 'A' }] }), field({ type: 'select', options: [{ value: 'a', label: 'A' }], default: 'b' }), field({ type: 'url', default: 'ftp://x' }), field({ type: 'color' })]) {
      expect(PluginSettingField.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    }
    const fields = [field({ type: 'url', required: true }), field({ key: 'on', type: 'boolean' }), field({ key: 'token', type: 'secret', required: true }), field({ key: 'mode', type: 'select', options: [{ value: 'a', label: 'A' }], default: 'a' })].map((entry) => PluginSettingField.parse(entry))
    expect(pluginSettingValues(fields, {})).toEqual({ on: false, mode: 'a' })
    expect(pluginSettingValues(fields, { webhook: 'https://x.test', on: true })).toEqual({ webhook: 'https://x.test', on: true, mode: 'a' })
    expect(missingSetting(fields, pluginSettingValues(fields, {}), new Set())).toBe('webhook')
    expect(missingSetting(fields, pluginSettingValues(fields, { webhook: 'https://x.test' }), new Set())).toBe('token')
    expect(missingSetting(fields, pluginSettingValues(fields, { webhook: 'https://x.test' }), new Set(['token']))).toBeNull()
    const [url, , , select] = fields
    expect(acceptsValue(url!, 'javascript:alert(1)')).toBe(false)
    expect(acceptsValue(select!, 'b')).toBe(false)
  })

  it('shows a client the declarations and leaves older info unchanged', () => {
    const info = { id: 'demo.plugin', version: '1.0.0', enabled: true, sources: [], pages: [], versions: ['1.0.0'], origin: { kind: 'bundled' }, problem: null }
    expect(PluginInfo.parse(info)).toEqual(info)
    expect(PluginInfo.parse({ ...info, settings: [field({})], commands: [{ id: 'run', title: 'Run' }], menus: { task: ['run'] }, events: ['plugin.installed'], schedules: [{ id: 'a', every: 5 }], settingsMissing: true, hasData: false })).toMatchObject({ settingsMissing: true, hasData: false, menus: { task: ['run'] } })
  })
})

describe('plugin call wire', () => {
  const context = { settings: { on: true }, secrets: { token: 't' }, locale: 'en', dataDir: '/data/demo.plugin/files' }
  it('carries a context on page calls, which an older reader drops', () => {
    expect(pluginSchemas.page.params.parse({ page: 'reader', method: 'go', params: null, context })).toMatchObject({ context })
    expect(pluginSchemas.page.params.parse({ page: 'reader', method: 'go', params: null })).not.toHaveProperty('context')
  })

  it('settles the event, schedule and command methods', () => {
    expect(PluginCall.safeParse({ type: 'call', id: 'call', method: 'event', params: {} }).success).toBe(true)
    const event = { name: 'task.created', at: 1, data: { taskId: 't1' } }
    expect(pluginSchemas.event.params.safeParse({ events: [event], context }).success).toBe(true)
    expect(pluginSchemas.event.params.safeParse({ events: [], context }).success).toBe(false)
    expect(pluginSchemas.event.params.safeParse({ events: Array.from({ length: 21 }, () => event), context }).success).toBe(false)
    expect(pluginSchemas.schedule.params.safeParse({ id: 'sync', context }).success).toBe(true)
    expect(pluginSchemas.command.params.safeParse({ id: 'run', args: { taskId: 't1' }, context }).success).toBe(true)
    expect(pluginSchemas.command.result.parse({})).toEqual({})
    expect(pluginSchemas.command.result.safeParse({ notice: 'x'.repeat(501) }).success).toBe(false)
    expect(pluginSchemas.command.result.safeParse({ open: 'file:///etc/passwd' }).success).toBe(false)
    expect(pluginSchemas.command.result.safeParse({ notice: 'Sent', open: 'https://example.test/1' }).success).toBe(true)
  })

  it('lets a plugin send host calls by any method name, which the table then decides', () => {
    expect(PluginMessage.parse({ type: 'host', id: 'host-1', method: 'tasks.unknown', params: {} })).toMatchObject({ type: 'host' })
    expect(isPluginHostMethod('storage.get')).toBe(true)
    expect(isPluginHostMethod('constructor')).toBe(false)
    expect(pluginHostSchemas['storage.set'].scope).toBeNull()
    expect(pluginHostSchemas['storage.set'].params.safeParse({ key: 'k', value: 'x'.repeat(MAX_PLUGIN_STORAGE_VALUE) }).success).toBe(false)
    expect(pluginHostSchemas['storage.set'].params.safeParse({ key: 'k'.repeat(129), value: 1 }).success).toBe(false)
    expect(pluginHostSchemas['storage.set'].params.safeParse({ key: 'k', value: { nested: [1, null, 'a'] } }).success).toBe(true)
  })
})
