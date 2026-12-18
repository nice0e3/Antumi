import { useEffect, useState } from 'react'
import { create } from 'zustand'
import {
  codexSpritesheetFile,
  isCodexPetResource,
  PetCatalog,
  PetManifest,
  type CodexPetGrid,
  type PetCommunityEntry,
  type PetCommunitySearchParams,
  type PetCommunitySearchResult,
  type PetConflictStrategy,
  type PetImportResult,
  type PetLibraryState,
  type PetLocalScanCandidate,
  type RpcConnection
} from '@antumi/protocol'
import catalog from '../../../../protocol/src/pet-catalog.json'
import manifest from './assets/pets/clay-manifest.json'
import atlas from './assets/pets/clay.webp'
import walk from './assets/pets/clay-walk.webp'
import texture from './assets/pets/face-textures.webp'
import typing from './assets/pets/clay-typing.webp'
import typingBase from './assets/pets/clay-typing-base.webp'
import { base64ToBytes } from './base64'
import { useCore } from './core-store'
import { PetResourceCache, type AntumiPetResource, type PetResource } from './pet-resource-cache'

export const BUILTIN_PET: AntumiPetResource = {
  format: 'antumi',
  manifest: PetManifest.parse(manifest),
  atlas,
  walk,
  texture,
  typing: { image: typing, base: typingBase }
}
const initial: PetLibraryState = { catalog: PetCatalog.parse(catalog).pets, installed: [], downloads: [] }
export const usePetLibraryStore = create<{ state: PetLibraryState; ready: boolean }>(() => ({ state: initial, ready: false }))
const followers = new WeakMap<RpcConnection, { count: number; stop(): void }>()
function follow(rpc: RpcConnection): () => void {
  let follower = followers.get(rpc)
  if (!follower) {
    let live = true
    usePetLibraryStore.setState({ state: initial, ready: false })
    const stop = rpc.on('pets.changed', (state) => { if (live) usePetLibraryStore.setState({ state }) })
    void rpc.call('pets.list', {}).then((state) => { if (live) usePetLibraryStore.setState({ state, ready: true }) }).catch(() => {})
    follower = { count: 0, stop: () => { live = false; stop() } }; followers.set(rpc, follower)
  }
  follower.count++
  const current = follower
  return () => { if (!--current.count) { current.stop(); followers.delete(rpc) } }
}

export function usePetLibrary(): { state: PetLibraryState; ready: boolean; supported: boolean; ecosystemSupported: boolean } {
  const rpc = useCore((s) => s.rpc), state = usePetLibraryStore((s) => s.state), ready = usePetLibraryStore((s) => s.ready)
  const supported = rpc?.features.includes('pets') ?? false
  const ecosystemSupported = rpc?.features.includes('pets-ecosystem') ?? false
  useEffect(() => rpc && supported ? follow(rpc) : undefined, [rpc, supported])
  return { state, ready: supported && ready, supported, ecosystemSupported }
}

function connection(feature: 'pets' | 'pets-ecosystem' = 'pets'): RpcConnection {
  const rpc = useCore.getState().rpc
  if (!rpc?.features.includes(feature)) throw new Error('pets-unavailable')
  return rpc
}

export async function refreshPets(): Promise<void> {
  const state = await connection().call('pets.list', { refresh: true }); usePetLibraryStore.setState({ state, ready: true })
}
export async function installPet(id: string): Promise<void> {
  const state = await connection().call('pets.install', { id }); usePetLibraryStore.setState({ state })
}
export async function cancelPet(id: string): Promise<void> { await connection().call('pets.cancel', { id }) }
export function removePet(id: string): Promise<void> {
  return connection().call('pets.remove', { id }).then((state) => { usePetLibraryStore.setState({ state }) })
}

let petSelectionIntent = 0
export function nextPetSelectionIntent(): number { return ++petSelectionIntent }
export function isLatestPetSelectionIntent(token: number): boolean { return token === petSelectionIntent }

export async function importLocalPet(
  sourcePath: string,
  conflict: PetConflictStrategy = 'reject',
  source: 'local' | 'codex' = 'local'
): Promise<PetImportResult> {
  const result = await connection('pets-ecosystem').call('pets.importLocal', { path: sourcePath, conflict, source })
  usePetLibraryStore.setState({ state: result.state, ready: true })
  return result
}

export async function scanLocalPets(): Promise<PetLocalScanCandidate[]> {
  return connection('pets-ecosystem').call('pets.scanLocal', {})
}

export async function searchCommunityPets(params: PetCommunitySearchParams): Promise<PetCommunitySearchResult> {
  return connection('pets-ecosystem').call('pets.communitySearch', params)
}

