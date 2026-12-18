// The app's colour palettes, as the desktop offers them (its palettes.ts): each a light and a dark
// set of the colours pages draw with (common/Theme.ets). The same values as the Android app's
// theme.ts, which is the newer statement of them: terracotta is the redesign's own neutral look;
// the others carry the desktop's palettes over, with the phone's few extra shades (raised and
// sunken surfaces, the user's bubble) mixed from their surface and text. The roles the redesign
// added (primary, selected, inverse, press…) are derived from these as Android derives them.

export interface PaletteColors {
  bg: string
  surface: string
  raised: string
  sunken: string
  border: string
  borderStrong: string
  text: string
  textMuted: string
  text3: string
  accent: string
  accentText: string
  accentSoft: string
  waiting: string
  waitingSoft: string
  running: string
  runningSoft: string
  success: string
  danger: string
  dangerSoft: string
  userBubble: string
  codeBg: string
  // Derived (see derive): a pressed row, filled main actions, a selected tab or check, a toast,
  // text on a filled status colour, a sheet's scrim.
  press: string
  primary: string
  primaryText: string
  selected: string
  inverse: string
  inverseText: string
  successSoft: string
  onStatus: string
  overlay: string
  // Under what floats over the page (the needs-you bar).
  shadow: string
}

// What a palette gives; the rest of PaletteColors follows from it.
export interface PaletteGiven {
  bg: string
  surface: string
  raised: string
  sunken: string
  border: string
  borderStrong: string
  text: string
  textMuted: string
  text3: string
  accent: string
  accentText: string
  accentSoft: string
  waiting: string
  waitingSoft: string
  running: string
  runningSoft: string
  success: string
  danger: string
  dangerSoft: string
  userBubble: string
  codeBg: string
}

export interface PaletteSet {
  light: PaletteGiven
  dark: PaletteGiven
}

export const PALETTES: string[] = ['terracotta', 'indigo', 'nord', 'paper', 'catppuccin']

// Light, dark, or as the system is.
export const THEME_MODES: string[] = ['light', 'dark', 'system']

const TERRACOTTA: PaletteSet = {
  light: { bg: '#FFF5F5F5', surface: '#FFFFFFFF', raised: '#FFF0F0F0', sunken: '#FFE5E5E5', border: '#14000000', borderStrong: '#24000000', text: '#FF0A0A0A', textMuted: '#FF525252', text3: '#FF8A8A8A', accent: '#FFC2542D', accentText: '#FFFFFFFF', accentSoft: '#1FC2542D', waiting: '#FFD97706', waitingSoft: '#1FD97706', running: '#FF2563EB', runningSoft: '#1F2563EB', success: '#FF059669', danger: '#FFDC2626', dangerSoft: '#1FDC2626', userBubble: '#FFEFEFF1', codeBg: '#0D000000' },
  dark: { bg: '#FF0A0A0A', surface: '#FF171717', raised: '#FF262626', sunken: '#FF333333', border: '#14FFFFFF', borderStrong: '#24FFFFFF', text: '#FFFAFAFA', textMuted: '#FFACACAC', text3: '#FF8F8F8F', accent: '#FFE0754C', accentText: '#FF1A0F0A', accentSoft: '#29E0754C', waiting: '#FFF59E0B', waitingSoft: '#29F59E0B', running: '#FF60A5FA', runningSoft: '#2960A5FA', success: '#FF34D399', danger: '#FFF87171', dangerSoft: '#29F87171', userBubble: '#FF232326', codeBg: '#0FFFFFFF' }
}

