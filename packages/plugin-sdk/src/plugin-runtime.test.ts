import { PassThrough } from 'node:stream'
import { z } from 'zod'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginManifest, PluginMessage } from '../../protocol/src/plugin'
import { runPlugin, runSourcePlugin, type PluginPages } from './plugin-runtime'
import { SourceError } from './source-error'
import { PluginError } from './plugin-error'
import type { SourcePlugin } from './source-plugin'

const manifest = PluginManifest.parse({
  id: 'test.source', version: '1.0.0', engines: { antumi: '>=0.15.11 <1.0.0' },
  contributes: { sources: [{ id: 'demo', name: 'Demo', settings: [] }] },
  entry: { runtime: 'node', main: 'main.mjs' }
})
const source: SourcePlugin = {
  id: 'demo', normalizeSettings: (settings) => ({ ...settings }),
  login: async (session) => {
    session.notify({ message: 'Signing in' })
    const account = await session.prompt({ kind: 'text', label: 'Account' })
    const token = await session.prompt({ kind: 'secret', label: 'Token' })
    return { account, credential: { kind: 'token', payload: { token } } }
  },
  list: async () => [],
  fetch: async () => { throw new SourceError('not-found', 'No such issue') }
}

const cleanup: (() => void)[] = []
afterEach(() => { vi.restoreAllMocks(); for (const close of cleanup.splice(0)) close() })

function harness(overrides: Partial<SourcePlugin> = {}) {
  const input = new PassThrough()
  const output = new PassThrough()
  const messages: (typeof PluginMessage._output)[] = []
  output.on('data', (chunk: Buffer) => messages.push(PluginMessage.parse(JSON.parse(chunk.toString()))))
  const runtime = runSourcePlugin({ manifest, sources: [{ ...source, ...overrides }], input, output })
  cleanup.push(() => { runtime.close(); input.destroy(); output.destroy() })
  const send = (value: unknown) => input.write(`${JSON.stringify(value)}\n`)
  const call = (method: string, params: unknown) => send({ type: 'call', id: method, method, params })
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
  return { input, messages, send, call, tick, source: { ...source, ...overrides }, async hello() { call('handshake', { protocolVersion: 1 }); await tick() } }
}

