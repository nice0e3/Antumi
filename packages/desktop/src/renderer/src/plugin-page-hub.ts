import { useCore } from './core-store'
import { onPluginPageEvents } from './plugin-page-event-bus'
import { createPageEventHub } from './plugin-page-events'

// The one hub of this window: its frames' subscriptions go over the current connection to core.
export const pluginPageHub = createPageEventHub({
  async subscribe(ref, events) {
    const rpc = useCore.getState().rpc
    // An older core has nothing to subscribe to: say so, so the page reports it plainly.
    if (!rpc?.features.includes('plugin-page-events')) return { granted: [], refused: events, unsupported: true }
    return rpc.call('plugins.subscribe', { id: ref.plugin, page: ref.page, events })
  },
  async unsubscribe(ref) {
    const rpc = useCore.getState().rpc
    if (rpc?.features.includes('plugin-page-events')) await rpc.call('plugins.unsubscribe', { id: ref.plugin, page: ref.page })
  }
})
onPluginPageEvents((events) => pluginPageHub.deliver(events))
