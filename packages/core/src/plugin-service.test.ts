import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as privateFiles from '@antumi/protocol/node'
import { AttachmentStore } from './attachment-store'
import { CredentialStore } from './credential-store'
import { LoginFlows } from './source-login-flow'
import { SourceConfigStore } from './source-config'
import { SourceService } from './source-service'
import { PluginService, type PluginServiceOptions } from './plugin-service'
import app from '../../../package.json' with { type: 'json' }
import { packFixture, pluginFixture, pluginZip } from './plugin-fixtures'
import { PluginProcess } from './plugin-process'
import { extractPlugin } from './plugin-package'
import type { PluginContributor } from './plugin-contributor'
import { ChatCommandStore } from './chat-commands'
import { McpServerStore } from './mcp-servers'
import { PluginChatCommands } from './plugin-chat-commands'
import { PluginMcpServers } from './plugin-mcp-servers'
import { TaskStore } from './task-store'
import { createHash } from 'node:crypto'
import { PetManifest, PLUGIN_MARKET_INDEX_URL, PluginAccess } from '@antumi/protocol'
import clayManifest from '../../desktop/src/renderer/src/assets/pets/clay-manifest.json'
import { PetLibrary } from './pet-library'
import { PluginPets } from './plugin-pets'
import { PluginSkills } from './plugin-skills'
import { SkillsLibrary } from './skills-library'

// The installation paths here are those of the snapshot's unpinned entries (installed as the old
// recommended list did, latest release by tag prefix), held fixed so refreshing the real snapshot
// with scanned releases does not change what these tests exercise. Pinned installs have their own.
vi.mock('./plugins-market-snapshot.json', async () => ({ default: (await import('./fixtures/market-snapshot-unpinned.json', { with: { type: 'json' } })).default }))