describe('source SDK protocol runtime', () => {
  it('uses the existing v1 handshake and default optional methods', async () => {
    const h = harness()
    await h.hello()
    expect(h.messages[0]).toMatchObject({ type: 'result', result: { protocolVersion: 1, sources: ['demo'] } })
    h.call('normalizeKey', { source: 'demo', key: 'DEMO-1' })
    await h.tick()
    expect(h.messages[1]).toEqual({ type: 'result', id: 'normalizeKey', result: 'DEMO-1' })
  })

  it('dispatches incremental comment pages through the optional v1 operation', async () => {
    const h = harness({ comments: async (_settings, _credential, _key, _signal, options) => ({ comments: [], continuation: null, checkpoint: options.checkpoint }) })
    await h.hello()
    h.call('comments', { source: 'demo', settings: {}, credential: { kind: 'token', payload: {} }, key: 'DEMO-1', checkpoint: { createdAt: 1000, ids: ['one'] }, continuation: null })
    await h.tick()
    expect(h.messages[1]).toMatchObject({ type: 'result', result: { comments: [], checkpoint: { createdAt: 1000, ids: ['one'] } } })
  })

  it('hands over a comment image by id, encoded for the host', async () => {
    const h = harness({ image: async (_settings, _credential, key, id) => ({ name: `${key}-${id}.png`, bytes: new Uint8Array([1, 2, 3]) }) })
    await h.hello()
    h.call('image', { source: 'demo', settings: {}, credential: { kind: 'token', payload: {} }, key: 'DEMO-1', id: '42' })
    await h.tick(); await h.tick()
    expect(h.messages[1]).toEqual({ type: 'result', id: 'image', result: { name: 'DEMO-1-42.png', base64: 'AQID' } })
  })
  it('requires implementations for advertised comment capabilities', () => {
    expect(() => runSourcePlugin({ manifest: { ...manifest, contributes: { sources: [{ ...manifest.contributes.sources[0], commentSync: 1 }] } }, sources: [source] })).toThrow('comments implementation')
  })

  it('dispatches writeback operations and passes the write id on with a comment', async () => {
    const posted: unknown[] = []
    const credential = { kind: 'token', payload: {} }
    const writeId = '2f1c4f5e-8b5a-4b1e-9a51-0e6a2d7f3c11'
    const h = harness({
      transitions: async () => ({ status: 'Open', statusCategory: 'todo', options: [{ id: '21', name: 'In Progress', action: 'Start', category: 'doing' }] }),
      comment: async (_settings, _credential, key, comment) => { posted.push({ key, ...comment }); return { id: '9', url: null } }
    })
    await h.hello()
    h.call('comment', { source: 'demo', settings: {}, credential, key: 'DEMO-1', markdown: 'Done in #12', writeId })
    await h.tick()
    expect(posted).toEqual([{ key: 'DEMO-1', markdown: 'Done in #12', writeId }])
    expect(h.messages[1]).toEqual({ type: 'result', id: 'comment', result: { id: '9', url: null } })
    const other = harness({ transitions: async () => ({ status: 'Open', statusCategory: 'todo', options: [{ id: '21', name: 'In Progress', action: 'Start', category: 'doing' }] }) })
    await other.hello()
    other.call('transitions', { source: 'demo', settings: {}, credential, key: 'DEMO-1' })
    await other.tick()
    expect(other.messages[1]).toMatchObject({ type: 'result', result: { status: 'Open', options: [{ id: '21', category: 'doing' }] } })
  })

  it('hands a comment whom to mention, and keeps who wrote each synced comment', async () => {
    const posted: unknown[] = []
    const credential = { kind: 'token', payload: {} }
    const writeId = '2f1c4f5e-8b5a-4b1e-9a51-0e6a2d7f3c12'
    const h = harness({
      transitions: async () => ({ status: 'Open', statusCategory: 'todo', options: [] }),
      comment: async (_settings, _credential, _key, comment) => { posted.push(comment); return { id: '9', url: null } },
      comments: async (_settings, _credential, _key, _signal, options) => ({
        comments: [{ id: 'c1', author: 'PM', authorId: 'u-7', createdAt: 2000, updatedAt: null, url: 'https://tracker.test/c1', markdown: 'Chrome', truncated: false },
          { id: 'c2', author: 'CI', authorId: 'app-1', bot: true, createdAt: 2001, updatedAt: null, url: 'https://tracker.test/c2', markdown: 'Build green', truncated: false }],
        continuation: null, checkpoint: options.checkpoint
      })
    })
    await h.hello()
    h.call('comment', { source: 'demo', settings: {}, credential, key: 'DEMO-1', markdown: 'Which browser?', writeId, mentions: [{ id: 'u-7', name: 'PM' }] })
    await h.tick()
    expect(posted).toEqual([{ markdown: 'Which browser?', writeId, mentions: [{ id: 'u-7', name: 'PM' }] }])
    // One operation a process: the comments in another.
    const synced = harness({ comments: h.source.comments! })
    await synced.hello()
    synced.call('comments', { source: 'demo', settings: {}, credential, key: 'DEMO-1', checkpoint: { createdAt: 1000, ids: [] }, continuation: null })
    await synced.tick()
    expect(synced.messages[1]).toMatchObject({ type: 'result', result: { comments: [{ id: 'c1', authorId: 'u-7' }, { id: 'c2', authorId: 'app-1', bot: true }] } })
    const writeback = { ...manifest.contributes.sources[0], writeback: 1 as const, commentMentions: 1 as const }
    expect(() => runSourcePlugin({ manifest: { ...manifest, contributes: { sources: [{ ...writeback, writebackComment: false }] } }, sources: [{ ...source, transitions: async () => ({ status: 'Open', statusCategory: 'todo', options: [] }), transition: async () => ({ status: 'Done', statusCategory: 'done' }) }] })).toThrow('Comment mentions capability')
  })

  it('passes on who an issue is with and what it is, and still takes an answer without them', async () => {
    const credential = { kind: 'token', payload: {} }
    const facts = { statusId: 's1', viewer: { id: 'u1', name: 'Ann' }, assignees: [{ id: 'u1', name: 'Ann' }], reporter: null, type: { id: 'bug', name: 'Bug' }, scope: { id: 'APP', name: 'App' } }
    const h = harness({ transitions: async () => ({ status: 'Open', statusCategory: 'todo', options: [{ id: '21', name: 'Resolved', category: 'done', toStatusId: 's5' }], ...facts }) })
    await h.hello()
    h.call('transitions', { source: 'demo', settings: {}, credential, key: 'DEMO-1' })
    await h.tick()
    expect(h.messages[1]).toMatchObject({ type: 'result', result: { ...facts, options: [{ toStatusId: 's5' }] } })
    const bad = harness({ transitions: async () => ({ status: 'Open', statusCategory: 'todo', options: [], viewer: { id: '', name: 'Ann' } }) })
    await bad.hello()
    bad.call('transitions', { source: 'demo', settings: {}, credential, key: 'DEMO-1' })
    await bad.tick()
    expect(bad.messages[1]).toMatchObject({ type: 'error', error: { code: 'request-failed' } })
  })

  it('requires every writeback operation once a source advertises it', () => {
    const writeback = { ...manifest, contributes: { sources: [{ ...manifest.contributes.sources[0], writeback: 1 }] } }
    expect(() => runSourcePlugin({ manifest: writeback, sources: [{ ...source, comment: async () => ({ id: '1', url: null }) }] })).toThrow('Writeback capability')
  })

  it('keeps sequential login questions and notifications in the same operation', async () => {
    const h = harness()
    await h.hello()
    h.call('login', { source: 'demo', settings: {} })
    await h.tick()
    expect(h.messages[1]).toEqual({ type: 'notify', notice: { message: 'Signing in' } })
    expect(h.messages[2]).toMatchObject({ type: 'prompt', id: 'prompt-1' })
    h.send({ type: 'answer', id: 'prompt-1', value: 'alice' })
    await h.tick()
    expect(h.messages[3]).toMatchObject({ type: 'prompt', id: 'prompt-2', prompt: { kind: 'secret' } })
    h.send({ type: 'answer', id: 'prompt-2', value: 'secret' })
    await h.tick()
    expect(h.messages[4]).toEqual({ type: 'result', id: 'login', result: { account: 'alice', credential: { kind: 'token', payload: { token: 'secret' } } } })
  })

  it('rejects operations before handshake and unsupported protocol versions', async () => {
    const h = harness()
    h.call('list', { source: 'demo', settings: {}, credential: { kind: 'token', payload: {} } })
    await h.tick()
    expect(h.messages[0]).toMatchObject({ type: 'error', error: { code: 'request-failed' } })
    const other = harness()
    other.call('handshake', { protocolVersion: 2 })
    await other.tick()
    expect(other.messages[0]).toMatchObject({ type: 'error' })
  })

  it('validates returned issues without exposing the invalid payload', async () => {
    const h = harness({ list: async () => [{ key: '../secret', title: 'token-secret', url: '', status: '', statusCategory: 'todo', type: '', priority: null, updatedAt: null }] })
    await h.hello()
    h.call('list', { source: 'demo', settings: {}, credential: { kind: 'token', payload: {} } })
    await h.tick()
    expect(h.messages[1]).toMatchObject({ type: 'error', error: { code: 'request-failed' } })
    expect(JSON.stringify(h.messages)).not.toContain('token-secret')
  })

  it('preserves deliberate source errors and hides unexpected failures', async () => {
    const h = harness()
    await h.hello()
    h.call('fetch', { source: 'demo', settings: {}, credential: { kind: 'token', payload: {} }, key: 'DEMO-1' })
    await h.tick()
    expect(h.messages[1]).toMatchObject({ type: 'error', error: { code: 'not-found', message: 'No such issue' } })
    const other = harness({ list: async () => { throw new Error('token-secret') } })
    await other.hello()
    other.call('list', { source: 'demo', settings: {}, credential: { kind: 'token', payload: {} } })
    await other.tick()
    expect(JSON.stringify(other.messages)).not.toContain('token-secret')
  })

  it('tells a plugin whether the images are wanted now, and passes on how many it left out', async () => {
    const asked: unknown[] = []
    const h = harness({ fetch: async (_settings, _credential, key, _signal, options) => {
      asked.push(options)
      return { key, title: 'Demo', url: 'https://example.test/1', status: 'open', statusCategory: 'todo', type: 'Issue', priority: null, updatedAt: null, markdown: 'Text', ...(options?.images === false ? { imagesDeferred: 2 } : {}) }
    } })
    await h.hello()
    h.call('fetch', { source: 'demo', settings: {}, credential: { kind: 'token', payload: {} }, key: 'DEMO-1', images: false })
    await h.tick()
    expect(asked).toEqual([{ images: false }])
    expect(h.messages[1]).toMatchObject({ type: 'result', result: { imagesDeferred: 2 } })
    const other = harness({ fetch: async (_settings, _credential, key, _signal, options) => {
      asked.push(options)
      return { key, title: 'Demo', url: 'https://example.test/1', status: 'open', statusCategory: 'todo', type: 'Issue', priority: null, updatedAt: null, markdown: 'Text' }
    } })
    await other.hello()
    other.call('fetch', { source: 'demo', settings: {}, credential: { kind: 'token', payload: {} }, key: 'DEMO-1' })
    await other.tick()
    expect(asked[1]).toEqual({ images: true })
  })

  it('aborts a running operation when the host disconnects', async () => {
    let signal: AbortSignal | undefined
    const h = harness({ list: async (_settings, _credential, current) => { signal = current; return new Promise(() => {}) } })
    await h.hello()
    h.call('list', { source: 'demo', settings: {}, credential: { kind: 'token', payload: {} } })
    await h.tick()
    h.input.end()
    await h.tick()
    expect(signal?.aborted).toBe(true)
  })

  it('rejects duplicate source registrations', () => {
    expect(() => runSourcePlugin({ manifest, sources: [source, source] })).toThrow('match the manifest')
  })
})

