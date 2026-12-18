import {
  MAX_PLUGIN_PAGE_SUBSCRIPTIONS, PLUGIN_EVENT_SCOPES, PLUGIN_PAGE_EVENTS_BATCH_MS, PluginEvent, PluginEventName,
  type PluginEventData, type PluginManifest, type PluginPageEvents, type PluginPageSubscribed
} from '@antumi/protocol'
import { EventBreaker, PluginEventQueue, type QueueItem } from './plugin-event-queue'
import { pluginVisible, type PluginVisibleFields } from './plugin-targets'
import { PluginSchedules } from './plugin-schedules'
import { Rejection } from './rejection'

export const MAX_EVENT_PROCESSES = 4
// A plugin's uninstall waits this long for its plugin.uninstalling and no longer.
export const UNINSTALLING_WAIT_MS = 5000

// events: the manifest's events its backend handles, once a start has said (handshake events);
// undefined until then, when it may handle any.
export type PluginEventTarget = { id: string; manifest: PluginManifest; features: readonly string[] | undefined; events?: readonly string[] }

// Whether a manifest lists an event and its access list holds the scope the event needs.
function permitted(manifest: PluginManifest, name: PluginEventName): boolean {
  if (!manifest.contributes.events?.includes(name)) return false
  const scope = PLUGIN_EVENT_SCOPES[name]
  return !scope || Boolean(manifest.access?.antumi.some((grant) => grant.scope === scope))
}

// Who an event reaches: enabled plugins whose manifest lists it, whose access list holds the scope
// it needs, and whose SDK did not say it takes no events, or not this one, which only its pages
// hear (features unknown, for one not started yet, counts as might: its first call finds out).
export function subscriptions(targets: readonly PluginEventTarget[]): Map<PluginEventName, readonly string[]> {
  const table = new Map<PluginEventName, string[]>()
  for (const { id, manifest, features, events } of targets) {
    if (features && !features.includes('event')) continue
    for (const name of manifest.contributes.events ?? []) {
      if (!permitted(manifest, name) || (events && !events.includes(name))) continue
      table.set(name, [...(table.get(name) ?? []), id])
    }
  }
  return table
}

// What a tap says of the event, once it is known someone hears it. key: which object it is about,
// as events of one name and key collapse while they wait. conversation: what it is about, held to
// what a plugin could read. skip: the plugin whose own action caused it, which is not told.
// same: what the object looks like now; the event is left out when it is what the last one said
// (a refresh that changed nothing worth telling).
export type PluginEventSpec<N extends PluginEventName> = { key: string; data: PluginEventData<N>; conversation?: PluginVisibleFields | null; skip?: string | null; same?: string }
const MAX_SIGNATURES = 1000

// What events need of the plugin service: who runs, and a call into a plugin's backend (with its
// context and the host attached). changed: its listing changed, which carries eventsPaused.
export type PluginEventHost = {
  targets(): PluginEventTarget[]
  // An enabled plugin's manifest, running or not: a page's subscription never starts a process.
  manifestOf(id: string): PluginManifest | null
  deliverEvents(id: string, events: PluginEvent[], signal?: AbortSignal): Promise<void>
  deliverSchedule(id: string, schedule: string): Promise<void>
  changed(): void
}
type PluginState = { queue: PluginEventQueue; running: boolean; breaker: EventBreaker }

// A client as a page's events reach it: the connection that subscribed, and no other.
export type PluginPageClient = { notify(name: 'plugins.pageEvents', params: PluginPageEvents): void }
// What one visible page wants, by client and page: its events wait here and go out in batches.
type PageSubscription = {
  client: PluginPageClient; plugin: string; page: string; names: Set<PluginEventName>
  queue: PluginEventQueue; timer: ReturnType<typeof setTimeout> | null; sentAt: number
}
// Who an event reaches: plugin backends (by id) and visible pages, in one table so emit stays one lookup.
type Listeners = { backends: readonly string[]; pages: readonly PageSubscription[] }
// A page lifecycle event is for the plugin's own backend: a page has no use for them.
const PAGE_EVENTS_EXCLUDED = new Set<string>(['plugin.installed', 'plugin.updated', 'plugin.uninstalling'])

