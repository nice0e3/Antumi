import type { SourceDescriptor } from '@antumi/protocol'

// Every task source is a row of one settings page. A source is still addressed by its own id, so
// links from the inbox, the setup guide and the plugin page open the page with its row expanded.
export const SOURCES_SECTION = 'sources'

export const settingsSectionOf = (provider: string) => `source-${provider}`

export function sourceOfSettingsSection(id: string | null | undefined): string | null {
  return id?.startsWith('source-') ? id.slice('source-'.length) || null : null
}

// What finds a source's row in settings search: its name, its id and its settings' labels.
export function sourceSearchTerms(source: Pick<SourceDescriptor, 'name' | 'provider' | 'settings'>): string[] {
  return [source.name, source.provider, ...source.settings.map((field) => field.label)]
}
