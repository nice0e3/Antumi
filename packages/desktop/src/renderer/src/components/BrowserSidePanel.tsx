import { t } from '../i18n'
import { ALL_TABS, useBrowserPanelTabs, useDockScope, useWatchAllBrowser } from '../browser-state'
import { setBrowserMaximized, toggleBrowserPanel, useCore } from '../core-store'
import { hideThisPanel } from '../panel-window-page'
import { BrowserPanel, BrowserTabStrip } from './BrowserPanel'
import { CloseIcon, MaximizeIcon, RestoreIcon } from './icons'
import { PanelWindowButton } from './PanelWindowButton'
import { usePanelShortcut } from '../panel-shortcuts'

// The dock follows the selected chat. The independent window can browse every hosted tab.
export function BrowserSidePanel({ windowed = false }: { windowed?: boolean }) {
  const shortcut = usePanelShortcut('toggle-browser')
  const maximized = useCore((s) => s.browserMaximized)
  const docked = useDockScope()
  const scope = windowed ? ALL_TABS : docked
  useWatchAllBrowser()
  const tabs = useBrowserPanelTabs(scope)
  return (
    <aside className="side-panel browser-side-panel" aria-label={t('BrowserSidePanel.browser')} data-maximized={maximized || undefined}>
      <header className="terminal-panel-header browser-side-header">
        <BrowserTabStrip scope={scope} {...tabs} />
        <PanelWindowButton kind="browser" windowed={windowed} />
        {!windowed && (
          <button
            type="button"
            className="tool-button"
            aria-label={maximized ? t('BrowserSidePanel.restore') : t('BrowserSidePanel.maximize')}
            data-tooltip={maximized ? t('BrowserSidePanel.restore') : t('BrowserSidePanel.maximize')}
            onClick={() => setBrowserMaximized(!maximized)}
          >
            {maximized ? <RestoreIcon /> : <MaximizeIcon />}
          </button>
        )}
        <button type="button" className="tool-button" aria-label={t('BrowserSidePanel.hideBrowser')} data-tooltip={[t('BrowserSidePanel.hideBrowserKeepsRunning'), shortcut].filter(Boolean).join(' ')} onClick={windowed ? hideThisPanel : toggleBrowserPanel}>
          <CloseIcon />
        </button>
      </header>
      <BrowserPanel scope={scope} {...tabs} />
    </aside>
  )
}