// Events and schedules on their way to plugins (docs/PLUGIN-SYSTEM-PLAN.md, 事件). Core calls emit
// where it already knows a thing happened; with no plugin listening that is one map lookup. Each
// plugin has a queue and one process at a time, the plugins together a few. What waits is kept in
// memory only: a restart drops it, and a plugin that must not miss anything reconciles in a schedule.
export class PluginEvents {
  private backends = new Map<PluginEventName, readonly string[]>()
  private pageSubscriptions = new Map<PluginPageClient, Map<string, PageSubscription>>()
  private table = new Map<PluginEventName, Listeners>()
  private readonly states = new Map<string, PluginState>()
  private readonly ready = new Set<string>()
  private running = 0
  private readonly signatures = new Map<string, string>()
  private readonly schedules: PluginSchedules

  constructor(
    private readonly host: PluginEventHost,
    private readonly now: () => number = () => Date.now(),
    private readonly log: (line: string) => void = (line) => console.error(`[antumi-core] ${line}`),
    private readonly uninstallWaitMs = UNINSTALLING_WAIT_MS
  ) {
    this.schedules = new PluginSchedules((plugin, schedule) => this.schedule(plugin, schedule), now)
  }

  // For when the plugins change: who hears what, and which schedules run. Not on each emit.
  rebuild(): void {
    const targets = this.host.targets()
    this.backends = subscriptions(targets)
    this.schedules.rebuild(targets)
    // A plugin that went (disabled, removed) or changed what it may hear takes its pages' share with it.
    for (const sub of [...this.pages()]) {
      const manifest = this.host.manifestOf(sub.plugin)
      for (const name of sub.names) if (!manifest || !permitted(manifest, name)) sub.names.delete(name)
      if (sub.names.size === 0) this.dispose(sub)
    }
    this.reindex()
    const present = new Set(targets.map((target) => target.id))
    for (const [id, state] of this.states) {
      if (present.has(id)) continue
      if (!state.running) this.states.delete(id)
      state.queue.clear()
      this.ready.delete(id)
    }
  }

  close(): void {
    this.schedules.stop()
    for (const sub of [...this.pages()]) this.dispose(sub)
    this.backends = new Map()
    this.table = new Map()
    for (const state of this.states.values()) state.queue.clear()
    this.ready.clear()
  }

  // Whether a plugin hears of this event, for a tap that would otherwise look things up for no one.
  listening(name: PluginEventName): boolean { return this.table.has(name) }

  private *pages(): Iterable<PageSubscription> {
    for (const subs of this.pageSubscriptions.values()) yield* subs.values()
  }

  private reindex(): void {
    const table = new Map<PluginEventName, { backends: readonly string[]; pages: PageSubscription[] }>()
    for (const [name, backends] of this.backends) table.set(name, { backends, pages: [] })
    for (const sub of this.pages()) {
      for (const name of sub.names) {
        const entry = table.get(name) ?? { backends: [], pages: [] }
        entry.pages.push(sub)
        table.set(name, entry)
      }
    }
    this.table = table
  }

  // A visible page asks for events: the part its plugin's manifest and access list allow is
  // delivered to this client, replacing what the page asked before. No process is started.
  subscribePage(client: PluginPageClient, plugin: string, page: string, requested: readonly string[]): PluginPageSubscribed {
    const manifest = this.host.manifestOf(plugin)
    if (!manifest) throw new Rejection('plugin-not-found', '插件未启用')
    if (!manifest.contributes.pages.some((entry) => entry.id === page) && !manifest.contributes.views?.some((view) => view.id === page && view.render === 'frame')) {
      throw new Rejection('page-not-found', '插件未声明这个页面')
    }
    const granted: PluginEventName[] = []
    const refused: string[] = []
    for (const name of new Set(requested)) {
      const known = PluginEventName.safeParse(name)
      if (known.success && !PAGE_EVENTS_EXCLUDED.has(name) && permitted(manifest, known.data)) granted.push(known.data)
      else refused.push(name)
    }
    const key = `${plugin}|${page}`
    const own = this.pageSubscriptions.get(client)
    const existing = own?.get(key)
    if (granted.length === 0) {
      if (existing) { this.dispose(existing); this.reindex() }
      return { granted: [], refused }
    }
    if (existing) existing.names = new Set(granted)
    else {
      if ((own?.size ?? 0) >= MAX_PLUGIN_PAGE_SUBSCRIPTIONS) throw new Rejection('page-subscription-limit', `一个窗口最多同时订阅 ${MAX_PLUGIN_PAGE_SUBSCRIPTIONS} 个页面的事件`)
      const sub: PageSubscription = { client, plugin, page, names: new Set(granted), queue: new PluginEventQueue(), timer: null, sentAt: 0 }
      if (own) own.set(key, sub)
      else this.pageSubscriptions.set(client, new Map([[key, sub]]))
    }
    this.reindex()
    return { granted, refused }
  }

