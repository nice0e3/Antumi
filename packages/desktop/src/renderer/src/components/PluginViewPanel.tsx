import { useMemo } from 'react'
import type { PluginViewTarget } from '@antumi/protocol'
import { setPluginPanelMaximized, togglePluginPanel, useCore } from '../core-store'
import { t, useLocale } from '../i18n'
import { pluginOwnerName } from '../plugin-owner-name'
import { findPanelEntry, panelTarget } from '../plugin-view-surfaces'
import { parsePluginPanelKind, type PluginPanelKind } from '../utility-panel-order'
import { CloseIcon, MaximizeIcon, PuzzleIcon, RestoreIcon } from './icons'
import { PluginPageView } from './PluginPageView'
import { PluginViewSurface } from './PluginViewSurface'
import './plugin-view.css'

// What the panel follows: the task or conversation on screen. A string so that a store change
// that leaves it where it was does not draw the panel again.
function useFollowed(): PluginViewTarget | null {
  const followed = useCore((s) => { const target = panelTarget(s); return target ? `${target.kind}:${target.id}` : '' })
  return useMemo(() => {
    const [kind, ...rest] = followed.split(':')
    return kind === 'task' || kind === 'conversation' ? { kind, id: rest.join(':') } : null
  }, [followed])
}

// A plugin's view in the dock beside a task or conversation: declared, or the plugin's own frame.
export function PluginViewPanel({ kind }: { kind: PluginPanelKind }) {
  const locale = useLocale((s) => s.locale)
  const plugins = useCore((s) => s.plugins)
  // Worked out here, not in the selector: it makes a new object each time, which the store would take for a change.
  const entry = useMemo(() => findPanelEntry(plugins, kind, locale), [plugins, kind, locale])
  const name = entry ? pluginOwnerName(plugins, entry.plugin) : ''
  const maximized = useCore((s) => s.pluginPanelMaximized === kind)
  const target = useFollowed()
  const ref = parsePluginPanelKind(kind)
  if (!entry || !ref) return null
  const close = t('PluginView.hidePanel', { title: entry.title })
  return (
    <aside className="side-panel plugin-view-panel" aria-label={entry.title} data-maximized={maximized || undefined}>
      <header className="terminal-panel-header plugin-view-panel-header">
        <h2 className="plugin-view-panel-title"><PuzzleIcon /><span className="plugin-view-panel-name">{entry.title}</span><span className="plugin-view-panel-plugin" title={name}>{name}</span></h2>
        <button type="button" className="tool-button" aria-label={maximized ? t('BrowserSidePanel.restore') : t('BrowserSidePanel.maximize')} data-tooltip={maximized ? t('BrowserSidePanel.restore') : t('BrowserSidePanel.maximize')} onClick={() => setPluginPanelMaximized(kind, !maximized)}>{maximized ? <RestoreIcon /> : <MaximizeIcon />}</button>
        <button type="button" className="tool-button" aria-label={close} data-tooltip={close} onClick={() => togglePluginPanel(ref.plugin, ref.view)}><CloseIcon /></button>
      </header>
      {target === null
        ? <div className="plugin-view-panel-body"><p className="pv-empty plugin-view-panel-empty">{t('PluginView.noTarget')}</p></div>
        : entry.view.render === 'frame'
          ? <PluginPageView plugin={entry.plugin} page={entry.view.id} target={target} />
          : <div className="plugin-view-panel-body"><PluginViewSurface key={`${target.kind}:${target.id}`} plugin={entry.plugin} view={entry.view.id} target={target} /></div>}
    </aside>
  )
}
