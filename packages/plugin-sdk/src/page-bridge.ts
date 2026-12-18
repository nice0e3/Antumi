import type { PluginPageFrameMessage, PluginPageHostMessage } from '../../protocol/src/plugin-page.js'
import type { PluginEventName, PluginEventOf } from '../../protocol/src/plugin-events.js'

export type PageTheme = { scheme: 'light' | 'dark'; variables: Record<string, string> }
// What live events do for this page: idle while it listens to none, pending until the app answers, active with what it will
// send and what it refused (the manifest does not list the event, or the access list lacks its
// scope), unsupported when the app does not answer (an older Antumi) or cannot send them.
export type PageEventStatus = { state: 'idle' | 'pending' | 'active' | 'unsupported'; granted: string[]; refused: string[] }
// Past this a page that asked is taken to run in an Antumi that does not know events.
const EVENT_ANSWER_MS = 3000
const MAX_EVENT_NAMES = 14

export type PageHost = {
  call<T = unknown>(method: string, params?: unknown): Promise<T>
  readonly theme: PageTheme
  readonly locale: 'zh-CN' | 'en'
  readonly state: unknown
  setState(value: unknown): void
  onTheme(listener: (theme: PageTheme) => void): () => void
  open(url: string): void
  leave(): void
  // Live events of the plugin (the ones its manifest lists under contributes.events), delivered
  // while the page is on screen; a page that was hidden catches up by asking its backend again on
  // visibilitychange. At most 14 different names. Returns the way to stop listening.
  on<N extends PluginEventName>(name: N, callback: (event: PluginEventOf<N>) => void): () => void
  readonly eventStatus: PageEventStatus
  onEventStatus(listener: (status: PageEventStatus) => void): () => void
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function theme(value: unknown): value is PageTheme {
  return record(value) && (value.scheme === 'light' || value.scheme === 'dark') && record(value.variables)
    && Object.entries(value.variables).every(([key, value]) => key.length <= 64 && typeof value === 'string' && value.length <= 500)
}

function hostMessage(value: unknown): value is PluginPageHostMessage {
  if (!record(value) || typeof value.antumiPluginPage !== 'string') return false
  switch (value.kind) {
    case 'init': return theme(value.theme) && (value.locale === 'zh-CN' || value.locale === 'en') && Object.hasOwn(value, 'state')
    case 'theme': return theme(value.theme)
    case 'visibility': return typeof value.visible === 'boolean'
    case 'subscribed': return names(value.granted) && names(value.refused) && (value.unsupported === undefined || typeof value.unsupported === 'boolean')
    case 'event': return record(value.event) && typeof value.event.name === 'string' && typeof value.event.at === 'number' && record(value.event.data)
    case 'response': return typeof value.id === 'number' && Number.isInteger(value.id)
      && (value.error === undefined || typeof value.error === 'string' && value.error.length <= 2000)
    default: return false
  }
}

function eventNamed<N extends PluginEventName>(event: unknown, name: N): event is PluginEventOf<N> {
  return record(event) && event.name === name
}

function names(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MAX_EVENT_NAMES && value.every((name) => typeof name === 'string')
}

function json(value: unknown, limit: number): unknown {
  const text = JSON.stringify(value)
  if (text === undefined || new TextEncoder().encode(text).length > limit) throw new Error(`Page JSON exceeds ${limit} bytes or is not JSON`)
  return JSON.parse(text)
}

function applyTheme(theme: PageTheme, previous?: PageTheme): void {
  const root = document.documentElement
  for (const key of Object.keys(previous?.variables ?? {})) if (!Object.hasOwn(theme.variables, key)) root.style.removeProperty(key)
  for (const [key, value] of Object.entries(theme.variables)) root.style.setProperty(key, value)
  root.style.colorScheme = theme.scheme
  root.dataset.scheme = theme.scheme
}

// Across every connect() in the page: two bridges must not answer each other's calls.
let calls = 0

// The app keeps a page the user left loaded but hidden for a while. The frame cannot tell (its
// document stays "visible"), so the bridge reports it through the standard properties and event:
// a page that pauses on visibilitychange pauses here too. A hidden window still reads hidden.
let shownByHost = true
function reportVisibility(visible: boolean): void {
  let native: (() => DocumentVisibilityState) | undefined
  for (let proto = Object.getPrototypeOf(document); proto && !native; proto = Object.getPrototypeOf(proto)) native = Object.getOwnPropertyDescriptor(proto, 'visibilityState')?.get
  const before = document.visibilityState
  if (!Object.hasOwn(document, 'visibilityState')) {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => shownByHost ? native?.call(document) ?? 'visible' : 'hidden' })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => document.visibilityState === 'hidden' })
  }
  shownByHost = visible
  if (document.visibilityState !== before) document.dispatchEvent(new Event('visibilitychange'))
}