  unsubscribePage(client: PluginPageClient, plugin: string, page: string): void {
    const existing = this.pageSubscriptions.get(client)?.get(`${plugin}|${page}`)
    if (!existing) return
    this.dispose(existing)
    this.reindex()
  }

  // A connection closed: everything it subscribed goes.
  dropClient(client: PluginPageClient): void {
    const subs = this.pageSubscriptions.get(client)
    if (!subs) return
    for (const sub of [...subs.values()]) this.dispose(sub)
    this.reindex()
  }

  private dispose(sub: PageSubscription): void {
    if (sub.timer) clearTimeout(sub.timer)
    sub.timer = null
    sub.queue.clear()
    const own = this.pageSubscriptions.get(sub.client)
    own?.delete(`${sub.plugin}|${sub.page}`)
    if (own?.size === 0) this.pageSubscriptions.delete(sub.client)
  }

  // At most one notification per page per batch window, the events that came meanwhile together.
  private pushPage(sub: PageSubscription, item: QueueItem): void {
    const dropped = sub.queue.push(item)
    if (dropped > 0) this.log(`plugin ${sub.plugin} page ${sub.page}: its event queue is full, ${dropped} oldest dropped`)
    if (!sub.timer) this.arm(sub)
  }

  private arm(sub: PageSubscription): void {
    sub.timer = setTimeout(() => this.flush(sub), Math.max(0, sub.sentAt + PLUGIN_PAGE_EVENTS_BATCH_MS - this.now()))
    sub.timer.unref?.()
  }

  private flush(sub: PageSubscription): void {
    sub.timer = null
    // Held to what the page may hear now (rebuild prunes its names), not when the event was queued.
    const events = sub.queue.take().flatMap((item) => item.kind === 'event' && sub.names.has(item.event.name) ? [item.event] : [])
    if (events.length > 0) {
      sub.sentAt = this.now()
      try { sub.client.notify('plugins.pageEvents', { plugin: sub.plugin, page: sub.page, events }) }
      catch (error) { this.log(`plugin ${sub.plugin} page ${sub.page}: events could not be sent: ${error instanceof Error ? error.message : String(error)}`) }
    }
    if (sub.queue.size > 0) this.arm(sub)
  }

  emit<N extends PluginEventName>(name: N, make: () => PluginEventSpec<N> | null): void {
    const listeners = this.table.get(name)
    if (!listeners) return
    try {
      const spec = make()
      if (!spec || (spec.conversation && !pluginVisible(spec.conversation))) return
      const event = PluginEvent.parse({ name, at: this.now(), data: spec.data })
      const key = `${name}|${spec.key}`
      if (spec.same !== undefined) {
        if (this.signatures.get(key) === spec.same) return
        if (this.signatures.size >= MAX_SIGNATURES) this.signatures.clear()
        this.signatures.set(key, spec.same)
      }
      for (const id of listeners.backends) if (id !== spec.skip) this.enqueue(id, { kind: 'event', key, event })
      for (const sub of listeners.pages) if (sub.plugin !== spec.skip) this.pushPage(sub, { kind: 'event', key, event })
    } catch (error) { this.log(`plugin event ${name} could not be queued: ${error instanceof Error ? error.message : String(error)}`) }
  }

