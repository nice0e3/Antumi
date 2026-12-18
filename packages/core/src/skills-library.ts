import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import path from 'node:path'
import { z } from 'zod'
import { AGENT_KINDS, activatedSkillNames, agentDescriptor, skillNameConflicts, skillRepositoryUrl, SkillActivation, SkillRepo, SkillRepoId, type AgentKind, type RecommendedSkillRepo, type SkillEntry, type SkillRef, type SkillUpdateCheck } from '@antumi/protocol'
import { readJsonIfExists, writePrivateJson } from '@antumi/protocol/node'
import { writeGit } from './git-repository'
import { git, gitBytesOrNull, gitOrNull } from './git-changes'
import { Rejection } from './rejection'
import { buildBundle, MAX_BUNDLE_BYTES, moveDir, removeBundlesOf, reposDir, safeSkillSegments, type SkillBundle, type SkillMaterializer } from './skill-bundle'
import { decodeSkillText, normalizeSkillMarkdown, readPluginManifest, scanSkills, type SkillSource } from './skill-manifest'
import { RECOMMENDED_SKILL_REPOS } from './skills-recommended'
import { skillUpdateChanges } from './skill-update'
import { skillFolder, snapshotSkillFolder } from './skill-folder'

// held: the activation of a disabled plugin's skills, by plugin id, for when it is turned on again.
const Lock = z.object({ version: z.literal(1), repos: z.array(SkillRepo), held: z.record(z.string(), SkillActivation).optional() })
const rollbackRef = (commit: string) => `refs/antumi/rollback/${commit}`
const README_LIMIT = 16 * 1024
const MAX_METADATA_BYTES = 16 * 1024 * 1024
// A UTF-16 manifest can use twice the bytes it occupies in the bundle.
const MAX_SKILL_MARKDOWN_BYTES = MAX_BUNDLE_BYTES + 4
const skillAgents = () => AGENT_KINDS.filter((agent) => agentDescriptor(agent).capabilities.skills)

type CommitBlob = { sha: string; size: number; executable: boolean }
type CommitTree = { folders: Map<string, string[]>; blobs: Map<string, CommitBlob> }

async function loadCommitTree(dir: string, commit: string): Promise<CommitTree> {
  const listing = await git(dir, ['ls-tree', '-r', '-t', '-l', '-z', commit]).catch(() => {
    throw new Rejection('skills-corrupt', '无法读取技能提交目录')
  })
  const folders = new Map<string, string[]>()
  const blobs = new Map<string, CommitBlob>()
  for (const record of listing.split('\0')) {
    if (!record) continue
    const tab = record.indexOf('\t')
    if (tab < 0) continue
    const [mode, type, sha, rawSize] = record.slice(0, tab).trim().split(/\s+/)
    const entryPath = record.slice(tab + 1)
    if (!entryPath) continue
    if (mode === '040000' && type === 'tree' && safeSkillSegments(entryPath)) {
      const slash = entryPath.lastIndexOf('/')
      const parent = slash < 0 ? '.' : entryPath.slice(0, slash)
      const name = slash < 0 ? entryPath : entryPath.slice(slash + 1)
      const list = folders.get(parent)
      if (list) list.push(name)
      else folders.set(parent, [name])
    } else if ((mode === '100644' || mode === '100755') && type === 'blob' && sha) {
      // Regular files only: symlink blobs (120000) and submodules (160000) stay out of scans and bundles.
      const size = Number(rawSize)
      if (Number.isSafeInteger(size) && size >= 0) blobs.set(entryPath, { sha, size, executable: mode === '100755' })
    }
  }
  return { folders, blobs }
}

async function readBlob(dir: string, blob: CommitBlob): Promise<Buffer> {
  const bytes = await gitBytesOrNull(dir, ['cat-file', 'blob', blob.sha], Math.max(1, blob.size))
  if (bytes?.byteLength !== blob.size) throw new Rejection('skills-corrupt', '无法读取技能提交内容')
  return bytes
}

