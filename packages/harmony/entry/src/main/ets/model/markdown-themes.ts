// The Markdown themes replies are drawn in, as the desktop offers them (its markdown-themes.ts):
// each changes only colours and decoration, never the font or spacing (the reading settings own
// those). Default draws as the palette does; the others bring their own accent, and the three
// bright ones a second colour for subheadings, quotes and inline code.

import { parseJson, recordOrNull, recordsOf, textOf, textOrNull } from '../link/json'
import type { JsonRecord } from '../link/json'

export const MARKDOWN_THEMES: string[] = ['default', 'newsprint', 'quiet', 'sunset', 'ocean', 'neon']

// A theme of the user's, as the desktop's library keeps them (its markdown-theme-packs.ts): a name,
// a built-in theme it starts from, and its own accent and second colour where it sets them. Picked
// as 'user:<id>'. The desktop's custom CSS has no place here: the phone draws replies natively.
export interface MarkdownThemePack {
  id: string
  name: string
  description: string
  author: string
  base: string
  // '#RRGGBB' for light and dark, or '' where the base theme's are kept.
  primaryLight: string
  primaryDark: string
  secondaryLight: string
  secondaryDark: string
}

export const MAX_THEME_PACKS = 24

const COLOUR = /^#[0-9a-fA-F]{6}$/

function colourOf(value: string | null): string {
  return value !== null && COLOUR.test(value) ? value.toUpperCase() : ''
}

function packOf(raw: JsonRecord): MarkdownThemePack | null {
  const id = textOrNull(raw['id'])
  const name = textOf(raw['name'], '').trim().slice(0, 80)
  if (id === null || !/^[0-9a-f-]{36}$/.test(id) || name.length === 0) return null
  const base = textOf(raw['base'], 'default')
  const primary = recordOrNull(raw['primary'])
  const secondary = recordOrNull(raw['secondary'])
  return {
    id: id, name: name, description: textOf(raw['description'], '').slice(0, 240), author: textOf(raw['author'], '').slice(0, 80),
    base: MARKDOWN_THEMES.indexOf(base) >= 0 ? base : 'default',
    primaryLight: primary !== null ? colourOf(textOrNull(primary['light'])) : '',
    primaryDark: primary !== null ? colourOf(textOrNull(primary['dark'])) : '',
    secondaryLight: secondary !== null ? colourOf(textOrNull(secondary['light'])) : '',
    secondaryDark: secondary !== null ? colourOf(textOrNull(secondary['dark'])) : ''
  }
}

// The saved library; what cannot be read is skipped, not the rest, as on the desktop.
export function markdownPacksOf(saved: string | null): MarkdownThemePack[] {
  const out: MarkdownThemePack[] = []
  if (saved === null) return out
  for (const raw of recordsOf(parseJson(saved))) {
    const pack = packOf(raw)
    if (pack !== null && out.length < MAX_THEME_PACKS && !out.some((each: MarkdownThemePack) => each.id === pack.id)) out.push(pack)
  }
  return out
}

interface ColourPair {
  light: string
  dark: string
}

interface SavedPack {
  id: string
  name: string
  description: string
  author: string
  base: string
  primary?: ColourPair
  secondary?: ColourPair
}

// Saved as the desktop's theme files write a pack, so one can be carried across by hand.
export function markdownPacksJson(packs: MarkdownThemePack[]): string {
  return JSON.stringify(packs.map((pack: MarkdownThemePack): SavedPack => {
    const saved: SavedPack = { id: pack.id, name: pack.name, description: pack.description, author: pack.author, base: pack.base }
    if (pack.primaryLight.length > 0 && pack.primaryDark.length > 0) saved.primary = { light: pack.primaryLight, dark: pack.primaryDark }
    if (pack.secondaryLight.length > 0 && pack.secondaryDark.length > 0) saved.secondary = { light: pack.secondaryLight, dark: pack.secondaryDark }
    return saved
  }))
}

