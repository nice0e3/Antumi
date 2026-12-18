import { mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CodexPetResourceData, isCodexPetResource, PetCommunityEntry, type PetCommunitySearchResult } from '@antumi/protocol'
import nativeManifest from '../../desktop/src/renderer/src/assets/pets/clay-manifest.json'
import { PetLibrary } from './pet-library'
import { communityThumbnailUrl, MAX_COMMUNITY_PREVIEW_CACHE, MAX_COMMUNITY_THUMBNAIL_CACHE, PetCommunity } from './pet-community'
import { createCodexPackage, MAX_CODEX_ASSET_BYTES, normalizePetId, petDigest, readLocalPet, resolveCodexLayout, resolveCodexThumbnailLayout, validateCodexImage } from './pet-package'
import { scanLocalPets } from './pet-local-scan'

// Minimal static lossless headers; decoding pixels is the browser's responsibility.
function image(width = 1536, height = 1872): Buffer {
  const bytes = Buffer.alloc(30)
  bytes.write('RIFF'); bytes.writeUInt32LE(22, 4); bytes.write('WEBP', 8); bytes.write('VP8L', 12); bytes.writeUInt32LE(9, 16); bytes[20] = 0x2f
  bytes.writeUInt32LE(((width - 1) | ((height - 1) << 14)) >>> 0, 21)
  return bytes
}
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
  return c >>> 0
})
function crc32(data: Buffer): number {
  let c = 0xffffffff
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function pngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0); out.write(type, 4, 'ascii'); data.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}
function pngImage(width = 1536, height = 1872, options: { animated?: boolean; emptyIdat?: boolean } = {}): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 0
  const idat = options.emptyIdat ? Buffer.alloc(0) : deflateSync(Buffer.alloc(height * (1 + width)))
  const chunks = [
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    ...(options.animated ? [pngChunk('acTL', Buffer.alloc(8))] : []),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]
  return Buffer.concat(chunks)
}
function archive(entries: Array<{ name: string; data: Buffer; mode?: number }>): Buffer {
  const parts: Buffer[] = [], central: Buffer[] = []; let offset = 0
  for (const { name, data, mode } of entries) {
    const filename = Buffer.from(name), header = Buffer.alloc(30), directory = Buffer.alloc(46)
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(filename.length, 26)
    directory.writeUInt32LE(0x02014b50); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6); directory.writeUInt32LE(data.length, 20); directory.writeUInt32LE(data.length, 24); directory.writeUInt16LE(filename.length, 28); directory.writeUInt32LE(offset, 42)
    if (mode) directory.writeUInt32LE((mode << 16) >>> 0, 38)
    parts.push(header, filename, data); central.push(directory, filename); offset += header.length + filename.length + data.length
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, directory, end])
}
const remote = {
  slug: '002', displayName: 'Numeric Pet', description: 'A pet', kind: 'character', vibes: ['calm'], tags: [], spriteVersionNumber: 2,
  spritesheetPath: 'https://assets.petdex.dev/pets/002/sprite.webp', submittedBy: { name: 'Creator', imageUrl: 'https://example.com/avatar' }, metrics: { installCount: 12, likeCount: 3 }
}
const response = () => ({ pets: [remote], total: 1, nextCursor: null, facets: { kinds: { character: 1 }, vibes: { calm: 1 } } })
const entry = PetCommunityEntry.parse({
  slug: '002', id: 'pet-002', displayName: 'Numeric Pet', description: null, kind: null, vibes: [], tags: [], author: null, authorAvatarUrl: null, license: null,
  spriteVersion: 2, spritesheetUrl: remote.spritesheetPath, petJsonUrl: 'https://assets.petdex.dev/pets/002/pet.json', zipUrl: null,
  pageUrl: 'https://petdex.dev/pets/002', dominantColor: null, dexNumber: null, installCount: null, likeCount: null, approvedAt: null
})
const previewParams = { slug: remote.slug, spritesheetUrl: remote.spritesheetPath, spriteVersion: entry.spriteVersion }
const thumbnailUrl = 'https://assets.petdex.dev/pets/002/preview.webp'
const thumbnailImage = () => image(1152, 208)

function animatedThumbnail() {
  const bytes = Buffer.concat([thumbnailImage(), Buffer.from('ANIM\0\0\0\0')])
  bytes.writeUInt32LE(bytes.length - 8, 4)
  return bytes
}

