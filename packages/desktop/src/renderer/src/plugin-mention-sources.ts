import type { PastedTextOrigin, PluginInfo, PluginMentionItem, PluginMentionResolved, PluginMentionSource, RpcParams } from '@antumi/protocol'
import { pluginName } from './plugin-name'

// One `@` source of an enabled plugin, as a category of the composer's menu after the built-in ones.
export type PluginMentionTab = {
  group: `plugin:${string}`
  plugin: string
  pluginName: string
  source: string
  label: string
  // Only a plugin that may read conversations is told which one is being written in.
  readsConversations: boolean
}

export const isPluginMentionGroup = (group: string): group is `plugin:${string}` => group.startsWith('plugin:')

export function pluginMentionTabs(plugins: readonly PluginInfo[] | null, locale: string): PluginMentionTab[] {
  return (plugins ?? []).filter((plugin) => plugin.enabled && !plugin.problem).flatMap((plugin) => (plugin.mentions ?? []).map((source: PluginMentionSource) => ({
    group: `plugin:${plugin.id}:${source.id}` as const,
    plugin: plugin.id,
    pluginName: pluginName(plugin),
    source: source.id,
    label: (locale === 'en' ? source.translations?.en.label : undefined) ?? source.label,
    readsConversations: (plugin.access?.antumi ?? []).some((grant) => grant.scope === 'conversations:read')
  })))
}

export function pluginMentionSearch(tab: PluginMentionTab, query: string, conversationId: string | null | undefined, locale: 'zh-CN' | 'en'): RpcParams<'plugins.mention'> {
  return { id: tab.plugin, source: tab.source, action: 'search', query, locale, ...(tab.readsConversations && conversationId ? { conversationId } : {}) }
}

export function pluginMentionResolve(tab: PluginMentionTab, item: PluginMentionItem, conversationId: string | null | undefined, locale: 'zh-CN' | 'en'): RpcParams<'plugins.mention'> {
  return { id: tab.plugin, source: tab.source, action: 'resolve', item: item.id, locale, ...(tab.readsConversations && conversationId ? { conversationId } : {}) }
}

export function pluginMentionOrigin(tab: PluginMentionTab, item: PluginMentionItem, resolved: PluginMentionResolved): PastedTextOrigin {
  return { plugin: tab.plugin, title: resolved.title, source: tab.source, item: item.id, ...(resolved.url ? { url: resolved.url } : {}) }
}
