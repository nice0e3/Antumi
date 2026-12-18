import { describe, expect, it } from 'vitest'
import { TRANSLATE_LANGUAGES as DESKTOP_LANGUAGES, LANGUAGE_NAMES } from '@antumi/protocol'
import { TRANSLATE_LANGUAGES, languageName, needsTranslation, translateLanguageOf } from '../entry/src/main/ets/model/translation'
import { PALETTES, THEME_MODES, paletteColors, paletteOf, themeModeOf } from '../entry/src/main/ets/model/palettes'
import { BACKDROPS, DEFAULT_BACKDROP, backdropPainting, backdropSettingsJson, backdropSettingsOf, surfaceShares, withAlpha } from '../entry/src/main/ets/model/backdrops'
import { MARKDOWN_SAMPLE, MARKDOWN_THEMES, MAX_THEME_PACKS, brightMarkdownTheme, markdownBaseOf, markdownColors, markdownPacksJson, markdownPacksOf, markdownThemeOf,
  pickedMarkdownColors, type MarkdownThemePack } from '../entry/src/main/ets/model/markdown-themes'
import { Session, type SessionStore } from '../entry/src/main/ets/session/session'
import { HELLO, nodeSocket, random } from './fixture'
import { parseMarkdown } from '../entry/src/main/ets/model/markdown'

// The phone's translating and colours, against the desktop's: the same languages, the same rule for
// what counts as foreign, the same palettes.
describe('the HarmonyOS app\'s translating', () => {
  it('offers the languages the desktop does, by the same names', () => {
    expect(TRANSLATE_LANGUAGES).toEqual([...DESKTOP_LANGUAGES])
    for (const tag of DESKTOP_LANGUAGES) expect(languageName(tag)).toBe(LANGUAGE_NAMES[tag])
    expect(translateLanguageOf('fr')).toBe('zh-CN')
    expect(translateLanguageOf(null)).toBe('zh-CN')
  })

  it('tells a reply in another language as the desktop does', () => {
    const english = 'The login button does not respond on mobile. I will check the handler and the CSS that covers it.'
    const chinese = '登录按钮在手机上点不动。我去看一下点击处理和挡住它的样式。'
    expect(needsTranslation(english, 'zh-CN')).toBe(true)
    expect(needsTranslation(chinese, 'zh-CN')).toBe(false)
    expect(needsTranslation('把 `num_turns` 为 0 的回合隐藏掉，见 packages/core/src/agents/claude/claude-stream.ts 和 https://example.com/a/b', 'zh-CN')).toBe(false)
    expect(needsTranslation('このボタンはスマートフォンで押せません。原因を調べます。', 'zh-CN')).toBe(true)
    expect(needsTranslation(chinese, 'en')).toBe(true)
    expect(needsTranslation(english, 'en')).toBe(false)
    expect(needsTranslation(chinese, 'ja')).toBe(true)
    expect(needsTranslation('로그인 버튼이 모바일에서 눌리지 않습니다. 원인을 확인하겠습니다.', 'ko')).toBe(false)
    // Too little prose, or only code: nothing to translate.
    expect(needsTranslation('Done.', 'zh-CN')).toBe(false)
    expect(needsTranslation('```ts\nconst answer = computeTheAnswer(input, options, more, things)\n```', 'zh-CN')).toBe(false)
  })
})

