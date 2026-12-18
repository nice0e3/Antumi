import { copyFile, lstat, mkdir, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { PluginSkipped, SkillEntry } from '@antumi/protocol'
import type { ActivePlugin, PluginContributor } from './plugin-contributor'
import { packageFolder } from './plugin-folder'
import { MAX_BUNDLE_BYTES, safeSkillSegments } from './skill-bundle'
import { decodeSkillText, skillEntry } from './skill-manifest'
import type { SkillsLibrary } from './skills-library'

const MAX_FILES = 512
const MAX_SKILL_MD_BYTES = 1024 * 1024

async function copyTree(from: string, to: string, budget: { files: number; bytes: number }, relative = ''): Promise<void> {
  await mkdir(path.join(to, relative), { recursive: true })
  for (const entry of await readdir(path.join(from, relative), { withFileTypes: true })) {
    const next = relative ? `${relative}/${entry.name}` : entry.name
    if (!safeSkillSegments(next)) throw new Error(`技能文件路径无效：${next}`)
    if (entry.isDirectory()) { await copyTree(from, to, budget, next); continue }
    if (!entry.isFile()) throw new Error(`技能里有不支持的文件：${next}`)
    const source = path.join(from, ...next.split('/'))
    budget.bytes += (await lstat(source)).size
    if (++budget.files > MAX_FILES || budget.bytes > MAX_BUNDLE_BYTES) throw new Error('技能文件过大')
    await copyFile(source, path.join(to, ...next.split('/')))
  }
}

// A plugin's skills become one entry of the skills library, switched on and off by the user like a
// repository's. Their files are copied once per version; the same version again writes nothing.
export class PluginSkills implements PluginContributor {
  readonly kind = 'skill'
  constructor(private readonly library: SkillsLibrary) {}

  async apply(plugin: ActivePlugin): Promise<PluginSkipped[]> {
    const skipped: PluginSkipped[] = []
    const skills: SkillEntry[] = []
    const sources: Array<{ folder: string; from: string }> = []
    for (const { path: relative } of plugin.manifest.contributes.skills ?? []) {
      const skip = (reason: string) => skipped.push({ kind: 'skill', name: relative, reason })
      try {
        const from = await packageFolder(plugin, relative)
        const file = path.join(from, 'SKILL.md')
        const info = await lstat(file).catch(() => null)
        if (info && (!info.isFile() || info.size > MAX_SKILL_MD_BYTES)) { skip('SKILL.md 无效或过大'); continue }
        const folder = path.basename(from)
        const entry = skillEntry(folder, folder, info ? decodeSkillText(await readFile(file)) : null)
        if (entry.problem !== null) skip(entry.problem)
        else if (skills.some((each) => each.name === entry.name)) skip(`技能名重复：${entry.name}`)
        else { skills.push(entry); sources.push({ folder, from }) }
      } catch (error) { skip(error instanceof Error ? error.message : String(error)) }
    }
    skills.sort((a, b) => a.name.localeCompare(b.name))
    await this.library.syncPlugin({ id: plugin.id, name: plugin.manifest.name ?? plugin.id, version: plugin.version }, skills, async (directory) => {
      const budget = { files: 0, bytes: 0 }
      for (const { folder, from } of sources) await copyTree(from, path.join(directory, folder), budget)
    })
    return skipped
  }

  suspend(pluginId: string): Promise<void> { return this.library.suspendPlugins((id) => id === pluginId) }

  remove(pluginId: string): Promise<void> { return this.library.dropPlugins((id) => id === pluginId) }

  async retain(installed: ReadonlySet<string>, enabled: ReadonlySet<string>): Promise<void> {
    await this.library.dropPlugins((id) => !installed.has(id))
    await this.library.suspendPlugins((id) => !enabled.has(id))
  }
}
