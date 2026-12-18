import { describe, expect, it, vi } from 'vitest'
import { PluginManifest, PLUGIN_NOTIFICATIONS_READ, type Conversation, type PluginNotification } from '@antumi/protocol'
import { PluginHost } from './plugin-host'
import { pluginNotifyMethods } from './plugin-notify'
import { PluginRateLimits } from './plugin-rate-limits'
import { Rejection } from './rejection'

const manifest = (scopes: string[]) => PluginManifest.parse({
  id: 'acme.board', version: '1.0.0', engines: { antumi: '>=0.1.0' }, entry: { runtime: 'node', main: 'main.mjs' },
  contributes: { sources: [], pages: [{ id: 'p', label: 'P', entry: 'page/index.html' }] }, access: { antumi: scopes.map((scope) => ({ scope })) }
})
const caller = (scopes: string[]) => ({ manifest: manifest(scopes), signal: AbortSignal.timeout(5000) })

describe('plugin notifications', () => {
  it('tells only windows that read plugin notifications, never a phone, ten an hour', async () => {
    const client = (reads: string[], mobile?: object) => ({ reads: new Set(reads), ...(mobile ? { mobile } : {}), notify: vi.fn((_name: 'plugins.notification', _params: PluginNotification) => {}) })
    const reader = client([PLUGIN_NOTIFICATIONS_READ])
    const older = client([])
    const phone = client([PLUGIN_NOTIFICATIONS_READ], { deviceId: 'd' })
    const host = new PluginHost()
    const conversation = (id: string): Conversation => {
      if (id !== 'c1') throw new Rejection('conversation-not-found')
      return { id, title: 'C', titleLocked: false, agent: 'claude', workspacePath: '/w', projectPaths: [], managedWorkspace: true, sessionId: null, createdAt: 1, updatedAt: 1 }
    }
    host.register(pluginNotifyMethods({ clients: () => [reader, older, phone], task: () => null, conversation, limits: new PluginRateLimits(), now: () => 7 }))
    const notify = (params: unknown) => host.call(caller(['notify']), 'notify', params)
    expect(await notify({ title: 'Review ready', body: 'Task A', open: { kind: 'conversation', id: 'c1' } })).toEqual({ result: { shown: 1 } })
    expect(reader.notify).toHaveBeenCalledWith('plugins.notification', { id: expect.any(String), plugin: 'acme.board', title: 'Review ready', body: 'Task A', open: { kind: 'conversation', id: 'c1' }, at: 7 })
    expect(older.notify).not.toHaveBeenCalled()
    expect(phone.notify).not.toHaveBeenCalled()
    expect(await notify({ title: 'x', body: '', open: { kind: 'task', id: 'gone' } })).toMatchObject({ error: { code: 'not-found' } })
    expect(await notify({ title: 'x'.repeat(81), body: '' })).toMatchObject({ error: { code: 'invalid-params' } })
    for (let index = 0; index < 9; index++) await notify({ title: 't', body: '' })
    expect(await notify({ title: 't', body: '' })).toMatchObject({ error: { code: 'rate-limited' } })
  })
})
