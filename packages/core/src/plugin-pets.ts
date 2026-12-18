import type { PluginSkipped } from '@antumi/protocol'
import type { ActivePlugin, PluginContributor } from './plugin-contributor'
import { packageFolder } from './plugin-folder'
import type { PetLibrary } from './pet-library'
import { readLocalPet } from './pet-package'

// A plugin's pets join the pet library, owned by the plugin, after the same checks as an imported
// pet. A pet already there at this plugin version is not read again.
export class PluginPets implements PluginContributor {
  readonly kind = 'pet'
  constructor(private readonly library: PetLibrary) {}

  async apply(plugin: ActivePlugin): Promise<PluginSkipped[]> {
    const declared = (plugin.manifest.contributes.pets ?? []).map(({ path }) => ({
      path,
      load: async () => readLocalPet(await packageFolder(plugin, path), 'local')
    }))
    const skipped = await this.library.syncPlugin({ id: plugin.id, version: plugin.version }, declared)
    return skipped.map(({ path, reason }) => ({ kind: 'pet', name: path, reason }))
  }

  // A pet has no choice of the user's to keep: off or gone, it leaves the library.
  suspend(pluginId: string): Promise<void> { return this.library.dropPlugins((id) => id === pluginId) }

  remove(pluginId: string): Promise<void> { return this.library.dropPlugins((id) => id === pluginId) }

  retain(_installed: ReadonlySet<string>, enabled: ReadonlySet<string>): Promise<void> { return this.library.dropPlugins((id) => !enabled.has(id)) }
}
