import type { AgentKind, ChatPermissionMode } from '@antumi/protocol'

// What was last picked for an agent (or agent + provider) on the new conversation page.
export type DraftChoice = { mode?: ChatPermissionMode | undefined; model?: string | undefined; effort?: string | undefined }

export function providerChoiceKey(agent: AgentKind, providerId: string): string {
  return `${agent}|${providerId}`
}

export function draftChoiceFor(
  agent: AgentKind,
  providerId: string | null,
  draftChoices: Partial<Record<AgentKind, DraftChoice>>,
  providerDraftChoices: Readonly<Record<string, DraftChoice>>
): DraftChoice | undefined {
  return providerId ? providerDraftChoices[providerChoiceKey(agent, providerId)] : draftChoices[agent]
}

// The model and effort a fresh page starts with for an agent, from what was picked last: only a
// model its catalog still lists, and its effort only where that model still takes it. Nothing
// until the catalog is in, so a start never runs on a model the agent no longer has.
export function rememberedPick(choice: DraftChoice | undefined, models: readonly { id: string; efforts: readonly string[]; isDefault?: boolean }[] | undefined): { model?: string; effort?: string } {
  if (!choice || !models) return {}
  if (choice.model) {
    const model = models.find((each) => each.id === choice.model)
    if (!model) return {}
    return choice.effort && model.efforts.includes(choice.effort) ? { model: model.id, effort: choice.effort } : { model: model.id }
  }
  const fallback = models.find((each) => each.isDefault)
  return choice.effort && fallback?.efforts.includes(choice.effort) ? { effort: choice.effort } : {}
}
