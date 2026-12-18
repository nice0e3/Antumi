import type { AgentKind, ChatCatalog, ChatModel, ModelProvider } from '@antumi/protocol'
import { resolveEffectiveModelChoice, resolveModel, type ModelChoice } from '../agent-models'
import { t } from '../i18n'
import { AgentRoutePicker } from './AgentRoutePicker'

export type MemberModelTarget = {
  modelProvider?: string
  model?: string
  effort?: string
}

export type MemberModelState =
  | { kind: 'provider-unavailable'; savedModel: string | null }
  | { kind: 'loading'; savedModel: string | null }
  | { kind: 'catalog-unavailable'; savedModel: string | null }
  | {
      kind: 'model-unavailable'
      savedModel: string
      defaultModel: ChatModel | undefined
      catalog: ChatCatalog
    }
  | {
      kind: 'ready'
      savedModel: string | null
      defaultModel: ChatModel | undefined
      modelId: string | undefined
      effort: string | undefined
      catalog: ChatCatalog
    }

// Distinguishes loading, missing provider, unreadable catalog, and a confirmed retired/unavailable
// saved model so saved IDs remain visible until the user explicitly picks default or another model.
export function resolveMemberModelState({
  catalog,
  model,
  effort,
  modelProvider,
  provider,
  providersSupported,
  defaultSelection
}: {
  catalog: ChatCatalog | null | undefined
  model?: string
  effort?: string
  modelProvider?: string
  provider: ModelProvider | null
  providersSupported: boolean
  defaultSelection?: ModelChoice
}): MemberModelState {
  const savedModel = model?.trim() || null
  if (providersSupported && Boolean(modelProvider) && !provider) {
    return { kind: 'provider-unavailable', savedModel }
  }
  if (catalog === undefined) {
    return { kind: 'loading', savedModel }
  }
  if (catalog === null || catalog.models.length === 0) {
    return { kind: 'catalog-unavailable', savedModel }
  }
  if (savedModel) {
    const explicit = resolveModel(catalog, { model: savedModel, effort })
    if (explicit.modelId === undefined) {
      return { kind: 'model-unavailable', savedModel, defaultModel: explicit.defaultModel, catalog }
    }
    return { kind: 'ready', savedModel, defaultModel: explicit.defaultModel, modelId: explicit.modelId, effort: explicit.effort, catalog }
  }
  const { defaultModel, modelId, effort: resolvedEffort } = resolveModel(
    catalog,
    resolveEffectiveModelChoice({ effort }, defaultSelection)
  )
  return { kind: 'ready', savedModel: null, defaultModel, modelId, effort: resolvedEffort, catalog }
}

export function applyMemberModelChoice<T extends MemberModelTarget>(
  member: T,
  value: string,
  catalog: ChatCatalog
): T {
  if (!value) {
    return { ...member, model: undefined, effort: undefined }
  }
  const next = catalog.models.find((each) => each.id === value)
  if (!next) return member
  return {
    ...member,
    model: next.id,
    effort: member.effort && next.efforts.includes(member.effort) ? member.effort : undefined
  }
}

// What a member's saved model is, said on the field: why it cannot be picked again, if it cannot.
function savedModelNote(state: MemberModelState): { description: string; title: string; warn?: boolean } | null {
  if (state.kind === 'provider-unavailable') return { description: t('ProviderPicker.unavailable'), title: t('ProviderPicker.unavailableHint'), warn: true }
  if (state.kind === 'catalog-unavailable') return { description: t('DiscussionPresets.modelUnverified'), title: t('DiscussionPresets.modelUnverifiedHint'), warn: true }
  if (state.kind === 'model-unavailable') return { description: t('DiscussionPresets.modelUnavailable'), title: t('DiscussionPresets.modelUnavailableHint'), warn: true }
  if (state.kind === 'loading') return { description: t('AgentModelPicker.loadingModels'), title: t('AgentModelPicker.loadingModels') }
  return null
}

// A member's provider, model and effort as one field. Its saved model stays shown, and marked when
// its provider is gone, the list cannot be read or the model is retired, until another is picked.
export function DiscussionMemberModelPicker<T extends MemberModelTarget>({
  agent,
  member,
  catalog,
  provider,
  providersSupported,
  defaultSelection,
  disabled = false,
  placement,
  onChange,
  onProvider,
  agents,
  onAgent
}: {
  agent: AgentKind
  // The agents a member may be, picked here too when given.
  agents?: readonly AgentKind[]
  onAgent?: (agent: AgentKind) => void
  member: T
  catalog: ChatCatalog | null | undefined
  provider: ModelProvider | null
  providersSupported: boolean
  defaultSelection?: ModelChoice
  disabled?: boolean
  placement?: 'above' | 'below'
  onChange: (next: T) => void
  // Absent, the provider is not the member's to pick here.
  onProvider?: (modelProvider: string | null) => void
}) {
  const state = resolveMemberModelState({
    catalog,
    model: member.model,
    effort: member.effort,
    modelProvider: member.modelProvider,
    provider,
    providersSupported,
    defaultSelection
  })
  return (
    <AgentRoutePicker
      agent={agent}
      agents={agents}
      onAgent={onAgent}
      catalog={catalog}
      choice={{ model: state.savedModel ?? undefined, effort: member.effort }}
      defaultSelection={defaultSelection}
      modelProvider={providersSupported ? member.modelProvider ?? null : null}
      onProvider={providersSupported ? onProvider : undefined}
      unlistedNote={savedModelNote(state)}
      placement={placement}
      disabled={disabled}
      onChange={(next) => onChange({ ...member, model: next.model, effort: next.effort })}
    />
  )
}
