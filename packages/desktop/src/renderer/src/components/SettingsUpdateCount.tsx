import { useBackendLocation } from '../backend-location-state'
import { useCore } from '../core-store'
import { t } from '../i18n'
import { agentUpdateOffered, agentUpdateScope } from '../maintenance-updates'
import { usePreferences } from '../preferences'
import { updateOffered, useUpdate } from '../update-state'

export function SettingsUpdateCount({ section }: { section: string }) {
  const scope = useBackendLocation((s) => agentUpdateScope(s.state))
  const ignored = usePreferences((s) => s.ignoredAgentUpdates[scope])
  const agents = useCore((s) => Object.values(s.agentCli).filter((status) => status && agentUpdateOffered(status, ignored)).length)
  const plugins = useCore((s) => s.plugins?.filter((plugin) => plugin.update?.availability === 'available').length ?? 0)
  const app = useUpdate((s) => Number(updateOffered(s.state)))
  const count = section === 'agents' ? agents : section === 'plugins' ? plugins : section === 'about' ? app : 0
  return count > 0 ? <span className="settings-update-count" aria-label={t('Updates.badge', { count })}>{count}</span> : null
}
