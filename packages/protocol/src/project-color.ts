import { z } from 'zod'

export const PROJECT_COLORS = ['blue', 'green', 'teal', 'yellow', 'orange', 'red', 'pink', 'purple'] as const
export const ProjectColor = z.enum(PROJECT_COLORS)
export type ProjectColor = z.infer<typeof ProjectColor>

export const ProjectColors = z.record(z.string().max(4096), ProjectColor)
export type ProjectColors = z.infer<typeof ProjectColors>

export function projectColorKey(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '')
}

// The path keeps a project's default stable as recent projects are added or reordered.
export function defaultProjectColor(path: string): ProjectColor {
  let hash = 0
  for (const char of projectColorKey(path)) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0
  return PROJECT_COLORS[hash % PROJECT_COLORS.length] ?? 'blue'
}

export function projectColor(path: string, overrides: Readonly<Record<string, ProjectColor>>): ProjectColor {
  return overrides[projectColorKey(path)] ?? defaultProjectColor(path)
}

export function normalizeProjectColors(colors: Readonly<Record<string, ProjectColor>>): Record<string, ProjectColor> {
  const entries: Array<[string, ProjectColor]> = []
  const seen = new Map<string, ProjectColor>()
  for (const [raw, color] of Object.entries(colors)) {
    const key = projectColorKey(raw)
    if (!key) continue
    seen.set(key, color)
  }
  for (const key of [...seen.keys()].sort()) {
    const color = seen.get(key)
    if (color) entries.push([key, color])
  }
  return Object.fromEntries(entries)
}

export function sameProjectColors(
  a: Readonly<Record<string, ProjectColor>>,
  b: Readonly<Record<string, ProjectColor>>
): boolean {
  const left = normalizeProjectColors(a)
  const right = normalizeProjectColors(b)
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  return keys.every((key) => left[key] === right[key])
}