describe('the HarmonyOS app\'s palettes', () => {
  it('has the desktop\'s palettes, each a full light and dark set', () => {
    expect(PALETTES).toEqual(['terracotta', 'indigo', 'nord', 'paper', 'catppuccin'])
    expect(THEME_MODES).toEqual(['light', 'dark', 'system'])
    const names = Object.keys(paletteColors('terracotta', false)).sort()
    for (const palette of PALETTES) {
      for (const dark of [false, true]) {
        const colors = paletteColors(palette, dark)
        expect(Object.keys(colors).sort()).toEqual(names)
        for (const value of Object.values(colors)) expect(value).toMatch(/^#[0-9A-F]{8}$/)
      }
    }
  })

  it('takes the desktop\'s accent and canvas for each palette, and keeps the app\'s own look by default', () => {
    expect(paletteColors('nord', false).accent).toBe('#FF5E81AC')
    expect(paletteColors('nord', true).bg).toBe('#FF2E3440')
    expect(paletteColors('catppuccin', true).accent).toBe('#FFCBA6F7')
    expect(paletteColors('terracotta', false)).toMatchObject({ bg: '#FFF5F5F5', accent: '#FFC2542D' })
    expect(paletteColors('terracotta', true)).toMatchObject({ bg: '#FF0A0A0A', accent: '#FFE0754C' })
    expect(paletteOf('neon')).toBe('terracotta')
    expect(themeModeOf('dim')).toBe('system')
  })
})

// The Android app's theme.ts states the same palettes; these are its values, so one palette looks
// the same on both phones.
describe('the HarmonyOS app\'s palettes, as the Android app has them', () => {
  it('has terracotta\'s neutral redesign and the readable text on the other accents', () => {
    expect(paletteColors('terracotta', false)).toMatchObject({ surface: '#FFFFFFFF', raised: '#FFF0F0F0', text: '#FF0A0A0A', textMuted: '#FF525252', text3: '#FF8A8A8A',
      waiting: '#FFD97706', running: '#FF2563EB', success: '#FF059669', danger: '#FFDC2626', border: '#14000000', borderStrong: '#24000000' })
    expect(paletteColors('terracotta', true)).toMatchObject({ surface: '#FF171717', raised: '#FF262626', text: '#FFFAFAFA', waiting: '#FFF59E0B', running: '#FF60A5FA' })
    expect(paletteColors('indigo', true).accentText).toBe('#FF08090A')
    expect(paletteColors('nord', false).accentText).toBe('#FF0F1218')
    expect(paletteColors('paper', false).accentText).toBe('#FF000000')
    expect(paletteColors('catppuccin', true).borderStrong).toBe('#FF45475A')
  })

  it('derives the roles the redesign added as Android does', () => {
    for (const palette of PALETTES) {
      for (const dark of [false, true]) {
        const colors = paletteColors(palette, dark)
        expect(colors.primary).toBe(colors.accent)
        expect(colors.selected).toBe(colors.accent)
        expect(colors.primaryText).toBe(colors.accentText)
        expect(colors.onStatus).toBe(dark ? colors.bg : '#FFFFFFFF')
        expect(colors.press).toBe(`#${dark ? '12' : '0D'}${colors.text.slice(3)}`)
        expect(colors.successSoft).toBe(`#${dark ? '29' : '1F'}${colors.success.slice(3)}`)
      }
    }
    // Terracotta's toast is its own near-black (light) and white (dark); the others' is their text.
    expect(paletteColors('terracotta', false)).toMatchObject({ inverse: '#FF171717', inverseText: '#FFFFFFFF' })
    expect(paletteColors('terracotta', true)).toMatchObject({ inverse: '#FFFAFAFA', inverseText: '#FF0A0A0A' })
    expect(paletteColors('nord', true)).toMatchObject({ inverse: '#FFECEFF4', inverseText: '#FF3B4252' })
  })
})

describe('the HarmonyOS app\'s backgrounds', () => {
  it('has the desktop\'s gradients, each painted for light and dark', () => {
    expect(BACKDROPS).toEqual(['sea-glass', 'funky-fresh', 'aurora', 'sunset', 'nebula', 'forest'])
    for (const preset of BACKDROPS) {
      for (const dark of [false, true]) {
        const painting = backdropPainting(preset, dark)
        expect(painting.base).toHaveLength(3)
        for (const color of [...painting.base, ...painting.spots.map((spot) => spot.color)]) expect(color).toMatch(/^#[0-9A-F]{8}$/)
      }
    }
    // The desktop's aurora: sky-blue, violet and green spots over a pale (or deep) wash.
    expect(backdropPainting('aurora', false).base).toEqual(['#FFE0F2FE', '#FFEDE9FE', '#FFECFDF5'])
    expect(backdropPainting('aurora', true).spots.map((spot) => spot.color)).toEqual(['#AD38BDF8', '#ADA855F7', '#8510B981'])
  })

  it('keeps settings within the desktop\'s ranges, and starts off', () => {
    expect(backdropSettingsOf(null)).toEqual(DEFAULT_BACKDROP)
    expect(DEFAULT_BACKDROP).toMatchObject({ mode: 'none', preset: 'aurora', opacity: 65, blur: 0, surfaceOpacity: 68, fit: 'cover' })
    const saved = backdropSettingsJson({ mode: 'image', preset: 'forest', opacity: 300, blur: -4, surfaceOpacity: 12, fit: 'contain' })
    expect(backdropSettingsOf(saved)).toEqual({ mode: 'image', preset: 'forest', opacity: 100, blur: 0, surfaceOpacity: 30, fit: 'contain' })
    expect(backdropSettingsOf('{"mode":"video","preset":"lava"}')).toMatchObject({ mode: 'none', preset: 'aurora' })
    expect(backdropSettingsOf('not json')).toEqual(DEFAULT_BACKDROP)
  })

  it('keeps cards readable over a background at any setting, the page letting most through', () => {
    for (const level of [30, 68, 95]) {
      const shares = surfaceShares(level)
      expect(shares.surface).toBeGreaterThan(0.6)
      expect(shares.raised).toBeGreaterThanOrEqual(shares.surface)
      expect(shares.page).toBeLessThan(shares.surface)
    }
    expect(withAlpha('#FFC2542D', 0.5)).toBe('#80C2542D')
    expect(withAlpha('#1AC2542D', 1)).toBe('#1AC2542D')
  })
})

describe('the HarmonyOS app\'s Markdown themes', () => {
  it('has the desktop\'s themes and their colours for light and dark', () => {
    expect(MARKDOWN_THEMES).toEqual(['default', 'newsprint', 'quiet', 'sunset', 'ocean', 'neon'])
    expect(markdownColors('default', false)).toEqual({ accent: '', secondary: '', onAccent: '' })
    expect(markdownColors('sunset', false)).toEqual({ accent: '#FFB5362D', secondary: '#FF923951', onAccent: '#FFFFF4E8' })
    expect(markdownColors('ocean', true)).toMatchObject({ accent: '#FF4DE0D3', secondary: '#FFFFC578' })
    expect(markdownColors('neon', true).accent).toBe('#FFFF81D5')
    expect(MARKDOWN_THEMES.filter(brightMarkdownTheme)).toEqual(['sunset', 'ocean', 'neon'])
    expect(markdownThemeOf('vapor')).toBe('default')
  })

  it('previews with the desktop\'s sample, which has every part a theme changes', () => {
    const kinds = parseMarkdown(MARKDOWN_SAMPLE).map((block) => block.kind)
    for (const kind of ['heading', 'paragraph', 'quote', 'list', 'table']) expect(kinds).toContain(kind)
    expect(parseMarkdown(MARKDOWN_SAMPLE).filter((block) => block.kind === 'heading').map((block) => block.level)).toEqual([1, 2, 3])
  })
})

const PACK: MarkdownThemePack = {
  id: '0b8f6c2e-3a14-4d5b-9e7f-1c2d3e4f5a6b', name: '我的落日', description: '更红一点', author: 'me', base: 'sunset',
  primaryLight: '#C0392B', primaryDark: '#FF7F6E', secondaryLight: '', secondaryDark: ''
}

class Store implements SessionStore {
  readonly files = new Map<string, string>()
  readSecret(): string | null { return null }
  writeSecret(): void {}
  read(name: string): string | null { return this.files.get(name) ?? null }
  write(name: string, value: string): void { this.files.set(name, value) }
  readFile(): string | null { return null }
  writeFile(): void {}
  deleteFile(): void {}
}

describe('the HarmonyOS app\'s own Markdown themes', () => {
  it('keeps a library as the desktop writes one, skipping what it cannot read', () => {
    const saved = markdownPacksJson([PACK])
    // The desktop's shape: colours as { light, dark } pairs, only where the theme sets them.
    expect(JSON.parse(saved)).toEqual([{ id: PACK.id, name: '我的落日', description: '更红一点', author: 'me', base: 'sunset', primary: { light: '#C0392B', dark: '#FF7F6E' } }])
    expect(markdownPacksOf(saved)).toEqual([{ ...PACK, primaryLight: '#C0392B', primaryDark: '#FF7F6E' }])
    const damaged = JSON.stringify([{ id: 'nope', name: 'x' }, { id: PACK.id, name: '' }, JSON.parse(saved)[0], JSON.parse(saved)[0]])
    expect(markdownPacksOf(damaged).map((pack) => pack.name)).toEqual(['我的落日'])
    expect(markdownPacksOf('not json')).toEqual([])
  })

  it('draws a theme of the user\'s as its base, with its own colours over the base\'s', () => {
    const packs = [PACK]
    expect(markdownThemeOf(`user:${PACK.id}`, packs)).toBe(`user:${PACK.id}`)
    expect(markdownThemeOf('user:0b8f6c2e-0000-4d5b-9e7f-1c2d3e4f5a6b', packs)).toBe('default')
    expect(markdownBaseOf(`user:${PACK.id}`, packs)).toBe('sunset')
    // Its own accent; the second colour and the heading band's text stay the base's.
    expect(pickedMarkdownColors(`user:${PACK.id}`, packs, false)).toEqual({ accent: '#FFC0392B', secondary: markdownColors('sunset', false).secondary, onAccent: markdownColors('sunset', false).onAccent })
    expect(pickedMarkdownColors(`user:${PACK.id}`, packs, true).accent).toBe('#FFFF7F6E')
    expect(pickedMarkdownColors('ocean', packs, true)).toEqual(markdownColors('ocean', true))
  })

  it('saves, picks and removes themes, falling back to the default when the one in use goes', () => {
    const store = new Store()
    const phone = new Session({ socket: nodeSocket, random, store, hello: HELLO, now: () => Date.now() })
    phone.boot()
    expect(phone.saveMarkdownPack(PACK)).toBe(true)
    expect(phone.markdownTheme).toBe(`user:${PACK.id}`)
    expect(markdownPacksOf(store.files.get('markdown-packs') ?? null)).toHaveLength(1)
    // Saved again under its id: edited in place, not added.
    expect(phone.saveMarkdownPack({ ...PACK, name: '改了名' })).toBe(true)
    expect(phone.markdownPacks.map((pack) => pack.name)).toEqual(['改了名'])
    // A new start reads the same.
    const again = new Session({ socket: nodeSocket, random, store, hello: HELLO, now: () => Date.now() })
    again.boot()
    expect(again.markdownTheme).toBe(`user:${PACK.id}`)
    again.close()
    phone.removeMarkdownPack(PACK.id)
    expect(phone.markdownPacks).toEqual([])
    expect(phone.markdownTheme).toBe('default')
    // The library holds 24.
    for (let index = 0; index < MAX_THEME_PACKS; index++) {
      expect(phone.saveMarkdownPack({ ...PACK, id: `0b8f6c2e-3a14-4d5b-9e7f-${String(index).padStart(12, '0')}` })).toBe(true)
    }
    expect(phone.saveMarkdownPack({ ...PACK, id: '0b8f6c2e-3a14-4d5b-9e7f-999999999999' })).toBe(false)
    phone.close()
  })

  it('counts each group\'s settings that differ from the default, and resets a group alone', () => {
    const phone = new Session({ socket: nodeSocket, random, store: new Store(), hello: HELLO, now: () => Date.now() })
    phone.boot()
    expect([phone.customizedCount('colors'), phone.customizedCount('backdrop'), phone.customizedCount('markdown')]).toEqual([0, 0, 0])
    phone.setPalette('nord')
    phone.setThemeMode('dark')
    phone.setBackdrop({ ...DEFAULT_BACKDROP, mode: 'preset', preset: 'forest', blur: 6 })
    phone.saveMarkdownPack(PACK)
    expect([phone.customizedCount('colors'), phone.customizedCount('backdrop'), phone.customizedCount('markdown')]).toEqual([2, 3, 1])
    phone.resetGroup('backdrop')
    expect(phone.backdrop).toEqual(DEFAULT_BACKDROP)
    expect([phone.customizedCount('colors'), phone.customizedCount('markdown')]).toEqual([2, 1])
    phone.resetGroup('markdown')
    // The theme is no longer in use, but stays in the library.
    expect(phone.markdownTheme).toBe('default')
    expect(phone.markdownPacks).toHaveLength(1)
    phone.resetGroup('colors')
    expect([phone.palette, phone.themeMode]).toEqual(['terracotta', 'system'])
    phone.close()
  })
})
