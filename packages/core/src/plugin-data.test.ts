import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as privateFiles from '@antumi/protocol/node'
import { MAX_PLUGIN_STORAGE_VALUE } from '@antumi/protocol'
import { PluginData } from './plugin-data'
import { backendService, pluginFixture } from './plugin-fixtures'

describe('plugin data', () => {
  let root: string
  beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'antumi-plugin-data-')) })
  afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }) })

  it('keeps values across a restart, written whole and owner-only', async () => {
    const data = new PluginData(root)
    await data.set('demo.plugin', 'b', { list: [1, 2] })
    await data.set('demo.plugin', 'a', 'text')
    await data.set('demo.plugin', 'a', null)
    expect(await data.delete('demo.plugin', 'missing')).toBe(false)
    const file = path.join(root, 'demo.plugin', 'storage.json')
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(await readdir(path.join(root, 'demo.plugin'))).toEqual(['storage.json'])
    const again = new PluginData(root)
    expect(await again.get('demo.plugin', 'a')).toBeNull()
    expect(await again.get('demo.plugin', 'b')).toEqual({ list: [1, 2] })
    expect(await again.get('demo.plugin', 'c')).toBeUndefined()
    expect(await again.keys('demo.plugin')).toEqual(['a', 'b'])
    expect(await again.keys('demo.plugin', 'b')).toEqual(['b'])
    expect(await again.keys('other.plugin')).toEqual([])
  })

  it('keeps what was there when a write fails', async () => {
    const data = new PluginData(root)
    await data.set('demo.plugin', 'a', 1)
    vi.spyOn(privateFiles, 'writePrivateJson').mockRejectedValueOnce(new Error('disk full'))
    await expect(data.set('demo.plugin', 'a', 2)).rejects.toThrow('disk full')
    expect(await data.get('demo.plugin', 'a')).toBe(1)
    expect(JSON.parse(await readFile(path.join(root, 'demo.plugin', 'storage.json'), 'utf8'))).toEqual({ version: 1, entries: { a: 1 } })
  })

  it('holds the whole store to 1 MiB, counting a replaced value once', async () => {
    const data = new PluginData(root)
    // A value at its limit, quotes included: fifteen fit and the sixteenth's key tips it over.
    const value = 'x'.repeat(MAX_PLUGIN_STORAGE_VALUE - 2)
    for (let index = 0; index < 15; index++) await data.set('demo.plugin', `k${index}`, value)
    await expect(data.set('demo.plugin', 'k15', value)).rejects.toMatchObject({ code: 'storage-full' })
    await data.set('demo.plugin', 'k0', value)
    await data.delete('demo.plugin', 'k0')
    await data.set('demo.plugin', 'k15', value)
  })

  it('says whether a plugin has data, from its store or its own files', async () => {
    const data = new PluginData(root)
    const changes = vi.fn()
    data.watch(changes)
    expect(data.hasData('demo.plugin')).toBe(false)
    await data.set('demo.plugin', 'a', 1)
    expect(data.hasData('demo.plugin')).toBe(true)
    await data.delete('demo.plugin', 'a')
    expect(data.hasData('demo.plugin')).toBe(false)
    expect(changes).toHaveBeenCalledTimes(2)
    const files = await data.filesDirectory('demo.plugin')
    expect(files).toBe(path.join(root, 'demo.plugin', 'files'))
    await data.refresh(['demo.plugin'])
    expect(data.hasData('demo.plugin')).toBe(false)
    await writeFile(path.join(files, 'cache.db'), 'x')
    await data.refresh(['demo.plugin'])
    expect(data.hasData('demo.plugin')).toBe(true)
    await data.remove('demo.plugin')
    expect(data.hasData('demo.plugin')).toBe(false)
    await expect(stat(path.join(root, 'demo.plugin'))).rejects.toThrow()
  })
})

describe('plugin data through the plugin service', () => {
  let root: string
  let backend: Awaited<ReturnType<typeof backendService>>
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'antumi-plugin-data-service-'))
    backend = await backendService(root)
  })
  afterEach(async () => { await backend.close(); await rm(root, { recursive: true, force: true }) })

  const page = { id: 'demo', label: 'Demo', entry: 'page/index.html' }
  const install = async (version = '1.0.0') => {
    const from = path.join(root, `input-${version}`)
    await pluginFixture(from, { source: null, version, pages: [page], behavior: { echoContext: true } })
    return backend.plugins.install({ kind: 'local', path: from })
  }

  it('gives a page call its data directory, keeps the data across an update and deletes it only when asked', async () => {
    const info = await install()
    expect(info.hasData).toBe(false)
    const { result } = await backend.plugins.pageCall(info.id, 'demo', 'echo', null, undefined, 'en')
    expect(result).toEqual({ settings: {}, secrets: {}, locale: 'en', dataDir: path.join(root, 'plugin-data', info.id, 'files') })
    await backend.data.set(info.id, 'kept', true)
    expect(backend.plugins.list()[0]?.hasData).toBe(true)
    await install('1.1.0')
    expect(await backend.data.get(info.id, 'kept')).toBe(true)
    await backend.plugins.uninstall(info.id)
    expect(await backend.data.get(info.id, 'kept')).toBe(true)
    await install()
    expect(backend.plugins.list()[0]?.hasData).toBe(true)
    await backend.plugins.uninstall(info.id, true)
    await expect(stat(path.join(root, 'plugin-data', info.id))).rejects.toThrow()
  })

  it('gives a plugin under development the same data directory', async () => {
    backend.plugins.setDeveloperMode(true)
    const directory = path.join(root, 'dev')
    await mkdir(directory)
    const manifest = await pluginFixture(directory, { source: null, pages: [page], behavior: { echoContext: true } })
    await backend.plugins.installDev(directory)
    const { result } = await backend.plugins.pageCall(manifest.id, 'demo', 'echo', null)
    expect(result).toMatchObject({ dataDir: path.join(root, 'plugin-data', manifest.id, 'files') })
    await writeFile(path.join(root, 'plugin-data', manifest.id, 'files', 'notes.txt'), 'x')
    // As the plugin would have during its call: the next call's end notices it.
    await backend.plugins.pageCall(manifest.id, 'demo', 'echo', null)
    await vi.waitFor(() => expect(backend.plugins.list()[0]?.hasData).toBe(true))
  })
})
