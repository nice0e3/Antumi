import { Appearance, Platform, useColorScheme } from 'react-native'
import { create } from 'zustand'
import type { ProjectColor } from '@antumi/protocol'
import { DEFAULT_PALETTE, type AppearanceChoice, type PaletteName } from './appearance-choice'

// The phone's own look, in the palettes the desktop and HarmonyOS apps offer (赤陶 is the
// default): surfaces, text and an accent per palette, colour for state, and the accent for what is
// selected or primary as well as for sending and links.

export type Scheme = 'light' | 'dark'

// The same in every palette: what projects are told apart by.
const PROJECT_COLORS: Record<Scheme, Record<ProjectColor, string>> = {
  light: { blue: '#2878D4', green: '#208654', teal: '#168C7A', yellow: '#A97B05', orange: '#C46A10', red: '#D43E3B', pink: '#C13994', purple: '#8650D7' },
  dark: { blue: '#4098F7', green: '#38C984', teal: '#2CBBA5', yellow: '#EFBD28', orange: '#F58E1C', red: '#F2504B', pink: '#DB4FB0', purple: '#985BF5' }
}

// Terracotta is the redesign's own neutral look, written out in full.
const terracottaLight = {
  bg: '#F5F5F5',
  surface: '#FFFFFF',
  raised: '#F0F0F0',
  sunken: '#E5E5E5',
  composer: '#FFFFFF',
  press: 'rgba(0, 0, 0, 0.05)',
  border: 'rgba(0, 0, 0, 0.08)',
  borderStrong: 'rgba(0, 0, 0, 0.14)',
  text: '#0A0A0A',
  textMuted: '#525252',
  text3: '#8A8A8A',
  // Filled main actions, selected chips and switches.
  primary: '#C2542D',
  primaryText: '#FFFFFF',
  // A selected tab, check mark or picked option.
  selected: '#C2542D',
  // A toast: neutral in every palette, so a notice never reads as a button.
  inverse: '#171717',
  inverseText: '#FFFFFF',
  accent: '#C2542D',
  accentText: '#FFFFFF',
  accentSoft: 'rgba(194, 84, 45, 0.12)',
  waiting: '#D97706',
  waitingSoft: 'rgba(217, 119, 6, 0.12)',
  running: '#2563EB',
  runningSoft: 'rgba(37, 99, 235, 0.12)',
  success: '#059669',
  successSoft: 'rgba(5, 150, 105, 0.12)',
  danger: '#DC2626',
  dangerSoft: 'rgba(220, 38, 38, 0.12)',
  // Text on a filled status colour, such as a count badge.
  onStatus: '#FFFFFF',
  userBubble: '#EFEFF1',
  codeBg: 'rgba(0, 0, 0, 0.05)',
  overlay: 'rgba(0, 0, 0, 0.35)',
  shadow: 'rgba(0, 0, 0, 0.08)',
  projectColors: PROJECT_COLORS.light
}

export type Theme = typeof terracottaLight

const terracottaDark: Theme = {
  bg: '#0A0A0A',
  surface: '#171717',
  raised: '#262626',
  sunken: '#333333',
  composer: '#1F1F1F',
  press: 'rgba(255, 255, 255, 0.07)',
  border: 'rgba(255, 255, 255, 0.08)',
  borderStrong: 'rgba(255, 255, 255, 0.14)',
  text: '#FAFAFA',
  textMuted: '#ACACAC',
  text3: '#8F8F8F',
  primary: '#E0754C',
  primaryText: '#1A0F0A',
  selected: '#E0754C',
  inverse: '#FAFAFA',
  inverseText: '#0A0A0A',
  accent: '#E0754C',
  accentText: '#1A0F0A',
  accentSoft: 'rgba(224, 117, 76, 0.16)',
  waiting: '#F59E0B',
  waitingSoft: 'rgba(245, 158, 11, 0.16)',
  running: '#60A5FA',
  runningSoft: 'rgba(96, 165, 250, 0.16)',
  success: '#34D399',
  successSoft: 'rgba(52, 211, 153, 0.16)',
  danger: '#F87171',
  dangerSoft: 'rgba(248, 113, 113, 0.16)',
  onStatus: '#0A0A0A',
  userBubble: '#232326',
  codeBg: 'rgba(255, 255, 255, 0.06)',
  overlay: 'rgba(0, 0, 0, 0.55)',
  shadow: 'rgba(0, 0, 0, 0.5)',
  projectColors: PROJECT_COLORS.dark
}

