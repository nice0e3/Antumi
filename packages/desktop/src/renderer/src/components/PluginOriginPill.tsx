import { t } from '../i18n'
import { useCore } from '../core-store'
import { pluginOwnerName } from '../plugin-owner-name'

// Marks a record a plugin put there, by the plugin's name in the interface language.
export function PluginOriginPill({ pluginId }: { pluginId: string }) {
  const name = useCore((s) => pluginOwnerName(s.plugins, pluginId))
  return <span className="settings-state-pill">{t('PluginOriginPill.fromPlugin', { name })}</span>
}
