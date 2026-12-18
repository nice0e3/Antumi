import { useCallback, useEffect, useRef, useState } from 'react'
import {
  RpcError,
  type PetCommunityEntry,
  type PetCommunitySearchResult,
  type PetCommunitySort,
  type PetLibraryState
} from '@antumi/protocol'
import { t } from '../i18n'
import { cancelPet, installCommunityPet, isLatestPetSelectionIntent, nextPetSelectionIntent, searchCommunityPets } from '../pet-library'
import { setPreference } from '../preferences'
import { formatBadgeLabel } from './PetDetailModal'
import { CommunityPetThumb } from './PetThumbnail'
import { RefreshIcon, SearchIcon } from './icons'

const KINDS: Array<{ value: string; label: () => string }> = [
  { value: '', label: () => t('Pet.communityKindAll') },
  { value: 'character', label: () => t('Pet.communityKindCharacter') },
  { value: 'creature', label: () => t('Pet.communityKindCreature') },
  { value: 'object', label: () => t('Pet.communityKindObject') }
]

const SORTS: Array<{ value: PetCommunitySort; label: () => string }> = [
  { value: 'popular', label: () => t('Pet.communitySortPopular') },
  { value: 'newest', label: () => t('Pet.communitySortNewest') },
  { value: 'curated', label: () => t('Pet.communitySortCurated') }
]

const DEFAULT_VIBES = [
  'cozy', 'calm', 'playful', 'cheerful', 'focused', 'wholesome',
  'mystical', 'heroic', 'edgy', 'mischievous', 'chaotic', 'melancholic'
]

export function shouldSubmitCommunitySearch(event: { key: string; isComposing?: boolean; keyCode?: number }): boolean {
  return event.key === 'Enter' && !event.isComposing && event.keyCode !== 229
}

// Updating `query` already triggers the search effect with the new term; calling loadPage
// in the same event handler would read the stale `query` closure and fire a duplicate search.
export function planCommunitySearchSubmit(queryInput: string, activeQuery: string): { nextQuery: string; reloadImmediately: boolean } {
  const nextQuery = queryInput.trim()
  return { nextQuery, reloadImmediately: nextQuery === activeQuery }
}

