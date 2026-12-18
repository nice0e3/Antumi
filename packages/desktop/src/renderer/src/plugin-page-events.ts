import type { PluginEvent, PluginPageEvents, PluginPageSubscribed } from '@antumi/protocol'
import type { PluginPageRef } from './plugin-pages'

// The frames of one plugin page that are on screen, each wanting some events: core is told the
// union (plugins.subscribe) and nothing when none is left, and what it sends goes to those that
// asked for that event. One connection holds one subscription per page, so frames of the same
// page (a panel for each of two tasks, say) share it.
export type PageEventTransport = {
  subscribe(ref: PluginPageRef, events: string[]): Promise<PluginPageSubscribed & { unsupported?: boolean }>
  unsubscribe(ref: PluginPageRef): Promise<unknown>
}
export type PageEventHolder = {
  event(event: PluginEvent): void
  // What core will send of this holder's events and what it refused; unsupported: it cannot send any.
  subscribed(granted: string[], refused: string[], unsupported: boolean): void
}
type Held = { events: Set<string>; holder: PageEventHolder }
type Page = { ref: PluginPageRef; held: Set<Held>; sent: string; answer: (PluginPageSubscribed & { unsupported?: boolean }) | null; chain: Promise<void> }

const keyOf = (ref: PluginPageRef) => `${ref.plugin}\0${ref.page}`

export function createPageEventHub(transport: PageEventTransport) {
  const pages = new Map<string, Page>()

  const tell = (held: Held, answer: PluginPageSubscribed & { unsupported?: boolean }) => {
    const own = [...held.events]
    held.holder.subscribed(own.filter((name) => answer.granted.includes(name)), own.filter((name) => !answer.granted.includes(name)), answer.unsupported === true)
  }

  // Brings core to what the holders want now, one call after another so core ends where the last one said.
  const sync = (page: Page) => {
    const wanted = [...new Set([...page.held].flatMap((held) => [...held.events]))].sort()
    const signature = wanted.join(',')
    if (signature === page.sent) return
    page.sent = signature
    page.answer = null
    page.chain = page.chain.then(async () => {
      if (wanted.length === 0) {
        await transport.unsubscribe(page.ref).catch(() => {})
        if (pages.get(keyOf(page.ref)) === page && page.held.size === 0) pages.delete(keyOf(page.ref))
        return
      }
      const answer = await transport.subscribe(page.ref, wanted).catch((): PluginPageSubscribed => ({ granted: [], refused: wanted }))
      // Superseded while waiting: the later call tells the holders.
      if (page.sent !== signature) return
      page.answer = answer
      for (const held of page.held) tell(held, answer)
    })
  }

  return {
    // events: what this frame wants. update replaces it; release gives it up.
    hold(ref: PluginPageRef, events: readonly string[], holder: PageEventHolder): { update(events: readonly string[]): void; release(): void } {
      const key = keyOf(ref)
      let page = pages.get(key)
      if (!page) { page = { ref, held: new Set(), sent: '', answer: null, chain: Promise.resolve() }; pages.set(key, page) }
      const held: Held = { events: new Set(events), holder }
      page.held.add(held)
      const target = page
      // Joining a page already subscribed to all it wants: told what core said without asking again.
      sync(target)
      if (target.answer && target.sent === [...new Set([...target.held].flatMap((each) => [...each.events]))].sort().join(',')) tell(held, target.answer)
      return {
        update(next) { held.events = new Set(next); sync(target) },
        release() { target.held.delete(held); sync(target) }
      }
    },
    deliver(params: PluginPageEvents): void {
      const page = pages.get(keyOf({ plugin: params.plugin, page: params.page }))
      if (!page) return
      for (const held of [...page.held]) for (const event of params.events) if (held.events.has(event.name)) held.holder.event(event)
    },
    get size(): number { return pages.size }
  }
}
