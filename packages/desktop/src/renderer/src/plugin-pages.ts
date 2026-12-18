import { translatedText, type PluginInfo, type PluginPage, type UiLocale } from '@antumi/protocol'
import { viewTitle } from './plugin-view-surfaces'

// A page a plugin ships, by its plugin's id and its own.
export type PluginPageRef = { plugin: string; page: string }

export const isSettingsPage = (page: PluginPage): boolean => page.placement === 'settings'

// The pages the sidebar opens: those of the enabled plugins, in the order core lists them. A
// plugin's settings page is not one: it opens in that plugin's settings.
export function availablePluginPages(plugins: readonly PluginInfo[] | null): Array<PluginPageRef & { version: string; info: PluginPage }> {
  return (plugins ?? []).filter((plugin) => plugin.enabled).flatMap((plugin) => plugin.pages.filter((info) => !isSettingsPage(info)).map((info) => ({ plugin: plugin.id, page: info.id, version: plugin.version, info })))
}

export function findPluginPage(plugins: readonly PluginInfo[] | null, ref: PluginPageRef): (PluginPageRef & { version: string; info: PluginPage }) | null {
  return availablePluginPages(plugins).find((entry) => entry.plugin === ref.plugin && entry.page === ref.page) ?? null
}

// The page a plugin marks as its settings page, drawn in its settings dialog; only a running
// plugin's files are served, so a disabled one has none to show.
export function pluginSettingsPage(plugin: Pick<PluginInfo, 'enabled' | 'pages'>): PluginPage | null {
  return plugin.enabled ? plugin.pages.find(isSettingsPage) ?? null : null
}

// What a frame is made of: a page's files (wherever it is shown), or those of a view that draws
// itself (the two share a namespace of ids), by the version that is installed and the name to give
// the frame.
export function findFramedSurface(plugins: readonly PluginInfo[] | null, ref: PluginPageRef, locale: UiLocale): { version: string; label: string } | null {
  const plugin = (plugins ?? []).find((each) => each.enabled && each.id === ref.plugin)
  if (!plugin) return null
  const page = plugin.pages.find((each) => each.id === ref.page)
  if (page) return { version: plugin.version, label: pluginPageLabel(page, locale) }
  const view = plugin.views?.find((each) => each.id === ref.page && each.render === 'frame')
  return view ? { version: plugin.version, label: viewTitle(view, locale) } : null
}

export function pluginPageLabel(page: PluginPage, locale: UiLocale): string {
  return translatedText(page, locale).label || page.label
}

// Where a page keeps what it asked to between visits, on this computer.
export function pluginPageStateKey(ref: PluginPageRef): string {
  return `antumi.pluginPage:${ref.plugin}:${ref.page}`
}

// A page left stays loaded, hidden, for a while: coming back within it finds the page as it was.
// Past that, or past the few kept, it is unloaded and starts afresh from its saved state.
export const PLUGIN_PAGE_KEEP_MS = 10 * 60_000
export const PLUGIN_PAGES_KEPT = 3
export type KeptPluginPage = PluginPageRef & { leftAt: number | null }

const same = (a: PluginPageRef, b: PluginPageRef) => a.plugin === b.plugin && a.page === b.page

// The pages to keep now, most recent first: the open one (if any) with leftAt null.
export function keptPluginPages(kept: readonly KeptPluginPage[], open: PluginPageRef | null, now: number): KeptPluginPage[] {
  const left = kept.filter((entry) => !open || !same(entry, open)).map((entry) => entry.leftAt === null ? { ...entry, leftAt: now } : entry)
  const fresh = left.filter((entry) => entry.leftAt !== null && now - entry.leftAt < PLUGIN_PAGE_KEEP_MS)
  return [...(open ? [{ plugin: open.plugin, page: open.page, leftAt: null }] : []), ...fresh].slice(0, PLUGIN_PAGES_KEPT)
}

// When the next kept page runs out of time, if one will.
export function nextPluginPageExpiry(kept: readonly KeptPluginPage[]): number | null {
  const times = kept.flatMap((entry) => entry.leftAt === null ? [] : [entry.leftAt + PLUGIN_PAGE_KEEP_MS])
  return times.length ? Math.min(...times) : null
}
