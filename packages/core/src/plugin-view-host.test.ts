import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PLUGIN_BADGES_READ, PLUGIN_CHAT_CARDS_READ, PLUGIN_VIEWS_READ, PluginManifest, type ChatItem, type Conversation, type PluginBadgesChange, type PluginViewChanged } from '@antumi/protocol'
import { PluginBadges, pluginBadgeMethods } from './plugin-badges'
import { chatItemsFor, pluginCardMethods } from './plugin-chat-cards'
import { PluginHost } from './plugin-host'
import { PluginRateLimits, PLUGIN_RATE_LIMITS } from './plugin-rate-limits'
import { pluginRefreshMethods } from './plugin-view-refresh'
import { Rejection } from './rejection'

const manifest = (scopes: string[], id = 'acme.ci') => PluginManifest.parse({
  id, version: '1.0.0', engines: { antumi: '>=0.1.0' }, entry: { runtime: 'node', main: 'main.mjs' },
  contributes: { sources: [], pages: [], views: [{ id: 'ci', slot: 'panel', title: 'CI', render: 'declarative' }], commands: [{ id: 'fix-ci', title: 'Fix' }] },
  access: { antumi: scopes.map((scope) => ({ scope })) }
})
// One call of the plugin's backend: its host calls share the signal.
const call = (scopes: string[], id?: string) => ({ manifest: manifest(scopes, id), signal: new AbortController().signal })
const conversation = (id: string, fields: Partial<Conversation> = {}): Conversation => ({ id, title: 'C', titleLocked: false, agent: 'claude', workspacePath: '/w', projectPaths: [], managedWorkspace: true, sessionId: null, createdAt: 1, updatedAt: 1, ...fields })
const conversations: Record<string, Conversation> = {
  c1: conversation('c1'),
  locked: conversation('locked', { channel: { channelId: 'ch', platform: 'slack', asker: 'U1', place: 'C1' } }),
  task: conversation('task', { taskId: 't1' }),
  member: conversation('member', { squadRunId: '00000000-0000-4000-8000-000000000002' })
}
const lookup = (id: string): Conversation => {
  const found = conversations[id]
  if (!found) throw new Rejection('conversation-not-found')
  return found
}
const tasks: Record<string, { id: string }> = { t1: { id: 't1' } }

describe('ui.refresh', () => {
  const client = (reads: string[], mobile?: object) => ({ reads: new Set(reads), ...(mobile ? { mobile } : {}), notify: vi.fn((_name: 'plugins.viewChanged', _params: PluginViewChanged) => {}) })

  it('tells only clients reading views, once per view and target in a call, thirty an hour', async () => {
    const reader = client([PLUGIN_VIEWS_READ])
    const older = client([])
    const phone = client([PLUGIN_VIEWS_READ], { deviceId: 'd' })
    const host = new PluginHost()
    host.register(pluginRefreshMethods({ clients: () => [reader, older, phone], limits: new PluginRateLimits() }))
    const burst = call([])
    const target = { kind: 'task', id: 't1' }
    for (let index = 0; index < 5; index++) expect(await host.call(burst, 'ui.refresh', { view: 'ci', target })).toEqual({ result: {} })
    await host.call(burst, 'ui.refresh', { view: 'ci' })
    expect(reader.notify.mock.calls).toEqual([['plugins.viewChanged', { plugin: 'acme.ci', view: 'ci', target }], ['plugins.viewChanged', { plugin: 'acme.ci', view: 'ci' }]])
    expect(older.notify).not.toHaveBeenCalled()
    expect(phone.notify).not.toHaveBeenCalled()
    expect(await host.call(burst, 'ui.refresh', { view: 'other' })).toMatchObject({ error: { code: 'invalid-params' } })
    // A call of its own each time: 28 more fit in the hour.
    for (let index = 0; index < 28; index++) expect(await host.call(call([]), 'ui.refresh', { view: 'ci' })).toEqual({ result: {} })
    expect(await host.call(call([]), 'ui.refresh', { view: 'ci' })).toMatchObject({ error: { code: 'rate-limited' } })
    expect(reader.notify).toHaveBeenCalledTimes(30)
  })
})

