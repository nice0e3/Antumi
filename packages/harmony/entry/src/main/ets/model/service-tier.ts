import { recordsOf, textOf, textOrNull } from '../link/json'
import type { JsonValue } from '../link/json'

// A speed tier a model offers, as its agent names it (the protocol's ChatServiceTier).
export interface ServiceTier {
  id: string
  name: string
  description: string
}

export interface ServiceTierChoice {
  value: string
  label: string
  detail: string
}

// The agents that take a speed tier (their descriptor's capabilities.serviceTiers).
const SERVICE_TIER_AGENTS: string[] = ['codex', 'claude']

export function agentTakesServiceTiers(agent: string): boolean {
  return SERVICE_TIER_AGENTS.indexOf(agent) >= 0
}

// A model's tiers; null where it lists none, which differs from an empty list (Standard only).
export function serviceTiersOf(value: JsonValue | undefined): ServiceTier[] | null {
  if (!Array.isArray(value)) return null
  const out: ServiceTier[] = []
  for (const tier of recordsOf(value)) {
    const id = textOrNull(tier['id'])
    if (id !== null) out.push({ id: id, name: textOf(tier['name'], id), description: textOf(tier['description'], '') })
  }
  return out
}

// Standard ('default') first, then the model's own; null where none is offered: a computer without
// chat-service-tier, another agent, a model provider, or a model that lists none.
export function serviceTierChoices(supported: boolean, agent: string, onProvider: boolean, tiers: ServiceTier[] | null): ServiceTierChoice[] | null {
  if (!supported || !agentTakesServiceTiers(agent) || onProvider || tiers === null) return null
  const out: ServiceTierChoice[] = [{ value: 'default', label: 'Standard', detail: '' }]
  for (const tier of tiers) {
    if (tier.id !== 'default') out.push({ value: tier.id, label: tier.name, detail: tier.description })
  }
  return out
}

// Whether a model runs at a tier: one it lists, or Standard on one that lists any.
export function offersServiceTier(tiers: ServiceTier[] | null, tier: string): boolean {
  return tiers !== null && (tier === 'default' || tiers.some((each: ServiceTier) => each.id === tier))
}

// A new conversation's pick survives a model change only where the new model offers it.
export function keptStartTier(tiers: ServiceTier[] | null, tier: string | null): string | null {
  return tier !== null && offersServiceTier(tiers, tier) ? tier : null
}

// A tier's name for a chip or row: the agent's own where the model lists it, else its id.
export function serviceTierName(tiers: ServiceTier[] | null, tier: string): string {
  if (tier === 'default') return 'Standard'
  const found = (tiers ?? []).find((each: ServiceTier) => each.id === tier)
  return found !== undefined ? found.name : tier
}
