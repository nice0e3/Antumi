import { useEffect, useRef, useState } from 'react'
import type { PetCatalogEntry, PetCommunityEntry, PetMetadata } from '@antumi/protocol'
import { t } from '../i18n'
import { BUILTIN_PET, useCommunityPreview, usePetResource } from '../pet-library'
import { useReducedMotion } from '../reduced-motion'
import { CodexPetSprite } from './CodexPetSprite'

export function InstalledPetThumb({ entry, catalog, size = 88 }: {
  entry: PetMetadata
  catalog?: PetCatalogEntry
  size?: number
}) {
  const reduced = useReducedMotion()
  const isBuiltin = entry.id === 'clay'
  const isCodex = entry.format === 'codex'
  const resource = usePetResource(entry.id, isBuiltin || (!isCodex && Boolean(catalog)))

  if (isBuiltin) {
    return (
      <span
        className="pet-style-art pet-style-builtin"
        style={{ width: size, height: size, backgroundImage: `url(${BUILTIN_PET.atlas})` }}
        aria-hidden="true"
      />
    )
  }
  if (!isCodex && catalog) {
    return <img className="pet-style-art" src={catalog.preview} width={size} height={size} style={{ width: size, height: size }} alt="" />
  }
  if (resource.format === 'codex') {
    return (
      <span className="pet-style-art pet-thumb-codex" style={{ width: size, height: size }}>
        <CodexPetSprite
          spritesheet={resource.spritesheet}
          grid={resource.manifest.codex}
          pose="idle"
          walking={false}
          lookX={0}
          lookY={0}
          reduced={reduced}
          size={size}
        />
      </span>
    )
  }
  if (resource.manifest.id === entry.id) {
    return (
      <span
        className="pet-style-art pet-style-builtin"
        style={{ width: size, height: size, backgroundImage: `url(${resource.atlas})` }}
        aria-hidden="true"
      />
    )
  }
  return <span className="pet-style-art pet-thumb-placeholder" style={{ width: size, height: size }} aria-hidden="true" />
}

export function CommunityPetThumb({ entry, size = 88 }: {
  entry: PetCommunityEntry
  size?: number
}) {
  const reduced = useReducedMotion()
  const hostRef = useRef<HTMLSpanElement>(null)
  const [inView, setInView] = useState(typeof IntersectionObserver === 'undefined')
  const [visible, setVisible] = useState(inView)

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return
    const node = hostRef.current
    if (!node) return
    const observer = new IntersectionObserver(
      (entries) => {
        setInView(entries.at(-1)?.isIntersecting ?? false)
        if (entries.some((item) => item.isIntersecting)) setVisible(true)
      },
      { rootMargin: '160px' }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const { asset, loading, error } = useCommunityPreview(entry.slug, entry.spritesheetUrl, entry.spriteVersion, visible, false, true)

  return (
    <span ref={hostRef} className="pet-style-art pet-thumb-codex" style={{ width: size, height: size }}>
      {asset ? (
        <CodexPetSprite
          spritesheet={asset.spritesheet}
          grid={asset.grid}
          pose="idle"
          walking={false}
          lookX={0}
          lookY={0}
          reduced={reduced}
          paused={!inView}
          size={size}
        />
      ) : (
        <span className="pet-thumb-status" aria-hidden="true">
          {error ? t('Pet.communityPreviewFailed') : loading ? t('Pet.communityPreviewLoading') : '…'}
        </span>
      )}
    </span>
  )
}
