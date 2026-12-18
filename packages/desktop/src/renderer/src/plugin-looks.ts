import { create } from 'zustand'
import { t } from './i18n'
import type { PaletteValueProblem, PluginInfo, RpcParams, RpcResult } from '@antumi/protocol'
import { MarkdownThemeManifest, markdownThemeSelection, type MarkdownThemeChoice } from './markdown-theme-packs'
import { readPluginPalette, type PluginPalette } from './plugin-palettes'
import { pluginName } from './plugin-name'
import { setPreference, usePreferences } from './preferences'

// The Markdown themes and palettes enabled plugins ship (feature plugin-styles). They are not the
// user's: never saved with the preferences, gone with the plugin, and the choice of one that is gone
// falls back to the default. Core serves the files (plugins.styleFiles); this client holds them.
// Why a file was not taken: the tokens a palette lacks or should not have, or the checker's own words.
export type LookRefusal = { missing?: readonly string[]; unknown?: readonly string[]; value?: { problem: PaletteValueProblem; value: string }; duplicateId?: string; detail?: string }
export type RefusedLook = { plugin: string; pluginName: string; path: string; kind: 'theme' | 'palette'; reason: LookRefusal }
type Looks = {
  // The plugins whose files are held, by id, with the version they were fetched at.
  held: Readonly<Record<string, string>>
  themes: readonly MarkdownThemeChoice[]
  palettes: readonly PluginPalette[]
  refused: readonly RefusedLook[]
}
export const usePluginLooks = create<Looks>()(() => ({ held: {}, themes: [], palettes: [], refused: [] }))

const declaresLooks = (plugin: PluginInfo) => (plugin.contributions ?? []).some((item) => item.kind === 'markdownTheme' || item.kind === 'palette')

// Which plugins' files to fetch and whose to drop, given what is held and the plugins as core lists
// them. Only an enabled plugin that declares looks has its files here; one already held at the same
// version is not fetched again, so the cost follows what changed.
export function planLooksSync(held: Readonly<Record<string, string>>, plugins: readonly PluginInfo[], supported: boolean): { fetch: PluginInfo[]; drop: string[] } {
  const wanted = supported ? plugins.filter((plugin) => plugin.enabled && !plugin.problem && declaresLooks(plugin)) : []
  return {
    // A dev plugin's files change under the same version, so it is asked again each time.
    fetch: wanted.filter((plugin) => plugin.dev || held[plugin.id] !== plugin.version),
    drop: Object.keys(held).filter((id) => !wanted.some((plugin) => plugin.id === id))
  }
}

type Choice = { markdownTheme: string; pluginPalette: string | null }
const pluginOf = (selection: string): string | null => /^plugin:([a-z][a-z0-9.-]*):/.exec(selection)?.[1] ?? null

// What a saved choice becomes once the plugins are known: a plugin's theme or palette whose plugin
// is not on, or which an enabled plugin no longer has, goes back to the default. One whose plugin is
// on but whose files are not here yet is kept, or every start would forget it.
export function looksFallback(choice: Choice, plugins: readonly PluginInfo[], looks: { held: Looks['held']; themes: readonly { id: string; plugin?: { id: string } }[]; palettes: readonly { selection: string }[] }): { markdownTheme?: 'default'; pluginPalette?: null; palette?: 'terracotta' } {
  const gone = (selection: string, present: boolean) => {
    const plugin = pluginOf(selection)
    if (plugin === null) return false
    const on = plugins.some((each) => each.id === plugin && each.enabled && !each.problem && declaresLooks(each))
    return !on || (plugin in looks.held && !present)
  }
  const result: ReturnType<typeof looksFallback> = {}
  if (gone(choice.markdownTheme, looks.themes.some((theme) => markdownThemeSelection(theme) === choice.markdownTheme))) result.markdownTheme = 'default'
  if (choice.pluginPalette !== null && gone(choice.pluginPalette, looks.palettes.some((palette) => palette.selection === choice.pluginPalette))) {
    result.pluginPalette = null
    result.palette = 'terracotta'
  }
  return result
}

type Fetcher = { features: readonly string[]; call<M extends 'plugins.styleFiles'>(method: M, params: RpcParams<M>): Promise<RpcResult<M>> }

