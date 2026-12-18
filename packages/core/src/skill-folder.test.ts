import { execFileSync } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SkillActivation } from '@antumi/protocol'
import { SkillsLibrary } from './skills-library'

describe('importing a skill folder', () => {
  let root: string
  let folder: string
  let home: string
  let library: SkillsLibrary
  const manifest = '---\nname: notes\ndescription: Take notes.\n---\n'

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-skill-folder-')))
    home = path.join(root, 'home', 'skills')
    folder = path.join(root, 'My notes')
    mkdirSync(folder)
    writeFileSync(path.join(folder, 'SKILL.md'), manifest)
    library = new SkillsLibrary(home, () => {})
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('imports only the selected skill and its resources, without enabling it or touching the source', async () => {
    mkdirSync(path.join(folder, 'references', 'docs'), { recursive: true })
    writeFileSync(path.join(folder, 'references', 'docs', 'intro.md'), 'Intro')
    mkdirSync(path.join(folder, 'scripts'))
    writeFileSync(path.join(folder, 'scripts', 'run me.sh'), 'echo notes', { mode: 0o755 })
    writeFileSync(path.join(folder, 'scripts', '.env'), 'private')
    mkdirSync(path.join(folder, 'assets'))
    writeFileSync(path.join(folder, 'assets', '图.png'), Buffer.from([0, 255, 10]))
    mkdirSync(path.join(folder, 'skills'))
    writeFileSync(path.join(folder, 'skills', 'SKILL.md'), manifest.replace('notes', 'other'))
    writeFileSync(path.join(folder, 'private.txt'), 'private')
    symlinkSync(root, path.join(folder, 'references', 'outside'), 'junction')
    const before = readdirSync(folder).sort()
    const repo = await library.importFolder(folder)
    expect(repo).toMatchObject({ id: 'local-my-notes', url: folder, skills: [{ name: 'notes', dir: '.', problem: null }], activation: { mode: 'selected', skills: [], agents: null } })
    await expect(library.importFolder(folder + path.sep)).rejects.toMatchObject({ reason: 'skills-already-installed' })
    await expect(library.install(folder)).rejects.toMatchObject({ reason: 'skills-invalid-url' })
    expect(await library.readme(repo.id)).toBe(manifest)
    expect(await library.bundleForAgent('codex')).toBeNull()
    const bundle = await library.bundleFor([{ repo: repo.id, skill: 'notes' }])
    for (const layout of ['skills', '.agents/skills']) {
      const dir = path.join(bundle!.dir, layout, 'notes')
      expect(readdirSync(dir).sort()).toEqual(['SKILL.md', 'assets', 'references', 'scripts'])
      expect(readdirSync(path.join(dir, 'references'))).toEqual(['docs'])
      expect(readFileSync(path.join(dir, 'references', 'docs', 'intro.md'), 'utf8')).toBe('Intro')
      expect(readdirSync(path.join(dir, 'scripts'))).toEqual(['run me.sh'])
      if (process.platform !== 'win32') expect(statSync(path.join(dir, 'scripts', 'run me.sh')).mode & 0o100).toBeTruthy()
      expect(readFileSync(path.join(dir, 'assets', '图.png'))).toEqual(Buffer.from([0, 255, 10]))
    }
    await library.remove(repo.id)
    expect(existsSync(bundle!.dir)).toBe(false)
    expect(readdirSync(folder).sort()).toEqual(before)
    expect(readFileSync(path.join(folder, 'SKILL.md'), 'utf8')).toBe(manifest)
  })

  it('preserves previewed bytes, selection and rollback through Git cleanup and restarts', async () => {
    mkdirSync(path.join(folder, 'scripts'))
    const script = path.join(folder, 'scripts', 'run')
    writeFileSync(script, 'v1')
    const repo = await library.importFolder(folder)
    const activation: SkillActivation = { mode: 'selected', skills: ['notes'], agents: ['codex'] }
    await library.setActivation(repo.id, activation)
    expect((await library.checkUpdate(repo.id)).latest).toBe(repo.commit)
    writeFileSync(script, 'v2')
    const preview = await library.checkUpdate(repo.id)
    expect(preview).toMatchObject({ current: repo.commit, behind: 1, changes: [{ name: 'notes', kind: 'changed' }] })
    writeFileSync(script, 'v3')
    const bundled = async () => readFileSync(path.join((await library.bundleForAgent('codex'))!.dir, 'skills', 'notes', 'scripts', 'run'), 'utf8')
    expect(await bundled()).toBe('v1')
    expect(await library.update(repo.id, preview.latest)).toMatchObject({ activation })
    await library.checkUpdate(repo.id)
    renameSync(folder, path.join(root, 'moved'))
    const prune = () => execFileSync('git', ['-C', path.join(home, 'repos', repo.id), '-c', 'gc.reflogExpire=now', 'gc', '--prune=now'])
    prune()
    library = new SkillsLibrary(home, () => {})
    await library.load()
    await expect(library.checkUpdate(repo.id)).rejects.toMatchObject({ reason: 'skills-folder-unreadable' })
    expect(await bundled()).toBe('v2')
    expect(await library.bundleForAgent('claude')).toBeNull()
    expect(await library.rollback(repo.id)).toMatchObject({ commit: repo.commit, activation })
    expect(await bundled()).toBe('v1')
    prune()
    expect(await library.rollback(repo.id)).toMatchObject({ commit: preview.latest, activation })
    expect(await bundled()).toBe('v2')
  })

  it('requires a root manifest and keeps invalid or oversized folders out of the library', async () => {
    await expect(library.importFolder('relative')).rejects.toMatchObject({ reason: 'skills-invalid-folder' })
    await expect(library.importFolder(root)).rejects.toMatchObject({ reason: 'skills-invalid-folder' })
    expect(existsSync(home)).toBe(false)
    mkdirSync(path.join(root, 'collection'))
    renameSync(folder, path.join(root, 'collection', 'notes'))
    await expect(library.importFolder(path.join(root, 'collection'))).rejects.toMatchObject({ reason: 'skills-invalid-folder' })
    mkdirSync(folder)
    writeFileSync(path.join(folder, 'SKILL.md'), '---\nname: notes\n---\n')
    await expect(library.importFolder(folder)).rejects.toMatchObject({ reason: 'skills-none-found', message: expect.stringContaining('缺少 description') })
    truncateSync(path.join(folder, 'SKILL.md'), 16 * 1024 * 1024 + 1)
    await expect(library.importFolder(folder)).rejects.toMatchObject({ reason: 'skills-too-large' })
    expect(library.list()).toEqual([])
    expect(readdirSync(path.join(home, 'repos'))).toEqual([])
  })

  it('checks name conflicts and confirms a rename before dropping an enabled skill', async () => {
    const repo = await library.importFolder(folder)
    const activation: SkillActivation = { mode: 'selected', skills: ['notes'], agents: ['codex'] }
    await library.setActivation(repo.id, activation)
    const other = path.join(root, 'other')
    mkdirSync(other)
    writeFileSync(path.join(other, 'SKILL.md'), manifest)
    const second = await library.importFolder(other)
    await expect(library.setActivation(second.id, activation)).rejects.toMatchObject({ reason: 'skills-name-conflict' })
    writeFileSync(path.join(folder, 'SKILL.md'), manifest.replace('name: notes', 'name: journal'))
    const preview = await library.checkUpdate(repo.id)
    await expect(library.update(repo.id, preview.latest)).rejects.toMatchObject({ reason: 'skills-update-confirmation' })
    expect((await library.update(repo.id, preview.latest, true)).activation?.skills).toEqual([])
    expect((await library.rollback(repo.id)).activation).toEqual(activation)
  })

  it.skipIf(process.platform === 'win32')('never follows a file symlink, including SKILL.md itself', async () => {
    mkdirSync(path.join(folder, 'assets'))
    symlinkSync(path.join(folder, 'SKILL.md'), path.join(folder, 'assets', 'link'))
    const repo = await library.importFolder(folder)
    const bundle = await library.bundleFor([{ repo: repo.id, skill: 'notes' }])
    expect(existsSync(path.join(bundle!.dir, 'skills', 'notes', 'assets', 'link'))).toBe(false)
    const elsewhere = path.join(root, 'elsewhere')
    mkdirSync(elsewhere)
    symlinkSync(path.join(folder, 'SKILL.md'), path.join(elsewhere, 'SKILL.md'))
    await expect(library.importFolder(elsewhere)).rejects.toMatchObject({ reason: 'skills-invalid-folder' })
  })

  it('refuses a linked manifest and a source redirected to another skill after installation', async () => {
    const repo = await library.importFolder(folder)
    const elsewhere = path.join(root, 'elsewhere')
    mkdirSync(elsewhere)
    linkSync(path.join(folder, 'SKILL.md'), path.join(elsewhere, 'SKILL.md'))
    await expect(library.importFolder(elsewhere)).rejects.toMatchObject({ reason: 'skills-invalid-folder' })
    renameSync(folder, path.join(root, 'original'))
    symlinkSync(elsewhere, folder, 'junction')
    await expect(library.checkUpdate(repo.id)).rejects.toMatchObject({ reason: 'skills-invalid-folder' })
    expect(library.list()).toEqual([repo])
  })
})