const pageManifest = PluginManifest.parse({ ...manifest, contributes: { pages: [{ id: 'dashboard', label: 'Dashboard', entry: 'page/index.html' }] } })
function pageHarness(pages: PluginPages) {
  const input = new PassThrough()
  const output = new PassThrough()
  const messages: (typeof PluginMessage._output)[] = []
  output.on('data', (chunk: Buffer) => messages.push(PluginMessage.parse(JSON.parse(chunk.toString()))))
  const runtime = runPlugin({ manifest: pageManifest, pages, input, output })
  cleanup.push(() => { runtime.close(); input.destroy(); output.destroy() })
  const call = (method: string, params: unknown) => input.write(`${JSON.stringify({ type: 'call', id: method, method, params })}\n`)
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
  return { runtime, input, call, tick, messages, async hello(features?: string[]) { call('handshake', { protocolVersion: 1, features }); await tick() } }
}

describe('plugin SDK pages', () => {
  it('round-trips a browser callback only when the host advertises support', async () => {
    const pages: PluginPages = { dashboard: { status: (_params, context) => context.browser({ action: 'status', site: 'forum' }) } }
    const old = pageHarness(pages)
    await old.hello()
    old.call('page', { page: 'dashboard', method: 'status', params: null })
    await old.tick()
    expect(old.messages.at(-1)).toMatchObject({ type: 'error', error: { message: expect.stringContaining('升级 Antumi') } })
    const h = pageHarness(pages)
    await h.hello(['browser-sessions'])
    h.call('page', { page: 'dashboard', method: 'status', params: null })
    await h.tick()
    expect(h.messages.at(-1)).toMatchObject({ type: 'browser', request: { action: 'status', site: 'forum' } })
    const callback = h.messages.at(-1)
    if (callback?.type !== 'browser') throw new Error('missing browser callback')
    h.input.write(`${JSON.stringify({ type: 'browserResult', id: callback.id, result: { connected: true } })}\n`)
    await h.tick()
    expect(h.messages.at(-1)).toMatchObject({ type: 'result', result: { result: { connected: true } } })
  })
  it('sends a binary body only to a host that decodes it', async () => {
    const upload = { action: 'request' as const, site: 'forum', path: '/uploads.json', method: 'POST' as const, bodyEncoding: 'base64' as const, body: 'AAEC' }
    const pages: PluginPages = { dashboard: { upload: (_params, context) => context.browser(upload) } }
    const old = pageHarness(pages)
    await old.hello(['browser-sessions'])
    old.call('page', { page: 'dashboard', method: 'upload', params: null })
    await old.tick()
    expect(old.messages.at(-1)).toMatchObject({ type: 'error', error: { message: expect.stringContaining('上传文件') } })
    const h = pageHarness(pages)
    await h.hello(['browser-sessions', 'browser-binary'])
    h.call('page', { page: 'dashboard', method: 'upload', params: null })
    await h.tick()
    expect(h.messages.at(-1)).toMatchObject({ type: 'browser', request: { bodyEncoding: 'base64', body: 'AAEC' } })
  })

  it('handshakes pages alone and permits just one operation', async () => {
    const h = pageHarness({ dashboard: { echo: (params) => params } })
    await h.hello()
    expect(h.messages[0]).toMatchObject({ result: { sources: [], pages: ['dashboard'] } })
    h.call('page', { page: 'dashboard', method: 'echo', params: { ok: true } })
    await h.tick()
    expect(h.messages[1]).toEqual({ type: 'result', id: 'page', result: { result: { ok: true } } })
    h.call('page', { page: 'dashboard', method: 'echo', params: null })
    await h.tick()
    expect(h.messages[2]).toMatchObject({ type: 'error' })
  })

  it.each([['missing', 'echo'], ['dashboard', 'missing'], ['dashboard', 'constructor'], ['dashboard', 'toString'], ['constructor', 'echo']])('refuses unknown or inherited handlers %s.%s', async (page, method) => {
    const h = pageHarness({ dashboard: { echo: (params) => params } })
    await h.hello()
    h.call('page', { page, method, params: null })
    await h.tick()
    expect(h.messages[1]).toMatchObject({ type: 'error', error: { code: 'not-found' } })
  })

  it.each([new Error('Readable page failure'), new SourceError('not-found', 'Readable page failure')])('passes page errors through', async (error) => {
    const h = pageHarness({ dashboard: { fail: () => { throw error } } })
    await h.hello()
    h.call('page', { page: 'dashboard', method: 'fail', params: null })
    await h.tick()
    expect(h.messages[1]).toMatchObject({ type: 'error', error: { message: 'Readable page failure' } })
  })

  it('requires exact page registrations', () => {
    expect(() => runPlugin({ manifest: pageManifest })).toThrow('pages must match')
    expect(() => runPlugin({ manifest: pageManifest, pages: { other: {} } })).toThrow('pages must match')
    expect(() => runPlugin({ manifest: pageManifest, pages: { dashboard: {}, extra: {} } })).toThrow('pages must match')
  })

  it('aborts a page after 30 seconds and when the host stops', async () => {
    let signal: AbortSignal | undefined
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const h = pageHarness({ dashboard: { wait: (_params, context) => { signal = context.signal; return new Promise(() => {}) } } })
    await h.hello()
    h.call('page', { page: 'dashboard', method: 'wait', params: null })
    await h.tick()
    expect(timeout).toHaveBeenCalledWith(30_000)
    h.runtime.close()
    expect(signal?.aborted).toBe(true)
  })
})

