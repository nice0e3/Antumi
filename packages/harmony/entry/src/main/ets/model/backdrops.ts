// The backgrounds the app can sit on, as the desktop offers them (its backdrops.ts): off, one of
// its gradients, or a picture of the user's. Each gradient is a light and a dark painting: a linear
// wash with soft spots of colour over it, as the desktop's CSS paints them; Slack's two are a
// sweep with a glow in the middle. What sits on a background is the palette's colours made
// see-through by surfaceOpacity, so the background shows and the text stays readable.

import { numberOf, parseJson, recordOrNull, textOrNull } from '../link/json'

export interface BackdropSpot {
  // Centre and radius, as fractions of the screen's width and height.
  x: number
  y: number
  r: number
  color: string
}

export interface BackdropPainting {
  angle: number
  base: string[]
  stops: number[]
  spots: BackdropSpot[]
  // A sweep around the middle rather than a straight wash.
  sweep: boolean
}

export const BACKDROP_MODES: string[] = ['none', 'preset', 'image']
export const BACKDROPS: string[] = ['sea-glass', 'funky-fresh', 'aurora', 'sunset', 'nebula', 'forest']

// How the picture fills the screen: all of it, cropped, or whole in the middle.
export const BACKDROP_FITS: string[] = ['cover', 'contain']

// What the user set, with the desktop's defaults and ranges.
export interface BackdropSettings {
  mode: string
  preset: string
  // How much of the background shows, 5–100.
  opacity: number
  // How soft the background is, 0–30.
  blur: number
  // How solid the app's surfaces stay over it, 30–95: more is easier to read.
  surfaceOpacity: number
  fit: string
}

export const DEFAULT_BACKDROP: BackdropSettings = { mode: 'none', preset: 'aurora', opacity: 65, blur: 0, surfaceOpacity: 68, fit: 'cover' }

const SEA_GLASS_LIGHT: BackdropPainting = { angle: 45, base: ['#FFDF9FF4', '#FFA9EDEF', '#FFDF9FF4'], stops: [0, 0.5, 1], spots: [{ x: 0.5, y: 0.5, r: 0.6, color: '#FFA9EDEF' }], sweep: true }
const SEA_GLASS_DARK: BackdropPainting = { angle: 45, base: ['#FF200221', '#FF053C48', '#FF200221'], stops: [0, 0.5, 1], spots: [{ x: 0.5, y: 0.5, r: 0.6, color: '#FF053C48' }], sweep: true }
const FUNKY_FRESH_LIGHT: BackdropPainting = { angle: 45, base: ['#FF5BBB7B', '#FFC5B8FF', '#FF5BBB7B'], stops: [0, 0.5, 1], spots: [{ x: 0.5, y: 0.5, r: 0.6, color: '#FFC5B8FF' }], sweep: true }
const FUNKY_FRESH_DARK: BackdropPainting = { angle: 45, base: ['#FF001204', '#FF272665', '#FF001204'], stops: [0, 0.5, 1], spots: [{ x: 0.5, y: 0.5, r: 0.6, color: '#FF272665' }], sweep: true }
const AURORA_LIGHT: BackdropPainting = { angle: 135, base: ['#FFE0F2FE', '#FFEDE9FE', '#FFECFDF5'], stops: [0, 0.5, 1], spots: [{ x: 0.18, y: 0.2, r: 0.5, color: '#7538BDF8' }, { x: 0.82, y: 0.28, r: 0.52, color: '#6BA855F7' }, { x: 0.5, y: 0.88, r: 0.55, color: '#6134D399' }], sweep: false }
const AURORA_DARK: BackdropPainting = { angle: 135, base: ['#FF0B1020', '#FF17153B', '#FF0F172A'], stops: [0, 0.5, 1], spots: [{ x: 0.18, y: 0.2, r: 0.5, color: '#AD38BDF8' }, { x: 0.82, y: 0.28, r: 0.52, color: '#ADA855F7' }, { x: 0.5, y: 0.88, r: 0.55, color: '#8510B981' }], sweep: false }
const SUNSET_LIGHT: BackdropPainting = { angle: 145, base: ['#FFFFF1E6', '#FFFCE7F3', '#FFFEF3C7'], stops: [0, 0.48, 1], spots: [{ x: 0.75, y: 0.22, r: 0.46, color: '#80FB923C' }, { x: 0.25, y: 0.78, r: 0.52, color: '#70F472B6' }], sweep: false }
const SUNSET_DARK: BackdropPainting = { angle: 145, base: ['#FF1B1124', '#FF2D1436', '#FF14121D'], stops: [0, 0.48, 1], spots: [{ x: 0.75, y: 0.22, r: 0.46, color: '#B2FB923C' }, { x: 0.25, y: 0.78, r: 0.52, color: '#94EC4899' }], sweep: false }
const NEBULA_LIGHT: BackdropPainting = { angle: 160, base: ['#FFE0E7FF', '#FFE0F2FE', '#FFF1F5F9'], stops: [0, 0.6, 1], spots: [{ x: 0.25, y: 0.3, r: 0.48, color: '#6B6366F1' }, { x: 0.78, y: 0.72, r: 0.48, color: '#660EA5E9' }], sweep: false }
const NEBULA_DARK: BackdropPainting = { angle: 160, base: ['#FF090D16', '#FF111827', '#FF0B1120'], stops: [0, 0.6, 1], spots: [{ x: 0.25, y: 0.3, r: 0.48, color: '#AD6366F1' }, { x: 0.78, y: 0.72, r: 0.48, color: '#8C0EA5E9' }], sweep: false }
const FOREST_LIGHT: BackdropPainting = { angle: 140, base: ['#FFD1FAE5', '#FFCCFBF1', '#FFE0F2FE'], stops: [0, 0.5, 1], spots: [{ x: 0.2, y: 0.25, r: 0.5, color: '#7034D399' }, { x: 0.8, y: 0.8, r: 0.5, color: '#6106B6D4' }], sweep: false }
const FOREST_DARK: BackdropPainting = { angle: 140, base: ['#FF071917', '#FF0F2922', '#FF0A1419'], stops: [0, 0.5, 1], spots: [{ x: 0.2, y: 0.25, r: 0.5, color: '#8534D399' }, { x: 0.8, y: 0.8, r: 0.5, color: '#7A06B6D4' }], sweep: false }

