import { paletteValueIssue, PluginPaletteFile, type PaletteValueProblem } from '@antumi/protocol'
import type { Palette } from './palettes'

// The colours a built-in palette gives for itself in styles.css (each [data-palette] block), which a
// plugin's palette sets too, light and dark each. A list kept here rather than read from the
// stylesheet at run time; plugin-palettes.test.ts reads styles.css and fails when a built-in block
// stops defining one of these, so the list cannot drift unnoticed. Anything else (radii, type, the
// code colours, project hues) stays the interface's own.
export const PALETTE_TOKENS = [
  '--palette-bg', '--palette-surface', '--palette-border', '--palette-border-2',
  '--surface-muted', '--fill', '--fill-2',
  '--text', '--text-muted', '--text-3',
  '--accent', '--accent-text', '--accent-bg', '--focus',
  '--info', '--danger', '--warning', '--mark-mono',
  '--status-pending', '--status-abandoned', '--status-running', '--status-done'
] as const
const TOKEN_SET: ReadonlySet<string> = new Set(PALETTE_TOKENS)

// The tokens each block derives from the ones above with var(). A custom property that refers to
// another is worked out where it is declared and inherited as that, so they are set beside them.
export const PALETTE_ALIASES = {
  '--bg': '--palette-bg', '--surface': '--palette-surface', '--surface-elevated': '--palette-surface',
  '--surface-sticky': '--palette-surface', '--surface-float': '--palette-surface',
  '--border': '--palette-border', '--border-2': '--palette-border-2'
} as const

export type PluginPalette = {
  // What the preference holds and data-palette carries: the plugin's id in it, so no built-in rule matches.
  selection: string
  plugin: string
  pluginName: string
  // The file in the plugin's package.
  path: string
  id: string
  name: string
  nameEn: string | null
  light: Readonly<Record<string, string>>
  dark: Readonly<Record<string, string>>
}

export const pluginPaletteSelection = (plugin: string, id: string) => `plugin:${plugin}:${id}`
export const PLUGIN_PALETTE_SELECTION = /^plugin:[a-z][a-z0-9.-]*:[a-z][a-z0-9-]*$/

// A palette file as the interface can wear it, or why not: a value that is no plain colour (refused
// by the protocol's checker), a token the built-in palettes do not have, or one they all have that it left out.
export function readPluginPalette(raw: unknown, plugin: { id: string; name: string }, path: string): { palette: PluginPalette } | { problem: string; missing?: readonly string[]; unknown?: readonly string[]; value?: { problem: PaletteValueProblem; value: string } } {
  const parsed = PluginPaletteFile.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const value = issue ? paletteValueIssue(issue) : null
    return { problem: issue?.message ?? 'invalid', ...(value ? { value } : {}) }
  }
  const file = parsed.data
  const unknown = [...new Set([...Object.keys(file.light), ...Object.keys(file.dark)])].filter((token) => !TOKEN_SET.has(token))
  if (unknown.length > 0) return { problem: 'unknown tokens', unknown }
  const missing = PALETTE_TOKENS.filter((token) => !(token in file.light) || !(token in file.dark))
  if (missing.length > 0) return { problem: 'missing tokens', missing }
  return { palette: { selection: pluginPaletteSelection(plugin.id, file.id), plugin: plugin.id, pluginName: plugin.name, path, id: file.id, name: file.name, nameEn: file.translations?.en.name ?? null, light: file.light, dark: file.dark } }
}

// The custom properties a palette sets, each as the pair light-dark() takes: set one by one on an
// element, never written into a stylesheet from strings.
export function paletteStyle(palette: Pick<PluginPalette, 'light' | 'dark'>): Record<string, string> {
  const style: Record<string, string> = {}
  for (const [alias, token] of Object.entries(PALETTE_ALIASES)) style[alias] = `var(${token})`
  for (const token of PALETTE_TOKENS) style[token] = `light-dark(${palette.light[token] ?? ''}, ${palette.dark[token] ?? ''})`
  return style
}

// What the interface wears for a saved choice: a plugin's palette that is there, else the built-in
// one the preference names. A plugin palette whose plugin is gone is the default, never a half-styled window.
export function resolvePalette(preference: { palette: Palette; pluginPalette: string | null }, palettes: readonly PluginPalette[]): { attribute: string; style: Record<string, string> | null } {
  const plugin = preference.pluginPalette === null ? undefined : palettes.find((each) => each.selection === preference.pluginPalette)
  if (plugin) return { attribute: plugin.selection, style: paletteStyle(plugin) }
  return { attribute: preference.pluginPalette === null ? preference.palette : 'terracotta', style: null }
}
