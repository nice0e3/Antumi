import { describe, expect, it } from 'vitest'
import { PET_FILES, petAssetFiles, PetManifest, PetResourceData, PetTyping, PetId, CodexPetManifest, CodexPetResourceData, CodexAsset, PetMetadata, isCodexPetManifest, isCodexPetResource } from './pet'
import manifest from '../../desktop/src/renderer/src/assets/pets/clay-manifest.json'
import { CORE_FEATURES, rpcSchemas } from './rpc'

describe('optional pet typing animation', () => {
  it('requires both images and their rig together, leaving legacy packs valid', () => {
    expect(petAssetFiles(PetManifest.parse(manifest))).toEqual([...PET_FILES, 'typing.webp', 'typing-base.webp'])
    const assets = { 'poses.webp': manifest.assets['poses.webp'], 'walk.webp': manifest.assets['walk.webp'], 'face.webp': manifest.assets['face.webp'] }
    const legacy = { ...manifest, assets, rig: { ...manifest.rig, typing: undefined } }
    expect(petAssetFiles(PetManifest.parse(legacy))).toEqual([...PET_FILES])
    expect(PetManifest.safeParse({ ...manifest, assets }).success).toBe(false)
    expect(PetManifest.safeParse({ ...legacy, assets: manifest.assets }).success).toBe(false)
    expect(PetManifest.safeParse({ ...manifest, assets: { ...manifest.assets, 'typing-base.webp': undefined } }).success).toBe(false)
    const encoded = { 'poses.webp': 'YQ==', 'walk.webp': 'YQ==', 'face.webp': 'YQ==', 'typing.webp': 'YQ==', 'typing-base.webp': 'YQ==' }
    expect(PetResourceData.safeParse({ manifest, assets: encoded }).success).toBe(true)
    expect(PetResourceData.safeParse({ manifest, assets: { ...encoded, 'typing-base.webp': undefined } }).success).toBe(false)
    expect(PetResourceData.safeParse({ manifest: legacy, assets: encoded }).success).toBe(false)
  })

  it('bounds animation geometry, duration and clip syntax', () => {
    const rig = manifest.rig.typing
    expect(PetTyping.safeParse(rig).success).toBe(true)
    expect(PetTyping.safeParse({ ...rig, scale: undefined }).success).toBe(true)
    for (const patch of [{ scale: 0 }, { scale: 2.1 }, { cycleMs: 0 }, { cycleMs: 100_000 }, { offsetY: 300 }, { near: { ...rig.near, pivot: { x: -1, y: 0 } } }, { far: { ...rig.far, lift: 90 } }, { near: { ...rig.near, clip: '<script>alert(1)</script>' } }]) {
      expect(PetTyping.safeParse({ ...rig, ...patch }).success).toBe(false)
    }
  })
})

describe('pet ecosystem protocol compatibility', () => {
  const codex = {
    id: 'pet-002', version: '1.0.0', name: { zh: '002', en: '002' }, description: { zh: 'Pet', en: 'Pet' }, format: 'codex',
    codex: { columns: 8, rows: 11, frameWidth: 192, frameHeight: 208, spriteVersion: 2 },
    assets: { 'spritesheet.webp': { size: 2_200_000, sha256: 'a'.repeat(64) } }
  }
  it('keeps ids starting with a letter, which clients before Codex pets require, and rejects paths and special characters', () => {
    for (const value of ['pet-002', 'pet-01-researcher-2', 'a'.repeat(64)]) expect(PetId.safeParse(value).success).toBe(true)
    for (const value of ['002', '', '../clay', '/clay', 'A', 'a_b', 'a b', '-a', 'a'.repeat(65), 'a\\b']) expect(PetId.safeParse(value).success).toBe(false)
  })
  it('keeps absent metadata absent and accepts Codex resources alongside unchanged Format 1', () => {
    expect(PetMetadata.parse({ id: 'moss', version: '1.0.0', name: codex.name, description: codex.description })).not.toHaveProperty('format')
    const parsed = CodexPetManifest.parse(codex)
    expect(isCodexPetManifest(parsed)).toBe(true)
    expect(isCodexPetManifest(PetManifest.parse(manifest))).toBe(false)
    const resource = PetResourceData.parse({ manifest: codex, assets: { 'spritesheet.webp': 'YQ==' } })
    expect(isCodexPetResource(resource)).toBe(true)
    const pngManifest = CodexPetManifest.parse({ ...codex, assets: { 'spritesheet.png': { size: 2_200_000, sha256: 'b'.repeat(64) } } })
    expect(isCodexPetResource(PetResourceData.parse({ manifest: pngManifest, assets: { 'spritesheet.png': 'YQ==' } }))).toBe(true)
    expect(CodexPetResourceData.safeParse({ manifest: pngManifest, assets: { 'spritesheet.webp': 'YQ==' } }).success).toBe(false)
    expect(CodexPetResourceData.safeParse({ manifest: codex, assets: { 'spritesheet.webp': '<script>' } }).success).toBe(false)
    expect(CodexPetManifest.safeParse({ ...codex, codex: { ...codex.codex, columns: 33 } }).success).toBe(false)
    expect(CodexPetManifest.safeParse({ ...codex, codex: { ...codex.codex, frameHeight: 15 } }).success).toBe(false)
  })
  it('accepts 2–6 MiB real atlases and enforces the 8 MiB cap', () => {
    expect(CodexAsset.safeParse({ size: 6 * 1024 * 1024, sha256: '0'.repeat(64) }).success).toBe(true)
    for (const size of [0, 1.5, 8 * 1024 * 1024 + 1]) expect(CodexAsset.safeParse({ size, sha256: '0'.repeat(64) }).success).toBe(false)
  })
  it('advertises ecosystem RPCs and validates import paths and conflict choices', () => {
    expect(CORE_FEATURES).toContain('pets-ecosystem')
    expect(rpcSchemas['pets.scanLocal'].params.parse({})).toEqual({})
    expect(rpcSchemas['pets.importLocal'].params.safeParse({ path: 'pets/002', conflict: 'rename' }).success).toBe(true)
    for (const params of [{ path: '' }, { path: 'a'.repeat(4097) }, { path: 'pet', conflict: 'overwrite' }]) expect(rpcSchemas['pets.importLocal'].params.safeParse(params).success).toBe(false)
    expect(rpcSchemas['pets.communityInstall'].params.safeParse({ slug: '002', conflict: 'replace' }).success).toBe(true)
    expect(rpcSchemas['pets.communitySearch'].params.safeParse({ query: '002', sort: 'curated', limit: 12 }).success).toBe(true)
  })

  it('advertises community thumbnails and accepts an optional boolean preview flag', () => {
    expect(CORE_FEATURES).toContain('pets-community-thumbnails')
    const schema = rpcSchemas['pets.communityPreview'].params
    const params = { slug: '002', spriteVersion: 2 }
    expect(schema.parse(params)).toEqual(params)
    for (const thumbnail of [true, false]) expect(schema.parse({ ...params, thumbnail })).toEqual({ ...params, thumbnail })
    for (const thumbnail of ['true', 1, null]) expect(schema.safeParse({ ...params, thumbnail }).success).toBe(false)
  })
})
