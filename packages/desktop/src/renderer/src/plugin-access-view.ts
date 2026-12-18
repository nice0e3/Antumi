import { pluginAccessScopeText, type PluginAccess, type PluginAccessAdded, PluginAccessGrant, PluginAccessScope, PluginContribution, PluginContributionKind, PluginSkipped } from '@antumi/protocol'
import { getLocale, t, type MessageKey } from './i18n'

export function scopeText(scope: PluginAccessScope): string {
  return pluginAccessScopeText(scope, getLocale())
}

export type AccessLine = { id: string; text: string; why?: string }
// antumi is enforced by core; declared is the plugin's own word, which Antumi does not hold it to;
// brings, of what a version adds, is code and MCP servers, which Antumi runs or hands its agents.
export type AccessView = { antumi: AccessLine[]; declared: AccessLine[]; brings: AccessLine[] }

function reason(grant: PluginAccessGrant): string | undefined {
  return (getLocale() === 'en' ? grant.translations?.en.why : undefined) ?? grant.why
}

export function accessView(access: PluginAccess | PluginAccessAdded): AccessView {
  const added: Partial<PluginAccessAdded> = access
  return {
    antumi: access.antumi.map((grant) => {
      const why = reason(grant)
      return { id: grant.scope, text: scopeText(grant.scope), ...(why ? { why } : {}) }
    }),
    declared: [
      ...access.network.map((origin) => ({ id: `network:${origin}`, text: t('PluginAccess.site', { origin }) })),
      ...(access.networkFromSettings ? [{ id: 'network-settings', text: t('PluginAccess.siteFromSettings') }] : []),
      ...access.files.map((file) => ({ id: `file:${file.mode}:${file.path}`, text: t(file.mode === 'write' ? 'PluginAccess.fileWrite' : 'PluginAccess.fileRead', { path: file.path }) })),
      ...access.processes.map((name) => ({ id: `process:${name}`, text: t('PluginAccess.process', { name }) }))
    ],
    brings: [
      ...(added.code ? [{ id: 'code', text: t('PluginAccess.addedCode') }] : []),
      ...(added.mcpServers ?? []).map((server) => ({ id: `mcp:${server.name}`, text: server.url ? t('PluginAccess.addedMcpRemote', { name: server.name, url: server.url }) : t('PluginAccess.addedMcpScript', { name: server.name }) }))
    ]
  }
}

// One line for a collapsed row. No list at all is not the same as an empty one: a plugin that never
// declared one may reach anything.
export function accessSummary(access: PluginAccess | undefined): string {
  if (!access) return t('PluginAccess.missing')
  const antumi = access.antumi.length === 0 ? t('PluginAccess.antumiNone') : t('PluginAccess.antumiCount', { count: access.antumi.length })
  const parts = [
    access.network.length > 0 ? t('PluginAccess.siteCount', { count: access.network.length }) : '',
    access.networkFromSettings ? t('PluginAccess.siteFromSettingsShort') : '',
    access.files.length > 0 ? t('PluginAccess.fileCount', { count: access.files.length }) : '',
    access.processes.length > 0 ? t('PluginAccess.processCount', { count: access.processes.length }) : ''
  ].filter(Boolean)
  return `${antumi} · ${parts.length === 0 ? t('PluginAccess.declaredNone') : t('PluginAccess.declaredSome', { parts: parts.join(t('PluginAccess.listSeparator')) })}`
}

const KIND_TEXT = {
  skill: 'PluginAccess.kindSkill',
  chatCommand: 'PluginAccess.kindChatCommand',
  mcpServer: 'PluginAccess.kindMcpServer',
  pet: 'PluginAccess.kindPet',
  markdownTheme: 'PluginAccess.kindMarkdownTheme',
  palette: 'PluginAccess.kindPalette'
} as const satisfies Record<PluginContributionKind, MessageKey>

export type ContributionRow = { id: string; kind: string; name: string; skipped?: string }

// A skill, pet, theme or palette is declared by its package path, which is not what a person calls
// it. A skill's name is its folder's; `known` supplies the name a pet, theme or palette has when it is there.
export function contributionRows(contributions: readonly PluginContribution[], skipped: readonly PluginSkipped[] = [], known?: (item: PluginContribution) => string | undefined): ContributionRow[] {
  return contributions.map((item) => {
    const why = skipped.find((entry) => entry.kind === item.kind && entry.name === item.name)?.reason
    const name = item.kind === 'skill' || item.kind === 'pet' || item.kind === 'markdownTheme' || item.kind === 'palette' ? known?.(item) ?? item.name.split('/').filter(Boolean).pop() ?? item.name : item.name
    return { id: `${item.kind}:${item.name}`, kind: t(KIND_TEXT[item.kind]), name, ...(why !== undefined ? { skipped: why } : {}) }
  })
}
