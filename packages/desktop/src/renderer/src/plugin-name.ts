import type { PluginInfo, PluginInspection } from '@antumi/protocol'
import { getLocale } from './i18n'
import { isSettingsPage, pluginPageLabel } from './plugin-pages'

type Named = Pick<PluginInfo | PluginInspection, 'id' | 'name' | 'translations' | 'sources' | 'pages'>

// The name the plugin gives itself, in the interface language; older plugins have none and are
// called by what they provide; a settings page is typically labelled just "Settings", so not by it.
export function pluginName(plugin: Named): string {
  const own = (getLocale() === 'en' ? plugin.translations?.en.name : undefined) ?? plugin.name
  if (own) return own
  const names = plugin.sources.length > 0 ? plugin.sources.map((source) => source.name) : plugin.pages.filter((page) => !isSettingsPage(page)).map((page) => pluginPageLabel(page, getLocale()))
  return names.join('、') || plugin.id
}

export function pluginDescription(plugin: Pick<PluginInfo, 'description' | 'translations'>): string | undefined {
  return ((getLocale() === 'en' ? plugin.translations?.en.description : undefined) ?? plugin.description) || undefined
}
