import { SupportActions } from './ContactAuthor'
import { useEffect, useId, useState } from 'react'
import { comparePetVersions, RpcError, type PetMetadata } from '@antumi/protocol'
import type { PetMode } from '../../../shared/desktop-pet'
import { canShowDesktopPet, resetDesktopPetPosition } from '../desktop-bridge'
import { getLocale, t, useLocale } from '../i18n'
import {
  BUILTIN_PET,
  cancelPet,
  installCommunityPet,
  installPet,
  isLatestPetSelectionIntent,
  nextPetSelectionIntent,
  refreshPets,
  removePet,
  usePetLibrary,
  usePetLibraryStore
} from '../pet-library'
import { playPetSound } from '../pet-sound'
import { pluginOwnerName } from '../plugin-owner-name'
import { useCore } from '../core-store'
import { DEFAULT_PREFERENCES, setPreference, usePreferences } from '../preferences'
import { PetCommunityBrowser } from './PetCommunityBrowser'
import { PetCreationGuide } from './PetCreationGuide'
import { formatBadgeLabel, PetDetailModal, sourceBadgeLabel, type PetPreviewTarget } from './PetDetailModal'
import { PetLocalImportPanel } from './PetLocalImportPanel'
import { InstalledPetThumb } from './PetThumbnail'
import { Resettable, Segmented, SettingsGroup, SettingsRow, Toggle } from './SettingsControls'
import { BellIcon, BoltIcon, MonitorIcon, SlidersIcon, SparkIcon } from './icons'
import './pet-settings.css'

type PetCenterTab = 'official' | 'mine' | 'community'

export function petName(id: string): string {
  const state = usePetLibraryStore.getState().state
  const entry = id === 'clay' ? BUILTIN_PET.manifest : state.catalog.find((p) => p.id === id) ?? state.installed.find((p) => p.id === id)
  return entry?.name[getLocale() === 'zh-CN' ? 'zh' : 'en'] ?? id
}

function builtinEntry(): PetMetadata {
  return {
    id: BUILTIN_PET.manifest.id,
    version: BUILTIN_PET.manifest.version,
    name: BUILTIN_PET.manifest.name,
    description: BUILTIN_PET.manifest.description,
    format: 'antumi',
    source: 'builtin'
  }
}

export function nextPreviewAfterRemove(preview: PetPreviewTarget | null, removedId: string): PetPreviewTarget | null {
  if (preview?.kind === 'installed' && preview.entry.id === removedId) return null
  return preview
}

