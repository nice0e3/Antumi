import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { PLUGIN_MARKET_OFFICIAL_REPOSITORY, PROJECT_GITHUB_URL, type PluginMarket, type PluginMarketEntry } from '@antumi/protocol'
import { useOccludesBrowser } from '../browser-occlusion'
import { t } from '../i18n'
import { marketRows } from '../plugin-market-view'
import { ArrowLeftIcon, CloseIcon, RefreshIcon } from './icons'
import { PluginMarketCard } from './PluginMarketCard'
import { PluginMarketDetail } from './PluginMarketDetail'

// Where an author lists a plugin (the index repository's issue form) and learns to write one.
const SUBMIT_URL = `https://github.com/${PLUGIN_MARKET_OFFICIAL_REPOSITORY}/issues/new?template=submit-plugin.yml`
const GUIDE_URL = `${PROJECT_GITHUB_URL}/blob/main/docs/PLUGINS.md`

// The market as a large view inside the window. It asks for the index when it opens and when the
// user refreshes it, never on a timer; a card opens the entry in full, within the same view.
export function PluginMarketDialog({ market, loading, installedIds, ready, busy, installing, status, onLoad, onInstall, onClose }: {
  market: PluginMarket | null
  loading: boolean
  installedIds: ReadonlySet<string>
  // Plugins list known: installing before that could not tell what is installed.
  ready: boolean
  busy: boolean
  installing: boolean
  status: string | null
  onLoad: (refresh: boolean) => void
  onInstall: (entry: PluginMarketEntry) => void
  onClose: () => void
}) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [query, setQuery] = useState('')
  const [installedOnly, setInstalledOnly] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  // The card whose install was pressed last, which shows it is working while the install runs.
  const [installingId, setInstallingId] = useState<string | null>(null)
  const load = useRef(onLoad)
  load.current = onLoad
  useEffect(() => { const element = dialog.current; element?.showModal(); return () => element?.close() }, [])
  useEffect(() => { load.current(false) }, [])
  const rows = useMemo(() => marketRows(market?.entries ?? [], installedIds, query, installedOnly), [market, installedIds, query, installedOnly])
  const open = openId === null ? null : marketRows(market?.entries ?? [], installedIds).find((row) => row.id === openId) ?? null
  const filtering = query.trim() !== '' || installedOnly
  const back = () => setOpenId(null)
  return <dialog ref={dialog} className="modal plugin-market-dialog" aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (open) back(); else onClose() }}>
    <header className="plugin-market-header">
      <div className="plugin-market-title-row">
        {open && <button type="button" className="icon-button" aria-label={t('PluginMarket.back')} data-tooltip={t('PluginMarket.back')} onClick={back}><ArrowLeftIcon /></button>}
        <h2 id={titleId}>{t('PluginMarket.title')}</h2>
        {!open && <button type="button" className="icon-button" aria-label={loading ? t('PluginMarket.refreshing') : t('PluginMarket.refresh')} data-tooltip={loading ? t('PluginMarket.refreshing') : t('PluginMarket.refresh')} disabled={loading} aria-busy={loading} onClick={() => onLoad(true)}><RefreshIcon /></button>}
        <button type="button" className="icon-button plugin-market-close" aria-label={t('BackdropPicker.close')} onClick={onClose}><CloseIcon /></button>
      </div>
      {!open && <div className="plugin-market-tools">
        <input className="input" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('PluginMarket.search')} aria-label={t('PluginMarket.search')} />
        <label className="plugin-market-only"><input type="checkbox" role="switch" checked={installedOnly} onChange={(event) => setInstalledOnly(event.target.checked)} />{t('PluginMarket.installedOnly')}</label>
        {market !== null && <p className="settings-list-count" role="status">{t('PluginMarket.shown', { count: rows.length })}</p>}
      </div>}
      {market?.error && <p className={market.from === 'network' ? 'update-error' : 'update-hint'} role="status">{t('PluginMarket.failed', { error: market.error })}{market.from !== 'network' ? ` ${market.from === 'cache' ? t('PluginMarket.fromCache') : t('PluginMarket.fromSnapshot')}` : ''}</p>}
    </header>
    <div className="plugin-market-body">
      {open ? <PluginMarketDetail row={open} busy={busy || !ready} installing={installing} status={status} onInstall={() => onInstall(open.entry)} />
        : market === null ? <p className="muted">{t('PluginMarket.loading')}</p>
        : market.entries.length === 0 ? <p className="muted">{t('PluginMarket.empty')}</p>
        : rows.length === 0 ? <div className="settings-filter-empty"><p>{t('PluginSettings.noMatchingPlugins')}</p>{filtering && <button type="button" className="button ghost" onClick={() => { setQuery(''); setInstalledOnly(false) }}>{t('SidebarSearch.clear')}</button>}</div>
        : <>
          {status && <p className="settings-status plugin-market-status" role="status" data-ok>{status}</p>}
          <div className="plugin-market-grid">{rows.map((row) => <PluginMarketCard key={row.id} row={row} busy={busy || !ready} installing={installing && installingId === row.id}
            onOpen={() => setOpenId(row.id)} onInstall={() => { setInstallingId(row.id); onInstall(row.entry) }} />)}</div>
        </>}
    </div>
    <footer className="plugin-market-footer">
      <span>{t('PluginMarket.authorPrompt')}</span>
      <a className="link-button" href={SUBMIT_URL} target="_blank" rel="noopener noreferrer">{t('PluginMarket.submit')}</a>
      <a className="link-button" href={GUIDE_URL} target="_blank" rel="noopener noreferrer">{t('IntegrationHelp.developmentGuide')}</a>
    </footer>
  </dialog>
}
