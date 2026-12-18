import { PLUGIN_PAGE_EVENTS_READ, type PluginPageSubscribed } from '@antumi/protocol'
import type { PluginEvents, PluginPageClient } from './plugin-events'
import { Rejection } from './rejection'

export type PluginPageConnection = PluginPageClient & { mobile?: unknown; reads?: ReadonlySet<string>; onClose(listener: () => void): () => void }

// plugins.subscribe and plugins.unsubscribe for one RPC server: a subscription belongs to the
// connection that made it and goes when it closes. Only a client that said it reads the events may
// subscribe, never a phone: core does not guess what a client can draw.
export function pluginPageEventMethods(pages: Pick<PluginEvents, 'subscribePage' | 'unsubscribePage' | 'dropClient'>) {
  const seen = new WeakSet<object>()
  return {
    subscribe(connection: PluginPageConnection, id: string, page: string, events: readonly string[]): PluginPageSubscribed {
      if (connection.mobile || !connection.reads?.has(PLUGIN_PAGE_EVENTS_READ)) throw new Rejection('plugins-unavailable', 'this client did not say it reads plugin page events')
      const result = pages.subscribePage(connection, id, page, events)
      if (!seen.has(connection)) {
        seen.add(connection)
        connection.onClose(() => pages.dropClient(connection))
      }
      return result
    },
    unsubscribe(connection: PluginPageConnection, id: string, page: string): void { pages.unsubscribePage(connection, id, page) }
  }
}
