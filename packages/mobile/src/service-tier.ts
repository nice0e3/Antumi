import { agentDescriptor, offersServiceTier, type AgentKind, type ChatModel } from '@antumi/protocol'

export type ServiceTierChoice = { value: string; label: string; detail?: string }

// An agent's speed tiers as it names them, Standard ('default') first; null where none is offered: a
// computer without chat-service-tier, another agent, a model provider, or a model that lists none.
export function serviceTierChoices(features: readonly string[], agent: AgentKind, onProvider: boolean, model: Pick<ChatModel, 'serviceTiers'> | null | undefined): ServiceTierChoice[] | null {
  if (!features.includes('chat-service-tier') || !agentDescriptor(agent).capabilities.serviceTiers || onProvider || !model?.serviceTiers) return null
  return [{ value: 'default', label: 'Standard' },
    ...model.serviceTiers.filter((tier) => tier.id !== 'default').map((tier) => ({ value: tier.id, label: tier.name, ...(tier.description ? { detail: tier.description } : {}) }))]
}

// A tier's name for a chip or row: the agent's own where a choice lists it, else its id.
export function serviceTierName(choices: readonly ServiceTierChoice[] | null, tier: string): string {
  return choices?.find((each) => each.value === tier)?.label ?? (tier === 'default' ? 'Standard' : tier)
}

// A new conversation's pick survives a model change only where the new model offers it.
export function keptStartTier(model: Pick<ChatModel, 'serviceTiers'> | null | undefined, tier: string | undefined): string | undefined {
  return tier && offersServiceTier(model ?? undefined, tier) ? tier : undefined
}
