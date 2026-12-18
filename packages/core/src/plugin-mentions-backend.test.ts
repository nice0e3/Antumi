import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PluginManifest, PluginViewTarget } from '@antumi/protocol'
import { backendService, pluginFixture } from './plugin-fixtures'

const SOURCES = [{ id: 'issues', label: 'Issues' }]

describe('`@` sources through a real plugin process', () => {
  let root: string
  let backend: Awaited<ReturnType<typeof backendService>>
  // The plugin reads conversation c1 alone, and only with conversations:read.
  const targets = (manifest: PluginManifest, target: PluginViewTarget) => !manifest.access?.antumi.some((grant) => grant.scope === 'conversations:read') ? 'access-denied' : target.id === 'c1' ? null : 'not-found'
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'antumi-plugin-mentions-'))
    backend = await backendService(root, { targets })
  })
  afterEach(async () => { await backend.close(); await rm(root, { recursive: true, force: true }) })

  const install = async (id: string, behavior: Record<string, unknown> = {}) => {
    const from = path.join(root, `input-${id}`)
    await pluginFixture(from, { id, source: null, behavior: { features: ['mention'], ...behavior }, extra: { access: { antumi: [{ scope: 'conversations:read' }] }, contributes: { mentions: SOURCES } } })
    return backend.plugins.install({ kind: 'local', path: from })
  }
  const calls = async (id: string) => (await readFile(path.join(root, 'plugins', id, '1.0.0', 'calls.log'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> })

  it('lists the sources, searches one with the conversation and context, and resolves a pick', async () => {
    const info = await install('acme.tracker')
    expect(info.mentions).toEqual(SOURCES)
    await expect(backend.plugins.mention(info.id, { source: 'issues', action: 'search', query: 'login', conversationId: 'c1' }, 'en')).resolves.toEqual({ items: [{ id: 'abc-1', title: 'Found login' }] })
    await expect(backend.plugins.mention(info.id, { source: 'issues', action: 'resolve', item: 'ABC-1' })).resolves.toEqual({ title: 'ABC-1', text: 'Text of ABC-1', url: 'https://tracker.test/ABC-1' })
    const [search] = await calls(info.id)
    expect(search).toMatchObject({ method: 'mention', params: { source: 'issues', action: 'search', query: 'login', conversationId: 'c1', context: { locale: 'en', dataDir: expect.any(String) } } })
  })

  it('serves the host inside a search', async () => {
    const info = await install('acme.tracker', { hostCalls: [{ method: 'storage.set', params: { key: 'q', value: 1 } }, { method: 'storage.get', params: { key: 'q' } }] })
    const answer = await backend.plugins.mention(info.id, { source: 'issues', action: 'search', query: 'x' })
    expect('items' in answer && JSON.parse(answer.items[0]!.title)).toEqual([expect.objectContaining({ result: {} }), expect.objectContaining({ result: { value: 1 } })])
  })

  it('refuses an undeclared source, a conversation it cannot read, an answer of the wrong kind and an SDK without mentions', async () => {
    const info = await install('acme.tracker')
    await expect(backend.plugins.mention(info.id, { source: 'other', action: 'search', query: 'x' })).rejects.toMatchObject({ message: '插件没有声明这个引用来源' })
    await expect(backend.plugins.mention(info.id, { source: 'issues', action: 'search', query: 'x', conversationId: 'c2' })).rejects.toMatchObject({ message: '插件看不到这个会话' })
    const wrong = await install('acme.wrong', { mention: { title: 'x', text: 'y' } })
    await expect(backend.plugins.mention(wrong.id, { source: 'issues', action: 'search', query: 'x' })).rejects.toMatchObject({ message: '插件返回的引用内容与请求不符' })
    const old = await install('acme.old', { features: ['view'] })
    await expect(backend.plugins.mention(old.id, { source: 'issues', action: 'search', query: 'x' })).rejects.toMatchObject({ message: expect.stringContaining('不提供引用来源') })
    expect(await calls(old.id)).toEqual([])
  })

  it('runs two at a time, a newer search of a source replacing one still waiting', async () => {
    const info = await install('acme.tracker', { replyDelay: 400 })
    const search = (query: string) => backend.plugins.mention(info.id, { source: 'issues', action: 'search', query })
    const first = search('a')
    const second = backend.plugins.mention(info.id, { source: 'issues', action: 'resolve', item: 'X' })
    const waiting = search('ab')
    const newer = search('abc')
    await expect(waiting).rejects.toMatchObject({ message: '已被更新的请求取代' })
    await expect(Promise.all([first, second, newer])).resolves.toEqual([{ items: [{ id: 'abc-1', title: 'Found a' }] }, expect.objectContaining({ text: 'Text of X' }), { items: [{ id: 'abc-1', title: 'Found abc' }] }])
    // The first two run together, in either order; the waiting one gave way.
    const asked = (await calls(info.id)).map((call) => String(call.params.query ?? call.params.item))
    expect([...asked.slice(0, 2)].sort()).toEqual(['X', 'a'])
    expect(asked.slice(2)).toEqual(['abc'])
  })

  it('gives up within five seconds, waiting included', async () => {
    const info = await install('acme.slow', { replyDelay: 30_000 })
    const started = Date.now()
    await expect(backend.plugins.mention(info.id, { source: 'issues', action: 'search', query: 'x' })).rejects.toMatchObject({ message: '插件调用超时' })
    expect(Date.now() - started).toBeLessThan(6000)
  }, 10_000)
})
