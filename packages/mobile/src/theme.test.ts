import { describe, expect, it, vi } from 'vitest'
import { PALETTE_NAMES, appearanceOf, paletteOf } from './appearance-choice'
import { PALETTES, type Theme } from './theme'

vi.mock('react-native', () => ({ Platform: { OS: 'android' }, Appearance: { setColorScheme: vi.fn(), getColorScheme: () => 'light' }, useColorScheme: () => 'light' }))

const SCHEMES = ['light', 'dark'] as const

function luminance(hex: string): number {
  const linear = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

const tokens = Object.keys(PALETTES.terracotta.light).sort()

describe.each(PALETTE_NAMES.flatMap((name) => SCHEMES.map((scheme) => [name, scheme] as const)))('%s %s', (name, scheme) => {
  const theme: Theme = PALETTES[name][scheme]

  it('has every token', () => {
    expect(Object.keys(theme).sort()).toEqual(tokens)
    for (const [token, value] of Object.entries(theme)) {
      if (token === 'projectColors') continue
      expect(value, token).toMatch(/^(#[0-9A-F]{6}|rgba\(\d+, \d+, \d+, [\d.]+\))$/)
    }
  })

  it('puts the accent on what is primary or selected', () => {
    expect(theme.primary).toBe(theme.accent)
    expect(theme.primaryText).toBe(theme.accentText)
    expect(theme.selected).toBe(theme.accent)
  })

  it('keeps text legible on the accent and on the page', () => {
    expect(contrast(theme.accentText, theme.accent)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(theme.text, theme.bg)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(theme.text, theme.surface)).toBeGreaterThanOrEqual(4.5)
  })
})

it('keeps the redesign look in terracotta, the default', () => {
  expect(paletteOf(undefined)).toBe('terracotta')
  expect(PALETTES.terracotta.light).toMatchObject({ bg: '#F5F5F5', surface: '#FFFFFF', text: '#0A0A0A', accent: '#C2542D', inverse: '#171717', running: '#2563EB' })
  expect(PALETTES.terracotta.dark).toMatchObject({ bg: '#0A0A0A', surface: '#171717', text: '#FAFAFA', accent: '#E0754C', inverse: '#FAFAFA', running: '#60A5FA' })
})

it('falls back for a stored palette or appearance it does not know', () => {
  expect(paletteOf('graphite')).toBe('terracotta')
  expect(paletteOf(3)).toBe('terracotta')
  expect(paletteOf('nord')).toBe('nord')
  expect(appearanceOf('sepia')).toBe('system')
  expect(appearanceOf(null)).toBe('system')
  expect(appearanceOf('dark')).toBe('dark')
})
