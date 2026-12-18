import { pluginContributions, SERVED_CONTRIBUTION_KINDS, type PluginSkipped } from '@antumi/protocol'
import type { PluginContributor } from './plugin-contributor'
import type { Installed } from './plugin-record'
import type { PluginRegistry } from './plugin-registry'

// The installed plugins as contributions follow them: a plugin counts as active while it is on and
// loaded, so one refused at load is held off like one turned off.
export type ContributingPlugins = Pick<PluginRegistry, 'plugins' | 'isLoaded' | 'directoryOf'>

// A plugin's data contributions taken into Antumi's own records by one PluginContributor per kind,
// and what each could not take. Never runs plugin code; the caller runs it in turn with the registry.
export class PluginContributions {
  private readonly contributors: PluginContributor[] = []
  private readonly skipped = new Map<string, PluginSkipped[]>()

  // changed: the listing changed, so clients hear of it.
  constructor(private readonly registry: ContributingPlugins, private readonly changed: () => void) {}

  add(contributor: PluginContributor): void {
    if (this.contributors.some((entry) => entry.kind === contributor.kind)) throw new Error(`已有处理 ${contributor.kind} 的贡献者`)
    this.contributors.push(contributor)
  }

  // What an enabled plugin declared and was not taken, and why.
  skippedOf(id: string): PluginSkipped[] | undefined { return this.skipped.get(id) }

  // Brings contributors (all of them by default) in line with the plugins there are.
  async reconcile(contributors: readonly PluginContributor[] = this.contributors): Promise<void> {
    const installed = new Set(this.registry.plugins.map((record) => record.manifest.id))
    // One refused at load is held off like one turned off, until it loads again.
    const active = new Set(this.registry.plugins.filter((record) => record.enabled && this.registry.isLoaded(record.manifest.id)).map((record) => record.manifest.id))
    for (const contributor of contributors) {
      await contributor.retain(installed, active).catch((error: unknown) => console.error(`[plugins] ${contributor.kind} contributions could not be cleaned up: ${message(error)}`))
    }
    const declaring = this.registry.plugins.filter((record) => record.enabled && this.registry.isLoaded(record.manifest.id) && pluginContributions(record.manifest).length > 0)
    for (const record of declaring) await this.apply(record)
    if (declaring.length > 0) this.changed()
  }

  // Never throws: what a contributor could not take, or failed on, is listed on the plugin instead.
  async apply(record: Installed): Promise<void> {
    const { id, version } = record.manifest
    // The libraries copy once per version, which a dev plugin's files do not follow.
    const plugin = { id, version: record.dev ? `${version}-dev.${Date.now()}` : version, directory: this.registry.directoryOf(record), manifest: record.manifest }
    const declared = pluginContributions(record.manifest)
    const skipped: PluginSkipped[] = []
    for (const contributor of this.contributors) {
      try { skipped.push(...await contributor.apply(plugin)) }
      catch (error) { skipped.push(...declared.filter((item) => item.kind === contributor.kind).map((item) => ({ ...item, reason: message(error) }))) }
    }
    skipped.push(...declared.filter((item) => !SERVED_CONTRIBUTION_KINDS.includes(item.kind) && !this.contributors.some((contributor) => contributor.kind === item.kind)).map((item) => ({ ...item, reason: '当前版本的 Antumi 还不支持这类贡献' })))
    if (skipped.length > 0) this.skipped.set(id, skipped)
    else this.skipped.delete(id)
  }

  // forget: the plugin is uninstalled, so what the user chose on its contributions goes too;
  // otherwise it is only turned off and they wait for it to come back.
  async withdraw(id: string, forget: boolean): Promise<void> {
    this.skipped.delete(id)
    for (const contributor of this.contributors) {
      await (forget ? contributor.remove(id) : contributor.suspend(id)).catch((error: unknown) => console.error(`[plugins] ${contributor.kind} contributions of ${id} could not be removed: ${message(error)}`))
    }
  }
}

function message(error: unknown): string { return error instanceof Error ? error.message : String(error) }
