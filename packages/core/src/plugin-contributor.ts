import type { PluginContributionKind, PluginManifest, PluginSkipped } from '@antumi/protocol'

// An installed version of a plugin as a contributor reads it: its manifest and where its files are.
export type ActivePlugin = { id: string; version: string; directory: string; manifest: PluginManifest }

// Takes one kind of a plugin's data contributions (chat commands, MCP servers, skills, pets) into
// Antumi's own records, each marked as the plugin's. PluginService calls it; it never runs plugin code.
export interface PluginContributor {
  readonly kind: PluginContributionKind
  // Makes the plugin's records exactly what this version declares, dropping what an earlier one had.
  // Called again with the same version it changes nothing. Returns what it did not take, and why.
  apply(plugin: ActivePlugin): Promise<PluginSkipped[]>
  // The plugin is turned off: its records leave the user's view and the agents' reach, but what the
  // user chose on them (a server switched off, a pin, a skill's activation) is kept for apply.
  suspend(pluginId: string): Promise<void>
  // The plugin is uninstalled: its records and those choices go.
  remove(pluginId: string): Promise<void>
  // Brings the records in line with the plugins there are: those of one not installed go (removed
  // while core was not running, say) and those of one installed but off are suspended.
  retain(installedPluginIds: ReadonlySet<string>, enabledPluginIds: ReadonlySet<string>): Promise<void>
}
