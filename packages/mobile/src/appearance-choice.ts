// The look the user picks on the phone: a palette, the same five the desktop and HarmonyOS apps offer,
// and light, dark or as the system is. Kept apart from theme.ts so storage reads it without React Native.

export const PALETTE_NAMES = ['terracotta', 'indigo', 'nord', 'paper', 'catppuccin'] as const
export type PaletteName = (typeof PALETTE_NAMES)[number]
export const DEFAULT_PALETTE: PaletteName = 'terracotta'

export const APPEARANCES = ['system', 'light', 'dark'] as const
export type AppearanceChoice = (typeof APPEARANCES)[number]

// A stored value from an older or newer version falls back rather than failing.
export function paletteOf(saved: unknown): PaletteName {
  return PALETTE_NAMES.find((name) => name === saved) ?? DEFAULT_PALETTE
}

export function appearanceOf(saved: unknown): AppearanceChoice {
  return APPEARANCES.find((choice) => choice === saved) ?? 'system'
}