const INDIGO: PaletteSet = {
  light: { bg: '#FFFCFCFD', surface: '#FFFFFFFF', raised: '#FFF2F2F3', sunken: '#FFEAEAEA', border: '#FFEBEBEE', borderStrong: '#FFDFE1E4', text: '#FF282A30', textMuted: '#FF6F6E77', text3: '#FF9B9CA2', accent: '#FF5E6AD2', accentText: '#FFFFFFFF', accentSoft: '#1A5E6AD2', waiting: '#FFB7791F', waitingSoft: '#1FB7791F', running: '#FF3D7AE5', runningSoft: '#1A3D7AE5', success: '#FF2D9D5C', danger: '#FFC52828', dangerSoft: '#1AC52828', userBubble: '#FFEFEFF1', codeBg: '#0F282A30' },
  dark: { bg: '#FF08090A', surface: '#FF0F1011', raised: '#FF222323', sunken: '#FF2D2E2F', border: '#FF1C1E22', borderStrong: '#FF23252A', text: '#FFF7F8F8', textMuted: '#FF8A8F98', text3: '#FF62666D', accent: '#FF7170FF', accentText: '#FF08090A', accentSoft: '#297170FF', waiting: '#FFD9A343', waitingSoft: '#29D9A343', running: '#FF4EA7FC', runningSoft: '#244EA7FC', success: '#FF4CB782', danger: '#FFEB5757', dangerSoft: '#24EB5757', userBubble: '#FF202122', codeBg: '#17F7F8F8' }
}

const NORD: PaletteSet = {
  light: { bg: '#FFECEFF4', surface: '#FFF8F9FB', raised: '#FFECEDF0', sunken: '#FFE4E5E8', border: '#FFD8DEE9', borderStrong: '#FFC9D1DE', text: '#FF2E3440', textMuted: '#FF4C566A', text3: '#FF7B88A1', accent: '#FF5E81AC', accentText: '#FF0F1218', accentSoft: '#1F5E81AC', waiting: '#FFB58A2A', waitingSoft: '#1FB58A2A', running: '#FF5E81AC', runningSoft: '#1A5E81AC', success: '#FF6F9A5A', danger: '#FFBF616A', dangerSoft: '#1ABF616A', userBubble: '#FFE1E4E9', codeBg: '#142E3440' },
  dark: { bg: '#FF2E3440', surface: '#FF3B4252', raised: '#FF49505F', sunken: '#FF525867', border: '#FF434C5E', borderStrong: '#FF4C566A', text: '#FFECEFF4', textMuted: '#FFD8DEE9', text3: '#FF7B88A1', accent: '#FF88C0D0', accentText: '#FF2E3440', accentSoft: '#2988C0D0', waiting: '#FFEBCB8B', waitingSoft: '#29EBCB8B', running: '#FF81A1C1', runningSoft: '#2481A1C1', success: '#FFA3BE8C', danger: '#FFBF616A', dangerSoft: '#24BF616A', userBubble: '#FF414752', codeBg: '#1CD8DEE9' }
}

const PAPER: PaletteSet = {
  light: { bg: '#FFF4EFE6', surface: '#FFFBF8F2', raised: '#FFEEEBE5', sunken: '#FFE6E3DD', border: '#FFE8E1D4', borderStrong: '#FFDDD4C3', text: '#FF2A241D', textMuted: '#FF6B6256', text3: '#FF9A9082', accent: '#FFA36D1C', accentText: '#FF000000', accentSoft: '#1AA36D1C', waiting: '#FFB58A2A', waitingSoft: '#1FB58A2A', running: '#FF2F6FA8', runningSoft: '#1A2F6FA8', success: '#FF4A7F52', danger: '#FFB0423A', dangerSoft: '#1AB0423A', userBubble: '#FFE8E3DA', codeBg: '#123C2D14' },
  dark: { bg: '#FF1A1714', surface: '#FF231F1A', raised: '#FF332F2A', sunken: '#FF3E3933', border: '#FF2F2A24', borderStrong: '#FF3A332B', text: '#FFEFE8DC', textMuted: '#FFB3A897', text3: '#FF7D7467', accent: '#FFD9A24F', accentText: '#FF231A0D', accentSoft: '#24D9A24F', waiting: '#FFD9B55A', waitingSoft: '#29D9B55A', running: '#FF7FB0E0', runningSoft: '#247FB0E0', success: '#FF8DBB88', danger: '#FFE07A70', dangerSoft: '#24E07A70', userBubble: '#FF2F2C28', codeBg: '#1AEFE8DC' }
}

