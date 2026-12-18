import { isPluginHostMethod, MAX_PLUGIN_HOST_IN_FLIGHT, MAX_PLUGIN_HOST_PER_CALL, pluginHostSchemas, type PluginHostAnswer, type PluginHostMethod, type PluginHostParams, type PluginHostResult } from '../../protocol/src/plugin-host.js'
import type { z } from 'zod'

// A refusal or failure core answered a host call with. code is one of PLUGIN_HOST_ERRORS, or one
// a newer Antumi added.
export class PluginHostError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'PluginHostError'
  }
}

type Json = Exclude<PluginHostResult<'storage.get'>['value'], undefined>
// Calling back into Antumi during a call. Methods and their types are the protocol's table
// (pluginHostMethods), so a method added there needs nothing here.
export type PluginHostClient = {
  call<M extends PluginHostMethod>(method: M, params: PluginHostParams<M>): Promise<PluginHostResult<M>>
  // The plugin's own key-value data (storage.*).
  readonly storage: {
    get(key: string): Promise<Json | undefined>
    set(key: string, value: Json): Promise<void>
    delete(key: string): Promise<boolean>
    keys(prefix?: string): Promise<string[]>
  }
}

type Waiting = { resolve(value: unknown): void; reject(error: Error): void }
type HostAnswer = z.output<typeof PluginHostAnswer>

// One operation's host calls. Beyond the calls core takes at once they wait their turn here, so a
// plugin awaiting many at once does not break the protocol; past the limit of one call they fail.
export function hostChannel(options: { supported: boolean; signal: AbortSignal; send(message: { type: 'host'; id: string; method: string; params: unknown }): void }) {
  const pending = new Map<string, Waiting & { method: string }>()
  const queued: (() => void)[] = []
  let sent = 0
  let counter = 0
  let closed = false
  const ended = () => new PluginHostError('failed', '插件调用已结束、取消或超时')
  const start = (method: string, params: unknown): Promise<unknown> => {
    if (!options.supported) return Promise.reject(new PluginHostError('unsupported', '当前 Antumi 不支持插件调用宿主接口，请升级 Antumi'))
    if (closed || options.signal.aborted) return Promise.reject(ended())
    if (sent >= MAX_PLUGIN_HOST_PER_CALL) return Promise.reject(new PluginHostError('rate-limited', `一次调用最多 ${MAX_PLUGIN_HOST_PER_CALL} 个宿主调用`))
    let value = params
    if (isPluginHostMethod(method)) {
      const parsed = pluginHostSchemas[method].params.safeParse(params)
      if (!parsed.success) return Promise.reject(new PluginHostError('invalid-params', parsed.error.issues.map((issue) => `${issue.path.join('.') || 'params'}: ${issue.message}`).join('; ')))
      value = parsed.data
    }
    sent += 1
    return new Promise((resolve, reject) => {
      const go = () => {
        if (closed || options.signal.aborted) { reject(ended()); return }
        const id = `host-${++counter}`
        pending.set(id, { method, resolve, reject })
        options.send({ type: 'host', id, method, params: value })
      }
      if (pending.size < MAX_PLUGIN_HOST_IN_FLIGHT) go()
      else queued.push(go)
    })
  }
  options.signal.addEventListener('abort', () => close(), { once: true })
  const next = () => { if (pending.size < MAX_PLUGIN_HOST_IN_FLIGHT) queued.shift()?.() }
  function call<M extends PluginHostMethod>(method: M, params: PluginHostParams<M>): Promise<PluginHostResult<M>>
  function call(method: string, params: unknown): Promise<unknown> { return start(method, params) }
  const client: PluginHostClient = {
    call,
    storage: {
      get: async (key) => (await call('storage.get', { key })).value,
      set: async (key, value) => { await call('storage.set', { key, value }) },
      delete: async (key) => (await call('storage.delete', { key })).deleted,
      keys: async (prefix) => (await call('storage.keys', prefix === undefined ? {} : { prefix })).keys
    }
  }
  return {
    client,
    busy: () => pending.size + queued.length > 0,
    // false: core answered a call it was never asked, which breaks the protocol.
    answer(message: HostAnswer): boolean {
      const waiting = pending.get(message.id)
      if (!waiting) return false
      pending.delete(message.id)
      if (message.error) waiting.reject(new PluginHostError(message.error.code, message.error.message))
      else {
        const result = isPluginHostMethod(waiting.method) ? pluginHostSchemas[waiting.method].result.safeParse(message.result) : { success: true as const, data: message.result }
        if (result.success) waiting.resolve(result.data)
        else waiting.reject(new PluginHostError('failed', '无效的宿主响应'))
      }
      next()
      return true
    },
    close
  }
  function close(): void {
    closed = true
    for (const waiting of pending.values()) waiting.reject(ended())
    pending.clear()
    for (const go of queued.splice(0)) go()
  }
}
