import { z } from 'zod'

// Looks a plugin ships as data (docs/PLUGIN-SYSTEM-PLAN.md, 贡献点一览): Markdown themes in the
// format the desktop already imports, and interface palettes. Core serves the files (plugins.styleFiles)
// and the desktop applies them; a palette is the risky one, since it colours the whole interface.
export const MAX_PLUGIN_STYLE_FILES = 8
export const PLUGIN_THEME_FILE_BYTES = 64 * 1024
export const PLUGIN_PALETTE_FILE_BYTES = 16 * 1024
export const PLUGIN_PALETTE_VALUE_MAX = 80

const COMPONENT = /^(?:[+-]?(?:\d+\.?\d*|\.\d+)(?:%|deg|turn|rad|grad)?|none)$/
const HEX = /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i
const FUNCTION = /^(rgba?|hsla?|oklch|oklab|lab|lch)\(([^()]*)\)$/i
const MIX_SPACE = /^in (?:srgb|srgb-linear|display-p3|lab|oklab|lch|oklch|hsl|hwb|xyz)(?: (?:shorter|longer|increasing|decreasing) hue)?$/
const MIX_STOP = /^(.+?)(?: (\d+(?:\.\d+)?)%)?$/

// Splits at commas outside brackets, or null for brackets that do not match.
function topLevelParts(text: string): string[] | null {
  const parts: string[] = []
  let depth = 0
  let from = 0
  for (const [at, character] of [...text].entries()) {
    if (character === '(') depth++
    else if (character === ')' && --depth < 0) return null
    else if (character === ',' && depth === 0) { parts.push(text.slice(from, at)); from = at + 1 }
  }
  if (depth !== 0) return null
  parts.push(text.slice(from))
  return parts.map((part) => part.trim())
}

function plainColour(value: string, depth: number): boolean {
  if (HEX.test(value)) return true
  const call = FUNCTION.exec(value)
  if (call) return (call[2] ?? '').split(/[\s,/]+/).filter(Boolean).every((part) => COMPONENT.test(part))
  const mix = /^color-mix\((.*)\)$/i.exec(value)
  if (!mix || depth > 1) return false
  const parts = topLevelParts(mix[1] ?? '')
  if (!parts || parts.length !== 3 || !MIX_SPACE.test((parts[0] ?? '').toLowerCase())) return false
  return parts.slice(1).every((stop) => {
    const [, colour, share] = MIX_STOP.exec(stop) ?? []
    return colour !== undefined && plainColour(colour.trim(), depth + 1) && (share === undefined || Number(share) <= 100)
  })
}

// Why a palette value is refused: a code, so each place that shows it words it in its own language.
export type PaletteValueProblem = 'too-long' | 'not-plain-colour'
// Null when it is a plain colour: a hex, rgb()/rgba(), hsl()/hsla(), oklch() (oklab, lab, lch) of
// numbers, or a color-mix() of those. A value is written into the interface's own custom
// properties, so nothing that loads, refers or ends a declaration passes.
export function paletteValueProblem(value: string): PaletteValueProblem | null {
  if (value.length > PLUGIN_PALETTE_VALUE_MAX) return 'too-long'
  if (/[;{}\\<>"'@]|\/\*|url|var\(|expression|attr\(|env\(|image/i.test(value)) return 'not-plain-colour'
  return plainColour(value.trim(), 0) ? null : 'not-plain-colour'
}

export const PluginPaletteId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/)
export const PluginPaletteToken = z.string().regex(/^--[a-z][a-z0-9-]{0,40}$/)
const PaletteColour = z.string().superRefine((value, context) => {
  const problem = paletteValueProblem(value)
  // The reason and the value travel with the issue; the message is only the English fallback.
  if (problem) context.addIssue({ code: 'custom', message: `${JSON.stringify(value.slice(0, 40))} is ${problem === 'too-long' ? `longer than ${PLUGIN_PALETTE_VALUE_MAX} characters` : 'not a plain colour'}`, params: { paletteValue: problem, value: value.slice(0, 40) } })
})
// The refused palette value an issue stands for, or null when the issue is about something else.
const PaletteValueParams = z.object({ paletteValue: z.enum(['too-long', 'not-plain-colour']), value: z.string() })
export function paletteValueIssue(issue: { code: string; params?: unknown }): { problem: PaletteValueProblem; value: string } | null {
  const found = issue.code === 'custom' ? PaletteValueParams.safeParse(issue.params) : null
  return found?.success ? { problem: found.data.paletteValue, value: found.data.value } : null
}
const PaletteSide = z.record(PluginPaletteToken, PaletteColour).refine((tokens) => Object.keys(tokens).length <= 64, { message: 'A palette side holds at most 64 tokens' })
// Which tokens it must give is the desktop's to say (it holds the interface's own list); core
// checks the shape and every value.
export const PluginPaletteFile = z.object({
  format: z.literal('antumi-palette'),
  version: z.literal(1),
  id: PluginPaletteId,
  name: z.string().trim().min(1).max(64),
  translations: z.object({ en: z.object({ name: z.string().min(1).max(64).optional() }) }).optional(),
  light: PaletteSide,
  dark: PaletteSide
})
export type PluginPaletteFile = z.infer<typeof PluginPaletteFile>

// The Markdown theme's own format is the desktop's (CSS is sanitised where it is applied); core
// checks that it is a theme of the right shape and size.
export const PluginThemeShape = z.object({ format: z.literal('antumi-markdown-theme'), version: z.literal(1), name: z.string().trim().min(1).max(80), css: z.string().max(PLUGIN_THEME_FILE_BYTES).optional() })

// What plugins.styleFiles answers: each file as parsed JSON, left for the client to read as it reads
// its own, so one it cannot read is left out rather than the whole answer.
export const PluginStyleFiles = z.object({
  themes: z.array(z.object({ path: z.string().min(1).max(240), theme: z.unknown() })).max(MAX_PLUGIN_STYLE_FILES),
  palettes: z.array(z.object({ path: z.string().min(1).max(240), palette: z.unknown() })).max(MAX_PLUGIN_STYLE_FILES)
})
export type PluginStyleFiles = z.infer<typeof PluginStyleFiles>
