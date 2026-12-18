import { useEffect, useId, useState } from 'react'
import type { PluginInfo, PluginMarket, PluginMarketEntry, RecommendedPlugin } from '@antumi/protocol'
import { perform, receivePlugins, setChatSettings, useCore } from '../core-store'
import { pickPlugin } from '../desktop-bridge'
import { t } from '../i18n'
import { checkMaintenanceUpdates, useMaintenanceUpdates } from '../maintenance-updates'
import { installedRows, showInstalledSearch, updatesAvailable } from '../plugin-installed-view'
import { usePetLibrary } from '../pet-library'
import { IntegrationHelp } from './IntegrationHelp'
import { installDevAfterReview, installFromMarket } from './PluginAccessConfirm'
import { PluginInstalledRow } from './PluginInstalledRow'
import { PluginInstallDialog } from './PluginInstallDialog'
import { PluginMarketDialog } from './PluginMarketDialog'
import { PluginRecommendedDialog } from './PluginRecommendedDialog'
import { SettingsGroup, SettingsRow, Toggle } from './SettingsControls'

// Where a result is said: the top block, a plugin's row, or the market's detail view.
type StatusAt = 'top' | 'market' | { pluginId: string }
type Browsing = 'market' | 'recommended' | 'install' | null

export function PluginSettings() {
  const checking = useMaintenanceUpdates((s) => s.checking)
  const checkError = useMaintenanceUpdates((s) => s.error)
  const ids = useId()
  const rpc = useCore((state) => state.rpc)
  const marketOn = rpc?.features.includes('plugin-market') ?? false
  const updateCheckOn = rpc?.features.includes('plugin-update-check') ?? false
  // Core keeps the switch: it loads the directory, so a remote core must refuse as well.
  const devSupported = rpc?.features.includes('plugin-dev') ?? false
  const devMode = useCore((state) => state.chatSettings?.pluginDeveloperMode ?? false) && devSupported
  // Kept by the store, which loads them on connect and follows plugins.changed.
  const plugins = useCore((state) => state.plugins)
  const pets = usePetLibrary().state.installed
  const [recommended, setRecommended] = useState<RecommendedPlugin[]>([])
  const [market, setMarket] = useState<PluginMarket | null>(null)
  const [marketLoading, setMarketLoading] = useState(false)
  const [browsing, setBrowsing] = useState<Browsing>(null)
  const [filter, setFilter] = useState('')
  const [pending, setPending] = useState<StatusAt | null>(null)
  const [status, setStatus] = useState<{ text: string, at: StatusAt } | null>(null)
  const busy = pending !== null
  const installedIds = new Set(plugins?.map((plugin) => plugin.id))
  const rows = installedRows(plugins ?? [], filter)

  // The market is asked for when its view opens, on refresh and on the update check; never on a timer.
  useEffect(() => { setMarket(null) }, [rpc])
  useEffect(() => {
    setRecommended([])
    if (!rpc?.features.includes('plugin-recommendations') || rpc.features.includes('plugin-market')) return
    let active = true
    void perform((connection) => connection.call('plugins.recommended', {})).then((result) => {
      if (active && result) setRecommended(result)
    })
    return () => { active = false }
  }, [rpc])
  useEffect(() => { if (updateCheckOn) void checkMaintenanceUpdates() }, [rpc, updateCheckOn])

  const loadMarket = async (refresh: boolean) => {
    setMarketLoading(true)
    try {
      const result = await perform((connection) => connection.call('plugins.market', refresh ? { refresh } : {}))
      if (result) setMarket(result)
    } finally { setMarketLoading(false) }
  }

  const run = async (action: Parameters<typeof perform>[0], message: string, at: StatusAt = 'top', done?: () => void) => {
    if (busy) return
    setPending(at)
    setStatus(null)
    try {
      const result = await perform(action)
      if (result !== null) {
        setStatus({ text: message, at })
        done?.()
        const updated = await perform((connection) => connection.call('plugins.list', {}))
        if (updated) receivePlugins(updated)
      }
    } finally { setPending(null) }
  }
  const statusAt = (at: StatusAt) => status !== null && (typeof at === 'string' ? status.at === at : typeof status.at === 'object' && status.at.pluginId === at.pluginId) ? status.text : null
  const closeBrowsing = () => { setBrowsing(null); setStatus((current) => current?.at === 'market' ? null : current) }

  const hasListing = marketOn || recommended.length > 0
  const updates = updatesAvailable(plugins ?? [])
  const listed = new Set(recommended.map((entry) => entry.id))

  return (
    <div className="plugin-settings">
      <p className="settings-note">{t('PluginSettings.notAgentPlugins')}</p>
      <SettingsGroup>
        {hasListing && <SettingsRow
          label={marketOn ? t('PluginMarket.title') : t('PluginSettings.recommended')}
          description={marketOn ? t('PluginMarket.browseDescription') : t('PluginMarket.browseRecommendedDescription')}
          control={() => <button type="button" className="button" aria-haspopup="dialog" onClick={() => setBrowsing(marketOn ? 'market' : 'recommended')}>{t('PluginMarket.browse')}</button>} />}
        {updateCheckOn && <SettingsRow
          label={t('PluginSettings.installedPlugins')}
          description={plugins === null ? t('PluginSettings.loadingPlugins') : updates > 0 ? t('PluginSettings.installedSummaryUpdates', { count: plugins.length, updates }) : t('PluginSettings.installedSummary', { count: plugins.length })}
          control={() => <button type="button" className="button" disabled={checking || busy} onClick={() => { void checkMaintenanceUpdates(true); if (marketOn) void loadMarket(true) }}>{checking ? t('AppUpdate.checking') : t('AppUpdate.checkNow')}</button>} />}
        <SettingsRow
          label={t('PluginSettings.installFromElsewhere')}
          description={t('PluginSettings.installOtherDescription')}
          control={() => <button type="button" className="button" aria-haspopup="dialog" disabled={busy} onClick={() => setBrowsing('install')}>{t('PluginSettings.installButton')}</button>} />
        {devSupported && <SettingsRow label={t('PluginDev.switch')} description={t('PluginDev.switchDescription')} control={(labelId) => <Toggle labelId={labelId} checked={devMode} disabled={busy} onChange={(on) => { void setChatSettings({ pluginDeveloperMode: on }) }} />} />}
        {devMode && <SettingsRow
          label={t('PluginDev.load')}
          description={t('PluginDev.loadDescription')}
          control={() => <button type="button" className="button" disabled={busy} onClick={() => {
            void pickPlugin('directory').then((path) => { if (path) void run((connection) => installDevAfterReview(connection, path), t('PluginDev.loaded')) })
          }}>{t('PluginDev.loadButton')}</button>} />}
      </SettingsGroup>
      {checkError && <p className="update-error" role="status">{t('Updates.checkFailed')} · {checkError}</p>}
      {statusAt('top') && <p className="settings-status" role="status" data-ok>{statusAt('top')}</p>}

      <section className="settings-subsection plugin-installed" aria-labelledby={`${ids}-installed`}>
        <div className="plugin-installed-head">
          <h3 id={`${ids}-installed`} className="settings-subsection-title">{t('PluginSettings.installedPlugins')}</h3>
          {plugins !== null && showInstalledSearch(plugins.length) && <input className="input" type="search" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={t('PluginSettings.searchInstalled')} aria-label={t('PluginSettings.searchInstalled')} />}
        </div>
        <div className="settings-card">
          {plugins === null ? <p className="muted">{t('PluginSettings.loadingPlugins')}</p> : plugins.length === 0 ? <p className="muted">{t('PluginSettings.noPluginsInstalledYet')}</p> : rows.map((plugin: PluginInfo) => (
            <PluginInstalledRow key={plugin.id} plugin={plugin} pets={pets} busy={busy} marketOn={marketOn} accessOn={Boolean(rpc?.features.includes('plugin-access'))} devMode={devMode}
              updating={typeof pending === 'object' && pending?.pluginId === plugin.id} status={statusAt({ pluginId: plugin.id })}
              updatable={!plugin.dev && (plugin.origin.kind !== 'bundled' || listed.has(plugin.id))} run={run} />
          ))}
          {plugins !== null && plugins.length > 0 && rows.length === 0 && <div className="settings-filter-empty"><p>{t('PluginSettings.noMatchingPlugins')}</p><button type="button" className="button ghost" onClick={() => setFilter('')}>{t('SidebarSearch.clear')}</button></div>}
        </div>
      </section>
      <IntegrationHelp kind="source" />

      {browsing === 'market' && <PluginMarketDialog market={market} loading={marketLoading} installedIds={installedIds} ready={plugins !== null} busy={busy} installing={pending === 'market'} status={statusAt('market')}
        onLoad={(refresh) => { void loadMarket(refresh) }} onClose={closeBrowsing}
        onInstall={(entry: PluginMarketEntry) => { void run((connection) => installFromMarket(connection, entry), t('PluginSettings.pluginInstalled'), 'market') }} />}
      {browsing === 'recommended' && <PluginRecommendedDialog entries={recommended} plugins={plugins} busy={busy} onClose={closeBrowsing}
        onInstall={(entry) => { void run((connection) => connection.call('plugins.installRecommended', { id: entry.id }), t('PluginSettings.pluginInstalled')) }} />}
      {browsing === 'install' && <PluginInstallDialog busy={busy} installing={pending === 'top'} onClose={closeBrowsing}
        run={(action, message, done) => run(action, message, 'top', done)} />}
    </div>
  )
}