// A repository's owner and name, or an imported folder's basename, as a slug.
export function skillRepoId(url: string): string {
  const parts = path.isAbsolute(url) ? ['local', path.basename(url)] : new URL(url).pathname.split('/').filter(Boolean)
  const slug = parts.slice(-2).join('-').replace(/\.git$/i, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
  return SkillRepoId.safeParse(slug).success ? slug : 'skills'
}

// Agent Skills from repositories or folders, each pinned at a commit the user moves on purpose, and the
// bundles agents are given from them. Changes run one at a time: an update and a build at once
// must use a stable pin and catalog.
export class SkillsLibrary {
  private repos: SkillRepo[] = []
  private held: Record<string, SkillActivation> = {}
  private chain: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly root: string,
    private readonly changed: (repos: readonly SkillRepo[]) => void,
    // Tests clone local Git repositories. User-supplied Git URLs are HTTPS only.
    private readonly options: { allowFileUrls?: boolean; legacySkills?: () => readonly SkillRef[] } = {}
  ) {}

  private get lockFile(): string { return path.join(this.root, 'skills.json') }
  private repoDir(id: string): string { return path.join(reposDir(this.root), id) }

  async load(): Promise<void> {
    try {
      const raw = await readJsonIfExists(this.lockFile)
      const parsed = raw === undefined ? null : Lock.safeParse(raw)
      if (parsed && !parsed.success) console.error(`[antumi-core] ${this.lockFile} is not a skills lock; ignoring it until a skill is installed`)
      this.repos = parsed?.success ? parsed.data.repos : []
      this.held = parsed?.success ? parsed.data.held ?? {} : {}
      // The lock is authoritative after a process exit between moving HEAD and saving the pin.
      for (const repo of this.repos) {
        if (repo.pluginId !== undefined) continue
        const dir = this.repoDir(repo.id)
        if ((await gitOrNull(dir, ['rev-parse', 'HEAD'])) !== repo.commit) {
          await this.pin(dir, repo.commit).catch((error: unknown) => console.error('[antumi-core] cannot restore skill pin:', repo.id, error))
        }
      }
    } catch (error) {
      console.error(`[antumi-core] cannot read ${this.lockFile}:`, error instanceof Error ? error.message : error)
      this.repos = []
    }
    // Copies a crash cut short; in turn with installs, which are the only writers of them.
    void this.serially(() => this.sweepTemporary())
  }

  private async sweepTemporary(): Promise<void> {
    const names = await readdir(reposDir(this.root)).catch(() => [])
    for (const name of names.filter((each) => each.startsWith('.tmp-'))) {
      await rm(path.join(reposDir(this.root), name), { recursive: true, force: true }).catch((error: unknown) => console.error('[antumi-core] cannot remove a leftover skill copy:', name, error))
    }
  }

  list(): readonly SkillRepo[] { return this.repos }
  recommended(): readonly RecommendedSkillRepo[] { return RECOMMENDED_SKILL_REPOS }

  private serially<T>(action: () => Promise<T>): Promise<T> {
    const result = this.chain.catch(() => {}).then(action)
    this.chain = result
    return result
  }

  private require(id: string): SkillRepo {
    const repo = this.repos.find((each) => each.id === id)
    if (!repo) throw new Rejection('skills-unknown', '没有这个技能仓库')
    return repo
  }

  // A plugin's entry has no git history to move through: it changes only with its plugin.
  private requireGit(id: string): SkillRepo {
    const repo = this.require(id)
    if (repo.pluginId !== undefined) throw new Rejection('skills-plugin-owned', '这些技能来自插件，只能随插件更新或移除')
    return repo
  }

  private async save(repos: SkillRepo[], held: Record<string, SkillActivation> = this.held): Promise<void> {
    await writePrivateJson(this.lockFile, { version: 1, repos, ...(Object.keys(held).length > 0 ? { held } : {}) })
    this.repos = repos
    this.held = held
    try { this.changed(repos) } catch (error) { console.error('[antumi-core] skills notification failed:', error) }
  }

  private checkUrl(url: string): string {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new Rejection('skills-invalid-url', '不是有效的地址')
    }
    const allowed = parsed.protocol === 'https:' || (this.options.allowFileUrls && parsed.protocol === 'file:')
    if (!allowed || /\s/.test(url) || url.startsWith('-')) throw new Rejection('skills-invalid-url', '只接受 https:// 地址')
    return skillRepositoryUrl(parsed.href)
  }

  private async pin(dir: string, commit: string): Promise<void> {
    await writeGit(dir, ['update-ref', '--no-deref', 'HEAD', commit])
  }

  // Clones at the repository's head and pins it there; a repository with no usable skill is not kept.
  install(rawUrl: string): Promise<SkillRepo> {
    return this.installFrom({ url: rawUrl })
  }

  importFolder(path: string): Promise<SkillRepo> {
    return this.installFrom({ path })
  }

  private installFrom(input: { url: string } | { path: string }): Promise<SkillRepo> {
    return this.serially(async () => {
      const url = 'path' in input ? await skillFolder(input.path, this.root) : this.checkUrl(input.url)
      if (this.repos.some((repo) => 'path' in input ? repo.url === url : skillRepositoryUrl(repo.url) === url)) throw new Rejection('skills-already-installed', '这个仓库已经安装')
      const base = skillRepoId(url)
      let id = base
      for (let n = 2; this.repos.some((repo) => repo.id === id); n++) {
        const suffix = `-${n}`
        id = base.slice(0, 64 - suffix.length) + suffix
      }
      await mkdir(reposDir(this.root), { recursive: true, mode: 0o700 })
      const tmp = path.join(reposDir(this.root), `.tmp-${randomBytes(4).toString('hex')}`)
      try {
        let commit: string
        if ('path' in input) {
          await writeGit(reposDir(this.root), ['init', '--quiet', '--template=', '--object-format=sha1', tmp])
          commit = await snapshotSkillFolder(tmp, url)
        } else {
          // Checking out even once can run host-configured smudge filters before scanning.
          await writeGit(reposDir(this.root), ['clone', '--quiet', '--no-checkout', '--no-tags', '--no-recurse-submodules', '--', url, tmp])
          commit = await writeGit(tmp, ['rev-parse', 'HEAD'])
        }
        await this.pin(tmp, commit)
        const source = this.commitSource(tmp, commit)
        const skills = await scanSkills(source)
        this.requireUsable(skills)
        const plugin = await readPluginManifest(source)
        await rm(this.repoDir(id), { recursive: true, force: true })
        await moveDir(tmp, this.repoDir(id))
        const now = Date.now()
        const repo: SkillRepo = { id, url, commit, previousCommit: null, installedAt: now, updatedAt: now, plugin, skills, activation: { mode: 'selected', skills: [], agents: null } }
        try { await this.save([...this.repos, repo]) }
        catch (error) { await rm(this.repoDir(id), { recursive: true, force: true }); throw error }
        return repo
      } catch (error) {
        await rm(tmp, { recursive: true, force: true })
        throw error
      }
    })
  }

  private requireUsable(skills: readonly SkillEntry[]): void {
    if (skills.some((skill) => skill.problem === null)) return
    const problems = skills.filter((skill) => skill.problem !== null).slice(0, 3).map((skill) => `${skill.dir}：${skill.problem}`)
    throw new Rejection('skills-none-found', problems.length > 0
      ? `仓库里没有可用的技能（${problems.join('；')}）`
      : '仓库里没有找到 SKILL.md（已扫描技能目录、根目录和各级子目录）')
  }

  private requireNoConflicts(repos: readonly SkillRepo[], id: string): void {
    const fallback = this.options.legacySkills?.() ?? []
    const effective = repos.map((repo) => repo.activation ? repo : { ...repo, activation: { mode: 'selected' as const, skills: activatedSkillNames(repo, fallback), agents: null } })
    const conflicts = skillNameConflicts(effective, skillAgents()).filter((conflict) => conflict.repos.includes(id))
    if (conflicts.length) throw new Rejection('skills-name-conflict', conflicts.slice(0, 5).map((conflict) => `${conflict.name} · ${agentDescriptor(conflict.agent).label}：${conflict.repos.join('、')}`).join('；'))
  }

  setActivation(id: string, input: SkillActivation): Promise<SkillRepo> {
    return this.serially(async () => {
      const repo = this.require(id)
      const skills = [...new Set(input.skills)]
      if (skills.some((name) => !repo.skills.some((skill) => skill.name === name && skill.problem === null))) throw new Rejection('skills-invalid-selection', '所选技能已不存在或不可用，请重新选择')
      if (input.agents?.some((agent) => !agentDescriptor(agent).capabilities.skills)) throw new Rejection('skills-invalid-selection', '所选 Agent 暂不支持技能')
      const activation: SkillActivation = { ...input, skills, agents: input.agents === null ? null : [...new Set(input.agents)] }
      const saved = { ...repo, activation }
      const repos = this.repos.map((each) => each.id === id ? saved : each)
      this.requireNoConflicts(repos, id)
      await this.save(repos)
      return saved
    })
  }

  readme(id: string): Promise<string | null> {
    return this.serially(async () => {
      const repo = this.require(id)
      if (repo.pluginId !== undefined) return null
      const text = await this.commitSource(this.repoDir(id), repo.commit).read(path.isAbsolute(repo.url) ? 'SKILL.md' : 'README.md')
      return text?.slice(0, README_LIMIT) ?? null
    })
  }

  // Preview the current source without moving the installed pin.
  checkUpdate(id: string): Promise<SkillUpdateCheck> {
    return this.serially(async () => {
      const repo = this.requireGit(id)
      const dir = this.repoDir(repo.id)
      let latest: string
      if (path.isAbsolute(repo.url)) latest = await snapshotSkillFolder(dir, repo.url)
      else {
        await writeGit(dir, ['fetch', '--quiet', '--no-tags', 'origin', 'HEAD'])
        latest = await writeGit(dir, ['rev-parse', 'FETCH_HEAD'])
      }
      const behind = Number(await writeGit(dir, ['rev-list', '--count', `${repo.commit}..${latest}`]))
      const skills = await scanSkills(this.commitSource(dir, latest))
      const files = (await writeGit(dir, ['diff', '--name-only', '-z', repo.commit, latest, '--'])).split('\0').filter(Boolean)
      return { id: repo.id, current: repo.commit, latest, behind, skills, changes: skillUpdateChanges(repo.skills, skills, files) }
    })
  }

  private commitSource(dir: string, commit: string): SkillSource {
    let loaded: Promise<CommitTree> | undefined
    const tree = () => (loaded ??= loadCommitTree(dir, commit))
    return {
      folders: async (parent) => (await tree()).folders.get(parent) ?? [],
      read: async (file) => {
        const blob = (await tree()).blobs.get(file)
        const limit = path.posix.basename(file) === 'SKILL.md' ? MAX_SKILL_MARKDOWN_BYTES : MAX_METADATA_BYTES
        if (!blob || blob.size > limit) return null
        return decodeSkillText(await readBlob(dir, blob))
      }
    }
  }

  // Bundles are materialized directly from the pinned commit so host smudge/encryption filters or
  // modified working-tree checkouts cannot diverge from the commit scanSkills verified.
  private commitMaterializer(): SkillMaterializer {
    const trees = new Map<string, Promise<CommitTree>>()
    return async (repo, skill, targets, budget) => {
      if (!safeSkillSegments(skill.dir) || !safeSkillSegments(skill.name)) throw new Rejection('skills-invalid-dir', '技能目录无效')
      if (repo.pluginId !== undefined) return this.materializeFromDisk(repo, skill, targets, budget)
      const dir = this.repoDir(repo.id)
      const key = `${repo.id}@${repo.commit}`
      let pending = trees.get(key)
      if (!pending) {
        pending = loadCommitTree(dir, repo.commit)
        trees.set(key, pending)
      }
      const tree = await pending
      const prefix = skill.dir === '.' ? '' : `${skill.dir}/`
      const files: Array<[string, CommitBlob]> = []
      for (const [entryPath, blob] of tree.blobs) {
        if (prefix && !entryPath.startsWith(prefix)) continue
        const rel = prefix ? entryPath.slice(prefix.length) : entryPath
        if (!safeSkillSegments(rel)) throw new Rejection('skills-invalid-dir', `技能文件路径无效：${rel}`)
        files.push([rel, blob])
      }
      if (!files.some(([rel]) => rel === 'SKILL.md')) throw new Rejection('skills-corrupt', '技能缺少已提交的 SKILL.md')
      for (const target of targets) await mkdir(target, { recursive: true })
      for (const [rel, blob] of files) {
        const maxInput = rel === 'SKILL.md' ? MAX_SKILL_MARKDOWN_BYTES : Math.floor(budget.left / targets.length)
        if (blob.size > maxInput) throw new Rejection('skills-too-large', '技能文件过大')
        const raw = await readBlob(dir, blob)
        const out = rel === 'SKILL.md' ? Buffer.from(normalizeSkillMarkdown(raw), 'utf8') : raw
        if (out.byteLength * targets.length > budget.left) throw new Rejection('skills-too-large', '技能文件过大')
        for (const target of targets) {
          budget.left -= out.byteLength
          const dest = path.join(target, ...rel.split('/'))
          await mkdir(path.dirname(dest), { recursive: true })
          // On case-insensitive filesystems two Git paths can resolve to the same file.
          await writeFile(dest, out, { flag: 'wx', mode: blob.executable ? 0o755 : 0o666 })
        }
      }
    }
  }

  // A plugin's skills are plain files the contributor copied into the library, not a commit.
  private async materializeFromDisk(repo: SkillRepo, skill: SkillEntry, targets: readonly string[], budget: { left: number }): Promise<void> {
    const base = path.join(this.repoDir(repo.id), skill.dir)
    const files: string[] = []
    const walk = async (relative: string): Promise<void> => {
      for (const entry of await readdir(path.join(base, relative), { withFileTypes: true })) {
        const next = relative ? `${relative}/${entry.name}` : entry.name
        if (entry.isDirectory()) await walk(next)
        else if (entry.isFile()) files.push(next)
        else throw new Rejection('skills-corrupt', `技能文件类型无效：${next}`)
      }
    }
    await walk('').catch((error: unknown) => { throw error instanceof Rejection ? error : new Rejection('skills-corrupt', '无法读取插件技能') })
    if (!files.includes('SKILL.md')) throw new Rejection('skills-corrupt', '技能缺少 SKILL.md')
    for (const target of targets) await mkdir(target, { recursive: true })
    for (const rel of files) {
      if (!safeSkillSegments(rel)) throw new Rejection('skills-invalid-dir', `技能文件路径无效：${rel}`)
      const file = path.join(base, ...rel.split('/'))
      const info = await lstat(file)
      const maxInput = rel === 'SKILL.md' ? MAX_SKILL_MARKDOWN_BYTES : Math.floor(budget.left / targets.length)
      if (info.size > maxInput) throw new Rejection('skills-too-large', '技能文件过大')
      const raw = await readFile(file)
      const out = rel === 'SKILL.md' ? Buffer.from(normalizeSkillMarkdown(raw), 'utf8') : raw
      if (out.byteLength * targets.length > budget.left) throw new Rejection('skills-too-large', '技能文件过大')
      for (const target of targets) {
        budget.left -= out.byteLength
        const dest = path.join(target, ...rel.split('/'))
        await mkdir(path.dirname(dest), { recursive: true })
        await writeFile(dest, out, { flag: 'wx', mode: info.mode & 0o111 ? 0o755 : 0o666 })
      }
    }
  }

  // Moves the pin to the commit the user saw; the one left is kept for a rollback.
  update(id: string, commit: string, allowUnavailable = false): Promise<SkillRepo> {
    return this.serially(() => this.moveTo(id, commit, false, allowUnavailable))
  }

  rollback(id: string): Promise<SkillRepo> {
    return this.serially(async () => {
      const repo = this.requireGit(id)
      if (!repo.previousCommit) throw new Rejection('skills-nothing-to-rollback', '没有可回退的版本')
      // The rollback itself can be undone the same way.
      return this.moveTo(id, repo.previousCommit, true, false)
    })
  }

  private async moveTo(id: string, commit: string, rollback: boolean, allowUnavailable: boolean): Promise<SkillRepo> {
    const repo = this.requireGit(id)
    const dir = this.repoDir(repo.id)
    await writeGit(dir, ['cat-file', '-e', `${commit}^{commit}`]).catch(() => { throw new Rejection('skills-bad-commit', '仓库里没有这个提交，请重新检查更新') })
    const source = this.commitSource(dir, commit)
    const skills = await scanSkills(source)
    this.requireUsable(skills)
    let activation = rollback && repo.previousActivation !== undefined ? repo.previousActivation ?? undefined : repo.activation
    const unavailable = activatedSkillNames(repo, this.options.legacySkills?.() ?? []).filter((name) => !skills.some((skill) => skill.name === name && skill.problem === null))
    if (!rollback && !allowUnavailable && unavailable.length) throw new Rejection('skills-update-confirmation', unavailable.join('、'))
    if (activation) activation = { ...activation, skills: activation.skills.filter((name) => skills.some((skill) => skill.name === name && skill.problem === null)) }
    const moved: SkillRepo = { ...repo, commit, previousCommit: repo.commit, previousActivation: repo.activation ?? null, activation, updatedAt: Date.now(), plugin: await readPluginManifest(source), skills }
    const repos = this.repos.map((each) => each.id === id ? moved : each)
    this.requireNoConflicts(repos, id)
    // Keep both versions recoverable until the lock has recorded the new rollback target.
    await writeGit(dir, ['update-ref', rollbackRef(repo.commit), repo.commit])
    try {
      await this.pin(dir, commit)
      await this.save(repos)
    } catch (error) {
      await this.pin(dir, repo.commit)
      throw error
    }
    if (repo.previousCommit && repo.previousCommit !== repo.commit) {
      await writeGit(dir, ['update-ref', '-d', rollbackRef(repo.previousCommit)]).catch((error: unknown) => {
        console.error('[antumi-core] cannot remove old skill rollback ref:', id, error)
      })
    }
    return moved
  }

  remove(id: string): Promise<void> {
    return this.serially(async () => {
      const repo = this.requireGit(id)
      await this.dropRepos([repo])
    })
  }

  private async dropRepos(dropped: readonly SkillRepo[]): Promise<void> {
    for (const repo of dropped) {
      await rm(this.repoDir(repo.id), { recursive: true, force: true })
      await removeBundlesOf(this.root, repo.id)
    }
    await this.save(this.repos.filter((each) => !dropped.includes(each)))
  }

  // Makes a plugin's skills one entry of the library, owned by the plugin, from files `copy` puts in
  // the directory it is given. Same version and skills as the entry already has: nothing is written.
  // A new version keeps the user's activation for the skill names that remain.
  syncPlugin(plugin: { id: string; name: string; version: string }, skills: readonly SkillEntry[], copy: (directory: string) => Promise<void>): Promise<void> {
    return this.serially(async () => {
      const existing = this.repos.find((repo) => repo.pluginId === plugin.id)
      if (skills.length === 0) {
        if (existing) await this.dropRepos([existing])
        return
      }
      const info = { name: plugin.name, version: plugin.version }
      if (existing && existing.plugin?.version === plugin.version && existing.plugin.name === plugin.name && isDeepStrictEqual(existing.skills, skills)
        && await stat(this.repoDir(existing.id)).then((entry) => entry.isDirectory(), () => false)) return
      let id = existing?.id
      if (!id) {
        const base = `plugin-${plugin.id.replace(/[^a-z0-9]+/g, '-')}`.slice(0, 60).replace(/-+$/, '')
        id = base
        for (let n = 2; this.repos.some((repo) => repo.id === id); n++) id = `${base}-${n}`
      }
      await mkdir(reposDir(this.root), { recursive: true, mode: 0o700 })
      const tmp = path.join(reposDir(this.root), `.tmp-${randomBytes(4).toString('hex')}`)
      try {
        await mkdir(tmp)
        await copy(tmp)
        await rm(this.repoDir(id), { recursive: true, force: true })
        await moveDir(tmp, this.repoDir(id))
      } catch (error) {
        await rm(tmp, { recursive: true, force: true })
        throw error
      }
      // A new digest per version and skill set gives a new bundle, as a moved pin does.
      const commit = createHash('sha1').update(JSON.stringify([plugin.id, plugin.version, skills])).digest('hex')
      const names = new Set(skills.filter((skill) => skill.problem === null).map((skill) => skill.name))
      const kept = existing?.activation ?? this.held[plugin.id] ?? { mode: 'selected' as const, skills: [], agents: null }
      const now = Date.now()
      const repo: SkillRepo = {
        id, url: `plugin:${plugin.id}`, commit, previousCommit: null, installedAt: existing?.installedAt ?? now, updatedAt: now, plugin: info, pluginId: plugin.id, skills: [...skills],
        activation: { ...kept, skills: kept.skills.filter((name) => names.has(name)) }
      }
      await removeBundlesOf(this.root, id)
      const held = Object.fromEntries(Object.entries(this.held).filter(([held]) => held !== plugin.id))
      await this.save(existing ? this.repos.map((each) => each === existing ? repo : each) : [...this.repos, repo], held)
    })
  }

  // Drops the entries of the plugins `gone` names, and what was remembered of their activation.
  dropPlugins(gone: (pluginId: string) => boolean): Promise<void> {
    return this.serially(async () => {
      const dropped = this.repos.filter((repo) => repo.pluginId !== undefined && gone(repo.pluginId))
      const held = Object.fromEntries(Object.entries(this.held).filter(([id]) => !gone(id)))
      if (dropped.length > 0) { this.held = held; await this.dropRepos(dropped) }
      else if (Object.keys(held).length !== Object.keys(this.held).length) await this.save(this.repos, held)
    })
  }

  // Takes the entries of the plugins `suspended` names out of the library, keeping their activation
  // for syncPlugin: a plugin turned off comes back as the user had set it.
  suspendPlugins(suspended: (pluginId: string) => boolean): Promise<void> {
    return this.serially(async () => {
      const dropped = this.repos.filter((repo) => repo.pluginId !== undefined && suspended(repo.pluginId))
      if (dropped.length === 0) return
      const held = { ...this.held }
      for (const repo of dropped) if (repo.pluginId !== undefined && repo.activation) held[repo.pluginId] = repo.activation
      this.held = held
      await this.dropRepos(dropped)
    })
  }

  // The folder to give an agent for these skills; null where none of them is installed.
  bundleFor(refs: readonly SkillRef[]): Promise<SkillBundle | null> {
    return this.serially(async () => {
      await mkdir(path.join(this.root, 'bundles'), { recursive: true, mode: 0o700 })
      return buildBundle(this.root, this.repos, refs, this.commitMaterializer())
    })
  }

  bundleForAgent(agent: AgentKind): Promise<SkillBundle | null> {
    return this.serially(async () => {
      if (!agentDescriptor(agent).capabilities.skills) return null
      const fallback = this.options.legacySkills?.() ?? []
      const selected = this.repos.flatMap((repo) => {
        if (repo.activation?.agents && !repo.activation.agents.includes(agent)) return []
        return activatedSkillNames(repo, fallback).map((skill) => ({ repo: repo.id, skill }))
      })
      // A damaged or hand-edited lock must not make every unrelated skill disappear at launch.
      const counts = new Map<string, number>()
      for (const ref of selected) counts.set(ref.skill, (counts.get(ref.skill) ?? 0) + 1)
      const refs = selected.filter((ref) => counts.get(ref.skill) === 1)
      if (refs.length !== selected.length) console.error('[antumi-core] skipped conflicting skill names for', agent)
      await mkdir(path.join(this.root, 'bundles'), { recursive: true, mode: 0o700 })
      return buildBundle(this.root, this.repos, refs, this.commitMaterializer())
    })
  }
}
