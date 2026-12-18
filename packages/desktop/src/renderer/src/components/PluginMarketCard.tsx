import { t } from '../i18n'
import { statusText, type MarketRow } from '../plugin-market-view'
import { PluginIconMark } from './PluginIconMark'

// One entry as the grid shows it. Everything on it is a fact about the entry; nothing ranks it, so
// there is no badge vouching for it beyond the scan's own mark. The name opens the details and
// stretches over the whole card; install sits above that and goes through the same confirm.
export function PluginMarketCard({ row, busy, installing, onOpen, onInstall }: {
  row: MarketRow
  busy: boolean
  installing: boolean
  onOpen: () => void
  onInstall: () => void
}) {
  return <div className="plugin-card">
    <div className="plugin-card-head">
      <span className="plugin-mark"><PluginIconMark icon={row.icon} /></span>
      <span className="plugin-card-who">
        <button type="button" className="plugin-card-name" onClick={onOpen}>{row.name}</button>
        <span className="plugin-card-author">{t('PluginMarket.by', { author: row.author })}</span>
      </span>
      <button type="button" className="button plugin-card-install" disabled={busy || row.installed} onClick={onInstall}>
        {row.installed ? t('PluginSettings.installed') : installing ? t('PluginSettings.processing') : t('PluginMarket.install')}
      </button>
    </div>
    <span className="plugin-card-description">{row.description}</span>
    <span className="plugin-card-marks">
      <span className="plugin-tag" data-scanned={row.status.kind === 'scanned' ? '' : undefined}>{statusText(row.status)}</span>
      {row.code !== null && <span className="plugin-tag">{row.code ? t('PluginAccess.hasCode') : t('PluginAccess.noCode')}</span>}
      {row.kinds.map((kind) => <span className="plugin-tag" key={kind}>{kind}</span>)}
    </span>
  </div>
}
