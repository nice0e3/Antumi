import { agentDescriptor, type AgentKind, type ChatCatalog } from '@antumi/protocol'
import { t } from '../i18n'
import { resolveModel, type ModelChoice } from '../agent-models'
import { setSettingsOpen, useCore } from '../core-store'
import { servingProviders } from '../model-provider-choice'
import { setPreference, usePreferences } from '../preferences'
import { effortLabel } from './ChatOptionsBar'
import { modelMeta } from './ChatPicker'
import { ModelRoutePicker, type RouteModel } from './ModelRoutePicker'
import { providerOptions } from './ProviderPicker'
import { agentLabel } from '../labels'
import { AgentIcon, RefreshIcon } from './icons'

// Settings' one field for where an agent runs: provider, model, reasoning effort and speed, for the
// forms and dialogs that save them (the composer keeps its own pickers). The caller keeps what it
// stores and its catalog for the provider picked; this names them. `onProvider` absent, the route
// has no provider to pick (a running member's, a role's): only models, efforts and speeds.
// A speed shows only where `onServiceTier` is given, for a place that keeps one. With `agents` and
// `onAgent` the agent is picked here too, by its mark above the rest; the caller follows a switch
// with its own resets and the new agent's catalog.
export function AgentRoutePicker({ agent, agents, onAgent, agentBlocker, catalog, choice, defaultSelection, onChange, modelProvider = null, onProvider, remember = true, serviceTier = null, onServiceTier, tierFollowsAgent = false, unlistedNote = null, size, placement = 'below', align = 'start', disabled = false, providerLocked = false, onRefresh, refreshing = false, refreshFailed = false }: {
  agent: AgentKind
  // The agents offered (installed ones, usually); the current one shows even when not among them.
  agents?: readonly AgentKind[]
  onAgent?: (agent: AgentKind) => void
  // Why an agent cannot be picked here, or null when it can.
  agentBlocker?: (agent: AgentKind) => string | null
  catalog: ChatCatalog | null | undefined
  choice: ModelChoice
  defaultSelection?: ModelChoice
  onChange: (next: ModelChoice) => void
  modelProvider?: string | null
  onProvider?: (providerId: string | null) => void
  // Whether picking a provider also becomes the one a new chat starts on.
  remember?: boolean
  // null follows the agent's own speed; 'default' is Standard picked on purpose, as core keeps them apart.
  serviceTier?: string | null
  onServiceTier?: (tier: string | null) => void
  // Offers following the agent's own speed (null) beside Standard, for a place that keeps the two
  // apart, as a delegation does.
  tierFollowsAgent?: boolean
  // Why a saved model the catalog does not list cannot be picked again, where the caller knows (its
  // provider gone, the list unreadable, the model retired): its entry says so, and with warn the field.
  unlistedNote?: { description: string; title: string; warn?: boolean } | null
  size?: 'large' | 'field'
  placement?: 'above' | 'below'
  align?: 'start' | 'end'
  disabled?: boolean
  // The provider is another's to set (a role's, the caller's): shown, not picked.
  providerLocked?: boolean
  onRefresh?: () => void
  refreshing?: boolean
  refreshFailed?: boolean
}) {
  const providers = servingProviders(useCore((s) => s.modelProviders), agent)
  // With only the agent's own account to pick, the column would list one entry: left out, as the composer does.
  const takesProviders = Boolean(onProvider) && agentDescriptor(agent).capabilities.modelProviders.length > 0 && (providers.length > 0 || Boolean(modelProvider))
  const missingProvider = Boolean(modelProvider && !providers.some((provider) => provider.id === modelProvider))

  const selectedModel = choice.model ?? defaultSelection?.model
  const selectedEffort = choice.effort ?? (choice.model ? undefined : defaultSelection?.effort)
  const { defaultModel, modelId, effort } = resolveModel(catalog, { model: selectedModel, effort: selectedEffort })
  // An unlisted model still starts under its saved name.
  const unlisted = selectedModel && !modelId ? selectedModel : null
  const current = selectedModel ?? defaultModel?.id
  const tiersOn = Boolean(onServiceTier)
  const listed: RouteModel[] = (catalog?.models ?? []).map((each) => ({
    value: each.id,
    label: each.label,
    description: each.description,
    suffix: modelMeta(each),
    efforts: each.efforts.map((one) => ({ value: one, label: effortLabel(one) })),
    ...(tiersOn && each.serviceTiers ? { tiers: [...(tierFollowsAgent ? [{ value: '', label: t('AgentProfiles.defaultSpeed') }] : []), { value: 'default', label: t('ModelRoutePicker.standard') }, ...each.serviceTiers.filter((tier) => tier.id !== 'default').map((tier) => ({ value: tier.id, label: tier.name, description: tier.description || null }))] } : {})
  }))
  const defaultLabel = defaultSelection?.model
    ? listed.find((each) => each.value === defaultSelection.model)?.label ?? defaultSelection.model
    : defaultModel?.label
  const canPick = listed.length > 0 || Boolean(choice.model || choice.effort)
  const models: RouteModel[] = unlisted
    ? [{ value: unlisted, label: unlisted, description: unlistedNote?.description ?? t('AgentModelPicker.unlisted'), disabled: Boolean(unlistedNote) || !choice.model, efforts: selectedEffort ? [{ value: selectedEffort, label: effortLabel(selectedEffort) }] : [] }, ...listed]
    : listed

  const offered = agents && onAgent ? (agents.includes(agent) ? agents : [agent, ...agents]) : []
  const agentOptions = offered.map((each) => {
    const reason = agentBlocker?.(each) ?? (agents?.includes(each) ? null : t('AgentPicker.notInstalled'))
    return { value: each, label: agentLabel(each), icon: <AgentIcon agent={each} />, ...(reason ? { description: reason, disabled: each !== agent } : {}) }
  })
  const picker = (
    <ModelRoutePicker
      agents={agentOptions}
      agent={agent}
      onAgent={(next) => { const picked = offered.find((each) => each === next); if (picked) onAgent?.(picked) }}
      providers={takesProviders ? providerOptions(agent, providers, modelProvider) : []}
      provider={modelProvider ?? ''}
      onProvider={(next) => {
        const provider = next || null
        if (remember) setPreference('defaultProviders', { ...usePreferences.getState().defaultProviders, [agent]: provider })
        onProvider?.(provider)
      }}
      onManage={takesProviders ? () => setSettingsOpen(true, 'model-providers') : undefined}
      providersLocked={providerLocked}
      placeholder={catalog === undefined || refreshing ? t('AgentModelPicker.loadingModels') : t('AgentModelPicker.agentDefaultModel')}
      models={models}
      model={choice.model ?? null}
      resolvedModel={current ?? null}
      effort={(unlisted ? selectedEffort : effort) ?? null}
      tier={serviceTier ?? (tierFollowsAgent ? '' : null)}
      defaultChoice={{ label: t('AgentModelPicker.defaultOption'), description: defaultLabel }}
      onDefault={() => onChange({})}
      onModel={(model) => {
        const efforts = catalog?.models.find((each) => each.id === model)?.efforts ?? []
        onChange({ model, ...(choice.effort && efforts.includes(choice.effort) ? { effort: choice.effort } : {}) })
      }}
      onEffort={(next) => onChange({ ...(choice.model ? { model: choice.model } : {}), effort: next })}
      onTier={onServiceTier && ((next) => onServiceTier(tierFollowsAgent && next === '' ? null : next))}
      tone={missingProvider || (unlisted && unlistedNote?.warn) ? 'warning' : undefined}
      title={providerLocked ? t('ProviderPicker.inherited') : missingProvider ? t('ProviderPicker.unavailableHint') : unlisted && unlistedNote ? unlistedNote.title : undefined}
      size={size}
      placement={placement}
      align={align}
      disabled={disabled || (!canPick && !current && !takesProviders && offered.length === 0)}
    />
  )
  const refreshable = Boolean(onRefresh) && !disabled
  const refreshLabel = t(refreshing ? 'AgentModelPicker.refreshingModels' : refreshFailed ? 'AgentModelPicker.refreshFailed' : 'AgentModelPicker.refreshModels')
  // The same element whether or not a refresh shows (it goes with the provider and the agent), so
  // switching either in the open menu keeps the picker, and its menu, rather than mounting a new one.
  return (
    <div className={refreshable ? 'agent-model-picker-row' : 'agent-model-picker-plain'}>
      {picker}
      {refreshable && <button
        type="button"
        className="tool-button"
        disabled={refreshing}
        aria-busy={refreshing || undefined}
        data-tone={refreshFailed && !refreshing ? 'warning' : undefined}
        aria-label={refreshLabel}
        title={refreshLabel}
        onClick={onRefresh}
      >
        <RefreshIcon />
      </button>}
    </div>
  )
}
