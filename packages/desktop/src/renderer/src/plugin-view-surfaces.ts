import type { PluginInfo, PluginViewDeclaration, PluginViewTarget, UiLocale } from '@antumi/protocol'
import { pluginPanelKind, parsePluginPanelKind, isPluginPanel, type UtilityPanelKind } from './utility-panel-order'

export const PLUGIN_VIEWS_FEATURE = 'plugin-views'
export const PLUGIN_BADGES_FEATURE = 'plugin-badges'
export const PLUGIN_CARDS_FEATURE = 'plugin-chat-cards'

export type PluginViewEntry = { plugin: string; version: string; view: PluginViewDeclaration; title: string }

export function viewTitle(view: PluginViewDeclaration, locale: UiLocale): string {
  return (locale === 'en' ? view.translations?.en.title : undefined) ?? view.title
}

// What a panel's switch shows when there is no room for its title: the title's first character,
// so two plugins' panels differ without any image of the plugin's.
export function viewMark(title: string): string {
  const [first] = Array.from(title.trim())
  return first ? first.toLocaleUpperCase() : '?'
}

// The views of one slot that enabled plugins offer now, in the plugin list's order. A plugin core
// could not start (a problem) offers none: its panel would only ever say so.
export function pluginViewEntries(plugins: readonly PluginInfo[] | null, slot: PluginViewDeclaration['slot'], locale: UiLocale): PluginViewEntry[] {
  return (plugins ?? []).flatMap((plugin) => plugin.enabled && !plugin.problem
    ? (plugin.views ?? []).filter((view) => view.slot === slot).map((view) => ({ plugin: plugin.id, version: plugin.version, view, title: viewTitle(view, locale) }))
    : [])
}

export function findPanelEntry(plugins: readonly PluginInfo[] | null, kind: UtilityPanelKind, locale: UiLocale): PluginViewEntry | null {
  const ref = parsePluginPanelKind(kind)
  return ref ? pluginViewEntries(plugins, 'panel', locale).find((entry) => entry.plugin === ref.plugin && entry.view.id === ref.view) ?? null : null
}

// The dock after the plugin list changed: a plugin's panel whose view is gone (disabled, removed,
// no longer declared) goes with it.
export function withoutGonePluginPanels(order: readonly UtilityPanelKind[], plugins: readonly PluginInfo[] | null): UtilityPanelKind[] {
  const offered = new Set(pluginViewEntries(plugins, 'panel', 'en').map((entry) => pluginPanelKind(entry.plugin, entry.view.id)))
  return order.filter((kind) => !isPluginPanel(kind) || offered.has(kind))
}

type Viewing = {
  section: string
  selectedId: string | null
  selectedConversationId: string | null
  tasks: Record<string, unknown>
  conversations: Record<string, unknown>
}

// What a panel follows: the task or the conversation on screen, none on a page that shows neither.
export function panelTarget(state: Viewing): PluginViewTarget | null {
  if (state.section === 'tasks' && state.selectedId && state.tasks[state.selectedId]) return { kind: 'task', id: state.selectedId }
  if (state.section === 'conversations' && state.selectedConversationId && state.conversations[state.selectedConversationId]) return { kind: 'conversation', id: state.selectedConversationId }
  return null
}

export const sameTarget = (a: PluginViewTarget | null | undefined, b: PluginViewTarget | null | undefined): boolean => (a?.kind ?? null) === (b?.kind ?? null) && (a?.id ?? null) === (b?.id ?? null)

// What a surface is fetched as, and what an event about a view names: the plugin, the view and
// its target, so a change to one task's panel does not refetch another's.
export const viewKey = (plugin: string, view: string, target: PluginViewTarget | null | undefined): string => JSON.stringify([plugin, view, target?.kind ?? null, target?.id ?? null])
