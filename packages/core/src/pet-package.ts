import { createHash } from 'node:crypto'
import { lstat, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { fromBuffer } from 'yauzl'
import { z } from 'zod'
import { PET_FILES, PET_TYPING_FILES, petAssetFiles, PetManifest, CodexPetManifest, CodexPetGrid, PetId, PetVersion, codexSpritesheetFile, type PetCatalogEntry } from '@antumi/protocol'
import { Rejection } from './rejection'

export const MAX_PET_PACKAGE_BYTES = 4 * 1024 * 1024
const FILES = ['manifest.json', ...PET_FILES, ...PET_TYPING_FILES]
export const petDigest = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex')

export function webpSize(data: Buffer): { width: number; height: number } {
  if (data.length < 30 || data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WEBP' || data.readUInt32LE(4) + 8 !== data.length) throw new Error('Invalid pet image')
  switch (data.toString('ascii', 12, 16)) {
    case 'VP8X':
      if (data[20] === undefined || (data[20] & 2)) throw new Error('Animated pet atlases are not supported')
      return { width: data.readUIntLE(24, 3) + 1, height: data.readUIntLE(27, 3) + 1 }
    case 'VP8 ': return { width: data.readUInt16LE(26) & 0x3fff, height: data.readUInt16LE(28) & 0x3fff }
    case 'VP8L': {
      if (data[20] !== 0x2f) throw new Error('Invalid lossless pet image')
      const bits = data.readUInt32LE(21)
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
    }
    default: throw new Error('Unsupported pet image')
  }
}

export function validatePetFiles(manifest: PetManifest, files: ReadonlyMap<string, Buffer>): void {
  for (const name of petAssetFiles(manifest)) {
    const data = files.get(name), expected = manifest.assets[name]
    if (!data || !expected || data.length !== expected.size || petDigest(data) !== expected.sha256) throw new Error('Pet asset checksum mismatch')
    const { width, height } = webpSize(data)
    const [w, h] = name === 'poses.webp' ? [1024, 1024] : name === 'walk.webp' ? [1024, 768] : name === 'face.webp' ? [288, 80] : [512, 512]
    if (width !== w || height !== h) throw new Error('Pet atlas dimensions do not match format 1')
  }
}

export async function unpackPet(data: Buffer, entry: PetCatalogEntry): Promise<{ manifest: PetManifest; files: Map<string, Buffer> }> {
  if (data.length > MAX_PET_PACKAGE_BYTES || data.length !== entry.size || petDigest(data) !== entry.sha256) throw new Error('Pet package checksum mismatch')
  const files = await new Promise<Map<string, Buffer>>((resolve, reject) => {
    fromBuffer(data, { lazyEntries: true, strictFileNames: true }, (error, zip) => {
      if (error || !zip) { reject(error ?? new Error('Invalid pet ZIP')); return }
      const files = new Map<string, Buffer>(); let total = 0
      const fail = (error: unknown) => { zip.close(); reject(error) }
      zip.on('error', fail)
      zip.on('end', () => resolve(files))
      zip.on('entry', (entry) => {
        void (async () => {
          const mode = (entry.externalFileAttributes >>> 16) & 0o170000
          if (!FILES.some((name) => name === entry.fileName) || files.has(entry.fileName) || (mode && mode !== 0o100000)) throw new Error('Pet packages only accept the manifest and supported image files')
          total += entry.uncompressedSize
          if (total > MAX_PET_PACKAGE_BYTES || entry.uncompressedSize > (entry.fileName === 'manifest.json' ? 64 * 1024 : 2 * 1024 * 1024)) throw new Error('Pet package is too large')
          const contents = await new Promise<Buffer>((done, failed) => {
            zip.openReadStream(entry, (error, stream) => {
              if (error || !stream) { failed(error ?? new Error('Cannot read pet ZIP')); return }
              const chunks: Buffer[] = []; let size = 0
              stream.on('data', (chunk: Buffer) => {
                size += chunk.length
                if (size > entry.uncompressedSize) stream.destroy(new Error('Pet file exceeds declared size'))
                else chunks.push(chunk)
              })
              stream.on('error', failed)
              stream.on('end', () => done(Buffer.concat(chunks)))
            })
          })
          files.set(entry.fileName, contents); zip.readEntry()
        })().catch(fail)
      })
      zip.readEntry()
    })
  })
  const manifest = PetManifest.parse(JSON.parse(files.get('manifest.json')?.toString('utf8') ?? 'null'))
  const expected = ['manifest.json', ...petAssetFiles(manifest)]
  if (files.size !== expected.length || [...files.keys()].some((name) => !expected.includes(name))) throw new Error('Pet package is incomplete or contains undeclared images')
  if (manifest.id !== entry.id || manifest.version !== entry.version) throw new Error('Pet package identity mismatch')
  validatePetFiles(manifest, files)
  return { manifest, files }
}

export const MAX_CODEX_ASSET_BYTES = 8 * 1024 * 1024
export const MAX_LOCAL_PET_BYTES = 12 * 1024 * 1024
const Dimension = z.number().int().positive()
const FrameSize = z.union([Dimension, z.object({ width: Dimension, height: Dimension })])
export const CodexPetJson = z.object({
  id: z.string().optional(), displayName: z.string().optional(), name: z.string().optional(), description: z.string().optional(),
  spritesheetPath: z.string().optional(), spriteVersionNumber: z.union([z.literal(1), z.literal(2)]).optional(),
  kind: z.string().optional(), author: z.string().optional(), license: z.string().optional(), version: z.union([z.string(), z.number()]).optional(),
  frameWidth: Dimension.optional(), frameHeight: Dimension.optional(), frameSize: FrameSize.optional(),
  grid: z.object({ columns: Dimension.optional(), rows: Dimension.optional(), frameWidth: Dimension.optional(), frameHeight: Dimension.optional(), frameSize: FrameSize.optional() }).optional()
})
export type CodexPetJson = z.infer<typeof CodexPetJson>
export type PetPackage = { manifest: PetManifest | CodexPetManifest; files: Map<string, Buffer> }

export function normalizePetId(raw: string): string {
  const slug = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  // Clients older than Codex pets reject an id that starts with a digit, and with it the whole library.
  const id = /^[0-9]/.test(slug) ? `pet-${slug}` : slug
  return PetId.parse(id.slice(0, 64).replace(/-+$/g, '') || 'pet')
}

export function resolveCodexLayout(width: number, height: number, meta: CodexPetJson = {}): CodexPetGrid {
  const grid = meta.grid, size = meta.frameSize ?? grid?.frameSize
  const frameWidth = meta.frameWidth ?? grid?.frameWidth ?? (typeof size === 'number' ? size : size?.width)
  const frameHeight = meta.frameHeight ?? grid?.frameHeight ?? (typeof size === 'number' ? size : size?.height)
  const columns = grid?.columns ?? (frameWidth ? width / frameWidth : 8)
  const cellWidth = frameWidth ?? width / columns
  const baselineHeight = cellWidth * 208 / 192
  const inferredRows = height / baselineHeight
  const rows = grid?.rows ?? (frameHeight ? height / frameHeight : inferredRows === 11 || (meta.spriteVersionNumber === 2 && inferredRows >= 11) ? 11 : 9)
  const cellHeight = frameHeight ?? height / rows
  const spriteVersion = rows === 11 || (meta.spriteVersionNumber === 2 && rows >= 11) ? 2 : 1
  const result = CodexPetGrid.safeParse({ columns, rows, frameWidth: cellWidth, frameHeight: cellHeight, spriteVersion })
  if (!result.success || columns * cellWidth !== width || rows * cellHeight !== height || (!frameHeight && !grid?.rows && height !== baselineHeight * rows)) {
    throw new Rejection('pet-invalid-image', 'Spritesheet dimensions do not match a Codex grid')
  }
  return result.data
}

export function resolveCodexThumbnailLayout(width: number, height: number, spriteVersion: 1 | 2 = 1): CodexPetGrid {
  const scaledWidth = height * 192
  const frameWidth = scaledWidth / 208
  const columns = width / frameWidth
  const result = CodexPetGrid.safeParse({ columns, rows: 1, frameWidth, frameHeight: height, spriteVersion })
  if (scaledWidth % 208 !== 0 || width % frameWidth !== 0 || !result.success || columns * frameWidth !== width) {
    throw new Rejection('pet-invalid-image', 'Thumbnail dimensions do not match a Codex strip')
  }
  return result.data
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function validatePngImage(data: Buffer): { width: number; height: number } {
  if (data.length < 45 || !data.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('Invalid PNG image')
  let offset = 8, width = 0, height = 0, hasIhdr = false, idatBytes = 0, hasIend = false
  while (offset < data.length) {
    if (offset + 12 > data.length) throw new Error('Truncated PNG chunk')
    const length = data.readUInt32BE(offset)
    if (length > 0x7fffffff || offset + 12 + length > data.length) throw new Error('Truncated PNG data')
    const tag = data.toString('ascii', offset + 4, offset + 8), start = offset + 8
    if (!hasIhdr) {
      if (tag !== 'IHDR' || length !== 13) throw new Error('Missing PNG IHDR')
      width = data.readUInt32BE(start); height = data.readUInt32BE(start + 4)
      if (width < 64 || height < 64 || width > 8192 || height > 8192) throw new Error('Spritesheet dimensions must be 64..8192')
      hasIhdr = true
    } else if (tag === 'acTL') {
      throw new Error('Animated PNG is not supported')
    } else if (tag === 'IDAT') {
      idatBytes += length
    } else if (tag === 'IEND') {
      if (length !== 0) throw new Error('Invalid PNG IEND')
      hasIend = true
      offset = start + length + 4
      break
    }
    offset = start + length + 4
  }
  if (!hasIhdr || idatBytes === 0 || !hasIend || offset !== data.length) throw new Error('Invalid PNG image')
  return { width, height }
}

// Walk every RIFF/PNG chunk: a valid first header alone must not hide animation or truncation.
export function validateCodexImage(data: Buffer): { width: number; height: number; format: 'webp' | 'png' } {
  if (data.length > MAX_CODEX_ASSET_BYTES) throw new Rejection('pet-too-large', 'Spritesheet exceeds 8 MiB')
  try {
    if (data.length >= 8 && data.subarray(0, 8).equals(PNG_SIGNATURE)) {
      return { ...validatePngImage(data), format: 'png' }
    }
    const dimensions = webpSize(data)
    if (dimensions.width < 64 || dimensions.height < 64 || dimensions.width > 8192 || dimensions.height > 8192) throw new Error('Spritesheet dimensions must be 64..8192')
    let offset = 12, image = false
    while (offset < data.length) {
      if (offset + 8 > data.length) throw new Error('Truncated WebP chunk')
      const tag = data.toString('ascii', offset, offset + 4), length = data.readUInt32LE(offset + 4), start = offset + 8
      if (start + length + (length % 2) > data.length) throw new Error('Truncated WebP data')
      if (tag === 'ANIM' || tag === 'ANMF') throw new Error('Animated WebP is not supported')
      if (tag === 'VP8X' && (length !== 10 || ((data[start] ?? 0) & 2))) throw new Error('Invalid extended WebP header')
      if (tag === 'VP8 ' || tag === 'VP8L') {
        if (image || length < (tag === 'VP8 ' ? 10 : 5)) throw new Error('Invalid WebP image chunk')
        if (tag === 'VP8 ' && (data[start + 3] !== 0x9d || data[start + 4] !== 1 || data[start + 5] !== 0x2a)) throw new Error('Invalid VP8 signature')
        if (tag === 'VP8L' && (data[start] !== 0x2f || ((data[start + 4] ?? 0) & 0xe0))) throw new Error('Invalid VP8L signature')
        const bits = tag === 'VP8L' ? data.readUInt32LE(start + 1) : 0
        const width = tag === 'VP8L' ? (bits & 0x3fff) + 1 : data.readUInt16LE(start + 6) & 0x3fff
        const height = tag === 'VP8L' ? ((bits >>> 14) & 0x3fff) + 1 : data.readUInt16LE(start + 8) & 0x3fff
        if (width !== dimensions.width || height !== dimensions.height) throw new Error('Inconsistent WebP canvas dimensions')
        image = true
      }
      offset = start + length + (length % 2)
    }
    if (!image || offset !== data.length) throw new Error('Missing WebP image')
    return { ...dimensions, format: 'webp' }
  } catch (error) {
    if (error instanceof Rejection) throw error
    throw new Rejection('pet-invalid-image', error instanceof Error ? error.message : 'Invalid pet image')
  }
}

export function createCodexPackage(data: Buffer, raw: unknown, fallbackName: string, source: 'codex' | 'local' | 'petdex' = 'local'): PetPackage & { manifest: CodexPetManifest } {
  const parsed = CodexPetJson.safeParse(raw)
  if (!parsed.success) throw new Rejection('pet-invalid-format', 'Invalid pet.json metadata')
  const meta = parsed.data, { width, height, format } = validateCodexImage(data), codex = resolveCodexLayout(width, height, meta)
  const assetName = format === 'png' ? 'spritesheet.png' : 'spritesheet.webp'
  const name = (meta.displayName || meta.name || fallbackName).slice(0, 160), description = (meta.description || name).slice(0, 160)
  const manifest = CodexPetManifest.parse({
    id: normalizePetId(meta.id || fallbackName), version: PetVersion.safeParse(meta.version).success ? meta.version : '1.0.0',
    name: { zh: name, en: name }, description: { zh: description, en: description }, format: 'codex', source, codex, spriteVersion: codex.spriteVersion,
    ...(meta.author !== undefined ? { author: meta.author } : {}), ...(meta.license !== undefined ? { license: meta.license } : {}), ...(meta.kind !== undefined ? { kind: meta.kind } : {}),
    assets: { [assetName]: { size: data.length, sha256: petDigest(data) } }
  })
  return { manifest, files: new Map([[assetName, data]]) }
}

export function validateCodexFiles(manifest: CodexPetManifest, files: ReadonlyMap<string, Buffer>): void {
  const assetName = codexSpritesheetFile(manifest)
  const data = files.get(assetName), expected = (manifest.assets as Record<string, { size: number; sha256: string }>)[assetName]
  if (!data || !expected || data.length !== expected.size || petDigest(data) !== expected.sha256) throw new Rejection('pet-invalid-image', 'Spritesheet checksum mismatch')
  const { width, height, format } = validateCodexImage(data)
  if ((format === 'png' ? 'spritesheet.png' : 'spritesheet.webp') !== assetName) throw new Rejection('pet-invalid-image', 'Spritesheet format mismatch')
  if (width !== manifest.codex.columns * manifest.codex.frameWidth || height !== manifest.codex.rows * manifest.codex.frameHeight) throw new Rejection('pet-invalid-image', 'Spritesheet grid mismatch')
}

function resourcePath(name: string): string {
  if (name.includes('\\') || name.startsWith('/') || /^[a-z]:/i.test(name) || name.split('/').some((part) => part === '..' || part === '.')) throw new Rejection('pet-invalid-format', 'Unsafe resource path')
  return name
}

async function readLocalZip(data: Buffer): Promise<Map<string, Buffer>> {
  if (data.length > MAX_LOCAL_PET_BYTES) throw new Rejection('pet-too-large', 'ZIP exceeds 12 MiB')
  try {
    return await new Promise((resolve, reject) => {
      fromBuffer(data, { lazyEntries: true, strictFileNames: true }, (error, zip) => {
        if (error || !zip) { reject(error ?? new Error('Invalid ZIP')); return }
        const files = new Map<string, Buffer>(); let total = 0, entries = 0
        const fail = (error: unknown) => { zip.close(); reject(error) }
        zip.on('error', fail)
        zip.on('end', () => {
          const names = [...files.keys()], top = names[0]?.split('/')[0]
          if (names.some((name) => name.includes('/'))) {
            if (!top || names.some((name) => !name.startsWith(`${top}/`) || name.split('/').length !== 2)) { fail(new Error('Only a single wrapper directory is supported')); return }
            resolve(new Map([...files].map(([name, bytes]) => [name.slice(top.length + 1), bytes])))
          } else resolve(files)
        })
        zip.on('entry', (entry) => {
          void (async () => {
            const name = resourcePath(entry.fileName), mode = (entry.externalFileAttributes >>> 16) & 0o170000
            if (mode && mode !== 0o100000 && mode !== 0o040000) throw new Error('Links and special files are not allowed')
            total += entry.uncompressedSize; entries++
            if (entries > 256 || total > 24 * 1024 * 1024 || entry.uncompressedSize > MAX_CODEX_ASSET_BYTES || (entry.uncompressedSize > 1024 * 1024 && entry.uncompressedSize > Math.max(1, entry.compressedSize) * 200)) throw new Rejection('pet-too-large', 'ZIP expansion limit exceeded')
            if (name.endsWith('/') || name.split('/').some((part) => part === '__MACOSX' || part === '.DS_Store' || part.startsWith('._')) || !/\.(json|webp|png)$/i.test(name)) { zip.readEntry(); return }
            if (files.has(name)) throw new Error('Duplicate ZIP entry')
            if (name.endsWith('.json') && entry.uncompressedSize > 64 * 1024) throw new Rejection('pet-too-large', 'Metadata exceeds 64 KiB')
            const contents = await new Promise<Buffer>((done, failed) => zip.openReadStream(entry, (error, stream) => {
              if (error || !stream) { failed(error ?? new Error('Cannot read ZIP')); return }
              const chunks: Buffer[] = []; let size = 0
              stream.on('data', (chunk: Buffer) => { size += chunk.length; if (size > entry.uncompressedSize) stream.destroy(new Error('ZIP size mismatch')); else chunks.push(chunk) })
              stream.on('error', failed); stream.on('end', () => done(Buffer.concat(chunks)))
            }))
            files.set(name, contents); zip.readEntry()
          })().catch(fail)
        })
        zip.readEntry()
      })
    })
  } catch (error) {
    if (error instanceof Rejection && error.reason === 'pet-too-large') throw error
    throw new Rejection('pet-invalid-zip', error instanceof Error ? error.message : 'Invalid ZIP')
  }
}

async function readDirectoryFile(filePath: string, maxBytes: number): Promise<Buffer> {
  const details = await lstat(filePath)
  if (!details.isFile()) throw new Rejection('pet-invalid-format', 'Only regular resource files are accepted')
  if (details.size > maxBytes) throw new Rejection('pet-too-large')
  return readFile(filePath)
}

export async function readLocalPet(sourcePath: string, source: 'codex' | 'local' = 'local'): Promise<PetPackage> {
  const info = await lstat(sourcePath).catch(() => { throw new Rejection('pet-missing-files', 'Pet source does not exist or cannot be read') })
  let files: Map<string, Buffer>
  const fallbackName = info.isDirectory() ? path.basename(sourcePath) : path.basename(sourcePath, path.extname(sourcePath))
  if (info.isDirectory()) {
    const entries = new Set(await readdir(sourcePath))
    if (!entries.has('manifest.json') && !entries.has('pet.json') && !entries.has('spritesheet.webp') && !entries.has('spritesheet.png')) {
      throw new Rejection('pet-invalid-format', 'No supported pet resources found')
    }
    files = new Map()
    if (entries.has('manifest.json')) {
      const manifestRaw = await readDirectoryFile(path.join(sourcePath, 'manifest.json'), 64 * 1024)
      files.set('manifest.json', manifestRaw)
      let manifest: PetManifest
      try {
        manifest = PetManifest.parse(JSON.parse(manifestRaw.toString('utf8')))
      } catch (error) {
        throw new Rejection('pet-invalid-format', error instanceof Error ? error.message : 'Unsupported pet format')
      }
      for (const name of petAssetFiles(manifest)) {
        if (!entries.has(name)) throw new Rejection('pet-missing-files', 'Native pet images are missing')
        files.set(name, await readDirectoryFile(path.join(sourcePath, name), MAX_CODEX_ASSET_BYTES))
      }
    } else {
      if (entries.has('pet.json')) {
        files.set('pet.json', await readDirectoryFile(path.join(sourcePath, 'pet.json'), 64 * 1024))
      }
      let raw: unknown
      let meta: CodexPetJson
      try {
        raw = JSON.parse(files.get('pet.json')?.toString('utf8') ?? '{}')
        meta = CodexPetJson.parse(raw)
      } catch (error) {
        throw new Rejection('pet-invalid-format', error instanceof Error ? error.message : 'Unsupported pet format')
      }
      const defaultSheet = !entries.has('spritesheet.webp') && entries.has('spritesheet.png') ? 'spritesheet.png' : 'spritesheet.webp'
      const name = resourcePath(meta.spritesheetPath ?? defaultSheet)
      if (name.includes('/') || !/\.(webp|png)$/i.test(name)) throw new Rejection('pet-invalid-format', 'Spritesheet must be a sibling WebP or PNG file')
      if (!entries.has(name)) throw new Rejection('pet-missing-files', 'Missing spritesheet.webp/png or declared spritesheet')
      files.set(name, await readDirectoryFile(path.join(sourcePath, name), MAX_CODEX_ASSET_BYTES))
    }
  } else if (info.isFile() && path.extname(sourcePath).toLowerCase() === '.zip') {
    if (info.size > MAX_LOCAL_PET_BYTES) throw new Rejection('pet-too-large')
    files = await readLocalZip(await readFile(sourcePath))
  } else throw new Rejection('pet-invalid-format', 'Choose a pet directory or ZIP')
  try {
    if (!files.has('manifest.json') && !files.has('pet.json') && !files.has('spritesheet.webp') && !files.has('spritesheet.png')) throw new Rejection('pet-invalid-format', 'No supported pet resources found')
    if (files.has('manifest.json')) {
      const manifest = PetManifest.parse(JSON.parse(files.get('manifest.json')?.toString('utf8') ?? 'null'))
      if (petAssetFiles(manifest).some((name) => !files.has(name))) throw new Rejection('pet-missing-files', 'Native pet images are missing')
      try { validatePetFiles(manifest, files) } catch (error) { throw new Rejection('pet-invalid-image', error instanceof Error ? error.message : 'Invalid native images') }
      return { manifest: { ...manifest, source }, files: new Map(petAssetFiles(manifest).map((name) => [name, files.get(name) ?? Buffer.alloc(0)])) }
    }
    const raw = JSON.parse(files.get('pet.json')?.toString('utf8') ?? '{}'), meta = CodexPetJson.parse(raw)
    const defaultSheet = !files.has('spritesheet.webp') && files.has('spritesheet.png') ? 'spritesheet.png' : 'spritesheet.webp'
    const name = resourcePath(meta.spritesheetPath ?? defaultSheet)
    if (name.includes('/') || !/\.(webp|png)$/i.test(name)) throw new Rejection('pet-invalid-format', 'Spritesheet must be a sibling WebP or PNG file')
    const data = files.get(name)
    if (!data) throw new Rejection('pet-missing-files', 'Missing spritesheet.webp/png or declared spritesheet')
    return createCodexPackage(data, raw, fallbackName, source)
  } catch (error) {
    if (error instanceof Rejection) throw error
    throw new Rejection('pet-invalid-format', error instanceof Error ? error.message : 'Unsupported pet format')
  }
}
