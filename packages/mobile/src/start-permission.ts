import { defaultStartMode, needsCatalogForMode, resolveDefaultPermissionMode, type AgentKind, type ChatPermissionMode } from '@antumi/protocol'

export type StartPermissionResolution = {
  mode: ChatPermissionMode
  // Non-null when the computer's global default permission mode is not offered by this agent
  // (after its model catalog settled where relevant) and the screen fell back to the agent's default.
  fallbackFrom: ChatPermissionMode | null
}

// Priority for starting a conversation or task on the phone:
// explicit page pick > inherited handoff mode > computer's global default (for new ordinary chats) > agent default.
export function resolveStartPermissionMode(input: {
  agent: AgentKind
  offeredModes: readonly ChatPermissionMode[]
  pickedMode?: ChatPermissionMode
  fromMode?: string | null
  defaultMode?: ChatPermissionMode | null
  loading: boolean
  backend?: string | null
  onProvider?: boolean
}): StartPermissionResolution {
  const { agent, offeredModes, pickedMode, fromMode, defaultMode, loading, backend, onProvider } = input
  if (pickedMode && offeredModes.includes(pickedMode)) return { mode: pickedMode, fallbackFrom: null }
  const inherited = offeredModes.find((mode) => mode === fromMode)
  if (inherited) return { mode: inherited, fallbackFrom: null }
  if (defaultMode && pickedMode === undefined) {
    const resolved = resolveDefaultPermissionMode(agent, defaultMode, offeredModes)
    const waitingCatalog = loading && needsCatalogForMode(agent, defaultMode, backend, Boolean(onProvider))
    return { mode: resolved.mode, fallbackFrom: resolved.fallback && !waitingCatalog ? defaultMode : null }
  }
  return { mode: defaultStartMode(agent, offeredModes), fallbackFrom: null }
}
