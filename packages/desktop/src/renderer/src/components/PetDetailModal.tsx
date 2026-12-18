import { useEffect, useState } from 'react'
import type { PetCatalogEntry, PetCommunityEntry, PetMetadata, PetPose } from '@antumi/protocol'
import type { CodexAnimationState } from '../codex-pet-animation'
import { t, useLocale } from '../i18n'
import { BUILTIN_PET, useCommunityPreview, usePetResource } from '../pet-library'
import { useReducedMotion } from '../reduced-motion'
import { CodexPetSprite } from './CodexPetSprite'
import { CloseIcon, ExternalIcon } from './icons'
import { PetSprite } from './PetSprite'

export type PetPreviewTarget =
  | { kind: 'installed'; entry: PetMetadata; catalog?: PetCatalogEntry }
  | { kind: 'catalog'; entry: PetCatalogEntry }
  | { kind: 'community'; entry: PetCommunityEntry }

const CODEX_STATES: Array<{ state: CodexAnimationState; label: () => string }> = [
  { state: 'idle', label: () => t('Pet.animIdle') },
  { state: 'running', label: () => t('Pet.animRunning') },
  { state: 'waiting', label: () => t('Pet.animWaiting') },
  { state: 'review', label: () => t('Pet.animReview') },
  { state: 'running-right', label: () => t('Pet.animRunRight') },
  { state: 'running-left', label: () => t('Pet.animRunLeft') },
  { state: 'waving', label: () => t('Pet.animWaving') },
  { state: 'jumping', label: () => t('Pet.animJumping') },
  { state: 'failed', label: () => t('Pet.animFailed') }
]

const NATIVE_POSES: Array<{ pose: PetPose; walking?: boolean; label: () => string }> = [
  { pose: 'idle', label: () => t('Pet.animIdle') },
  { pose: 'running', label: () => t('Pet.animRunning') },
  { pose: 'waiting', label: () => t('Pet.animWaiting') },
  { pose: 'review', label: () => t('Pet.animReview') },
  { pose: 'idle', walking: true, label: () => t('Pet.animRunRight') },
  { pose: 'waving', label: () => t('Pet.animWaving') },
  { pose: 'jumping', label: () => t('Pet.animJumping') },
  { pose: 'sit', label: () => t('Pet.animSit') },
  { pose: 'nap', label: () => t('Pet.animNap') },
  { pose: 'failed', label: () => t('Pet.animFailed') }
]

export function sourceBadgeLabel(source: PetMetadata['source'] | 'petdex' | 'official' | 'builtin' | 'plugin'): string {
  switch (source) {
    case 'plugin': return t('Pet.sourcePlugin')
    case 'builtin': return t('Pet.sourceBuiltin')
    case 'local': return t('Pet.sourceLocal')
    case 'codex': return t('Pet.sourceCodex')
    case 'petdex': return t('Pet.sourcePetdex')
    default: return t('Pet.sourceOfficial')
  }
}

export function formatBadgeLabel(format: 'antumi' | 'codex' | undefined, spriteVersion?: 1 | 2): string {
  if (format === 'codex') return spriteVersion === 2 ? t('Pet.formatCodexV2') : t('Pet.formatCodexV1')
  return t('Pet.formatNative')
}

