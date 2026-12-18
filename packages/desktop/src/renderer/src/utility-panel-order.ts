import { localized, t } from './i18n'
export type BuiltInPanelKind = 'browser' | 'terminal' | 'ports' | 'files' | 'git'
// A panel a plugin's view declares (slot 'panel'), keyed by the plugin's id and the view's: the dock
// treats it as any other, and it is open exactly while its kind is in the order.
export type PluginPanelKind = `plugin:${string}:${string}`
export type UtilityPanelKind = BuiltInPanelKind | PluginPanelKind
// What the built-in panels' own state says; a plugin's panel has none beyond the order.
export type UtilityPanelsOpen = Record<BuiltInPanelKind, boolean>

export const UTILITY_PANELS: readonly BuiltInPanelKind[] = ['browser', 'terminal', 'ports', 'files', 'git']
const BUILT_IN_PANELS: ReadonlySet<string> = new Set(UTILITY_PANELS)
// Plugin ids and view ids hold no colon, so the last one splits them.
export function pluginPanelKind(plugin: string, view: string): PluginPanelKind { return `plugin:${plugin}:${view}` }
export function parsePluginPanelKind(kind: string): { plugin: string; view: string } | null {
  const match = /^plugin:([^:]+):([^:]+)$/.exec(kind)
  return match?.[1] && match[2] ? { plugin: match[1], view: match[2] } : null
}
export const isPluginPanel = (kind: UtilityPanelKind): kind is PluginPanelKind => kind.startsWith('plugin:')
function isUtilityPanelKind(value: unknown): value is UtilityPanelKind {
  return typeof value === 'string' && (BUILT_IN_PANELS.has(value) || parsePluginPanelKind(value) !== null)
}
// An order from anywhere else (a layout saved by a version without plugin panels, or by one with
// panels this one does not know): what is a panel here, once each, and at most the dock holds.
export function normalizeUtilityPanelOrder(raw: unknown): UtilityPanelKind[] {
  const seen = new Set<UtilityPanelKind>()
  for (const value of Array.isArray(raw) ? raw : []) if (isUtilityPanelKind(value)) seen.add(value)
  return [...seen].slice(-MAX_UTILITY_PANELS)
}
export const UTILITY_PANEL_NAME: Record<BuiltInPanelKind, string> = localized(() => ({ browser: t('BrowserSidePanel.browser'), terminal: t('SettingsPage.terminal'), ports: t('PortsPanel.ports'), files: t('FilesPanel.files'), git: 'Git' }))
// A plugin's panel is named by its view's title, which only the plugin list knows: titleOf gives it.
export function utilityPanelName(kind: UtilityPanelKind, titleOf: (plugin: string, view: string) => string | null = () => null): string {
  if (!isPluginPanel(kind)) return UTILITY_PANEL_NAME[kind]
  const ref = parsePluginPanelKind(kind)
  return (ref && titleOf(ref.plugin, ref.view)) ?? ref?.view ?? kind
}
// The dock holds two, one over the other; a third opening puts the top one away.
export const MAX_UTILITY_PANELS = 2

// Open panels are ordered from top to bottom. Closing removes a panel; reopening appends it.
export function updateUtilityPanelOrder(
  order: readonly UtilityPanelKind[],
  panel: UtilityPanelKind,
  open: boolean
): UtilityPanelKind[] {
  const withoutPanel = order.filter((item) => item !== panel)
  return open ? [...withoutPanel, panel] : withoutPanel
}

// The open panels top to bottom, resilient to an order that lacks one (an older in-memory state).
export function visibleUtilityPanelOrder(order: readonly UtilityPanelKind[], open: UtilityPanelsOpen): UtilityPanelKind[] {
  // A plugin's panel is open as long as it is in the order.
  const visible = order.filter((panel) => isPluginPanel(panel) || open[panel])
  for (const panel of UTILITY_PANELS) if (open[panel] && !visible.includes(panel)) visible.push(panel)
  return visible
}

// Opening a panel puts it at the bottom, and the oldest, at the top, away past two. One already
// open stays where it is.
export function openUtilityPanel(order: readonly UtilityPanelKind[], open: UtilityPanelsOpen, panel: UtilityPanelKind): UtilityPanelKind[] {
  const current = visibleUtilityPanelOrder(order, open)
  if (current.includes(panel)) return current
  return [...current, panel].slice(-MAX_UTILITY_PANELS)
}