const hostManifest = PluginManifest.parse({
  ...manifest,
  contributes: { pages: [{ id: 'dashboard', label: 'Dashboard', entry: 'page/index.html' }], events: ['plugin.installed'], schedules: [{ id: 'sync', every: 5 }], commands: [{ id: 'run', title: 'Run' }] }
})
const callContext = { settings: { loud: true }, secrets: { token: 't' }, locale: 'en', dataDir: '/data/test.source/files' }
function hostHarness(handlers: Pick<Parameters<typeof runPlugin>[0], 'pages' | 'events' | 'schedules' | 'commands'>, answer?: (message: { id: string; method: string; params: unknown }) => unknown) {
  const input = new PassThrough()
  const output = new PassThrough()
  const messages: (typeof PluginMessage._output)[] = []
  const write = (value: unknown) => input.write(`${JSON.stringify(value)}\n`)
  output.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString().split('\n').filter(Boolean)) {
      const message = PluginMessage.parse(JSON.parse(line))
      messages.push(message)
      if (message.type === 'host' && answer) setImmediate(() => write({ type: 'hostResult', id: message.id, ...(answer(message) ?? { result: {} }) }))
    }
  })
  const runtime = runPlugin({ manifest: hostManifest, pages: { dashboard: {} }, ...handlers, input, output })
  cleanup.push(() => { runtime.close(); input.destroy(); output.destroy() })
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 50))
  return {
    messages, write,
    async run(method: string, params: unknown, features = ['host-api']) {
      write({ type: 'call', id: 'hello', method: 'handshake', params: { protocolVersion: 1, features } })
      await settle()
      write({ type: 'call', id: 'call', method, params })
      await settle()
      return messages.find((message) => (message.type === 'result' || message.type === 'error') && message.id === 'call')
    }
  }
}

