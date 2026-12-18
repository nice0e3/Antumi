import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PetManifest, PluginManifest, PetMetadata } from '@antumi/protocol'
import rawManifest from '../../desktop/src/renderer/src/assets/pets/clay-manifest.json'
import type { ActivePlugin } from './plugin-contributor'
import { PetLibrary } from './pet-library'
import { PluginPets } from './plugin-pets'

describe('pets from plugins', () => {
  let root: string
  let states: number
  let library: PetLibrary
  let contributor: PluginPets

  const assets = new URL('../../desktop/src/renderer/src/assets/pets/', import.meta.url)
  const petFolder = async (directory: string, id: string) => {
    const manifest = PetManifest.parse({ ...rawManifest, id, rig: { ...rawManifest.rig, typing: undefined }, assets: { 'poses.webp': rawManifest.assets['poses.webp'], 'walk.webp': rawManifest.assets['walk.webp'], 'face.webp': rawManifest.assets['face.webp'] } })
    await mkdir(directory, { recursive: true })
    await writeFile(path.join(directory, 'manifest.json'), JSON.stringify(manifest))
    for (const [name, source] of [['poses.webp', 'clay.webp'], ['walk.webp', 'clay-walk.webp'], ['face.webp', 'face-textures.webp']] as const) await copyFile(new URL(source, assets), path.join(directory, name))
  }
  // pets: package path to the pet id it holds; null makes the folder a damaged pet.
  const pack = async (version: string, pets: Record<string, string | null>, id = 'demo.pack'): Promise<ActivePlugin> => {
    const directory = path.join(root, 'plugins', id, version)
    for (const [folder, petId] of Object.entries(pets)) {
      if (petId) await petFolder(path.join(directory, folder), petId)
      else { await mkdir(path.join(directory, folder), { recursive: true }); await writeFile(path.join(directory, folder, 'manifest.json'), '{}') }
    }
    return { id, version, directory, manifest: PluginManifest.parse({ id, version, engines: { antumi: '>=0.1.0' }, contributes: { pets: Object.keys(pets).map((folder) => ({ path: folder })) } }) }
  }
  const installed = () => library.state().installed.map((pet) => pet.id)

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'antumi-plugin-pets-'))
    states = 0
    library = new PetLibrary(path.join(root, 'pets'), { changed: () => { states++ } })
    await library.load()
    contributor = new PluginPets(library)
  })
  afterEach(async () => { await library.close(); await rm(root, { recursive: true, force: true }) })

  it('adds a plugin\'s pet through the same validation, owned by the plugin, and reads it like any other', async () => {
    expect(await contributor.apply(await pack('1.0.0', { 'pets/mochi': 'mochi' }))).toEqual([])
    expect(library.state().installed).toMatchObject([{ id: 'mochi', source: 'local', plugin: { id: 'demo.pack', version: '1.0.0', path: 'pets/mochi' } }])
    expect((await library.read('mochi')).manifest.id).toBe('mochi')
    // A client from before plugins drops the field and still has a valid pet record.
    expect(PetMetadata.safeParse({ ...library.state().installed[0], plugin: undefined }).success).toBe(true)
  })

  it('writes and announces nothing when the same version is applied again, even after a restart', async () => {
    const plugin = await pack('1.0.0', { 'pets/mochi': 'mochi' })
    await contributor.apply(plugin)
    const file = path.join(root, 'pets', 'installed.json')
    const before = await stat(file)
    const published = states
    await contributor.apply(plugin)
    expect(states).toBe(published)
    expect((await stat(file)).mtimeMs).toBe(before.mtimeMs)
    library = new PetLibrary(path.join(root, 'pets'), { changed: () => { states++ } })
    await library.load()
    contributor = new PluginPets(library)
    await contributor.apply(plugin)
    expect(states).toBe(published)
    expect(library.state().installed[0]?.plugin?.id).toBe('demo.pack')
  })

  it('does not take a pet whose id the user has, nor one another plugin already provides', async () => {
    const mine = path.join(root, 'mine')
    await petFolder(mine, 'mochi')
    await library.importLocal(mine)
    const skipped = await contributor.apply(await pack('1.0.0', { 'pets/mochi': 'mochi', 'pets/fern': 'fern' }))
    expect(skipped).toEqual([{ kind: 'pet', name: 'pets/mochi', reason: '你已有宠物 mochi，没有覆盖' }])
    expect(library.state().installed.find((pet) => pet.id === 'mochi')?.plugin).toBeUndefined()
    expect(installed().sort()).toEqual(['fern', 'mochi'])
    expect(await new PluginPets(library).apply(await pack('1.0.0', { 'pets/fern': 'fern' }, 'other.pack'))).toEqual([{ kind: 'pet', name: 'pets/fern', reason: '已有插件提供了宠物 fern' }])
    expect(library.state().installed.find((pet) => pet.id === 'fern')?.plugin?.id).toBe('demo.pack')
    expect(await contributor.apply(await pack('1.0.0', { 'pets/clay': 'clay' }, 'third.pack'))).toMatchObject([{ reason: '与内置宠物同名' }])
  })

  it('does not take a pet whose id the official catalog uses, installed or not', async () => {
    const skipped = await contributor.apply(await pack('1.0.0', { 'pets/moss': 'moss', 'pets/fern': 'fern' }))
    expect(skipped).toEqual([{ kind: 'pet', name: 'pets/moss', reason: '官方宠物里已经有 moss 了' }])
    expect(installed()).toEqual(['fern'])
  })

  it('skips an invalid pet with a reason without failing the plugin\'s other pets', async () => {
    const plugin = await pack('1.0.0', { 'pets/good': 'good', 'pets/bad': null })
    const manifest = PluginManifest.parse({ ...plugin.manifest, contributes: { pets: [{ path: 'pets/good' }, { path: 'pets/bad' }, { path: 'pets/missing' }, { path: '../out' }] } })
    const skipped = await contributor.apply({ ...plugin, manifest })
    expect(skipped.map((item) => item.name)).toEqual(['pets/bad', 'pets/missing', '../out'])
    expect(installed()).toEqual(['good'])
  })

  it('replaces the plugin\'s pets with exactly what a new version declares', async () => {
    await contributor.apply(await pack('1.0.0', { 'pets/mochi': 'mochi', 'pets/fern': 'fern' }))
    await contributor.apply(await pack('1.1.0', { 'pets/mochi': 'mochi', 'pets/sage': 'sage' }))
    expect(installed().sort()).toEqual(['mochi', 'sage'])
    expect(library.state().installed.find((pet) => pet.id === 'mochi')?.plugin?.version).toBe('1.1.0')
    await expect(stat(path.join(root, 'pets', 'fern'))).rejects.toThrow()
  })

  it('keeps a plugin\'s pet from being removed, replaced or reinstalled by the user, and drops it with its plugin', async () => {
    await contributor.apply(await pack('1.0.0', { 'pets/mochi': 'mochi' }))
    await expect(library.remove('mochi')).rejects.toMatchObject({ reason: 'pet-plugin-owned' })
    const mine = path.join(root, 'mine')
    await petFolder(mine, 'mochi')
    await expect(library.importLocal(mine, 'replace')).rejects.toMatchObject({ reason: 'pet-plugin-owned' })
    expect((await library.importLocal(mine, 'rename')).pet.id).toBe('mochi-2')
    await contributor.remove('other.pack')
    expect(installed()).toContain('mochi')
    await contributor.remove('demo.pack')
    expect(installed()).toEqual(['mochi-2'])
    await expect(stat(path.join(root, 'pets', 'mochi'))).rejects.toThrow()
    await contributor.apply(await pack('1.0.0', { 'pets/mochi': 'mochi' }))
    await contributor.retain(new Set(), new Set())
    expect(installed()).toEqual(['mochi-2'])
  })

  it('loads pets saved before plugins exactly as they were', async () => {
    const mine = path.join(root, 'mine')
    await petFolder(mine, 'mochi')
    await library.importLocal(mine)
    const saved = JSON.parse(await readFile(path.join(root, 'pets', 'installed.json'), 'utf8'))
    const older = new PetLibrary(path.join(root, 'pets'))
    await older.load()
    expect(older.state().installed).toEqual(saved)
    expect(older.state().installed[0]).not.toHaveProperty('plugin')
    await older.remove('mochi')
    expect(older.state().installed).toEqual([])
  })
})
