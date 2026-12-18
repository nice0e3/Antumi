import type { PluginInfo } from '@antumi/protocol'
import { getLocale } from './i18n'
import { pluginName } from './plugin-name'

// What an entry owned by a plugin calls it: the manifest's name, else what the plugin list shows, else its id.
export function pluginOwnerName(plugins: readonly PluginInfo[] | null, id: string): string {
  const plugin = plugins?.find((each) => each.id === id)
  if (!plugin) return id
  return (getLocale() === 'zh-CN' ? undefined : plugin.translations?.en?.name) ?? plugin.name ?? pluginName(plugin)
}
