import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginInfo } from '@antumi/protocol'
import { AttachmentStore } from './attachment-store'
import { CredentialStore } from './credential-store'
import { LoginFlows } from './source-login-flow'
import { SourceConfigStore } from './source-config'
import { SourceService } from './source-service'
import { PluginService, type DevWatch } from './plugin-service'
import { PluginProcess } from './plugin-process'
import { packFixture, pluginFixture } from './plugin-fixtures'

type FakeWatcher = { directory: string; onChange: () => void; onError: (error: Error) => void; closed: boolean }

describe('plugins loaded in place from a directory', () => {
  let root: string
  let config: SourceConfigStore
  let credentials: CredentialStore
  let sources: SourceService
  let plugins: PluginService
  let watchers: FakeWatcher[]
  let changed: ReturnType<typeof vi.fn<(list: PluginInfo[]) => void>>
  const pointer = () => path.join(root, 'plugins/active.json')
  const watch: DevWatch = (directory, onChange, onError) => {
    const watcher = { directory, onChange, onError, closed: false }
    watchers.push(watcher)
    return { close: () => { watcher.closed = true } }
  }
  const open = () => watchers.filter((watcher) => !watcher.closed)
  const create = async (debounceMs = 1) => {
    const service = new PluginService(path.join(root, 'plugins'), '0.15.11', sources, config, [], changed, undefined, { watch, debounceMs })
    await service.load()
    return service
  }
  const info = (id: string) => plugins.list().find((plugin) => plugin.id === id)
  const dev = async (name: string, options: Parameters<typeof pluginFixture>[1] = {}) => {
    const directory = await realpath(await mkdtemp(path.join(root, `${name}-`)))
    await pluginFixture(directory, { source: null, pages: [{ id: 'demo', label: 'Demo', entry: 'page/index.html' }], ...options })
    return directory
  }

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'antumi-plugin-dev-'))
    watchers = []
    changed = vi.fn()
    config = new SourceConfigStore(path.join(root, 'sources.json'))
    await config.load()
    credentials = new CredentialStore(path.join(root, 'credentials.json'))
    await credentials.load()
    sources = new SourceService([], config, credentials, new LoginFlows(), {
      importedKeys: () => new Set(), importTask: () => { throw new Error('unused') }, get: () => { throw new Error('unused') }, setSnapshot: () => { throw new Error('unused') }
    }, { dismissedIssues: () => new Set(), dismissIssue: () => {}, restoreIssue: () => {} }, new AttachmentStore(root), { inboxChanged: () => {}, listChanged: () => {} })
    plugins = await create()
    plugins.setDeveloperMode(true)
  })
  afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); sources.stop(); await plugins.close(); await rm(root, { recursive: true, force: true }) })

  it('is refused while the developer switch is off', async () => {
    const directory = await dev('off')
    plugins.setDeveloperMode(false)
    await expect(plugins.installDev(directory)).rejects.toMatchObject({ reason: 'plugin-dev-disabled' })
    await expect(plugins.inspectDev(directory)).rejects.toMatchObject({ reason: 'plugin-dev-disabled' })
    await expect(plugins.reloadDev('demo.source')).rejects.toMatchObject({ reason: 'plugin-dev-disabled' })
    expect(plugins.list()).toEqual([])
  })

  it('turns a dev plugin off with the switch off, but on again only with it on', async () => {
    await plugins.installDev(await dev('toggle'))
    plugins.setDeveloperMode(false)
    expect(await plugins.setEnabled('demo.source', false)).toMatchObject({ enabled: false })
    await expect(plugins.setEnabled('demo.source', true)).rejects.toMatchObject({ reason: 'plugin-dev-disabled' })
    expect(info('demo.source')?.enabled).toBe(false)
    plugins.setDeveloperMode(true)
    expect(await plugins.setEnabled('demo.source', true)).toMatchObject({ enabled: true, problem: null })
  })

  it('holds off a dev plugin\'s contributions while its reload fails, and brings them back once it loads', async () => {
    const calls: string[] = []
    plugins.addContributor({
      kind: 'skill',
      apply: async (plugin) => { calls.push(`apply ${plugin.id}`); return [] },
      suspend: async (id) => { calls.push(`suspend ${id}`) },
      remove: async (id) => { calls.push(`remove ${id}`) },
      retain: async () => {}
    })
    const directory = await realpath(await mkdtemp(path.join(root, 'pack-')))
    await packFixture(directory)
    await plugins.installDev(directory)
    const manifest = await readFile(path.join(directory, 'manifest.json'), 'utf8')
    await writeFile(path.join(directory, 'manifest.json'), '{ not json')
    await plugins.reloadDev('demo.pack')
    expect(info('demo.pack')?.problem).toBeTruthy()
    expect(calls.at(-1)).toBe('suspend demo.pack')
    await writeFile(path.join(directory, 'manifest.json'), manifest)
    await plugins.reloadDev('demo.pack')
    expect(calls.at(-1)).toBe('apply demo.pack')
  })

  it('registers the directory itself, copies nothing and runs from it', async () => {
    const directory = await dev('place')
    const inspected = await plugins.inspectDev(directory)
    expect(inspected).toMatchObject({ id: 'demo.source', code: true })
    expect(plugins.list()).toEqual([])
    const installed = await plugins.installDev(directory)
    expect(installed).toMatchObject({ id: 'demo.source', dev: true, enabled: true, problem: null, versions: [], origin: { kind: 'local', path: directory } })
    expect(installed.scanned).toBeUndefined()
    await expect(access(path.join(root, 'plugins/demo.source'))).rejects.toThrow()
    await expect(plugins.pageCall('demo.source', 'demo', 'echo', { ok: 1 })).resolves.toEqual({ result: { ok: 1 } })
    await expect(plugins.installDev('relative/path')).rejects.toThrow('完整路径')
    // Removing it lets go of the record and leaves the author's files alone.
    await plugins.uninstall('demo.source')
    await expect(access(path.join(directory, 'manifest.json'))).resolves.toBeUndefined()
  })

  it('reloads when the manifest changes, without a new version', async () => {
    const directory = await dev('manifest')
    await plugins.installDev(directory)
    expect(open()).toHaveLength(1)
    await pluginFixture(directory, { source: null, pages: [{ id: 'demo', label: 'Demo', entry: 'page/index.html' }], extra: { name: 'Renamed' } })
    open()[0]?.onChange()
    await vi.waitFor(() => expect(info('demo.source')?.name).toBe('Renamed'))
    expect(info('demo.source')).toMatchObject({ version: '1.0.0', problem: null })
  })

  it('reloads when the entry changes, and picks the plugin up again once the build is fixed', async () => {
    const directory = await dev('entry')
    await plugins.installDev(directory)
    const entry = await readFile(path.join(directory, 'main.mjs'), 'utf8')
    await writeFile(path.join(directory, 'main.mjs'), 'process.exit(3)')
    open()[0]?.onChange()
    await vi.waitFor(() => expect(info('demo.source')?.problem).toBeTruthy())
    // Still registered, no longer serving.
    expect(info('demo.source')).toMatchObject({ enabled: true, dev: true })
    await expect(plugins.pageFiles('demo.source', 'demo')).rejects.toThrow()
    await writeFile(path.join(directory, 'main.mjs'), entry)
    open()[0]?.onChange()
    await vi.waitFor(() => expect(info('demo.source')?.problem).toBeNull())
    await expect(plugins.pageCall('demo.source', 'demo', 'echo', 2)).resolves.toEqual({ result: 2 })
  })

  it('keeps a plugin with an invalid manifest listed with the problem and recovers on the next change', async () => {
    const directory = await dev('invalid')
    await plugins.installDev(directory)
    const manifest = await readFile(path.join(directory, 'manifest.json'), 'utf8')
    await writeFile(path.join(directory, 'manifest.json'), '{ not json')
    open()[0]?.onChange()
    await vi.waitFor(() => expect(info('demo.source')?.problem).toBeTruthy())
    expect(plugins.list()).toHaveLength(1)
    await writeFile(path.join(directory, 'manifest.json'), manifest)
    await plugins.reloadDev('demo.source')
    expect(info('demo.source')?.problem).toBeNull()
  })

  it('shows a changed id as the problem instead of registering another plugin', async () => {
    const directory = await dev('rename')
    await plugins.installDev(directory)
    await pluginFixture(directory, { id: 'other.plugin', source: null, pages: [{ id: 'demo', label: 'Demo', entry: 'page/index.html' }] })
    await plugins.reloadDev('demo.source')
    expect(plugins.list().map((plugin) => plugin.id)).toEqual(['demo.source'])
    expect(info('demo.source')?.problem).toContain('other.plugin')
  })

  it('coalesces a burst of changes into one reload', async () => {
    plugins.setDeveloperMode(false)
    await plugins.close()
    plugins = await create(1000)
    plugins.setDeveloperMode(true)
    const directory = await dev('burst')
    await plugins.installDev(directory)
    const providers = vi.spyOn(PluginProcess.prototype, 'providers')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const watcher = open().at(-1)
    for (let i = 0; i < 3; i++) { watcher?.onChange(); await vi.advanceTimersByTimeAsync(400) }
    expect(providers).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    vi.useRealTimers()
    await vi.waitFor(() => expect(providers).toHaveBeenCalledTimes(1))
    await plugins.reloadDev('demo.source')
    expect(providers).toHaveBeenCalledTimes(2)
  })

  it('serves page files added after the plugin was registered, without a reload', async () => {
    const directory = await dev('pages')
    await plugins.installDev(directory)
    await writeFile(path.join(directory, 'page/extra.js'), 'x')
    expect((await plugins.pageFiles('demo.source', 'demo')).files.map((file) => file.path).sort()).toEqual(['extra.js', 'index.html'])
  })

  it('allows eight dev plugins and no more', async () => {
    for (let i = 0; i < 8; i++) {
      const directory = await realpath(await mkdtemp(path.join(root, 'pack-')))
      await packFixture(directory, { id: `demo.pack${i}` })
      await plugins.installDev(directory)
    }
    const ninth = await realpath(await mkdtemp(path.join(root, 'pack-')))
    await packFixture(ninth, { id: 'demo.ninth' })
    await expect(plugins.installDev(ninth)).rejects.toThrow('最多')
    expect(plugins.list().filter((plugin) => plugin.dev)).toHaveLength(8)
    // Data alone needs no process, and every dev plugin still has a watcher.
    expect(open()).toHaveLength(8)
  })

  it('refuses an id the other kind already holds, both ways, and offers a dev plugin no versions or updates', async () => {
    const installed = path.join(root, 'installed')
    await pluginFixture(installed, { id: 'demo.source', source: null, pages: [{ id: 'demo', label: 'Demo', entry: 'page/index.html' }] })
    await plugins.install({ kind: 'local', path: installed })
    const directory = await dev('clash')
    await expect(plugins.installDev(directory)).rejects.toThrow('卸载')
    await plugins.uninstall('demo.source')
    await plugins.installDev(directory)
    await expect(plugins.install({ kind: 'local', path: installed })).rejects.toThrow('开发中')
    const other = await dev('clash-again')
    await expect(plugins.installDev(other)).rejects.toThrow('移除')
    await expect(plugins.update('demo.source')).rejects.toThrow('开发中')
    await expect(plugins.rollback('demo.source', '1.0.0')).rejects.toThrow('开发中')
    const checked = (await plugins.checkUpdates()).find((plugin) => plugin.id === 'demo.source')
    expect(checked?.update).toBeUndefined()
    // The same directory again is a reload, not a second record.
    await plugins.installDev(directory)
    expect(plugins.list()).toHaveLength(1)
  })

  it('watches only an enabled dev plugin while the switch is on, and closes the watcher on disable, remove, switch off and close', async () => {
    plugins.setDeveloperMode(false)
    const a = await dev('a')
    await expect(plugins.installDev(a)).rejects.toThrow()
    plugins.setDeveloperMode(true)
    await plugins.installDev(a)
    expect(open()).toHaveLength(1)
    await plugins.setEnabled('demo.source', false)
    expect(open()).toHaveLength(0)
    await plugins.setEnabled('demo.source', true)
    expect(open()).toHaveLength(1)
    plugins.setDeveloperMode(false)
    expect(open()).toHaveLength(0)
    // Still listed and running, only no longer followed.
    expect(info('demo.source')).toMatchObject({ dev: true, enabled: true })
    plugins.setDeveloperMode(true)
    expect(open()).toHaveLength(1)
    await plugins.uninstall('demo.source')
    expect(open()).toHaveLength(0)
    await plugins.installDev(a)
    expect(open()).toHaveLength(1)
    await plugins.close()
    expect(open()).toHaveLength(0)
  })

  it('keeps a dev record across a restart, saved so that an older core leaves it alone, and follows the files', async () => {
    const directory = await dev('restart')
    await plugins.installDev(directory)
    const saved = JSON.parse(await readFile(pointer(), 'utf8'))
    // No versions: an older core cannot read the record, keeps it as it is and never loads it.
    expect(saved.plugins).toEqual([expect.objectContaining({ dev: true, enabled: true, origin: { kind: 'local', path: directory } })])
    expect(saved.plugins[0]).not.toHaveProperty('versions')
    await plugins.close()
    // Edited while core was not running.
    await pluginFixture(directory, { source: null, pages: [{ id: 'demo', label: 'Demo', entry: 'page/index.html' }], extra: { name: 'Edited' } })
    plugins = await create()
    expect(info('demo.source')).toMatchObject({ dev: true, name: 'Edited', problem: null })
    expect(open()).toHaveLength(0)
    plugins.setDeveloperMode(true)
    expect(open()).toHaveLength(1)
    await expect(plugins.pageCall('demo.source', 'demo', 'echo', 1)).resolves.toEqual({ result: 1 })
    // A restart with the directory gone lists the plugin with the problem and keeps the record.
    await plugins.close()
    await rm(directory, { recursive: true })
    plugins = await create()
    expect(info('demo.source')?.problem).toBeTruthy()
    expect(JSON.parse(await readFile(pointer(), 'utf8')).plugins).toHaveLength(1)
  })

  it('leaves installed plugins and unreadable records as they were', async () => {
    const installed = path.join(root, 'installed')
    await pluginFixture(installed, { id: 'demo.source' })
    await plugins.install({ kind: 'local', path: installed })
    await plugins.close()
    const before = JSON.parse(await readFile(pointer(), 'utf8'))
    before.plugins.push({ from: 'a newer core' })
    await writeFile(pointer(), JSON.stringify(before))
    plugins = await create()
    const directory = await dev('mixed', { id: 'demo.other' })
    plugins.setDeveloperMode(true)
    await plugins.installDev(directory)
    const after = JSON.parse(await readFile(pointer(), 'utf8'))
    expect(after.plugins[0]).toEqual(before.plugins[0])
    expect(after.plugins.at(-1)).toEqual({ from: 'a newer core' })
    expect(after.plugins).toHaveLength(3)
    await mkdir(path.join(root, 'unused'), { recursive: true })
  })
})
