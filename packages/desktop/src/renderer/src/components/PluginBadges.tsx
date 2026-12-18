import { useCore } from '../core-store'
import { t } from '../i18n'
import { badgesOf, usePluginBadges, visibleBadges } from '../plugin-badges'
import { pluginOwnerName } from '../plugin-owner-name'
import { viewTone } from '../plugin-view-style'
import { PLUGIN_BADGES_FEATURE } from '../plugin-view-surfaces'
import './plugin-view.css'

// The badges plugins put on a task or a conversation, as small chips: two at most, the plugin's
// name on hover and the rest counted. They never ask for anything: core pushed them already.
export function PluginBadges({ kind, id }: { kind: 'task' | 'conversation'; id: string }) {
  const supported = useCore((s) => s.rpc?.features.includes(PLUGIN_BADGES_FEATURE) ?? false)
  const badges = usePluginBadges((s) => badgesOf(s.index, { kind, id }))
  const plugins = useCore((s) => s.plugins)
  if (!supported || badges.length === 0) return null
  const { shown, more } = visibleBadges(badges, plugins)
  if (shown.length === 0) return null
  return <span className="pv-badges">
    {shown.map((badge) => <span key={badge.plugin} className="pv-chip" data-tone={viewTone(badge.tone)} title={pluginOwnerName(plugins, badge.plugin)}>{badge.text}</span>)}
    {more > 0 && <span className="pv-chip pv-chip-more" title={t('PluginView.moreBadges', { count: more })}>+{more}</span>}
  </span>
}

// Whether anything would show, for a container that is only drawn when there is.
export function useHasBadges(kind: 'task' | 'conversation', id: string): boolean {
  const supported = useCore((s) => s.rpc?.features.includes(PLUGIN_BADGES_FEATURE) ?? false)
  const badges = usePluginBadges((s) => badgesOf(s.index, { kind, id }))
  const plugins = useCore((s) => s.plugins)
  return supported && badges.length > 0 && visibleBadges(badges, plugins).shown.length > 0
}
