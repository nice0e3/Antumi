import { useCore } from '../core-store'
import { t, useLocale } from '../i18n'
import { pluginOwnerName } from '../plugin-owner-name'
import { PLUGIN_VIEWS_FEATURE, pluginViewEntries } from '../plugin-view-surfaces'
import { PluginViewSurface } from './PluginViewSurface'
import './plugin-view.css'

// The cards plugins put on the overview, after the built-in ones: each its own view, fetched while
// the overview is on screen, and failing inside its own card rather than on the page.
export function PluginOverviewCards() {
  const supported = useCore((s) => s.rpc?.features.includes(PLUGIN_VIEWS_FEATURE) ?? false)
  const plugins = useCore((s) => s.plugins)
  const locale = useLocale((s) => s.locale)
  if (!supported) return null
  const entries = pluginViewEntries(plugins, 'overview', locale)
  if (entries.length === 0) return null
  return <div className="dashboard-grid plugin-overview-cards">{entries.map((entry) => {
    const heading = `plugin-card-${entry.plugin}-${entry.view.id}`
    return <section key={`${entry.plugin}/${entry.view.id}`} className="dashboard-panel plugin-overview-card" aria-labelledby={heading}>
      <header className="dashboard-panel-header">
        <h3 id={heading}>{entry.title}</h3>
        <span className="dashboard-panel-note">{pluginOwnerName(plugins, entry.plugin)}</span>
      </header>
      {entry.view.render === 'frame'
        // Only a panel may draw itself; a card of the other kind is the plugin's mistake, said plainly.
        ? <p className="pv-empty">{t('PluginView.frameNotAllowed')}</p>
        : <PluginViewSurface plugin={entry.plugin} view={entry.view.id} target={null} />}
    </section>
  })}</div>
}
