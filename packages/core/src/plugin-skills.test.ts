import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PluginManifest, SkillRepo, type SkillActivation } from '@antumi/protocol'
import type { ActivePlugin } from './plugin-contributor'
import { PluginSkills } from './plugin-skills'
import { SkillsLibrary } from './skills-library'

describe('skills from plugins', () => {
  let root: string
  let changes: number
  let library: SkillsLibrary
  let contributor: PluginSkills

  const home = () => path.join(root, 'home')
  // A package of data alone with the skills named; each folder holds a SKILL.md and one more file.
  const pack = (version: string, skills: Record<string, string>, id = 'demo.pack'): ActivePlugin => {
    const directory = path.join(root, 'plugins', id, version)
    for (const [name, text] of Object.entries(skills)) {
      mkdirSync(path.join(directory, 'skills', name), { recursive: true })
      writeFileSync(path.join(directory, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: Does ${name}\n---\n${text}`)
      writeFileSync(path.join(directory, 'skills', name, 'notes.txt'), `notes ${text}`)
    }
    const manifest = PluginManifest.parse({
      id, version, name: '评审包', engines: { antumi: '>=0.1.0' },
      contributes: { skills: Object.keys(skills).map((name) => ({ path: `skills/${name}` })) }
    })
    return { id, version, directory, manifest }
  }
  const entries = () => library.list().filter((repo) => repo.pluginId !== undefined)
  const activate = (activation: SkillActivation) => library.setActivation(entries()[0]?.id ?? '', activation)

  beforeEach(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-plugin-skills-'))
    changes = 0
    library = new SkillsLibrary(path.join(home(), 'skills'), () => { changes++ })
    await library.load()
    contributor = new PluginSkills(library)
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('adds a plugin\'s skills as one entry owned by it, which an older client still parses', async () => {
    expect(await contributor.apply(pack('1.0.0', { review: 'Review.', lint: 'Lint.' }))).toEqual([])
    expect(entries()).toHaveLength(1)
    const entry = entries()[0]
    expect(entry).toMatchObject({ id: 'plugin-demo-pack', url: 'plugin:demo.pack', previousCommit: null, plugin: { name: '评审包', version: '1.0.0' }, pluginId: 'demo.pack', activation: { mode: 'selected', skills: [], agents: null } })
    expect(entry?.skills.map((skill) => [skill.name, skill.dir, skill.problem])).toEqual([['lint', 'lint', null], ['review', 'review', null]])
    // Without the optional field, as a client from before plugins reads it.
    const { pluginId: _, ...older } = SkillRepo.parse(entry)
    expect(SkillRepo.safeParse(older).success).toBe(true)
    expect(SkillRepo.safeParse({ ...entry, pluginId: undefined }).success).toBe(true)
    expect(changes).toBe(1)
  })

  it('writes and announces nothing when the same version is applied again', async () => {
    const plugin = pack('1.0.0', { review: 'Review.' })
    await contributor.apply(plugin)
    const lock = readFileSync(path.join(home(), 'skills', 'skills.json'), 'utf8')
    await contributor.apply(plugin)
    await contributor.apply({ ...plugin, manifest: { ...plugin.manifest } })
    expect(changes).toBe(1)
    expect(readFileSync(path.join(home(), 'skills', 'skills.json'), 'utf8')).toBe(lock)
    // After a restart the library loads what it saved and still finds nothing to do.
    const again = new SkillsLibrary(path.join(home(), 'skills'), () => { changes++ })
    await again.load()
    await new PluginSkills(again).apply(plugin)
    expect(changes).toBe(1)
  })

  it('keeps the user\'s activation through an update for the skills that remain, and replaces the files', async () => {
    await contributor.apply(pack('1.0.0', { review: 'Old.', lint: 'Lint.' }))
    await activate({ mode: 'selected', skills: ['review', 'lint'], agents: ['claude'] })
    const before = entries()[0]
    await contributor.apply(pack('1.1.0', { review: 'New.', format: 'Format.' }))
    const after = entries()[0]
    expect(entries()).toHaveLength(1)
    expect(after).toMatchObject({ id: before?.id, installedAt: before?.installedAt, plugin: { version: '1.1.0' }, activation: { mode: 'selected', skills: ['review'], agents: ['claude'] } })
    expect(after?.commit).not.toBe(before?.commit)
    expect(after?.skills.map((skill) => skill.name)).toEqual(['format', 'review'])
    expect(readFileSync(path.join(home(), 'skills', 'repos', after?.id ?? '', 'review', 'SKILL.md'), 'utf8')).toContain('New.')
    expect(existsSync(path.join(home(), 'skills', 'repos', after?.id ?? '', 'lint'))).toBe(false)
  })

  it('gives every agent the activated plugin skills through the same bundle', async () => {
    await contributor.apply(pack('1.0.0', { review: 'Review.', lint: 'Lint.' }))
    expect(await library.bundleForAgent('claude')).toBeNull()
    await activate({ mode: 'selected', skills: ['review'], agents: null })
    const bundle = await library.bundleForAgent('claude')
    expect(bundle?.skills).toEqual([{ repo: 'plugin-demo-pack', skill: 'review' }])
    const skill = path.join(bundle?.dir ?? '', 'skills', 'review')
    expect(readFileSync(path.join(skill, 'SKILL.md'), 'utf8')).toContain('Review.')
    expect(readFileSync(path.join(skill, 'notes.txt'), 'utf8')).toBe('notes Review.')
    expect(existsSync(path.join(bundle?.dir ?? '', '.agents', 'skills', 'review', 'SKILL.md'))).toBe(true)
    expect(existsSync(path.join(bundle?.dir ?? '', 'skills', 'lint'))).toBe(false)
    // A feature asking for the skill by name gets it too.
    expect((await library.bundleFor([{ repo: 'plugin-demo-pack', skill: 'lint' }]))?.skills).toHaveLength(1)
  })

  it('refuses to update, roll back, check or remove a plugin\'s entry, and lets the user choose what is on', async () => {
    await contributor.apply(pack('1.0.0', { review: 'Review.' }))
    const id = entries()[0]?.id ?? ''
    for (const run of [() => library.update(id, 'a'.repeat(40)), () => library.rollback(id), () => library.checkUpdate(id), () => library.remove(id)]) {
      await expect(run()).rejects.toMatchObject({ reason: 'skills-plugin-owned' })
    }
    expect(await library.readme(id)).toBeNull()
    expect((await activate({ mode: 'all', skills: [], agents: ['claude'] })).activation?.mode).toBe('all')
    expect(entries()).toHaveLength(1)
  })

  it('drops the entry, its files and its bundles with the plugin, or when core finds the plugin gone', async () => {
    const plugin = pack('1.0.0', { review: 'Review.' })
    await contributor.apply(plugin)
    await activate({ mode: 'all', skills: [], agents: null })
    const bundle = await library.bundleForAgent('claude')
    await contributor.remove('other.plugin')
    expect(entries()).toHaveLength(1)
    await contributor.remove('demo.pack')
    expect(entries()).toEqual([])
    expect(existsSync(path.join(home(), 'skills', 'repos', 'plugin-demo-pack'))).toBe(false)
    expect(existsSync(bundle?.dir ?? '')).toBe(false)
    await contributor.apply(plugin)
    await contributor.retain(new Set(['demo.pack']), new Set(['demo.pack']))
    expect(entries()).toHaveLength(1)
    await contributor.retain(new Set(), new Set())
    expect(entries()).toEqual([])
  })

  it('keeps the activation through disable and enable, gone from the library and the agents meanwhile, and forgets it on uninstall', async () => {
    const plugin = pack('1.0.0', { review: 'Review.', lint: 'Lint.' })
    await contributor.apply(plugin)
    await activate({ mode: 'selected', skills: ['review'], agents: ['claude'] })
    await contributor.suspend('demo.pack')
    expect(entries()).toEqual([])
    expect(await library.bundleForAgent('claude')).toBeNull()
    // Across a restart too.
    library = new SkillsLibrary(path.join(home(), 'skills'), () => { changes++ })
    await library.load()
    contributor = new PluginSkills(library)
    await contributor.apply(plugin)
    expect(entries()[0]?.activation).toEqual({ mode: 'selected', skills: ['review'], agents: ['claude'] })
    expect(JSON.parse(readFileSync(path.join(home(), 'skills', 'skills.json'), 'utf8')).held).toBeUndefined()
    await contributor.suspend('demo.pack')
    await contributor.remove('demo.pack')
    await contributor.apply(plugin)
    expect(entries()[0]?.activation).toEqual({ mode: 'selected', skills: [], agents: null })
  })

  it('suspends a plugin installed but off when core retains, keeping its activation', async () => {
    const plugin = pack('1.0.0', { review: 'Review.' })
    await contributor.apply(plugin)
    await activate({ mode: 'all', skills: [], agents: null })
    await contributor.retain(new Set(['demo.pack']), new Set())
    expect(entries()).toEqual([])
    await contributor.apply(plugin)
    expect(entries()[0]?.activation?.mode).toBe('all')
  })

  it('skips one bad skill with a reason and still takes the others', async () => {
    const plugin = pack('1.0.0', { review: 'Review.' })
    mkdirSync(path.join(plugin.directory, 'skills', 'broken'), { recursive: true })
    writeFileSync(path.join(plugin.directory, 'skills', 'broken', 'SKILL.md'), 'no frontmatter')
    mkdirSync(path.join(plugin.directory, 'empty'))
    const manifest = PluginManifest.parse({ ...plugin.manifest, contributes: { skills: [{ path: 'skills/review' }, { path: 'skills/broken' }, { path: 'empty' }, { path: 'missing' }, { path: '../outside' }] } })
    const skipped = await contributor.apply({ ...plugin, manifest })
    expect(skipped.map((item) => item.name)).toEqual(['skills/broken', 'empty', 'missing', '../outside'])
    expect(skipped.every((item) => item.kind === 'skill' && item.reason.length > 0)).toBe(true)
    expect(entries()[0]?.skills.map((skill) => skill.name)).toEqual(['review'])
  })

  it('keeps a plugin\'s skills out of a package that leads out through a link', async () => {
    const plugin = pack('1.0.0', { review: 'Review.' })
    const outside = path.join(root, 'outside')
    mkdirSync(path.join(outside, 'sneaky'), { recursive: true })
    writeFileSync(path.join(outside, 'sneaky', 'SKILL.md'), '---\nname: sneaky\ndescription: x\n---\n')
    const { symlinkSync } = await import('node:fs')
    symlinkSync(path.join(outside, 'sneaky'), path.join(plugin.directory, 'skills', 'sneaky'))
    const manifest = PluginManifest.parse({ ...plugin.manifest, contributes: { skills: [{ path: 'skills/review' }, { path: 'skills/sneaky' }] } })
    expect((await contributor.apply({ ...plugin, manifest })).map((item) => item.name)).toEqual(['skills/sneaky'])
  })

  it('loads a skills lock saved before plugins exactly as it was', async () => {
    const saved = { version: 1, repos: [{ id: 'kepano-obsidian-skills', url: 'https://github.com/kepano/obsidian-skills', commit: 'a'.repeat(40), previousCommit: null, installedAt: 1, updatedAt: 2, plugin: null, skills: [{ name: 'notes', description: 'Notes', dir: 'skills/notes', problem: null }], activation: { mode: 'all', skills: [], agents: null } }] }
    mkdirSync(path.join(home(), 'older'), { recursive: true })
    writeFileSync(path.join(home(), 'older', 'skills.json'), JSON.stringify(saved))
    const older = new SkillsLibrary(path.join(home(), 'older'), () => {})
    await older.load()
    expect(older.list()).toEqual(saved.repos)
    expect(older.list()[0]).not.toHaveProperty('pluginId')
  })
})
