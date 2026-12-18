import { PLUGIN_VIEWS_READ, type PluginViewChanged } from '@antumi/protocol'
import { PluginHostError, type PluginHostHandlers } from './plugin-host'
import { pluginReaders } from './plugin-notify'
import type { PluginRateLimits } from './plugin-rate-limits'

export type PluginRefreshClient = { mobile?: unknown; reads?: ReadonlySet<string>; notify(name: 'plugins.viewChanged', params: PluginViewChanged): void }
export type PluginRefreshDeps = { clients(): Iterable<PluginRefreshClient>; limits: Pick<PluginRateLimits, 'take'> }

// ui.refresh: the plugin says a view changed, and the clients showing it fetch it again. Nothing
// refreshes on a timer. A handler saying so again for the same view and target in the same call
// sends nothing more, nor counts against the hourly limit.
export function pluginRefreshMethods(deps: PluginRefreshDeps): PluginHostHandlers {
  // By the call: each call of a plugin's backend has a signal of its own.
  const told = new WeakMap<AbortSignal, Set<string>>()
  return {
    'ui.refresh': async ({ view, target }, { manifest, signal }) => {
      if (!manifest.contributes.views?.some((each) => each.id === view)) throw new PluginHostError('invalid-params', `插件没有声明视图 ${view}`)
      const key = JSON.stringify([view, target?.kind ?? null, target?.id ?? null])
      const seen = told.get(signal) ?? new Set<string>()
      told.set(signal, seen)
      if (seen.has(key)) return {}
      deps.limits.take(manifest.id, 'refresh')
      seen.add(key)
      const changed: PluginViewChanged = { plugin: manifest.id, view, ...(target ? { target } : {}) }
      for (const client of pluginReaders(deps.clients(), PLUGIN_VIEWS_READ)) client.notify('plugins.viewChanged', changed)
      return {}
    }
  }
}