describe('plugin SDK host channel', () => {
  it('says in its handshake which new methods it answers', async () => {
    const h = hostHarness({ events: { 'plugin.installed': () => {} }, schedules: { sync: () => {} }, commands: { run: () => {} } })
    await h.run('schedule', { id: 'sync', context: callContext })
    expect(h.messages[0]).toMatchObject({ type: 'result', id: 'hello', result: { features: ['event', 'schedule', 'command', 'view', 'mention', 'context'], events: ['plugin.installed'] } })
  })

  it('answers events one by one, schedules and commands with their context', async () => {
    const seen: unknown[] = []
    const handlers = {
      events: { 'plugin.installed': (event: { data: unknown }, context: { locale: string }) => { seen.push([event.data, context.locale]) } },
      schedules: { sync: (context: { settings: unknown; dataDir: string }) => { seen.push([context.settings, context.dataDir]) } },
      commands: { run: (args: unknown, context: { secrets: Record<string, string> }) => ({ notice: `${JSON.stringify(args)} ${context.secrets.token}` }) }
    }
    const event = (n: number) => ({ name: 'plugin.installed', at: n, data: { n } })
    expect(await hostHarness(handlers).run('event', { events: [event(1), event(2)], context: callContext })).toEqual({ type: 'result', id: 'call', result: {} })
    expect(await hostHarness(handlers).run('schedule', { id: 'sync', context: callContext })).toEqual({ type: 'result', id: 'call', result: {} })
    expect(await hostHarness(handlers).run('command', { id: 'run', args: { taskId: 't' }, context: callContext })).toEqual({ type: 'result', id: 'call', result: { notice: '{"taskId":"t"} t' } })
    expect(seen).toEqual([[{ n: 1 }, 'en'], [{ n: 2 }, 'en'], [{ loud: true }, '/data/test.source/files']])
    expect(await hostHarness({ ...handlers, commands: { run: () => undefined } }).run('command', { id: 'run', context: callContext })).toMatchObject({ result: {} })
  })

  it('shows a PluginError message as written from a command, an event and a source method', async () => {
    const failing = (error: Error) => ({ events: { 'plugin.installed': () => { throw error } }, schedules: { sync: () => {} }, commands: { run: () => { throw error } } })
    const error = new PluginError('Set the webhook first', 'invalid-settings')
    expect(await hostHarness(failing(error)).run('command', { id: 'run', context: callContext })).toMatchObject({ type: 'error', error: { code: 'invalid-settings', message: 'Set the webhook first' } })
    expect(await hostHarness(failing(new PluginError('Set the webhook first'))).run('event', { events: [{ name: 'plugin.installed', at: 1, data: {} }], context: callContext })).toMatchObject({ type: 'error', error: { code: 'request-failed', message: 'Set the webhook first' } })
    expect(error).toBeInstanceOf(SourceError)
    const h = harness({ list: async () => { throw new PluginError('Tracker is read-only', 'forbidden') } })
    await h.hello()
    h.call('list', { source: 'demo', settings: {}, credential: { kind: 'token', payload: {} } })
    await h.tick()
    expect(h.messages[1]).toMatchObject({ type: 'error', error: { code: 'forbidden', message: 'Tracker is read-only' } })
  })

  it('lets every event of a batch run and fails the call with the first failure', async () => {
    const seen: number[] = []
    const h = hostHarness({ events: { 'plugin.installed': (event) => { seen.push(event.at); if (event.at === 1) throw new Error('first broke') } }, schedules: { sync: () => {} }, commands: { run: () => {} } })
    expect(await h.run('event', { events: [1, 2].map((at) => ({ name: 'plugin.installed', at, data: {} })), context: callContext })).toMatchObject({ type: 'error', error: { message: 'first broke' } })
    expect(seen).toEqual([1, 2])
  })

  it('round-trips host calls, queuing past four in flight and refusing past 64', async () => {
    const stored = new Map<string, unknown>()
    const answer = (message: { method: string; params: unknown }) => {
      const params = z.object({ key: z.string(), value: z.unknown() }).parse(message.params)
      if (message.method === 'storage.set') { stored.set(params.key, params.value); return { result: {} } }
      return { error: { code: 'unknown-method', message: 'no such method' } }
    }
    const many = (count: number) => hostHarness({ pages: { dashboard: { many: async (_params, { host }) => {
      const settled = await Promise.allSettled(Array.from({ length: count }, (_, index) => host.storage.set(`k${index}`, index)))
      const refused = settled.find((outcome) => outcome.status === 'rejected')
      return refused ? { code: refused.reason instanceof Error && 'code' in refused.reason ? refused.reason.code : null } : settled.length
    } } }, events: { 'plugin.installed': () => {} }, schedules: { sync: () => {} }, commands: { run: () => {} } }, answer)
    const h = many(64)
    expect(await h.run('page', { page: 'dashboard', method: 'many', params: null, context: callContext })).toMatchObject({ type: 'result', result: { result: 64 } })
    expect(h.messages.filter((message) => message.type === 'host')).toHaveLength(64)
    expect(await many(65).run('page', { page: 'dashboard', method: 'many', params: null, context: callContext })).toMatchObject({ type: 'result', result: { result: { code: 'rate-limited' } } })
  })
})

