import { useEffect, useId, useRef, useState } from 'react'
import type { PluginInfo, RecommendedPlugin } from '@antumi/protocol'
import { useOccludesBrowser } from '../browser-occlusion'
import { getLocale, t } from '../i18n'
import { CloseIcon } from './icons'
import { PluginRepositoryLink } from './PluginRepositoryLink'

// The recommended list of a core that has no market yet, as it always was: searchable rows, each
// installed with one button.
export function PluginRecommendedDialog({ entries, plugins, busy, onInstall, onClose }: {
  entries: readonly RecommendedPlugin[]
  plugins: readonly PluginInfo[] | null
  busy: boolean
  onInstall: (entry: RecommendedPlugin) => void
  onClose: () => void
}) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [filter, setFilter] = useState('')
  useEffect(() => { const element = dialog.current; element?.showModal(); return () => element?.close() }, [])
  const query = filter.trim().toLocaleLowerCase()
  const visible = entries.filter((entry) => [entry.name, entry.id, entry.description, entry.descriptionEn, entry.repository].some((text) => text.toLocaleLowerCase().includes(query)))
  return <dialog ref={dialog} className="modal plugin-market-dialog" aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); onClose() }}>
    <header className="plugin-market-header">
      <div className="plugin-market-title-row">
        <h2 id={titleId}>{t('PluginSettings.recommended')}</h2>
        <button type="button" className="icon-button plugin-market-close" aria-label={t('BackdropPicker.close')} onClick={onClose}><CloseIcon /></button>
      </div>
      <div className="plugin-market-tools">
        <input className="input" type="search" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={t('PluginSettings.searchRecommended')} aria-label={t('PluginSettings.searchRecommended')} />
        <p className="settings-list-count" role="status">{t('PluginSettings.filteredCount', { count: visible.length, total: entries.length })}</p>
      </div>
    </header>
    <div className="plugin-market-body plugin-recommended-list">
      {visible.map((entry) => {
        const installed = plugins?.find((plugin) => plugin.id === entry.id)
        return <div className="settings-row" key={entry.id}>
          <div className="settings-row-text">
            <span className="settings-row-label">{entry.name}</span>
            <p className="settings-row-description">{getLocale() === 'en' ? entry.descriptionEn : entry.description}</p>
            <p className="settings-row-description">GitHub · <PluginRepositoryLink repository={entry.repository} /></p>
          </div>
          <div className="settings-row-control"><button className="button" aria-label={installed ? `${entry.name} · ${t('PluginSettings.installed')}` : t('PluginSettings.installNamedPlugin', { name: entry.name })} disabled={busy || plugins === null || Boolean(installed)} onClick={() => onInstall(entry)}>{installed ? t('PluginSettings.installed') : t('PluginSettings.installPlugin')}</button></div>
        </div>
      })}
      {visible.length === 0 && <div className="settings-filter-empty"><p>{t('PluginSettings.noMatchingPlugins')}</p><button type="button" className="button ghost" onClick={() => setFilter('')}>{t('SidebarSearch.clear')}</button></div>}
    </div>
  </dialog>
}
