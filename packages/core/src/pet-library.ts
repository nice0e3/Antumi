import { mkdir, mkdtemp, readFile, rm, rmdir, lstat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { comparePetVersions, PetCatalog, PetManifest, CodexPetManifest, isCodexPetManifest, codexSpritesheetFile, PetMetadata, petAssetFiles, type CodexPetResourceData, type PetCatalogEntry, type PetLibraryState, type PetResourceData, type PetConflictStrategy, type PetImportResult, type PetCommunitySearchParams, type PetCommunitySearchResult, type PetCommunityPreviewResult, type PetLocalScanCandidate } from '@antumi/protocol'
import { readJsonIfExists, writePrivateJson } from '@antumi/protocol/node'
import fallback from '../../protocol/src/pet-catalog.json' with { type: 'json' }
import { networkFailure } from './network-failure'
import { renameWhenFree } from './patient-rename'
import { unpackPet, validatePetFiles, webpSize, readLocalPet, validateCodexFiles, normalizePetId, MAX_CODEX_ASSET_BYTES, type PetPackage } from './pet-package'
import { scanLocalPets, type PetLocalScanOptions } from './pet-local-scan'
import { PETDEX_DOWNLOAD_LIMIT_MS, PetCommunity, type CommunityInstallParams, type CommunityPreviewParams } from './pet-community'
import { Rejection } from './rejection'

const MAX_INSTALLED_PETS = 200
// Older apps keep their three-image packages through the original catalog.
const CATALOG_URL = 'https://raw.githubusercontent.com/flyhero/antumi-pets/main/catalog-v2.json'
type Download = { abort: AbortController; received: number; total: number; done: Promise<PetLibraryState>; imported?: Promise<PetImportResult>; sourceSlug?: string; acceptsPng?: boolean }

function checkPetFormat(manifest: PetPackage['manifest'], acceptsPng: boolean): void {
  if (!acceptsPng && isCodexPetManifest(manifest) && codexSpritesheetFile(manifest) === 'spritesheet.png') {
    throw new Rejection('pet-client-upgrade-required', 'PNG pets require a newer Antumi client')
  }
}

function metadata(manifest: PetManifest | CodexPetManifest): PetMetadata {
  return PetMetadata.parse({ ...manifest, format: manifest.format === 1 ? 'antumi' : manifest.format })
}

function validateCatalog(value: unknown): PetCatalog {
  const catalog = PetCatalog.parse(value)
  for (const entry of catalog.pets) {
    const data = Buffer.from(entry.preview.slice(entry.preview.indexOf(',') + 1), 'base64')
    const png = entry.preview.startsWith('data:image/png;')
    if (png && (data.length < 24 || data.toString('hex', 0, 8) !== '89504e470d0a1a0a')) throw new Error('Invalid pet thumbnail')
    const { width, height } = png ? { width: data.readUInt32BE(16), height: data.readUInt32BE(20) } : webpSize(data)
    if (width < 1 || height < 1 || width > 512 || height > 512) throw new Error('Pet thumbnail is too large')
  }
  return catalog
}

export class PetLibrary {
  private catalog = PetCatalog.parse(fallback)
  private installed: PetMetadata[] = []
  private downloads = new Map<string, Download>()
  private pending: Promise<unknown> = Promise.resolve()
  private refreshing: Promise<void> | null = null
  private closing = false
  private readonly closed = new AbortController()
  private readonly community: PetCommunity
  constructor(private readonly root: string, private readonly options: {
    changed?: (state: PetLibraryState) => void
    fetch?: typeof fetch
    // A local catalog and its sibling ZIP files, explicitly configured for development.
    developmentDirectory?: string
    localScan?: PetLocalScanOptions
  } = {}) { this.community = new PetCommunity(root, options.fetch) }

  async load(): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const cached = await readJsonIfExists(path.join(this.root, 'catalog.json')).catch(() => undefined)
    if (cached !== undefined) try { this.catalog = validateCatalog(cached) } catch { /* Ignore a damaged cache. */ }
    const raw = await readJsonIfExists(path.join(this.root, 'installed.json')).catch(() => undefined)
    if (Array.isArray(raw)) {
      const seen = new Set<string>()
      for (const entry of raw) {
        const parsed = PetMetadata.safeParse(entry)
        if (!parsed.success || seen.has(parsed.data.id)) continue
        try {
          const manifest = await this.manifest(parsed.data.id, parsed.data.version)
          if (manifest.id === parsed.data.id && manifest.version === parsed.data.version) {
            this.installed.push(metadata(manifest))
            seen.add(parsed.data.id)
          }
        } catch { /* A missing package falls back to the built-in pet. */ }
      }
    }
  }

  state(): PetLibraryState {
    return {
      catalog: this.catalog.pets.filter((p) => p.id !== 'clay'),
      installed: [...this.installed],
      downloads: [...this.downloads].map(([id, d]) => ({ id, received: d.received, total: d.total, ...(d.sourceSlug ? { sourceSlug: d.sourceSlug } : {}) }))
    }
  }

  async list(refresh = false): Promise<PetLibraryState> {
    if (refresh && !this.closing) {
      this.refreshing ??= this.refreshCatalog().finally(() => { this.refreshing = null })
      await this.refreshing
    }
    return this.state()
  }

  install(id: string): Promise<PetLibraryState> {
    if (this.closing) return Promise.reject(new Rejection('pets-unavailable'))
    if (id === 'clay') return Promise.reject(new Rejection('pet-builtin'))
    const active = this.downloads.get(id)
    if (active) return active.done
    const entry = this.catalog.pets.find((p) => p.id === id)
    if (!entry) return this.installed.some((p) => p.id === id) ? Promise.resolve(this.state()) : Promise.reject(new Rejection('pet-not-found'))
    if (this.installed.some((p) => p.id === id && p.plugin)) return Promise.reject(new Rejection('pet-plugin-owned', 'This pet comes from a plugin'))
    if (this.installed.some((p) => p.id === id && comparePetVersions(p.version, entry.version) >= 0)) return Promise.resolve(this.state())
    const download: Download = { abort: new AbortController(), received: 0, total: entry.size, done: Promise.resolve(this.state()) }
    this.downloads.set(id, download); this.publish()
    download.done = this.installInner(entry, download).catch((error: unknown) => {
      if (download.abort.signal.aborted) throw new Rejection('pet-cancelled')
      throw new Rejection('pet-download-failed', error instanceof Error ? error.message : 'Pet installation failed')
    }).finally(() => { this.downloads.delete(id); this.publish() }).then(() => this.state())
    return download.done
  }

  cancel(id: string): void { this.downloads.get(id)?.abort.abort() }

  async importLocal(sourcePath: string, conflict: PetConflictStrategy = 'reject', source: 'local' | 'codex' = 'local', acceptsPng = true): Promise<PetImportResult> {
    if (this.closing) throw new Rejection('pets-unavailable')
    const pack = await readLocalPet(sourcePath, source)
    checkPetFormat(pack.manifest, acceptsPng)
    return this.serialize(() => this.commitPackage(pack, conflict, this.closed.signal))
  }

  scanLocal(): Promise<PetLocalScanCandidate[]> { return scanLocalPets(this.installed, this.options.localScan) }
  communitySearch(params: PetCommunitySearchParams): Promise<PetCommunitySearchResult> { return this.community.search(params) }
  communityPreview(params: CommunityPreviewParams): Promise<PetCommunityPreviewResult> { return this.community.fetchPreview(params) }

  communityInstall(params: CommunityInstallParams & { conflict?: PetConflictStrategy }, acceptsPng = true): Promise<PetImportResult> {
    if (this.closing) return Promise.reject(new Rejection('pets-unavailable'))
    for (const active of this.downloads.values()) {
      if (active.sourceSlug === params.slug && active.imported) {
        return active.acceptsPng === acceptsPng ? active.imported : Promise.reject(new Rejection('pet-downloading'))
      }
    }
    const conflict = params.conflict ?? 'reject'
    // Resolve before downloading so rejected conflicts do not fetch any assets.
    let id: string
    try { id = this.importId(normalizePetId(params.slug), conflict, true) } catch (error) { return Promise.reject(error) }
    if (this.downloads.has(id)) return Promise.reject(new Rejection('pet-downloading'))
    const download: Download = { abort: new AbortController(), received: 0, total: 0, done: Promise.resolve(this.state()), sourceSlug: params.slug, acceptsPng }
    const signal = AbortSignal.any([download.abort.signal, this.closed.signal, AbortSignal.timeout(PETDEX_DOWNLOAD_LIMIT_MS)])
    this.downloads.set(id, download); this.publish()
    let previous = 0
    download.imported = this.community.fetchPackage(params, signal, (received, total) => {
      download.received = received; download.total = total
      if (Date.now() - previous >= 100) { previous = Date.now(); this.publish() }
    }).then((pack) => {
      checkPetFormat(pack.manifest, acceptsPng)
      return this.serialize(() => this.commitPackage(pack, conflict, signal, id))
    })
      .catch((error: unknown) => {
        if (download.abort.signal.aborted || this.closed.signal.aborted) throw new Rejection('pet-cancelled')
        if (error instanceof Rejection) throw error
        throw new Rejection('pet-community-unavailable', error instanceof Error ? error.message : 'Petdex installation failed')
      }).finally(() => { this.downloads.delete(id); this.publish() }).then((result) => ({ ...result, state: this.state() }))
    download.done = download.imported.then(() => this.state())
    // The caller observes imported; close() observes done as well.
    void download.done.catch(() => {})
    return download.imported
  }

  private importId(id: string, conflict: PetConflictStrategy, avoidActiveDownloads = false): string {
    const occupied = (candidate: string) =>
      candidate === 'clay'
      || this.installed.some((pet) => pet.id === candidate)
      || (avoidActiveDownloads && this.downloads.has(candidate))
    if (!occupied(id)) return id
    if (conflict === 'reject' || (id === 'clay' && conflict !== 'rename')) throw new Rejection('pet-conflict', `Pet ${id} is already installed or built in`)
    if (conflict === 'replace') {
      if (this.installed.some((pet) => pet.id === id && pet.plugin)) throw new Rejection('pet-plugin-owned', `Pet ${id} comes from a plugin`)
      return id
    }
    if (id === 'clay' && !occupied('clay-local')) return 'clay-local'
    let suffix = 2
    while (occupied(`${id.slice(0, 64 - String(suffix).length - 1)}-${suffix}`)) suffix++
    return `${id.slice(0, 64 - String(suffix).length - 1)}-${suffix}`
  }

  private async commitPackage(pack: PetPackage, conflict: PetConflictStrategy, signal: AbortSignal, preferredId?: string, plugin?: PetMetadata['plugin']): Promise<PetImportResult> {
    signal.throwIfAborted()
    const originalId = pack.manifest.id
    // A plugin's pet keeps its id: a clash was settled by the caller.
    const id = plugin ? originalId : preferredId && !this.installed.some((pet) => pet.id === preferredId) && preferredId !== 'clay'
      ? preferredId
      : this.importId(originalId, conflict)
    const replaced = this.installed.some((pet) => pet.id === id)
    if (!replaced && this.installed.length >= MAX_INSTALLED_PETS) {
      throw new Rejection('pet-limit-reached', `Installed pet limit (${MAX_INSTALLED_PETS}) reached`)
    }
    const manifest = { ...pack.manifest, id, installedAt: Date.now(), ...(plugin ? { plugin } : {}) }, pet = metadata(manifest)
    const transaction = await mkdtemp(path.join(this.root, '.import-')), staging = path.join(transaction, 'next')
    const parent = path.join(this.root, id), destination = path.join(parent, manifest.version), saved = path.join(transaction, 'previous')
    let movedOld = false, movedNew = false, committed = false
    try {
      await mkdir(staging, { mode: 0o700 })
      await writePrivateJson(path.join(staging, 'manifest.json'), manifest)
      for (const [name, data] of pack.files) if (name !== 'manifest.json') await writeFile(path.join(staging, name), data, { mode: 0o600, flag: 'wx' })
      signal.throwIfAborted()
      await mkdir(parent, { recursive: true, mode: 0o700 })
      if (await lstat(destination).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error })) {
        await renameWhenFree(destination, saved); movedOld = true
      }
      await renameWhenFree(staging, destination); movedNew = true
      signal.throwIfAborted()
      const next = [...this.installed.filter((item) => item.id !== id), pet]
      await writePrivateJson(path.join(this.root, 'installed.json'), next)
      this.installed = next; committed = true; this.publish()
      return { pet, state: this.state(), ...(id !== originalId ? { renamedFrom: originalId } : {}), ...(replaced ? { replaced: true } : {}) }
    } finally {
      if (!committed) {
        if (movedNew) await rm(destination, { recursive: true, force: true })
        if (movedOld) await renameWhenFree(saved, destination)
        if (!replaced) await rmdir(parent).catch(() => {})
      }
      await rm(transaction, { recursive: true, force: true })
    }
  }

  // Makes a plugin's pets exactly what it declares. A pet already at this plugin version is left
  // alone unread; one whose id the user, or another plugin, has is not taken. Returns what it did not take.
  syncPlugin(plugin: { id: string; version: string }, declared: ReadonlyArray<{ path: string; load: () => Promise<PetPackage> }>): Promise<Array<{ path: string; reason: string }>> {
    return this.serialize(async () => {
      const skipped: Array<{ path: string; reason: string }> = []
      const keep = new Set<string>()
      for (const { path: source, load } of declared) {
        const current = this.installed.find((pet) => pet.plugin?.id === plugin.id && pet.plugin.path === source)
        if (current?.plugin?.version === plugin.version) { keep.add(current.id); continue }
        try {
          const pack = await load()
          const id = pack.manifest.id
          const holder = this.installed.find((pet) => pet.id === id)
          if (id === 'clay') throw new Rejection('pet-conflict', '与内置宠物同名')
          if (holder && holder.plugin?.id !== plugin.id) throw new Rejection('pet-conflict', holder.plugin ? `已有插件提供了宠物 ${id}` : `你已有宠物 ${id}，没有覆盖`)
          // An official pet not installed yet is not in `installed`, but the library would show the plugin's under its name.
          if (!holder && this.catalog.pets.some((entry) => entry.id === id)) throw new Rejection('pet-conflict', `官方宠物里已经有 ${id} 了`)
          if (keep.has(id)) throw new Rejection('pet-conflict', `这个插件里有两只宠物都叫 ${id}`)
          await this.commitPackage(pack, 'replace', this.closed.signal, undefined, { id: plugin.id, version: plugin.version, path: source })
          keep.add(id)
        } catch (error) { skipped.push({ path: source, reason: error instanceof Rejection && error.reason === 'pet-conflict' ? error.message : '宠物资源无效，已跳过' }) }
      }
      await this.removeWhere((pet) => pet.plugin?.id === plugin.id && !keep.has(pet.id))
      return skipped
    })
  }

  dropPlugins(gone: (pluginId: string) => boolean): Promise<void> {
    return this.serialize(() => this.removeWhere((pet) => pet.plugin !== undefined && gone(pet.plugin.id)))
  }

  private async removeWhere(drop: (pet: PetMetadata) => boolean): Promise<void> {
    const dropped = this.installed.filter(drop)
    if (dropped.length === 0) return
    const next = this.installed.filter((pet) => !drop(pet))
    await writePrivateJson(path.join(this.root, 'installed.json'), next)
    this.installed = next; this.publish()
    for (const pet of dropped) await rm(path.join(this.root, pet.id), { recursive: true, force: true })
  }

  remove(id: string): Promise<PetLibraryState> {
    return this.serialize(async () => {
      if (id === 'clay') throw new Rejection('pet-builtin')
      if (this.installed.some((pet) => pet.id === id && pet.plugin)) throw new Rejection('pet-plugin-owned', 'This pet comes from a plugin')
      if (this.downloads.has(id)) throw new Rejection('pet-downloading')
      const next = this.installed.filter((p) => p.id !== id)
      await writePrivateJson(path.join(this.root, 'installed.json'), next)
      this.installed = next; this.publish()
      await rm(path.join(this.root, id), { recursive: true, force: true })
      return this.state()
    })
  }

  async read(id: string): Promise<PetResourceData> {
    const record = this.installed.find((p) => p.id === id)
    if (!record) throw new Rejection('pet-not-installed')
    const manifest = await this.manifest(id, record.version), folder = path.join(this.root, id, record.version)
    const files = new Map<string, Buffer>()
    if (isCodexPetManifest(manifest)) {
      const assetName = codexSpritesheetFile(manifest)
      const file = path.join(folder, assetName), info = await lstat(file)
      if (!info.isFile() || info.size > MAX_CODEX_ASSET_BYTES) throw new Rejection('pet-invalid-image')
      const data = await readFile(file); files.set(assetName, data); validateCodexFiles(manifest, files)
      return { manifest, assets: { [assetName]: data.toString('base64') } as CodexPetResourceData['assets'] }
    }
    for (const name of petAssetFiles(manifest)) {
      const file = path.join(folder, name), info = await lstat(file)
      if (!info.isFile() || info.size > 2 * 1024 * 1024) throw new Rejection('pet-invalid')
      files.set(name, await readFile(file))
    }
    validatePetFiles(manifest, files)
    return { manifest, assets: {
      'poses.webp': files.get('poses.webp')?.toString('base64') ?? '',
      'walk.webp': files.get('walk.webp')?.toString('base64') ?? '',
      'face.webp': files.get('face.webp')?.toString('base64') ?? '',
      ...(manifest.rig.typing ? { 'typing.webp': files.get('typing.webp')?.toString('base64') ?? '', 'typing-base.webp': files.get('typing-base.webp')?.toString('base64') ?? '' } : {})
    } }
  }

  async close(): Promise<void> {
    this.closing = true; this.closed.abort()
    for (const d of this.downloads.values()) d.abort.abort()
    await Promise.allSettled([...this.downloads.values()].map((d) => d.done))
    await this.pending.catch(() => {})
    await this.refreshing?.catch(() => {})
  }

  private publish(): void { this.options.changed?.(this.state()) }
  private serialize<T>(run: () => Promise<T>): Promise<T> {
    const next = this.pending.then(run); this.pending = next.catch(() => {}); return next
  }
  private async manifest(id: string, version: string): Promise<PetManifest | CodexPetManifest> {
    const file = path.join(this.root, id, version, 'manifest.json'), info = await lstat(file)
    if (!info.isFile() || info.size > 64 * 1024) throw new Rejection('pet-invalid')
    return z.union([PetManifest, CodexPetManifest]).parse(JSON.parse(await readFile(file, 'utf8')))
  }
  private async refreshCatalog(): Promise<void> {
    try {
      const bytes = this.options.developmentDirectory
        ? await readFile(path.join(this.options.developmentDirectory, 'catalog.json'))
        : await this.download(CATALOG_URL, 1024 * 1024, AbortSignal.any([this.closed.signal, AbortSignal.timeout(10_000)]))
      const catalog = validateCatalog(JSON.parse(bytes.toString('utf8')))
      for (const entry of catalog.pets) this.checkUrl(entry)
      await writePrivateJson(path.join(this.root, 'catalog.json'), catalog)
      this.catalog = catalog; this.publish()
    } catch { /* Keep the cached or bundled catalog available offline. */ }
  }
  private checkUrl(entry: PetCatalogEntry): void {
    const url = new URL(entry.url)
    if (url.protocol !== 'https:' || url.hostname !== 'github.com' || !url.pathname.startsWith('/flyhero/antumi-pets/releases/download/')) throw new Error('Pet package is not from the configured repository')
  }
  private async installInner(entry: PetCatalogEntry, download: Download): Promise<PetLibraryState> {
    this.checkUrl(entry)
    const signal = AbortSignal.any([download.abort.signal, AbortSignal.timeout(60_000)])
    let previous = 0
    const progress = (received: number) => {
      download.received = received
      if (Date.now() - previous >= 100) { previous = Date.now(); this.publish() }
    }
    const data = this.options.developmentDirectory
      ? await readFile(path.join(this.options.developmentDirectory, `${entry.id}-${entry.version}.zip`), { signal })
      : await this.download(entry.url, entry.size, signal, progress)
    signal.throwIfAborted()
    const { manifest, files } = await unpackPet(data, entry)
    return this.serialize(async () => {
      signal.throwIfAborted()
      const updating = this.installed.some((p) => p.id === manifest.id)
      if (!updating && this.installed.length >= MAX_INSTALLED_PETS) {
        throw new Rejection('pet-limit-reached', `Installed pet limit (${MAX_INSTALLED_PETS}) reached`)
      }
      const staging = await mkdtemp(path.join(this.root, '.install-'))
      try {
        for (const [name, data] of files) await writeFile(path.join(staging, name), data, { mode: 0o600, flag: 'wx' })
        const parent = path.join(this.root, manifest.id), destination = path.join(parent, manifest.version)
        await mkdir(parent, { recursive: true, mode: 0o700 })
        // An interrupted install may have left an unreferenced version directory.
        if (!this.installed.some((p) => p.id === manifest.id && p.version === manifest.version)) await rm(destination, { recursive: true, force: true })
        signal.throwIfAborted()
        await renameWhenFree(staging, destination)
        const next = [...this.installed.filter((p) => p.id !== manifest.id), metadata(manifest)]
        await writePrivateJson(path.join(this.root, 'installed.json'), next)
        this.installed = next; this.publish()
        return this.state()
      } finally { await rm(staging, { recursive: true, force: true }) }
    })
  }
  private async download(url: string, limit: number, signal: AbortSignal, progress?: (received: number) => void): Promise<Buffer> {
    // A user's cancel stays a cancel; anything else the network did is said in words.
    const failed = (error: unknown) => signal.aborted && !(signal.reason instanceof Error && signal.reason.name === 'TimeoutError') ? error : networkFailure(url, error)
    let response: Response
    try {
      response = await (this.options.fetch ?? fetch)(url, { signal, headers: { 'User-Agent': 'Antumi' } })
    } catch (error) {
      throw failed(error)
    }
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
    if (Number(response.headers.get('content-length')) > limit) { await response.body.cancel(); throw new Error('Pet download is too large') }
    const chunks: Uint8Array[] = []; let size = 0
    try {
      for await (const chunk of response.body) {
        signal.throwIfAborted(); size += chunk.length
        if (size > limit) break
        chunks.push(chunk); progress?.(size)
      }
    } catch (error) {
      throw failed(error)
    }
    if (size > limit) throw new Error('Pet download is too large')
    return Buffer.concat(chunks)
  }
}
