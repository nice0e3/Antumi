import { useEffect, useId, useRef, useState } from 'react'
import { githubRepository, type PluginInstallSource } from '@antumi/protocol'
import { useOccludesBrowser } from '../browser-occlusion'
import { perform, showError, useCore } from '../core-store'
import { pickPlugin } from '../desktop-bridge'
import { t, tr } from '../i18n'
import { CloseIcon } from './icons'
import { installAfterReview } from './PluginAccessConfirm'

type Run = (action: Parameters<typeof perform>[0], message: string, done?: () => void) => Promise<void>

// Installs from somewhere other than the market. Mounted only while open, so closing it clears the
// form and whatever it said.
export function PluginInstallDialog({ busy, installing, run, onClose }: { busy: boolean; installing: boolean; run: Run; onClose: () => void }) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const ids = useId()
  const rpc = useCore((state) => state.rpc)
  const [kind, setKind] = useState<'local' | 'github'>('github')
  const [location, setLocation] = useState('')
  const [asset, setAsset] = useState('')
  // ZIP packages found on the latest release of the project currently typed.
  const [packages, setPackages] = useState<{ repository: string, tag: string, names: string[] } | null>(null)
  const [looking, setLooking] = useState(false)
  const [trusted, setTrusted] = useState(false)
  useEffect(() => { const element = dialog.current; element?.showModal(); return () => element?.close() }, [])

  const repository = kind === 'github' ? githubRepository(location) : null
  const choosePackages = rpc?.features.includes('plugin-packages') ?? false
  const lookup = useRef(0)
  useEffect(() => {
    setPackages(null)
    setAsset('')
    if (!repository || !choosePackages) return
    const current = ++lookup.current
    const timer = setTimeout(() => {
      if (lookup.current !== current) return
      setLooking(true)
      void perform((connection) => connection.call('plugins.githubPackages', { repository })).then((found) => {
        if (lookup.current !== current || !found) return
        setPackages({ repository, tag: found.tag, names: found.packages })
        setAsset(found.packages.length === 1 ? found.packages[0] ?? '' : '')
      }).finally(() => { if (lookup.current === current) setLooking(false) })
    }, 400)
    return () => { clearTimeout(timer); lookup.current += 1; setLooking(false) }
  }, [repository, choosePackages])

  const start = (source: PluginInstallSource) => void run((connection) => installAfterReview(connection, source), t('PluginSettings.pluginInstalled'), onClose)
  const install = () => {
    if (kind === 'local') { start({ kind, path: location.trim() }); return }
    const project = githubRepository(location)
    if (!project) { showError(t('PluginSettings.notAGitHubProject')); return }
    const known = packages?.repository === project ? packages : null
    const chosen = known ? known.names.length === 1 ? known.names[0] ?? '' : known.names.includes(asset) ? asset : '' : ''
    const source = (name: string): PluginInstallSource => ({ kind: 'github', repository: project, ...(name ? { asset: name } : {}) })
    if (choosePackages && !chosen) {
      if (known && known.names.length > 1) return
      const current = ++lookup.current
      setLooking(true)
      void perform((connection) => connection.call('plugins.githubPackages', { repository: project })).then((found) => {
        if (lookup.current !== current || !found) return
        setPackages({ repository: project, tag: found.tag, names: found.packages })
        const only = found.packages.length === 1 ? found.packages[0] ?? '' : ''
        setAsset(only)
        if (only) start(source(only))
      }).finally(() => { if (lookup.current === current) setLooking(false) })
      return
    }
    start(source(chosen))
  }

  const pick = (what: 'directory' | 'zip') => { void pickPlugin(what).then((path) => { if (path) { setLocation(path); setTrusted(false) } }) }
  return <dialog ref={dialog} className="modal plugin-install-dialog" aria-labelledby={`${ids}-title`} onCancel={(event) => { event.preventDefault(); if (!busy) onClose() }}>
    <form className="modal-body" onSubmit={(event) => { event.preventDefault(); install() }}>
      <header className="modal-header"><h2 id={`${ids}-title`}>{t('PluginSettings.installFromElsewhere')}</h2><button type="button" className="icon-button modal-close" aria-label={t('BackdropPicker.close')} disabled={busy} onClick={onClose}><CloseIcon /></button></header>
      <div className="settings-field">
        <label className="settings-field-label" htmlFor={`${ids}-kind`}>{t('PluginSettings.installationSource')}</label>
        <select id={`${ids}-kind`} className="input" value={kind} disabled={busy} onChange={(event) => {
          setKind(event.target.value === 'github' ? 'github' : 'local'); setLocation(''); setPackages(null); setAsset(''); setTrusted(false)
        }}>
          <option value="github">GitHub Release</option>
          <option value="local">{t('PluginSettings.localDirectoryOrZip')}</option>
        </select>
      </div>
      <div className="settings-field">
        <label className="settings-field-label" htmlFor={`${ids}-location`}>{kind === 'local' ? t('PluginSettings.pluginPath') : t('PluginSettings.githubRepository')}</label>
        <input id={`${ids}-location`} className="input mono" value={location} required disabled={busy} autoFocus placeholder={kind === 'local' ? t('PluginSettings.fullPathToPluginDirectoryOrZip') : 'https://github.com/owner/repository'} onChange={(event) => { setLocation(event.target.value); setTrusted(false) }} />
        {kind === 'local' && window.antumi?.pickPlugin && <div className="plugin-actions">
          <button className="button ghost" type="button" disabled={busy} onClick={() => pick('directory')}>{t('PluginSettings.chooseDirectory')}</button>
          <button className="button ghost" type="button" disabled={busy} onClick={() => pick('zip')}>{t('PluginSettings.chooseZip')}</button>
        </div>}
      </div>
      {kind === 'github' && <>
        {looking && <p className="settings-note">{t('PluginSettings.findingPackages')}</p>}
        {packages?.repository === repository && packages.names.length === 1 && <p className="settings-note">{t('PluginSettings.packageFound', { name: packages.names[0] ?? '', tag: packages.tag })}</p>}
        {packages?.repository === repository && packages.names.length > 1 && <div className="settings-field">
          <label className="settings-field-label" htmlFor={`${ids}-package`}>{t('PluginSettings.choosePackage')}</label>
          <select id={`${ids}-package`} className="input" value={packages.names.includes(asset) ? asset : ''} disabled={busy || looking} onChange={(event) => setAsset(event.target.value)}>
            <option value="">{t('PluginSettings.chooseOnePackage')}</option>
            {packages.names.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </div>}
      </>}
      <p className="settings-note">{t('PluginSettings.pluginsRunLocalCodeAndReceiveCredentialsFor')}</p>
      <label className="plugin-trust">{tr('PluginSettings.iTrustThisPluginAndItsSource', { value1: <input type="checkbox" checked={trusted} disabled={busy} onChange={(event) => setTrusted(event.target.checked)} /> })}</label>
      <footer className="modal-footer">
        <button className="button primary" type="submit" disabled={busy || looking || !location.trim() || !trusted || (packages?.repository === repository && packages.names.length > 1 && !packages.names.includes(asset))}>{installing || looking ? t('PluginSettings.processing') : t('PluginSettings.installPlugin')}</button>
        <button className="button" type="button" disabled={busy} onClick={onClose}>{t('ChatCommandSettings.cancel')}</button>
      </footer>
    </form>
  </dialog>
}