let generation = 0
// Brings what is held in line with the plugin list. Quiet on failure: a plugin whose files could
// not be fetched shows nothing new now and is asked again at the next change of the list.
export async function syncPluginLooks(plugins: readonly PluginInfo[], rpc: Fetcher | null): Promise<void> {
  const supported = Boolean(rpc?.features.includes('plugin-styles'))
  const current = usePluginLooks.getState()
  const { fetch, drop } = planLooksSync(current.held, plugins, supported)
  const mine = ++generation
  type Fetched = { key: string; themes: MarkdownThemeChoice[]; palettes: PluginPalette[]; refused: RefusedLook[] }
  const fetched = new Map<string, Fetched>()
  if (rpc) {
    await Promise.all(fetch.map(async (plugin) => {
      try {
        const files = await rpc.call('plugins.styleFiles', { id: plugin.id })
        const owner = { id: plugin.id, name: pluginName(plugin) }
        const entry: Fetched = { key: plugin.version, themes: [], palettes: [], refused: [] }
        for (const { path, theme } of files.themes) {
          const parsed = MarkdownThemeManifest.safeParse(theme)
          if (parsed.success) entry.themes.push({ ...parsed.data, id: path, plugin: owner })
          else entry.refused.push({ plugin: owner.id, pluginName: owner.name, path, kind: 'theme', reason: { detail: parsed.error.issues[0]?.message ?? 'invalid' } })
        }
        for (const { path, palette } of files.palettes) {
          const read = readPluginPalette(palette, owner, path)
          if ('palette' in read && !entry.palettes.some((each) => each.id === read.palette.id)) entry.palettes.push(read.palette)
          else entry.refused.push({ plugin: owner.id, pluginName: owner.name, path, kind: 'palette', reason: 'palette' in read ? { duplicateId: read.palette.id } : { ...(read.missing ? { missing: read.missing } : {}), ...(read.unknown ? { unknown: read.unknown } : {}), ...(read.value ? { value: read.value } : {}), ...(read.missing || read.unknown || read.value ? {} : { detail: read.problem }) } })
        }
        fetched.set(plugin.id, entry)
      } catch {
        // Asked again at the next change.
      }
    }))
  }
  // A newer list came while these were on their way: it decides.
  if (mine !== generation) return
  const dropped = new Set([...drop, ...fetched.keys()])
  const after = usePluginLooks.getState()
  usePluginLooks.setState({
    held: { ...Object.fromEntries(Object.entries(after.held).filter(([id]) => !dropped.has(id))), ...Object.fromEntries([...fetched].map(([id, entry]) => [id, entry.key])) },
    themes: [...after.themes.filter((theme) => !theme.plugin || !dropped.has(theme.plugin.id)), ...[...fetched.values()].flatMap((entry) => entry.themes)],
    palettes: [...after.palettes.filter((palette) => !dropped.has(palette.plugin)), ...[...fetched.values()].flatMap((entry) => entry.palettes)],
    refused: [...after.refused.filter((item) => !dropped.has(item.plugin)), ...[...fetched.values()].flatMap((entry) => entry.refused)]
  })
  // With the feature off nothing says the saved choice is gone, only that it cannot be shown.
  if (!supported) return
  const choice = usePreferences.getState()
  const fallback = looksFallback(choice, plugins, usePluginLooks.getState())
  if (fallback.markdownTheme) setPreference('markdownTheme', fallback.markdownTheme)
  if (fallback.pluginPalette === null) setPreference('pluginPalette', null)
  if (fallback.palette) setPreference('palette', fallback.palette)
}

// A refusal in words, for the settings that list what a plugin shipped and could not be used.
export function refusalText(refused: RefusedLook): string {
  const { missing, unknown, value, duplicateId, detail } = refused.reason
  if (duplicateId) return t('PluginLooks.duplicateId', { id: duplicateId })
  if (value) return t(value.problem === 'too-long' ? 'PluginLooks.valueTooLong' : 'PluginLooks.valueNotColour', { value: value.value })
  if (missing) return t('PluginLooks.missingTokens', { tokens: missing.join(' ') })
  if (unknown) return t('PluginLooks.unknownTokens', { tokens: unknown.join(' ') })
  return detail ?? ''
}

// For the request popup and the pet window, which hold no plugin list of their own: they wear the
// palette the main window saved, so a plugin's is fetched here, and only while one is chosen.
export function followPluginPalette(rpc: Fetcher & { on(method: 'plugins.changed', listener: (params: { plugins: PluginInfo[] }) => void): void; call(method: 'plugins.list', params: Record<string, never>): Promise<PluginInfo[]>; call(method: 'plugins.styleFiles', params: RpcParams<'plugins.styleFiles'>): Promise<RpcResult<'plugins.styleFiles'>>; closed: Promise<unknown> }): void {
  if (!rpc.features.includes('plugins') || !rpc.features.includes('plugin-styles')) return
  // Not synced before the list is known: an empty list would read as the plugin being gone.
  let plugins: PluginInfo[] | null = null
  const sync = () => { if (plugins) void syncPluginLooks(usePreferences.getState().pluginPalette === null ? [] : plugins, rpc) }
  rpc.on('plugins.changed', (changed) => { plugins = changed.plugins; sync() })
  void rpc.call('plugins.list', {}).then((listed) => { plugins ??= listed; sync() }).catch(() => {})
  const stop = usePreferences.subscribe((next, previous) => { if (next.pluginPalette !== previous.pluginPalette) sync() })
  void rpc.closed.then(stop)
}
