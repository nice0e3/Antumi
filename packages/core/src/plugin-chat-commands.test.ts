import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_CHAT_COMMANDS, PluginManifest, SavedChatCommand } from '@antumi/protocol'
import { ChatCommandStore } from './chat-commands'
import { PluginChatCommands } from './plugin-chat-commands'
import { TaskStore } from './task-store'
import type { ActivePlugin } from './plugin-contributor'

describe('slash commands from plugins', () => {
  let root: string
  let tasks: TaskStore
  let store: ChatCommandStore
  let contributor: PluginChatCommands
  let emitted: SavedChatCommand[][]
  const plugin = (id: string, version: string, commands: { name: string; description?: string; prompt?: string }[]): ActivePlugin => ({
    id, version, directory: root,
    manifest: PluginManifest.parse({
      id, version, engines: { antumi: '>=0.15.0 <1.0.0' },
      contributes: { chatCommands: commands.map((command) => ({ description: '', prompt: `Do ${command.name}`, ...command })) }
    })
  })
  const names = () => store.list().map((each) => `${each.name}${each.pluginId ? `@${each.pluginId}` : ''}`)

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-plugin-commands-'))
    const database = path.join(root, 'antumi.db')
    tasks = new TaskStore(database)
    emitted = []
    store = new ChatCommandStore(database, (list) => emitted.push(list))
    contributor = new PluginChatCommands(store)
  })
  afterEach(() => { store.close(); tasks.close(); rmSync(root, { recursive: true, force: true }) })

  it('takes the commands, marked as the plugin\'s, and drops them with the plugin', async () => {
    expect(await contributor.apply(plugin('a.pack', '1.0.0', [{ name: 'review' }, { name: 'ship' }]))).toEqual([])
    expect(names()).toEqual(['review@a.pack', 'ship@a.pack'])
    expect(emitted).toHaveLength(1)
    await contributor.remove('a.pack')
    expect(names()).toEqual([])
    expect(emitted).toHaveLength(2)
  })

  it('changes and writes nothing when applied again', async () => {
    const same = plugin('a.pack', '1.0.0', [{ name: 'review' }])
    await contributor.apply(same)
    const before = store.list()
    await contributor.apply(same)
    expect(emitted).toHaveLength(1)
    expect(store.list()).toEqual(before)
  })

  it('makes a new version exactly what it declares and keeps the pin on a name that remains', async () => {
    await contributor.apply(plugin('a.pack', '1.0.0', [{ name: 'review', prompt: 'old' }, { name: 'gone' }]))
    const review = store.list().find((each) => each.name === 'review')
    if (!review) throw new Error('review was not taken')
    store.pin(review.id, true)
    await contributor.apply(plugin('a.pack', '1.1.0', [{ name: 'review', prompt: 'new' }, { name: 'fresh' }]))
    expect(names()).toEqual(['review@a.pack', 'fresh@a.pack'])
    expect(store.list()[0]).toMatchObject({ id: review.id, prompt: 'new' })
    expect(store.list()[0]?.pinnedAt).not.toBeNull()
  })

  it('leaves a name the user already has to the user, and the first plugin keeps its own', async () => {
    store.save({ name: 'review', description: '', prompt: 'mine', projectPath: null })
    expect(await contributor.apply(plugin('a.pack', '1.0.0', [{ name: 'Review' }, { name: 'ship' }]))).toEqual([{ kind: 'chatCommand', name: 'Review', reason: '你已经有 /Review 了，没有覆盖' }])
    expect(await contributor.apply(plugin('b.pack', '1.0.0', [{ name: 'ship' }]))).toEqual([{ kind: 'chatCommand', name: 'ship', reason: '插件 a.pack 已经有 /ship 了' }])
    expect(names()).toEqual(['review', 'ship@a.pack'])
  })

  it('skips with a reason once the store is full', async () => {
    for (let index = 0; index < MAX_CHAT_COMMANDS; index++) store.save({ name: `c${index}`, description: '', prompt: 'x', projectPath: null })
    expect(await contributor.apply(plugin('a.pack', '1.0.0', [{ name: 'extra' }]))).toMatchObject([{ name: 'extra', reason: expect.stringContaining('已满') }])
  })

  it('cannot be edited or deleted by the user, but can be pinned', async () => {
    await contributor.apply(plugin('a.pack', '1.0.0', [{ name: 'review' }]))
    const id = store.list()[0]?.id ?? ''
    expect(() => store.save({ id, name: 'review', description: '', prompt: 'changed', projectPath: null })).toThrow(expect.objectContaining({ reason: 'chat_command_from_plugin' }))
    expect(() => store.delete(id)).toThrow(expect.objectContaining({ reason: 'chat_command_from_plugin' }))
    expect(store.pin(id, true).pinnedAt).not.toBeNull()
    expect(() => store.save({ name: 'REVIEW', description: '', prompt: 'x', projectPath: null })).toThrow(expect.objectContaining({ reason: 'chat_command_taken' }))
  })

  it('retains only the commands of plugins still enabled, and leaves the user\'s', async () => {
    store.save({ name: 'mine', description: '', prompt: 'x', projectPath: null })
    await contributor.apply(plugin('a.pack', '1.0.0', [{ name: 'one' }]))
    await contributor.apply(plugin('b.pack', '1.0.0', [{ name: 'two' }]))
    await contributor.retain(new Set(['b.pack']), new Set(['b.pack']))
    expect(names()).toEqual(['mine', 'two@b.pack'])
    const count = emitted.length
    await contributor.retain(new Set(['b.pack']), new Set(['b.pack']))
    expect(emitted).toHaveLength(count)
  })

  it('keeps a pin through disable and enable, and forgets it on uninstall', async () => {
    const pack = plugin('a.pack', '1.0.0', [{ name: 'review' }, { name: 'ship' }])
    await contributor.apply(pack)
    const review = store.list().find((each) => each.name === 'review')
    if (!review) throw new Error('review was not taken')
    store.pin(review.id, true)
    await contributor.suspend('a.pack')
    expect(names()).toEqual([])
    await contributor.apply(pack)
    expect(store.list().map((each) => [each.name, each.pinnedAt != null])).toEqual([['review', true], ['ship', false]])
    await contributor.suspend('a.pack')
    await contributor.remove('a.pack')
    await contributor.apply(pack)
    expect(store.list().map((each) => each.pinnedAt)).toEqual([null, null])
  })

  it('suspends the commands of a plugin installed but off, and forgets those of one not installed', async () => {
    await contributor.apply(plugin('a.pack', '1.0.0', [{ name: 'one' }]))
    await contributor.apply(plugin('b.pack', '1.0.0', [{ name: 'two' }]))
    const two = store.list().find((each) => each.name === 'two')
    if (!two) throw new Error('two was not taken')
    store.pin(two.id, true)
    await contributor.retain(new Set(['b.pack']), new Set())
    expect(names()).toEqual([])
    await contributor.apply(plugin('b.pack', '1.0.0', [{ name: 'two' }]))
    expect(store.list()[0]?.pinnedAt).not.toBeNull()
  })

  it('reads a command saved before plugins existed as the user\'s own', () => {
    store.save({ name: 'old', description: '', prompt: 'x', projectPath: null })
    expect(store.list()[0]?.pluginId ?? null).toBeNull()
  })
})

