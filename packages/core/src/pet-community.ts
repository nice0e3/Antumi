import { mkdir, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { PetCommunityEntry, PetCommunitySearchResult, type CodexPetGrid, type PetCommunitySearchParams, type PetCommunityPreviewResult } from '@antumi/protocol'
import { readJsonIfExists, writePrivateJson } from '@antumi/protocol/node'
import { CodexPetJson, createCodexPackage, MAX_CODEX_ASSET_BYTES, normalizePetId, petDigest, resolveCodexLayout, resolveCodexThumbnailLayout, validateCodexImage, type PetPackage } from './pet-package'
import { Rejection } from './rejection'

const TTL = 5 * 60_000
// A whole download's deadline: spritesheets run to several MiB, and a slow link must still finish one.
export const PETDEX_DOWNLOAD_LIMIT_MS = 5 * 60_000
export const MAX_COMMUNITY_PREVIEW_CACHE = 64
export const MAX_COMMUNITY_THUMBNAIL_CACHE = 128
const IMAGE_CACHE_LIMITS = { previews: MAX_COMMUNITY_PREVIEW_CACHE, thumbnails: MAX_COMMUNITY_THUMBNAIL_CACHE }
const NullableText = z.string().nullable().optional()
const RemoteEntry = z.object({
  slug: z.string(), displayName: z.string(), description: NullableText, kind: NullableText, vibes: z.array(z.string()).optional(), tags: z.array(z.string()).optional(),
  spritesheetPath: NullableText, spritesheetUrl: NullableText, petJsonUrl: NullableText, zipUrl: NullableText, author: NullableText, license: NullableText,
  submittedBy: z.union([z.string(), z.object({ name: NullableText, imageUrl: NullableText })]).nullable().optional(), spriteVersionNumber: z.number().optional(),
  spriteVersion: z.number().optional(), dominantColor: NullableText, dexNumber: z.number().nullable().optional(), approvedAt: NullableText,
  metrics: z.object({ installCount: z.number().nullable().optional(), likeCount: z.number().nullable().optional() }).optional()
})
const RemoteSearch = z.object({ pets: z.array(RemoteEntry), total: z.number(), nextCursor: z.number().nullable().optional(), facets: z.object({ kinds: z.record(z.string(), z.number()), vibes: z.record(z.string(), z.number()) }).optional() })
const CacheRecord = z.object({ at: z.number(), result: PetCommunitySearchResult })
const DiskCache = z.record(z.string(), CacheRecord)
type CacheRecord = z.infer<typeof CacheRecord>
export type CommunityPreviewParams = { slug: string; spritesheetUrl?: string; spriteVersion?: 1 | 2; thumbnail?: boolean }
export type CommunityInstallParams = { slug: string; entry?: PetCommunityEntry }

function allowedUrl(value: string): URL {
  let url: URL
  try { url = new URL(value) } catch { throw new Rejection('pet-invalid-format', 'Invalid Petdex resource URL') }
  if (url.protocol !== 'https:' || !['petdex.dev', 'assets.petdex.dev'].includes(url.hostname) || url.port || url.username || url.password) throw new Rejection('pet-invalid-format', 'Petdex resource host is not allowed')
  return url
}

export function communityThumbnailUrl(slug: string): string {
  if (!slug || /(^|[/\\])\.{1,2}(?=$|[/\\])/.test(slug)) throw new Rejection('pet-invalid-format', 'Invalid Petdex thumbnail slug')
  const pathname = `/pets/${encodeURIComponent(slug)}/preview.webp`
  const url = allowedUrl(`https://assets.petdex.dev${pathname}`)
  if (url.hostname !== 'assets.petdex.dev' || url.pathname !== pathname) throw new Rejection('pet-invalid-format', 'Invalid Petdex thumbnail URL')
  return url.href
}

export class PetCommunity {
  private readonly directory: string
  private cache = new Map<string, CacheRecord>()
  private loaded = false
  private cacheWrites: Promise<unknown> = Promise.resolve()
  // stallMs: how long a transfer may go without a byte before it is given up.
  constructor(root: string, private readonly fetcher: typeof fetch = fetch, private readonly stallMs = 20_000) { this.directory = path.join(root, '.community-cache') }

  private async bytes(url: string, limit: number, signal: AbortSignal, progress?: (received: number, total: number) => void): Promise<Buffer> {
    allowedUrl(url); signal.throwIfAborted()
    const stalled = new AbortController(), live = AbortSignal.any([signal, stalled.signal])
    let timer: ReturnType<typeof setTimeout> | undefined
    const wait = () => { clearTimeout(timer); timer = setTimeout(() => stalled.abort(new Error('Petdex stopped sending data')), this.stallMs) }
    try {
      wait()
      const response = await this.fetcher(url, { signal: live, redirect: 'error', headers: { 'User-Agent': 'Antumi' } })
      if (!response.ok || !response.body) throw new Error(`Petdex HTTP ${response.status}`)
      const total = Number(response.headers.get('content-length')) || 0
      if (total > limit) { await response.body.cancel(); throw new Rejection('pet-too-large') }
      const chunks: Uint8Array[] = []; let received = 0
      for await (const chunk of response.body) {
        live.throwIfAborted(); wait(); received += chunk.length
        if (received > limit) throw new Rejection('pet-too-large')
        chunks.push(chunk); progress?.(received, total)
      }
      live.throwIfAborted()
      return Buffer.concat(chunks)
    } catch (error) {
      if (stalled.signal.aborted && !signal.aborted) throw stalled.signal.reason
      throw error
    } finally { clearTimeout(timer) }
  }

  private async json(url: string, signal: AbortSignal): Promise<unknown> { return JSON.parse((await this.bytes(url, 2 * 1024 * 1024, signal)).toString('utf8')) }

  async search(params: PetCommunitySearchParams): Promise<PetCommunitySearchResult> {
    if (!this.loaded) {
      const parsed = DiskCache.safeParse(await readJsonIfExists(path.join(this.directory, 'search-cache.json')).catch(() => undefined))
      if (parsed.success) for (const [key, record] of Object.entries(parsed.data).slice(-64)) this.cache.set(key, record)
      this.loaded = true
    }
    const url = new URL('https://petdex.dev/api/pets/search')
    url.searchParams.set('includeMeta', '1'); url.searchParams.set('limit', String(params.limit ?? 24)); url.searchParams.set('cursor', String(params.cursor ?? 0)); url.searchParams.set('sort', params.sort ?? 'popular')
    if (params.query) url.searchParams.set('q', params.query)
    if (params.kind) url.searchParams.set('kinds', params.kind)
    if (params.vibe) url.searchParams.set('vibes', params.vibe)
    const key = url.toString(), cached = this.cache.get(key)
    if (!params.refresh && cached && Date.now() - cached.at < TTL) return { ...cached.result, cached: true }
    let result: PetCommunitySearchResult
    try {
      const raw = RemoteSearch.parse(await this.json(key, AbortSignal.timeout(15_000)))
      result = { ...raw, nextCursor: raw.nextCursor ?? null, pets: raw.pets.map((pet) => PetCommunityEntry.parse({
        slug: pet.slug, id: normalizePetId(pet.slug), displayName: pet.displayName, description: pet.description ?? null, kind: pet.kind ?? null,
        vibes: pet.vibes ?? [], tags: pet.tags ?? [], author: pet.author ?? (typeof pet.submittedBy === 'string' ? pet.submittedBy : pet.submittedBy?.name) ?? null, authorAvatarUrl: typeof pet.submittedBy === 'object' && pet.submittedBy !== null ? pet.submittedBy.imageUrl ?? null : null, license: pet.license ?? null,
        spriteVersion: (pet.spriteVersionNumber ?? pet.spriteVersion) === 2 ? 2 : 1, spritesheetUrl: pet.spritesheetUrl ?? pet.spritesheetPath ?? '', petJsonUrl: pet.petJsonUrl ?? null,
        zipUrl: pet.zipUrl ?? null, pageUrl: `https://petdex.dev/pets/${encodeURIComponent(pet.slug)}`, dominantColor: pet.dominantColor ?? null, dexNumber: pet.dexNumber ?? null,
        installCount: pet.metrics?.installCount ?? null, likeCount: pet.metrics?.likeCount ?? null, approvedAt: pet.approvedAt ?? null
      })), cached: false }
    } catch (error) {
      // Explicit refresh must report failure so the client can offer Retry.
      if (cached && !params.refresh) return { ...cached.result, cached: true, stale: true }
      throw new Rejection('pet-community-unavailable', error instanceof Error ? error.message : 'Petdex is unavailable; retry later')
    }
    this.cache.delete(key); this.cache.set(key, { at: Date.now(), result })
    while (this.cache.size > 64) { const first = this.cache.keys().next().value; if (first !== undefined) this.cache.delete(first) }
    const snapshot = Object.fromEntries(this.cache)
    this.cacheWrites = this.cacheWrites.catch(() => {}).then(async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      await writePrivateJson(path.join(this.directory, 'search-cache.json'), snapshot)
    })
    await this.cacheWrites.catch(() => {})
    return result
  }

  private async installInfo(slug: string, signal: AbortSignal): Promise<{ displayName: string; spritesheetUrl: string; petJsonUrl?: string }> {
    const raw = z.object({ pet: z.object({ slug: z.string(), displayName: z.string(), spritesheetUrl: z.string(), petJsonUrl: z.string().nullable().optional() }) }).parse(await this.json(`https://petdex.dev/api/install-pet/${encodeURIComponent(slug)}`, signal))
    if (raw.pet.slug !== slug) throw new Rejection('pet-invalid-format', 'Petdex identity mismatch')
    return { displayName: raw.pet.displayName, spritesheetUrl: raw.pet.spritesheetUrl, ...(raw.pet.petJsonUrl ? { petJsonUrl: raw.pet.petJsonUrl } : {}) }
  }

  private async cachedImage(
    url: string, signal: AbortSignal, cache: keyof typeof IMAGE_CACHE_LIMITS,
    layout: (width: number, height: number) => CodexPetGrid, progress?: (received: number, total: number) => void
  ): Promise<{ data: Buffer; width: number; height: number; mimeType: 'image/webp' | 'image/png'; grid: CodexPetGrid }> {
    allowedUrl(url)
    const folder = path.join(this.directory, cache), file = path.join(folder, `${petDigest(Buffer.from(url))}.webp`)
    const validate = (data: Buffer) => {
      const { width, height, format } = validateCodexImage(data)
      return { data, width, height, mimeType: (format === 'png' ? 'image/png' : 'image/webp') as 'image/webp' | 'image/png', grid: layout(width, height) }
    }
    try {
      const info = await stat(file)
      if (info.isFile() && info.size <= MAX_CODEX_ASSET_BYTES) {
        const image = validate(await readFile(file))
        signal.throwIfAborted()
        const now = new Date()
        await utimes(file, now, now)
        progress?.(image.data.length, image.data.length)
        return image
      }
    } catch (error) { if (signal.aborted) throw error }
    const data = await this.bytes(url, MAX_CODEX_ASSET_BYTES, signal, progress)
    const image = validate(data)
    await mkdir(folder, { recursive: true, mode: 0o700 })
    // The cached bytes are validated again when read; a concurrent write can only cause a re-fetch.
    await writeFile(file, data, { mode: 0o600 })
    const names = (await readdir(folder)).filter((name) => /^[a-f0-9]{64}\.webp$/.test(name))
    const entries = await Promise.all(names.map(async (name) => ({ name, time: (await stat(path.join(folder, name)).catch(() => null))?.mtimeMs ?? 0 })))
    entries.sort((a, b) => b.time - a.time)
    await Promise.all(entries.slice(IMAGE_CACHE_LIMITS[cache]).map((item) => rm(path.join(folder, item.name), { force: true })))
    return image
  }

  private async preview(params: CommunityPreviewParams, thumbnail: boolean): Promise<PetCommunityPreviewResult> {
    const signal = AbortSignal.timeout(PETDEX_DOWNLOAD_LIMIT_MS)
    const url = thumbnail ? communityThumbnailUrl(params.slug) : params.spritesheetUrl ?? (await this.installInfo(params.slug, signal)).spritesheetUrl
    if (!url) throw new Rejection('pet-missing-files')
    const { data, width, height, mimeType, grid } = await this.cachedImage(url, signal, thumbnail ? 'thumbnails' : 'previews', (width, height) => (
      thumbnail ? resolveCodexThumbnailLayout(width, height, params.spriteVersion) : resolveCodexLayout(width, height, { spriteVersionNumber: params.spriteVersion })
    ))
    return { slug: params.slug, mimeType, data: data.toString('base64'), width, height, ...grid }
  }

  async fetchPreview(params: CommunityPreviewParams): Promise<PetCommunityPreviewResult> {
    try {
      if (params.spritesheetUrl !== undefined) allowedUrl(params.spritesheetUrl)
      if (params.thumbnail === true) {
        try { return await this.preview(params, true) } catch { /* Petdex's thumbnail URL is a site convention. */ }
      }
      return await this.preview(params, false)
    } catch (error) {
      if (error instanceof Rejection) throw error
      throw new Rejection('pet-community-unavailable', error instanceof Error ? error.message : 'Cannot preview pet')
    }
  }

  async fetchPackage(params: CommunityInstallParams, signal: AbortSignal, progress: (received: number, total: number) => void): Promise<PetPackage> {
    if (params.entry && params.entry.slug !== params.slug) throw new Rejection('pet-invalid-format', 'Petdex entry slug mismatch')
    const entry = params.entry, info = entry?.petJsonUrl && entry.spritesheetUrl ? { displayName: entry.displayName, petJsonUrl: entry.petJsonUrl, spritesheetUrl: entry.spritesheetUrl } : await this.installInfo(params.slug, signal)
    const raw = info.petJsonUrl ? CodexPetJson.parse(await this.json(info.petJsonUrl, signal)) : {}
    const { data } = await this.cachedImage(info.spritesheetUrl, signal, 'previews', (width, height) => resolveCodexLayout(width, height, raw), progress)
    const pack = createCodexPackage(data, {
      ...raw, id: params.slug, displayName: raw.displayName ?? info.displayName, description: raw.description ?? entry?.description ?? undefined,
      spriteVersionNumber: raw.spriteVersionNumber ?? entry?.spriteVersion,
      author: raw.author ?? entry?.author ?? undefined, license: raw.license ?? entry?.license ?? undefined, kind: raw.kind ?? entry?.kind ?? undefined
    }, params.slug, 'petdex')
    return { ...pack, manifest: { ...pack.manifest, sourceSlug: params.slug, homepage: `https://petdex.dev/pets/${encodeURIComponent(params.slug)}` } }
  }
}
