import type { ModelProviderPreset } from '@antumi/protocol'
import { readGlmPlanUsage } from './glm-plan-usage'
import { readMiniMaxPlanUsage } from './minimax-plan-usage'
import type { PlanUsageReader } from './plan-usage-reader'

export type { PlanUsageReader } from './plan-usage-reader'
export { PlanUsageService, type PlanUsageTarget } from './plan-usage-service'

// The presets whose plan quota core reads, with the key saved under the provider. To add one, write
// a reader (see plan-usage-reader.ts) in its own file and add a line here; the poller, the protocol
// and the UI need no change.
export const PLAN_USAGE_READERS: Partial<Record<ModelProviderPreset, PlanUsageReader>> = {
  'minimax-cn': readMiniMaxPlanUsage,
  minimax: readMiniMaxPlanUsage,
  'zhipu-glm-coding': readGlmPlanUsage,
  'zai-glm-coding': readGlmPlanUsage
}