export function PetCommunityBrowser({
  libraryState,
  selectedId,
  ecosystemSupported,
  onPreview
}: {
  libraryState: PetLibraryState
  selectedId: string
  ecosystemSupported: boolean
  onPreview: (entry: PetCommunityEntry) => void
}) {
  const [queryInput, setQueryInput] = useState('')
  const [query, setQuery] = useState('')
  const [composing, setComposing] = useState(false)
  const [kind, setKind] = useState('')
  const [vibe, setVibe] = useState('')
  const [sort, setSort] = useState<PetCommunitySort>('popular')
  const [items, setItems] = useState<PetCommunityEntry[]>([])
  const [total, setTotal] = useState<number | null>(null)
  const [nextCursor, setNextCursor] = useState<number | null>(null)
  const [facets, setFacets] = useState<PetCommunitySearchResult['facets']>()
  const [stale, setStale] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [installError, setInstallError] = useState<string | null>(null)
  const requestId = useRef(0)

  useEffect(() => {
    if (composing) return
    const timer = setTimeout(() => setQuery(queryInput.trim()), 260)
    return () => clearTimeout(timer)
  }, [queryInput, composing])

  const loadPage = useCallback(async (cursor: number, append: boolean, refresh = false) => {
    if (!ecosystemSupported) return
    const current = ++requestId.current
    if (append) setLoadingMore(true)
    else setLoading(true)
    setError(null)
    try {
      const result = await searchCommunityPets({
        ...(query ? { query } : {}),
        ...(kind ? { kind } : {}),
        ...(vibe ? { vibe } : {}),
        sort,
        cursor,
        limit: 24,
        ...(refresh ? { refresh: true } : {})
      })
      if (current !== requestId.current) return
      setItems((prev) => {
        if (!append) return result.pets
        const seen = new Set(prev.map((p) => p.slug))
        return [...prev, ...result.pets.filter((p) => !seen.has(p.slug))]
      })
      setTotal(result.total)
      setNextCursor(result.nextCursor)
      if (result.facets) setFacets(result.facets)
      setStale(Boolean(result.stale))
    } catch (caught) {
      if (current !== requestId.current) return
      const reason = caught instanceof RpcError ? (caught.message || caught.reason) : (caught instanceof Error ? caught.message : String(caught))
      setError(t('Pet.communityUnavailable', { reason }))
    } finally {
      if (current === requestId.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [ecosystemSupported, query, kind, vibe, sort])

  useEffect(() => {
    if (ecosystemSupported) void loadPage(0, false, false)
  }, [ecosystemSupported, loadPage])

  const handleInstallOrUse = async (entry: PetCommunityEntry) => {
    setInstallError(null)
    const token = nextPetSelectionIntent()
    const installed = libraryState.installed.find((p) => p.source === 'petdex' && p.sourceSlug === entry.slug)
    if (installed) {
      setPreference('petStyle', installed.id)
      return
    }
    try {
      const result = await installCommunityPet(entry.slug, entry, 'rename')
      if (isLatestPetSelectionIntent(token)) setPreference('petStyle', result.pet.id)
    } catch (caught) {
      if (caught instanceof RpcError && caught.reason === 'pet-cancelled') return
      const reason = caught instanceof RpcError ? (caught.message || caught.reason) : (caught instanceof Error ? caught.message : String(caught))
      setInstallError(t('Pet.downloadFailedBecause', { reason }))
    }
  }

  if (!ecosystemSupported) {
    return <p className="settings-note">{t('Pet.ecosystemUnavailable')}</p>
  }

  const vibeOptions = facets?.vibes && Object.keys(facets.vibes).length > 0
    ? Object.keys(facets.vibes).sort((a, b) => (facets.vibes[b] ?? 0) - (facets.vibes[a] ?? 0))
    : DEFAULT_VIBES

  return (
    <div className="pet-community">
      <div className="pet-community-toolbar">
        <label className="pet-community-search">
          <SearchIcon />
          <input
            type="search"
            value={queryInput}
            placeholder={t('Pet.communitySearchPlaceholder')}
            aria-label={t('Pet.communitySearchPlaceholder')}
            onChange={(event) => setQueryInput(event.target.value)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={(event) => {
              setComposing(false)
              setQueryInput(event.currentTarget.value)
            }}
            onKeyDown={(event) => {
              if (!shouldSubmitCommunitySearch({
                key: event.key,
                isComposing: composing || event.nativeEvent.isComposing,
                keyCode: event.nativeEvent.keyCode
              })) return
              event.preventDefault()
              const plan = planCommunitySearchSubmit(event.currentTarget.value, query)
              if (plan.reloadImmediately) {
                void loadPage(0, false, false)
              } else {
                setQuery(plan.nextQuery)
              }
            }}
          />
        </label>

        <select
          className="pet-community-select"
          value={sort}
          aria-label={t('Pet.communitySortPopular')}
          onChange={(event) => setSort(SORTS.find((item) => item.value === event.target.value)?.value ?? 'popular')}
        >
          {SORTS.map((item) => (
            <option key={item.value} value={item.value}>{item.label()}</option>
          ))}
        </select>

        <select
          className="pet-community-select"
          value={vibe}
          aria-label={t('Pet.communityVibeAll')}
          onChange={(event) => setVibe(event.target.value)}
        >
          <option value="">{t('Pet.communityVibeAll')}</option>
          {vibeOptions.map((item) => (
            <option key={item} value={item}>
              {facets?.vibes[item] ? `${item} (${facets.vibes[item]})` : item}
            </option>
          ))}
        </select>

        <button
          type="button"
          className="button ghost"
          disabled={loading}
          onClick={() => void loadPage(0, false, true)}
        >
          <RefreshIcon />
          {t('Pet.communityRefresh')}
        </button>
      </div>

      <div className="pet-community-filters">
        <div className="pet-filter-chips" role="group">
          {KINDS.map((item) => {
            const count = item.value ? facets?.kinds[item.value] : undefined
            return (
              <button
                key={item.value || 'all'}
                type="button"
                className={`pet-chip${kind === item.value ? ' active' : ''}`}
                onClick={() => setKind(item.value)}
              >
                {item.label()}{count !== undefined ? ` (${count})` : ''}
              </button>
            )
          })}
        </div>
        {total !== null && (
          <span className="pet-community-total">{t('Pet.communityTotal', { total })}</span>
        )}
      </div>

      <p className="settings-note pet-community-disclaimer">
        {t('Pet.communityDisclaimer')}{' '}
        <a href="https://petdex.dev/legal/takedown" target="_blank" rel="noreferrer">{t('Pet.communityTakedown')}</a>
      </p>

      {stale && <p className="pet-import-notice" role="status">{t('Pet.communityOfflineStale')}</p>}
      {error && (
        <div className="pet-community-error" role="alert">
          <span>{error}</span>
          <button type="button" className="button ghost" onClick={() => void loadPage(0, false, true)}>
            {t('Pet.communityRetry')}
          </button>
        </div>
      )}
      {installError && <p className="pet-style-error" role="alert">{installError}</p>}

      {loading && items.length === 0 ? (
        <div className="pet-community-loading">{t('Pet.communityLoading')}</div>
      ) : items.length === 0 && !error ? (
        <div className="pet-community-empty">{t('Pet.communityEmpty')}</div>
      ) : (
        <>
          <div className="pet-style-picker pet-community-grid">
            {items.map((entry) => {
              const installed = libraryState.installed.find((p) => p.source === 'petdex' && p.sourceSlug === entry.slug)
              const active = Boolean(installed && selectedId === installed.id)
              const download = libraryState.downloads.find((d) => d.sourceSlug === entry.slug)
              const percent = download ? Math.floor(download.received / Math.max(1, download.total) * 100) : 0
              return (
                <div
                  key={entry.slug}
                  className={`pet-style-card pet-community-card${active ? ' active' : ''}`}
                >
                  <button
                    type="button"
                    className="pet-style-option"
                    aria-checked={active}
                    onClick={() => onPreview(entry)}
                  >
                    <CommunityPetThumb entry={entry} size={88} />
                    <span className="pet-style-name">
                      <span className="pet-card-title-text">{entry.displayName}</span>
                      <span className="pet-style-check" aria-hidden="true">{active ? '✓' : ''}</span>
                    </span>
                    <div className="pet-badge-row">
                      <span className="pet-badge">{formatBadgeLabel('codex', entry.spriteVersion)}</span>
                      {entry.kind && <span className="pet-badge">{entry.kind}</span>}
                      {active ? (
                        <span className="pet-badge pet-badge-active">{t('Pet.inUse')}</span>
                      ) : installed ? (
                        <span className="pet-badge">{t('Pet.communityInstalled')}</span>
                      ) : null}
                    </div>
                    {entry.description && (
                      <span className="pet-style-description pet-card-clamp">{entry.description}</span>
                    )}
                    {entry.author && (
                      <span className="pet-style-status">{t('Pet.authorBy', { author: entry.author })}</span>
                    )}
                  </button>

                  {download ? (
                    <div className="pet-style-actions">
                      <progress value={download.received} max={download.total || 1} aria-label={t('Pet.downloadProgress')} />
                      <span className="pet-progress-label">{percent}%</span>
                      <button
                        type="button"
                        className="button ghost"
                        onClick={() => { nextPetSelectionIntent(); void cancelPet(download.id).catch(() => {}) }}
                      >
                        {t('Pet.cancelDownload')}
                      </button>
                    </div>
                  ) : (
                    <div className="pet-style-actions">
                      <button type="button" className="button ghost" onClick={() => onPreview(entry)}>
                        {t('Pet.previewAction')}
                      </button>
                      <button
                        type="button"
                        className={active ? 'button ghost' : 'button'}
                        disabled={active}
                        onClick={() => void handleInstallOrUse(entry)}
                      >
                        {active ? t('Pet.inUse') : installed ? t('Pet.useNow') : t('Pet.communityInstall')}
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          {nextCursor !== null && (
            <div className="pet-community-more">
              <button
                type="button"
                className="button"
                disabled={loadingMore}
                onClick={() => void loadPage(nextCursor, true, false)}
              >
                {loadingMore ? t('Pet.communityLoading') : t('Pet.communityLoadMore')}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
