import { useState } from 'react'
import { getLocale, localized, t } from '../i18n'
import { agentBypassMode, agentDescriptor, permissionModesForClient, agentModeText, hasReadOnlyFence, helperAllowsMode, isHelper, readOnlyManaged, squadTeamModes, startModes, type AgentKind, type ChatItem, type ChatModel, type ChatOption, type ChatPermissionMode, type Conversation } from '@antumi/protocol'
import { perform, setConversationAccount, showError, useCore } from '../core-store'
import { agentDefaultModelChoice, useAgentCatalogState } from '../agent-models'
import { providerFor } from '../model-provider-choice'
import { beginPermissionSwitch, endPermissionSwitch, usePermissionSwitching } from '../permission-switching'
import { ProviderPicker } from './ProviderPicker'
import { askConfirm } from '../confirm-dialog'
import { AccountPicker } from './AccountPicker'
import { ChatModelPicker, ChatPicker, modelMeta, type PickerOption } from './ChatPicker'
import { ContextUsage } from './ContextUsage'
import { BrainIcon, ShieldCheckIcon, SpeedIcon } from './icons'

export type StateItem = Extract<ChatItem, { kind: 'state' }>
// note: which mode the agent the draft goes to is set to, shown beside the picker.
export type RepairPermission = { value: string | null; options: readonly PickerOption[]; note?: string; disabled: boolean; onChange: (value: string) => void }

export function modeLabel(agent: AgentKind, mode: string): string {
  return agentModeText(agent, mode, getLocale())?.label ?? mode
}

export function modeDescription(agent: AgentKind, mode: string): string | null {
  return agentModeText(agent, mode, getLocale())?.description ?? null
}

export function globalPermissionModeLabel(mode: ChatPermissionMode): string {
  switch (mode) {
    case 'ask': return t('SettingsPage.defaultPermissionAsk')
    case 'acceptEdits': return t('SettingsPage.defaultPermissionAcceptEdits')
    case 'auto': return t('SettingsPage.defaultPermissionAuto')
    case 'plan': return t('SettingsPage.defaultPermissionPlan')
    case 'readOnly': return t('SettingsPage.defaultPermissionReadOnly')
    case 'bypass': return t('SettingsPage.defaultPermissionBypass')
    default: return mode
  }
}

export function globalPermissionModeDescription(mode: ChatPermissionMode): string {
  switch (mode) {
    case 'ask': return t('SettingsPage.defaultPermissionAskDescription')
    case 'acceptEdits': return t('SettingsPage.defaultPermissionAcceptEditsDescription')
    case 'auto': return t('SettingsPage.defaultPermissionAutoDescription')
    case 'plan': return t('SettingsPage.defaultPermissionPlanDescription')
    case 'readOnly': return t('SettingsPage.defaultPermissionReadOnlyDescription')
    case 'bypass': return t('SettingsPage.defaultPermissionBypassDescription')
    default: return ''
  }
}

// The modes as the picker lists them; one the agent offers but cannot be picked now stays greyed.
export function modeOptions(agent: AgentKind, modes: readonly string[], offered: readonly string[] = modes): PickerOption[] {
  return modes.map((mode) => ({
    value: mode,
    label: modeLabel(agent, mode),
    description: agentModeText(agent, mode, getLocale())?.description ?? null,
    disabled: !offered.includes(mode)
  }))
}

// Only the modes worth a second look stand out: planning, and running with nothing asked.
export function modeTone(mode: string | null): string | undefined {
  return mode === 'fullAccess' || mode === 'danger-full-access' ? 'bypass' : mode === 'plan' || mode === 'bypass' ? mode : undefined
}

// Shared with core, which starts runs nobody watches in them (unattendedPermission), and the phone.
export { defaultStartMode, startModes } from '@antumi/protocol'

export function useAgentBackend(agent: AgentKind | null, onProvider = false): string | null {
  const runtime = useCore((s) => (agent ? s.environment?.checks.find((check) => check.tool === agent)?.runtime?.active ?? null : null))
  if (!agent) return null
  return (onProvider ? agentDescriptor(agent).providerBackend : undefined) ?? runtime
}

