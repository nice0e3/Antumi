import type { AgentUsage, PluginUsage } from '@antumi/protocol'
import type { PluginHostHandlers } from './plugin-host'

// The one place quota readings become what a plugin reads: no account, wallet or identity.
export function pluginUsage(readings: readonly AgentUsage[]): PluginUsage {
  return {
    agents: readings.map((reading) => ({
      agent: reading.agent, status: reading.status, plan: reading.plan,
      windows: reading.windows.map((window) => ({ kind: window.kind, model: window.model, usedPercent: window.usedPercent, windowMinutes: window.windowMinutes, resetsAt: window.resetsAt })),
      updatedAt: reading.updatedAt
    }))
  }
}

// standing: each agent's quota as what runs on it next sees it (its active account's).
export function pluginUsageMethods(deps: { standing(): readonly AgentUsage[] }): PluginHostHandlers {
  return { 'usage.summary': async () => pluginUsage(deps.standing()) }
}