describe('badges', () => {
  let root: string
  let changes: PluginBadgesChange[]
  let now: number
  let opened: PluginBadges[]
  const open = async (cap?: number) => {
    const badges = new PluginBadges(path.join(root, 'plugin-badges.json'), (change) => changes.push(change), () => ++now, cap)
    opened.push(badges)
    await badges.load()
    return badges
  }
  beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'antumi-plugin-badges-')); changes = []; now = 0; opened = [] })
  afterEach(async () => {
    await Promise.all(opened.map((badges) => badges.close()))
    await rm(root, { recursive: true, force: true })
  })

  it('keeps one badge per plugin and target, on what the plugin can read, and says only what changed', async () => {
    const badges = await open()
    const host = new PluginHost()
    host.register(pluginBadgeMethods({ task: (id) => tasks[id] ?? null, conversation: lookup, badges, limits: new PluginRateLimits() }))
    const reader = call(['tasks:read', 'conversations:read'])
    expect(await host.call(reader, 'ui.setBadge', { target: { kind: 'task', id: 't1' }, text: 'CI 通过', tone: 'success' })).toEqual({ result: {} })
    expect(await host.call(reader, 'ui.setBadge', { target: { kind: 'task', id: 't1' }, text: 'CI 失败', tone: 'danger' })).toEqual({ result: {} })
    expect(await host.call(call(['tasks:read'], 'acme.other'), 'ui.setBadge', { target: { kind: 'task', id: 't1' }, text: 'Other', tone: 'neutral' })).toEqual({ result: {} })
    expect(badges.list().map((badge) => [badge.plugin, badge.text])).toEqual([['acme.ci', 'CI 失败'], ['acme.other', 'Other']])
    expect(changes[1]).toEqual({ set: [{ plugin: 'acme.ci', target: { kind: 'task', id: 't1' }, text: 'CI 失败', tone: 'danger', at: 2 }], cleared: [] })

    expect(await host.call(call(['conversations:read']), 'ui.setBadge', { target: { kind: 'task', id: 't1' }, text: 'x', tone: 'neutral' })).toMatchObject({ error: { code: 'access-denied' } })
    expect(await host.call(reader, 'ui.setBadge', { target: { kind: 'task', id: 'gone' }, text: 'x', tone: 'neutral' })).toMatchObject({ error: { code: 'not-found' } })
    expect(await host.call(reader, 'ui.setBadge', { target: { kind: 'conversation', id: 'locked' }, text: 'x', tone: 'neutral' })).toMatchObject({ error: { code: 'not-found' } })
    // Nor a team member, which conversations.list leaves out.
    expect(await host.call(reader, 'ui.setBadge', { target: { kind: 'conversation', id: 'member' }, text: 'x', tone: 'neutral' })).toMatchObject({ error: { code: 'not-found' } })
    expect(await host.call(reader, 'ui.setBadge', { target: { kind: 'conversation', id: 'c1' }, text: 'x'.repeat(25), tone: 'neutral' })).toMatchObject({ error: { code: 'invalid-params' } })

    expect(await host.call(reader, 'ui.clearBadge', { target: { kind: 'task', id: 't1' } })).toEqual({ result: { cleared: true } })
    expect(await host.call(reader, 'ui.clearBadge', { target: { kind: 'task', id: 't1' } })).toEqual({ result: { cleared: false } })
    expect(changes.at(-1)).toEqual({ set: [], cleared: [{ plugin: 'acme.ci', target: { kind: 'task', id: 't1' } }] })
    // Each set tells every desktop and rewrites the file: held to an hourly limit, clearing free.
    const limited = new PluginHost()
    limited.register(pluginBadgeMethods({ task: (id) => tasks[id] ?? null, conversation: lookup, badges, limits: new PluginRateLimits(Date.now, { ...PLUGIN_RATE_LIMITS, badge: 1 }) }))
    expect(await limited.call(reader, 'ui.setBadge', { target: { kind: 'task', id: 't1' }, text: 'a', tone: 'neutral' })).toEqual({ result: {} })
    expect(await limited.call(reader, 'ui.setBadge', { target: { kind: 'task', id: 't1' }, text: 'b', tone: 'neutral' })).toMatchObject({ error: { code: 'rate-limited' } })
    expect(await limited.call(reader, 'ui.clearBadge', { target: { kind: 'task', id: 't1' } })).toEqual({ result: { cleared: true } })
    expect(badges.list().map((badge) => badge.plugin)).toEqual(['acme.other'])
  })

  it('keeps them across a restart', async () => {
    const badges = await open()
    badges.set('acme.ci', { kind: 'conversation', id: 'c1' }, 'Waiting', 'warning')
    badges.set('acme.ci', { kind: 'task', id: 't1' }, 'Done', 'success')
    await badges.close()
    expect(JSON.parse(await readFile(path.join(root, 'plugin-badges.json'), 'utf8'))).toMatchObject({ version: 1 })
    const again = await open()
    expect(again.list()).toEqual(badges.list())
    expect(changes).toHaveLength(2)
  })

  it('drops those of a plugin turned off or removed, and those of a deleted task or conversation', async () => {
    const badges = await open()
    badges.set('acme.ci', { kind: 'task', id: 't1' }, 'A', 'neutral')
    badges.set('acme.ci', { kind: 'conversation', id: 'c1' }, 'B', 'neutral')
    badges.set('acme.other', { kind: 'task', id: 't1' }, 'C', 'neutral')
    changes = []
    badges.retain(new Set(['acme.ci', 'acme.third']))
    expect(changes).toEqual([{ set: [], cleared: [{ plugin: 'acme.other', target: { kind: 'task', id: 't1' } }] }])
    badges.retain(new Set(['acme.ci']))
    expect(changes).toHaveLength(1)
    badges.forget({ kind: 'conversation', id: 'c1' })
    expect(changes.at(-1)).toEqual({ set: [], cleared: [{ plugin: 'acme.ci', target: { kind: 'conversation', id: 'c1' } }] })
    expect(badges.list().map((badge) => badge.text)).toEqual(['A'])
    await badges.close()
    expect((await open()).list().map((badge) => badge.text)).toEqual(['A'])
  })

  it('holds each plugin to its cap, dropping the badge set longest ago', async () => {
    const badges = await open(3)
    for (const id of ['a', 'b', 'c']) badges.set('acme.ci', { kind: 'task', id }, id, 'neutral')
    badges.set('acme.ci', { kind: 'task', id: 'a' }, 'a again', 'neutral')
    changes = []
    badges.set('acme.ci', { kind: 'task', id: 'd' }, 'd', 'neutral')
    expect(changes).toEqual([{ set: [expect.objectContaining({ text: 'd' })], cleared: [{ plugin: 'acme.ci', target: { kind: 'task', id: 'b' } }] }])
    expect(badges.list().map((badge) => badge.text)).toEqual(['c', 'a again', 'd'])
    badges.set('acme.other', { kind: 'task', id: 'x' }, 'x', 'neutral')
    expect(badges.list()).toHaveLength(4)
  })
})