const viewManifest = PluginManifest.parse({
  ...manifest,
  contributes: {
    views: [{ id: 'ci', slot: 'panel', title: 'CI', render: 'declarative' }, { id: 'board', slot: 'overview', title: 'Board', render: 'frame', entry: 'board/index.html' }],
    commands: [{ id: 'fix', title: 'Fix' }]
  }
})
function viewHarness(views: Parameters<typeof runPlugin>[0]['views'], commands: Parameters<typeof runPlugin>[0]['commands'] = { fix: () => {} }) {
  const input = new PassThrough()
  const output = new PassThrough()
  const messages: (typeof PluginMessage._output)[] = []
  output.on('data', (chunk: Buffer) => { for (const line of chunk.toString().split('\n').filter(Boolean)) messages.push(PluginMessage.parse(JSON.parse(line))) })
  const runtime = runPlugin({ manifest: viewManifest, views, commands, input, output })
  cleanup.push(() => { runtime.close(); input.destroy(); output.destroy() })
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 50))
  return {
    async run(method: string, params: unknown) {
      input.write(`${JSON.stringify({ type: 'call', id: 'hello', method: 'handshake', params: { protocolVersion: 1, features: ['host-api'] } })}\n`)
      await settle()
      input.write(`${JSON.stringify({ type: 'call', id: 'call', method, params })}\n`)
      await settle()
      return messages.find((message) => (message.type === 'result' || message.type === 'error') && message.id === 'call')
    }
  }
}

