import type { ScheduledRun } from '@antumi/protocol'
import type { PluginHostHandlers } from './plugin-host'
import type { PluginRateLimits } from './plugin-rate-limits'
import { notFound, refusing } from './plugin-refusal'

// routines.run is the user's run-now: the routine runs as the user set it up, nothing of it the plugin's.
export type PluginRoutineDeps = { exists(id: string): boolean; runNow(id: string): Promise<Pick<ScheduledRun, 'id' | 'status' | 'conversationId'>>; limits: Pick<PluginRateLimits, 'take'> }

export function pluginRoutineMethods(deps: PluginRoutineDeps): PluginHostHandlers {
  return {
    'routines.run': async ({ id }, { manifest }) => {
      if (!deps.exists(id)) throw notFound(`例程 ${id}`)
      deps.limits.take(manifest.id, 'routine')
      return refusing(async () => {
        const run = await deps.runNow(id)
        return { ok: true as const, run: { id: run.id, status: run.status, conversationId: run.conversationId } }
      })
    }
  }
}
