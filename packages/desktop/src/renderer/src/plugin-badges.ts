import { create } from 'zustand'
import type { PluginBadge, PluginBadgesChange, PluginInfo, PluginViewTarget } from '@antumi/protocol'

// The badges plugins put on tasks and conversations, as core pushed them: loaded once after
// connecting, then changed by what plugins.badgesChanged says. Drawing one never asks anything.
export type BadgeIndex = Record<string, readonly PluginBadge[]>

export const badgeKey = (target: PluginViewTarget): string => `${target.kind}:${target.id}`
const EMPTY: readonly PluginBadge[] = []

export function indexBadges(badges: readonly PluginBadge[]): BadgeIndex {
  return applyBadgesChange({}, { set: [...badges], cleared: [] })
}

// A plugin has one badge per target: a set replaces its earlier one, a clear removes it.
export function applyBadgesChange(index: BadgeIndex, change: PluginBadgesChange): BadgeIndex {
  if (change.set.length === 0 && change.cleared.length === 0) return index
  const next: Record<string, PluginBadge[]> = {}
  for (const [key, badges] of Object.entries(index)) next[key] = [...badges]
  for (const { plugin, target } of change.cleared) {
    const key = badgeKey(target)
    const left = (next[key] ?? []).filter((badge) => badge.plugin !== plugin)
    if (left.length > 0) next[key] = left
    else delete next[key]
  }
  for (const badge of change.set) {
    const key = badgeKey(badge.target)
    next[key] = [...(next[key] ?? []).filter((each) => each.plugin !== badge.plugin), badge]
  }
  return next
}

// What a surface shows of an object's badges: those of plugins that are on, the newest first, at
// most `limit`, and how many more there are.
export function visibleBadges(badges: readonly PluginBadge[], plugins: readonly PluginInfo[] | null, limit = 2): { shown: PluginBadge[]; more: number } {
  const on = new Set((plugins ?? []).filter((plugin) => plugin.enabled && !plugin.problem).map((plugin) => plugin.id))
  const ordered = badges.filter((badge) => on.has(badge.plugin)).sort((a, b) => b.at - a.at || a.plugin.localeCompare(b.plugin))
  return { shown: ordered.slice(0, limit), more: Math.max(0, ordered.length - limit) }
}

export const usePluginBadges = create<{ index: BadgeIndex }>()(() => ({ index: {} }))
export const receiveBadges = (badges: readonly PluginBadge[]): void => usePluginBadges.setState({ index: indexBadges(badges) })
export const receiveBadgesChange = (change: PluginBadgesChange): void => usePluginBadges.setState((state) => {
  const index = applyBadgesChange(state.index, change)
  return index === state.index ? state : { index }
})
export const forgetBadges = (): void => usePluginBadges.setState({ index: {} })
export const badgesOf = (index: BadgeIndex, target: PluginViewTarget): readonly PluginBadge[] => index[badgeKey(target)] ?? EMPTY
