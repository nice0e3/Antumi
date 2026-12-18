import type { PluginData } from './plugin-data'
import type { PluginHostHandlers } from './plugin-host'
import type { PluginRateLimits } from './plugin-rate-limits'

// storage.*: a plugin's own key-value data, which needs no scope. Reads are free; each write
// rewrites the plugin's data file, so writes count toward its hourly limit.
export function pluginStorageMethods(data: PluginData, limits: Pick<PluginRateLimits, 'take'>): PluginHostHandlers {
  return {
    'storage.get': async ({ key }, { manifest }) => {
      const value = await data.get(manifest.id, key)
      return value === undefined ? {} : { value }
    },
    'storage.set': async ({ key, value }, { manifest }) => {
      limits.take(manifest.id, 'storage')
      await data.set(manifest.id, key, value)
      return {}
    },
    'storage.delete': async ({ key }, { manifest }) => {
      limits.take(manifest.id, 'storage')
      return { deleted: await data.delete(manifest.id, key) }
    },
    'storage.keys': async ({ prefix }, { manifest }) => ({ keys: await data.keys(manifest.id, prefix) })
  }
}