describe('Petdex thumbnail format', () => {
  it.each([
    ['002', '002'],
    ['cat/dog?a=1#b', 'cat%2Fdog%3Fa%3D1%23b'],
    ['%20', '%2520'],
    ['space pet', 'space%20pet'],
    ['//evil.example', '%2F%2Fevil.example']
  ])('encodes %s as a single path segment on the Petdex asset host', (slug, segment) => {
    expect(communityThumbnailUrl(slug)).toBe(`https://assets.petdex.dev/pets/${segment}/preview.webp`)
  })

  it.each(['', '.', '..', 'cat/../dog', '..\\dog'])('rejects an empty slug or traversal component (%j)', (slug) => {
    expect(() => communityThumbnailUrl(slug)).toThrowError(expect.objectContaining({ reason: 'pet-invalid-format' }))
  })

  it('resolves a six-frame strip at native and scaled sizes', () => {
    expect(resolveCodexThumbnailLayout(1152, 208)).toEqual({ columns: 6, rows: 1, frameWidth: 192, frameHeight: 208, spriteVersion: 1 })
    expect(resolveCodexThumbnailLayout(576, 104, 2)).toEqual({ columns: 6, rows: 1, frameWidth: 96, frameHeight: 104, spriteVersion: 2 })
  })

  it.each([[1152, 209], [1153, 208], [1536, 1872], [33 * 192, 208]])('rejects a %i × %i image outside the strip layout', (width, height) => {
    expect(() => resolveCodexThumbnailLayout(width, height)).toThrowError(expect.objectContaining({ reason: 'pet-invalid-image' }))
  })
})

