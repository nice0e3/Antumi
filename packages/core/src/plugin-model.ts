import { PLUGIN_ANSWER_LIMIT, type AgentKind } from '@antumi/protocol'
import type { PluginHostHandlers } from './plugin-host'
import type { PluginRateLimits } from './plugin-rate-limits'
import type { QuickAskOptions, QuickRequests, QuickTracking } from './quick-request'
import { clip } from './plugin-refusal'
import { EMPTY_BASELINE } from './small-model-store'
import { Rejection } from './rejection'

export const PLUGIN_ASK_TIMEOUT_MS = 60_000
// Caps the answer on a model provider; an agent's own command answers at its length, cut after.
const PLUGIN_ASK_TOKENS = 2048
// Clients read small-model kinds as a closed list: a plugin's asks are counted under one of no
// conversation's, labelled with the plugin on the job (SmallModelJob.plugin).
export const PLUGIN_ASK_KIND = 'translation' satisfies QuickTracking['kind']

// The same small-model path as titles and translations: the agent's own account and the model the
// user picked for its small jobs.
export type PluginModelDeps = {
  quick: Pick<QuickRequests, 'ask'>
  smallJobModel(agent: AgentKind): string | undefined
  // The agent a plugin that names none asks: the one the user last started.
  defaultAgent(): AgentKind | null
  // The agents the user turned off, which spend nothing for a plugin.
  disabledAgents(): readonly AgentKind[]
  limits: Pick<PluginRateLimits, 'take'>
}

export function pluginModelMethods(deps: PluginModelDeps): PluginHostHandlers {
  return {
    'model.ask': async ({ prompt, agent }, { manifest, signal }) => {
      deps.limits.take(manifest.id, 'model')
      const asking = agent ?? deps.defaultAgent()
      if (!asking) throw new Rejection('quick-unsupported', '还没有可用的智能体')
      if (deps.disabledAgents().includes(asking)) throw new Rejection('agent-disabled', '这个智能体已被停用')
      const tracking: QuickTracking = { kind: PLUGIN_ASK_KIND, conversationId: null, baseline: () => EMPTY_BASELINE, plugin: manifest.id }
      // The plugin's call ending (done, cancelled, timed out) ends the ask: nothing spends on for no one.
      const options: QuickAskOptions = { maxTokens: PLUGIN_ASK_TOKENS, timeoutMs: PLUGIN_ASK_TIMEOUT_MS, signal }
      const answer = await deps.quick.ask(asking, prompt, deps.smallJobModel(asking), tracking, undefined, options)
      const { text, truncated } = clip(answer.text, PLUGIN_ANSWER_LIMIT)
      return { text, truncated, model: answer.model }
    }
  }
}