// A built-in theme's name, or 'user:<id>' of one in the library; anything else is the default.
export function markdownThemeOf(saved: string | null, packs: MarkdownThemePack[] = []): string {
  if (saved === null) return 'default'
  if (MARKDOWN_THEMES.indexOf(saved) >= 0) return saved
  if (saved.startsWith('user:') && packs.some((pack: MarkdownThemePack) => `user:${pack.id}` === saved)) return saved
  return 'default'
}

// The built-in theme a pick draws as, and the pack when it is one of the user's.
export function resolveMarkdownTheme(picked: string, packs: MarkdownThemePack[]): MarkdownThemePack | null {
  for (const pack of packs) {
    if (`user:${pack.id}` === picked) return pack
  }
  return null
}

export function markdownBaseOf(picked: string, packs: MarkdownThemePack[]): string {
  const pack = resolveMarkdownTheme(picked, packs)
  return pack !== null ? pack.base : (MARKDOWN_THEMES.indexOf(picked) >= 0 ? picked : 'default')
}

// A theme's colours for one mode, '' where the theme keeps the palette's.
export interface MarkdownColors {
  accent: string
  secondary: string
  // The text on a heading drawn on the accent (sunset's first heading).
  onAccent: string
}

// A pick's colours: its base theme's, with a pack's own accent and second colour over them.
export function pickedMarkdownColors(picked: string, packs: MarkdownThemePack[], dark: boolean): MarkdownColors {
  const pack = resolveMarkdownTheme(picked, packs)
  const base = markdownColors(pack !== null ? pack.base : picked, dark)
  if (pack === null) return base
  const own = (light: string, darkColor: string): string => {
    const value = dark ? darkColor : light
    return value.length > 0 ? `#FF${value.slice(1).toUpperCase()}` : ''
  }
  const accent = own(pack.primaryLight, pack.primaryDark)
  const secondary = own(pack.secondaryLight, pack.secondaryDark)
  return {
    accent: accent.length > 0 ? accent : base.accent,
    secondary: secondary.length > 0 ? secondary : base.secondary,
    onAccent: base.onAccent
  }
}

export function markdownColors(theme: string, dark: boolean): MarkdownColors {
  const pick = (light: string, darkColor: string): string => dark ? darkColor : light
  if (theme === 'newsprint') return { accent: pick('#FF8B4B31', '#FFE2A17E'), secondary: '', onAccent: '' }
  if (theme === 'quiet') return { accent: pick('#FF6850A1', '#FFB8A0E6'), secondary: '', onAccent: '' }
  if (theme === 'sunset') return { accent: pick('#FFB5362D', '#FFFF9275'), secondary: pick('#FF923951', '#FFFFD174'), onAccent: pick('#FFFFF4E8', '#FF291827') }
  if (theme === 'ocean') return { accent: pick('#FF006A80', '#FF4DE0D3'), secondary: pick('#FF9C4C13', '#FFFFC578'), onAccent: '' }
  if (theme === 'neon') return { accent: pick('#FFA32180', '#FFFF81D5'), secondary: pick('#FF4C42C9', '#FF65EDE0'), onAccent: '' }
  return { accent: '', secondary: '', onAccent: '' }
}

// The bright themes colour headings, bold text, list markers and table headers, and set quotes and
// code on a tint of the accent; the quieter ones only change the accent and a detail or two.
export function brightMarkdownTheme(theme: string): boolean {
  return theme === 'sunset' || theme === 'ocean' || theme === 'neon'
}

// The sample the settings preview draws, the desktop's own.
export const MARKDOWN_SAMPLE = `# 让文字安静下来

Good design makes room for words. 好的排版，让阅读自然发生。

## 留白，也是一种表达

一段文字，一点呼吸的空间。用 **清晰的层次** 组织想法，把 *重要的细节* 留给读者。

> 写下值得记住的事，让想法慢慢生长。

### 从一个小想法开始

- 记录灵感与笔记
- 用 \`Markdown\` 整理思路

| 细节 | 感受 |
| --- | --- |
| 字体与行距 | 从容易读 |
| 标题与留白 | 层次分明 |`
