import { Fragment } from 'react'
import { useCore } from '../core-store'
import { t } from '../i18n'
import { commandArgs, commandKey, menuGroups, PLUGIN_COMMANDS_FEATURE, runPluginCommand, usePluginCommandRuns, type PluginCommandPlace } from '../plugin-command-run'
import type { PluginCommandTarget } from '@antumi/protocol'
import { MenuItem } from './ContextMenu'
import { PlugIcon } from './icons'

// The commands plugins list for a place, at the end of its context menu: a separator, then each
// plugin's name as a muted line over its commands. Nothing at all when none apply.
export function PluginCommandMenuItems({ place, target, onClose }: { place: PluginCommandPlace; target: PluginCommandTarget; onClose: () => void }) {
  const plugins = useCore((state) => state.plugins)
  const supported = useCore((state) => state.rpc?.features.includes(PLUGIN_COMMANDS_FEATURE) ?? false)
  const running = usePluginCommandRuns((state) => state.running)
  const groups = menuGroups(plugins, place, supported)
  if (groups.length === 0) return null
  return <>
    <div className="menu-separator" role="separator" />
    {groups.map((group) => <Fragment key={group.pluginId}>
      <div className="menu-label plugin-menu-label">{group.plugin}</div>
      {group.items.map((item) => {
        const busy = Boolean(running[commandKey(group.pluginId, item.id)])
        return <MenuItem key={item.id} label={item.title} icon={<PlugIcon />} disabled={busy} hint={busy ? t('PluginCommands.runningShort') : null}
          onSelect={() => { onClose(); void runPluginCommand({ pluginId: group.pluginId, command: item.id, title: item.title }, commandArgs(target)) }} />
      })}
    </Fragment>)}
  </>
}