export function PetStylePicker({ labelId }: { labelId: string }) {
  const selected = usePreferences((s) => s.petStyle), locale = useLocale((s) => s.locale)
  const { state, ready, supported, ecosystemSupported } = usePetLibrary()
  const plugins = useCore((s) => s.plugins)
  const [tab, setTab] = useState<PetCenterTab>('official')
  const [problem, setProblem] = useState<string | null>(null)
  const [preview, setPreview] = useState<PetPreviewTarget | null>(null)
  const [modalBusy, setModalBusy] = useState(false)
  const [modalError, setModalError] = useState<{ target: PetPreviewTarget; message: string } | null>(null)

  useEffect(() => { if (supported) void refreshPets().catch(() => {}) }, [supported])

  const builtin = builtinEntry()
  const officialEntries: PetMetadata[] = [
    builtin,
    ...state.catalog.map((item) => ({ ...item, format: item.format ?? ('antumi' as const), source: item.source ?? ('official' as const) }))
  ]
  const myEntries: PetMetadata[] = [
    builtin,
    ...state.installed.filter((p) => p.id !== 'clay')
  ]

  const choose = async (id: string, update = false) => {
    const request = nextPetSelectionIntent(); setProblem(null)
    try {
      if (id !== 'clay' && (update || !state.installed.some((p) => p.id === id))) await installPet(id)
      if (isLatestPetSelectionIntent(request)) setPreference('petStyle', id)
    } catch (error) {
      if (error instanceof RpcError && error.reason === 'pet-cancelled') return
      // Why it failed (which host, through which proxy, timed out or refused) is the part to act on.
      setProblem(error instanceof RpcError && error.reason === 'pet-download-failed' && error.message ? t('Pet.downloadFailedBecause', { reason: error.message }) : t('Pet.downloadFailed'))
    }
  }

  const remove = async (id: string, target?: PetPreviewTarget) => {
    nextPetSelectionIntent()
    if (target) {
      setModalBusy(true)
      setModalError(null)
    } else {
      setProblem(null)
    }
    try {
      await removePet(id)
      if (usePreferences.getState().petStyle === id) setPreference('petStyle', 'clay')
      setPreview((current) => nextPreviewAfterRemove(current, id))
    } catch {
      const message = t('Pet.removeFailed')
      const installed = usePetLibraryStore.getState().state.installed.some((pet) => pet.id === id)
      // Core publishes the new list before cleaning up the files, which can still fail.
      if (target && (target.kind !== 'installed' || installed)) setModalError({ target, message })
      else setProblem(message)
    } finally {
      if (target) setModalBusy(false)
    }
  }

  const handleModalInstall = async () => {
    if (!preview || preview.kind === 'installed') return
    const request = nextPetSelectionIntent()
    setModalBusy(true); setModalError(null)
    try {
      if (preview.kind === 'community') {
        const result = await installCommunityPet(preview.entry.slug, preview.entry, 'rename')
        if (isLatestPetSelectionIntent(request)) setPreference('petStyle', result.pet.id)
      } else {
        await installPet(preview.entry.id)
        if (isLatestPetSelectionIntent(request)) setPreference('petStyle', preview.entry.id)
      }
    } catch (error) {
      if (error instanceof RpcError && error.reason === 'pet-cancelled') return
      const reason = error instanceof RpcError ? (error.message || error.reason) : (error instanceof Error ? error.message : String(error))
      setModalError({ target: preview, message: t('Pet.downloadFailedBecause', { reason }) })
    } finally {
      setModalBusy(false)
    }
  }

  const renderCard = (entry: PetMetadata, showSourceMeta: boolean) => {
    const isBuiltin = entry.id === 'clay'
    const installedRecord = state.installed.find((p) => p.id === entry.id)
    const installed = isBuiltin || Boolean(installedRecord)
    const download = state.downloads.find((d) => d.id === entry.id)
    const catalog = state.catalog.find((p) => p.id === entry.id)
    const installedVersion = installedRecord?.version
    const update = Boolean(catalog && !installedRecord?.plugin && installedVersion && comparePetVersions(catalog.version, installedVersion) > 0)
    const active = selected === entry.id
    const format = installedRecord?.format ?? entry.format ?? 'antumi'
    const spriteVersion = installedRecord?.spriteVersion ?? entry.spriteVersion
    const source = isBuiltin ? 'builtin' : installedRecord?.plugin ? 'plugin' : (installedRecord?.source ?? entry.source ?? 'official')
    const owner = installedRecord?.plugin ? pluginOwnerName(plugins, installedRecord.plugin.id) : null
    const author = installedRecord?.author ?? entry.author
    const percent = download ? Math.floor(download.received / Math.max(1, download.total) * 100) : 0

    return (
      <div className={`pet-style-card${active ? ' active' : ''}`} key={entry.id}>
        <button
          type="button"
          role="radio"
          aria-checked={active}
          disabled={Boolean(download) || (!isBuiltin && (!supported || !ready))}
          className="pet-style-option"
          onClick={() => void choose(entry.id)}
        >
          <InstalledPetThumb entry={installedRecord ?? entry} catalog={catalog} size={88} />
          <span className="pet-style-name">
            <span className="pet-card-title-text">{entry.name[locale === 'zh-CN' ? 'zh' : 'en']}</span>
            <span className="pet-style-check" aria-hidden="true">{active ? '✓' : ''}</span>
          </span>
          <div className="pet-badge-row">
            <span className="pet-badge">{formatBadgeLabel(format, spriteVersion)}</span>
            {showSourceMeta && <span className="pet-badge">{sourceBadgeLabel(source)}</span>}
            {active && <span className="pet-badge pet-badge-active">{t('Pet.inUse')}</span>}
            {update && <span className="pet-badge pet-badge-update">{t('Pet.updateAvailable')}</span>}
          </div>
          <span className="pet-style-description pet-card-clamp">{entry.description[locale === 'zh-CN' ? 'zh' : 'en']}</span>
          <span className="pet-style-status">
            {isBuiltin
              ? t('Pet.builtin')
              : download
                ? t('Pet.downloading', { percent })
                : installed
                  ? (owner !== null ? t('Pet.fromPlugin', { name: owner }) : author ? `${t('Pet.authorBy', { author })} · v${installedRecord?.version ?? entry.version}` : `${t('Pet.installed')} · v${installedRecord?.version ?? entry.version}`)
                  : t('Pet.downloadAndUse', { size: Math.ceil((catalog?.size ?? 0) / 1024) })}
          </span>
        </button>

        {download && (
          <div className="pet-style-actions">
            <progress value={download.received} max={download.total || 1} aria-label={t('Pet.downloadProgress')} />
            <button
              type="button"
              className="button ghost"
              onClick={() => { nextPetSelectionIntent(); void cancelPet(entry.id).catch(() => setProblem(t('Pet.downloadFailed'))) }}
            >
              {t('Pet.cancelDownload')}
            </button>
          </div>
        )}

        {!download && (
          <div className="pet-style-actions">
            <button
              type="button"
              className="button ghost"
              onClick={() => {
                setModalError(null)
                if (installed || isBuiltin) {
                  setPreview({ kind: 'installed', entry: installedRecord ?? entry, catalog })
                } else if (catalog) {
                  setPreview({ kind: 'catalog', entry: catalog })
                }
              }}
            >
              {t('Pet.previewAction')}
            </button>
            {!isBuiltin && installed && update && (
              <button type="button" className="button ghost" onClick={() => void choose(entry.id, true)}>
                {t('Pet.updateAndUse')}
              </button>
            )}
            {!isBuiltin && installed && owner === null && (
              <button type="button" className="button ghost" onClick={() => void remove(entry.id)}>
                {t('Pet.remove')}
              </button>
            )}
          </div>
        )}
      </div>
    )
  }

  const previewInstalled = preview
    ? state.installed.find((p) => preview.kind === 'community' ? (p.source === 'petdex' && p.sourceSlug === preview.entry.slug) : p.id === preview.entry.id)
    : undefined
  const previewDownload = preview
    ? state.downloads.find((d) => preview.kind === 'community' ? d.sourceSlug === preview.entry.slug : d.id === preview.entry.id)
    : undefined

  // Close an installed-pet modal if that pet disappears from the library (e.g. removed elsewhere).
  useEffect(() => {
    if (ready && preview?.kind === 'installed' && preview.entry.id !== 'clay' && !previewInstalled) {
      setPreview(null)
    }
  }, [ready, preview, previewInstalled])

  return (
    <div className="pet-center">
      <div className="pet-center-tabs" role="tablist" aria-labelledby={labelId}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'official'}
          className={`pet-center-tab${tab === 'official' ? ' active' : ''}`}
          onClick={() => setTab('official')}
        >
          {t('Pet.tabOfficial')}
          <span className="pet-center-tab-count">{officialEntries.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'mine'}
          className={`pet-center-tab${tab === 'mine' ? ' active' : ''}`}
          onClick={() => setTab('mine')}
        >
          {t('Pet.tabMine')}
          <span className="pet-center-tab-count">{myEntries.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'community'}
          className={`pet-center-tab${tab === 'community' ? ' active' : ''}`}
          onClick={() => setTab('community')}
        >
          {t('Pet.tabCommunity')}
        </button>
      </div>

      {tab === 'official' && (
        <div className="pet-style-picker" role="radiogroup" aria-labelledby={labelId}>
          {officialEntries.map((entry) => renderCard(entry, false))}
        </div>
      )}

      {tab === 'mine' && (
        <div className="pet-mine-section">
          <PetLocalImportPanel ecosystemSupported={ecosystemSupported} />
          <div className="pet-style-picker" role="radiogroup" aria-labelledby={labelId}>
            {myEntries.map((entry) => renderCard(entry, true))}
          </div>
          {myEntries.length <= 1 && (
            <p className="settings-note">{t('Pet.mineEmpty')}</p>
          )}
        </div>
      )}

      {tab === 'community' && (
        <PetCommunityBrowser
          libraryState={state}
          selectedId={selected}
          ecosystemSupported={ecosystemSupported}
          onPreview={(entry) => {
            setModalError(null)
            setPreview({ kind: 'community', entry })
          }}
        />
      )}

      {!supported && <p className="settings-note">{t('Pet.downloadUnavailable')}</p>}
      {problem && <p className="pet-style-error" role="alert">{problem}<SupportActions error={problem} /></p>}

      {preview && (
        <PetDetailModal
          target={preview}
          selectedId={selected}
          installedEntry={previewInstalled}
          download={previewDownload}
          busy={modalBusy}
          error={modalError?.target === preview ? modalError.message : null}
          onClose={() => setPreview(null)}
          onUse={(id) => {
            nextPetSelectionIntent()
            setPreference('petStyle', previewInstalled?.id ?? id)
            setPreview(null)
          }}
          onInstall={() => void handleModalInstall()}
          onCancelDownload={(id) => { nextPetSelectionIntent(); void cancelPet(id).catch(() => {}) }}
          onRemove={(id) => void remove(id, preview)}
        />
      )}
    </div>
  )
}

