import { isPinnedPluginEntry, type PluginDisplayIcon, type PluginInfo, type PluginMarketEntry } from '@antumi/protocol'
import { getLocale, t } from './i18n'

// Kinds as the index spells them (the manifest's contributes keys). One this version does not know
// is left out of the list rather than shown as a raw key.
const KIND_TEXT: Record<string, () => string> = {
  sources: () => t('PluginMarket.kindSources'),
  pages: () => t('PluginMarket.kindPages'),
  skills: () => t('PluginMarket.kindSkills'),
  chatCommands: () => t('PluginMarket.kindChatCommands'),
  mcpServers: () => t('PluginMarket.kindMcpServers'),
  pets: () => t('PluginMarket.kindPets')
}

export function contributesLabels(kinds: readonly string[]): string[] {
  return kinds.flatMap((kind) => {
    const label = Object.hasOwn(KIND_TEXT, kind) ? KIND_TEXT[kind] : undefined
    return label ? [label()] : []
  })
}

// Scanned means this exact version was scanned on that day; an unpinned entry never was.
export type MarketStatus = { kind: 'scanned'; version: string; at: string } | { kind: 'unscanned' }

export function marketStatus(entry: PluginMarketEntry): MarketStatus {
  return isPinnedPluginEntry(entry) ? { kind: 'scanned', version: entry.version, at: entry.scanned.at } : { kind: 'unscanned' }
}

export function statusText(status: MarketStatus): string {
  return status.kind === 'scanned' ? t('PluginMarket.scanned', { version: status.version }) : t('PluginMarket.unscanned')
}

export type MarketRow = {
  id: string
  name: string
  author: string
  description: string
  kinds: string[]
  // Only a scanned entry says whether it holds code.
  code: boolean | null
  status: MarketStatus
  installed: boolean
  // The manifest's own, as the index copied it; absent from entries the app's snapshot holds.
  icon: PluginDisplayIcon | null
  entry: PluginMarketEntry
}

const entryAuthor = (entry: PluginMarketEntry): string => isPinnedPluginEntry(entry) ? entry.author : entry.repository.split('/')[0] ?? entry.repository

// Sorted by name and nothing else: the market does not rank. A query matches name, description
// (in the interface language) and author; installedOnly keeps what is installed.
export function marketRows(entries: readonly PluginMarketEntry[], installedIds: ReadonlySet<string>, query = '', installedOnly = false): MarketRow[] {
  const en = getLocale() === 'en'
  const needle = query.trim().toLocaleLowerCase()
  return entries
    .map((entry): MarketRow => ({
      id: entry.id, name: entry.name, author: entryAuthor(entry), description: en ? entry.descriptionEn : entry.description,
      kinds: isPinnedPluginEntry(entry) ? contributesLabels(entry.contributes) : [], code: isPinnedPluginEntry(entry) ? entry.code : null, status: marketStatus(entry), installed: installedIds.has(entry.id), icon: isPinnedPluginEntry(entry) ? entry.icon ?? null : null, entry
    }))
    .filter((row) => !installedOnly || row.installed)
    .filter((row) => !needle || [row.name, row.description, row.author].some((text) => text.toLocaleLowerCase().includes(needle)))
    .sort((a, b) => a.name.localeCompare(b.name, getLocale()) || a.id.localeCompare(b.id))
}

// An installed plugin's mark: scanned when it runs the market's scanned release, else unscanned,
// whatever it holds, as the install dialog said. One loaded from its author's directory is the
// author's own and is marked as in development instead.
export function installedStatus(plugin: Pick<PluginInfo, 'scanned' | 'dev'>): MarketStatus | null {
  if (plugin.scanned) return { kind: 'scanned', version: plugin.scanned.version, at: plugin.scanned.at }
  return plugin.dev ? null : { kind: 'unscanned' }
}

export function flagReason(plugin: Pick<PluginInfo, 'flagged'>): string | null {
  if (!plugin.flagged) return null
  return getLocale() === 'en' ? plugin.flagged.reasonEn : plugin.flagged.reason
}
