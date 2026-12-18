import type { AgentProfileFields } from '@antumi/protocol'
import { withMode } from './agent-permission-fields'
import { t } from './i18n'

// Rules of the agent form that are not core's, kept apart from the editor so they can be tested.

// Coming to only read drops any mode it was held to: the mode governs changes it no longer makes.
export function withCapability<T extends AgentProfileFields>(fields: T, capability: 'readOnly' | 'develop', permissionsSupported: boolean): T {
  if (capability === 'develop') return { ...fields, capability: 'develop' }
  return permissionsSupported ? { ...withMode(fields, null), capability: 'readOnly' } : { ...fields, capability: 'readOnly', delegationMode: null }
}

// The line a collapsed 更多设置 shows: which tool, which model, and how it asks, where it has a say.
export function runtimeSummary({ agent, model, asking }: { agent: string; model: string | null | undefined; asking: string | null }): string {
  return [t('ProfileEditor.runsOn', { agent }), model || t('ProfileEditor.defaultModel'), asking].filter(Boolean).join(' · ')
}

// Set to only dispatch, with no agent or team it may call: there is no one to hand work to.
export function dispatchesToNobody(coordinating: boolean, callable: { agents: number; teams: number }): boolean {
  return coordinating && callable.agents === 0 && callable.teams === 0
}
