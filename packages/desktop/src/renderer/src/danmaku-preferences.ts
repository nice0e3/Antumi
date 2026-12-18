import { z } from 'zod'
import {
  AgentKind,
  DanmakuTone,
  DEFAULT_DANMAKU_HOURLY_REQUESTS,
  MAX_DANMAKU_CUSTOM_PROMPT,
  MAX_DANMAKU_HOURLY_REQUESTS,
  MIN_DANMAKU_HOURLY_REQUESTS,
  ModelProviderId
} from '@antumi/protocol'

export const DANMAKU_SKINS = ['glass', 'neon', 'cinema', 'sticker'] as const
export type DanmakuItemSkin = (typeof DANMAKU_SKINS)[number]
export const DANMAKU_SKIN_MODES = ['mixed', ...DANMAKU_SKINS] as const
export type DanmakuSkinMode = (typeof DANMAKU_SKIN_MODES)[number]

export const DANMAKU_SCOPES = ['current', 'global'] as const
export type DanmakuScope = (typeof DANMAKU_SCOPES)[number]

export const DANMAKU_DENSITIES = ['quiet', 'medium', 'lively', 'flood'] as const
export type DanmakuDensity = (typeof DANMAKU_DENSITIES)[number]

export const DANMAKU_FIXED_SIZES = ['sm', 'md', 'lg', 'xl'] as const
export type DanmakuFixedSize = (typeof DANMAKU_FIXED_SIZES)[number]
export const DANMAKU_SIZES = ['mixed', ...DANMAKU_FIXED_SIZES] as const
export type DanmakuSizePreset = (typeof DANMAKU_SIZES)[number]

export const DANMAKU_SOURCES = ['local', 'hybrid', 'ai'] as const
export type DanmakuSource = (typeof DANMAKU_SOURCES)[number]

export const DANMAKU_PRESENTATIONS = ['mixed', 'scroll', 'popup'] as const
export type DanmakuPresentation = (typeof DANMAKU_PRESENTATIONS)[number]

export const DANMAKU_SIZE_SCALE: Record<DanmakuFixedSize, number> = {
  sm: 0.86,
  md: 1,
  lg: 1.18,
  xl: 1.36
}

const DanmakuPreferencesShape = z.object({
  enabled: z.boolean().catch(false),
  paused: z.boolean().catch(false),
  scope: z.enum(DANMAKU_SCOPES).catch('global'),
  tone: DanmakuTone.catch('roast'),
  customPrompt: z.string().max(MAX_DANMAKU_CUSTOM_PROMPT).catch(''),
  skin: z.enum(DANMAKU_SKIN_MODES).catch('mixed'),
  // How lines enter: scrolling tracks, floating popups, or both mixed.
  presentation: z.enum(DANMAKU_PRESENTATIONS).catch('mixed'),
  // Default top 55% of the window; adjustable between 20% and 90%.
  areaPercent: z.number().int().min(20).max(90).catch(55),
  // Hard cap on concurrent on-screen scrolling danmaku items.
  maxVisible: z.number().int().min(2).max(24).catch(8),
  density: z.enum(DANMAKU_DENSITIES).catch('medium'),
  sizePreset: z.enum(DANMAKU_SIZES).catch('mixed'),
  fontSize: z.number().int().min(12).max(28).catch(16),
  opacity: z.number().int().min(40).max(100).catch(94),
  speed: z.number().int().min(60).max(170).catch(100),
  // Turning danmaku on spends nothing: a model writes lines only once the user picks it to.
  source: z.enum(DANMAKU_SOURCES).catch('local'),
  hourlyAiLimit: z.number().int().min(MIN_DANMAKU_HOURLY_REQUESTS).max(MAX_DANMAKU_HOURLY_REQUESTS).catch(DEFAULT_DANMAKU_HOURLY_REQUESTS),
  agent: AgentKind.nullable().catch(null),
  providerId: ModelProviderId.nullable().catch(null),
  model: z.string().max(200).catch('')
})

export const DEFAULT_DANMAKU_PREFERENCES = DanmakuPreferencesShape.parse({})

// Every field falls back on its own, and an unreadable outer object falls back to defaults.
export const DanmakuPreferences = DanmakuPreferencesShape.catch(() => ({ ...DEFAULT_DANMAKU_PREFERENCES }))
export type DanmakuPreferences = z.infer<typeof DanmakuPreferences>
