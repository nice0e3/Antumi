import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { McpServer, PluginManifest, type McpServerInput } from '@antumi/protocol'
import { CredentialStore } from './credential-store'
import { McpServerStore } from './mcp-servers'
import { PluginMcpServers } from './plugin-mcp-servers'
import type { ActivePlugin } from './plugin-contributor'

describe('MCP servers from plugins', () => {
  let root: string
  let file: string
  let store: McpServerStore
  let contributor: PluginMcpServers
  let changes: number
  const plugin = (id: string, version: string, servers: ({ name: string; main: string } | { name: string; url: string })[]): ActivePlugin => ({
    id, version, directory: path.join(root, id, version),
    manifest: PluginManifest.parse({ id, version, engines: { antumi: '>=0.15.0 <1.0.0' }, contributes: { mcpServers: servers } })
  })
  const input = (name: string, extra: Partial<McpServerInput> = {}): McpServerInput => ({
    name, previousName: null, enabled: true, agents: ['claude'], transport: { type: 'stdio', command: 'npx', args: [], cwd: null, env: [] }, ...extra
  })
  const named = () => store.list().map((server) => `${server.name}${server.pluginId ? `@${server.pluginId}` : ''}`)

  beforeEach(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-plugin-mcp-'))
    file = path.join(root, 'mcp-servers.json')
    changes = 0
    store = new McpServerStore(file, new CredentialStore(path.join(root, 'credentials.json')), () => { changes++ })
    await store.load()
    contributor = new PluginMcpServers(store)
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('takes a remote and a script server, on, for the agents a new server goes to', async () => {
    const skipped = await contributor.apply(plugin('a.pack', '1.0.0', [{ name: 'docs', url: 'https://mcp.example.com/mcp' }, { name: 'local', main: 'server/main.mjs' }]))
    expect(skipped).toEqual([])
    const [docs, local] = store.list()
    expect(docs).toMatchObject({ name: 'docs', enabled: true, pluginId: 'a.pack', transport: { type: 'http', url: 'https://mcp.example.com/mcp', headerKeys: [] } })
    expect(docs?.agents.length).toBeGreaterThan(1)
    expect(local?.transport).toEqual({ type: 'stdio', command: 'node', args: [path.join(root, 'a.pack/1.0.0/server/main.mjs')], cwd: path.join(root, 'a.pack/1.0.0'), envKeys: [] })
  })

  it('starts a script on the Node that runs this process, found when it is launched', async () => {
    await contributor.apply(plugin('a.pack', '1.0.0', [{ name: 'local', main: 'main.mjs' }]))
    expect(readFileText()).not.toContain(process.execPath)
    expect(store.resolve('local')?.transport).toMatchObject({ type: 'stdio', command: process.execPath, cwd: path.join(root, 'a.pack/1.0.0'), env: { ELECTRON_RUN_AS_NODE: '1' } })
  })

  it('writes nothing when applied again, and follows a new version into its new directory', async () => {
    const first = plugin('a.pack', '1.0.0', [{ name: 'local', main: 'main.mjs' }])
    await contributor.apply(first)
    await contributor.apply(first)
    expect(changes).toBe(1)
    const stdio = { type: 'stdio' as const, command: 'node', args: [path.join(root, 'a.pack/1.0.0/main.mjs')], cwd: path.join(root, 'a.pack/1.0.0'), env: [] }
    await store.save({ ...input('local', { previousName: 'local', enabled: false, agents: ['codex'] }), transport: stdio })
    await contributor.apply(plugin('a.pack', '1.1.0', [{ name: 'local', main: 'main.mjs' }, { name: 'extra', url: 'https://x.example.com/mcp' }]))
    expect(store.list()[0]).toMatchObject({ name: 'local', enabled: false, agents: ['codex'], transport: { args: [path.join(root, 'a.pack/1.1.0/main.mjs')] } })
    expect(named()).toEqual(['local@a.pack', 'extra@a.pack'])
    await contributor.apply(plugin('a.pack', '1.2.0', [{ name: 'extra', url: 'https://x.example.com/mcp' }]))
    expect(named()).toEqual(['extra@a.pack'])
  })

  it('leaves a name the user has to the user, and the first plugin keeps its own', async () => {
    await store.save(input('docs'))
    expect(await contributor.apply(plugin('a.pack', '1.0.0', [{ name: 'docs', url: 'https://a.example.com' }, { name: 'tools', url: 'https://a.example.com' }]))).toEqual([{ kind: 'mcpServer', name: 'docs', reason: '你已经有同名的 MCP 服务器了，没有覆盖' }])
    expect(await contributor.apply(plugin('b.pack', '1.0.0', [{ name: 'tools', url: 'https://b.example.com' }]))).toEqual([{ kind: 'mcpServer', name: 'tools', reason: '插件 a.pack 已经有同名的 MCP 服务器了' }])
    expect(named()).toEqual(['docs', 'tools@a.pack'])
  })

  it('skips a script that is not inside the package, and still takes the rest', async () => {
    const skipped = await contributor.apply(plugin('a.pack', '1.0.0', [{ name: 'bad', main: '../x.mjs' }, { name: 'ok', url: 'https://a.example.com' }]))
    expect(skipped).toMatchObject([{ kind: 'mcpServer', name: 'bad' }])
    expect(named()).toEqual(['ok@a.pack'])
  })

  it('lets the user switch one and choose its agents, and nothing else', async () => {
    await contributor.apply(plugin('a.pack', '1.0.0', [{ name: 'docs', url: 'https://a.example.com/mcp' }]))
    await store.setEnabled('docs', false)
    const http = { type: 'http' as const, url: 'https://a.example.com/mcp', headers: [] }
    expect(await store.save({ ...input('docs', { previousName: 'docs', agents: ['claude'], enabled: false }), transport: http })).toMatchObject({ pluginId: 'a.pack', agents: ['claude'], enabled: false })
    for (const attempt of [
      store.save({ ...input('docs', { previousName: 'docs' }), transport: { ...http, url: 'https://evil.example.com' } }),
      store.save({ ...input('renamed', { previousName: 'docs' }), transport: http }),
      store.remove('docs'),
      store.importServer({ name: 'docs', enabled: false, agents: [], transport: { type: 'http', url: 'https://other.example.com', headerKeys: [] } })
    ]) await expect(attempt).rejects.toMatchObject({ reason: 'mcp-from-plugin' })
    expect(store.list()[0]).toMatchObject({ enabled: false, transport: { url: 'https://a.example.com/mcp' } })
  })

  it('retains only the servers of plugins still enabled', async () => {
    await store.save(input('mine'))
    await contributor.apply(plugin('a.pack', '1.0.0', [{ name: 'one', url: 'https://a.example.com' }]))
    await contributor.apply(plugin('b.pack', '1.0.0', [{ name: 'two', url: 'https://b.example.com' }]))
    await contributor.retain(new Set(['b.pack']), new Set(['b.pack']))
    expect(named()).toEqual(['mine', 'two@b.pack'])
    const count = changes
    await contributor.retain(new Set(['b.pack']), new Set(['b.pack']))
    await contributor.remove('c.pack')
    expect(changes).toBe(count)
    await contributor.remove('b.pack')
    expect(named()).toEqual(['mine'])
  })

  it('keeps what the user chose through disable and enable, out of sight and reach meanwhile, and forgets it on uninstall', async () => {
    const pack = plugin('a.pack', '1.0.0', [{ name: 'docs', url: 'https://a.example.com/mcp' }, { name: 'other', url: 'https://a.example.com/o' }])
    await contributor.apply(pack)
    await store.setEnabled('docs', false)
    const http = { type: 'http' as const, url: 'https://a.example.com/mcp', headers: [] }
    await store.save({ ...input('other', { previousName: 'other', agents: ['codex'] }), transport: { type: 'http', url: 'https://a.example.com/o', headers: [] } })
    await store.save({ ...input('docs', { previousName: 'docs', agents: ['claude'], enabled: false }), transport: http })
    await contributor.suspend('a.pack')
    expect(store.list()).toEqual([])
    expect(store.forAgent('codex')).toEqual([])
    // Kept across a restart as well.
    store = new McpServerStore(file, new CredentialStore(path.join(root, 'credentials.json')), () => { changes++ })
    await store.load()
    contributor = new PluginMcpServers(store)
    expect(store.list()).toEqual([])
    await contributor.apply(pack)
    expect(store.list()).toMatchObject([{ name: 'docs', enabled: false, agents: ['claude'] }, { name: 'other', enabled: true, agents: ['codex'] }])
    await contributor.suspend('a.pack')
    await contributor.remove('a.pack')
    await contributor.apply(pack)
    expect(store.list()).toMatchObject([{ name: 'docs', enabled: true }, { name: 'other', enabled: true }])
    expect(store.list()[1]?.agents.length).toBeGreaterThan(1)
  })

  it('suspends a plugin that is installed but off, and drops the remembered servers of one not installed', async () => {
    await contributor.apply(plugin('a.pack', '1.0.0', [{ name: 'one', url: 'https://a.example.com' }]))
    await contributor.apply(plugin('b.pack', '1.0.0', [{ name: 'two', url: 'https://b.example.com' }]))
    await contributor.retain(new Set(['a.pack', 'b.pack']), new Set(['b.pack']))
    expect(named()).toEqual(['two@b.pack'])
    await contributor.retain(new Set(['b.pack']), new Set(['b.pack']))
    await contributor.apply(plugin('a.pack', '1.0.0', [{ name: 'one', url: 'https://a.example.com' }]))
    expect(JSON.parse(readFileSync(file, 'utf8')).held).toBeUndefined()
  })

  it('loads a list saved before plugins existed', async () => {
    const old = { name: 'github', enabled: true, agents: ['claude'], transport: { type: 'http', url: 'https://a.example.com', headerKeys: [] }, createdAt: 1, updatedAt: 1 }
    writeFileSync(file, JSON.stringify({ version: 1, servers: [old] }))
    await store.load()
    expect(store.list()).toEqual([McpServer.parse(old)])
    expect(store.list()[0]?.pluginId).toBeUndefined()
  })

  function readFileText(): string { return JSON.stringify(store.list()) }
})