describe('plugin SDK views', () => {
  const tree = { title: 'CI', children: [{ type: 'stat' as const, label: 'Last', value: 'passed' }] }

  it('takes views exactly as the manifest declares them', () => {
    expect(() => viewHarness({ ci: () => tree })).toThrow('views must match')
    expect(() => viewHarness({ ci: () => tree, board: () => tree })).toThrow('views must match')
    expect(() => viewHarness({ ci: {}, board: {} })).toThrow('views must match')
    expect(() => viewHarness({ ci: () => tree, board: { load: () => 1 }, extra: () => tree })).toThrow('views must match')
  })

  it('answers a view with its target and context, a frame view\'s methods as a page\'s, and a command\'s refresh', async () => {
    const seen: unknown[] = []
    const views = { ci: ({ target, locale }: { target: unknown; locale: string }) => { seen.push([target, locale]); return tree }, board: { load: (params: unknown) => ({ loaded: params }) } }
    expect(await viewHarness(views).run('view', { id: 'ci', target: { kind: 'task', id: 't1' }, context: callContext })).toEqual({ type: 'result', id: 'call', result: tree })
    expect(seen).toEqual([[{ kind: 'task', id: 't1' }, 'en']])
    expect(await viewHarness(views).run('page', { page: 'board', method: 'load', params: 2, context: callContext })).toMatchObject({ type: 'result', result: { result: { loaded: 2 } } })
    expect(await viewHarness(views).run('page', { page: 'ci', method: 'load', params: 2, context: callContext })).toMatchObject({ type: 'error' })
    const refreshing = viewHarness(views, { fix: (args) => ({ notice: JSON.stringify(args), refresh: true }) })
    expect(await refreshing.run('command', { id: 'fix', args: { view: { id: 'ci', values: { branch: 'main' } } }, context: callContext })).toMatchObject({ result: { notice: '{"view":{"id":"ci","values":{"branch":"main"}}}', refresh: true } })
  })

  it('tells the author what is wrong with a tree', async () => {
    const result = await viewHarness({ ci: () => JSON.parse('{"children":[{"type":"table"}]}'), board: {} }).run('view', { id: 'ci', target: { kind: 'task', id: 't1' }, context: callContext })
    expect(result).toMatchObject({ type: 'error', error: { message: expect.stringContaining('视图无效') } })
  })
})

const pageEventsManifest = PluginManifest.parse({
  ...manifest,
  contributes: { pages: [{ id: 'live', label: 'Live', entry: 'live/index.html' }], events: ['plugin.installed', 'plugin.updated'] }
})
function composerHarness(manifestFor: PluginManifest, handlers: Pick<Parameters<typeof runPlugin>[0], 'pages' | 'events' | 'mentions' | 'promptContext'>) {
  const input = new PassThrough()
  const output = new PassThrough()
  const messages: (typeof PluginMessage._output)[] = []
  output.on('data', (chunk: Buffer) => { for (const line of chunk.toString().split('\n').filter(Boolean)) messages.push(PluginMessage.parse(JSON.parse(line))) })
  const runtime = runPlugin({ manifest: manifestFor, ...handlers, input, output })
  cleanup.push(() => { runtime.close(); input.destroy(); output.destroy() })
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 50))
  return {
    messages,
    async run(method: string, params: unknown) {
      input.write(`${JSON.stringify({ type: 'call', id: 'hello', method: 'handshake', params: { protocolVersion: 1, features: ['host-api'] } })}\n`)
      await settle()
      input.write(`${JSON.stringify({ type: 'call', id: 'call', method, params })}\n`)
      await settle()
      return messages.find((message) => (message.type === 'result' || message.type === 'error') && message.id === 'call')
    }
  }
}

