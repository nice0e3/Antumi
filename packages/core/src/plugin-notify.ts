import { randomUUID } from 'node:crypto'
import { PLUGIN_NOTIFICATIONS_READ, type Conversation, type PluginNotification, type Task } from '@antumi/protocol'
import type { PluginHostHandlers } from './plugin-host'
import type { PluginRateLimits } from './plugin-rate-limits'
import { notFound } from './plugin-refusal'
import { pluginVisibleConversation } from './plugin-targets'

// A client as notify reaches it: a phone is never told, nor a client that did not say it reads
// plugins.notification.
export type PluginNotifyClient = { mobile?: unknown; reads?: ReadonlySet<string>; notify(name: 'plugins.notification', params: PluginNotification): void }

export function pluginNotificationReaders<C extends PluginNotifyClient>(clients: Iterable<C>): C[] {
  return pluginReaders(clients, PLUGIN_NOTIFICATIONS_READ)
}

// The clients told what plugins show (notifications, views, badges): those that said they read it,
// never a phone.
export function pluginReaders<C extends { mobile?: unknown; reads?: ReadonlySet<string> }>(clients: Iterable<C>, read: string): C[] {
  return [...clients].filter((client) => !client.mobile && client.reads?.has(read))
}

export type PluginNotifyDeps = {
  clients(): Iterable<PluginNotifyClient>
  task(id: string): Task | null
  conversation(id: string): Conversation
  limits: Pick<PluginRateLimits, 'take'>
  now?(): number
}

export function pluginNotifyMethods(deps: PluginNotifyDeps): PluginHostHandlers {
  return {
    'notify': async ({ title, body, open }, { manifest }) => {
      // What a click opens must be there, and the plugin's to see.
      if (open?.kind === 'task' && !deps.task(open.id)) throw notFound(`任务 ${open.id}`)
      if (open?.kind === 'conversation') await pluginVisibleConversation(open.id, deps.conversation)
      deps.limits.take(manifest.id, 'notification')
      const notification: PluginNotification = { id: randomUUID(), plugin: manifest.id, title, body, open: open ?? null, at: deps.now?.() ?? Date.now() }
      const readers = pluginNotificationReaders(deps.clients())
      for (const client of readers) client.notify('plugins.notification', notification)
      return { shown: readers.length }
    }
  }
}