export async function installCommunityPet(
  slug: string,
  entry?: PetCommunityEntry,
  conflict: PetConflictStrategy = 'reject'
): Promise<PetImportResult> {
  const result = await connection('pets-ecosystem').call('pets.communityInstall', { slug, ...(entry ? { entry } : {}), conflict })
  usePetLibraryStore.setState({ state: result.state, ready: true })
  return result
}

const caches = new WeakMap<RpcConnection, PetResourceCache>()
function resources(rpc: RpcConnection): PetResourceCache {
  let cache = caches.get(rpc)
  if (!cache) {
    cache = new PetResourceCache(async (key) => {
      const id = key.split('@')[0] ?? ''
      const data = await rpc.call('pets.read', { id })
      const url = (base64: string, type = 'image/webp') => URL.createObjectURL(new Blob([base64ToBytes(base64)], { type }))
      if (isCodexPetResource(data)) {
        const assetName = codexSpritesheetFile(data.manifest)
        const base64 = (data.assets as Record<string, string>)[assetName] ?? ''
        const mimeType = assetName === 'spritesheet.png' ? 'image/png' : 'image/webp'
        return { format: 'codex', manifest: data.manifest, spritesheet: url(base64, mimeType) }
      }
      const { manifest, assets } = data
      return {
        format: 'antumi',
        manifest,
        atlas: url(assets['poses.webp']),
        walk: url(assets['walk.webp']),
        texture: url(assets['face.webp']),
        ...(manifest.rig.typing && assets['typing.webp'] && assets['typing-base.webp']
          ? { typing: { image: url(assets['typing.webp']), base: url(assets['typing-base.webp']) } }
          : {})
      }
    }, (resource) => {
      if (resource.format === 'codex') {
        URL.revokeObjectURL(resource.spritesheet)
        return
      }
      for (const url of [resource.atlas, resource.walk, resource.texture, ...(resource.typing ? [resource.typing.image, resource.typing.base] : [])]) {
        URL.revokeObjectURL(url)
      }
    })
    caches.set(rpc, cache)
  }
  return cache
}

export function usePetResource(id: string, disabled = false): PetResource {
  const { state } = usePetLibrary(), rpc = useCore((s) => s.rpc)
  const installed = state.installed.find((p) => p.id === id)
  const hasInstalled = Boolean(installed)
  const versionKey = installed ? `${installed.version}:${installed.installedAt ?? 0}` : ''
  const [loaded, setLoaded] = useState<{ key: string; resource: PetResource } | null>(null)
  const key = `${id}@${versionKey}`
  useEffect(() => {
    if (id === 'clay' || disabled || !hasInstalled || !rpc?.features.includes('pets')) return
    const handle = resources(rpc).acquire(key); let live = true
    void handle.resource.then((resource) => { if (live) setLoaded({ key, resource }) }).catch(() => { if (live) setLoaded(null) })
    return () => { live = false; handle.release(); setLoaded(null) }
  }, [key, id, disabled, hasInstalled, rpc])
  return !disabled && hasInstalled && loaded?.key === key ? loaded.resource : BUILTIN_PET
}

export type CommunityPreviewAsset = {
  slug: string
  spritesheet: string
  grid: CodexPetGrid
}

const MAX_PREVIEW_CACHE = 48
const MAX_CONCURRENT_PREVIEWS = 4
type PreviewQueueTask = {
  run: () => void
  cancelled: boolean
}
type PreviewEntry = {
  refs: number
  promise: Promise<CommunityPreviewAsset>
  asset?: CommunityPreviewAsset
  task?: PreviewQueueTask
}
type PreviewPool = {
  map: Map<string, PreviewEntry>
  active: number
  queue: PreviewQueueTask[]
}
const previewCaches = new WeakMap<RpcConnection, PreviewPool>()

function previewPoolFor(rpc: RpcConnection): PreviewPool {
  let pool = previewCaches.get(rpc)
  if (!pool) {
    pool = { map: new Map(), active: 0, queue: [] }
    previewCaches.set(rpc, pool)
  }
  return pool
}

function drainPreviewQueue(pool: PreviewPool): void {
  while (pool.active < MAX_CONCURRENT_PREVIEWS && pool.queue.length > 0) {
    const next = pool.queue.shift()
    if (!next || next.cancelled) continue
    pool.active++
    next.run()
  }
}

function evictIdlePreviews(map: Map<string, PreviewEntry>): void {
  if (map.size <= MAX_PREVIEW_CACHE) return
  for (const [key, entry] of map) {
    if (map.size <= MAX_PREVIEW_CACHE) break
    if (entry.refs === 0) {
      map.delete(key)
      if (entry.asset) URL.revokeObjectURL(entry.asset.spritesheet)
    }
  }
}

