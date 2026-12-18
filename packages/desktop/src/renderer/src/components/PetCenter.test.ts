import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CodexPetManifest, PetCatalogEntry, PetCommunityEntry, PetMetadata } from '@antumi/protocol'
import { setLocale } from '../i18n'
import * as petLibrary from '../pet-library'
import { DEFAULT_PREFERENCES, usePreferences } from '../preferences'
import * as codexSprite from './CodexPetSprite'
import { PetCommunityBrowser, planCommunitySearchSubmit, shouldSubmitCommunitySearch } from './PetCommunityBrowser'
import { PetCreationGuide } from './PetCreationGuide'
import { PetDetailModal } from './PetDetailModal'
import { nextPreviewAfterRemove, PetSettings } from './PetSettings'
import { petSkin } from './PetSprite'
import { CommunityPetThumb } from './PetThumbnail'

const codexManifest = CodexPetManifest.parse({
  id: 'rem--l1',
  version: '1.0.0',
  name: { zh: 'Rem', en: 'Rem' },
  description: { zh: 'A cute Rem pet', en: 'A cute Rem pet' },
  format: 'codex',
  source: 'codex',
  spriteVersion: 1,
  codex: { columns: 8, rows: 9, frameWidth: 192, frameHeight: 208, spriteVersion: 1 },
  assets: { 'spritesheet.webp': { size: 1234, sha256: 'a'.repeat(64) } }
})

beforeEach(() => {
  setLocale('zh-CN')
  usePreferences.setState({ ...DEFAULT_PREFERENCES }, true)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setLocale('zh-CN')
})

