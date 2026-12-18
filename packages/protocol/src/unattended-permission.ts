import type { AgentKind } from './agent'
import { agentDescriptor } from './agents'
import type { ChatModel, ChatPermissionMode, UnattendedMode } from './chat'

export function agentBypassMode(agent: AgentKind): ChatPermissionMode {
  return agentDescriptor(agent).bypassMode ?? 'bypass'
}

export function restorePermissionMode<T extends string>(agent: AgentKind, mode: T): T | ChatPermissionMode {
  const descriptor = agentDescriptor(agent)
  const legacy = Object.entries(descriptor.legacyPermissionModes ?? {}).find(([old]) => old === mode)
  return legacy ? legacy[1] ?? descriptor.defaultStartMode : mode
}

// What a new conversation can start in, with auto where the model takes it (as the agent's catalog
// says) and bypass where the agent has it, in the order a running chat lists them.
export function startModes(agent: AgentKind, model: ChatModel | undefined, backend?: string | null, onProvider = false): ChatPermissionMode[] {
  const { startModes, backendModes, providerModes, capabilities } = agentDescriptor(agent)
  if (onProvider && providerModes) return [...providerModes]
  if (backend && backendModes?.[backend]) return [...backendModes[backend]]
  return [...startModes, ...(model?.autoMode && capabilities.autoMode && !startModes.includes('auto') ? ['auto' as const] : []), ...(capabilities.bypass ? [agentBypassMode(agent)] : [])]
}

export function permissionModesForClient(agent: AgentKind, offered: readonly ChatPermissionMode[], nativePresets: boolean): ChatPermissionMode[] {
  if (nativePresets || !agentDescriptor(agent).legacyPermissionModes) return [...offered]
  const legacy = agentDescriptor(agent).legacyPermissionModes ?? {}
  return (['ask', 'acceptEdits', 'plan', 'readOnly', 'bypass'] as const).filter((mode) =>
    offered.includes(mode) || (legacy[mode] != null && offered.includes(legacy[mode])))
}

// The mode a new conversation starts in unless one is picked: the agent's own default where it is
// offered, else the first of its start modes.
export function defaultStartMode(agent: AgentKind, offered: readonly ChatPermissionMode[]): ChatPermissionMode {
  const { defaultStartMode: preferred, startModes } = agentDescriptor(agent)
  return offered.includes(preferred) ? preferred : offered.find((mode) => restorePermissionMode(agent, mode) === preferred) ?? startModes[0]!
}

// The agent's own mode a run nobody watches works in, of those offered (a running chat's, or
// startModes); null where it offers none of them. A run that may do anything takes the mode that
// allows it where there is one, and else the widest the agent has (Hermes asks before a dangerous
// command in every mode): what that still asks, core answers for the user.
export function unattendedPermission(agent: AgentKind, mode: UnattendedMode, offered: readonly string[]): ChatPermissionMode | null {
  const careful = agentDescriptor(agent).unattendedModes ?? ['acceptEdits' as const]
  const wanted = mode === 'bypass' ? [agentBypassMode(agent), ...careful] : careful
  return wanted.find((each) => offered.includes(each)) ?? null
}

// The mode an agent asks least in, of those offered, for a member nobody picked one for (a group
// chat's, a team's developer): bypass where offered, else its careful unattended mode; null where
// it has neither.
export function leastAskingMode(agent: AgentKind, offered: readonly ChatPermissionMode[]): ChatPermissionMode | null {
  const bypass = agentBypassMode(agent)
  return offered.includes(bypass) ? bypass : unattendedPermission(agent, 'acceptEdits', offered)
}

// Resolves the global default permission mode against what the agent currently offers.
// When globalDefault is unset, keeps the agent's own default; when set but not offered,
// falls back to the agent's own default and reports fallback: true.
export function resolveDefaultPermissionMode(
  agent: AgentKind,
  globalDefault: ChatPermissionMode | null | undefined,
  offered: readonly ChatPermissionMode[]
): { mode: ChatPermissionMode; fallback: boolean } {
  const base = defaultStartMode(agent, offered)
  if (!globalDefault) return { mode: base, fallback: false }
  if (offered.includes(globalDefault)) return { mode: globalDefault, fallback: false }
  return { mode: base, fallback: true }
}

// Whether offering this mode depends on the agent's model catalog (for example Claude's auto mode),
// so a UI avoids showing a fallback notice before the catalog finishes loading.
export function needsCatalogForMode(
  agent: AgentKind,
  mode: ChatPermissionMode | null | undefined,
  backend?: string | null,
  onProvider = false
): boolean {
  if (mode !== 'auto') return false
  const { startModes, backendModes, providerModes, capabilities } = agentDescriptor(agent)
  if (onProvider && providerModes) return false
  if (backend && backendModes?.[backend]) return false
  return Boolean(capabilities.autoMode) && !startModes.includes('auto')
}