// What a stopped conversation can start in next: keeps its last stage's modes (existing stages
// stay on their own backend), or follows the active backend's modes when no stage has run yet.
export function nextStartModes(agent: AgentKind, stateModes: readonly string[], defaultModel: ChatModel | undefined, backend: string | null, planOnly: boolean, onProvider = false): string[] {
  if (planOnly) return ['plan']
  const descriptor = agentDescriptor(agent)
  const backendModes = onProvider && descriptor.providerModes ? descriptor.providerModes : backend ? descriptor.backendModes?.[backend] : undefined
  const base = stateModes.length > 0 ? stateModes : startModes(agent, defaultModel, backend, onProvider)
  const bypass = agentBypassMode(agent)
  const canBypass = stateModes.length === 0 && backendModes
    ? backendModes.includes(bypass)
    : descriptor.capabilities.bypass
  return [...base.filter((mode) => mode !== bypass), ...(canBypass ? [bypass] : [])]
}

const EFFORT_LABEL: Record<string, string> = localized(() => ({
  default: t('ChatOptionsBar.defaultEffort'),
  none: t('ChatOptionsBar.none'),
  minimal: t('ChatOptionsBar.minimal'),
  low: t('ChatOptionsBar.low'),
  medium: t('ChatOptionsBar.medium'),
  high: t('ChatOptionsBar.high'),
  xhigh: t('ChatOptionsBar.extraHigh'),
  max: t('ChatOptionsBar.maximum'),
  ultra: t('ChatOptionsBar.ultra'),
  persistent: t('ChatOptionsBar.persistent')
}))

export function effortLabel(effort: string): string {
  return EFFORT_LABEL[effort] ?? effort
}

// A level that works differently from a deeper think says so; the rest are named by their label.
export function effortOption(effort: string): PickerOption {
  return { value: effort, label: effortLabel(effort), description: effort === 'persistent' ? t('ChatOptionsBar.persistentHint') : null }
}

// A provider also lets the user clear an explicit tier between turns.
export function serviceTierOptions(supported: boolean, agent: AgentKind, onProvider: boolean, model: Pick<ChatModel, 'serviceTiers'> | undefined): PickerOption[] | null {
  if (!supported || !agentDescriptor(agent).capabilities.serviceTiers || !model?.serviceTiers) return null
  return [...(onProvider ? [{ value: 'inherit', label: t('AgentProfiles.defaultSpeed') }] : []), { value: 'default', label: 'Standard' },
    ...model.serviceTiers.filter((tier) => tier.id !== 'default').map((tier) => ({ value: tier.id, label: tier.name, description: tier.description || null }))]
}

// A choice the stage reports but does not list (a mode Antumi has no name for) still shows.
function withCurrent(values: readonly string[], current: string | null): string[] {
  return current && !values.includes(current) ? [current, ...values] : [...values]
}

// Whether the toolbar lets the provider be switched. A conversation that inherits it from a profile,
// squad, discussion or parent shows the composer's route badge instead.
export function switchesProvider(conversation: Pick<Conversation, 'agent' | 'squadRunId' | 'parentConversationId' | 'workspaceReadOnly' | 'profile' | 'discussionId' | 'helperOf'>, features: readonly string[]): boolean {
  const inherits = Boolean(conversation.squadRunId || conversation.parentConversationId || conversation.workspaceReadOnly || conversation.profile || conversation.discussionId) || isHelper(conversation)
  return features.includes('provider-selection-v2') && agentDescriptor(conversation.agent).capabilities.modelProviders.length > 0 && !inherits
}

// A member of a running team, whose mode core lets the user switch for the rest of the run
// (squad-member-mode-switch); one fenced to read only stays as it is.
export function squadMemberModeSwitchable(conversation: Pick<Conversation, 'squadRunId' | 'parentConversationId' | 'workspaceReadOnly' | 'readOnlyByInstruction'>): boolean {
  return Boolean(conversation.squadRunId) && !conversation.parentConversationId && !hasReadOnlyFence(conversation)
}

