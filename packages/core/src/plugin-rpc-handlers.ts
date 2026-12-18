import type { PluginBadges } from './plugin-badges'
import type { PluginEvents } from './plugin-events'
import type { PluginOrigins } from './plugin-origins'
import { pluginPageEventMethods } from './plugin-page-events'
import type { PluginPromptContext } from './plugin-prompt-context'
import type { PluginService } from './plugin-service'
import { Rejection } from './rejection'
import type { RpcHandlers } from './rpc-server'

const OK = { ok: true } as const

// What core's RPC layer reads of a running plugin system, each absent where core runs without it.
export type PluginRpcParts = {
  // Marks the messages plugins sent (Task/Conversation/ChatItem plugin).
  origins?: Pick<PluginOrigins, 'decorate'>
  // The badges plugins put on tasks and conversations (feature plugin-badges).
  badges?: Pick<PluginBadges, 'list'>
  // Live events for a visible plugin page (feature plugin-page-events).
  pages?: Pick<PluginEvents, 'subscribePage' | 'unsubscribePage' | 'dropClient'>
  // Context plugins add to a message a person sends (feature plugin-prompt-context).
  promptContext?: Pick<PluginPromptContext, 'prepare'>
}

export type PluginRpcMethod = Extract<keyof RpcHandlers, `plugins.${string}`>

// Whether hello offers a plugin feature; true for every feature that is not one.
export function pluginFeatureReady(feature: string, plugins: PluginService | undefined, parts: PluginRpcParts | undefined): boolean {
  return (!['plugins', 'plugin-recommendations', 'plugin-packages', 'plugin-pages', 'plugin-packs', 'plugin-access', 'plugin-market', 'plugin-dev', 'plugin-version-inspect'].includes(feature) || Boolean(plugins)) &&
    (!['plugin-host', 'plugin-settings', 'plugin-events', 'plugin-commands', 'plugin-views', 'plugin-chat-cards'].includes(feature) || Boolean(plugins?.hostReady())) &&
    (feature !== 'plugin-page-events' || Boolean(plugins?.hostReady() && parts?.pages)) &&
    (feature !== 'plugin-badges' || Boolean(plugins?.hostReady() && parts?.badges)) &&
    (feature !== 'plugin-mentions' || Boolean(plugins?.hostReady())) &&
    (feature !== 'plugin-prompt-context' || Boolean(plugins?.hostReady() && parts?.promptContext))
}

// The plugins.* methods, merged into core's handler table.
export function pluginRpcHandlers(plugins: PluginService | undefined, parts: PluginRpcParts | undefined): Pick<RpcHandlers, PluginRpcMethod> {
  const pageEvents = parts?.pages && pluginPageEventMethods(parts.pages)
  const badges = parts?.badges
  const pluginService = () => {
    if (!plugins) throw new Rejection('plugins-unavailable', '当前 core 不支持插件')
    return plugins
  }
  return {
    'plugins.recommended': () => pluginService().recommended(),
    'plugins.installRecommended': ({ id }) => pluginService().installRecommended(id),
    'plugins.market': ({ refresh }) => pluginService().market(refresh),
    'plugins.installMarket': ({ id, acceptAccess, approval }) => pluginService().installMarket(id, acceptAccess, approval),
    'plugins.list': () => pluginService().list(),
    'plugins.checkUpdates': ({ refresh }) => pluginService().checkUpdates(refresh),
    'plugins.install': ({ source, acceptAccess, approval }) => pluginService().install(source, acceptAccess, approval),
    'plugins.inspect': ({ source }) => pluginService().inspect(source),
    'plugins.githubPackages': ({ repository }) => pluginService().githubPackages(repository),
    'plugins.update': ({ id, acceptAccess, approval }) => pluginService().update(id, acceptAccess, approval),
    'plugins.setEnabled': ({ id, enabled }) => pluginService().setEnabled(id, enabled),
    'plugins.installDev': ({ path }) => pluginService().installDev(path),
    'plugins.inspectDev': ({ path }) => pluginService().inspectDev(path),
    'plugins.resumeEvents': ({ id }) => pluginService().resumeEvents(id),
    'plugins.resumePromptContext': ({ id }) => pluginService().resumePromptContext(id),
    'plugins.reloadDev': ({ id }) => pluginService().reloadDev(id),
    'plugins.inspectVersion': ({ id, version }) => pluginService().inspectVersion(id, version),
    'plugins.rollback': ({ id, version, acceptAccess, approval }) => pluginService().rollback(id, version, acceptAccess, approval),
    'plugins.uninstall': async ({ id, deleteData }) => { await pluginService().uninstall(id, deleteData); return OK },
    'plugins.pageFiles': ({ id, page }) => pluginService().pageFiles(id, page),
    'plugins.styleFiles': ({ id }) => pluginService().styleFiles(id),
    'plugins.pageCall': ({ id, page, method, params, locale }, connection) => pluginService().pageCall(id, page, method, params, (tabId) => connection.notify('browser.showTab', { tabId }), locale),
    'plugins.subscribe': ({ id, page, events }, connection) => {
      if (!pageEvents) throw new Rejection('plugins-unavailable')
      return pageEvents.subscribe(connection, id, page, events)
    },
    'plugins.unsubscribe': ({ id, page }, connection) => { pageEvents?.unsubscribe(connection, id, page); return OK },
    'plugins.settings': ({ id }) => pluginService().settings(id),
    'plugins.command': ({ id, command, args, locale }) => pluginService().command(id, command, args, locale),
    'plugins.saveSettings': ({ id, values }) => pluginService().saveSettings(id, values),
    'plugins.view': ({ id, view, target, locale }) => pluginService().view(id, view, target, locale),
    'plugins.mention': ({ id, locale, ...request }) => pluginService().mention(id, request, locale),
    'plugins.badges': () => {
      if (!badges) throw new Rejection('plugins-unavailable')
      return { badges: badges.list() }
    }
  }
}