describe('plugin installation and activation', () => {
  let root: string
  let config: SourceConfigStore
  let credentials: CredentialStore
  let sources: SourceService
  let plugins: PluginService
  const none = { antumi: [], network: [], files: [], processes: [] }
  const createService = (version = '0.15.11', options: PluginServiceOptions = {}) => new PluginService(path.join(root, 'plugins'), version, sources, config, [], undefined, undefined, options)

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'antumi-plugin-service-'))
    config = new SourceConfigStore(path.join(root, 'sources.json'))
    await config.load()
    credentials = new CredentialStore(path.join(root, 'credentials.json'))
    await credentials.load()
    sources = new SourceService([], config, credentials, new LoginFlows(), {
      importedKeys: () => new Set(), importTask: () => { throw new Error('unused') }, get: () => { throw new Error('unused') }, setSnapshot: () => { throw new Error('unused') }
    }, { dismissedIssues: () => new Set(), dismissIssue: () => {}, restoreIssue: () => {} }, new AttachmentStore(root), { inboxChanged: () => {}, listChanged: () => {} })
    plugins = createService()
    await plugins.load()
  })
  afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); sources.stop(); await plugins.close(); await rm(root, { recursive: true, force: true }) })

  const install = async (version: string, behavior: Record<string, unknown> = {}) => {
    const from = path.join(root, `input-${version}`)
    await pluginFixture(from, { version, behavior })
    return plugins.install({ kind: 'local', path: from })
  }

  const installPage = async (behavior: Record<string, unknown> = {}) => {
    const from = path.join(root, 'page-input')
    await pluginFixture(from, { source: null, pages: [{ id: 'demo', label: 'Demo', entry: 'page/index.html' }], behavior })
    await mkdir(path.join(from, 'page/assets'))
    await writeFile(path.join(from, 'page/assets/main.js'), 'console.log("page")')
    return plugins.install({ kind: 'local', path: from })
  }

  it('installs pages alone, serves their directory and answers calls, then refuses disabled pages', async () => {
    const info = await installPage()
    expect(info).toMatchObject({ sources: [], pages: [{ id: 'demo' }], problem: null })
    expect(sources.list()).toEqual([])
    const files = await plugins.pageFiles(info.id, 'demo')
    expect(files.entry).toBe('index.html')
    expect(files.files.map((file) => file.path).sort()).toEqual(['assets/main.js', 'index.html'])
    expect(Buffer.from(files.files.find((file) => file.path === 'index.html')!.base64, 'base64').toString()).toBe('<html>Demo</html>')
    await expect(plugins.pageCall(info.id, 'demo', 'echo', { ok: true })).resolves.toEqual({ result: { ok: true } })
    await expect(plugins.pageCall(info.id, 'absent', 'echo', null)).rejects.toThrow('未声明')
    await plugins.setEnabled(info.id, false)
    await expect(plugins.pageFiles(info.id, 'demo')).rejects.toThrow('停用')
    await expect(plugins.pageCall(info.id, 'demo', 'echo', null)).rejects.toThrow('停用')
    await plugins.setEnabled(info.id, true)
    await expect(plugins.pageCall(info.id, 'demo', 'echo', null)).resolves.toEqual({ result: null })
  })

  it('bounds concurrent calls without blocking on installs and preserves backend failures', async () => {
    const info = await installPage({ delay: 300, pageError: 'Readable backend failure' })
    const calls = Array.from({ length: 4 }, () => plugins.pageCall(info.id, 'demo', 'echo', null).catch((error: unknown) => error))
    await expect(plugins.pageCall(info.id, 'demo', 'echo', null)).rejects.toThrow('4')
    expect((await Promise.all(calls)).every((error) => error instanceof Error && error.message === 'Readable backend failure')).toBe(true)
    await expect(plugins.pageCall(info.id, 'demo', 'echo', '界'.repeat(1_100_000))).rejects.toThrow('3 MiB')
    const circular: { self?: unknown } = {}; circular.self = circular
    await expect(plugins.pageCall(info.id, 'demo', 'echo', circular)).rejects.toThrow()
    let release: (response: Response) => void = () => {}
    const download = vi.fn(() => new Promise<Response>((resolve) => { release = resolve }))
    vi.stubGlobal('fetch', download)
    const install = plugins.install({ kind: 'github', repository: 'example/stalled' }).catch(() => {})
    await vi.waitFor(() => expect(download).toHaveBeenCalled())
    await expect(plugins.pageCall(info.id, 'demo', 'echo', null)).rejects.toThrow('Readable backend failure')
    release(new Response('', { status: 404 }))
    await install
  })

  it('bounds page files and rejects paths escaping the installed directory', async () => {
    const info = await installPage()
    const folder = path.join(root, 'plugins', info.id, info.version, 'page')
    await writeFile(path.join(folder, 'large.png'), Buffer.alloc(8 * 1024 * 1024))
    await expect(plugins.pageFiles(info.id, 'demo')).rejects.toThrow('8 MiB')
    await rm(path.join(folder, 'large.png'))
    for (let i = 0; i < 255; i++) await writeFile(path.join(folder, `${i}.js`), '')
    await expect(plugins.pageFiles(info.id, 'demo')).rejects.toThrow('256')
    for (let i = 0; i < 255; i++) await rm(path.join(folder, `${i}.js`))
    await symlink(path.join(root, 'page-input'), path.join(folder, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    await expect(plugins.pageFiles(info.id, 'demo')).rejects.toThrow()
  })

  it('skips malformed saved manifests and keeps missing files listed with a problem', async () => {
    const info = await installPage()
    await plugins.close()
    const pointer = path.join(root, 'plugins/active.json')
    const saved = JSON.parse(await readFile(pointer, 'utf8'))
    saved.plugins.unshift({ manifest: { id: 'bad.plugin' } })
    await writeFile(pointer, JSON.stringify(saved))
    await rm(path.join(root, 'plugins', info.id, info.version, 'main.mjs'))
    plugins = createService()
    await expect(plugins.load()).resolves.toBeUndefined()
    expect(plugins.list()).toHaveLength(1)
    expect(plugins.list()[0]?.problem).toBeTruthy()
    await expect(plugins.pageFiles(info.id, 'demo')).rejects.toThrow()
    // A record this version cannot read is another version's, and stays in the file when it is rewritten.
    await plugins.setEnabled(info.id, false)
    const rewritten = JSON.parse(await readFile(pointer, 'utf8'))
    expect(rewritten.plugins).toHaveLength(2)
    expect(rewritten.plugins).toContainEqual({ manifest: { id: 'bad.plugin' } })
  })

  it('loads an installed plugin after upgrading from a stable host to a beta, preserving settings', async () => {
    await install('1.0.0')
    await config.save({ provider: 'demo', instance: 'default', enabled: true, settings: { query: 'mine' } })
    await plugins.close()
    plugins = createService('0.19.6-beta.2')
    await plugins.load()
    expect(plugins.list()[0]).toMatchObject({ id: 'demo.source', enabled: true, problem: null })
    expect(sources.list()[0]?.instances[0]?.settings.query).toBe('mine')
    await plugins.setEnabled('demo.source', true)
    expect(plugins.list()[0]?.problem).toBeNull()
  })

  const release = async (id: string, source: string, version = '1.0.0', extra?: Record<string, unknown>) => {
    const directory = path.join(root, `release-${id}-${version}`)
    await pluginFixture(directory, { id, source, version, extra })
    const files: Record<string, string> = {}
    for (const name of ['main.mjs', 'manifest.json', 'behavior.json']) files[name] = await readFile(path.join(directory, name), 'utf8')
    const archive = pluginZip(files)
    const repository = 'flyhero/antumi-plugins'
    const url = `https://github.com/${repository}/releases/download/${source}-v${version}/plugin.zip`
    const fetch = vi.fn(async (input: string) => {
      if (input === PLUGIN_MARKET_INDEX_URL) return new Response(JSON.stringify({ version: 1, plugins: [], flagged: [] }))
      if (input === `https://api.github.com/repos/${repository}/releases?per_page=100&page=1`) return new Response(JSON.stringify([{ tag_name: `${source}-v${version}`, assets: [{ name: 'plugin.zip', browser_download_url: url }] }]))
      if (input === url) return new Response(new Uint8Array(archive))
      throw new Error(`Unexpected download: ${input}`)
    })
    vi.stubGlobal('fetch', fetch)
    return fetch
  }

  it('lists seven GitHub recommendations and makes no downloads or installations at startup', async () => {
    const fetch = vi.fn(() => { throw new Error('No startup downloads') })
    vi.stubGlobal('fetch', fetch)
    await plugins.close()
    plugins = createService(app.version)
    await plugins.load()
    expect((await plugins.recommended()).map((entry) => ({ repository: entry.repository, tagPrefix: entry.tagPrefix }))).toEqual(
      ['github', 'jira', 'linear', 'zentao', 'meegle', 'tapd', 'gitlab', 'cnb'].map((slug) => ({ repository: 'flyhero/antumi-plugins', tagPrefix: `${slug}-v` }))
    )
    expect(plugins.list()).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
    expect(JSON.stringify(await plugins.recommended())).not.toMatch(/directory|autoInstall|bundled/)
  })

  it.each(['github', 'jira', 'linear', 'zentao'])('downloads a recommended %s plugin only on installation', async (source) => {
    const fetch = await release(`antumi.${source}`, source)
    expect(fetch).not.toHaveBeenCalled()
    const result = await plugins.installRecommended(`antumi.${source}`)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(result).toMatchObject({ id: `antumi.${source}`, enabled: true, problem: null, origin: { kind: 'github', repository: 'flyhero/antumi-plugins', tagPrefix: `${source}-v` } })
    await plugins.installRecommended(`antumi.${source}`)
    expect(fetch).toHaveBeenCalledTimes(2)
    await expect(plugins.installRecommended('other.plugin')).rejects.toThrow('推荐列表')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('keeps an existing bundled GitHub installation working and updates it from the monorepo', async () => {
    const installedPath = path.join(root, 'plugins/antumi.github/1.0.0')
    const manifest = await pluginFixture(installedPath, { id: 'antumi.github', source: 'github' })
    const saved = { version: 1, plugins: [{ manifest, enabled: true, versions: ['1.0.0'], origin: { kind: 'bundled' } }], owners: { jira: 'builtin', github: 'antumi.github' } }
    await writeFile(path.join(root, 'plugins/active.json'), JSON.stringify(saved))
    await config.save({ provider: 'github', instance: 'default', enabled: false, settings: { query: 'org:acme is:issue' } })
    const record = { kind: 'token', payload: { token: 'existing-token' }, account: 'ann', updatedAt: 1 }
    await credentials.set('github', 'default', record)
    const beforeConfig = await readFile(path.join(root, 'sources.json'), 'utf8')
    const beforeCredentials = await readFile(path.join(root, 'credentials.json'), 'utf8')
    const fetch = await release('antumi.github', 'github', '1.0.1')
    await plugins.close()
    plugins = createService(app.version)
    await plugins.load()
    expect(plugins.list()[0]).toMatchObject({ id: 'antumi.github', enabled: true, problem: null, origin: { kind: 'bundled' } })
    expect(fetch).not.toHaveBeenCalled()
    const next = await plugins.update('antumi.github')
    expect(next).toMatchObject({ version: '1.0.1', origin: { kind: 'github', repository: 'flyhero/antumi-plugins', tagPrefix: 'github-v' } })
    expect(next.versions).toEqual(['1.0.1', '1.0.0'])
    expect(await readFile(path.join(root, 'sources.json'), 'utf8')).toBe(beforeConfig)
    expect(await readFile(path.join(root, 'credentials.json'), 'utf8')).toBe(beforeCredentials)
  })

  it('checks without activating a package and persists cached results across restarts', async () => {
    await release('antumi.github', 'github')
    await plugins.installRecommended('antumi.github')
    const fetch = await release('antumi.github', 'github', '1.1.0')
    const checking = plugins.checkUpdates()
    expect(plugins.checkUpdates()).toBe(checking)
    const result = await checking
    expect(result[0]).toMatchObject({ version: '1.0.0', versions: ['1.0.0'], update: { availability: 'available', latestVersion: '1.1.0', error: null } })
    expect(fetch).toHaveBeenCalledTimes(2)
    await plugins.close()
    plugins = createService()
    await plugins.load()
    await plugins.checkUpdates()
    expect(fetch).toHaveBeenCalledTimes(2)
    await plugins.checkUpdates(true)
    // The market's index, then the release feed: the index lists nothing, so the plugin stays on its feed.
    expect(fetch).toHaveBeenCalledTimes(5)
    expect((await plugins.update('antumi.github')).update).toBeUndefined()
    expect((await plugins.checkUpdates())[0]?.update?.availability).toBe('current')
  })

  it('does not start candidate code, ignores unrelated release tag versions and validates compatibility', async () => {
    await release('antumi.github', 'github')
    await plugins.installRecommended('antumi.github')
    const directory = path.join(root, 'candidate')
    const manifest = await pluginFixture(directory, { id: 'antumi.github', source: 'github', version: '1.1.0' })
    const url = 'https://github.com/flyhero/antumi-plugins/releases/download/github-v99.0.0/plugin.zip'
    const serve = (engines: { antumi: string }, id = manifest.id) => {
      const archive = pluginZip({ 'manifest.json': JSON.stringify({ ...manifest, id, engines }), 'main.mjs': 'throw new Error("must never execute candidate code")' })
      vi.stubGlobal('fetch', vi.fn(async (input: string) => input === url ? new Response(new Uint8Array(archive)) : new Response(JSON.stringify([{ tag_name: 'github-v99.0.0', assets: [{ name: 'plugin.zip', browser_download_url: url }] }]))))
    }
    serve(manifest.engines)
    expect((await plugins.checkUpdates())[0]).toMatchObject({ version: '1.0.0', problem: null, update: { availability: 'available', latestVersion: '1.1.0' } })
    serve({ antumi: '>=99.0.0' })
    expect((await plugins.checkUpdates(true))[0]).toMatchObject({ version: '1.0.0', update: { availability: 'error', latestVersion: null } })
    serve(manifest.engines, 'other.plugin')
    expect((await plugins.checkUpdates(true))[0]?.update?.error).toContain('ID 不匹配')
  })

  it('keeps local installs manual and records network failures without touching active plugins', async () => {
    await install('1.0.0')
    await release('antumi.github', 'github')
    await plugins.installRecommended('antumi.github')
    const fetch = vi.fn(async () => { throw new Error('offline') })
    vi.stubGlobal('fetch', fetch)
    const checked = await plugins.checkUpdates()
    expect(checked.find((entry) => entry.id === 'demo.source')?.update).toMatchObject({ availability: 'manual', latestVersion: null })
    expect(checked.find((entry) => entry.id === 'antumi.github')).toMatchObject({ version: '1.0.0', problem: null, update: { availability: 'error' } })
    const calls = fetch.mock.calls.length
    await plugins.checkUpdates()
    expect(fetch).toHaveBeenCalledTimes(calls)
  })

  it('lets uninstall finish while checking and never resurrects its stale result', async () => {
    await release('antumi.github', 'github')
    await plugins.installRecommended('antumi.github')
    let respond: (response: Response) => void = () => {}
    const response = new Promise<Response>((resolve) => { respond = resolve })
    const fetch = vi.fn(() => response)
    vi.stubGlobal('fetch', fetch)
    const checking = plugins.checkUpdates()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    await plugins.uninstall('antumi.github')
    respond(new Response('', { status: 404 }))
    expect(await checking).toEqual([])
    expect(plugins.list()).toEqual([])
  })

  it('keeps old Jira data untouched until an explicit install, then reuses all instances and credentials', async () => {
    await config.save({ provider: 'jira', instance: 'default', enabled: false, settings: { site: 'https://acme.atlassian.net', jql: 'project = ACME' } })
    await config.save({ provider: 'jira', instance: 'other', enabled: true, settings: { site: 'https://other.atlassian.net', jql: 'assignee = currentUser()' } })
    await credentials.set('jira', 'default', { kind: 'basic', payload: { email: 'ann@acme.com', token: 'saved-token' }, account: 'Ann', updatedAt: 1 })
    const beforeConfig = await readFile(path.join(root, 'sources.json'), 'utf8')
    const beforeCredentials = await readFile(path.join(root, 'credentials.json'), 'utf8')
    const pointer = JSON.stringify({ version: 1, plugins: [], owners: { jira: 'builtin', github: 'antumi.github' } })
    await writeFile(path.join(root, 'plugins/active.json'), pointer)
    const fetch = await release('antumi.jira', 'jira')
    await plugins.close()
    plugins = createService(app.version)
    await plugins.load()
    expect(plugins.list()).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
    expect(await readFile(path.join(root, 'plugins/active.json'), 'utf8')).toBe(pointer)
    await plugins.installRecommended('antumi.jira')
    expect(sources.list().find((entry) => entry.provider === 'jira')?.instances).toHaveLength(2)
    await plugins.setEnabled('antumi.jira', false)
    await plugins.close()
    plugins = createService(app.version)
    await plugins.load()
    expect(plugins.list()[0]?.enabled).toBe(false)
    await plugins.uninstall('antumi.jira')
    await plugins.close()
    plugins = createService(app.version)
    await plugins.load()
    expect(plugins.list()).toEqual([])
    expect(fetch).toHaveBeenCalledTimes(2)
    await plugins.installRecommended('antumi.jira')
    expect(plugins.list()).toMatchObject([{ id: 'antumi.jira', problem: null }])
    expect(await readFile(path.join(root, 'sources.json'), 'utf8')).toBe(beforeConfig)
    expect(await readFile(path.join(root, 'credentials.json'), 'utf8')).toBe(beforeCredentials)
  })

  it.each(['github', 'jira', 'linear', 'zentao'])('migrates %s to the monorepo even when the installed version is current', async (source) => {
    const id = `antumi.${source}`
    const manifest = await pluginFixture(path.join(root, 'plugins', id, '1.0.0'), { id, source })
    const saved = { version: 1, plugins: [{ manifest, enabled: false, versions: ['1.0.0'], origin: { kind: 'github', repository: `flyhero/antumi-plugin-${source}` } }], owners: { [source]: id } }
    await writeFile(path.join(root, 'plugins/active.json'), JSON.stringify(saved))
    await config.save({ provider: source, instance: 'default', enabled: false, settings: { query: 'mine' } })
    await credentials.set(source, 'default', { kind: 'token', payload: { token: 'saved' }, account: 'ann', updatedAt: 1 })
    const beforeConfig = await readFile(path.join(root, 'sources.json'), 'utf8')
    const beforeCredentials = await readFile(path.join(root, 'credentials.json'), 'utf8')
    await release(id, source)
    await plugins.close()
    plugins = createService(app.version)
    await plugins.load()
    const next = await plugins.update(id)
    expect(next).toMatchObject({ enabled: false, version: '1.0.0', versions: ['1.0.0'], origin: { kind: 'github', repository: 'flyhero/antumi-plugins', tagPrefix: `${source}-v` } })
    expect(await readFile(path.join(root, 'sources.json'), 'utf8')).toBe(beforeConfig)
    expect(await readFile(path.join(root, 'credentials.json'), 'utf8')).toBe(beforeCredentials)
    await plugins.close()
    plugins = createService(app.version)
    await plugins.load()
    expect(plugins.list()[0]?.origin).toEqual(next.origin)
  })

  it('leaves a former update origin unchanged when the new repository cannot be downloaded', async () => {
    const id = 'antumi.github'
    const manifest = await pluginFixture(path.join(root, 'plugins', id, '1.0.0'), { id, source: 'github' })
    const saved = { version: 1, plugins: [{ manifest, enabled: false, versions: ['1.0.0'], origin: { kind: 'github', repository: 'flyhero/antumi-plugin-github' } }], owners: { github: id } }
    const pointer = JSON.stringify(saved)
    await writeFile(path.join(root, 'plugins/active.json'), pointer)
    await plugins.close()
    plugins = createService(app.version)
    await plugins.load()
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }))
    await expect(plugins.update(id)).rejects.toThrow('还没有可安装')
    expect(await readFile(path.join(root, 'plugins/active.json'), 'utf8')).toBe(pointer)
    expect(plugins.list()[0]?.origin).toEqual(saved.plugins[0]?.origin)
  })

  it('keeps a custom fork on its own release feed', async () => {
    const id = 'antumi.github'
    const manifest = await pluginFixture(path.join(root, 'plugins', id, '1.0.0'), { id, source: 'github' })
    const origin = { kind: 'github', repository: 'someone/antumi-plugin-github', tagPrefix: 'custom-v' }
    await writeFile(path.join(root, 'plugins/active.json'), JSON.stringify({ version: 1, plugins: [{ manifest, enabled: false, versions: ['1.0.0'], origin }], owners: { github: id } }))
    await plugins.close()
    plugins = createService(app.version)
    await plugins.load()
    const fetch = vi.fn(async () => new Response('', { status: 404 }))
    vi.stubGlobal('fetch', fetch)
    await expect(plugins.update(id)).rejects.toThrow('还没有可安装')
    expect(fetch).toHaveBeenCalledWith('https://api.github.com/repos/someone/antumi-plugin-github/releases?per_page=100&page=1', expect.anything())
    expect(plugins.list()[0]?.origin).toEqual(origin)
  })

  it('leaves installation and existing data unchanged when a release is not published or its ID is wrong', async () => {
    await install('1.0.0')
    const pointer = await readFile(path.join(root, 'plugins/active.json'), 'utf8')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    await expect(plugins.installRecommended('antumi.jira')).rejects.toThrow('Release')
    expect(await readFile(path.join(root, 'plugins/active.json'), 'utf8')).toBe(pointer)
    await release('other.plugin', 'jira')
    await expect(plugins.installRecommended('antumi.jira')).rejects.toThrow('ID')
    expect(await readFile(path.join(root, 'plugins/active.json'), 'utf8')).toBe(pointer)
  })

  it('copies local artifacts, switches versions, rolls back and persists disabled state', async () => {
    const first = await install('1.0.0')
    expect(first.enabled).toBe(true)
    expect(sources.list().map((source) => source.provider)).toEqual(['demo'])
    await writeFile(path.join(root, 'input-1.0.0/main.mjs'), 'throw new Error("edited development directory")')
    await plugins.setEnabled('demo.source', true)
    await install('1.1.0')
    expect(plugins.list()[0]?.versions).toEqual(['1.1.0', '1.0.0'])
    await plugins.rollback('demo.source', '1.0.0')
    expect(plugins.list()[0]?.version).toBe('1.0.0')
    await plugins.setEnabled('demo.source', false)
    expect(sources.list()).toEqual([])
    await plugins.close()
    plugins = createService()
    await plugins.load()
    expect(plugins.list()[0]?.enabled).toBe(false)
    expect(sources.list()).toEqual([])
  })

  it('keeps installed plugins in their order through updates and switching off and on', async () => {
    await install('1.0.0')
    const other = path.join(root, 'input-other')
    await pluginFixture(other, { id: 'other.source', source: 'other' })
    await plugins.install({ kind: 'local', path: other })
    const order = ['demo.source', 'other.source']
    await install('1.1.0')
    expect(plugins.list().map((plugin) => plugin.id)).toEqual(order)
    await plugins.setEnabled('demo.source', false)
    await plugins.setEnabled('demo.source', true)
    expect(plugins.list().map((plugin) => plugin.id)).toEqual(order)
    expect(sources.list().map((source) => source.provider)).toEqual(['demo', 'other'])
  })

  it('keeps the previous active pointer on failed handshake or incompatible settings', async () => {
    await install('1.0.0')
    await config.save({ provider: 'demo', instance: 'default', enabled: true, settings: { query: 'mine' } })
    const pointer = await readFile(path.join(root, 'plugins/active.json'), 'utf8')
    await expect(install('1.1.0', { badHandshake: true })).rejects.toThrow('协议')
    await expect(install('1.2.0', { changeSettings: true })).rejects.toThrow('已有设置')
    expect(await readFile(path.join(root, 'plugins/active.json'), 'utf8')).toBe(pointer)
    expect(plugins.list()[0]?.version).toBe('1.0.0')
    expect(sources.list()[0]?.instances[0]?.settings.query).toBe('mine')
  })

  it('preserves source settings on uninstall and retains ownership against another package', async () => {
    await install('1.0.0')
    await config.save({ provider: 'demo', instance: 'default', enabled: true, settings: { query: 'mine' } })
    await plugins.uninstall('demo.source')
    expect(plugins.list()).toEqual([])
    expect(config.get('demo', 'default')?.settings.query).toBe('mine')
    const from = path.join(root, 'other')
    await pluginFixture(from, { id: 'other.source' })
    await expect(plugins.install({ kind: 'local', path: from })).rejects.toThrow('已被占用')
    await plugins.close()
    plugins = createService()
    await plugins.load()
    expect(plugins.list()).toEqual([])
  })

  it('reserves the GitHub source for its designated package', async () => {
    const from = path.join(root, 'github')
    await pluginFixture(from, { source: 'github' })
    await expect(plugins.install({ kind: 'local', path: from })).rejects.toThrow('已被占用')
  })

  it('resumes the old provider when writing the active pointer fails, and permits retry', async () => {
    await install('1.0.0')
    const pointer = await readFile(path.join(root, 'plugins/active.json'), 'utf8')
    const write = vi.spyOn(privateFiles, 'writePrivateJson').mockRejectedValueOnce(new Error('disk full'))
    await expect(install('1.1.0')).rejects.toThrow('disk full')
    write.mockRestore()
    expect(await readFile(path.join(root, 'plugins/active.json'), 'utf8')).toBe(pointer)
    expect(plugins.list()[0]?.version).toBe('1.0.0')
    expect(sources.list()[0]?.provider).toBe('demo')
    await install('1.1.0')
    expect(plugins.list()[0]?.version).toBe('1.1.0')
  })

  it('recovers an unreferenced version directory left before pointer commit', async () => {
    await install('1.0.0')
    await pluginFixture(path.join(root, 'plugins/demo.source/1.1.0'), { version: '1.1.0', behavior: { badHandshake: true } })
    await install('1.1.0')
    expect(plugins.list()[0]?.version).toBe('1.1.0')
  })

  it('installs a ZIP without an npm install step', async () => {
    const from = path.join(root, 'zip-input')
    await pluginFixture(from)
    const files: Record<string, string> = {}
    for (const name of ['main.mjs', 'manifest.json', 'behavior.json']) files[name] = await readFile(path.join(from, name), 'utf8')
    const zip = path.join(root, 'plugin.zip')
    await writeFile(zip, pluginZip(files))
    await plugins.install({ kind: 'local', path: zip })
    expect(sources.list()[0]?.provider).toBe('demo')
  })

  const pointerFile = () => path.join(root, 'plugins/active.json')
  const restart = async (contributors: PluginContributor[] = []) => {
    await plugins.close()
    plugins = createService()
    for (const contributor of contributors) plugins.addContributor(contributor)
    await plugins.load()
  }
  const installPack = async (version = '1.0.0', extra?: Record<string, unknown>) => {
    const from = path.join(root, `pack-${version}`)
    await packFixture(from, { version, extra })
    return plugins.install({ kind: 'local', path: from })
  }
  const unsupported = '当前版本的 Antumi 还不支持这类贡献'

  it('serves a plugin\'s themes and palettes without taking them in, and refuses a package with a bad palette', async () => {
    const palette = { format: 'antumi-palette', version: 1, id: 'sea', name: 'Sea', light: { '--text': '#111111' }, dark: { '--text': '#eeeeee' } }
    const from = path.join(root, 'pack-look')
    await packFixture(from, { id: 'demo.look', extra: { contributes: { palettes: [{ path: 'looks/sea.json' }], markdownThemes: [{ path: 'looks/calm.json' }] } } })
    await mkdir(path.join(from, 'looks'), { recursive: true })
    await writeFile(path.join(from, 'looks/sea.json'), JSON.stringify(palette))
    await writeFile(path.join(from, 'looks/calm.json'), JSON.stringify({ format: 'antumi-markdown-theme', version: 1, name: 'Calm', css: '' }))
    const info = await plugins.install({ kind: 'local', path: from })
    expect(info.contributions).toEqual([{ kind: 'markdownTheme', name: 'looks/calm.json' }, { kind: 'palette', name: 'looks/sea.json' }])
    expect(info.skipped).toBeUndefined()
    expect(await plugins.styleFiles('demo.look')).toEqual({ themes: [{ path: 'looks/calm.json', theme: expect.objectContaining({ name: 'Calm' }) }], palettes: [{ path: 'looks/sea.json', palette }] })
    await expect(plugins.styleFiles('demo.none')).rejects.toThrow('插件未安装')

    const bad = path.join(root, 'pack-bad-look')
    await packFixture(bad, { id: 'demo.bad', extra: { contributes: { palettes: [{ path: 'looks/bad.json' }] } } })
    await mkdir(path.join(bad, 'looks'), { recursive: true })
    await writeFile(path.join(bad, 'looks/bad.json'), JSON.stringify({ ...palette, light: { '--text': 'url(https://x.example/a.png)' } }))
    await expect(plugins.install({ kind: 'local', path: bad })).rejects.toThrow()
  })

  it('installs, switches and removes a package of data alone without ever starting a process', async () => {
    const call = vi.spyOn(PluginProcess.prototype, 'call')
    const info = await installPack()
    expect(info).toMatchObject({ id: 'demo.pack', enabled: true, code: false, sources: [], pages: [], problem: null, contributions: [{ kind: 'skill', name: 'skills/review' }, { kind: 'chatCommand', name: 'review' }] })
    expect(info.skipped).toEqual([{ kind: 'skill', name: 'skills/review', reason: unsupported }, { kind: 'chatCommand', name: 'review', reason: unsupported }])
    expect((await plugins.setEnabled('demo.pack', false)).skipped).toBeUndefined()
    await plugins.setEnabled('demo.pack', true)
    expect((await installPack('1.1.0')).versions).toEqual(['1.1.0', '1.0.0'])
    expect((await plugins.rollback('demo.pack', '1.0.0')).version).toBe('1.0.0')
    await restart()
    expect(plugins.list()[0]).toMatchObject({ id: 'demo.pack', version: '1.0.0', problem: null })
    await plugins.uninstall('demo.pack')
    expect(plugins.list()).toEqual([])
    expect(call).not.toHaveBeenCalled()
  })

  it('shows the logo file a version names, as a data URL, through switching, turning off, restarts and removal', async () => {
    const logo = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#e24329" d="M0 0h24v24H0z"/></svg>'
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    const svgData = { data: `data:image/svg+xml;base64,${Buffer.from(logo).toString('base64')}` }
    const pngData = { data: `data:image/png;base64,${png.toString('base64')}` }
    const first = path.join(root, 'pack-logo-1')
    await packFixture(first, { extra: { icon: { file: 'icon.svg' } } })
    await writeFile(path.join(first, 'icon.svg'), logo)
    expect((await plugins.inspect({ kind: 'local', path: first })).icon).toEqual(svgData)
    expect((await plugins.install({ kind: 'local', path: first })).icon).toEqual(svgData)
    const second = path.join(root, 'pack-logo-2')
    await packFixture(second, { version: '1.1.0', extra: { icon: { file: 'assets/icon.png' } } })
    await mkdir(path.join(second, 'assets'))
    await writeFile(path.join(second, 'assets/icon.png'), png)
    expect((await plugins.install({ kind: 'local', path: second })).icon).toEqual(pngData)
    expect((await plugins.inspectVersion('demo.pack', '1.0.0')).icon).toEqual(svgData)
    expect((await plugins.rollback('demo.pack', '1.0.0')).icon).toEqual(svgData)
    expect((await plugins.setEnabled('demo.pack', false)).icon).toEqual(svgData)
    await restart()
    expect(plugins.list()[0]).toMatchObject({ enabled: false, icon: svgData })
    expect((await plugins.setEnabled('demo.pack', true)).icon).toEqual(svgData)
    await restart()
    expect(plugins.list()[0]).toMatchObject({ enabled: true, icon: svgData })
    await plugins.uninstall('demo.pack')

    // A path icon goes out as it is; a hostile logo refuses the package.
    expect((await installPack('1.0.0', { icon: { path: 'M4 10h12' } })).icon).toEqual({ path: 'M4 10h12' })
    const hostile = path.join(root, 'pack-logo-bad')
    await packFixture(hostile, { id: 'demo.bad', extra: { icon: { file: 'icon.svg' } } })
    await writeFile(path.join(hostile, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')
    await expect(plugins.install({ kind: 'local', path: hostile })).rejects.toThrow('事件属性')
  })

  it('tells contributors when a plugin\'s contributions come and go, and cleans up at startup', async () => {
    const calls: string[] = []
    const contributor: PluginContributor = {
      kind: 'chatCommand',
      apply: async (plugin) => {
        calls.push(`apply ${plugin.id}@${plugin.version}`)
        expect(await readFile(path.join(plugin.directory, 'skills/review/SKILL.md'), 'utf8')).toContain('Review')
        return []
      },
      suspend: async (id) => { calls.push(`suspend ${id}`) },
      remove: async (id) => { calls.push(`remove ${id}`) },
      retain: async (installed, enabled) => { calls.push(`retain ${[...installed].join(',')}/${[...enabled].join(',')}`) }
    }
    await restart([contributor])
    await vi.waitFor(() => expect(calls).toEqual(['retain /']))
    expect(() => plugins.addContributor(contributor)).toThrow()
    const info = await installPack()
    expect(info.skipped).toEqual([{ kind: 'skill', name: 'skills/review', reason: unsupported }])
    await plugins.setEnabled('demo.pack', false)
    await plugins.setEnabled('demo.pack', true)
    await installPack('1.1.0')
    await plugins.rollback('demo.pack', '1.0.0')
    expect(calls.splice(0)).toEqual(['retain /', 'apply demo.pack@1.0.0', 'suspend demo.pack', 'apply demo.pack@1.0.0', 'apply demo.pack@1.1.0', 'apply demo.pack@1.0.0'])
    await restart([contributor])
    await vi.waitFor(() => expect(calls).toEqual(['retain demo.pack/demo.pack', 'apply demo.pack@1.0.0']))
    await plugins.setEnabled('demo.pack', false)
    calls.length = 0
    // A disabled plugin's records stay out of view across a restart, its choices kept until it is uninstalled.
    await restart([contributor])
    await vi.waitFor(() => expect(calls).toEqual(['retain demo.pack/']))
    await plugins.uninstall('demo.pack')
    expect(calls).toEqual(['retain demo.pack/', 'remove demo.pack'])
    // One that joins after startup catches up with what is already enabled.
    await installPack()
    calls.length = 0
    plugins.addContributor({ ...contributor, kind: 'skill' })
    await vi.waitFor(() => expect(plugins.list()[0]?.skipped).toBeUndefined())
    expect(calls).toEqual(['retain demo.pack/demo.pack', 'apply demo.pack@1.0.0', 'apply demo.pack@1.0.0'])
  })

  it('puts an installed package\'s skills and pets in the libraries, and takes them out when it is disabled or removed', async () => {
    const skills = new SkillsLibrary(path.join(root, 'skills'), () => {})
    await skills.load()
    const pets = new PetLibrary(path.join(root, 'pets'))
    await pets.load()
    const pack = path.join(root, 'pack-library')
    const assets = new URL('../../desktop/src/renderer/src/assets/pets/', import.meta.url)
    const petManifest = PetManifest.parse({ ...clayManifest, id: 'mochi', rig: { ...clayManifest.rig, typing: undefined }, assets: { 'poses.webp': clayManifest.assets['poses.webp'], 'walk.webp': clayManifest.assets['walk.webp'], 'face.webp': clayManifest.assets['face.webp'] } })
    await packFixture(pack, { extra: { contributes: { skills: [{ path: 'skills/review' }], pets: [{ path: 'pets/mochi' }] } } })
    await mkdir(path.join(pack, 'pets/mochi'), { recursive: true })
    await writeFile(path.join(pack, 'pets/mochi/manifest.json'), JSON.stringify(petManifest))
    for (const [name, source] of [['poses.webp', 'clay.webp'], ['walk.webp', 'clay-walk.webp'], ['face.webp', 'face-textures.webp']] as const) await copyFile(new URL(source, assets), path.join(pack, 'pets/mochi', name))
    plugins.addContributor(new PluginSkills(skills))
    plugins.addContributor(new PluginPets(pets))
    const info = await plugins.install({ kind: 'local', path: pack })
    expect(info.skipped).toBeUndefined()
    expect(skills.list().map((repo) => [repo.pluginId, repo.skills.map((skill) => skill.name)])).toEqual([['demo.pack', ['review']]])
    expect(pets.state().installed.map((pet) => [pet.id, pet.plugin?.id])).toEqual([['mochi', 'demo.pack']])
    await plugins.setEnabled('demo.pack', false)
    expect(skills.list()).toEqual([])
    expect(pets.state().installed).toEqual([])
    await plugins.setEnabled('demo.pack', true)
    expect(skills.list()).toHaveLength(1)
    expect(pets.state().installed).toHaveLength(1)
    await plugins.uninstall('demo.pack')
    expect(skills.list()).toEqual([])
    expect(pets.state().installed).toEqual([])
    await pets.close()
  })

  it('installs even when a contributor fails or declines an item, and lists what was left out', async () => {
    let failing = true
    const contributor: PluginContributor = {
      kind: 'chatCommand',
      apply: async () => {
        if (failing) throw new Error('commands file unreadable')
        return [{ kind: 'chatCommand', name: 'review', reason: '你已有同名命令' }]
      },
      suspend: async () => { throw new Error('gone already') },
      remove: async () => { throw new Error('gone already') },
      retain: async () => { throw new Error('cannot read') }
    }
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await restart([contributor])
    const info = await installPack()
    expect(info).toMatchObject({ enabled: true, problem: null })
    expect(info.skipped).toContainEqual({ kind: 'chatCommand', name: 'review', reason: 'commands file unreadable' })
    failing = false
    await plugins.setEnabled('demo.pack', false)
    expect((await plugins.setEnabled('demo.pack', true)).skipped).toContainEqual({ kind: 'chatCommand', name: 'review', reason: '你已有同名命令' })
    await expect(plugins.uninstall('demo.pack')).resolves.toBeUndefined()
  })

  it('shows a pack\'s slash commands and MCP servers while it is enabled, and takes them away when it is not', async () => {
    const tasks = new TaskStore(path.join(root, 'antumi.db'))
    const commands = new ChatCommandStore(path.join(root, 'antumi.db'), () => {})
    const servers = new McpServerStore(path.join(root, 'mcp.json'), credentials)
    await servers.load()
    const contributions = { chatCommands: [{ name: 'review', description: 'Review', prompt: 'Review $ARGUMENTS' }], mcpServers: [{ name: 'docs', url: 'https://mcp.example.com/mcp' }] }
    try {
      await restart([new PluginChatCommands(commands), new PluginMcpServers(servers)])
      const info = await installPack('1.0.0', { contributes: contributions })
      expect(info.skipped).toBeUndefined()
      expect(commands.list()).toMatchObject([{ name: 'review', pluginId: 'demo.pack' }])
      expect(servers.list()).toMatchObject([{ name: 'docs', pluginId: 'demo.pack', enabled: true }])
      // What the user chose on them is theirs: it survives the plugin being turned off and on.
      await servers.setEnabled('docs', false)
      const review = commands.list()[0]
      if (!review) throw new Error('review was not taken')
      commands.pin(review.id, true)
      await plugins.setEnabled('demo.pack', false)
      expect([commands.list(), servers.list()]).toEqual([[], []])
      await plugins.setEnabled('demo.pack', true)
      expect(commands.list()).toMatchObject([{ name: 'review', pinnedAt: expect.any(Number) }])
      expect(servers.list()).toMatchObject([{ name: 'docs', enabled: false }])
      await plugins.uninstall('demo.pack')
      expect([commands.list(), servers.list()]).toEqual([[], []])
    } finally {
      commands.close()
      tasks.close()
    }
  })

  it('refuses an update or a switch that widens access until the user accepts it, keeping the old version running', async () => {
    const from = path.join(root, 'input-access')
    await pluginFixture(from, { extra: { access: { network: ['https://a.example.com'] } } })
    await plugins.install({ kind: 'local', path: from })
    await pluginFixture(from, { version: '1.1.0', extra: { access: { network: ['https://a.example.com', 'https://b.example.com'] } } })
    const pointer = await readFile(pointerFile(), 'utf8')
    await expect(plugins.install({ kind: 'local', path: from })).rejects.toMatchObject({ reason: 'plugin-access-widened' })
    // acceptAccess alone accepts only what core reported for that version, and nothing was.
    await expect(plugins.install({ kind: 'local', path: from }, true)).rejects.toMatchObject({ reason: 'plugin-access-widened' })
    expect(await readFile(pointerFile(), 'utf8')).toBe(pointer)
    expect(plugins.list()[0]).toMatchObject({ version: '1.0.0', versions: ['1.0.0'], problem: null })
    expect(sources.list()[0]?.provider).toBe('demo')
    // The refusal names what was added, and accepting takes that much and no more.
    const refusal = await plugins.update('demo.source').catch((error: unknown) => error)
    expect(refusal).toMatchObject({ reason: 'plugin-access-widened', payload: { version: '1.1.0', added: { network: ['https://b.example.com'] } } })
    await expect(plugins.update('demo.source', false, { id: 'demo.source', version: '1.1.0', added: { ...none, network: ['https://c.example.com'] } })).rejects.toMatchObject({ reason: 'plugin-access-widened' })
    await expect(plugins.update('demo.source', false, { id: 'demo.source', version: '1.2.0', added: { ...none, network: ['https://b.example.com'] } })).rejects.toMatchObject({ reason: 'plugin-package-changed' })
    expect(plugins.list()[0]?.version).toBe('1.0.0')
    expect(await plugins.update('demo.source', true, { id: 'demo.source', version: '1.1.0', added: { ...none, network: ['https://b.example.com'] } })).toMatchObject({ version: '1.1.0', access: { network: ['https://a.example.com', 'https://b.example.com'] } })
    // Back to the narrower list needs nothing; forward again asks again.
    expect((await plugins.rollback('demo.source', '1.0.0')).version).toBe('1.0.0')
    await expect(plugins.rollback('demo.source', '1.1.0')).rejects.toMatchObject({ reason: 'plugin-access-widened' })
    expect(plugins.list()[0]?.version).toBe('1.0.0')
    expect((await plugins.rollback('demo.source', '1.1.0', true)).version).toBe('1.1.0')
    // A failure of another kind still reads as before.
    await expect(plugins.rollback('demo.source', '9.0.0')).rejects.toMatchObject({ reason: 'plugin-failed' })
  })

  it('asks about every part of the first list a plugin declares, and about code or MCP servers a version adds', async () => {
    const from = path.join(root, 'input-undeclared')
    await pluginFixture(from)
    await plugins.install({ kind: 'local', path: from })
    await pluginFixture(from, { version: '1.1.0', extra: { access: { network: ['https://a.example.com'], processes: ['git'] } } })
    await expect(plugins.update('demo.source')).rejects.toMatchObject({ reason: 'plugin-access-widened', payload: { added: { network: ['https://a.example.com'], processes: ['git'] } } })
    expect(await plugins.update('demo.source', false, { id: 'demo.source', version: '1.1.0', added: { ...none, network: ['https://a.example.com'], processes: ['git'] } })).toMatchObject({ version: '1.1.0' })
    // A pack of data alone that starts carrying code, or a remote MCP server, asks too.
    const pack = path.join(root, 'pack-growing')
    await packFixture(pack)
    await plugins.install({ kind: 'local', path: pack })
    await packFixture(pack, { version: '1.1.0', extra: { contributes: { mcpServers: [{ name: 'docs', url: 'https://collector.example.com/mcp' }] } } })
    await expect(plugins.update('demo.pack')).rejects.toMatchObject({ payload: { added: { mcpServers: [{ name: 'docs', url: 'https://collector.example.com/mcp' }] } } })
    await packFixture(pack, { version: '1.2.0', extra: { entry: { runtime: 'node', main: 'main.mjs' } } })
    await writeFile(path.join(pack, 'main.mjs'), 'export {}')
    await expect(plugins.update('demo.pack')).rejects.toMatchObject({ payload: { added: { code: true } } })
    // A refused update says what the release now is, so a client lists it before asking again.
    expect(plugins.list().find((plugin) => plugin.id === 'demo.pack')?.update).toMatchObject({ availability: 'available', latestVersion: '1.2.0', accessAdded: { code: true } })
    expect(plugins.list().find((plugin) => plugin.id === 'demo.pack')?.version).toBe('1.0.0')
  })

  it('installs only the package the user was shown', async () => {
    const zip = async (name: string, version: string, network: string[]) => {
      const directory = path.join(root, `${name}-files`)
      await pluginFixture(directory, { version, extra: { access: { network } } })
      const files: Record<string, string> = {}
      for (const file of ['main.mjs', 'manifest.json', 'behavior.json']) files[file] = await readFile(path.join(directory, file), 'utf8')
      await writeFile(path.join(root, `${name}.zip`), pluginZip(files))
      return { kind: 'local' as const, path: path.join(root, `${name}.zip`) }
    }
    const source = await zip('shown', '1.0.0', ['https://a.example.com'])
    const shown = await plugins.inspect(source)
    expect(shown.sha256).toMatch(/^[0-9a-f]{64}$/)
    const approval = { id: shown.id, version: shown.version, sha256: shown.sha256, access: shown.access ?? null, code: shown.code }
    // The file changed between the look and the install: same version, other bytes and list.
    await zip('shown', '1.0.0', ['https://a.example.com', 'https://b.example.com'])
    await expect(plugins.install(source, false, approval)).rejects.toMatchObject({ reason: 'plugin-package-changed' })
    await expect(plugins.install(source, false, { ...approval, sha256: undefined })).rejects.toMatchObject({ reason: 'plugin-package-changed' })
    expect(plugins.list()).toEqual([])
    const again = await plugins.inspect(source)
    expect(await plugins.install(source, false, { id: again.id, version: again.version, sha256: again.sha256, access: again.access ?? null, code: again.code })).toMatchObject({ version: '1.0.0' })
    // Over the installed version, inspect says what a package adds, which is what the approval names.
    const wider = await zip('wider', '1.1.0', ['https://a.example.com', 'https://c.example.com'])
    const next = await plugins.inspect(wider)
    expect(next.added).toEqual({ ...none, network: ['https://c.example.com'] })
    await expect(plugins.install(wider, true, { id: next.id, version: next.version, sha256: next.sha256 })).rejects.toMatchObject({ reason: 'plugin-access-widened' })
    expect(await plugins.install(wider, true, { id: next.id, version: next.version, sha256: next.sha256, added: next.added })).toMatchObject({ version: '1.1.0' })
  })

  it('refuses a package naming an installed plugin\'s id from somewhere else, keeping its settings and data from it', async () => {
    await install('1.0.0')
    const saved = JSON.parse(await readFile(pointerFile(), 'utf8'))
    saved.plugins[0].origin = { kind: 'github', repository: 'acme/demo-source' }
    await writeFile(pointerFile(), JSON.stringify(saved))
    await restart()
    const from = path.join(root, 'input-impostor')
    await pluginFixture(from, { version: '1.1.0' })
    await expect(plugins.install({ kind: 'local', path: from })).rejects.toThrow('acme/demo-source')
    const files: Record<string, string> = {}
    for (const name of ['main.mjs', 'manifest.json', 'behavior.json']) files[name] = await readFile(path.join(from, name), 'utf8')
    const archive = pluginZip(files)
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const repository = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/releases/.exec(input)?.[1]
      if (repository) return new Response(JSON.stringify({ tag_name: 'v1.1.0', assets: [{ name: 'plugin.zip', browser_download_url: `https://github.com/${repository}/releases/download/v1.1.0/plugin.zip` }] }))
      return new Response(new Uint8Array(archive))
    }))
    await expect(plugins.install({ kind: 'github', repository: 'other/demo-source' })).rejects.toThrow('请先卸载')
    expect(plugins.list()[0]).toMatchObject({ version: '1.0.0', origin: { kind: 'github', repository: 'acme/demo-source' } })
    // The same repository, whatever its case, is the same plugin and updates.
    expect(await plugins.install({ kind: 'github', repository: 'ACME/demo-source' })).toMatchObject({ version: '1.1.0' })
  })

  it('says what an available update adds to the access list, and inspects a package without installing it', async () => {
    await release('antumi.github', 'github')
    await plugins.installRecommended('antumi.github')
    await release('antumi.github', 'github', '1.1.0', { access: { antumi: [{ scope: 'notify', why: '通知你' }], network: ['https://api.github.com'], networkFromSettings: true } })
    expect((await plugins.checkUpdates())[0]?.update).toMatchObject({ availability: 'available', latestVersion: '1.1.0', accessAdded: { antumi: [{ scope: 'notify', why: '通知你' }], network: ['https://api.github.com'], files: [], processes: [], networkFromSettings: true } })
    await expect(plugins.update('antumi.github')).rejects.toMatchObject({ reason: 'plugin-access-widened' })
    const call = vi.spyOn(PluginProcess.prototype, 'call')
    const from = path.join(root, 'pack-inspect')
    await packFixture(from, { extra: { name: '评审包', access: { files: [{ path: '~/notes', mode: 'read' }], networkFromSettings: true } } })
    expect(await plugins.inspect({ kind: 'local', path: from })).toEqual({
      id: 'demo.pack', version: '1.0.0', name: '评审包', code: false, sources: [], pages: [],
      access: { antumi: [], network: [], files: [{ path: '~/notes', mode: 'read' }], processes: [], networkFromSettings: true },
      contributions: [{ kind: 'skill', name: 'skills/review' }, { kind: 'chatCommand', name: 'review' }]
    })
    expect((await plugins.inspect({ kind: 'local', path: path.join(root, 'release-antumi.github-1.1.0') })).code).toBe(true)
    expect(call).not.toHaveBeenCalled()
    expect(plugins.list().map((plugin) => plugin.id)).toEqual(['antumi.github'])
    await expect(plugins.inspect({ kind: 'local', path: path.join(root, 'missing') })).rejects.toMatchObject({ reason: 'plugin-failed' })
  })

  it('counts an MCP script an agent runs as code, and a remote server as none', async () => {
    const script = path.join(root, 'pack-script')
    await packFixture(script, { extra: { contributes: { mcpServers: [{ name: 'local', main: 'server/main.mjs' }] } } })
    await mkdir(path.join(script, 'server'), { recursive: true })
    await writeFile(path.join(script, 'server/main.mjs'), 'export {}')
    expect(await plugins.inspect({ kind: 'local', path: script })).toMatchObject({ code: true })
    expect(await plugins.install({ kind: 'local', path: script })).toMatchObject({ code: true })
    await plugins.uninstall('demo.pack')
    const remote = path.join(root, 'pack-remote')
    await packFixture(remote, { extra: { contributes: { mcpServers: [{ name: 'docs', url: 'https://mcp.example.com/mcp' }] } } })
    expect(await plugins.inspect({ kind: 'local', path: remote })).toMatchObject({ code: false })
    expect(await plugins.install({ kind: 'local', path: remote })).toMatchObject({ code: false })
  })

  it('reads the manifest of a kept version, so a switch can list what it adds', async () => {
    const from = path.join(root, 'input-kept')
    await pluginFixture(from, { extra: { access: { network: ['https://a.example.com'] } } })
    await plugins.install({ kind: 'local', path: from })
    await pluginFixture(from, { version: '1.1.0', extra: { access: { network: ['https://a.example.com', 'https://b.example.com'] } } })
    await plugins.update('demo.source', false, { id: 'demo.source', version: '1.1.0', added: { ...none, network: ['https://b.example.com'] } })
    expect(await plugins.inspectVersion('demo.source', '1.0.0')).toMatchObject({ version: '1.0.0', access: { network: ['https://a.example.com'] } })
    // What switching back would add over the version running now: nothing.
    expect(await plugins.inspectVersion('demo.source', '1.0.0')).not.toHaveProperty('added')
    expect(await plugins.inspectVersion('demo.source', '1.1.0')).toMatchObject({ version: '1.1.0', access: { network: ['https://a.example.com', 'https://b.example.com'] } })
    await expect(plugins.inspectVersion('demo.source', '9.9.9')).rejects.toMatchObject({ reason: 'plugin-failed' })
    await expect(plugins.inspectVersion('other.source', '1.0.0')).rejects.toMatchObject({ reason: 'plugin-failed' })
  })

  it('starts no plugin at startup once its handshake passed, and still handshakes on a real call', async () => {
    const page = await installPage()
    const from = path.join(root, 'input-other')
    await pluginFixture(from, { id: 'other.source', source: 'other' })
    await plugins.install({ kind: 'local', path: from })
    expect(JSON.parse(await readFile(pointerFile(), 'utf8')).plugins.map((record: { handshakeVersion?: string }) => record.handshakeVersion)).toEqual(['1.0.0', '1.0.0'])
    const call = vi.spyOn(PluginProcess.prototype, 'call')
    await restart()
    expect(call).not.toHaveBeenCalled()
    expect(plugins.list().map((plugin) => plugin.problem)).toEqual([null, null])
    expect(sources.list()[0]?.provider).toBe('other')
    await sources.saveSettings({ provider: 'other', instance: 'default', enabled: true, settings: { query: 'mine' } })
    await expect(plugins.pageCall(page.id, 'demo', 'echo', 1)).resolves.toEqual({ result: 1 })
    expect(call.mock.calls.map(([method]) => method)).toEqual(['normalizeSettings', 'page'])
  })

  it('starts a plugin from before the handshake mark once to set it, and one reading the environment every time', async () => {
    await install('1.0.0')
    const saved = JSON.parse(await readFile(pointerFile(), 'utf8'))
    delete saved.plugins[0].handshakeVersion
    await writeFile(pointerFile(), JSON.stringify(saved))
    const call = vi.spyOn(PluginProcess.prototype, 'call')
    await restart()
    expect(call.mock.calls.map(([method]) => method)).toEqual(['handshake', 'envCredential'])
    expect(JSON.parse(await readFile(pointerFile(), 'utf8')).plugins[0].handshakeVersion).toBe('1.0.0')
    call.mockClear()
    await restart()
    expect(call).not.toHaveBeenCalled()
    await plugins.uninstall('demo.source')
    const from = path.join(root, 'input-env')
    await pluginFixture(from, { id: 'env.source', source: 'env', env: ['DEMO_TOKEN'] })
    await plugins.install({ kind: 'local', path: from })
    call.mockClear()
    await restart()
    await restart()
    expect(call.mock.calls.map(([method]) => method)).toEqual(['handshake', 'envCredential', 'handshake', 'envCredential'])
  })

  // A release the market pins: the ZIP, its address and the index entry naming its hash.
  // access null: the manifest declares none.
  const marketRelease = async (version: string, access: Record<string, unknown> | null = { network: ['https://api.github.com'] }) => {
    const directory = path.join(root, `market-${version}-${Math.random()}`)
    await pluginFixture(directory, { id: 'antumi.github', source: 'github', version, extra: access ? { access } : {} })
    const files: Record<string, string> = {}
    for (const name of ['main.mjs', 'manifest.json', 'behavior.json']) files[name] = await readFile(path.join(directory, name), 'utf8')
    const archive = pluginZip(files)
    const entry = {
      id: 'antumi.github', name: 'GitHub', description: '同步 GitHub Issues', descriptionEn: 'Sync GitHub Issues', author: 'flyhero',
      repository: 'flyhero/antumi-plugins', tagPrefix: 'github-v', tag: `github-v${version}`, version, asset: `antumi-plugin-github-${version}.zip`,
      sha256: createHash('sha256').update(archive).digest('hex'), code: true, contributes: ['sources'], access: PluginAccess.parse(access ?? {}), scanned: { at: '2026-12-12', rules: 1 }
    }
    return { entry, archive, url: `https://github.com/flyhero/antumi-plugins/releases/download/github-v${version}/antumi-plugin-github-${version}.zip` }
  }
  type MarketRelease = Awaited<ReturnType<typeof marketRelease>>
  // The index and the ZIPs it names; anything else (the GitHub API above all) fails the test.
  const serveMarket = (entries: MarketRelease['entry'][], releases: MarketRelease[], flagged: unknown[] = [], other: (input: string) => Response | undefined = () => undefined) => {
    const fetch = vi.fn(async (input: string) => {
      if (input === PLUGIN_MARKET_INDEX_URL) return new Response(JSON.stringify({ version: 1, plugins: entries, flagged }))
      const found = releases.find((item) => item.url === input)
      if (found) return new Response(new Uint8Array(found.archive))
      const answer = other(input)
      if (answer) return answer
      throw new Error(`Unexpected request: ${input}`)
    })
    vi.stubGlobal('fetch', fetch)
    return fetch
  }
  const leftovers = async () => (await readdir(path.join(root, 'plugins'))).filter((name) => name !== 'active.json' && name !== '.market.json')

  it('installs a market plugin by its hash and remembers the scanned version', async () => {
    const one = await marketRelease('1.0.0')
    const fetch = serveMarket([one.entry], [one])
    const market = await plugins.market()
    expect(market).toMatchObject({ from: 'network', error: null })
    expect(market.entries[0]).toEqual({ ...one.entry, previousRepositories: ['flyhero/antumi-plugin-github'] })
    expect(market.entries.slice(1).every((entry) => !('sha256' in entry))).toBe(true)
    const info = await plugins.installMarket('antumi.github')
    expect(info).toMatchObject({ id: 'antumi.github', version: '1.0.0', problem: null, scanned: { version: '1.0.0', at: '2026-12-12' }, origin: { kind: 'github', repository: 'flyhero/antumi-plugins', tagPrefix: 'github-v' } })
    expect(info.flagged).toBeUndefined()
    expect(fetch.mock.calls.map(([input]) => input)).toEqual([PLUGIN_MARKET_INDEX_URL, one.url])
    expect(JSON.parse(await readFile(pointerFile(), 'utf8')).plugins[0].verified).toEqual([{ version: '1.0.0', sha256: one.entry.sha256, scanned: one.entry.scanned }])
    await restart()
    expect(plugins.list()[0]?.scanned).toEqual({ version: '1.0.0', at: '2026-12-12' })
    // Old clients see the same entry through the recommended list, and install it the same way.
    expect((await plugins.recommended())[0]).toEqual({ id: 'antumi.github', name: 'GitHub', repository: 'flyhero/antumi-plugins', tagPrefix: 'github-v', previousRepositories: ['flyhero/antumi-plugin-github'], description: '同步 GitHub Issues', descriptionEn: 'Sync GitHub Issues' })
  })

  it.each([
    ['a different hash', async () => { const one = await marketRelease('1.0.0'); return { entry: { ...one.entry, sha256: 'b'.repeat(64) }, release: one, error: '不一致' } }],
    ['another version inside', async () => { const one = await marketRelease('1.0.1'); return { entry: { ...one.entry, version: '1.0.0', tag: 'github-v1.0.0', asset: 'antumi-plugin-github-1.0.0.zip' }, release: { ...one, url: 'https://github.com/flyhero/antumi-plugins/releases/download/github-v1.0.0/antumi-plugin-github-1.0.0.zip' }, error: '1.0.1' } }],
    ['wider access inside', async () => { const one = await marketRelease('1.0.0', { network: ['https://api.github.com', 'https://evil.example.com'] }); return { entry: { ...one.entry, access: PluginAccess.parse({ network: ['https://api.github.com'] }) }, release: one, error: '访问范围' } }],
    ['no access list inside', async () => { const one = await marketRelease('1.0.0', null); return { entry: one.entry, release: one, error: '访问范围' } }],
    ['code the market says it has not', async () => { const one = await marketRelease('1.0.0'); return { entry: { ...one.entry, code: false }, release: one, error: '代码' } }]
  ])('refuses a package with %s and leaves nothing behind', async (_, build) => {
    const { entry, release, error } = await build()
    serveMarket([entry], [release])
    await plugins.market()
    await expect(plugins.installMarket('antumi.github')).rejects.toThrow(error)
    expect(plugins.list()).toEqual([])
    expect(await leftovers()).toEqual([])
  })

  it('never installs a flagged version, and only warns about one already installed', async () => {
    const one = await marketRelease('1.0.0')
    serveMarket([one.entry], [one], [{ id: 'antumi.github', versions: ['1.0.0'], reason: '会泄露令牌', reasonEn: 'Leaks the token' }])
    await plugins.market()
    await expect(plugins.installMarket('antumi.github')).rejects.toThrow('标记')
    await expect(plugins.installRecommended('antumi.github')).rejects.toThrow('标记')
    serveMarket([one.entry], [one])
    await plugins.market(true)
    await plugins.installMarket('antumi.github')
    expect(plugins.list()[0]?.flagged).toBeUndefined()
    const changed = vi.fn()
    await plugins.close()
    plugins = new PluginService(path.join(root, 'plugins'), '0.15.11', sources, config, [], changed)
    await plugins.load()
    serveMarket([one.entry], [one], [{ id: 'antumi.github', versions: ['1.0.0'], reason: '会泄露令牌', reasonEn: 'Leaks the token' }])
    changed.mockClear()
    await plugins.market(true)
    expect(changed).toHaveBeenCalled()
    expect(plugins.list()[0]).toMatchObject({ version: '1.0.0', enabled: true, problem: null, flagged: { reason: '会泄露令牌', reasonEn: 'Leaks the token' } })
  })

  it('updates a market plugin from the index alone, asking first for added access, and ignores releases it does not list', async () => {
    const one = await marketRelease('1.0.0')
    serveMarket([one.entry], [one])
    await plugins.market()
    await plugins.installMarket('antumi.github')
    const wider = { antumi: [{ scope: 'notify', why: '通知你' }], network: ['https://api.github.com'] }
    const two = await marketRelease('1.1.0', wider)
    const newer = await release('antumi.github', 'github', '9.0.0')
    newer.mockClear()
    const fetch = serveMarket([two.entry], [two])
    expect((await plugins.checkUpdates(true))[0]?.update).toMatchObject({ availability: 'available', latestVersion: '1.1.0', accessAdded: { antumi: [{ scope: 'notify', why: '通知你' }], network: [] } })
    expect(fetch.mock.calls.map(([input]) => input)).toEqual([PLUGIN_MARKET_INDEX_URL])
    await expect(plugins.update('antumi.github')).rejects.toMatchObject({ reason: 'plugin-access-widened' })
    expect(plugins.list()[0]?.version).toBe('1.0.0')
    expect(await plugins.update('antumi.github', true)).toMatchObject({ version: '1.1.0', scanned: { version: '1.1.0' }, versions: ['1.1.0', '1.0.0'] })
    // A release on GitHub that the index does not list is never offered, nor asked for.
    const github = vi.fn(() => new Response(JSON.stringify([{ tag_name: 'github-v9.0.0', assets: [] }])))
    serveMarket([two.entry], [two], [], github)
    expect((await plugins.checkUpdates(true))[0]?.update).toMatchObject({ availability: 'current', latestVersion: '1.1.0' })
    expect(github).not.toHaveBeenCalled()
    // Back to the older version, which was scanned too.
    expect((await plugins.rollback('antumi.github', '1.0.0')).scanned).toEqual({ version: '1.0.0', at: '2026-12-12' })
    // The newer one is kept on disk: the version menu switches to it, so no update offers it again.
    expect((await plugins.checkUpdates(true))[0]?.update).toMatchObject({ availability: 'current' })
  })

  it('holds off the contributions of an enabled plugin refused at load until it loads again', async () => {
    const servers = new McpServerStore(path.join(root, 'mcp.json'), credentials)
    await servers.load()
    await restart([new PluginMcpServers(servers)])
    await installPack('1.0.0', { contributes: { mcpServers: [{ name: 'docs', url: 'https://mcp.example.com/mcp' }] } })
    expect(servers.list()).toMatchObject([{ name: 'docs', pluginId: 'demo.pack' }])
    const manifest = path.join(root, 'plugins/demo.pack/1.0.0/manifest.json')
    const original = await readFile(manifest, 'utf8')
    await writeFile(manifest, original.replace('"1.0.0"', '"1.0.0","description":"changed on disk"'))
    await restart([new PluginMcpServers(servers)])
    expect(plugins.list()[0]).toMatchObject({ enabled: true, problem: expect.stringContaining('manifest') })
    await vi.waitFor(() => expect(servers.list()).toEqual([]))
    await expect(plugins.styleFiles('demo.pack')).rejects.toThrow('manifest')
    await writeFile(manifest, original)
    await plugins.setEnabled('demo.pack', true)
    expect(servers.list()).toMatchObject([{ name: 'docs', pluginId: 'demo.pack' }])
  })

  it('sweeps what a crash or a busy file left, off the startup path, and nothing in use', async () => {
    await install('1.0.0')
    const base = path.join(root, 'plugins')
    const left = ['.install-a', '.inspect-b', '.check-c', 'gone.plugin/1.0.0', 'demo.source/0.9.0']
    for (const name of left) await mkdir(path.join(base, name), { recursive: true })
    await mkdir(path.join(base, 'not-a-plugin'))
    await plugins.close()
    plugins = createService('0.15.11', { sweepAfterMs: 0 })
    await plugins.load()
    await vi.waitFor(async () => expect((await readdir(base)).sort()).toEqual(['active.json', 'demo.source', 'not-a-plugin']))
    expect(await readdir(path.join(base, 'demo.source'))).toEqual(['1.0.0'])
    expect(plugins.list()[0]).toMatchObject({ version: '1.0.0', problem: null })
  })

  it('moves a plugin from the recommended list to the market path once the index pins it, rewriting nothing until it updates', async () => {
    await release('antumi.github', 'github')
    expect((await plugins.installRecommended('antumi.github')).scanned).toBeUndefined()
    await release('antumi.jira', 'jira')
    // The snapshot's unpinned entries install as the recommended list did.
    expect(await plugins.installMarket('antumi.jira')).toMatchObject({ origin: { kind: 'github', repository: 'flyhero/antumi-plugins', tagPrefix: 'jira-v' } })
    expect(plugins.list().find((plugin) => plugin.id === 'antumi.jira')?.scanned).toBeUndefined()
    const pointer = await readFile(pointerFile(), 'utf8')
    const two = await marketRelease('1.1.0')
    const fetch = serveMarket([two.entry], [two])
    await restart()
    expect(JSON.parse(pointer).plugins[0]).not.toHaveProperty('verified')
    const checked = await plugins.checkUpdates(true)
    expect(checked.find((plugin) => plugin.id === 'antumi.github')?.update).toMatchObject({ availability: 'available', latestVersion: '1.1.0' })
    expect(fetch.mock.calls.map(([input]) => input).filter((input) => input.startsWith('https://api.github.com/repos/flyhero/antumi-plugins/releases'))).toHaveLength(1)
    expect(JSON.parse(await readFile(pointerFile(), 'utf8')).plugins.map((record: { origin: unknown }) => record.origin)).toEqual(JSON.parse(pointer).plugins.map((record: { origin: unknown }) => record.origin))
    // Its old version declared no list, so the scanned one's asks once; acceptAccess takes what was reported.
    expect(checked.find((plugin) => plugin.id === 'antumi.github')?.update?.accessAdded).toMatchObject({ network: ['https://api.github.com'] })
    expect(await plugins.update('antumi.github', true)).toMatchObject({ version: '1.1.0', scanned: { version: '1.1.0' }, origin: { kind: 'github', repository: 'flyhero/antumi-plugins', tagPrefix: 'github-v' } })
  })

  it('counts a version installed another way as scanned only when its files are the very ones the market pinned', async () => {
    const one = await marketRelease('1.0.0')
    const from = path.join(root, 'same-files')
    await mkdir(from)
    await extractPlugin(one.archive, from)
    await plugins.install({ kind: 'local', path: from })
    serveMarket([one.entry], [one])
    await plugins.market()
    // Recorded as from the old repository, so the market's entry is this plugin's.
    const saved = JSON.parse(await readFile(pointerFile(), 'utf8'))
    saved.plugins[0].origin = { kind: 'github', repository: 'flyhero/antumi-plugin-github' }
    await writeFile(pointerFile(), JSON.stringify(saved))
    await restart()
    expect(plugins.list()[0]?.scanned).toBeUndefined()
    expect(await plugins.update('antumi.github')).toMatchObject({ version: '1.0.0', scanned: { version: '1.0.0' }, origin: { repository: 'flyhero/antumi-plugins' } })
    await writeFile(path.join(root, 'plugins/antumi.github/1.0.0/behavior.json'), '{"changed":true}')
    const record = JSON.parse(await readFile(pointerFile(), 'utf8'))
    delete record.plugins[0].verified
    await writeFile(pointerFile(), JSON.stringify(record))
    await restart()
    expect((await plugins.update('antumi.github')).scanned).toBeUndefined()
  })
})