// The composer's toolbar, inside its box after the ＋: how freely the agent may act on the left; on
// the right, the model and effort it runs beside how full its context is. A click switches each;
// the model and effort change between turns, the mode at any time. With no agent running, the
// choices are for the next start, from what the last stage offered: as chosen since, or as that
// stage left them. Imported histories get their choices from the agent until first resumed.
// permissionOnly: just the mode, for a team member at work, whose composer is the steer box.
export function ChatOptionsBar({ conversation, state, compact = false, repairPermission, permissionOnly = false }: { conversation: Conversation; state: StateItem | null; compact?: boolean; repairPermission?: RepairPermission; permissionOnly?: boolean }) {
  const { id, agent, chatOptions: next } = conversation
  // One of an agent that only reads, told so rather than fenced, is the user's to switch.
  const managed = Boolean(conversation.squadRunId || conversation.parentConversationId) || (conversation.readOnlyByInstruction ? readOnlyManaged(conversation) : Boolean(conversation.workspaceReadOnly))
  // A team member's mode, not its model, is the user's to adjust for the rest of its run.
  const memberMode = useCore((s) => s.rpc?.features.includes('squad-member-mode-switch') ?? false) && squadMemberModeSwitchable(conversation)
  const modeManaged = managed && !memberMode
  const running = conversation.sessionId !== null
  const switchingPermission = usePermissionSwitching(id) !== null
  const providerSwitchable = useCore((s) => switchesProvider(conversation, s.rpc?.features ?? []))
  const nativeDshPresets = useCore((s) => s.rpc?.features.includes('dsh-native-permission-presets') ?? false)
  const nativeModes = useCore((s) => s.rpc?.features.includes('codebuddy-native-permission-modes') ?? false)
  const tiersSupported = useCore((s) => s.rpc?.features.includes('chat-service-tier') ?? false)
  const providerModelsCurrent = useCore((s) => s.rpc?.features.includes('provider-models-current') ?? false)
  const [switchingProvider, setSwitchingProvider] = useState(false)
  const providers = useCore((s) => s.modelProviders)
  const agentDefaultModels = useCore((s) => s.chatSettings?.agentDefaultModels)
  const activeProvider = providerFor(providers, conversation.modelProvider, agent)
  const activeBackend = useAgentBackend(agent, Boolean(activeProvider))
  // A stage that lists levels only for the model it ran leaves a stopped chat's other models to the catalog, as core checks them.
  const fromCatalog = !running && (!state?.models.length || Boolean(agentDescriptor(agent).partialStageCatalog) || Boolean(conversation.providerChangePending))
  // A stage's list is its provider's models when it started; on a provider the next turn takes the
  // ones saved now, models added or removed since included.
  const onProviderCatalog = Boolean(activeProvider) && providerModelsCurrent
  const { catalog, refreshing: refreshingCatalog, refreshFailed: refreshCatalogFailed, refresh: refreshCatalog } = useAgentCatalogState(agent, fromCatalog || onProviderCatalog, activeProvider, conversation.modelProvider, next?.account ?? undefined)
  const stageModels = state?.models ?? []
  const availableModels = conversation.providerChangePending
    ? catalog?.models ?? []
    : (fromCatalog || (!running && onProviderCatalog)) && catalog?.models.length ? catalog.models
      : onProviderCatalog && catalog?.models.length ? catalog.models.map((each) => stageModels.find((staged) => staged.id === each.id) ?? each)
        : stageModels
  // An older core takes options only from a running agent.
  if (!running && !next && !repairPermission) return null
  // Work the agent left in the background runs on between turns, which take a new model as well.
  const idle = !running || conversation.chat?.turn === 'idle' || Boolean(conversation.chat?.betweenTurns)
  const set = (option: ChatOption, value: string) => {
    if (option !== 'permissionMode' || !running) {
      void perform((rpc) => rpc.call('conversations.setOption', { id, option, value }))
      return
    }
    beginPermissionSwitch(id, value)
    void perform((rpc) => rpc.call('conversations.setOption', { id, option, value }))
      .finally(() => endPermissionSwitch(id))
  }
  const permissionMode = (running ? state?.permissionMode : next?.permissionMode ?? state?.permissionMode) ?? null
  const modelId = (conversation.providerChangePending ? next?.model : running ? state?.model : next?.model ?? state?.model) ?? null
  const agentDefault = !running && !modelId ? agentDefaultModelChoice(agent, conversation.modelProvider, agentDefaultModels, catalog) : undefined
  // A model picked since takes its own default effort unless one was picked for it too.
  const effort = (conversation.providerChangePending ? next?.effort : running ? state?.effort : next?.effort ?? (next?.model && next.model !== state?.model ? null : state?.effort)) ?? (!running && !modelId ? agentDefault?.effort ?? null : null)
  const fallbackModel = (agentDefault ? availableModels.find((each) => each.id === agentDefault.model) : undefined) ?? (agentDefault ? undefined : availableModels.find((each) => each.isDefault))
  // Running stages offer exactly what the runtime reported; stopped ones follow the active backend.
  const waitingModes = nextStartModes(agent, state?.permissionModes ?? [], fallbackModel, activeBackend, Boolean(conversation.planOnly), Boolean(activeProvider))
  const offered = (running
    ? (state?.permissionModes ?? [])
    : !nativeDshPresets && !conversation.planOnly && !state?.permissionModes.length && agentDescriptor(agent).legacyPermissionModes
      ? permissionModesForClient(agent, startModes(agent, fallbackModel, activeBackend, Boolean(activeProvider)), false)
      : waitingModes
  ).filter((mode) => (nativeModes || (mode !== 'dontAsk' && mode !== 'fullAccess')) && (!isHelper(conversation) || helperAllowsMode(mode)) && (!memberMode || squadTeamModes(true).some((each) => each === mode)))
  const effectiveModelId = modelId ?? agentDefault?.model ?? null
  const model = availableModels.find((each) => each.id === effectiveModelId)
  const bypass = agentBypassMode(agent)
  const canShowUnavailableBypass = nativeDshPresets && agentDescriptor(agent).bypassWithReferences === false &&
    !modeManaged && !memberMode && !conversation.planOnly && (Boolean(conversation.discussionId) ||
      (running && offered.includes(agentDescriptor(agent).defaultStartMode) && !offered.includes(bypass)))
  const unavailableBypass = canShowUnavailableBypass ? bypass : null
  const unavailableReason = t(conversation.discussionId ? 'DiscussionDraft.permissionRequiresProtectedAttachments' : 'ChatOptionsBar.permissionUnavailableInSession')
  const shown = unavailableBypass && !offered.includes(unavailableBypass) ? [...offered, unavailableBypass] : offered
  const modes = withCurrent(shown, permissionMode)
  const models = model || !effectiveModelId
    ? availableModels
    : [{ id: effectiveModelId, label: effectiveModelId, description: null, efforts: effort ? [effort] : [], isDefault: false }, ...availableModels]
  const tierModel = model ?? (effectiveModelId ? undefined : availableModels.find((each) => each.isDefault))
  const tiers = serviceTierOptions(tiersSupported, agent, Boolean(activeProvider), tierModel)
  const serviceTier = running ? state?.serviceTier
    : next?.serviceTier ?? (activeProvider || (next?.model && next.model !== state?.model) ? null : state?.serviceTier)
  const later = running ? null : t('ChatOptionsBar.appliesWhenYouSendTheNextMessage')
  const permission = repairPermission ?? {
    value: permissionMode,
    options: modeOptions(agent, modes, shown).map((option) => {
      if (option.value === unavailableBypass) return { ...option, description: unavailableReason }
      if (conversation.workspaceReadOnly && !conversation.readOnlyByInstruction) return {
        ...option, label: conversation.squadRunId || conversation.profile ? t('ChatOptionsBar.readOnly') : t('ChatOptionsBar.readOnlyCoordination')
      }
      return option
    }),
    disabled: modeManaged || switchingPermission || (!agentDescriptor(agent).capabilities.optionsWhileBusy && !idle),
    onChange: (mode: string) => {
      if (mode === unavailableBypass) showError(unavailableReason)
      else set('permissionMode', mode)
    }
  }
  const permissionLabel = t(repairPermission ? 'SourceTaskDraft.executionPermission' : 'ChatHandoff.permissionMode')
  const permissionDescription = permission.value ? modeDescription(agent, permission.value) : null
  const permissionHint = repairPermission ? t('SourceTaskDraft.executionPermissionHint') : modeManaged ? t(conversation.profile ? 'AgentProfiles.fixedConfig' : 'ChatOptionsBar.useThisSquadSConfiguration') : switchingPermission ? t('ChatOptionsBar.switchingPermission') : memberMode ? t('ChatOptionsBar.squadMemberModeThisRun') : later ?? permissionDescription ?? undefined
  return (
    <>
      {(repairPermission || modes.length > 0) && (
        <ChatPicker
          {...permission}
          buttonIcon={<ShieldCheckIcon />}
          label={permissionLabel}
          placeholder={permissionLabel}
          tone={modeTone(permission.value)}
          title={permissionHint}
        />
      )}
      {repairPermission?.note && <span className="chat-repair-note">{repairPermission.note}</span>}
      {switchingPermission && (
        <span className="chat-suggestion-hint" role="status">{t('ChatOptionsBar.switchingPermission')}</span>
      )}
      {!permissionOnly && <>
      {providerSwitchable && <ProviderPicker agent={agent} value={conversation.modelProvider ?? null} hideWhenLocalOnly remember={false}
        disabled={switchingProvider || switchingPermission || !idle || Boolean(conversation.starting)}
        onChange={(modelProvider) => { void (async () => {
          if (!await askConfirm({ message: t('ProviderPicker.switchConfirm'), confirm: t('ProviderPicker.switch') })) return
          setSwitchingProvider(true)
          try { await perform((rpc) => rpc.call('conversations.setModelProvider', { id, modelProvider })) }
          finally { setSwitchingProvider(false) }
        })() }} />}
      {!conversation.modelProvider && !isHelper(conversation) && (
        <AccountPicker
          agent={agent}
          value={next?.account ?? null}
          disabled={managed || switchingProvider || switchingPermission || !idle}
          title={managed ? t(conversation.profile ? 'AgentProfiles.fixedConfig' : 'ChatOptionsBar.useThisSquadSConfiguration') : idle ? (running ? t('AccountPicker.restarts') : undefined) : t('AccountPicker.afterTurn')}
          onChange={(account) => void setConversationAccount(id, account)}
        />
      )}
      <span className="chat-dock-spacer" />
      {models.length > 0 && (
        <ChatModelPicker
          lead={<BrainIcon />}
          models={models.map((each) => ({ value: each.id, label: each.label, description: each.description, suffix: modelMeta(each), efforts: each.efforts.map(effortOption) }))}
          model={modelId}
          resolvedModel={effectiveModelId}
          effort={effort}
          disabled={managed || switchingProvider || switchingPermission || !idle}
          title={managed ? t(conversation.profile ? 'AgentProfiles.fixedConfig' : 'ChatOptionsBar.useThisSquadSConfiguration') : later ?? (idle ? undefined : t('ChatOptionsBar.changeModelAndReasoningEffortAfterThisTurn'))}
          onRefresh={!managed && !switchingProvider && !switchingPermission && idle ? refreshCatalog : undefined}
          refreshing={refreshingCatalog}
          refreshFailed={refreshCatalogFailed}
          onModel={(value) => set('model', value)}
          onEffort={(value) => set('effort', value)}
        />
      )}
      {tiers && (
        <ChatPicker
          lead={<SpeedIcon />}
          label={t('AgentProfiles.speed')}
          placeholder={t(serviceTier ? 'AgentProfiles.speed' : 'AgentProfiles.defaultSpeed')}
          value={serviceTier ?? (activeProvider ? 'inherit' : '')}
          tone={serviceTier && serviceTier !== 'default' ? 'fast' : undefined}
          options={tiers}
          align="end"
          disabled={managed || switchingProvider || switchingPermission || !idle}
          title={managed ? t(conversation.profile ? 'AgentProfiles.fixedConfig' : 'ChatOptionsBar.useThisSquadSConfiguration') : later ?? (idle ? undefined : t('ChatOptionsBar.changeSpeedAfterThisTurn'))}
          onChange={(value) => set('serviceTier', value)}
        />
      )}
      {!compact && state?.context && <ContextUsage context={state.context} />}
      </>}
    </>
  )
}