// What the other palettes give, as the HarmonyOS app carries them over from the desktop (its
// palettes.ts); the rest of a Theme is derived from these below.
type Given = Pick<Theme, 'bg' | 'surface' | 'raised' | 'sunken' | 'border' | 'borderStrong' | 'text' | 'textMuted' | 'text3' | 'accent' | 'accentText' | 'accentSoft'
  | 'waiting' | 'waitingSoft' | 'running' | 'runningSoft' | 'success' | 'danger' | 'dangerSoft' | 'userBubble' | 'codeBg'>

const GIVEN: Record<Exclude<PaletteName, 'terracotta'>, Record<Scheme, Given>> = {
  indigo: {
    light: {
      bg: '#FCFCFD', surface: '#FFFFFF', raised: '#F2F2F3', sunken: '#EAEAEA', border: '#EBEBEE', borderStrong: '#DFE1E4',
      text: '#282A30', textMuted: '#6F6E77', text3: '#9B9CA2', accent: '#5E6AD2', accentText: '#FFFFFF', accentSoft: 'rgba(94, 106, 210, 0.10)',
      waiting: '#B7791F', waitingSoft: 'rgba(183, 121, 31, 0.12)', running: '#3D7AE5', runningSoft: 'rgba(61, 122, 229, 0.10)',
      success: '#2D9D5C', danger: '#C52828', dangerSoft: 'rgba(197, 40, 40, 0.10)', userBubble: '#EFEFF1', codeBg: 'rgba(40, 42, 48, 0.06)'
    },
    dark: {
      // White on this accent is 3.8:1; the page's own near-black is 5.2:1.
      bg: '#08090A', surface: '#0F1011', raised: '#222323', sunken: '#2D2E2F', border: '#1C1E22', borderStrong: '#23252A',
      text: '#F7F8F8', textMuted: '#8A8F98', text3: '#62666D', accent: '#7170FF', accentText: '#08090A', accentSoft: 'rgba(113, 112, 255, 0.16)',
      waiting: '#D9A343', waitingSoft: 'rgba(217, 163, 67, 0.16)', running: '#4EA7FC', runningSoft: 'rgba(78, 167, 252, 0.14)',
      success: '#4CB782', danger: '#EB5757', dangerSoft: 'rgba(235, 87, 87, 0.14)', userBubble: '#202122', codeBg: 'rgba(247, 248, 248, 0.09)'
    }
  },
  nord: {
    light: {
      // Snow on this frost blue is 3.5:1; Polar Night's darkest, deepened, reads at 4.7:1.
      bg: '#ECEFF4', surface: '#F8F9FB', raised: '#ECEDF0', sunken: '#E4E5E8', border: '#D8DEE9', borderStrong: '#C9D1DE',
      text: '#2E3440', textMuted: '#4C566A', text3: '#7B88A1', accent: '#5E81AC', accentText: '#0F1218', accentSoft: 'rgba(94, 129, 172, 0.12)',
      waiting: '#B58A2A', waitingSoft: 'rgba(181, 138, 42, 0.12)', running: '#5E81AC', runningSoft: 'rgba(94, 129, 172, 0.10)',
      success: '#6F9A5A', danger: '#BF616A', dangerSoft: 'rgba(191, 97, 106, 0.10)', userBubble: '#E1E4E9', codeBg: 'rgba(46, 52, 64, 0.08)'
    },
    dark: {
      bg: '#2E3440', surface: '#3B4252', raised: '#49505F', sunken: '#525867', border: '#434C5E', borderStrong: '#4C566A',
      text: '#ECEFF4', textMuted: '#D8DEE9', text3: '#7B88A1', accent: '#88C0D0', accentText: '#2E3440', accentSoft: 'rgba(136, 192, 208, 0.16)',
      waiting: '#EBCB8B', waitingSoft: 'rgba(235, 203, 139, 0.16)', running: '#81A1C1', runningSoft: 'rgba(129, 161, 193, 0.14)',
      success: '#A3BE8C', danger: '#BF616A', dangerSoft: 'rgba(191, 97, 106, 0.14)', userBubble: '#414752', codeBg: 'rgba(216, 222, 233, 0.11)'
    }
  },
  paper: {
    light: {
      // White on this bronze is 4.4:1 and no warm dark reaches 4.5:1; black is 4.8:1.
      bg: '#F4EFE6', surface: '#FBF8F2', raised: '#EEEBE5', sunken: '#E6E3DD', border: '#E8E1D4', borderStrong: '#DDD4C3',
      text: '#2A241D', textMuted: '#6B6256', text3: '#9A9082', accent: '#A36D1C', accentText: '#000000', accentSoft: 'rgba(163, 109, 28, 0.10)',
      waiting: '#B58A2A', waitingSoft: 'rgba(181, 138, 42, 0.12)', running: '#2F6FA8', runningSoft: 'rgba(47, 111, 168, 0.10)',
      success: '#4A7F52', danger: '#B0423A', dangerSoft: 'rgba(176, 66, 58, 0.10)', userBubble: '#E8E3DA', codeBg: 'rgba(60, 45, 20, 0.07)'
    },
    dark: {
      bg: '#1A1714', surface: '#231F1A', raised: '#332F2A', sunken: '#3E3933', border: '#2F2A24', borderStrong: '#3A332B',
      text: '#EFE8DC', textMuted: '#B3A897', text3: '#7D7467', accent: '#D9A24F', accentText: '#231A0D', accentSoft: 'rgba(217, 162, 79, 0.14)',
      waiting: '#D9B55A', waitingSoft: 'rgba(217, 181, 90, 0.16)', running: '#7FB0E0', runningSoft: 'rgba(127, 176, 224, 0.14)',
      success: '#8DBB88', danger: '#E07A70', dangerSoft: 'rgba(224, 122, 112, 0.14)', userBubble: '#2F2C28', codeBg: 'rgba(239, 232, 220, 0.10)'
    }
  },
  catppuccin: {
    light: {
      bg: '#E6E9EF', surface: '#EFF1F5', raised: '#E5E7ED', sunken: '#DFE1E7', border: '#DCE0E8', borderStrong: '#CCD0DA',
      text: '#4C4F69', textMuted: '#6C6F85', text3: '#9CA0B0', accent: '#8839EF', accentText: '#EFF1F5', accentSoft: 'rgba(136, 57, 239, 0.10)',
      waiting: '#DF8E1D', waitingSoft: 'rgba(223, 142, 29, 0.12)', running: '#1E66F5', runningSoft: 'rgba(30, 102, 245, 0.10)',
      success: '#40A02B', danger: '#D20F39', dangerSoft: 'rgba(210, 15, 57, 0.10)', userBubble: '#DDE0E7', codeBg: 'rgba(76, 79, 105, 0.09)'
    },
    dark: {
      bg: '#181825', surface: '#1E1E2E', raised: '#2C2D3E', sunken: '#353648', border: '#313244', borderStrong: '#45475A',
      text: '#CDD6F4', textMuted: '#A6ADC8', text3: '#6C7086', accent: '#CBA6F7', accentText: '#1E1E2E', accentSoft: 'rgba(203, 166, 247, 0.14)',
      waiting: '#F9E2AF', waitingSoft: 'rgba(249, 226, 175, 0.16)', running: '#89B4FA', runningSoft: 'rgba(137, 180, 250, 0.14)',
      success: '#A6E3A1', danger: '#F38BA8', dangerSoft: 'rgba(243, 139, 168, 0.14)', userBubble: '#2A2B3A', codeBg: 'rgba(205, 214, 244, 0.10)'
    }
  }
}