const CATPPUCCIN: PaletteSet = {
  light: { bg: '#FFE6E9EF', surface: '#FFEFF1F5', raised: '#FFE5E7ED', sunken: '#FFDFE1E7', border: '#FFDCE0E8', borderStrong: '#FFCCD0DA', text: '#FF4C4F69', textMuted: '#FF6C6F85', text3: '#FF9CA0B0', accent: '#FF8839EF', accentText: '#FFEFF1F5', accentSoft: '#1A8839EF', waiting: '#FFDF8E1D', waitingSoft: '#1FDF8E1D', running: '#FF1E66F5', runningSoft: '#1A1E66F5', success: '#FF40A02B', danger: '#FFD20F39', dangerSoft: '#1AD20F39', userBubble: '#FFDDE0E7', codeBg: '#174C4F69' },
  dark: { bg: '#FF181825', surface: '#FF1E1E2E', raised: '#FF2C2D3E', sunken: '#FF353648', border: '#FF313244', borderStrong: '#FF45475A', text: '#FFCDD6F4', textMuted: '#FFA6ADC8', text3: '#FF6C7086', accent: '#FFCBA6F7', accentText: '#FF1E1E2E', accentSoft: '#24CBA6F7', waiting: '#FFF9E2AF', waitingSoft: '#29F9E2AF', running: '#FF89B4FA', runningSoft: '#2489B4FA', success: '#FFA6E3A1', danger: '#FFF38BA8', dangerSoft: '#24F38BA8', userBubble: '#FF2A2B3A', codeBg: '#1ACDD6F4' }
}

export function paletteOf(saved: string | null): string {
  return saved !== null && PALETTES.indexOf(saved) >= 0 ? saved : 'terracotta'
}

export function themeModeOf(saved: string | null): string {
  return saved !== null && THEME_MODES.indexOf(saved) >= 0 ? saved : 'system'
}

// A colour '#AARRGGBB' at a share of full strength.
function alpha(color: string, share: number): string {
  const hex = Math.round(share * 255).toString(16).toUpperCase()
  return `#${hex.length === 1 ? '0' + hex : hex}${color.slice(3)}`
}

// The roles the redesign added, related to their neighbours as terracotta relates them: presses and
// toasts in the text colour, the accent for what is primary or selected. Terracotta's toast is its
// own near-black rather than its text colour.
function derive(given: PaletteGiven, dark: boolean, inverse: string, inverseText: string): PaletteColors {
  return {
    bg: given.bg, surface: given.surface, raised: given.raised, sunken: given.sunken, border: given.border, borderStrong: given.borderStrong,
    text: given.text, textMuted: given.textMuted, text3: given.text3, accent: given.accent, accentText: given.accentText, accentSoft: given.accentSoft,
    waiting: given.waiting, waitingSoft: given.waitingSoft, running: given.running, runningSoft: given.runningSoft, success: given.success,
    danger: given.danger, dangerSoft: given.dangerSoft, userBubble: given.userBubble, codeBg: given.codeBg,
    press: alpha(given.text, dark ? 0.07 : 0.05),
    primary: given.accent,
    primaryText: given.accentText,
    selected: given.accent,
    inverse: inverse,
    inverseText: inverseText,
    successSoft: alpha(given.success, dark ? 0.16 : 0.12),
    onStatus: dark ? given.bg : '#FFFFFFFF',
    overlay: dark ? '#8C000000' : '#59000000',
    shadow: dark ? '#80000000' : '#14000000'
  }
}

// A new object each time: the caller may change it (a background makes some colours see-through).
export function paletteColors(palette: string, dark: boolean): PaletteColors {
  const set = palette === 'indigo' ? INDIGO : palette === 'nord' ? NORD : palette === 'paper' ? PAPER : palette === 'catppuccin' ? CATPPUCCIN : TERRACOTTA
  const given = dark ? set.dark : set.light
  if (set === TERRACOTTA) return derive(given, dark, dark ? '#FFFAFAFA' : '#FF171717', dark ? given.bg : given.surface)
  return derive(given, dark, given.text, given.surface)
}
