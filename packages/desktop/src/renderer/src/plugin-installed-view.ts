import type { PluginInfo } from '@antumi/protocol'
import { getLocale, t } from './i18n'
import { pluginDescription, pluginName } from './plugin-name'

// Searching only helps once the list is longer than a glance.
export const INSTALLED_SEARCH_FROM = 6
export const showInstalledSearch = (count: number): boolean => count > INSTALLED_SEARCH_FROM

// Sorted by name (as the market is) and nothing else. A query matches the name, description, id and
// author as the row shows them.
export function installedRows(plugins: readonly PluginInfo[], query = ''): PluginInfo[] {
  const needle = query.trim().toLocaleLowerCase()
  return plugins
    .filter((plugin) => !needle || [pluginName(plugin), pluginDescription(plugin) ?? '', plugin.id, pluginOrigin(plugin).text].some((text) => text.toLocaleLowerCase().includes(needle)))
    .sort((a, b) => pluginName(a).localeCompare(pluginName(b), getLocale()) || a.id.localeCompare(b.id))
}

export const updatesAvailable = (plugins: readonly PluginInfo[]): number => plugins.filter((plugin) => plugin.update?.availability === 'available').length

// The middle goes, as a path's two ends are what tell directories apart.
export function middleTruncate(text: string, max: number): string {
  if (text.length <= max) return text
  const keep = Math.max(2, max - 1)
  const head = Math.ceil(keep / 2)
  return `${text.slice(0, head)}…${text.slice(text.length - (keep - head))}`
}

const PATH_SHOWN = 36

// Who the plugin is from, for the muted line under its name: the repository owner for one that came
// from GitHub, the market included; "local" for a folder or ZIP; a dev plugin shows its directory.
// `full` is what a tooltip should say when the text is cut short.
export function pluginOrigin(plugin: Pick<PluginInfo, 'origin' | 'dev'>): { text: string; full?: string } {
  const { origin } = plugin
  if (origin.kind === 'github') return { text: origin.repository.split('/')[0] ?? origin.repository }
  if (origin.kind === 'bundled') return { text: t('PluginSettings.bundledWithAntumi') }
  if (plugin.dev) {
    const text = middleTruncate(origin.path, PATH_SHOWN)
    return text === origin.path ? { text } : { text, full: origin.path }
  }
  return { text: t('PluginSettings.localOrigin') }
}