function rgb(hex: string): { r: number; g: number; b: number } {
  return { r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) }
}

function alpha(hex: string, amount: number): string {
  const { r, g, b } = rgb(hex)
  return `rgba(${r}, ${g}, ${b}, ${amount})`
}

function mix(from: string, to: string, amount: number): string {
  const a = rgb(from)
  const b = rgb(to)
  const channel = (x: number, y: number) => Math.round(x + (y - x) * amount).toString(16).padStart(2, '0').toUpperCase()
  return `#${channel(a.r, b.r)}${channel(a.g, b.g)}${channel(a.b, b.b)}`
}

// The tokens the redesign has and the other clients lack, related to their neighbours as they are
// in terracotta: the composer a step above the surface in dark, presses and toasts in the text colour.
function derive(given: Given, scheme: Scheme): Theme {
  const dark = scheme === 'dark'
  return {
    ...given,
    composer: dark ? mix(given.surface, given.raised, 0.5) : given.surface,
    press: alpha(given.text, dark ? 0.07 : 0.05),
    primary: given.accent,
    primaryText: given.accentText,
    selected: given.accent,
    inverse: given.text,
    inverseText: given.surface,
    successSoft: alpha(given.success, dark ? 0.16 : 0.12),
    onStatus: dark ? given.bg : '#FFFFFF',
    overlay: dark ? 'rgba(0, 0, 0, 0.55)' : 'rgba(0, 0, 0, 0.35)',
    shadow: dark ? 'rgba(0, 0, 0, 0.5)' : 'rgba(0, 0, 0, 0.08)',
    projectColors: PROJECT_COLORS[scheme]
  }
}