export function backdropPainting(preset: string, dark: boolean): BackdropPainting {
  if (preset === 'sea-glass') return dark ? SEA_GLASS_DARK : SEA_GLASS_LIGHT
  if (preset === 'funky-fresh') return dark ? FUNKY_FRESH_DARK : FUNKY_FRESH_LIGHT
  if (preset === 'sunset') return dark ? SUNSET_DARK : SUNSET_LIGHT
  if (preset === 'nebula') return dark ? NEBULA_DARK : NEBULA_LIGHT
  if (preset === 'forest') return dark ? FOREST_DARK : FOREST_LIGHT
  return dark ? AURORA_DARK : AURORA_LIGHT
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(Math.round(value), low), high)
}

function oneOf(value: string | null, choices: string[], fallback: string): string {
  return value !== null && choices.indexOf(value) >= 0 ? value : fallback
}

// Saved settings back, each kept within its range and to what the app knows.
export function backdropSettingsOf(saved: string | null): BackdropSettings {
  const raw = saved === null ? null : recordOrNull(parseJson(saved))
  if (raw === null) {
    return { mode: DEFAULT_BACKDROP.mode, preset: DEFAULT_BACKDROP.preset, opacity: DEFAULT_BACKDROP.opacity, blur: DEFAULT_BACKDROP.blur,
      surfaceOpacity: DEFAULT_BACKDROP.surfaceOpacity, fit: DEFAULT_BACKDROP.fit }
  }
  return {
    mode: oneOf(textOrNull(raw['mode']), BACKDROP_MODES, DEFAULT_BACKDROP.mode),
    preset: oneOf(textOrNull(raw['preset']), BACKDROPS, DEFAULT_BACKDROP.preset),
    opacity: clamp(numberOf(raw['opacity'], DEFAULT_BACKDROP.opacity), 5, 100),
    blur: clamp(numberOf(raw['blur'], DEFAULT_BACKDROP.blur), 0, 30),
    surfaceOpacity: clamp(numberOf(raw['surfaceOpacity'], DEFAULT_BACKDROP.surfaceOpacity), 30, 95),
    fit: oneOf(textOrNull(raw['fit']), BACKDROP_FITS, DEFAULT_BACKDROP.fit)
  }
}

export function backdropSettingsJson(settings: BackdropSettings): string {
  return JSON.stringify({ mode: settings.mode, preset: settings.preset, opacity: settings.opacity, blur: settings.blur,
    surfaceOpacity: settings.surfaceOpacity, fit: settings.fit })
}

// '#AARRGGBB' with its alpha scaled by a share, 0–1.
export function withAlpha(color: string, share: number): string {
  const alpha = parseInt(color.slice(1, 3), 16)
  const scaled = Math.max(0, Math.min(255, Math.round(alpha * share)))
  const hex = scaled.toString(16).toUpperCase()
  return `#${hex.length === 1 ? '0' + hex : hex}${color.slice(3)}`
}

// How solid each kind of surface is over a background, 0–1, from the user's surfaceOpacity: the
// page's own ground lets most through, as the desktop's scrim does; the cards text sits on stay
// solid enough to read at any setting, and stand out from the page by being more solid than it.
export interface SurfaceShares {
  page: number
  surface: number
  raised: number
}

export function surfaceShares(surfaceOpacity: number): SurfaceShares {
  const level = clamp(surfaceOpacity, 30, 95) / 100
  const page = Math.max(level - 0.22, 0.08)
  return { page: page, surface: Math.min(0.97, 0.5 + level * 0.45), raised: Math.min(0.98, 0.58 + level * 0.4) }
}
