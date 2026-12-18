import { Fragment, useId } from 'react'
import { t } from '../i18n'
import { BoltIcon, BrainIcon } from './icons'
import { Segmented, Toggle } from './SettingsControls'
import { ChatModelMenu, PickerItem, PickerShell, type ModelDefaultChoice, type ModelOption, type PickerOption, type PickerSize } from './ChatPicker'

// A model together with the speed tiers it runs at; none listed, no speed row for it.
export type RouteModel = ModelOption & { tiers?: readonly PickerOption[] }

// Where a run goes, as one field: the provider, the model, how hard it thinks and how fast it runs,
// in a single menu. Providers list in a column on the left (only when there is a choice), the
// model's own efforts and speeds below its list. The button names all four: "DeepSeek · V4 Pro · 高 · 快速".
// For settings, dialogs and forms; the composer keeps its own toolbar pickers. Presentational: the
// caller resolves catalogs and defaults, as the agent pickers do.
// What the model takes besides its name, one row each below the list: its effort levels as a
// segmented track, and its speed as a switch when it has one tier besides Standard, else as a track.
function RouteSettings({ efforts, effort, tiers, tier, onEffort, onTier }: {
  efforts: readonly PickerOption[]
  effort: string | null
  tiers: readonly PickerOption[]
  tier: string | null | undefined
  onEffort: (effort: string) => void
  onTier?: (tier: string) => void
}) {
  const id = useId()
  const extra = tiers.filter((each) => each.value !== 'default')
  const single = extra.length === 1 ? extra[0] : undefined
  if (efforts.length === 0 && extra.length === 0) return null
  const current = tier ?? 'default'
  return (
    <div className="model-route-settings">
      {efforts.length > 0 && (
        <div className="model-route-setting">
          <span id={`${id}-effort`} className="model-route-setting-icon" role="img" aria-label={t('ChatPicker.reasoningEffort_373')} title={t('ChatPicker.reasoningEffort_373')}><BrainIcon /></span>
          <Segmented labelId={`${id}-effort`} value={effort ?? ''} options={efforts} onChange={onEffort} />
        </div>
      )}
      {single && (
        <div className="model-route-setting" data-tone="fast" data-on={current === single.value || undefined}>
          <span className="model-route-setting-icon" aria-hidden="true"><BoltIcon /></span>
          <span id={`${id}-tier`} className="model-route-setting-label">{single.label}</span>
          <Toggle labelId={`${id}-tier`} checked={current === single.value} title={single.description ?? undefined} onChange={(on) => onTier?.(on ? single.value : 'default')} />
        </div>
      )}
      {extra.length > 1 && (
        <div className="model-route-setting" data-tone="fast" data-on={(current !== 'default' && current !== '') || undefined}>
          <span id={`${id}-tier`} className="model-route-setting-icon" role="img" aria-label={t('AgentProfiles.speed')} title={t('AgentProfiles.speed')}><BoltIcon /></span>
          <Segmented labelId={`${id}-tier`} value={current} options={tiers} onChange={(next) => onTier?.(next)} />
        </div>
      )}
    </div>
  )
}