export function connect(): Promise<PageHost> {
  const token = location.hash.slice(1)
  const send = (message: PluginPageFrameMessage) => parent.postMessage(message, '*')
  return new Promise((resolve, reject) => {
    let current: { theme: PageTheme; locale: 'zh-CN' | 'en'; state: unknown } | undefined
    const listeners = new Set<(theme: PageTheme) => void>()
    const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>()
    const timer = setTimeout(() => {
      window.removeEventListener('message', receive)
      reject(new Error('Plugin page initialization timed out'))
    }, 10_000)
    function call<T = unknown>(method: string, params?: unknown): Promise<T>
    function call(method: string, params: unknown = null): Promise<unknown> {
      if (!method || method.length > 64) return Promise.reject(new Error('Invalid page method'))
      let value: unknown
      try { value = json(params, 3 * 1024 * 1024) } catch (error) { return Promise.reject(error) }
      return new Promise((resolve, reject) => {
        const id = ++calls
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('Plugin page call timed out')) }, 60_000)
        pending.set(id, { resolve, reject, timer })
        send({ antumiPluginPage: token, kind: 'call', id, method, params: value })
      })
    }
    // One subscription set for the page, sent whole whenever it changes (changes in one tick go as one).
    const handlers = new Map<string, Set<(event: unknown) => void>>()
    const statusListeners = new Set<(status: PageEventStatus) => void>()
    let status: PageEventStatus = { state: 'idle', granted: [], refused: [] }
    let syncing = false
    let subscribed = false
    let answerTimer: ReturnType<typeof setTimeout> | undefined
    const setStatus = (next: PageEventStatus) => {
      status = next
      for (const listener of statusListeners) { try { listener(next) } catch { /* the page's own failure */ } }
    }
    const waitForAnswer = () => {
      if (answerTimer || status.state !== 'pending' || !shownByHost) return
      answerTimer = setTimeout(() => { answerTimer = undefined; if (status.state === 'pending') setStatus({ state: 'unsupported', granted: [], refused: [] }) }, EVENT_ANSWER_MS)
    }
    const sync = () => {
      syncing = false
      if (handlers.size === 0) {
        if (subscribed) send({ antumiPluginPage: token, kind: 'unsubscribe' })
        subscribed = false
        clearTimeout(answerTimer); answerTimer = undefined
        if (status.state !== 'idle') setStatus({ state: 'idle', granted: [], refused: [] })
        return
      }
      subscribed = true
      if (status.state !== 'active') status = { state: 'pending', granted: [], refused: [] }
      send({ antumiPluginPage: token, kind: 'subscribe', events: [...handlers.keys()].sort() })
      waitForAnswer()
    }
    const host: PageHost = {
      call,
      on(name, callback) {
        if (typeof name !== 'string' || name.length === 0 || name.length > 64 || typeof callback !== 'function') throw new Error('Invalid page event subscription')
        let own = handlers.get(name)
        if (!own) {
          if (handlers.size >= MAX_EVENT_NAMES) throw new Error(`A page listens to at most ${MAX_EVENT_NAMES} different events`)
          own = new Set()
          handlers.set(name, own)
          if (!syncing) { syncing = true; queueMicrotask(sync) }
        }
        const listener = (event: unknown) => { if (eventNamed(event, name)) callback(event) }
        own.add(listener)
        return () => {
          const current = handlers.get(name)
          if (!current?.delete(listener) || current.size > 0) return
          handlers.delete(name)
          if (!syncing) { syncing = true; queueMicrotask(sync) }
        }
      },
      get eventStatus() { return status },
      onEventStatus(listener) { statusListeners.add(listener); return () => { statusListeners.delete(listener) } },
      get theme() { return current?.theme ?? { scheme: 'light', variables: {} } },
      get locale() { return current?.locale ?? 'en' },
      get state() { return current?.state ?? null },
      setState(value) {
        const state = json(value, 32 * 1024)
        if (current) current.state = state
        send({ antumiPluginPage: token, kind: 'state', value: state })
      },
      onTheme(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
      open(url) {
        if (url.length > 4096 || !['http:', 'https:'].includes(new URL(url).protocol)) throw new Error('Page links must use http or https')
        send({ antumiPluginPage: token, kind: 'open', url })
      },
      leave() { send({ antumiPluginPage: token, kind: 'leave' }) }
    }
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || event.repeat || !(event.metaKey || event.ctrlKey || event.altKey || /^F(?:[1-9]|1[0-2])$/.test(event.key))) return
      if (event.key.length > 32 || event.code.length > 32) return
      send({ antumiPluginPage: token, kind: 'key', key: event.key, code: event.code, meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey })
    }
    function receive(event: MessageEvent<unknown>): void {
      if (event.source !== parent || !hostMessage(event.data) || event.data.antumiPluginPage !== token) return
      const message = event.data
      if (message.kind === 'init' && !current) {
        applyTheme(message.theme)
        current = { theme: message.theme, locale: message.locale, state: message.state }
        clearTimeout(timer)
        window.addEventListener('keydown', keydown, true)
        resolve(host)
      } else if (message.kind === 'theme' && current) {
        applyTheme(message.theme, current.theme)
        current.theme = message.theme
        for (const listener of listeners) listener(message.theme)
      } else if (message.kind === 'visibility' && current) {
        reportVisibility(message.visible)
        if (message.visible) waitForAnswer()
        else { clearTimeout(answerTimer); answerTimer = undefined }
      } else if (message.kind === 'subscribed' && current) {
        clearTimeout(answerTimer); answerTimer = undefined
        if (subscribed) setStatus(message.unsupported ? { state: 'unsupported', granted: [], refused: message.refused } : { state: 'active', granted: message.granted, refused: message.refused })
      } else if (message.kind === 'event' && current) {
        for (const callback of handlers.get(message.event.name) ?? []) {
          try { callback(message.event) } catch { /* one listener's failure does not cost another its event */ }
        }
      } else if (message.kind === 'response' && current) {
        const call = pending.get(message.id)
        if (!call) return
        pending.delete(message.id)
        clearTimeout(call.timer)
        if (message.error !== undefined) call.reject(new Error(message.error))
        else call.resolve(message.result)
      }
    }
    window.addEventListener('message', receive)
    send({ antumiPluginPage: token, kind: 'ready' })
  })
}