describe('shared pet resource ecosystem', () => {
  let home: string, root: string, library: PetLibrary
  const fetcher = vi.fn<typeof fetch>()
  beforeEach(async () => {
    home = await mkdtemp(path.join(os.tmpdir(), 'antumi-ecosystem-')); root = path.join(home, 'library')
    fetcher.mockReset()
    fetcher.mockImplementation(async (url) => {
      if (String(url).includes('/search?')) return new Response(JSON.stringify(response()))
      if (String(url).includes('/api/install-pet/')) return new Response(JSON.stringify({ ok: true, pet: { slug: '002', displayName: 'Numeric Pet', spritesheetUrl: remote.spritesheetPath, petJsonUrl: entry.petJsonUrl } }))
      if (String(url).endsWith('pet.json')) return new Response(JSON.stringify({ id: '002', displayName: 'Numeric Pet', spriteVersionNumber: 2 }))
      return new Response(new Uint8Array(image(1536, 2288)))
    })
    library = new PetLibrary(root, { fetch: fetcher, localScan: { home, env: {}, platform: 'linux' } }); await library.load()
  })
  afterEach(async () => { await library.close(); await rm(home, { recursive: true, force: true }) })
  async function source(name = '002', metadata: unknown = { id: name, displayName: name }, bytes = image()) {
    const directory = path.join(home, 'sources', name); await mkdir(directory, { recursive: true })
    await writeFile(path.join(directory, 'pet.json'), JSON.stringify(metadata)); await writeFile(path.join(directory, 'spritesheet.webp'), bytes)
    return directory
  }
  it('imports numeric IDs under a letter prefix, preserves truthful metadata and restores Codex resources offline', async () => {
    const directory = await source('002', { id: '002', displayName: 'Two', author: 'Creator', license: 'MIT', kind: 'character' }, image(1536, 2288))
    const imported = await library.importLocal(directory)
    expect(imported.pet).toMatchObject({ id: 'pet-002', source: 'local', format: 'codex', spriteVersion: 2, author: 'Creator', license: 'MIT' })
    const loaded = CodexPetResourceData.parse(await library.read('pet-002'))
    expect(loaded.manifest.codex).toEqual({ columns: 8, rows: 11, frameWidth: 192, frameHeight: 208, spriteVersion: 2 })
    expect(loaded.assets['spritesheet.webp']).toBe(image(1536, 2288).toString('base64'))
    const offline = new PetLibrary(root); await offline.load()
    expect(await offline.read('pet-002')).toEqual(loaded); await offline.close()
    expect(createCodexPackage(image(), {}, 'basic').manifest).not.toHaveProperty('license')
    expect(createCodexPackage(image(), {}, 'basic').manifest).not.toHaveProperty('author')
    await writeFile(path.join(root, 'pet-002', '1.0.0', 'spritesheet.webp'), image())
    await expect(library.read('pet-002')).rejects.toMatchObject({ reason: 'pet-invalid-image' })
  })
  it('normalizes IDs and handles reject, replace, rename and built-in clay', async () => {
    expect(normalizePetId(' 01 RESEARCHER__2 ')).toBe('pet-01-researcher-2')
    expect(normalizePetId('9'.repeat(100))).toHaveLength(64)
    expect(normalizePetId('X'.repeat(100))).toHaveLength(64)
    const directory = await source('pet')
    await library.importLocal(directory)
    await expect(library.importLocal(directory)).rejects.toMatchObject({ reason: 'pet-conflict' })
    expect(await library.importLocal(directory, 'rename')).toMatchObject({ pet: { id: 'pet-2' }, renamedFrom: 'pet' })
    expect(await library.importLocal(directory, 'rename')).toMatchObject({ pet: { id: 'pet-3' } })
    await writeFile(path.join(directory, 'pet.json'), JSON.stringify({ id: 'pet', displayName: 'Replacement' }))
    expect(await library.importLocal(directory, 'replace')).toMatchObject({ pet: { name: { en: 'Replacement' } }, replaced: true })
    const clay = await source('clay')
    for (const conflict of ['reject', 'replace'] as const) await expect(library.importLocal(clay, conflict)).rejects.toMatchObject({ reason: 'pet-conflict' })
    expect(await library.importLocal(clay, 'rename')).toMatchObject({ pet: { id: 'clay-local' } })
    expect(await library.importLocal(clay, 'rename')).toMatchObject({ pet: { id: 'clay-2' } })
  })
  it('rolls back replacement if the registry cannot be written', async () => {
    const directory = await source('pet'); await library.importLocal(directory)
    const old = await library.read('pet')
    await writeFile(path.join(directory, 'pet.json'), JSON.stringify({ id: 'pet', displayName: 'Should roll back' }))
    await rm(path.join(root, 'installed.json')); await mkdir(path.join(root, 'installed.json'))
    await expect(library.importLocal(directory, 'replace')).rejects.toThrow()
    expect(await library.read('pet')).toEqual(old)
    expect((await readdir(root)).filter((name) => name.startsWith('.import-') || name.startsWith('.backup-'))).toEqual([])
  })
  it('imports native packs with full checksums while retaining their existing rig and assets', async () => {
    const directory = path.join(home, 'native'); await mkdir(directory)
    await writeFile(path.join(directory, 'manifest.json'), JSON.stringify({ ...nativeManifest, id: 'native' }))
    for (const [name, sourceName] of [['poses.webp', 'clay.webp'], ['walk.webp', 'clay-walk.webp'], ['face.webp', 'face-textures.webp'], ['typing.webp', 'clay-typing.webp'], ['typing-base.webp', 'clay-typing-base.webp']]) {
      await writeFile(path.join(directory, name ?? ''), await readFile(new URL(`../../desktop/src/renderer/src/assets/pets/${sourceName}`, import.meta.url)))
    }
    await library.importLocal(directory)
    const loaded = await library.read('native')
    expect(isCodexPetResource(loaded)).toBe(false)
    expect(loaded.manifest).toMatchObject({ format: 1, rig: nativeManifest.rig })
    await writeFile(path.join(directory, 'walk.webp'), Buffer.alloc(30))
    await expect(library.importLocal(directory, 'replace')).rejects.toMatchObject({ reason: 'pet-invalid-image' })
  })
  it('imports flat and wrapped ZIPs without ever extracting scripts or macOS metadata', async () => {
    for (const prefix of ['', 'bundle/']) {
      const file = path.join(home, 'pet.zip')
      await writeFile(file, archive([
        { name: `${prefix}pet.json`, data: Buffer.from('{"id":"zipped","spritesheetPath":"custom.webp"}') }, { name: `${prefix}custom.webp`, data: image() },
        { name: '__MACOSX/._custom.webp', data: Buffer.from('junk') }, { name: `${prefix}.DS_Store`, data: Buffer.from('junk') }, { name: `${prefix}run.js`, data: Buffer.from('throw 1') }
      ]))
      const result = await library.importLocal(file, 'replace')
      expect(result.pet.id).toBe('zipped')
      expect((await readdir(path.join(root, 'zipped', '1.0.0'))).sort()).toEqual(['manifest.json', 'spritesheet.webp'])
    }
    const bare = path.join(home, 'bare'); await mkdir(bare); await writeFile(path.join(bare, 'spritesheet.webp'), image())
    expect((await library.importLocal(bare)).pet.id).toBe('bare')
  })
  it('distinguishes unsafe ZIP, missing resources, malformed metadata and invalid WebP', async () => {
    const file = path.join(home, 'bad.zip')
    for (const entries of [
      [{ name: '../pet.json', data: Buffer.from('{}') }], [{ name: 'pet.json', data: Buffer.from('{}'), mode: 0o120777 }],
      [{ name: 'pet.json', data: Buffer.from('{}') }, { name: 'pet.json', data: Buffer.from('{}') }], [{ name: 'a/b/spritesheet.webp', data: image() }]
    ]) { await writeFile(file, archive(entries)); await expect(readLocalPet(file)).rejects.toMatchObject({ reason: 'pet-invalid-zip' }) }
    await writeFile(file, 'bad ZIP'); await expect(readLocalPet(file)).rejects.toMatchObject({ reason: 'pet-invalid-zip' })
    const directory = await source('broken'); await rm(path.join(directory, 'spritesheet.webp'))
    await expect(readLocalPet(directory)).rejects.toMatchObject({ reason: 'pet-missing-files' })
    await writeFile(path.join(directory, 'pet.json'), '{broken')
    await expect(readLocalPet(directory)).rejects.toMatchObject({ reason: 'pet-invalid-format' })
    for (const data of [Buffer.alloc(30), image().subarray(0, 29), image(10, 10)]) expect(() => validateCodexImage(data)).toThrowError(expect.objectContaining({ reason: 'pet-invalid-image' }))
    const animated = Buffer.concat([image(), Buffer.from('ANIM\0\0\0\0')]); animated.writeUInt32LE(animated.length - 8, 4)
    expect(() => validateCodexImage(animated)).toThrowError(expect.objectContaining({ reason: 'pet-invalid-image' }))
    expect(() => validateCodexImage(Buffer.alloc(8 * 1024 * 1024 + 1))).toThrowError(expect.objectContaining({ reason: 'pet-too-large' }))
    await writeFile(file, Buffer.alloc(12 * 1024 * 1024 + 1)); await expect(readLocalPet(file)).rejects.toMatchObject({ reason: 'pet-too-large' })
  })
  it('resolves V1/V2 and explicit layouts while rejecting inconsistent or oversized cells', () => {
    expect(resolveCodexLayout(1536, 1872).rows).toBe(9)
    expect(resolveCodexLayout(1536, 2288).spriteVersion).toBe(2)
    expect(resolveCodexLayout(768, 1144, { spriteVersionNumber: 2 })).toMatchObject({ frameWidth: 96, frameHeight: 104, rows: 11 })
    expect(resolveCodexLayout(512, 512, { frameSize: 64 })).toMatchObject({ columns: 8, rows: 8 })
    expect(resolveCodexLayout(512, 704, { frameWidth: 64, frameHeight: 64 })).toMatchObject({ rows: 11, spriteVersion: 2 })
    expect(resolveCodexLayout(256, 512, { grid: { columns: 4, rows: 8 } })).toMatchObject({ frameWidth: 64, frameHeight: 64 })
    expect(() => resolveCodexLayout(1536, 2000)).toThrow()
    expect(() => resolveCodexLayout(1536, 1872, { frameWidth: 192, frameHeight: 200 })).toThrow()
  })
  it('rejects ZIP expansion bombs and excessive entry counts before extraction', async () => {
    const file = path.join(home, 'bomb.zip'), bytes = archive([{ name: 'spritesheet.webp', data: image() }])
    const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
    bytes.writeUInt16LE(8, central + 10); bytes.writeUInt32LE(8 * 1024 * 1024, central + 24)
    await writeFile(file, bytes)
    await expect(readLocalPet(file)).rejects.toMatchObject({ reason: 'pet-too-large' })
    await writeFile(file, archive(Array.from({ length: 257 }, (_, index) => ({ name: `${index}.txt`, data: Buffer.alloc(0) }))))
    await expect(readLocalPet(file)).rejects.toMatchObject({ reason: 'pet-too-large' })
  })
  it('scans prioritized locations once, marks conflicts and leaves source bytes untouched', async () => {
    const base = path.join(home, '.codex', 'pets'), directory = path.join(base, 'numeric')
    await mkdir(directory, { recursive: true }); await writeFile(path.join(directory, 'pet.json'), '{"id":"002","author":"Creator"}'); await writeFile(path.join(directory, 'spritesheet.webp'), image(1536, 2288))
    const before = await readFile(path.join(directory, 'pet.json'))
    await library.importLocal(directory)
    const found = await scanLocalPets(library.state().installed, { home, env: { CODEX_HOME: path.join(home, '.codex') }, extraDirs: [base], platform: 'linux' })
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ id: 'pet-002', rawId: '002', format: 'codex', source: 'codex', alreadyInstalled: true, conflictId: 'pet-002', spriteVersion: 2 })
    expect(await readFile(path.join(directory, 'pet.json'))).toEqual(before)
    expect(await library.scanLocal()).toHaveLength(1)
  })
  it('rejects resource symlinks without following them', async () => {
    const directory = await source('linked'), original = path.join(directory, 'spritesheet.webp')
    await rm(original)
    const target = path.join(home, 'outside.webp'); await writeFile(target, image())
    try { await symlink(target, original) } catch (error) {
      if (process.platform === 'win32' && error instanceof Error && 'code' in error && error.code === 'EPERM') return
      throw error
    }
    await expect(readLocalPet(directory)).rejects.toMatchObject({ reason: 'pet-invalid-format' })
  })
  it('maps real API fields and caches searches across process restarts with explicit retry failures', async () => {
    const params = { query: '002', kind: 'character', vibe: 'calm', sort: 'curated' as const, limit: 12, cursor: 0 }
    const result = await library.communitySearch(params)
    expect(result.pets[0]).toMatchObject({ id: 'pet-002', slug: '002', author: 'Creator', spritesheetUrl: remote.spritesheetPath, spriteVersion: 2, installCount: 12, likeCount: 3 })
    const called = new URL(String(fetcher.mock.calls[0]?.[0]))
    expect(Object.fromEntries(called.searchParams)).toMatchObject({ q: '002', kinds: 'character', vibes: 'calm', sort: 'curated', limit: '12', includeMeta: '1' })
    expect((await library.communitySearch(params)).cached).toBe(true); expect(fetcher).toHaveBeenCalledTimes(1)
    const offline = new PetCommunity(root, vi.fn().mockRejectedValue(new Error('offline')))
    expect((await offline.search(params)).cached).toBe(true)
    await expect(offline.search({ ...params, refresh: true })).rejects.toMatchObject({ reason: 'pet-community-unavailable' })
    await expect(offline.search({ query: 'uncached' })).rejects.toMatchObject({ reason: 'pet-community-unavailable' })
    const cacheFile = path.join(root, '.community-cache', 'search-cache.json')
    const disk: Record<string, { at: number; result: PetCommunitySearchResult }> = JSON.parse(await readFile(cacheFile, 'utf8'))
    for (const record of Object.values(disk)) record.at = 0
    await writeFile(cacheFile, JSON.stringify(disk))
    const stale = new PetCommunity(root, vi.fn().mockRejectedValue(new Error('offline')))
    expect(await stale.search(params)).toMatchObject({ cached: true, stale: true })
  })
  it('returns CSP-safe base64 previews and reuses validated bytes when installing', async () => {
    const preview = await library.communityPreview({ slug: '002', spritesheetUrl: remote.spritesheetPath, spriteVersion: 2 })
    expect(preview).toMatchObject({ mimeType: 'image/webp', width: 1536, height: 2288, rows: 11, spriteVersion: 2 })
    expect(preview.data).toBe(image(1536, 2288).toString('base64'))
    const result = await library.communityInstall({ slug: '002', entry })
    expect(result.pet).toMatchObject({ id: 'pet-002', source: 'petdex', sourceSlug: '002', spriteVersion: 2 })
    expect(result.state.downloads).toEqual([])
    expect(fetcher.mock.calls.filter(([url]) => String(url) === remote.spritesheetPath)).toHaveLength(1)
    await expect(library.communityInstall({ slug: '002', entry })).rejects.toMatchObject({ reason: 'pet-conflict' })
    expect((await library.communityInstall({ slug: '002', entry, conflict: 'rename' })).pet.id).toBe('pet-002-2')
  })
  it('returns the thumbnail without fetching the full sheet or install metadata', async () => {
    fetcher.mockResolvedValueOnce(new Response(new Uint8Array(thumbnailImage())))
    const preview = await library.communityPreview({ slug: '002', spriteVersion: 2, thumbnail: true })
    expect(preview).toEqual({
      slug: '002', mimeType: 'image/webp', data: thumbnailImage().toString('base64'), width: 1152, height: 208,
      columns: 6, rows: 1, frameWidth: 192, frameHeight: 208, spriteVersion: 2
    })
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(thumbnailUrl, expect.objectContaining({ redirect: 'error' }))
  })
  it.each([
    ['404', () => new Response(null, { status: 404 })],
    ['redirect', () => new Response(null, { status: 302, headers: { location: remote.spritesheetPath } })],
    ['over the byte limit', () => new Response(new Uint8Array(thumbnailImage()), { headers: { 'content-length': String(MAX_CODEX_ASSET_BYTES + 1) } })],
    ['invalid WebP', () => new Response(new Uint8Array(thumbnailImage().subarray(0, 29)))],
    ['animated WebP', () => new Response(new Uint8Array(animatedThumbnail()))],
    ['invalid dimensions', () => new Response(new Uint8Array(image()))]
  ] as const)('falls back to the full sheet when a thumbnail is %s', async (_reason, thumbnailResponse) => {
    fetcher.mockResolvedValueOnce(thumbnailResponse())
    expect(await library.communityPreview({ ...previewParams, thumbnail: true })).toMatchObject({
      rows: 11, columns: 8, data: image(1536, 2288).toString('base64')
    })
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([thumbnailUrl, remote.spritesheetPath])
  })
  it('falls back to the full sheet after the thumbnail stalls', async () => {
    fetcher.mockImplementationOnce(async (_url, options) => new Response(new ReadableStream({
      start(controller) {
        options?.signal?.addEventListener('abort', () => controller.error(options.signal?.reason), { once: true })
      }
    })))
    const community = new PetCommunity(root, fetcher, 50)
    expect(await community.fetchPreview({ ...previewParams, thumbnail: true })).toMatchObject({ rows: 11 })
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([thumbnailUrl, remote.spritesheetPath])
  })
  it('reports the full sheet error if both requests fail', async () => {
    fetcher.mockResolvedValueOnce(new Response(null, { status: 404 })).mockResolvedValueOnce(new Response(new Uint8Array(image(100, 100))))
    await expect(library.communityPreview({ ...previewParams, thumbnail: true })).rejects.toMatchObject({ reason: 'pet-invalid-image' })
  })
  it('reuses cached thumbnails across instances, bounds them by recent use, and keeps full sheets for installation', async () => {
    fetcher.mockResolvedValueOnce(new Response(new Uint8Array(thumbnailImage())))
    const thumbParams = { ...previewParams, thumbnail: true }
    const thumbnail = await library.communityPreview(thumbParams)
    await library.communityPreview(previewParams)
    const folder = path.join(root, '.community-cache', 'thumbnails')
    const thumbFile = path.join(folder, `${petDigest(Buffer.from(thumbnailUrl))}.webp`)
    const unused = `${petDigest(Buffer.from('unused'))}.webp`
    for (let index = 0; index < MAX_COMMUNITY_THUMBNAIL_CACHE - 1; index++) {
      const file = path.join(folder, index === 0 ? unused : `${petDigest(Buffer.from(String(index)))}.webp`)
      await writeFile(file, thumbnailImage())
      await utimes(file, 100 + index, 100 + index)
    }
    await utimes(thumbFile, 99, 99)
    const community = new PetCommunity(root, fetcher)
    expect(await community.fetchPreview(thumbParams)).toEqual(thumbnail)
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([thumbnailUrl, remote.spritesheetPath])

    fetcher.mockResolvedValueOnce(new Response(new Uint8Array(thumbnailImage())))
    await library.communityPreview({ slug: 'another', thumbnail: true })
    const files = await readdir(folder)
    expect(files).toHaveLength(MAX_COMMUNITY_THUMBNAIL_CACHE)
    expect(files).toContain(path.basename(thumbFile))
    expect(files).not.toContain(unused)

    await library.communityInstall({ slug: '002', entry })
    expect(fetcher.mock.calls.filter(([url]) => url === remote.spritesheetPath)).toHaveLength(1)
    expect(CodexPetResourceData.parse(await library.read('pet-002')).assets['spritesheet.webp']).toBe(image(1536, 2288).toString('base64'))
  })
  it('uses install metadata when URLs are absent and rejects SSRF and redirects', async () => {
    await library.communityInstall({ slug: '002' })
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('/api/install-pet/002'))).toBe(true)
    fetcher.mockClear()
    for (const spritesheetUrl of ['http://assets.petdex.dev/a.webp', 'https://localhost/a.webp', 'https://assets.petdex.dev.evil/a.webp', 'https://user@petdex.dev/a.webp', 'https://assets.petdex.dev:444/a.webp']) {
      await expect(library.communityPreview({ slug: 'bad', spritesheetUrl })).rejects.toMatchObject({ reason: 'pet-invalid-format' })
      await expect(library.communityPreview({ slug: 'bad', spritesheetUrl, thumbnail: true })).rejects.toMatchObject({ reason: 'pet-invalid-format' })
    }
    expect(fetcher).not.toHaveBeenCalled()
    fetcher.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/' } }))
    await expect(library.communityPreview({ slug: 'redirect', spritesheetUrl: 'https://assets.petdex.dev/redirect.webp' })).rejects.toMatchObject({ reason: 'pet-community-unavailable' })
    expect(fetcher.mock.calls[0]?.[1]?.redirect).toBe('error')
  })
  it('shares download cancellation and leaves the prior install and no staging directories', async () => {
    await library.importLocal(await source('002'))
    let entered = () => {}
    const ready = new Promise<void>((resolve) => { entered = resolve })
    fetcher.mockImplementation(async (url, options) => {
      if (String(url).endsWith('pet.json')) return new Response('{"id":"002","spriteVersionNumber":2}')
      entered()
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(new Uint8Array(image(1536, 2288).subarray(0, 12)))
        const abort = () => controller.error(new Error('cancelled'))
        if (options?.signal?.aborted) abort(); else options?.signal?.addEventListener('abort', abort, { once: true })
      } }), { headers: { 'content-length': '30' } })
    })
    const pending = library.communityInstall({ slug: '002', entry, conflict: 'replace' })
    const same = library.communityInstall({ slug: '002', entry, conflict: 'replace' })
    expect(same).toBe(pending)
    await ready
    await vi.waitFor(() => expect(library.state().downloads[0]?.received).toBe(12))
    expect(library.state().downloads.map((download) => download.id)).toEqual(['pet-002'])
    library.cancel('pet-002')
    await expect(pending).rejects.toMatchObject({ reason: 'pet-cancelled' })
    expect(library.state().downloads).toEqual([])
    expect((await library.read('pet-002')).manifest.source).toBe('local')
    expect((await readdir(root)).filter((name) => name.startsWith('.import-'))).toEqual([])
  })
  it('lets a slow transfer finish and gives up only on one that stops sending', async () => {
    const bytes = image(1536, 2288), pieces = [0, 1, 2, 3].map((part) => bytes.subarray(part * bytes.length / 4, (part + 1) * bytes.length / 4))
    const trickle = (stopAfter: number) => vi.fn(async (_url: string | URL | Request, options?: RequestInit) => new Response(new ReadableStream({ async start(controller) {
      options?.signal?.addEventListener('abort', () => controller.error(options.signal?.reason), { once: true })
      for (const piece of pieces.slice(0, stopAfter)) { await new Promise((resolve) => setTimeout(resolve, 30)); controller.enqueue(new Uint8Array(piece)) }
      if (stopAfter === pieces.length) controller.close()
    } })))
    const slow = new PetCommunity(path.join(root, 'slow'), trickle(4), 50)
    expect((await slow.fetchPreview({ slug: 'slow', spritesheetUrl: remote.spritesheetPath, spriteVersion: 2 })).data).toBe(bytes.toString('base64'))
    const stuck = new PetCommunity(path.join(root, 'stuck'), trickle(2), 50)
    await expect(stuck.fetchPreview({ slug: 'stuck', spritesheetUrl: remote.spritesheetPath })).rejects.toMatchObject({ reason: 'pet-community-unavailable', message: 'Petdex stopped sending data' })
  })
  it('bounds preview cache to 64 files', async () => {
    const previews = path.join(root, '.community-cache', 'previews'); await mkdir(previews, { recursive: true })
    for (let index = 0; index < MAX_COMMUNITY_PREVIEW_CACHE + 2; index++) await writeFile(path.join(previews, `${petDigest(Buffer.from(String(index)))}.webp`), image())
    await library.communityPreview({ slug: '002', spritesheetUrl: remote.spritesheetPath })
    expect(await readdir(previews)).toHaveLength(MAX_COMMUNITY_PREVIEW_CACHE)
  })
  it('supports static PNG spritesheets for validation, local import, community preview, and installation', async () => {
    const bytes = pngImage(1536, 2288)
    expect(validateCodexImage(bytes)).toEqual({ width: 1536, height: 2288, format: 'png' })
    for (const bad of [
      pngImage(10, 10),
      pngImage(1536, 2288, { animated: true }),
      pngImage(1536, 2288, { emptyIdat: true }),
      bytes.subarray(0, bytes.length - 4)
    ]) {
      expect(() => validateCodexImage(bad)).toThrowError(expect.objectContaining({ reason: 'pet-invalid-image' }))
    }

    const localDir = path.join(home, 'local-png')
    await mkdir(localDir)
    await writeFile(path.join(localDir, 'spritesheet.png'), bytes)
    await writeFile(path.join(localDir, 'screenshot.png'), Buffer.alloc(9 * 1024 * 1024))
    const upgradeRequired = expect.objectContaining({ reason: 'pet-client-upgrade-required' })
    await expect(library.importLocal(localDir, 'reject', 'local', false)).rejects.toThrowError(upgradeRequired)
    expect(library.state().installed).toHaveLength(0)
    const localImported = await library.importLocal(localDir)
    expect(localImported.pet.id).toBe('local-png')
    const localRead = CodexPetResourceData.parse(await library.read('local-png'))
    expect(localRead.assets['spritesheet.png']).toBe(bytes.toString('base64'))

    const pngUrl = 'https://assets.petdex.dev/pets/kirby/sprite.png'
    const pngEntry = PetCommunityEntry.parse({
      ...entry, slug: 'kirby', id: 'kirby', displayName: 'Kirby', spritesheetUrl: pngUrl, petJsonUrl: null
    })
    fetcher.mockImplementation(async (url) => {
      if (String(url) === pngUrl) return new Response(new Uint8Array(bytes), { headers: { 'content-type': 'image/png' } })
      if (String(url) === 'https://petdex.dev/api/install-pet/kirby') {
        return new Response(JSON.stringify({ ok: true, pet: { slug: 'kirby', displayName: 'Kirby', spritesheetUrl: pngUrl, petJsonUrl: null } }))
      }
      return new Response(null, { status: 404 })
    })
    const preview = await library.communityPreview({ slug: 'kirby', spritesheetUrl: pngUrl, spriteVersion: 2 })
    expect(preview.mimeType).toBe('image/png')
    expect(preview.data).toBe(bytes.toString('base64'))
    const params = { slug: 'kirby', entry: pngEntry }
    await expect(library.communityInstall(params, false)).rejects.toThrowError(upgradeRequired)
    expect(library.state().installed.map((pet) => pet.id)).toEqual(['local-png'])
    const install = library.communityInstall(params)
    await expect(library.communityInstall(params, false)).rejects.toThrowError(expect.objectContaining({ reason: 'pet-downloading' }))
    await install
    const installed = CodexPetResourceData.parse(await library.read('kirby'))
    expect(installed.assets['spritesheet.png']).toBe(bytes.toString('base64'))
    expect((await readdir(path.join(root, 'kirby', '1.0.0'))).sort()).toEqual(['manifest.json', 'spritesheet.png'])
  })
})