export function useCommunityPreview(
  slug: string | null,
  spritesheetUrl?: string,
  spriteVersion?: 1 | 2,
  enabled = true,
  priority = false,
  thumbnail = false
): { asset: CommunityPreviewAsset | null; loading: boolean; error: boolean } {
  const rpc = useCore((s) => s.rpc)
  const supported = rpc?.features.includes('pets-ecosystem') ?? false
  const thumbnailSupported = rpc?.features.includes('pets-community-thumbnails') ?? false
  const wantThumbnail = thumbnail && thumbnailSupported
  const [state, setState] = useState<{ key: string; asset: CommunityPreviewAsset | null; loading: boolean; error: boolean }>({
    key: '',
    asset: null,
    loading: false,
    error: false
  })
  const key = slug ? JSON.stringify([wantThumbnail ? 'thumb' : 'full', slug, spritesheetUrl ?? '', spriteVersion]) : ''

  useEffect(() => {
    if (!enabled || !slug || !rpc || !supported) return
    const pool = previewPoolFor(rpc)
    const { map } = pool
    let entry = map.get(key)
    if (!entry) {
      let resolvePromise!: (asset: CommunityPreviewAsset) => void
      let rejectPromise!: (error: unknown) => void
      const promise = new Promise<CommunityPreviewAsset>((resolve, reject) => {
        resolvePromise = resolve
        rejectPromise = reject
      })
      const current: PreviewEntry = { refs: 0, promise }
      const task: PreviewQueueTask = {
        cancelled: false,
        run: () => {
          current.task = undefined
          void rpc.call('pets.communityPreview', {
            slug,
            ...(spritesheetUrl ? { spritesheetUrl } : {}),
            ...(spriteVersion ? { spriteVersion } : {}),
            ...(wantThumbnail ? { thumbnail: true } : {})
          }).then((result) => {
            const url = URL.createObjectURL(new Blob([base64ToBytes(result.data)], { type: result.mimeType }))
            if (map.get(key) !== current && current.refs === 0) {
              URL.revokeObjectURL(url)
              throw new Error('evicted')
            }
            const asset: CommunityPreviewAsset = {
              slug: result.slug,
              spritesheet: url,
              grid: {
                columns: result.columns,
                rows: result.rows,
                frameWidth: result.frameWidth,
                frameHeight: result.frameHeight,
                spriteVersion: result.spriteVersion
              }
            }
            current.asset = asset
            resolvePromise(asset)
          }).catch((error: unknown) => {
            if (map.get(key) === current) map.delete(key)
            rejectPromise(error)
          }).finally(() => {
            pool.active = Math.max(0, pool.active - 1)
            drainPreviewQueue(pool)
          })
        }
      }
      current.task = task
      if (priority) pool.queue.unshift(task)
      else pool.queue.push(task)
      entry = current
      map.set(key, entry)
      drainPreviewQueue(pool)
    } else {
      // Refresh LRU order and promote queued tasks if requested with priority.
      map.delete(key)
      map.set(key, entry)
      if (priority && entry.task && !entry.task.cancelled) {
        const index = pool.queue.indexOf(entry.task)
        if (index > 0) {
          pool.queue.splice(index, 1)
          pool.queue.unshift(entry.task)
        }
      }
    }
    entry.refs++
    evictIdlePreviews(map)
    const active = entry
    let live = true
    if (active.asset) {
      setState({ key, asset: active.asset, loading: false, error: false })
    } else {
      setState({ key, asset: null, loading: true, error: false })
      void active.promise.then(
        (asset) => { if (live) setState({ key, asset, loading: false, error: false }) },
        () => { if (live) setState({ key, asset: null, loading: false, error: true }) }
      )
    }
    return () => {
      live = false
      active.refs = Math.max(0, active.refs - 1)
      // Cancel unstarted queued preview fetches when all consumers unmount (e.g. search changed).
      if (active.refs === 0 && active.task) {
        active.task.cancelled = true
        const idx = pool.queue.indexOf(active.task)
        if (idx >= 0) pool.queue.splice(idx, 1)
        if (map.get(key) === active) map.delete(key)
      }
      evictIdlePreviews(map)
    }
  }, [key, slug, spritesheetUrl, spriteVersion, enabled, priority, rpc, supported, wantThumbnail])

  if (!enabled || !slug || !supported) return { asset: null, loading: false, error: false }
  if (state.key !== key) return { asset: null, loading: true, error: false }
  return { asset: state.asset, loading: state.loading, error: state.error }
}
