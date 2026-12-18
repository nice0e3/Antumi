import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { CommitSha, SkillName, SkillRepoId, type SkillEntry, type SkillRef, type SkillRepo } from '@antumi/protocol'
import { Rejection } from './rejection'

// The one plugin every bundle is, so a skill keeps its name (antumi-skills:<skill>) and the
// agent's prompt its text from one start to the next.
export const BUNDLE_PLUGIN = { name: 'antumi-skills', version: '1.0.0' } as const
const BUNDLE_FORMAT_VERSION = 2
// Skills are text with a few scripts; a bundle past this is not one.
export const MAX_BUNDLE_BYTES = 32 * 1024 * 1024

const EntrySchema = z.object({ repo: SkillRepoId, commit: CommitSha, skill: SkillName })
const Manifest = z.object({ version: z.literal(BUNDLE_FORMAT_VERSION), entries: z.array(EntrySchema) })
const AnyManifest = z.object({ version: z.number().int().positive(), entries: z.array(EntrySchema) })
type Entry = z.infer<typeof Manifest>['entries'][number]

export type SkillBundle = { dir: string; skills: SkillRef[]; missing: SkillRef[] }
export type SkillMaterializer = (repo: SkillRepo, skill: SkillEntry, targets: readonly string[], budget: { left: number }) => Promise<void>

export const reposDir = (root: string) => path.join(root, 'repos')
export const bundlesDir = (root: string) => path.join(root, 'bundles')

export function safeSkillSegments(dir: string): string[] | null {
  if (dir === '.') return []
  if (!dir || dir.includes('\0') || dir.includes('\\') || dir.startsWith('/') || dir.endsWith('/') || dir.includes(':')) return null
  const parts = dir.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) return null
  if (process.platform === 'win32' && parts.some((part) =>
    /[<>"|?*\x00-\x1f]|[. ]$/.test(part) || /^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(part)
  )) return null
  return parts
}

// Windows indexers and recently exited git subprocesses can briefly lock a directory handle on rename.
export async function moveDir(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
      if (process.platform !== 'win32' || attempt >= 5 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw error
      await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)))
    }
  }
}

// Names the bundle by what goes in it: the same skills at the same pins give the same folder,
// which keeps an agent's prompt cache warm; a pin moved gives a new one. The plugin's name is in
// the key too, so a bundle of another name is never mistaken for this one.
export function bundleKey(entries: readonly Entry[]): string {
  const sorted = [...entries].sort((a, b) => a.repo.localeCompare(b.repo) || a.skill.localeCompare(b.skill))
  const pinned = JSON.stringify(sorted.map(({ repo, commit, skill }) => ({ repo, commit, skill })))
  return createHash('sha256').update(`${BUNDLE_PLUGIN.name}@v${BUNDLE_FORMAT_VERSION}\n${pinned}`).digest('hex').slice(0, 16)
}

// The folder an agent is given for these skills: the Agent Skills layout under .agents/skills,
// which Cursor reads from a folder it is given, and the same skills as a Claude Code plugin.
// SkillsLibrary serializes builds and removal, so a stale cache can be replaced before publishing.
export async function buildBundle(root: string, repos: readonly SkillRepo[], refs: readonly SkillRef[], materialize: SkillMaterializer): Promise<SkillBundle | null> {
  const entries: Entry[] = []
  const selected: Array<{ repo: SkillRepo; skill: SkillEntry }> = []
  const skills: SkillRef[] = []
  const missing: SkillRef[] = []
  for (const ref of refs) {
    const repo = repos.find((each) => each.id === ref.repo)
    const skill = repo?.skills.find((each) => each.name === ref.skill && each.problem === null)
    if (!repo || !skill) { missing.push(ref); continue }
    if (entries.some((entry) => entry.skill === ref.skill)) throw new Rejection('skills-name-conflict', `两个仓库都有技能 ${ref.skill}`)
    entries.push({ repo: repo.id, commit: repo.commit, skill: skill.name })
    selected.push({ repo, skill })
    skills.push(ref)
  }
  if (entries.length === 0) return null
  const key = bundleKey(entries)
  const dir = path.join(bundlesDir(root), key)
  if (await manifestMatches(dir, entries)) return { dir, skills, missing }
  const tmp = path.join(bundlesDir(root), `.tmp-${randomBytes(4).toString('hex')}`)
  try {
    const budget = { left: MAX_BUNDLE_BYTES }
    for (const { repo, skill } of selected) {
      const targets = [path.join(tmp, 'skills', skill.name), path.join(tmp, '.agents', 'skills', skill.name)]
      await materialize(repo, skill, targets, budget)
    }
    await mkdir(path.join(tmp, '.claude-plugin'), { recursive: true })
    await writeFile(path.join(tmp, '.claude-plugin', 'plugin.json'), `${JSON.stringify(BUNDLE_PLUGIN, null, 2)}\n`)
    await writeFile(path.join(tmp, 'bundle.json'), `${JSON.stringify({ version: BUNDLE_FORMAT_VERSION, entries, builtAt: Date.now() }, null, 2)}\n`)
    await rm(dir, { recursive: true, force: true })
    await moveDir(tmp, dir)
  } catch (error) {
    await rm(tmp, { recursive: true, force: true })
    throw error
  }
  return { dir, skills, missing }
}

async function manifestMatches(dir: string, entries: readonly Entry[]): Promise<boolean> {
  try {
    const parsed = Manifest.safeParse(JSON.parse(await readFile(path.join(dir, 'bundle.json'), 'utf8')))
    return parsed.success && bundleKey(parsed.data.entries) === bundleKey(entries)
  } catch {
    return false
  }
}

// Bundles holding a repository's skills, for when the repository goes.
export async function removeBundlesOf(root: string, repoId: string): Promise<void> {
  let names: string[]
  try {
    names = await readdir(bundlesDir(root))
  } catch {
    return
  }
  for (const name of names) {
    const dir = path.join(bundlesDir(root), name)
    const manifest = await readFile(path.join(dir, 'bundle.json'), 'utf8').then((text) => AnyManifest.safeParse(JSON.parse(text))).catch(() => null)
    if (manifest?.success && manifest.data.entries.some((entry) => entry.repo === repoId)) await rm(dir, { recursive: true, force: true })
  }
}