describe('plugin SDK events for pages alone', () => {
  it('takes handlers for some of the declared events, says which, and passes over the others', async () => {
    const seen: string[] = []
    const h = composerHarness(pageEventsManifest, { pages: { live: {} }, events: { 'plugin.installed': (event) => { seen.push(event.name) } } })
    const result = await h.run('event', { events: [{ name: 'plugin.updated', at: 1, data: { previousVersion: '0.9.0' } }, { name: 'plugin.installed', at: 2, data: {} }], context: callContext })
    expect(h.messages[0]).toMatchObject({ type: 'result', id: 'hello', result: { events: ['plugin.installed'] } })
    expect(result).toEqual({ type: 'result', id: 'call', result: {} })
    expect(seen).toEqual(['plugin.installed'])
    expect(() => composerHarness(pageEventsManifest, { pages: { live: {} }, events: { 'task.created': () => {} } })).toThrow('events must be ones the manifest declares')
  })

  it('says it handles none when it registers none', async () => {
    const h = composerHarness(pageEventsManifest, { pages: { live: {} } })
    await h.run('event', { events: [{ name: 'plugin.installed', at: 1, data: {} }], context: callContext })
    expect(h.messages[0]).toMatchObject({ result: { events: [] } })
  })
})

const composerManifest = PluginManifest.parse({
  ...manifest,
  contributes: { mentions: [{ id: 'issues', label: 'Issues' }], promptContext: { label: 'Issue keys', match: { pattern: '\\b[A-Z]{2,10}-\\d+\\b' } } },
  access: { antumi: [{ scope: 'conversations:content' }, { scope: 'conversations:send' }] }
})
describe('plugin SDK composer handlers', () => {
  const mentions = {
    issues: {
      search: (query: string, { conversationId, locale }: { conversationId: string | undefined; locale: string }) => [{ id: 'ABC-1', title: `${query} ${conversationId ?? '-'} ${locale}` }],
      resolve: (item: string) => ({ title: item, text: `Body of ${item}`, url: 'https://tracker.test/ABC-1' })
    }
  }

  it('takes mention sources and a prompt context handler exactly as the manifest declares them', () => {
    expect(() => composerHarness(composerManifest, { mentions, sources: [] } as never)).toThrow('promptContext handler')
    expect(() => composerHarness(composerManifest, { promptContext: () => null })).toThrow('mentions must match')
    expect(() => composerHarness(composerManifest, { mentions: { issues: { search: () => [] } } as never, promptContext: () => null })).toThrow('mentions must match')
    expect(() => composerHarness(composerManifest, { mentions: { ...mentions, other: mentions.issues }, promptContext: () => null })).toThrow('mentions must match')
    expect(() => composerHarness(manifest, { promptContext: () => null } as never)).toThrow('promptContext handler')
  })

  it('answers a search with its items, a pick with its text, and a message with its context or nothing', async () => {
    const run = (method: string, params: unknown, promptContext: (message: { conversationId: string; text: string }) => { text: string } | null | void = (message) => ({ text: `about ${message.text}` })) =>
      composerHarness(composerManifest, { mentions, promptContext }).run(method, params)
    expect(await run('mention', { source: 'issues', action: 'search', query: 'login', conversationId: 'c1', context: callContext })).toEqual({ type: 'result', id: 'call', result: { items: [{ id: 'ABC-1', title: 'login c1 en' }] } })
    expect(await run('mention', { source: 'issues', action: 'resolve', item: 'ABC-1', context: callContext })).toEqual({ type: 'result', id: 'call', result: { title: 'ABC-1', text: 'Body of ABC-1', url: 'https://tracker.test/ABC-1' } })
    expect(await run('mention', { source: 'other', action: 'search', query: 'x', context: callContext })).toMatchObject({ type: 'error', error: { code: 'not-found' } })
    expect(await run('context', { conversationId: 'c1', text: 'fix ABC-1', context: callContext })).toEqual({ type: 'result', id: 'call', result: { text: 'about fix ABC-1' } })
    expect(await run('context', { conversationId: 'c1', text: 'fix ABC-1', context: callContext }, () => undefined)).toEqual({ type: 'result', id: 'call', result: null })
  })
})
