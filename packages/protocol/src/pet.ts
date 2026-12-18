import { z } from 'zod'

export const PetId = z.string().max(64).regex(/^[a-z][a-z0-9-]*$/)
export const PetVersion = z.string().max(32).regex(/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/)
export function comparePetVersions(left: string, right: string): number {
  const a = left.split('.').map(Number), b = right.split('.').map(Number)
  for (const index of [0, 1, 2]) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0)
    if (difference) return difference
  }
  return 0
}
export const PetPose = z.enum(['idle', 'waiting', 'running', 'review', 'failed', 'waving', 'jumping', 'sit', 'nap', 'hang', 'peek', 'sprint'])
export type PetPose = z.infer<typeof PetPose>
const Coordinate = z.number().min(0).max(256)
const Point = z.object({ x: Coordinate, y: Coordinate })
const Tone = z.tuple([z.number().min(-255).max(255), z.number().min(-255).max(255), z.number().min(-255).max(255)])
export const PetEye = z.object({ x: Coordinate, y: Coordinate, rx: z.number().positive().max(64), ry: z.number().positive().max(64), angle: z.number().min(-180).max(180) })
export type PetEye = z.infer<typeof PetEye>
const Face = z.object({ neck: Point, eyes: z.array(PetEye).min(1).max(2).optional(), tones: z.array(Tone).max(2).optional() })
const Color = z.string().regex(/^#[0-9a-fA-F]{6}$/)
const TypingArm = z.object({
  pivot: Point,
  clip: z.string().min(1).max(4096).regex(/^[MmLlHhVvCcSsQqTtAaZz0-9\s.,+\-]+$/),
  lift: z.number().min(1).max(20)
})
export const PetTyping = z.object({
  offsetY: z.number().min(-64).max(64),
  scale: z.number().min(0.5).max(2).optional(),
  cycleMs: z.number().int().min(600).max(6000),
  near: TypingArm, far: TypingArm
})
export type PetTyping = z.infer<typeof PetTyping>
export const PetRig = z.object({
  layout: z.object({
    head: z.object({ left: Coordinate, top: Coordinate, right: Coordinate, bottom: Coordinate }),
    idleNeck: Point, idleFloor: Coordinate, walkFloor: Coordinate,
    walkNecks: z.array(Point).length(12)
  }).refine((v) => v.idleFloor > v.idleNeck.y && v.walkNecks.every((p) => p.y < v.walkFloor) && v.head.left < v.head.right && v.head.top < v.head.bottom),
  faces: z.object({ idle: Face, waiting: Face.optional(), running: Face.optional(), review: Face.optional(), failed: Face.optional(), waving: Face.optional(), jumping: Face.optional(), sit: Face.optional(), nap: Face.optional(), hang: Face.optional(), peek: Face.optional(), sprint: Face.optional() }),
  eyes: z.object({ model: z.enum(['textured', 'stitched', 'ink']), white: Color, ink: Color, texture: z.object({ column: z.number().int().min(0).max(2), x: Coordinate, y: Coordinate }) }),
  armEdge: z.number().min(0).max(100),
  typing: PetTyping.optional()
})
export type PetRig = z.infer<typeof PetRig>
const Localized = z.object({ zh: z.string().min(1).max(160), en: z.string().min(1).max(160) })
export const PetMetadata = z.object({
  id: PetId, version: PetVersion, name: Localized, description: Localized,
  format: z.enum(['antumi', 'codex']).optional(), source: z.enum(['builtin', 'official', 'local', 'codex', 'petdex']).optional(),
  spriteVersion: z.union([z.literal(1), z.literal(2)]).optional(), author: z.string().optional(), license: z.string().optional(),
  homepage: z.string().optional(), sourceSlug: z.string().optional(), kind: z.string().optional(), installedAt: z.number().optional(),
  // Set on a pet a plugin contributed: which plugin and version, and the package path it came from.
  plugin: z.object({ id: z.string(), version: z.string(), path: z.string() }).optional()
})
export type PetMetadata = z.infer<typeof PetMetadata>
const Digest = z.string().regex(/^[a-f0-9]{64}$/)
const Asset = z.object({ size: z.number().int().positive().max(2 * 1024 * 1024), sha256: Digest })
export const PET_FILES = ['poses.webp', 'walk.webp', 'face.webp'] as const
export const PET_TYPING_FILES = ['typing.webp', 'typing-base.webp'] as const
export const PetManifest = PetMetadata.extend({ format: z.literal(1), rig: PetRig, assets: z.object({
  'poses.webp': Asset, 'walk.webp': Asset, 'face.webp': Asset,
  'typing.webp': Asset.optional(), 'typing-base.webp': Asset.optional()
}) }).superRefine((manifest, ctx) => {
  const typing = Boolean(manifest.rig.typing)
  if (Boolean(manifest.assets['typing.webp']) !== typing || Boolean(manifest.assets['typing-base.webp']) !== typing) {
    ctx.addIssue({ code: 'custom', message: 'Typing requires its rig and both image assets' })
  }
})
export type PetManifest = z.infer<typeof PetManifest>
export function petAssetFiles(manifest: PetManifest): Array<typeof PET_FILES[number] | typeof PET_TYPING_FILES[number]> {
  return manifest.rig.typing ? [...PET_FILES, ...PET_TYPING_FILES] : [...PET_FILES]
}
export const PetCatalogEntry = PetMetadata.extend({
  size: z.number().int().positive().max(4 * 1024 * 1024), sha256: Digest,
  url: z.string().url().startsWith('https://'),
  preview: z.string().max(48_000).regex(/^data:image\/(?:webp|png);base64,[A-Za-z0-9+/]+=*$/)
})
export type PetCatalogEntry = z.infer<typeof PetCatalogEntry>
export const PetCatalog = z.object({ format: z.literal(1), pets: z.array(PetCatalogEntry).max(100) }).refine((v) => new Set(v.pets.map((p) => p.id)).size === v.pets.length)
export type PetCatalog = z.infer<typeof PetCatalog>
export const PetLibraryState = z.object({
  catalog: z.array(PetCatalogEntry), installed: z.array(PetMetadata),
  downloads: z.array(z.object({ id: PetId, received: z.number().nonnegative(), total: z.number().nonnegative(), sourceSlug: z.string().optional() }))
})
export type PetLibraryState = z.infer<typeof PetLibraryState>
export const PetAssetData = z.string().max(3 * 1024 * 1024).regex(/^[A-Za-z0-9+/]+=*$/)
export const AntumiPetResourceData = z.object({ manifest: PetManifest, assets: z.object({ 'poses.webp': PetAssetData, 'walk.webp': PetAssetData, 'face.webp': PetAssetData, 'typing.webp': PetAssetData.optional(), 'typing-base.webp': PetAssetData.optional() }) }).superRefine((resource, ctx) => {
  const typing = Boolean(resource.manifest.rig.typing)
  if (Boolean(resource.assets['typing.webp']) !== typing || Boolean(resource.assets['typing-base.webp']) !== typing) {
    ctx.addIssue({ code: 'custom', message: 'Typing resource data requires both image assets' })
  }
})
export type AntumiPetResourceData = z.infer<typeof AntumiPetResourceData>
export const CodexPetGrid = z.object({
  columns: z.number().int().min(1).max(32), rows: z.number().int().min(1).max(32),
  frameWidth: z.number().int().min(16).max(1024), frameHeight: z.number().int().min(16).max(1024),
  spriteVersion: z.union([z.literal(1), z.literal(2)])
})
export type CodexPetGrid = z.infer<typeof CodexPetGrid>
export const CodexAsset = z.object({ size: z.number().int().positive().max(8 * 1024 * 1024), sha256: Digest })
export type CodexAsset = z.infer<typeof CodexAsset>
export const PET_PNG_READ = 'pets-png'
export const CodexSpritesheetFile = z.enum(['spritesheet.webp', 'spritesheet.png'])
export type CodexSpritesheetFile = z.infer<typeof CodexSpritesheetFile>
export const CodexPetManifest = PetMetadata.extend({
  format: z.literal('codex'),
  codex: CodexPetGrid,
  assets: z.object({
    'spritesheet.webp': CodexAsset.optional(),
    'spritesheet.png': CodexAsset.optional()
  }).superRefine((assets, ctx) => {
    if (Boolean(assets['spritesheet.webp']) === Boolean(assets['spritesheet.png'])) {
      ctx.addIssue({ code: 'custom', message: 'Codex pet requires exactly one spritesheet asset' })
    }
  })
})
export type CodexPetManifest = z.infer<typeof CodexPetManifest>
export function codexSpritesheetFile(manifest: CodexPetManifest): CodexSpritesheetFile {
  return manifest.assets['spritesheet.png'] ? 'spritesheet.png' : 'spritesheet.webp'
}
export const CodexPetAssetData = z.string().max(12 * 1024 * 1024).regex(/^[A-Za-z0-9+/]+=*$/)
export const CodexPetResourceData = z.object({
  manifest: CodexPetManifest,
  assets: z.object({
    'spritesheet.webp': CodexPetAssetData.optional(),
    'spritesheet.png': CodexPetAssetData.optional()
  })
}).superRefine((resource, ctx) => {
  const file = codexSpritesheetFile(resource.manifest)
  const other = file === 'spritesheet.png' ? 'spritesheet.webp' : 'spritesheet.png'
  if (!resource.assets[file] || resource.assets[other] !== undefined) {
    ctx.addIssue({ code: 'custom', message: `Codex resource data must match ${file}` })
  }
})
export type CodexPetResourceData = z.infer<typeof CodexPetResourceData>
export const PetResourceData = z.union([AntumiPetResourceData, CodexPetResourceData])
export type PetResourceData = z.infer<typeof PetResourceData>
export function isCodexPetManifest(manifest: PetManifest | CodexPetManifest): manifest is CodexPetManifest { return manifest.format === 'codex' }
export function isCodexPetResource(resource: PetResourceData): resource is CodexPetResourceData { return isCodexPetManifest(resource.manifest) }

export const PetConflictStrategy = z.enum(['reject', 'replace', 'rename'])
export type PetConflictStrategy = z.infer<typeof PetConflictStrategy>
export const PetLocalScanCandidate = z.object({
  id: PetId, rawId: z.string(), name: z.string(), description: z.string(), format: z.enum(['antumi', 'codex']), source: z.enum(['codex', 'local']),
  sourcePath: z.string(), sourceLocation: z.string(), spriteVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  author: z.string().optional(), license: z.string().optional(), alreadyInstalled: z.boolean(), conflictId: PetId.optional()
})
export type PetLocalScanCandidate = z.infer<typeof PetLocalScanCandidate>
export const PetImportResult = z.object({ pet: PetMetadata, state: PetLibraryState, renamedFrom: z.string().optional(), replaced: z.boolean().optional() })
export type PetImportResult = z.infer<typeof PetImportResult>
export const PetCommunitySort = z.enum(['popular', 'newest', 'curated'])
export type PetCommunitySort = z.infer<typeof PetCommunitySort>
export const PetCommunityEntry = z.object({
  slug: z.string().min(1).max(128), id: PetId, displayName: z.string(), description: z.string().nullable(), kind: z.string().nullable(),
  vibes: z.array(z.string()), tags: z.array(z.string()), author: z.string().nullable(), authorAvatarUrl: z.string().nullable(), license: z.string().nullable(),
  spriteVersion: z.union([z.literal(1), z.literal(2)]), spritesheetUrl: z.string(), petJsonUrl: z.string().nullable(), zipUrl: z.string().nullable(), pageUrl: z.string(),
  dominantColor: z.string().nullable(), dexNumber: z.number().nullable(), installCount: z.number().nullable(), likeCount: z.number().nullable(), approvedAt: z.string().nullable()
})
export type PetCommunityEntry = z.infer<typeof PetCommunityEntry>
export const PetCommunitySearchParams = z.object({ query: z.string().max(512).optional(), kind: z.string().max(128).optional(), vibe: z.string().max(128).optional(), sort: PetCommunitySort.optional(), cursor: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(100).optional(), refresh: z.boolean().optional() })
export type PetCommunitySearchParams = z.infer<typeof PetCommunitySearchParams>
export const PetCommunitySearchResult = z.object({
  pets: z.array(PetCommunityEntry), total: z.number().nonnegative(), nextCursor: z.number().nullable(),
  facets: z.object({ kinds: z.record(z.string(), z.number()), vibes: z.record(z.string(), z.number()) }).optional(), cached: z.boolean(), stale: z.boolean().optional()
})
export type PetCommunitySearchResult = z.infer<typeof PetCommunitySearchResult>
export const PetCommunityPreviewResult = z.object({ slug: z.string(), mimeType: z.enum(['image/webp', 'image/png']), data: CodexPetAssetData, width: z.number(), height: z.number(), columns: z.number(), rows: z.number(), frameWidth: z.number(), frameHeight: z.number(), spriteVersion: z.union([z.literal(1), z.literal(2)]) })
export type PetCommunityPreviewResult = z.infer<typeof PetCommunityPreviewResult>