describe('Pet Center and dual-format skin integration', () => {
  it('renders Pet Center tabs alongside Stage 1 settings without regressions', () => {
    vi.stubGlobal('window', { antumi: { desktopPetSync: () => Promise.resolve() } })
    const html = renderToStaticMarkup(createElement(PetSettings))
    expect(html).toContain('官方宠物')
    expect(html).toContain('我的宠物')
    expect(html).toContain('社区宠物')
    expect(html).toContain('创作与导入指南')
    expect(html).toContain('运行模式')
    expect(html).toContain('工作状态面板（HUD）')
    expect(html).toContain('权限与请求气泡')
    expect(html).toContain('勿扰模式')
  })

  it('builds a unified PetSkin for both Antumi native and Codex V1/V2 resources', () => {
    const nativeSkin = petSkin(petLibrary.BUILTIN_PET, 96)
    expect(nativeSkin.id).toBe('clay')
    expect(nativeSkin.width).toBe(96)
    const nativeHtml = renderToStaticMarkup(
      createElement('div', null, nativeSkin.render({ pose: 'running', walking: false, facing: 1, lookX: 0, lookY: 0, reduced: false }))
    )
    expect(nativeHtml).toContain('pet-art')

    const codexSkin = petSkin({ format: 'codex', manifest: codexManifest, spritesheet: 'blob:rem' }, 96)
    expect(codexSkin.id).toBe('rem--l1')
    expect(codexSkin.width).toBe(96)
    expect(codexSkin.head).toBeDefined()
    const codexHtml = renderToStaticMarkup(
      createElement('div', null, codexSkin.render({ pose: 'running', walking: false, facing: 1, lookX: 0, lookY: 0, reduced: false }))
    )
    expect(codexHtml).toContain('data-codex-state="running"')
    expect(codexHtml).toContain('blob:rem')

    const codexWalkLeft = renderToStaticMarkup(
      createElement('div', null, codexSkin.render({ pose: 'idle', walking: true, facing: -1, lookX: 0, lookY: 0, reduced: false }))
    )
    expect(codexWalkLeft).toContain('data-codex-state="running-left"')
    expect(codexWalkLeft).toContain('scaleX(-1)')
  })

  it('separates native and Codex creation guides clearly', () => {
    const html = renderToStaticMarkup(createElement(PetCreationGuide))
    expect(html).toContain('Antumi 原生宠物创作指南')
    expect(html).toContain('Codex Pet 导入与创作说明')
    expect(html).toContain('poses.webp')
  })

  it.each([
    ['zh-CN', '以下宠物由 Petdex 社区用户上传，Antumi 不审核，也不代表角色版权方授权。', '申请下架'],
    ['en', 'These pets are uploaded by Petdex community users. Antumi does not review them and is not affiliated with or licensed by any character rights holders.', 'Request takedown']
  ] as const)('renders the third-party notice and an external Petdex takedown link in %s', (locale, notice, takedown) => {
    setLocale(locale)
    const html = renderToStaticMarkup(createElement(PetCommunityBrowser, {
      libraryState: { catalog: [], installed: [], downloads: [] },
      selectedId: 'clay',
      ecosystemSupported: true,
      onPreview: () => {}
    }))
    expect(html).toContain(notice)
    expect(html).toContain(`<a href="https://petdex.dev/legal/takedown" target="_blank" rel="noreferrer">${takedown}</a>`)
    expect(html.indexOf('pet-community-filters')).toBeLessThan(html.indexOf(notice))
    expect(html.indexOf(notice)).toBeLessThan(html.indexOf('pet-community-empty'))
  })

  it.each([false, true])('plays idle by default and forwards reduced motion (%s)', (reduced) => {
    vi.stubGlobal('IntersectionObserver', undefined)
    vi.stubGlobal('matchMedia', () => ({ matches: reduced }))
    const entry = PetCommunityEntry.parse({
      slug: '002', id: 'pet-002', displayName: 'Numeric Pet', description: null, kind: null, vibes: [], tags: [],
      author: null, authorAvatarUrl: null, license: null, spriteVersion: 2, spritesheetUrl: 'https://assets.petdex.dev/pets/002/sprite.webp',
      petJsonUrl: null, zipUrl: null, pageUrl: 'https://petdex.dev/pets/002', dominantColor: null, dexNumber: null,
      installCount: null, likeCount: null, approvedAt: null
    })
    const grid = { ...codexManifest.codex, columns: 6, rows: 1, spriteVersion: entry.spriteVersion }
    const preview = vi.spyOn(petLibrary, 'useCommunityPreview').mockReturnValue({
      asset: { slug: entry.slug, spritesheet: 'blob:thumb', grid }, loading: false, error: false
    })
    const sprite = vi.spyOn(codexSprite, 'CodexPetSprite')
    const html = renderToStaticMarkup(createElement(CommunityPetThumb, { entry }))
    expect(html).toContain('data-codex-state="idle"')
    expect(preview).toHaveBeenCalledExactlyOnceWith(entry.slug, entry.spritesheetUrl, entry.spriteVersion, true, false, true)
    expect(sprite.mock.calls[0]?.[0]).toMatchObject({ pose: 'idle', grid, walking: false, reduced, paused: false })
  })

  it('renders PetDetailModal without fabricating missing license metadata', () => {
    const html = renderToStaticMarkup(
      createElement(PetDetailModal, {
        target: {
          kind: 'community',
          entry: {
            slug: 'sakiko-pixel-pet',
            id: 'sakiko-pixel-pet',
            displayName: 'Sakiko Togawa',
            description: 'Nine animations and sixteen look directions.',
            kind: 'creature',
            vibes: ['calm'],
            tags: ['pixel'],
            author: 'ppepperkok-hue',
            authorAvatarUrl: null,
            license: null,
            spriteVersion: 2,
            spritesheetUrl: 'https://assets.petdex.dev/pets/sakiko-pixel-pet-a822963c7d6f/sprite.webp',
            petJsonUrl: 'https://assets.petdex.dev/pets/sakiko-pixel-pet-a822963c7d6f/petjson.json',
            zipUrl: 'https://assets.petdex.dev/pets/sakiko-pixel-pet-a822963c7d6f/zip.zip',
            pageUrl: 'https://petdex.dev/pets/sakiko-pixel-pet',
            dominantColor: null,
            dexNumber: 1,
            installCount: 100,
            likeCount: 10,
            approvedAt: null
          }
        },
        selectedId: 'clay',
        installedEntry: undefined,
        download: undefined,
        busy: false,
        error: null,
        onClose: () => {},
        onUse: () => {},
        onInstall: () => {},
        onCancelDownload: () => {}
      })
    )
    expect(html).toContain('Sakiko Togawa')
    expect(html).toContain('Codex V2')
    expect(html).toContain('ppepperkok-hue')
    expect(html).toContain('未声明')
  })

  it('never mistakes a community pet whose slug is clay for the built-in pet', () => {
    const html = renderToStaticMarkup(
      createElement(PetDetailModal, {
        target: {
          kind: 'community',
          entry: {
            slug: 'clay',
            id: 'clay',
            displayName: 'Community Clay',
            description: 'Community mascot named clay',
            kind: 'character',
            vibes: [],
            tags: [],
            author: 'someone',
            authorAvatarUrl: null,
            license: null,
            spriteVersion: 1,
            spritesheetUrl: 'https://assets.petdex.dev/pets/clay/sprite.webp',
            petJsonUrl: null,
            zipUrl: null,
            pageUrl: 'https://petdex.dev/pets/clay',
            dominantColor: null,
            dexNumber: null,
            installCount: null,
            likeCount: null,
            approvedAt: null
          }
        },
        selectedId: 'clay',
        installedEntry: undefined,
        download: undefined,
        busy: false,
        error: null,
        onClose: () => {},
        onUse: () => {},
        onInstall: () => {},
        onCancelDownload: () => {}
      })
    )
    expect(html).toContain('安装并使用')
    expect(html).not.toContain('使用中')
  })

  it('does not show a broken install action or loading state when an installed local pet is removed', () => {
    const localPet = PetMetadata.parse({
      id: 'local-cat',
      version: '1.0.0',
      name: { zh: '本地小猫', en: 'Local Cat' },
      description: { zh: '本地导入的宠物', en: 'Locally imported pet' },
      format: 'codex',
      source: 'local',
      spriteVersion: 1
    })
    const html = renderToStaticMarkup(
      createElement(PetDetailModal, {
        target: { kind: 'installed', entry: localPet },
        selectedId: 'clay',
        installedEntry: undefined,
        download: undefined,
        busy: false,
        error: null,
        onClose: () => {},
        onUse: () => {},
        onInstall: () => {},
        onCancelDownload: () => {},
        onRemove: () => {}
      })
    )
    expect(html).not.toContain('安装并使用')
    expect(html).not.toContain('正在加载社区预览')
    expect(html).not.toContain('移除')
  })

  it('falls back to catalog preview art when an installed official pet loses its installed record', () => {
    const preview = 'data:image/png;base64,iVBORw0KGgo='
    const officialCatalog = PetCatalogEntry.parse({
      id: 'pixel-fox',
      version: '1.0.0',
      name: { zh: '像素狐狸', en: 'Pixel Fox' },
      description: { zh: '官方宠物', en: 'Official pet' },
      url: 'https://example.com/pixel-fox.zip',
      sha256: 'b'.repeat(64),
      size: 4096,
      preview
    })
    const officialInstalled = PetMetadata.parse({
      id: 'pixel-fox',
      version: '1.0.0',
      name: { zh: '像素狐狸', en: 'Pixel Fox' },
      description: { zh: '官方宠物', en: 'Official pet' },
      format: 'antumi',
      source: 'official'
    })
    const html = renderToStaticMarkup(
      createElement(PetDetailModal, {
        target: { kind: 'installed', entry: officialInstalled, catalog: officialCatalog },
        selectedId: 'clay',
        installedEntry: undefined,
        download: undefined,
        busy: false,
        error: null,
        onClose: () => {},
        onUse: () => {},
        onInstall: () => {},
        onCancelDownload: () => {}
      })
    )
    expect(html).toContain(`src="${preview}"`)
    expect(html).not.toContain('安装并使用')
    expect(html).not.toContain('正在加载社区预览')
  })

  it('closes installed pet modals after removing that pet while keeping catalog and community modals open', () => {
    const installedPet = PetMetadata.parse({
      id: 'local-cat',
      version: '1.0.0',
      name: { zh: '本地小猫', en: 'Local Cat' },
      description: { zh: '本地宠物', en: 'Local pet' },
      format: 'codex',
      source: 'local',
      spriteVersion: 1
    })
    const catalogPet = PetCatalogEntry.parse({
      id: 'pixel-fox',
      version: '1.0.0',
      name: { zh: '像素狐狸', en: 'Pixel Fox' },
      description: { zh: '官方宠物', en: 'Official pet' },
      url: 'https://example.com/pixel-fox.zip',
      sha256: 'b'.repeat(64),
      size: 4096,
      preview: 'data:image/png;base64,iVBORw0KGgo='
    })
    const communityPet = PetCommunityEntry.parse({
      slug: 'sakiko', id: 'sakiko', displayName: 'Sakiko', description: null, kind: null, vibes: [], tags: [],
      author: null, authorAvatarUrl: null, license: null, spriteVersion: 2, spritesheetUrl: 'https://assets.petdex.dev/pets/sakiko/sprite.webp',
      petJsonUrl: null, zipUrl: null, pageUrl: 'https://petdex.dev/pets/sakiko', dominantColor: null, dexNumber: null,
      installCount: null, likeCount: null, approvedAt: null
    })

    expect(nextPreviewAfterRemove({ kind: 'installed', entry: installedPet }, 'local-cat')).toBeNull()
    expect(nextPreviewAfterRemove({ kind: 'installed', entry: installedPet }, 'other-pet')).toEqual({ kind: 'installed', entry: installedPet })
    expect(nextPreviewAfterRemove({ kind: 'catalog', entry: catalogPet }, 'pixel-fox')).toEqual({ kind: 'catalog', entry: catalogPet })
    expect(nextPreviewAfterRemove({ kind: 'community', entry: communityPet }, 'sakiko')).toEqual({ kind: 'community', entry: communityPet })
  })

  it('ignores IME composition Enter and submits changed community search queries without stale reloads', () => {
    expect(shouldSubmitCommunitySearch({ key: 'Enter', isComposing: false, keyCode: 13 })).toBe(true)
    expect(shouldSubmitCommunitySearch({ key: 'Enter', isComposing: true, keyCode: 13 })).toBe(false)
    expect(shouldSubmitCommunitySearch({ key: 'Enter', isComposing: false, keyCode: 229 })).toBe(false)
    expect(shouldSubmitCommunitySearch({ key: 'a', isComposing: false, keyCode: 65 })).toBe(false)

    expect(planCommunitySearchSubmit('  cat  ', '')).toEqual({ nextQuery: 'cat', reloadImmediately: false })
    expect(planCommunitySearchSubmit('  cat  ', 'dog')).toEqual({ nextQuery: 'cat', reloadImmediately: false })
    expect(planCommunitySearchSubmit('  cat  ', 'cat')).toEqual({ nextQuery: 'cat', reloadImmediately: true })
    expect(planCommunitySearchSubmit('   ', 'cat')).toEqual({ nextQuery: '', reloadImmediately: false })
    expect(planCommunitySearchSubmit('   ', '')).toEqual({ nextQuery: '', reloadImmediately: true })
  })
})