export function PetDetailModal({
  target,
  selectedId,
  installedEntry,
  download,
  busy,
  error,
  onClose,
  onUse,
  onInstall,
  onCancelDownload,
  onRemove
}: {
  target: PetPreviewTarget
  selectedId: string
  installedEntry: PetMetadata | undefined
  download: { id: string; received: number; total: number } | undefined
  busy: boolean
  error: string | null
  onClose: () => void
  onUse: (id: string) => void
  onInstall: () => void
  onCancelDownload: (id: string) => void
  onRemove?: (id: string) => void
}) {
  const locale = useLocale((s) => s.locale)
  const reduced = useReducedMotion()
  const [codexState, setCodexState] = useState<CodexAnimationState | 'gaze'>('idle')
  const [nativeIndex, setNativeIndex] = useState(0)
  const [look, setLook] = useState({ x: 0, y: 0 })

  useEffect(() => {
    setCodexState('idle')
    setNativeIndex(0)
    setLook({ x: 0, y: 0 })
  }, [target])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const id = installedEntry?.id ?? target.entry.id
  const isBuiltin = target.kind !== 'community' && target.entry.id === 'clay'
  const isInstalled = isBuiltin || Boolean(installedEntry)
  const isActive = isBuiltin ? selectedId === 'clay' : Boolean(installedEntry && selectedId === installedEntry.id)
  const catalogPreview = target.kind === 'catalog'
    ? target.entry.preview
    : target.kind === 'installed'
      ? target.catalog?.preview
      : undefined

  const loadedInstalled = usePetResource(
    id,
    target.kind === 'community' || isBuiltin || !installedEntry
  )
  const communityPreview = useCommunityPreview(
    target.kind === 'community' ? target.entry.slug : null,
    target.kind === 'community' ? target.entry.spritesheetUrl : undefined,
    target.kind === 'community' ? target.entry.spriteVersion : undefined,
    target.kind === 'community',
    true,
    false
  )

  const displayName = target.kind === 'community'
    ? target.entry.displayName
    : target.entry.name[locale === 'zh-CN' ? 'zh' : 'en']
  const description = target.kind === 'community'
    ? (target.entry.description ?? '')
    : target.entry.description[locale === 'zh-CN' ? 'zh' : 'en']
  const format: 'antumi' | 'codex' = target.kind === 'community'
    ? 'codex'
    : (target.entry.format ?? 'antumi')
  const spriteVersion = target.kind === 'community'
    ? (communityPreview.asset?.grid.spriteVersion ?? target.entry.spriteVersion)
    : target.entry.spriteVersion
  const source = target.kind === 'community'
    ? 'petdex'
    : isBuiltin
      ? 'builtin'
      : installedEntry?.plugin ? 'plugin' : (target.entry.source ?? 'official')
  const author = target.kind === 'community' ? target.entry.author : (target.entry.author ?? null)
  const license = target.kind === 'community' ? target.entry.license : (target.entry.license ?? null)
  const version = target.kind === 'community'
    ? (installedEntry?.version ?? `v${spriteVersion}`)
    : target.entry.version
  const pageUrl = target.kind === 'community'
    ? target.entry.pageUrl
    : (target.entry.homepage ?? null)
  const tags = target.kind === 'community' ? [...target.entry.vibes, ...target.entry.tags].slice(0, 8) : []

  const isCodexV2 = format === 'codex' && spriteVersion === 2
  const nativePreset = NATIVE_POSES[nativeIndex] ?? { pose: 'idle' as const, label: () => t('Pet.animIdle') }

  const handleStageMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!isCodexV2 && format !== 'antumi') return
    const rect = event.currentTarget.getBoundingClientRect()
    const dx = (event.clientX - (rect.left + rect.width / 2)) / Math.max(40, rect.width / 2)
    const dy = ((rect.top + rect.height / 2) - event.clientY) / Math.max(40, rect.height / 2)
    setLook({ x: Math.max(-1, Math.min(1, dx)), y: Math.max(-1, Math.min(1, dy)) })
  }

  return (
    <div className="pet-modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="pet-modal"
        role="dialog"
        aria-modal="true"
        aria-label={displayName}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="pet-modal-header">
          <div className="pet-modal-title-group">
            <h4 className="pet-modal-title">{displayName}</h4>
            <div className="pet-badge-row">
              <span className="pet-badge">{formatBadgeLabel(format, spriteVersion)}</span>
              <span className="pet-badge">{sourceBadgeLabel(source)}</span>
              {isActive && <span className="pet-badge pet-badge-active">{t('Pet.inUse')}</span>}
            </div>
          </div>
          <button type="button" className="button ghost icon-only" aria-label={t('Pet.previewClose')} onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <div
          className="pet-modal-stage"
          onPointerMove={handleStageMove}
          onPointerLeave={() => setLook({ x: 0, y: 0 })}
        >
          {target.kind === 'community' ? (
            communityPreview.asset ? (
              <CodexPetSprite
                spritesheet={communityPreview.asset.spritesheet}
                grid={communityPreview.asset.grid}
                pose="idle"
                walking={false}
                lookX={look.x}
                lookY={look.y}
                reduced={reduced}
                size={152}
                forcedState={codexState === 'gaze' ? undefined : codexState}
              />
            ) : (
              <span className="pet-thumb-status">
                {communityPreview.error ? t('Pet.communityPreviewFailed') : t('Pet.communityPreviewLoading')}
              </span>
            )
          ) : isBuiltin ? (
            <span className="pet-modal-native-box">
              <PetSprite
                resource={BUILTIN_PET}
                pose={nativePreset.pose}
                walking={Boolean(nativePreset.walking)}
                lookX={look.x}
                lookY={look.y}
                reduced={reduced}
                size={152}
              />
            </span>
          ) : !installedEntry && catalogPreview ? (
            <img className="pet-modal-catalog-img" src={catalogPreview} alt={displayName} />
          ) : !installedEntry ? (
            null
          ) : loadedInstalled.format === 'codex' ? (
            <CodexPetSprite
              spritesheet={loadedInstalled.spritesheet}
              grid={loadedInstalled.manifest.codex}
              pose="idle"
              walking={false}
              lookX={look.x}
              lookY={look.y}
              reduced={reduced}
              size={152}
              forcedState={codexState === 'gaze' ? undefined : codexState}
            />
          ) : loadedInstalled.manifest.id === id ? (
            <span className="pet-modal-native-box">
              <PetSprite
                resource={loadedInstalled}
                pose={nativePreset.pose}
                walking={Boolean(nativePreset.walking)}
                lookX={look.x}
                lookY={look.y}
                reduced={reduced}
                size={152}
              />
            </span>
          ) : (
            <span className="pet-thumb-status">{t('Pet.communityPreviewLoading')}</span>
          )}
        </div>

        {format === 'codex' && (target.kind === 'community' ? Boolean(communityPreview.asset) : Boolean(installedEntry) && loadedInstalled.format === 'codex') && (
          <div className="pet-modal-controls">
            <div className="pet-anim-chips" role="group">
              {isCodexV2 && (
                <button
                  type="button"
                  className={`pet-chip${codexState === 'gaze' ? ' active' : ''}`}
                  onClick={() => setCodexState('gaze')}
                >
                  {t('Pet.animGaze')}
                </button>
              )}
              {CODEX_STATES.map((item) => (
                <button
                  key={item.state}
                  type="button"
                  className={`pet-chip${codexState === item.state ? ' active' : ''}`}
                  onClick={() => setCodexState(item.state)}
                >
                  {item.label()}
                </button>
              ))}
            </div>
            {isCodexV2 && codexState === 'gaze' && (
              <p className="pet-modal-hint">{t('Pet.previewHintV2')}</p>
            )}
          </div>
        )}

        {format === 'antumi' && (isBuiltin || (installedEntry && loadedInstalled.manifest.id === id)) && (
          <div className="pet-modal-controls">
            <div className="pet-anim-chips" role="group">
              {NATIVE_POSES.map((item, index) => (
                <button
                  key={`${item.pose}-${item.walking ? 'walk' : 'pose'}`}
                  type="button"
                  className={`pet-chip${nativeIndex === index ? ' active' : ''}`}
                  onClick={() => setNativeIndex(index)}
                >
                  {item.label()}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="pet-modal-meta">
          {description && <p className="pet-modal-description">{description}</p>}
          <dl className="pet-meta-grid">
            <dt>{t('Pet.formatLabel')}</dt>
            <dd>{formatBadgeLabel(format, spriteVersion)}</dd>
            <dt>{t('Pet.sourceLabel')}</dt>
            <dd>{sourceBadgeLabel(source)}</dd>
            <dt>{t('Pet.versionLabel')}</dt>
            <dd>{version}</dd>
            {author && (
              <>
                <dt>{t('Pet.authorBy', { author: '' }).replace(/[：:]\s*$/, '')}</dt>
                <dd>{author}</dd>
              </>
            )}
            <dt>{t('Pet.licenseLabel')}</dt>
            <dd>{license || t('Pet.licenseUnspecified')}</dd>
          </dl>
          {tags.length > 0 && (
            <div className="pet-tag-list">
              {tags.map((tag) => <span key={tag} className="pet-tag">#{tag}</span>)}
            </div>
          )}
        </div>

        {download && (
          <div className="pet-modal-progress">
            <progress value={download.received} max={download.total || 1} aria-label={t('Pet.downloadProgress')} />
            <span>{t('Pet.downloading', { percent: Math.floor(download.received / Math.max(1, download.total) * 100) })}</span>
          </div>
        )}
        {error && <p className="pet-style-error" role="alert">{error}</p>}

        <div className="pet-modal-footer">
          <div className="pet-modal-footer-left">
            {pageUrl && (
              <a className="button ghost" href={pageUrl} target="_blank" rel="noreferrer">
                <ExternalIcon />
                {t('Pet.openInPetdex')}
              </a>
            )}
            {!isBuiltin && isInstalled && !installedEntry?.plugin && !download && onRemove && (
              <button type="button" className="button ghost" disabled={busy} onClick={() => onRemove(id)}>
                {t('Pet.remove')}
              </button>
            )}
          </div>
          <div className="pet-modal-footer-right">
            {download ? (
              <button type="button" className="button ghost" onClick={() => onCancelDownload(download.id)}>
                {t('Pet.cancelDownload')}
              </button>
            ) : isInstalled ? (
              <button type="button" className="button primary" disabled={isActive || busy} onClick={() => onUse(id)}>
                {isActive ? t('Pet.inUse') : t('Pet.useNow')}
              </button>
            ) : target.kind !== 'installed' ? (
              <button type="button" className="button primary" disabled={busy} onClick={onInstall}>
                {t('Pet.communityInstall')}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  )
}
