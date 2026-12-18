import { z } from 'zod'
import { UiLocale } from './localization'
import { PluginAccessScope } from './plugin-access'
import { PluginSettingValue } from './plugin-settings'
import { pluginDataMethods } from './plugin-host-records'
import { pluginViewHostMethods } from './plugin-views'

// What every call of a plugin's backend carries (page, event, schedule, command, view): its settings with
// defaults applied, the secrets the user set, the interface language and its own files directory.
export const PluginCallContext = z.object({
  settings: z.record(z.string(), PluginSettingValue),
  secrets: z.record(z.string(), z.string()),
  locale: UiLocale,
  dataDir: z.string().min(1).max(4096)
})
export type PluginCallContext = z.infer<typeof PluginCallContext>

// The host channel: a plugin calling back into Antumi during a call (docs/PLUGIN-SYSTEM-PLAN.md,
// 宿主 API). Core announces it with the handshake feature host-api.
export const PLUGIN_HOST_FEATURE = 'host-api'
// The calls of the plugin's backend during which it may use the host.
export const PLUGIN_HOST_CALLS = ['page', 'event', 'schedule', 'command', 'view', 'mention', 'context'] as const
export const MAX_PLUGIN_HOST_IN_FLIGHT = 4
export const MAX_PLUGIN_HOST_PER_CALL = 64
// storage-full: a write would take the plugin's data past its limit. not-found: no task,
// conversation or other record by the id given, or none the plugin may see.
export const PLUGIN_HOST_ERRORS = ['access-denied', 'unknown-method', 'invalid-params', 'rate-limited', 'storage-full', 'not-found', 'failed'] as const
export const PluginHostErrorCode = z.enum(PLUGIN_HOST_ERRORS)
export type PluginHostErrorCode = z.infer<typeof PluginHostErrorCode>
export const PluginHostRequest = z.object({ type: z.literal('host'), id: z.string().min(1).max(100), method: z.string().min(1).max(64), params: z.unknown() })
// The code stays a string on the wire, so a plugin reads one a newer core adds.
export const PluginHostAnswer = z.object({
  type: z.literal('hostResult'), id: z.string().max(100),
  result: z.unknown().optional(),
  error: z.object({ code: z.string().max(64), message: z.string().max(2000) }).optional()
})

export const MAX_PLUGIN_STORAGE_KEY = 128
export const MAX_PLUGIN_STORAGE_VALUE = 64 * 1024
export const MAX_PLUGIN_STORAGE_BYTES = 1024 * 1024
const StorageKey = z.string().min(1).max(MAX_PLUGIN_STORAGE_KEY)
export const pluginJsonBytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length
const StorageValue = z.json().refine((value) => pluginJsonBytes(value) <= MAX_PLUGIN_STORAGE_VALUE, { message: `A stored value is at most ${MAX_PLUGIN_STORAGE_VALUE} bytes of JSON` })

// Every method a plugin may call, with its params, its result and the scope its manifest must
// declare in access.antumi (null: none). Core refuses any method not here, as with MOBILE_METHODS.
export const pluginHostMethods = {
  // value is absent when nothing is stored under the key.
  'storage.get': { params: z.object({ key: StorageKey }), result: z.object({ value: z.json().optional() }), scope: null },
  'storage.set': { params: z.object({ key: StorageKey, value: StorageValue }), result: z.object({}), scope: null },
  'storage.delete': { params: z.object({ key: StorageKey }), result: z.object({ deleted: z.boolean() }), scope: null },
  'storage.keys': { params: z.object({ prefix: z.string().max(MAX_PLUGIN_STORAGE_KEY).optional() }), result: z.object({ keys: z.array(StorageKey) }), scope: null },
  // Antumi's own data, each under its scope (plugin-host-records.ts).
  ...pluginDataMethods,
  // What a plugin shows of its own: views changing, badges and chat cards (plugin-views.ts).
  ...pluginViewHostMethods
} as const
export type PluginHostMethod = keyof typeof pluginHostMethods
type PluginHostSchemas = { [M in PluginHostMethod]: { params: z.ZodType<z.output<(typeof pluginHostMethods)[M]['params']>, z.input<(typeof pluginHostMethods)[M]['params']>>; result: z.ZodType<z.output<(typeof pluginHostMethods)[M]['result']>, z.input<(typeof pluginHostMethods)[M]['result']>>; scope: PluginAccessScope | null } }
// Index this with a generic method name: indexing pluginHostMethods widens to every schema at once.
export const pluginHostSchemas: PluginHostSchemas = pluginHostMethods
export type PluginHostParams<M extends PluginHostMethod> = z.input<(typeof pluginHostMethods)[M]['params']>
export type PluginHostResult<M extends PluginHostMethod> = z.output<(typeof pluginHostMethods)[M]['result']>
export function isPluginHostMethod(method: string): method is PluginHostMethod {
  return Object.hasOwn(pluginHostMethods, method)
}