describe('slash commands that run a plugin command', () => {
  let root: string
  let tasks: TaskStore
  let store: ChatCommandStore
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-plugin-run-'))
    const database = path.join(root, 'antumi.db')
    tasks = new TaskStore(database)
    store = new ChatCommandStore(database, () => {})
  })
  afterEach(() => { store.close(); tasks.close(); rmSync(root, { recursive: true, force: true }) })
  const manifest = (chatCommands: unknown[]) => PluginManifest.safeParse({ id: 'a.run', version: '1.0.0', engines: { antumi: '>=0.15.0 <1.0.0' }, entry: { runtime: 'node', main: 'main.mjs' }, contributes: { commands: [{ id: 'go', title: 'Go' }], chatCommands } })

  it('reads either a prompt or a declared command to run, and refuses an undeclared one', () => {
    expect(manifest([{ name: 'go', description: 'Go now', run: 'go' }, { name: 'ask', description: '', prompt: 'Ask' }]).success).toBe(true)
    expect(manifest([{ name: 'go', description: 'Go now', run: 'missing' }]).success).toBe(false)
    expect(manifest([{ name: 'go', description: 'Go now' }]).success).toBe(false)
  })

  it('saves the run beside a prompt an older client would insert, and changes it with the plugin', () => {
    store.applyPlugin('a.run', [{ name: 'go', description: 'Go now', run: 'go' }, { name: 'bare', description: '', run: 'go' }])
    const [go, bare] = store.list()
    expect(go).toMatchObject({ name: 'go', run: 'go', prompt: 'Go now', pluginId: 'a.run' })
    expect(bare).toMatchObject({ prompt: '/bare', run: 'go' })
    // A client from before run keeps only what it knows, and still has a prompt to insert.
    const old = SavedChatCommand.omit({ run: true }).parse(go)
    expect(old.prompt).toBe('Go now')
    expect('run' in old).toBe(false)
    store.applyPlugin('a.run', [{ name: 'go', description: 'Go now', prompt: 'Do it' }])
    expect(store.list()).toHaveLength(1)
    expect(store.list()[0]).toMatchObject({ prompt: 'Do it' })
    expect(store.list()[0]?.run).toBeUndefined()
  })

  it('loads a record saved before run existed without one', () => {
    const own = store.save({ name: 'mine', description: '', prompt: 'x', projectPath: null })
    expect(own.run).toBeUndefined()
    expect(SavedChatCommand.safeParse({ id: own.id, name: 'mine', description: '', prompt: 'x', projectPath: null, createdAt: 1 }).success).toBe(true)
  })
})