export function ModelRoutePicker({ agents = [], agent, onAgent, providers = [], provider, onProvider, accounts = [], account, onAccount, onManage, providersLocked = false, placeholder, models, model, resolvedModel, effort, tier, onModel, onEffort, onTier, defaultChoice = null, onDefault, disabled = false, title, tone, align = 'start', placement = 'below', size }: {
  // The agents the route may run on, each with its mark as icon, as a row above the rest; picking one
  // is the caller's to follow with its providers and models. A disabled one says why in description.
  agents?: readonly PickerOption[]
  agent?: string
  onAgent?: (agent: string) => void
  providers?: readonly PickerOption[]
  provider?: string
  onProvider?: (provider: string) => void
  // The agent's own signed-in accounts, when it has more than one: listed under the own-account
  // entry, '' following the active one. Only the entry whose value is '' takes them.
  accounts?: readonly PickerOption[]
  account?: string
  onAccount?: (account: string) => void
  // Where providers are managed, as a row below the list.
  onManage?: () => void
  // The route is fixed elsewhere (a role's, the caller's): the providers show but cannot be picked.
  providersLocked?: boolean
  // What the button says while no model is known: the catalog loading, or the agent's own default.
  placeholder?: string
  models: readonly RouteModel[]
  model: string | null
  // What runs while nothing is picked; the button names it as the menu keeps the default checked.
  resolvedModel?: string | null
  effort: string | null
  tier?: string | null
  onModel: (model: string) => void
  onEffort: (effort: string) => void
  onTier?: (tier: string) => void
  defaultChoice?: ModelDefaultChoice | null
  onDefault?: () => void
  disabled?: boolean
  title?: string
  tone?: string
  align?: 'start' | 'end'
  placement?: 'above' | 'below'
  size?: PickerSize
}) {
  // One entry is nothing to pick: no column, and the button does not name it.
  const railShown = providers.length > 1 || accounts.length > 0
  const running = models.find((each) => each.value === (resolvedModel ?? model))
  const efforts = running?.efforts ?? []
  const tiers = running?.tiers ?? []
  const ownAccount = (provider ?? '') === '' && account ? accounts.find((each) => each.value === account) : undefined
  const providerName = railShown ? ownAccount?.label ?? providers.find((each) => each.value === provider)?.label : undefined
  const effortName = efforts.find((each) => each.value === effort)?.label
  const tierName = tier ? tiers.find((each) => each.value === tier)?.label : undefined
  const fast = Boolean(tier && tier !== 'default' && tier !== 'inherit' && tierName)
  const modelName = running?.label ?? placeholder ?? t('ChatPicker.defaultModel')
  const current = agents.find((each) => each.value === agent)
  const parts = [providerName, modelName, effortName, fast ? tierName : undefined].filter((each): each is string => Boolean(each))
  return (
    <PickerShell
      label={t('ModelRoutePicker.label')}
      spoken={`${t('ModelRoutePicker.label')}：${[current?.label, ...parts].filter(Boolean).join(' · ')}`}
      lead={current?.icon}
      tone={tone ?? (fast ? 'fast' : undefined)}
      disabled={disabled}
      title={title}
      align={align}
      placement={placement}
      size={size}
      menuWidth={railShown ? 560 : 340}
      value={<>{parts.map((part, index) => <Fragment key={index}>{index > 0 && <span className="chat-picker-suffix"> · </span>}{part}</Fragment>)}</>}
    >
      {(close) => (
        <div className="model-route">
          {agents.length > 0 && (
            <div className="model-route-agents" role="presentation">
              {agents.map((each) => (
                <button
                  key={each.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={each.value === agent}
                  aria-label={each.label}
                  title={each.description ? `${each.label}：${each.description}` : each.label}
                  className="model-route-agent"
                  disabled={each.disabled}
                  onClick={() => { if (each.value !== agent) onAgent?.(each.value) }}
                >
                  {each.icon}
                </button>
              ))}
              {current && <span className="model-route-agent-name">{current.label}</span>}
            </div>
          )}
          <div className="model-route-body">
          {railShown && (
            <div className="model-route-providers" role="presentation">
              <div className="model-route-rail">
                <div className="chat-picker-heading">{t('ModelRoutePicker.accountsAndProviders')}</div>
                {providers.map((each) => {
                  const own = each.value === ''
                  const checked = each.value === (provider ?? '')
                  return (
                    <Fragment key={each.value}>
                      <PickerItem option={providersLocked ? { ...each, disabled: true } : each} checked={checked && (!own || accounts.length === 0)} onSelect={() => { if (!checked) onProvider?.(each.value) }} />
                      {own && accounts.map((one) => (
                        <div key={one.value} className="model-route-sub">
                          <PickerItem option={providersLocked ? { ...one, disabled: true } : one} checked={checked && one.value === (account ?? '')} onSelect={() => {
                            if (!checked) onProvider?.('')
                            if (one.value !== (account ?? '')) onAccount?.(one.value)
                          }} />
                        </div>
                      ))}
                    </Fragment>
                  )
                })}
              </div>
              {onManage && !providersLocked && (
                <>
                  <div className="menu-separator" role="separator" />
                  <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); onManage() }}>{t('ProviderPicker.manage')}</button>
                </>
              )}
            </div>
          )}
          <div className="model-route-models" role="presentation">
            {models.length === 0 && placeholder ? <p className="menu-note model-route-empty">{placeholder}</p> : <ChatModelMenu
              models={models}
              model={model}
              effort={effort}
              switching={null}
              efforts={efforts}
              footer={<RouteSettings efforts={efforts} effort={effort} tiers={tiers} tier={tier} onEffort={onEffort} onTier={onTier} />}
              defaultChoice={defaultChoice}
              onDefault={onDefault && (() => { close(); onDefault() })}
              onPickModel={(option) => {
                const next = models.find((each) => each.value === option.value)
                if (!next?.efforts.length && !next?.tiers?.length) close()
                if (option.value !== model) onModel(option.value)
              }}
              onEffort={onEffort}
            />}
          </div>
          </div>
        </div>
      )}
    </PickerShell>
  )
}
