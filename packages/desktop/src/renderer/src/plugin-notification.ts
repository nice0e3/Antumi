import type { PluginInfo, PluginNotification } from '@antumi/protocol'
import type { Notice } from './attention'
import { pluginOwnerName } from './plugin-owner-name'

// A plugin's notification as the system shows one: titled by the plugin's name, so it is never
// taken for Antumi's own; its click opens the task or conversation it named.
export function pluginNotice(notification: Pick<PluginNotification, 'plugin' | 'title' | 'body' | 'open'>, plugins: readonly PluginInfo[] | null): Notice {
  const plugin = pluginOwnerName(plugins, notification.plugin)
  const { open } = notification
  return {
    title: `${plugin} · ${notification.title}`,
    body: notification.body,
    target: open?.kind === 'task' ? { kind: 'task', id: open.id } : open?.kind === 'conversation' ? { kind: 'conversation', id: open.id } : { kind: 'none' }
  }
}