describe('chat cards', () => {
  const card: ChatItem = { id: 'plugin-card:1', stageId: 's', revision: 1, at: 5, kind: 'pluginCard', plugin: 'acme.ci', view: { children: [{ type: 'stat', label: 'CI', value: 'passed' }] }, fallback: 'CI passed' }
  const reply: ChatItem = { id: 'a1', stageId: 's', revision: 1, at: 4, kind: 'assistant', text: 'hi', streaming: false }

  it('goes as it is to a client reading cards, and as an info notice of its fallback to any other', () => {
    expect(chatItemsFor({ reads: new Set([PLUGIN_CHAT_CARDS_READ]) }, [reply, card])).toEqual([reply, card])
    const notice = { id: 'plugin-card:1', stageId: 's', revision: 1, at: 5, kind: 'notice', level: 'info', text: 'CI passed' }
    expect(chatItemsFor({ reads: new Set() }, [reply, card])).toEqual([reply, notice])
    expect(chatItemsFor({}, [card])).toEqual([notice])
    expect(chatItemsFor({ reads: new Set([PLUGIN_CHAT_CARDS_READ]), mobile: { deviceId: 'd' } }, [card])).toEqual([notice])
    const plain = [reply]
    expect(chatItemsFor({}, plain)).toBe(plain)
  })

  it('is added where the plugin could send a message, counted as one, and refused without the scope', async () => {
    const added: { id: string; card: unknown }[] = []
    const host = new PluginHost()
    host.register(pluginCardMethods({
      chats: { get: lookup, addPluginCard: async (id, each) => { added.push({ id, card: each }); return `plugin-card:${added.length}` } },
      limits: new PluginRateLimits(Date.now, { message: 2, promptContext: 120, conversation: 10, task: 60, model: 60, notification: 10, routine: 10, refresh: 30, badge: 600, storage: 1200 })
    }))
    const view = { children: [{ type: 'actions', actions: [{ label: 'Fix', command: 'fix-ci' }] }] }
    const sender = call(['conversations:send'])
    expect(await host.call(call(['conversations:read']), 'chat.card', { conversationId: 'c1', view, fallback: 'CI failed' })).toMatchObject({ error: { code: 'access-denied' } })
    expect(await host.call(sender, 'chat.card', { conversationId: 'c1', view, fallback: 'CI failed' })).toEqual({ result: { ok: true, id: 'plugin-card:1' } })
    expect(added).toEqual([{ id: 'c1', card: { plugin: 'acme.ci', view, fallback: 'CI failed' } }])
    expect(await host.call(sender, 'chat.card', { conversationId: 'locked', view, fallback: 'x' })).toMatchObject({ error: { code: 'not-found' } })
    expect(await host.call(sender, 'chat.card', { conversationId: 'gone', view, fallback: 'x' })).toMatchObject({ error: { code: 'not-found' } })
    expect(await host.call(sender, 'chat.card', { conversationId: 'c1', view: { children: [{ type: 'actions', actions: [{ label: 'Go', command: 'go' }] }] }, fallback: 'x' })).toMatchObject({ error: { code: 'invalid-params', message: expect.stringContaining('go') } })
    expect(await host.call(sender, 'chat.card', { conversationId: 'c1', view: { children: Array.from({ length: 41 }, () => ({ type: 'stat', label: 'a', value: 'b' })) }, fallback: 'x' })).toMatchObject({ error: { code: 'invalid-params' } })
    // Refused without saying what the conversation is: the plugin may not read conversations.
    expect(await host.call(sender, 'chat.card', { conversationId: 'task', view, fallback: 'x' })).toMatchObject({ result: { ok: false, reason: 'conversation-unavailable' } })
    // The refused one above counted too: the hour's two are spent.
    expect(await host.call(sender, 'chat.card', { conversationId: 'c1', view, fallback: 'x' })).toMatchObject({ error: { code: 'rate-limited' } })
    expect(added).toHaveLength(1)
  })

  it('refuses a card with a form, saying why, and tells a conversation that has not started apart', async () => {
    const host = new PluginHost()
    host.register(pluginCardMethods({
      chats: { get: lookup, addPluginCard: async () => { throw new Rejection('conversation-not-started', '这个会话还没有开始，没有地方放卡片；等用户发出第一条消息、会话开始后再试') } },
      limits: new PluginRateLimits(Date.now, { message: 10, promptContext: 120, conversation: 10, task: 60, model: 60, notification: 10, routine: 10, refresh: 30, badge: 600, storage: 1200 })
    }))
    const sender = call(['conversations:send'])
    const form = { children: [{ type: 'form', fields: [{ key: 'a', type: 'text', label: 'A', required: false }], submit: { label: 'Go', command: 'fix-ci' } }] }
    expect(await host.call(sender, 'chat.card', { conversationId: 'c1', view: form, fallback: 'x' })).toMatchObject({ error: { code: 'invalid-params', message: expect.stringContaining('cannot hold a form') } })
    const nested = { children: [{ type: 'section', children: [form.children[0]] }] }
    expect(await host.call(sender, 'chat.card', { conversationId: 'c1', view: nested, fallback: 'x' })).toMatchObject({ error: { code: 'invalid-params' } })
    expect(await host.call(sender, 'chat.card', { conversationId: 'c1', view: { children: [{ type: 'actions', actions: [{ label: 'Fix', command: 'fix-ci', args: { job: 'test' } }] }] }, fallback: 'x' })).toMatchObject({
      result: { ok: false, reason: 'conversation-not-started', message: expect.stringContaining('还没有开始') }
    })
  })
})

describe('the reads clients name', () => {
  it('are distinct from each other and from notifications', () => {
    expect(new Set([PLUGIN_VIEWS_READ, PLUGIN_BADGES_READ, PLUGIN_CHAT_CARDS_READ]).size).toBe(3)
  })
})