  // To one plugin, the one it is about: plugin.installed and plugin.updated.
  lifecycle<N extends 'plugin.installed' | 'plugin.updated'>(id: string, name: N, data: PluginEventData<N>): void {
    if (!this.backends.get(name)?.includes(id)) return
    try { this.enqueue(id, { kind: 'event', key: `${name}|${id}`, event: PluginEvent.parse({ name, at: this.now(), data }) }) }
    catch (error) { this.log(`plugin event ${name} could not be queued: ${error instanceof Error ? error.message : String(error)}`) }
  }

  // Before the plugin goes: delivered at once, outside the queue (it is being removed, so what
  // waits is moot), and waited for no longer than UNINSTALLING_WAIT_MS.
  async uninstalling(id: string): Promise<void> {
    const state = this.states.get(id)
    if (!this.backends.get('plugin.uninstalling')?.includes(id) || state?.breaker.paused) return
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.uninstallWaitMs)
    const event = PluginEvent.parse({ name: 'plugin.uninstalling', at: this.now(), data: {} })
    await Promise.race([
      this.host.deliverEvents(id, [event], controller.signal),
      new Promise<void>((resolve) => controller.signal.addEventListener('abort', () => resolve(), { once: true }))
    ]).catch((error: unknown) => this.log(`plugin ${id} did not take plugin.uninstalling: ${error instanceof Error ? error.message : String(error)}`))
    clearTimeout(timer)
    state?.queue.clear()
    this.ready.delete(id)
  }

  paused(id: string): { error: string; at: number } | null { return this.states.get(id)?.breaker.paused ?? null }

  // A plugin that changed (turned on again, updated) or that the user resumed starts afresh.
  reset(id: string): void { this.states.get(id)?.breaker.reset() }

  private schedule(plugin: string, schedule: string): void {
    this.enqueue(plugin, { kind: 'schedule', key: `schedule|${schedule}`, id: schedule })
  }

  private enqueue(id: string, item: QueueItem): void {
    let state = this.states.get(id)
    if (!state) {
      state = { queue: new PluginEventQueue(), running: false, breaker: new EventBreaker() }
      this.states.set(id, state)
    }
    if (state.breaker.paused) return
    const dropped = state.queue.push(item)
    if (dropped > 0) this.log(`plugin ${id}: its event queue is full, ${dropped} oldest dropped`)
    if (!state.running) this.ready.add(id)
    this.pump()
  }

  private pump(): void {
    while (this.running < MAX_EVENT_PROCESSES) {
      const id = this.ready.values().next().value
      if (id === undefined) return
      this.ready.delete(id)
      const state = this.states.get(id)
      if (!state || state.running) continue
      const batch = state.queue.take()
      if (batch.length === 0) continue
      state.running = true
      this.running += 1
      void this.run(id, state, batch).finally(() => {
        state.running = false
        this.running -= 1
        if (state.queue.size > 0 && !state.breaker.paused) this.ready.add(id)
        this.pump()
      })
    }
  }

  private async run(id: string, state: PluginState, batch: QueueItem[]): Promise<void> {
    const first = batch[0]
    try {
      if (first?.kind === 'schedule') await this.host.deliverSchedule(id, first.id)
      else {
        // Held to the access list the plugin has now: an update or a rollback may have dropped the
        // scope an event waiting in the queue needed.
        const manifest = this.host.manifestOf(id)
        const events = batch.flatMap((item) => item.kind === 'event' && manifest && permitted(manifest, item.event.name) ? [item.event] : [])
        if (events.length === 0) return
        await this.host.deliverEvents(id, events)
      }
      state.breaker.success()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const method = first?.kind === 'schedule' ? 'schedule' : 'event'
      // Its SDK turns out not to take the call: not a failure to count, only a plugin to leave out.
      const target = this.host.targets().find((entry) => entry.id === id)
      if (target?.features && !target.features.includes(method)) {
        state.queue.clear()
        this.rebuild()
        return
      }
      this.log(`plugin ${id} failed ${method}: ${message}`)
      if (state.breaker.failure(message, this.now())) {
        state.queue.clear()
        this.log(`plugin ${id}: delivery paused after repeated failures`)
        this.host.changed()
      }
    }
  }
}
