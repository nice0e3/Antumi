import { RpcError, type AgentKind, type AgentProfileDraft, type AgentProfileFields, type RpcConnection } from '@antumi/protocol'
import { reasonText } from './labels'

// Asking an agent's small model to draft a new agent from the user's words (agentProfiles.draft).
// Core asks the agents in the order given; the first that takes quick requests answers.

export type DraftAsker = { agent: AgentKind; model?: string; modelProvider?: string | null }
export type DraftFailure = { unsupported: true } | { unsupported: false; detail: string }
export type DraftOutcome = { draft: AgentProfileDraft } | { failure: DraftFailure }
// What a draft put in the form, to tell later whether the user has changed it.
export type DraftedText = Pick<AgentProfileFields, 'name' | 'description' | 'instructions' | 'capability'>

const MAX_ASKERS = 40

// The agent the form is on first, on its provider's small model or the user's small-model pick for
// it, then every other agent here on the user's pick for each.
export function draftAskers(first: { agent: AgentKind; modelProvider: string | null; providerSmallModel?: string | null }, installed: readonly AgentKind[], quickModels: Partial<Record<AgentKind, string>>): DraftAsker[] {
  const firstModel = first.modelProvider ? first.providerSmallModel ?? undefined : quickModels[first.agent]
  const lead: DraftAsker = { agent: first.agent, ...(firstModel ? { model: firstModel } : {}), ...(first.modelProvider ? { modelProvider: first.modelProvider } : {}) }
  const rest = installed.filter((agent) => agent !== first.agent).map((agent): DraftAsker => {
    const model = quickModels[agent]
    return model ? { agent, model } : { agent }
  })
  return [lead, ...rest].slice(0, MAX_ASKERS)
}

export function draftFailure(error: unknown): DraftFailure {
  if (error instanceof RpcError && error.reason === 'quick-unsupported') return { unsupported: true }
  const detail = error instanceof RpcError && error.reason ? reasonText(error.reason, error.message) : error instanceof Error ? error.message : String(error)
  return { unsupported: false, detail }
}

// Not through perform: a draft that fails is said beside the description, not as the app's error.
export async function requestAgentProfileDraft(rpc: RpcConnection, description: string, agents: DraftAsker[]): Promise<DraftOutcome> {
  try {
    return { draft: await rpc.call('agentProfiles.draft', { description, agents }) }
  } catch (error) {
    return { failure: draftFailure(error) }
  }
}

// A new agent's form as the draft fills it: the agent that answered, on the provider the user runs
// it on by default and that agent's default model, and tools as a blank agent has them.
export function agentProfileDraftSeed(draft: AgentProfileDraft, modelProvider: string | null): AgentProfileFields {
  return { name: draft.name, description: draft.description, instructions: draft.instructions, agent: draft.agent, capability: draft.capability, model: null, effort: null, modelProvider }
}

export function draftedText(fields: DraftedText): Required<DraftedText> {
  return { name: fields.name, description: fields.description ?? '', instructions: fields.instructions ?? '', capability: fields.capability ?? 'readOnly' }
}

// Whether a new draft would replace instructions the user has edited since the last one.
export function redraftOverwrites(fields: DraftedText, previous: Required<DraftedText>): boolean {
  return (fields.instructions ?? '') !== previous.instructions
}

// The form with a new draft: its instructions replace the old (confirmed when edited), the other
// fields only where the user left them as the last draft had them.
export function redrafted<T extends AgentProfileFields>(fields: T, previous: Required<DraftedText>, draft: AgentProfileDraft, withCapability: (fields: T, capability: 'readOnly' | 'develop') => T): T {
  const next: T = {
    ...fields,
    instructions: draft.instructions,
    name: fields.name === previous.name || !fields.name.trim() ? draft.name : fields.name,
    description: (fields.description ?? '') === previous.description ? draft.description : fields.description
  }
  return (fields.capability ?? 'readOnly') === previous.capability ? withCapability(next, draft.capability) : next
}
