import { isPinnedPluginEntry } from '@antumi/protocol'
import { t } from '../i18n'
import { statusText, type MarketRow } from '../plugin-market-view'
import { accessView, type AccessLine } from '../plugin-access-view'
import { useBackendLocationShown } from '../backend-location-state'
import { CodeIcon, FileChangesIcon, GlobeIcon, ShieldCheckIcon, TerminalIcon } from './icons'
import { PluginIconMark } from './PluginIconMark'
import { PluginRepositoryLink } from './PluginRepositoryLink'

function lineIcon(id: string) {
  if (id.startsWith('network')) return <GlobeIcon />
  if (id.startsWith('file:')) return <FileChangesIcon />
  if (id.startsWith('process:')) return <TerminalIcon />
  if (id === 'code' || id.startsWith('mcp:')) return <CodeIcon />
  return <ShieldCheckIcon />
}

function AccessGroup({ heading, lines }: { heading: string; lines: AccessLine[] }) {
  if (lines.length === 0) return null
  return <section className="plugin-notice-group">
    <h5>{heading}</h5>
    <ul className="plugin-notice-list">
      {lines.map((line) => <li key={line.id} className="plugin-notice">
        <span className="plugin-notice-icon" aria-hidden="true">{lineIcon(line.id)}</span>
        <span className="plugin-notice-text">
          <span className="plugin-notice-title">{line.text}</span>
          {line.why && <span className="plugin-notice-why">{line.why}</span>}
        </span>
      </li>)}
    </ul>
  </section>
}

// One market entry in full: what is known of it before anything is downloaded. No README is
// fetched; the access list is the one the index pins, and an unscanned entry has none.
export function PluginMarketDetail({ row, busy, installing, status, onInstall }: {
  row: MarketRow
  busy: boolean
  installing: boolean
  status: string | null
  onInstall: () => void
}) {
  const { entry } = row
  const remote = useBackendLocationShown()
  const view = isPinnedPluginEntry(entry) ? accessView(entry.access) : null
  return <div className="plugin-market-detail">
    <div className="plugin-market-detail-head">
      <div className="plugin-market-detail-who">
        <span className="plugin-mark"><PluginIconMark icon={row.icon} /></span>
        <div>
        <h3 className="plugin-market-detail-name">{row.name}</h3>
        <p className="plugin-market-detail-meta">{t('PluginMarket.by', { author: row.author })} · {t('PluginMarket.repository')} <PluginRepositoryLink repository={entry.repository} /></p>
        </div>
      </div>
      <div className="plugin-market-detail-action">
        <button type="button" className="button primary" disabled={busy || row.installed} onClick={onInstall}>
          {row.installed ? t('PluginSettings.installed') : installing ? t('PluginSettings.processing') : t('PluginSettings.installPlugin')}
        </button>
      </div>
    </div>
    {status && <p className="settings-status" role="status" data-ok>{status}</p>}
    <p className="plugin-market-detail-description">{row.description}</p>
    <div className="plugin-card-marks">
      <span className="plugin-tag" data-scanned={row.status.kind === 'scanned' ? '' : undefined}>{statusText(row.status)}</span>
      {row.code !== null && <span className="plugin-tag">{row.code ? t('PluginAccess.hasCode') : t('PluginAccess.noCode')}</span>}
      {row.status.kind === 'scanned' && <span className="plugin-card-scan">{t('PluginMarket.updatedOn', { date: row.status.at })}</span>}
    </div>
    {row.kinds.length > 0 && <p className="plugin-market-detail-meta">{t('PluginMarket.contributes', { kinds: row.kinds.join(t('PluginAccess.listSeparator')) })}</p>}
    <section className="plugin-market-detail-access">
      <h4>{t('PluginMarket.accessHeading')}</h4>
      {view && isPinnedPluginEntry(entry) ? <div>
        <AccessGroup heading={t('PluginAccess.antumiHeading')} lines={view.antumi} />
        <AccessGroup heading={t('PluginAccess.declaredHeading')} lines={view.declared} />
        {view.antumi.length === 0 && view.declared.length === 0 && <p className="plugin-access-empty">{t('PluginAccess.declaredNone')}</p>}
        {remote && (entry.access.files.length > 0 || entry.access.processes.length > 0) && <p className="plugin-access-empty">{t('PluginAccess.remoteNote')}</p>}
      </div> : <p className="plugin-access-empty">{t('PluginMarket.noAccessList')}</p>}
    </section>
  </div>
}