// Built once, so useTheme hands back the same object until the palette or scheme changes.
export const PALETTES: Record<PaletteName, Record<Scheme, Theme>> = {
  terracotta: { light: terracottaLight, dark: terracottaDark },
  indigo: { light: derive(GIVEN.indigo.light, 'light'), dark: derive(GIVEN.indigo.dark, 'dark') },
  nord: { light: derive(GIVEN.nord.light, 'light'), dark: derive(GIVEN.nord.dark, 'dark') },
  paper: { light: derive(GIVEN.paper.light, 'light'), dark: derive(GIVEN.paper.dark, 'dark') },
  catppuccin: { light: derive(GIVEN.catppuccin.light, 'light'), dark: derive(GIVEN.catppuccin.dark, 'dark') }
}

// sm/md/lg/xl are the older names, kept for the screens not yet moved to the named ones.
export const radius = { control: 12, tile: 10, group: 16, floating: 24, pill: 999, sm: 8, md: 12, lg: 16, xl: 24 }
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, inset: 16 }
// Fixed bar heights, which the layout around them counts on.
export const bars = { nav: 52, tab: 56 }
export const type = {
  pageTitle: { fontSize: 24, lineHeight: 30, fontWeight: '700' },
  navTitle: { fontSize: 16, lineHeight: 22, fontWeight: '600' },
  detailTitle: { fontSize: 20, lineHeight: 26, fontWeight: '700' },
  rowTitle: { fontSize: 15, lineHeight: 20, fontWeight: '500' },
  rowSub: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
  meta: { fontSize: 12, lineHeight: 16, fontWeight: '400', fontVariant: ['tabular-nums'] },
  chatBody: { fontSize: 16, lineHeight: 24, fontWeight: '400' },
  sectionLabel: { fontSize: 12, lineHeight: 16, fontWeight: '600' },
  badge: { fontSize: 11, lineHeight: 14, fontWeight: '600', fontVariant: ['tabular-nums'] },
  tabLabel: { fontSize: 11, lineHeight: 14, fontWeight: '500' },
  // The older names, kept for the screens not yet moved to the ones above.
  largeTitle: { fontSize: 24, lineHeight: 30, fontWeight: '700' },
  title: { fontSize: 16, lineHeight: 22, fontWeight: '600' },
  body: { fontSize: 16, lineHeight: 24, fontWeight: '400' },
  secondary: { fontSize: 14, lineHeight: 20, fontWeight: '400' },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
  micro: { fontSize: 12, lineHeight: 16, fontWeight: '500' }
} as const
// Android's generic family; iOS knows no font by that name and falls back to a proportional one.
export const mono = Platform.OS === 'ios' ? 'Menlo' : 'monospace'

// The palette picked on this phone, set from its settings at start and when the user picks another.
const usePaletteName = create<{ name: PaletteName }>()(() => ({ name: DEFAULT_PALETTE }))

// Light or dark is set app-wide, so useColorScheme, the navigator, sheets and the status bar all
// follow it.
export function applyLook(palette: PaletteName, appearance: AppearanceChoice): void {
  usePaletteName.setState({ name: palette })
  Appearance.setColorScheme(appearance === 'system' ? 'unspecified' : appearance)
}

export function useTheme(): Theme {
  const name = usePaletteName((s) => s.name)
  return PALETTES[name][useColorScheme() === 'dark' ? 'dark' : 'light']
}