export function PetSettings() {
  useLocale((s) => s.locale)
  const mode = usePreferences((s) => s.petMode)
  const size = usePreferences((s) => s.petSize)
  const opacity = usePreferences((s) => s.petOpacity)
  const level = usePreferences((s) => s.petLevel)
  const showHud = usePreferences((s) => s.petShowHud)
  const showPermissionBubble = usePreferences((s) => s.petShowPermissionBubble)
  const notifyEvents = usePreferences((s) => s.petNotifyEvents)
  const notifySound = usePreferences((s) => s.petNotifySound)
  const edgeSnap = usePreferences((s) => s.petEdgeSnap)
  const dnd = usePreferences((s) => s.petDnd)
  const rememberPosition = usePreferences((s) => s.petRememberPosition)
  const savedPosition = usePreferences((s) => s.petSavedPosition)
  const miniEdge = usePreferences((s) => s.petMiniEdge)
  const styleId = useId()
  const desktopSupported = canShowDesktopPet()

  const activeLevel = level === 'off' ? 'medium' : level
  const effectiveMode: PetMode = mode === 'desktop' && !desktopSupported ? 'in-app' : mode

  const chooseMode = (nextMode: PetMode) => {
    if (nextMode !== 'off' && level === 'off') setPreference('petLevel', 'medium')
    setPreference('petMode', nextMode)
  }

  const handleResetPosition = () => {
    setPreference('petSavedPosition', null)
    setPreference('petMiniEdge', null)
    if (desktopSupported) resetDesktopPetPosition()
  }

  return (
    <>
      <SettingsGroup title={t('Pet.sectionMode')} icon={<MonitorIcon />}>
        <SettingsRow
          label={t('Pet.mode')}
          description={desktopSupported ? t('Pet.modeDescription') : `${t('Pet.modeDescription')} ${t('Pet.modeDesktopUnavailable')}`}
          control={(labelId) => (
            <Segmented
              labelId={labelId}
              value={effectiveMode}
              options={[
                { value: 'in-app', label: t('Pet.modeInApp') },
                ...(desktopSupported ? [{ value: 'desktop' as const, label: t('Pet.modeDesktop') }] : []),
                { value: 'off', label: t('Pet.modeOff') }
              ]}
              onChange={chooseMode}
            />
          )}
        />
        {desktopSupported && (
          <>
            <SettingsRow
              label={t('Pet.edgeSnap')}
              description={t('Pet.edgeSnapDescription')}
              control={(labelId) => (
                <Toggle labelId={labelId} checked={edgeSnap} onChange={(value) => setPreference('petEdgeSnap', value)} />
              )}
            />
            <SettingsRow
              label={t('Pet.rememberPosition')}
              description={t('Pet.rememberPositionDescription')}
              control={(labelId) => (
                <Toggle labelId={labelId} checked={rememberPosition} onChange={(value) => setPreference('petRememberPosition', value)} />
              )}
            />
            <SettingsRow
              label={t('Pet.resetPosition')}
              description={t('Pet.resetPositionDescription')}
              control={(labelId) => (
                <button
                  type="button"
                  className="button"
                  aria-labelledby={labelId}
                  disabled={mode !== 'desktop' && savedPosition === null && miniEdge === null}
                  onClick={handleResetPosition}
                >
                  {t('Pet.resetPosition')}
                </button>
              )}
            />
          </>
        )}
      </SettingsGroup>

      <section className="pet-style-section" aria-labelledby={styleId}>
        <h3 id={styleId} className="settings-subsection-title"><SparkIcon />{t('Pet.sectionAppearance')}</h3>
        <PetStylePicker labelId={styleId} />
      </section>
      <PetCreationGuide />
      <SettingsGroup>
        <SettingsRow
          label={t('Pet.size')}
          description={t('Pet.sizeDescription')}
          control={(labelId) => (
            <Resettable
              changed={size !== DEFAULT_PREFERENCES.petSize}
              label={t('Pet.size')}
              onReset={() => setPreference('petSize', DEFAULT_PREFERENCES.petSize)}
            >
              <span className="pet-size-control">
                <input type="range" min={60} max={192} step={4} value={size} aria-labelledby={labelId} onChange={(e) => setPreference('petSize', Number(e.target.value))} />
                <output>{size} px</output>
              </span>
            </Resettable>
          )}
        />
        <SettingsRow
          label={t('Pet.opacity')}
          description={t('Pet.opacityDescription')}
          control={(labelId) => (
            <Resettable
              changed={opacity !== DEFAULT_PREFERENCES.petOpacity}
              label={t('Pet.opacity')}
              onReset={() => setPreference('petOpacity', DEFAULT_PREFERENCES.petOpacity)}
            >
              <span className="pet-size-control">
                <input type="range" min={40} max={100} step={5} value={opacity} aria-labelledby={labelId} onChange={(e) => setPreference('petOpacity', Number(e.target.value))} />
                <output>{opacity}%</output>
              </span>
            </Resettable>
          )}
        />
      </SettingsGroup>

      <SettingsGroup title={t('Pet.sectionBehavior')} icon={<SlidersIcon />}>
        <SettingsRow
          label={t('Pet.activity')}
          description={t('Pet.activityDescription')}
          control={(labelId) => (
            <Segmented
              labelId={labelId}
              value={activeLevel}
              options={[
                { value: 'quiet', label: t('Pet.quiet') },
                { value: 'medium', label: t('Pet.medium') },
                { value: 'lively', label: t('Pet.lively') }
              ]}
              onChange={(value) => setPreference('petLevel', value)}
            />
          )}
        />
        <SettingsRow
          label={t('Pet.dnd')}
          description={t('Pet.dndDescription')}
          control={(labelId) => (
            <Toggle labelId={labelId} checked={dnd} onChange={(value) => setPreference('petDnd', value)} />
          )}
        />
      </SettingsGroup>

      <SettingsGroup title={t('Pet.sectionAssistant')} icon={<BoltIcon />}>
        <SettingsRow
          label={t('Pet.hudToggle')}
          description={t('Pet.hudToggleDescription')}
          control={(labelId) => (
            <Toggle labelId={labelId} checked={showHud} onChange={(value) => setPreference('petShowHud', value)} />
          )}
        />
        <SettingsRow
          label={t('Pet.permissionBubbleToggle')}
          description={t('Pet.permissionBubbleToggleDescription')}
          control={(labelId) => (
            <Toggle labelId={labelId} checked={showPermissionBubble} onChange={(value) => setPreference('petShowPermissionBubble', value)} />
          )}
        />
      </SettingsGroup>

      <SettingsGroup title={t('Pet.sectionNotifications')} icon={<BellIcon />}>
        <SettingsRow
          label={t('Pet.notifyEvents')}
          description={t('Pet.notifyEventsDescription')}
          control={(labelId) => (
            <Toggle labelId={labelId} checked={notifyEvents} onChange={(value) => setPreference('petNotifyEvents', value)} />
          )}
        />
        <SettingsRow
          label={t('Pet.notifySound')}
          description={t('Pet.notifySoundDescription')}
          control={(labelId) => (
            <span className="pet-sound-control">
              <button type="button" className="button ghost" onClick={() => playPetSound('completed')}>
                {t('Pet.previewSound')}
              </button>
              <Toggle labelId={labelId} checked={notifySound} onChange={(value) => setPreference('petNotifySound', value)} />
            </span>
          )}
        />
      </SettingsGroup>
    </>
  )
}
