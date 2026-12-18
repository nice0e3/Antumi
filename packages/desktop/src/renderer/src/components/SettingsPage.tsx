import { UsageSettings } from './UsageSettings'
import { getLocale, localized, t, tr, useLocale } from '../i18n'
import type { BrowserSite, BrowserStatus, WireUsage } from '@antumi/protocol'
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import { providerOptions } from './ProviderPicker'
import { ModelRoutePicker } from './ModelRoutePicker'
import { servingProviders } from '../model-provider-choice'
import { useProviderCatalog } from '../agent-models'
import { AGENT_KINDS, ANTUMI_TOOL_COUNTS, ANTUMI_TOOL_GROUPS, agentDescriptor, antumiToolsOn, isManagementToolGroup, MANAGEMENT_TOOL_GROUPS, DEFAULT_AGENT_CONCURRENCY, HISTORY_TOOLS, LANGUAGE_NAMES, PROTOCOL_VERSION, quickModel, TODO_TOOLS, TRANSLATE_LANGUAGES, UNATTENDED_MODES, type AgentKind, type AntumiToolGroup, type SourceDescriptor, type UnattendedMode } from '@antumi/protocol'
import packageJson from '../../../../package.json'
import { openProjectCodingRules, perform, setAwakeMode, setChatSettings, setSettingsOpen, useAwakeSupported, useCore, useBrowserSupported, useChatCommandsSupported, useCodingRulesSupported, useConfigTransferSupported, useConversationArchiveSupported, useKnowledgeBaseSupported, useMcpServersSupported, useModelProvidersSupported, useSessionImportSupported, useAccountsSupported, useAgentProxySupported, useProjectConfigEditSupported, useSkillsSupported, useTranslateSupported, useWireLogSupported } from '../core-store'
import { MAX_PROJECT_NAME, setPreference, usePreferences, type Preferences } from '../preferences'
import { renameProject } from '../project-names'
import { ProjectColorPicker } from './ProjectColorPicker'
import { ProjectIcon } from './ProjectIcon'
import { TitleEditor } from './TitleEditor'
import { UNATTENDED_LABEL } from '../schedules'
import { askConfirm } from '../confirm-dialog'
import { modeLabel } from './ChatOptionsBar'
import { detectedAgents, useInstalledAgents } from '../installed-agents'
import { PluginSettings } from './PluginSettings'
import { InstalledAgentsSettings } from './InstalledAgentsSettings'
import { TitleNamingSettings } from './TitleNamingSettings'
import { AutoArchiveSettings } from './AutoArchiveSettings'
import { WorktreeCleanSettings } from './WorktreeCleanSettings'
import { WorktreeRootSettings } from './WorktreeRootSettings'
import { PullRequestSettings } from './PullRequestSettings'
import { agentLabel, agoText } from '../labels'
import { appVersion, canManageLoginItem, canNotify, canShowIsland, canShowRequestPopup, getLoginItem, setLoginItem } from '../desktop-bridge'
import { updateCloseBehavior, useCloseBehavior, useCloseBehaviorSupported } from '../close-behavior'
import type { CloseBehavior } from '../../../shared/close-behavior'
import { formatBytes } from '../wire-entries'
import {
  AgentIcon,
  ArrowLeftIcon,
  BellIcon,
  BookIcon,
  BugIcon,
  ChatIcon,
  ContrastIcon,
  FolderIcon,
  GaugeIcon,
  GlobeIcon,
  InboxIcon,
  MegaphoneIcon,
  ArrowUpIcon,
  PlugIcon,
  CloudIcon,
  PersonIcon,
  PuzzleIcon,
  SearchIcon,
  SparkIcon,
  BoltIcon,
  RobotIcon,
  PulseIcon,
  RulesIcon,
  PhoneIcon, LaptopIcon, TuningIcon, MicIcon, PenLineIcon, NutIcon, CloseCircleIcon, DownloadIcon } from './icons'
import { ChatCommandSettings } from './ChatCommandSettings'
import { CodingRulesSettings } from './CodingRulesSettings'
import { VoiceSettings } from './VoiceSettings'
import { DefaultPermissionModeSettings } from './DefaultPermissionModeSettings'
import { KnowledgeBaseSettings } from './KnowledgeBaseSettings'
import { SkillsSettingsSection } from './SkillsSettingsSection'
import { McpSettingsSection } from './McpSettingsSection'
import { ConfigTransferSettings } from './ConfigTransferSettings'
import { SessionImportSettings } from './SessionImportSettings'
import { ArchivedConversationSettings } from './ArchivedConversationSettings'
import { ModelProviderSettings } from './ModelProviderSettings'
import { AgentAccountSettings } from './AgentAccountSettings'
import { AgentProxySettings } from './AgentProxySettings'
import { CopyButton } from './CopyButton'
import { checkStatusText, GIT_INSTALL_HINT } from '../environment-text'
import { settingsSectionOf, sourceSearchTerms, SOURCES_SECTION } from '../source-settings-route'
import { matches, matchesTerms, matchesTitle, searchPanel, sectionPanels } from '../settings-search'
import { SourceSettingsList } from './SourceSettingsList'
import { projectName } from './ProjectPicker'
import { Segmented, SettingsGroup, SettingsRow, Stepper, Toggle } from './SettingsControls'
import { MobileSettings, useMobileSupported } from './MobileSettings'
import { StorageSettings, useAttachmentSweepSupported } from './StorageSettings'
import { BackendLocationSettings } from './BackendLocationSettings'
import { useBackendLocationShown } from '../backend-location-state'
import { SupportSettings } from './SupportSettings'
import { ProjectConfigDialog, projectConfigSummary } from './ProjectConfigDialog'
import { useOccludesBrowser } from '../browser-occlusion'
import { UpdateSettings } from './UpdateNotice'
import { SettingsUpdateCount } from './SettingsUpdateCount'
import { PetSettings } from './PetSettings'
import { AppearanceSettings } from './AppearanceSettings'
import { KeyboardShortcutSettings } from './KeyboardShortcutSettings'
import './settings-page.css'

function NativeNotificationRows() {
  const notifications = usePreferences((s) => s.notifications)
  const island = usePreferences((s) => s.island)
  // Kept up always only where there is an island to keep: macOS.
  const islandOptions: { value: Preferences['island']; label: string }[] = [
    { value: 'off', label: t('SettingsPage.islandOff') },
    { value: 'requests', label: t('SettingsPage.islandWhenNeeded') },
    ...(canShowIsland() ? [{ value: 'always' as const, label: t('SettingsPage.always') }] : [])
  ]
  return (
    <>
      {canNotify() && (
        <SettingsRow
          label={t('SettingsPage.systemNotifications')}
          description={t('SettingsPage.whenTheWindowIsInTheBackgroundNotify')}
          control={(labelId) => <Toggle labelId={labelId} checked={notifications} onChange={(next) => setPreference('notifications', next)} />}
        />
      )}
      {canShowRequestPopup() && (
        <SettingsRow
          label={t('SettingsPage.islandLabel')}
          description={t('SettingsPage.islandDescription')}
          control={(labelId) => <Segmented labelId={labelId} value={island} options={islandOptions} onChange={(next) => setPreference('island', next)} />}
        />
      )}
    </>
  )
}

function WindowTraySettings() {
  const behavior = useCloseBehavior()
  const options: readonly { value: CloseBehavior; label: string }[] = [
    { value: 'tray', label: t('WindowTray.optionTray') },
    { value: 'quit', label: t('WindowTray.optionQuit') },
    { value: 'ask', label: t('WindowTray.optionAsk') }
  ]
  return (
    <SettingsRow
      label={t('WindowTray.closeActionLabel')}
      description={t('WindowTray.closeActionDescription')}
      control={(labelId) => (
        <Segmented labelId={labelId} value={behavior} options={options} onChange={(next) => void updateCloseBehavior(next)} />
      )}
    />
  )
}

function StartupSettings() {
  const [state, setState] = useState<{ supported: boolean; enabled: boolean } | null>(null)
  // Read again on focus: the user may have just changed it in System Settings or Task Manager.
  useEffect(() => {
    let live = true
    const read = () => void getLoginItem().then((found) => { if (live) setState(found) })
    read()
    window.addEventListener('focus', read)
    return () => { live = false; window.removeEventListener('focus', read) }
  }, [])
  const toggle = async (enabled: boolean) => {
    setState((current) => current && { ...current, enabled })
    setState(await setLoginItem(enabled))
  }
  return (
    <SettingsRow
      label={t('Startup.openAtLoginLabel')}
      description={t('Startup.openAtLoginDescription')}
      control={(labelId) => (
        <Toggle labelId={labelId} checked={state?.enabled ?? false} disabled={!state?.supported} onChange={(next) => void toggle(next)} />
      )}
    />
  )
}

function GeneralSettings() {
  const language = usePreferences((s) => s.language)
  const pauseBackgroundAnimations = usePreferences((s) => s.pauseBackgroundAnimations)
  const closeBehavior = useCloseBehaviorSupported()
  const storage = useAttachmentSweepSupported()
  return (
    <>
      <SettingsGroup>
        <SettingsRow label={t('language.interfaceLanguage')} description={t('language.description')}
          control={(labelId) => <Segmented labelId={labelId} value={language} onChange={(value) => setPreference('language', value)}
            options={[{ value: 'system', label: t('SettingsPage.system') }, { value: 'zh-CN', label: '简体中文' }, { value: 'en', label: 'English' }]} />} />
        {canManageLoginItem() && <StartupSettings />}
        {closeBehavior && <WindowTraySettings />}
        <SettingsRow label={t('SettingsPage.pauseBackgroundAnimations')} description={t('SettingsPage.pauseBackgroundAnimationsDescription')}
          control={(labelId) => <Toggle labelId={labelId} checked={pauseBackgroundAnimations} onChange={(next) => setPreference('pauseBackgroundAnimations', next)} />} />
      </SettingsGroup>
      {storage && <StorageSettings />}
    </>
  )
}

// The model one agent does small jobs with: its cheapest by default, which the first option names, or
// one the user picked from its catalog.
function QuickModelPicker({ agent }: { agent: AgentKind }) {
  const [providerId, setProviderId] = useState<string | null>(null)
  const providers = servingProviders(useCore((state) => state.modelProviders), agent)
  const provider = useCore((state) => state.modelProviders.find((item) => item.id === providerId))
  const catalog = useProviderCatalog(agent, providerId)
  const ownModel = usePreferences((s) => s.quickModels[agent])
  const picked = provider?.smallModel ?? ownModel ?? ''
  const cheapest = quickModel(agentDescriptor(agent).quickModels, catalog)
  const cheapestLabel = catalog?.models.find((model) => model.id === cheapest)?.label ?? (catalog === undefined ? '…' : t('ChatPicker.defaultModel'))
  const automatic = t('SettingsPage.automatic', { cheapestLabel: cheapestLabel })
  // Small jobs take no effort or speed, so models list bare and the menu has no rows below them.
  const listed = (catalog?.models ?? []).map((model) => ({ value: model.id, label: model.label, description: model.description || undefined, efforts: [] }))
  const models = [
    ...listed,
    // A pick the catalog no longer lists stays shown, saying what translates in its place, so it can
    // be changed; core falls back on the cheapest the same way.
    ...(picked && !catalog?.models.some((model) => model.id === picked)
      ? [{ value: picked, label: catalog ? t('SettingsPage.unavailableUsingAutomatic', { picked: picked, cheapestLabel: cheapestLabel }) : picked, efforts: [] }]
      : [])
  ]
  const hasProviders = agentDescriptor(agent).capabilities.modelProviders.length > 0
  const pick = (value: string) => {
    if (provider) {
      void perform((rpc) => rpc.call('modelProviders.save', { ...provider, apiKey: null, smallModel: value }))
      return
    }
    const { [agent]: _gone, ...rest } = usePreferences.getState().quickModels
    setPreference('quickModels', value ? { ...rest, [agent]: value } : rest)
    if (useCore.getState().chatSettings?.titleModels !== undefined) {
      void setChatSettings({ titleModels: usePreferences.getState().quickModels })
    }
  }
  // The provider only picks whose small model shows here, so it is not remembered as a chat's is;
  // Automatic is the agent's own, as a provider always names its small model.
  return (
    <span className="quick-model">
      <AgentIcon agent={agent} />
      <span className="quick-model-agent">{agentLabel(agent)}</span>
      <ModelRoutePicker
        providers={hasProviders ? providerOptions(agent, providers, providerId) : []}
        provider={providerId ?? ''}
        onProvider={(next) => setProviderId(next || null)}
        onManage={hasProviders ? () => setSettingsOpen(true, 'model-providers') : undefined}
        placeholder={provider ? t('SettingsPage.automatic_1569') : automatic}
        models={providerId && !provider ? [] : models}
        model={picked || null}
        effort={null}
        defaultChoice={provider ? null : { label: automatic, description: t('SettingsPage.cheapestSmallModel') }}
        onDefault={provider ? undefined : () => pick('')}
        onModel={pick}
        onEffort={() => {}}
        tone={providerId && !provider ? 'warning' : undefined}
        title={providerId && !provider ? t('ProviderPicker.unavailableHint') : undefined}
        align="end"
        placement="below"
      />
    </span>
  )
}

function TranslationRows() {
  const to = usePreferences((s) => s.translateTo)
  const auto = usePreferences((s) => s.autoTranslate)
  const supported = useTranslateSupported()
  return (
    <>
      {!supported && <p className="muted">{t('SettingsPage.theConnectedCoreIsTooOldToTranslate')}</p>}
      <SettingsRow
        label={t('SettingsPage.translateTo')}
        description={t('SettingsPage.aTranslateButtonAppearsWhenAReplyIs')}
        control={(labelId) => (
          <Segmented labelId={labelId} value={to} options={TRANSLATE_LANGUAGES.map((value) => ({ value, label: LANGUAGE_NAMES[value] }))} onChange={(next) => setPreference('translateTo', next)} />
        )}
      />
      <SettingsRow
        label={t('SettingsPage.autoTranslate')}
        description={t('SettingsPage.translateOnlyRepliesVisibleOnScreenClickOriginal')}
        control={(labelId) => <Toggle labelId={labelId} checked={auto} onChange={(next) => setPreference('autoTranslate', next)} />}
      />
    </>
  )
}

// The hosted browser's state in a few words, and what to do about it.
function browserStatusText(status: BrowserStatus | null): string {
  if (!status) return t('SettingsPage.checking')
  switch (status.state) {
    case 'app-closed':
      return t('SettingsPage.notConnectedTheBrowserRunsInTheAntumi')
    case 'starting':
      return t('SettingsPage.starting')
    case 'ready':
      return status.running ? t('SettingsPage.readyAndRunning') : t('SettingsPage.ready')
    case 'error':
      return t('SettingsPage.error', { value1: status.message ?? t('BrowserPanel.unknownError') })
  }
}

function BrowserRows() {
  const status = useCore((s) => s.browser)
  const openOnTab = usePreferences((s) => s.openBrowserOnTab)
  return (
    <>
      <SettingsRow
        label={t('BrowserSidePanel.browser')}
        description={t('SettingsPage.agentOpensScreenshotsAndInteractsWithPagesIn')}
        control={() => <span className="muted">{browserStatusText(status)}</span>}
      />
      <SettingsRow
        label={t('SettingsPage.showBrowserAutomaticallyWhenAgentOpensAPage')}
        description={t('SettingsPage.whenOffClickOpenOnThePageCard')}
        control={(labelId) => (
          <Toggle labelId={labelId} checked={openOnTab} onChange={(next) => setPreference('openBrowserOnTab', next)} />
        )}
      />
      <AlwaysAllowedSites />
    </>
  )
}

// The sites agents open in every conversation without asking, each to be taken back here.
function AlwaysAllowedSites() {
  const rpc = useCore((s) => s.rpc)
  const supported = rpc?.features.includes('browser-sites') ?? false
  const [sites, setSites] = useState<BrowserSite[] | null>(null)
  useEffect(() => {
    if (!supported) return
    void perform((rpc) => rpc.call('browser.sites', {})).then((list) => list && setSites(list))
  }, [rpc, supported])
  if (!supported) return null
  const forget = async (host: string) => {
    if (await perform((rpc) => rpc.call('browser.forgetSite', { host }))) setSites((current) => current?.filter((site) => site.host !== host) ?? null)
  }
  return (
    <>
      <SettingsRow
        label={t('SettingsPage.alwaysAllowedSites')}
        description={t('SettingsPage.alwaysAllowedSitesDescription')}
        control={() => sites?.length === 0 ? <span className="muted">{t('SettingsPage.noAlwaysAllowedSites')}</span> : null}
      />
      {sites?.map((site) => (
        <SettingsRow
          key={site.host}
          label={site.host}
          description={t('SettingsPage.siteAllowedAgo', { ago: agoText(site.allowedAt) })}
          control={() => <button type="button" className="button small" onClick={() => void forget(site.host)}>{t('SettingsPage.removeSite')}</button>}
        />
      ))}
    </>
  )
}

function AgentSettings() {
  return (
    <SettingsGroup>
      <InstalledAgentsSettings />
    </SettingsGroup>
  )
}

// Older cores may only offer one of the two settings groups.
function useRunSettingsShown(): boolean {
  const awakeSupported = useAwakeSupported()
  const awake = useCore((s) => s.awake)
  const chatSettings = useCore((s) => s.chatSettings)
  return chatSettings?.maxConcurrentAgents !== undefined || Boolean(chatSettings?.agentConcurrency) || (awakeSupported && Boolean(awake))
}

function usePermissionSettingsShown(): boolean {
  const chatSettings = useCore((s) => s.chatSettings)
  return chatSettings?.defaultPermissionMode !== undefined || Boolean(chatSettings?.unattendedMode)
}

function RunSettings() {
  const awakeSupported = useAwakeSupported()
  const awake = useCore((s) => s.awake)
  const chatSettings = useCore((s) => s.chatSettings)
  // Turned off still counts: its limit holds once it is back on.
  const found = detectedAgents(useCore((s) => s.environment))
  const [perAgentOpen, setPerAgentOpen] = useState(false)
  const concurrency = chatSettings?.agentConcurrency
  return (
    <>
      {chatSettings?.maxConcurrentAgents !== undefined && (
        <SettingsRow
          label={t('SettingsPage.maximumConcurrentAgents')}
          description={t('SettingsPage.atTheLimitNewConversationsMustWaitAnd')}
          control={(labelId) => (
            <Stepper labelId={labelId} value={chatSettings.maxConcurrentAgents ?? 20} min={1} max={50} unit={t('SettingsPage.items')} onChange={(maxConcurrentAgents) => void setChatSettings({ maxConcurrentAgents })} />
          )}
        />
      )}
      {/* One row per agent makes a long page; folded, the current limits still read at a glance. */}
      {concurrency && found.length > 0 && (
        <SettingsRow
          label={t('SettingsPage.perAgentLimits')}
          description={found.map((agent) => `${agentLabel(agent)} ${concurrency[agent] ?? DEFAULT_AGENT_CONCURRENCY}`).join(' · ')}
          control={() => (
            <button type="button" className="button ghost" aria-expanded={perAgentOpen} onClick={() => setPerAgentOpen(!perAgentOpen)}>
              {t(perAgentOpen ? 'ChatPlan.collapse' : 'SettingsPage.adjust')}
            </button>
          )}
        />
      )}
      {concurrency && perAgentOpen && found.map((agent) => (
        <SettingsRow
          key={agent}
          label={t('SettingsPage.concurrency', { value1: agentLabel(agent) })}
          control={(labelId) => (
            <Stepper labelId={labelId} value={concurrency[agent] ?? DEFAULT_AGENT_CONCURRENCY} min={1} max={50} unit={t('SettingsPage.items')} onChange={(count) => void setChatSettings({ agentConcurrency: { [agent]: count } })} />
          )}
        />
      ))}
      {awakeSupported && awake && (
        <SettingsRow
          label={t('SettingsPage.keepComputerAwake')}
          description={t('SettingsPage.agentsWaitingForYourInputDoNotPrevent')}
          control={(labelId) => (
            <Segmented
              labelId={labelId}
              value={awake.mode}
              onChange={(mode) => void setAwakeMode(mode)}
              options={[
                { value: 'on', label: t('SettingsPage.always') },
                { value: 'auto', label: t('SettingsPage.whileAgentsWorkOrSchedulesArePending') },
                { value: 'off', label: t('common.off') }
              ]}
            />
          )}
        />
      )}
    </>
  )
}

// Allowing everything is said out loud once more before it takes effect.
async function chooseUnattendedMode(unattendedMode: UnattendedMode): Promise<void> {
  if (unattendedMode === 'bypass' && !await askConfirm({ message: t('SettingsPage.confirmUnattendedBypass'), confirm: t('ChatPlan.allowEverything') })) return
  await setChatSettings({ unattendedMode })
}

// What an agent may do while nobody answers it, and what of the user's it may reach.
function PermissionSettings() {
  const chatSettings = useCore((s) => s.chatSettings)
  // A core that allows every such run everything has nothing left to choose here.
  const allowed = useCore((s) => s.rpc?.features.includes('unattended-allowed') ?? false)
  // The mode careful means for each agent here, as it is when the model allows it.
  const careful = useInstalledAgents().filter((agent) => agentDescriptor(agent).capabilities.unattended)
    .map((agent) => t('SettingsPage.carefulModeOf', { value1: agentLabel(agent), value2: modeLabel(agent, agentDescriptor(agent).unattendedModes?.[0] ?? 'acceptEdits') }))
  return (
    <>
      <DefaultPermissionModeSettings />
      {chatSettings?.unattendedMode && allowed && (
        <SettingsRow
          label={t('SettingsPage.scheduledRunPermissions')}
          description={t('SettingsPage.unattendedRunsAllowEverything')}
          control={() => <span className="muted">{UNATTENDED_LABEL.bypass}</span>}
        />
      )}
      {chatSettings?.unattendedMode && !allowed && (
        <SettingsRow
          label={t('SettingsPage.scheduledRunPermissions')}
          description={t('SettingsPage.scheduledTasksAndConversationsStartUnattendedInThis', { value1: careful.length ? t('SettingsPage.carefulModes', { value1: new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(careful) }) : '' })}
          control={(labelId) => (
            <Segmented
              labelId={labelId}
              value={chatSettings.unattendedMode ?? 'acceptEdits'}
              onChange={(unattendedMode) => void chooseUnattendedMode(unattendedMode)}
              options={UNATTENDED_MODES.map((value) => ({ value, label: UNATTENDED_LABEL[value] }))}
            />
          )}
        />
      )}
    </>
  )
}

// On a core that lets the user choose: to-dos and history by their own settings, the rest by group.
function useAntumiToolsShown(): boolean {
  const chatSettings = useCore((s) => s.chatSettings)
  return chatSettings?.userTodos !== undefined || chatSettings?.readHistory !== undefined || chatSettings?.antumiTools !== undefined
}

type ToolGroupText = () => { label: string; description: string }

const TOOL_GROUP_TEXT: Record<AntumiToolGroup, ToolGroupText> = {
  terminal: () => ({ label: t('AntumiToolSettings.terminal'), description: t('AntumiToolSettings.terminalDescription') }),
  pullRequests: () => ({ label: t('AntumiToolSettings.pullRequests'), description: t('AntumiToolSettings.pullRequestsDescription') }),
  browser: () => ({ label: t('AntumiToolSettings.browser'), description: t('AntumiToolSettings.browserDescription') }),
  profiles: () => ({ label: t('AntumiToolSettings.profiles'), description: t('AntumiToolSettings.profilesDescription') }),
  squads: () => ({ label: t('AntumiToolSettings.squads'), description: t('AntumiToolSettings.squadsDescription') }),
  schedules: () => ({ label: t('AntumiToolSettings.schedules'), description: t('AntumiToolSettings.schedulesDescription') }),
  routines: () => ({ label: t('AntumiToolSettings.routines'), description: t('AntumiToolSettings.routinesDescription') }),
  skills: () => ({ label: t('AntumiToolSettings.skills'), description: t('AntumiToolSettings.skillsDescription') }),
  chatCommands: () => ({ label: t('AntumiToolSettings.chatCommands'), description: t('AntumiToolSettings.chatCommandsDescription') })
}

// The count leads, so a long description still shows how much a group adds.
const withCount = (count: number, description: string) => `${t('AntumiToolSettings.count', { count })} · ${description}`

function ToolGroupRow({ group, on }: { group: AntumiToolGroup; on: boolean }) {
  const text = TOOL_GROUP_TEXT[group]()
  return (
    <SettingsRow
      label={text.label}
      description={withCount(ANTUMI_TOOL_COUNTS[group], text.description)}
      control={(labelId) => (
        <Toggle labelId={labelId} checked={on} onChange={(next) => void setChatSettings({ antumiTools: { [group]: next } })} />
      )}
    />
  )
}

function AntumiToolSettings() {
  const chatSettings = useCore((s) => s.chatSettings)
  const groups = chatSettings?.antumiTools
  const on = antumiToolsOn(groups)
  // Folded like the per-agent limits: what is on still reads at a glance.
  const [managementOpen, setManagementOpen] = useState(false)
  const managing = MANAGEMENT_TOOL_GROUPS.filter((group) => on[group])
  const managementCount = MANAGEMENT_TOOL_GROUPS.reduce((sum, group) => sum + ANTUMI_TOOL_COUNTS[group], 0)
  return (
    <>
      {chatSettings?.userTodos !== undefined && (
        <SettingsRow
          label={t('AntumiToolSettings.todos')}
          description={withCount(TODO_TOOLS.length, t('AntumiToolSettings.todosDescription'))}
          control={(labelId) => (
            <Toggle labelId={labelId} checked={chatSettings.userTodos ?? true} onChange={(next) => void setChatSettings({ userTodos: next })} />
          )}
        />
      )}
      {chatSettings?.readHistory !== undefined && (
        <SettingsRow
          label={t('AntumiToolSettings.history')}
          description={withCount(HISTORY_TOOLS.length, t('AntumiToolSettings.historyDescription'))}
          control={(labelId) => (
            <Toggle labelId={labelId} checked={chatSettings.readHistory ?? true} onChange={(next) => void setChatSettings({ readHistory: next })} />
          )}
        />
      )}
      {groups !== undefined && ANTUMI_TOOL_GROUPS.filter((group) => !isManagementToolGroup(group)).map((group) => (
        <ToolGroupRow key={group} group={group} on={on[group]} />
      ))}
      {groups !== undefined && (
        <SettingsRow
          label={t('AntumiToolSettings.management')}
          description={withCount(managementCount, managing.length === 0
            ? t('AntumiToolSettings.managementAllOff')
            : t('AntumiToolSettings.managementOn', { value1: managing.map((group) => TOOL_GROUP_TEXT[group]().label).join('、') }))}
          control={() => (
            <button type="button" className="button ghost" aria-expanded={managementOpen} onClick={() => setManagementOpen(!managementOpen)}>
              {t(managementOpen ? 'ChatPlan.collapse' : 'SettingsPage.adjust')}
            </button>
          )}
        />
      )}
      {groups !== undefined && managementOpen && MANAGEMENT_TOOL_GROUPS.map((group) => (
        <ToolGroupRow key={group} group={group} on={on[group]} />
      ))}
    </>
  )
}

const isolatedHistoryDescriptions: Partial<Record<AgentKind, () => string>> = {
  opencode: () => t('ConversationSettings.opencodeIsolationCredentials'),
  gemini: () => t('ConversationSettings.geminiIsolationCredentials'),
  hermes: () => t('ConversationSettings.hermesIsolationCredentials')
}

function useHistoryIsolationShown(): boolean {
  return useCore((s) => s.chatSettings?.isolatedHistoryByAgent !== undefined || s.chatSettings?.isolatedHistory !== undefined)
}

function ConversationIsolationSettings() {
  const isolation = useCore((s) => s.chatSettings?.isolatedHistoryByAgent)
  const codexIsolation = useCore((s) => s.chatSettings?.isolatedHistory)
  return (
    <>
      <p className="settings-note muted">{t('ConversationSettings.isolationDescription')}</p>
      {AGENT_KINDS.filter((agent) => isolation === undefined ? agent === 'codex' : agentDescriptor(agent).capabilities.isolatedHistory).map((agent) => {
        const description = isolatedHistoryDescriptions[agent]
        return <SettingsRow
          key={agent}
          label={agentLabel(agent)}
          description={description?.()}
          control={(labelId) => (
            <Toggle
              labelId={labelId}
              checked={isolation?.[agent] ?? (agent === 'codex' && (codexIsolation ?? false))}
              onChange={(enabled) => void setChatSettings(isolation === undefined ? { isolatedHistory: enabled } : { isolatedHistoryByAgent: { [agent]: enabled } })}
            />
          )}
        />
      })}
    </>
  )
}

function ConversationGeneralSettings() {
  const chatSettings = useCore((s) => s.chatSettings)
  const installed = useInstalledAgents()
  return (
    <>
      {chatSettings && (
        <SettingsRow
          label={t('SettingsPage.suggestNextStepsAfterEachTurn')}
          description={t('SettingsPage.predictYourNextMessageInGrayAfterEach')}
          control={(labelId) => (
            <Toggle labelId={labelId} checked={chatSettings.promptSuggestions} onChange={(next) => void setChatSettings({ promptSuggestions: next })} />
          )}
        />
      )}
      <TitleNamingSettings />
      <AutoArchiveSettings />
      <WorktreeRootSettings />
      <WorktreeCleanSettings />
      <PullRequestSettings />
      <TranslationRows />
      <SettingsRow
        label={t('SettingsPage.modelForQuickTasks_1609')}
        description={t('SettingsPage.useThisAgentSModelForTranslationCommit')}
        control={() => (
          <span className="quick-models">
            {installed.map((agent) => <QuickModelPicker key={agent} agent={agent} />)}
          </span>
        )}
      />
    </>
  )
}

function ProjectSettings() {
  const connected = useCore((s) => s.connection === 'connected')
  const [projects, setProjects] = useState<string[] | null>(null)

  useEffect(() => {
    if (connected) {
      void perform((rpc) => rpc.call('projects.recent', {})).then((recent) => setProjects(recent ?? []))
    }
  }, [connected])

  const forget = async (projectPath: string) => {
    if (await perform((rpc) => rpc.call('projects.forget', { path: projectPath }))) {
      setProjects((current) => current?.filter((entry) => entry !== projectPath) ?? null)
    }
  }

  if (!connected) {
    return <p className="settings-empty">{t('ChatCommandSettings.connectToAntumiCoreToView')}</p>
  }
  if (projects === null) {
    return <p className="settings-empty">{t('DashboardPanel.loading')}</p>
  }
  if (projects.length === 0) {
    return <p className="settings-empty">{t('SettingsPage.noRecentProjectsProjectsAddedToTasksOr')}</p>
  }
  return (
    <>
      <ProjectIconStyleRow />
      <ul className="settings-project-list">
        {projects.map((projectPath) => <ProjectRow key={projectPath} projectPath={projectPath} onForget={() => void forget(projectPath)} />)}
      </ul>
    </>
  )
}

function ProjectIconStyleRow() {
  const style = usePreferences((state) => state.projectIconStyle)
  return <SettingsRow
    label={t('ProjectIconStyle.label')}
    control={(labelId) => <Segmented labelId={labelId} value={style} onChange={(next) => setPreference('projectIconStyle', next)} options={[
      { value: 'auto', label: t('ProjectIconStyle.auto') },
      { value: 'letters', label: t('ProjectIconStyle.letters') },
      { value: 'folder', label: t('ProjectIconStyle.folder') }
    ]} />}
  />
}

// What a project's config holds, in a few words; asked of core when the row shows and after a save.
function ProjectRow({ projectPath, onForget }: { projectPath: string; onForget: () => void }) {
  const editable = useProjectConfigEditSupported()
  const codingRules = useCodingRulesSupported()
  const rpc = useCore((s) => s.rpc)
  const [summary, setSummary] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [reads, setReads] = useState(0)
  const [renaming, setRenaming] = useState(false)
  useEffect(() => {
    if (!rpc || !editable) return
    let current = true
    rpc.call('projects.config', { path: projectPath }).then(
      (info) => { if (current) setSummary(info ? projectConfigSummary(info.config) : null) },
      () => { if (current) setSummary(t('SettingsPage.invalidFormat')) }
    )
    return () => { current = false }
  }, [rpc, editable, projectPath, reads])
  return (
    <li className="settings-project">
      <ProjectIcon path={projectPath} />
      {renaming
        ? <TitleEditor title={projectName(projectPath)} label={t('ConversationList.projectName')} maxLength={MAX_PROJECT_NAME} onSave={(name) => renameProject(projectPath, name)} onDone={() => setRenaming(false)} />
        : <span className="settings-project-name">{projectName(projectPath)}</span>}
      <span className="settings-project-path mono" title={projectPath}>
        {projectPath}
      </span>
      {summary && <span className="settings-project-config muted">{summary}</span>}
      <ProjectColorPicker path={projectPath} />
      <span className="settings-project-actions">
        <button type="button" className="tool-button" aria-label={t('ConversationActions.rename')} data-tooltip={t('ConversationActions.rename')} onClick={() => setRenaming(true)}><PenLineIcon /></button>
        {codingRules && !editable && <button type="button" className="tool-button" aria-label={t('CodingRules.title')} data-tooltip={t('CodingRules.title')} onClick={() => openProjectCodingRules(projectPath)}><RulesIcon /></button>}
        {editable && <button type="button" className="tool-button" aria-label={t('ProjectConfigDialog.projectConfiguration')} data-tooltip={t('ProjectConfigDialog.projectConfiguration')} onClick={() => setEditing(true)}><NutIcon /></button>}
        <button type="button" className="tool-button" aria-label={t('ChatQuoteCards.remove')} data-tooltip={t('ChatQuoteCards.remove')} data-tooltip-side="top-end" onClick={onForget}><CloseCircleIcon /></button>
      </span>
      {editing && <ProjectConfigDialog projectPath={projectPath} onClose={() => setEditing(false)} onSaved={() => setReads((count) => count + 1)} />}
    </li>
  )
}

// Read when the section opens and after each change: the wire log grows while agents run.
function DebugSettings() {
  const rpc = useCore((s) => s.rpc)
  const wireLog = useCore((s) => s.chatSettings?.wireLog ?? false)
  const [usage, setUsage] = useState<WireUsage | null>(null)
  const [clearing, setClearing] = useState(false)
  useEffect(() => {
    if (!rpc) return
    let current = true
    void rpc.call('debug.wireUsage', {}).then((found) => { if (current) setUsage(found) }, () => {})
    return () => { current = false }
  }, [rpc, wireLog])
  const clear = async () => {
    if (!rpc || clearing) return
    setClearing(true)
    const left = await perform((connection) => connection.call('debug.clearWire', {}))
    if (left) setUsage(left)
    setClearing(false)
  }
  return (
    <>
      <SettingsRow
        label={t('SettingsPage.recordRawAgentTraffic')}
        description={t('SettingsPage.recordEveryIncomingAndOutgoingLineIncludingStderr')}
        control={(labelId) => <Toggle labelId={labelId} checked={wireLog} onChange={(next) => void setChatSettings({ wireLog: next })} />}
      />
      <SettingsRow
        label={t('SettingsPage.alreadyRecorded')}
        description={t('SettingsPage.storedInAntumiSessionsSessionWireUpTo', { value1: usage ? t('SettingsPage.segmentsTotal', { value1: usage.files, value2: formatBytes(usage.bytes) }) : '' })}
        control={() => (
          <button type="button" className="button" disabled={clearing || !usage || usage.files === 0} onClick={() => void clear()}>{t('SettingsPage.deleteAll')}</button>
        )}
      />
    </>
  )
}

const CONNECTION_TEXT = localized(() => ({ connected: t('SettingsPage.connected'), connecting: t('SettingsPage.connecting'), 'waiting-for-core': t('SettingsPage.waitingForCoreToStart') } as const))

// Not an agent, but every task needs it for its worktree: what core found, and how to install it.
function GitRow() {
  const git = useCore((s) => s.environment?.checks.find((check) => check.tool === 'git'))
  if (!git) return null
  const missing = git.status === 'missing'
  return (
    <SettingsRow
      label="Git"
      description={missing ? t('SettingsPage.eachTaskRunsInItsOwnWorktreeWhich') : (git.path ?? undefined)}
      control={() => (
        <span className="git-status">
          <span className="environment-pill" data-level={missing ? 'danger' : 'ok'}>{checkStatusText(git)}</span>
          {missing && (
            <span className="environment-fix">
              <code>{GIT_INSTALL_HINT()}</code>
              <CopyButton text={GIT_INSTALL_HINT()} label={t('InstalledAgentsSettings.copyCommand')} />
            </span>
          )}
        </span>
      )}
    />
  )
}

function AboutSettings() {
  const connection = useCore((s) => s.connection)
  const failure = useCore((s) => s.connectionError)
  // What runs, not what the renderer was built from: a beta build sets its own version.
  const [version, setVersion] = useState(packageJson.version)
  useEffect(() => {
    void appVersion().then((running) => { if (running) setVersion(running) })
  }, [])
  return (
    <>
      <SettingsRow label={t('SettingsPage.desktopVersion')} control={() => <span className="mono">{version}</span>} />
      <UpdateSettings />
      <SettingsRow label={t('SettingsPage.protocolVersion')} control={() => <span className="mono">{PROTOCOL_VERSION}</span>} />
      <SettingsRow
        label="Antumi core"
        // Selectable here, unlike the status bar's tooltip, so it can go into a bug report.
        description={connection === 'connecting' && failure ? t('StatusBar.lastConnectionFailure', { value1: failure }) : undefined}
        control={() => (
          <span className="connection" data-state={connection}>
            <span className="connection-dot" aria-hidden="true" />
            {CONNECTION_TEXT[connection]}
          </span>
        )}
      />
      <GitRow />
    </>
  )
}

type SettingsPanel = {
  id: string
  title: string
  description?: string
  keywords?: readonly string[]
  Body: (props: { selectedId: string; onSelect: (id: string) => void }) => ReactElement
  grouped?: true
}

type Section = SettingsPanel & {
  group: string
  Icon: () => ReactElement
  tabs?: readonly SettingsPanel[]
  action?: SettingsPanel
  // Parts of the page that search and links reach by their own id (settings-search.ts).
  rows?: readonly SettingsPanel[]
}

// Off for most, and its settings bring the stage, the lines and their styles: loaded when opened.
const LazyDanmakuSettings = lazy(() => import('./DanmakuSettings').then((module) => ({ default: module.DanmakuSettings })))
function DanmakuSettings() {
  return (
    <Suspense fallback={null}>
      <LazyDanmakuSettings />
    </Suspense>
  )
}

const DANMAKU_SEARCH_TERMS = localized(() => [
  t('Danmaku.title'), t('Danmaku.description'), t('Danmaku.scope'), t('Danmaku.areaPercent'), t('Danmaku.maxVisible'),
  'danmaku', 'bullet', 'commentary', 'roast', 'encourage', 'skin', '弹幕', '毒舌', '激励', '抽象', '吐槽', '自定义人设', '混合', '皮肤'
])

function NotificationSettings({ selectedId, onSelect }: { selectedId: string; onSelect: (id: string) => void }) {
  const id = useId()
  if (!canNotify() && !canShowRequestPopup()) return <DanmakuSettings />

  const tabs = [
    { id: 'notifications', label: t('SettingsPage.notificationGeneral'), panel: <SettingsGroup><NativeNotificationRows /></SettingsGroup> },
    { id: 'danmaku', label: t('Danmaku.title'), panel: <DanmakuSettings /> }
  ]
  const onTabsKey = (event: KeyboardEvent<HTMLDivElement>) => {
    let next: number
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowRight': next = selectedId === 'danmaku' ? 0 : 1; break
      case 'Home': next = 0; break
      case 'End': next = 1; break
      default: return
    }
    const tab = tabs[next]
    if (!tab) return
    event.preventDefault()
    onSelect(tab.id)
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
  }

  return (
    <>
      <div className="segmented notification-settings-tabs" role="tablist" aria-label={t('SettingsPage.notifications')} onKeyDown={onTabsKey}>
        {tabs.map((tab) => (
          <button key={tab.id} id={`${id}-tab-${tab.id}`} type="button" role="tab" aria-selected={tab.id === selectedId}
            aria-controls={`${id}-panel-${tab.id}`} tabIndex={tab.id === selectedId ? 0 : -1} onClick={() => onSelect(tab.id)}>
            {tab.label}
          </button>
        ))}
      </div>
      {tabs.map((tab) => (
        <div key={tab.id} id={`${id}-panel-${tab.id}`} role="tabpanel" aria-labelledby={`${id}-tab-${tab.id}`} hidden={tab.id !== selectedId} tabIndex={0}>
          {tab.id === selectedId && tab.panel}
        </div>
      ))}
    </>
  )
}

const SECTIONS: readonly Section[] = localized(() => ([
  {
    id: 'appearance',
    group: t('SettingsPage.interface'),
    title: t('SettingsPage.appearance'),
    description: t('SettingsPage.colorsChatAndTerminalDisplay'),
    keywords: [t('MarkdownTheme.reading'), 'Markdown', 'md', t('MarkdownTheme.title'), t('SettingsPage.theme'), t('SettingsPage.light'), t('SettingsPage.dark'), t('SettingsPage.system'), t('SettingsPage.colors'), t('SettingsPage.palette'), t('SettingsPage.terminal'), t('SettingsPage.code'), t('SettingsPage.fontSize'), t('SettingsPage.font'), t('SettingsPage.lineHeight'), t('SettingsPage.prompt'), 'zsh', t('SettingsPage.chat'), t('SettingsPage.width'), t('SettingsPage.fullWidth'), t('FileSource.fold'), t('ModelBreakdown.turns'), t('SettingsPage.worked'), t('SettingsPage.chineseFont'), t('SettingsControls.resetToDefault_1523'), t('CjkFontPicker.default')],
    Icon: ContrastIcon,
    Body: AppearanceSettings,
    grouped: true
  },
  {
    id: 'pet',
    group: t('SettingsPage.interface'),
    title: t('Pet.title'),
    description: t('Pet.description'),
    keywords: ['pet', 'pets', 'mascot', 'companion', 'hud', 'dnd', 'mini', 'desktop', 'moss', 'zip', 'clay', '宠物', '桌面宠物', '伴侣', '蚂蚁', '吉祥物', '毛毡', '软陶', '漫画', '状态面板', '权限气泡', '勿扰', '迷你模式', '贴边', '透明度', '音效', '位置记忆', 'custom', 'sprite', '自定义', '素材', '规范', t('Pet.size'), t('Pet.opacity'), t('Pet.mode'), t('Pet.activity'), t('Pet.dnd'), t('Pet.hudToggle'), t('Pet.permissionBubbleToggle'), t('Pet.edgeSnap'), t('Pet.notifySound'), t('Pet.createYourOwn')],
    Icon: SparkIcon,
    Body: PetSettings,
    grouped: true
  },
  {
    id: 'usage',
    group: t('SettingsPage.interface'),
    title: t('SettingsPage.usageQuota'),
    description: t('SettingsPage.agentSubscriptionQuotaInTheStatusBar'),
    keywords: [t('SettingsPage.statusBar'), t('SettingsPage.quota'), t('SettingsPage.percentage'), t('SettingsPage.used'), t('SettingsPage.remaining'), t('SettingsPage.reset'), t('SettingsPage.serviceWideReset'), t('SettingsPage.announcement'), 'limitreset', ...AGENT_KINDS],
    Icon: GaugeIcon,
    Body: UsageSettings,
    grouped: true
  },
  {
    id: 'notifications',
    group: t('SettingsPage.interface'),
    title: t('SettingsPage.notifications'),
    description: t('SettingsPage.howToNotifyYouWhenAgentsNeedYou'),
    keywords: [t('SettingsPage.notificationGeneral'), t('SettingsPage.systemNotifications'), t('SettingsPage.alert'), t('SettingsPage.badge'), 'dock', t('SettingsPage.foreground'), t('chatTools.wait'), t('SettingsPage.confirm'), t('SettingsPage.finished'), t('SettingsPage.unexpectedExit'), t('SettingsPage.popup'), t('SettingsPage.card'), t('SettingsPage.top'), t('SettingsPage.approval'), t('approvalChoiceText.allow')],
    Icon: BellIcon,
    Body: NotificationSettings,
    grouped: true
  },
  {
    id: 'keyboard-shortcuts',
    group: t('SettingsPage.interface'),
    title: t('KeyboardShortcuts.title'),
    description: t('KeyboardShortcuts.description'),
    keywords: ['keyboard', 'shortcut', 'hotkey', '快捷键', '键盘', '文件栏', '终端栏', '浏览器栏', 'Ctrl', 'Command', t('KeyboardShortcuts.files'), t('KeyboardShortcuts.terminal'), t('KeyboardShortcuts.browser')],
    Icon: BoltIcon,
    Body: KeyboardShortcutSettings,
    grouped: true
  },
  {
    id: 'agents',
    group: t('AgentProfiles.title'),
    title: t('SettingsPage.localAgents'),
    description: t('SettingsPage.installationSignInAndDefaultsForAgentExecution'),
    keywords: ['agent', '本机 Agent', 'Local Agents', '编程智能体', 'coding agents', t('ConversationList.agent'), t('SettingsPage.local'), t('InstalledAgentsSettings.installed'), t('AgentPicker.notInstalled'), t('SettingsPage.install'), t('SettingsPage.signIn'), t('SettingsPage.version'), t('SettingsPage.scan'), t('SettingsPage.environment'), t('SettingsPage.check'), 'path', t('SettingsPage.notFound'), t('RoutinesSection.enable'), t('SettingsPage.disable'), t('ClaudeAutoCompactSettings.window'), 'auto-compaction', 'chrome', t('SettingsPage.letClaudeCodeUseYourChrome'), ...AGENT_KINDS],
    Icon: RobotIcon,
    Body: AgentSettings,
    grouped: true
  },
  {
    id: 'projects',
    group: t('SettingsPage.workspace'),
    title: t('ChatMentionMenu.project'),
    description: t('SettingsPage.recentProjectsFilesCopiedIntoNewWorktreesSetup'),
    keywords: [t('ChatMentionMenu.project'), t('SettingsPage.repository'), t('ProjectPicker.recent'), t('SettingsPage.path'), t('SettingsPage.folder'), t('ProjectConfigDialog.projectConfiguration'), 'setup', 'check', 'worktree', t('CopyButton.copy'), '.env', t('SettingsPage.installDependencies'), t('SettingsPage.tests'), t('SettingsPage.review')],
    Icon: FolderIcon,
    Body: ProjectSettings
  },
  {
    id: 'support',
    group: t('ChatFontPicker.other'),
    title: t('SupportSettings.title'),
    description: t('SupportSettings.description'),
    keywords: [t('ProjectStar.title'), t('SupportSettings.share'), t('SupportSettings.copyShare'), t('SettingsPage.projectWebsite'), t('SupportSettings.feedback'), t('SupportSettings.community'), 'star', 'GitHub', 'share', 'feedback', 'support', 'community', 'issues'],
    Icon: MegaphoneIcon,
    Body: SupportSettings
  },
  {
    id: 'about',
    group: t('ChatFontPicker.other'),
    title: t('AppUpdate.updates'),
    description: t('SettingsPage.versionsUpdatesConnectionAndGit'),
    keywords: ['about', '关于', t('SettingsPage.version'), t('AppUpdate.checkNow'), t('AppUpdate.automatic'), t('AppUpdate.prerelease'), t('SettingsPage.protocol'), t('SettingsPage.connection'), 'core', 'git', t('SettingsPage.environment')],
    Icon: ArrowUpIcon,
    Body: AboutSettings
  }
]))

function generalSection(loginItem: boolean, closeBehavior: boolean, storage: boolean): Section {
  return {
    id: 'general',
    group: t('SettingsPage.interface'),
    title: t('SettingsPage.general'),
    description: t('SettingsPage.generalDescription'),
    keywords: [
      'language', 'locale', 'English', '简体中文', '语言', t('language.interfaceLanguage'),
      'performance', 'battery', '性能', '省电', t('SettingsPage.pauseBackgroundAnimations'), t('SettingsPage.pauseBackgroundAnimationsDescription'),
      ...(loginItem ? [
        'startup', 'launch', 'login', 'boot', 'autostart', 'auto start', '启动', '开机', '登录', '自动启动',
        t('Startup.title'), t('Startup.openAtLoginLabel')
      ] : []),
      ...(closeBehavior ? [
        'tray', 'system tray', 'close', 'window', 'minimize', 'quit', 'exit', 'ask',
        '托盘', '系统托盘', '关闭', '退出', '窗口', '询问',
        t('WindowTray.title'), t('WindowTray.closeActionLabel'), t('WindowTray.optionTray'), t('WindowTray.optionQuit'), t('WindowTray.optionAsk')
      ] : []),
      ...(storage ? [
        'storage', 'disk', 'attachments', 'images', 'clean', '存储', '空间', '附件', '图片', '清理', '磁盘',
        t('StorageSettings.title'), t('StorageSettings.description'), t('StorageSettings.attachments'), t('StorageSettings.automatic'), t('StorageSettings.sweep')
      ] : [])
    ],
    Icon: TuningIcon,
    Body: GeneralSettings,
    grouped: true
  }
}

const RUN_PANEL: SettingsPanel = localized(() => ({
  id: 'run',
  title: t('ChatCodeRun.run'),
  description: t('SettingsPage.runDescription'),
  keywords: [
    t('SettingsPage.maximumConcurrentAgents'), t('SettingsPage.perAgentLimits'), t('SettingsPage.keepComputerAwake'),
    '并发', 'concurrency', 'awake', t('ChatPlan.execute'), t('GitInspector.task'), t('SettingsPage.planning'), ...AGENT_KINDS
  ],
  Body: RunSettings
}))

// Keep the permissions id for links from scheduled runs and the setup guide.
const PERMISSIONS_PANEL: SettingsPanel = localized(() => ({
  id: 'permissions',
  title: t('SettingsPage.permissions'),
  description: t('SettingsPage.permissionsDescription'),
  keywords: [
    'permission', t('SettingsPage.defaultPermissionMode'), t('SettingsPage.defaultPermissionKeepExisting'), t('SettingsPage.scheduledRunPermissions'),
    t('SettingsPage.unattended'), t('OverviewView.schedules'), t('SettingsPage.access')
  ],
  Body: PermissionSettings
}))

const ANTUMI_TOOLS_PANEL: SettingsPanel = localized(() => ({
  id: 'antumi-tools',
  title: t('AntumiToolSettings.builtInTools'),
  description: t('AntumiToolSettings.description'),
  keywords: [
    t('AntumiToolSettings.title'), 'mcp', 'tool', 'tools', t('SettingsPage.tools'), t('chatTools.toDos'), 'todo', t('SettingsPage.records'), t('SettingsPage.history'),
    t('AntumiToolSettings.todos'), t('AntumiToolSettings.history'), t('AntumiToolSettings.terminal'), 'terminal', t('AntumiToolSettings.pullRequests'), 'pull request', 'PR',
    t('AntumiToolSettings.browser'), 'browser', t('AntumiToolSettings.management'), t('AntumiToolSettings.profiles'), t('AntumiToolSettings.squads'), t('AntumiToolSettings.schedules'), t('AntumiToolSettings.routines'), t('AntumiToolSettings.skills'), t('AntumiToolSettings.chatCommands'), t('OverviewView.schedules'), 'antigravity', 'token', 'context'
  ],
  Body: AntumiToolSettings
}))

// How conversations behave: suggestions, titles, archiving, translation, the quick-task model.
const CONVERSATION_SECTION: Section = localized(() => ({
  id: 'conversation',
  group: t('SettingsPage.workspace'),
  title: t('sidebar.conversations'),
  description: t('SettingsPage.conversationDescription'),
  keywords: [
    t('SettingsPage.chat'), t('BrowserPanel.conversation'), t('SettingsPage.suggestNextStepsAfterEachTurn'),
    t('ConversationList.title'), t('SettingsPage.naming'),
    t('ConversationActions.rename'), t('SettingsPage.firstTurn'), t('SettingsPage.everyTurn'),
    t('ConversationActions.archive'), t('SettingsPage.autoArchive'), t('SettingsPage.inactive'),
    t('SettingsPage.cleanup'), t('ChatContextMenu.translate'), t('SettingsPage.language'),
    t('SettingsPage.chinese'), t('SettingsPage.english'), 'english', t('SettingsPage.japanese'),
    t('SettingsPage.korean'), t('SettingsPage.autoTranslate'), t('SettingsPage.original'),
    t('SettingsPage.translation'), t('AgentModelPicker.model'), t('SettingsPage.quick'),
    t('ConversationBranches.commitMessage'), t('DiscussionView.summary'), 'haiku'
  ],
  Icon: ChatIcon,
  Body: ConversationGeneralSettings
}))

// On a core that keeps them: the user's own slash commands; it follows 会话.
const CHAT_COMMANDS_PANEL: SettingsPanel = localized(() => ({
  id: 'chat-commands',
  title: t('SettingsPage.chatCommands'),
  description: t('SettingsPage.savedPromptsAvailableWithInTheComposerEdit'),
  keywords: [t('chatTools.command'), t('SettingsPage.slash'), '/', t('ChatCommandSettings.prompt'), t('RoutinesSection.templates'), t('ChatCommandSettings.pin'), 'prompt', t('SettingsPage.chat'), t('BrowserPanel.conversation'), t('SettingsPage.shortcut')],
  Body: ChatCommandSettings,
  grouped: true
}))

function ProjectCodingRulesSettings() {
  const projectPath = useCore((state) => state.settingsCodingRulesProject)
  return <CodingRulesSettings key={projectPath} initialProjectPath={projectPath} />
}

// On a core with unified cross-agent coding rules: global & project rules, conflict precedence, and live preview.
const CODING_RULES_PANEL: SettingsPanel = localized(() => ({
  id: 'coding-rules',
  title: t('CodingRules.title'),
  description: t('CodingRules.description'),
  keywords: [t('CodingRules.title'), 'rules', 'coding rules', 'AGENTS.md', 'CLAUDE.md', '规范', '编码规范', '规则', '全局规则', '项目规则', ...AGENT_KINDS],
  Body: ProjectCodingRulesSettings,
  grouped: true
}))

// Built-in desktop voice input: microphone capture, VAD auto-segmentation and local/API STT.
const VOICE_SECTION: Section = localized(() => ({
  id: 'voice',
  group: t('SettingsPage.workspace'),
  title: t('Voice.title'),
  description: t('Voice.description'),
  keywords: [
    t('Voice.title'), 'voice', 'stt', 'speech', 'microphone', 'mic', 'vad', 'sensevoice', 'sherpa', 'whisper',
    'siliconflow', 'groq', '语音', '麦克风', '断句', '标点', '热词', '语音转文字', '离线模型'
  ],
  Icon: MicIcon,
  Body: VoiceSettings,
  grouped: true
}))

// On a core with a skills library: the Agent Skills it installs for agents; it opens 扩展.
const SKILLS_SECTION: Section = localized(() => ({
  id: 'skills',
  group: t('SettingsPage.extensions'),
  title: t('SettingsPage.skills'),
  description: t('SettingsPage.installAgentSkillsSkillMdFromGitRepositories'),
  keywords: [t('SettingsPage.skills'), 'skill', 'skills', t('SettingsPage.plugins'), 'plugin', 'obsidian', 'markdown', t('SettingsPage.install'), t('SettingsPage.update'), t('SettingsPage.rollback'), t('SettingsPage.repository'), 'git', ...AGENT_KINDS],
  Icon: BoltIcon,
  Body: SkillsSettingsSection,
  grouped: true
}))

// On a core that keeps them: the user's MCP servers, handed to agents at each start; it follows 技能.
const MCP_SECTION: Section = localized(() => ({
  id: 'mcp',
  group: t('SettingsPage.extensions'),
  title: 'MCP',
  description: t('SettingsPage.manageMcpServersShareThemWithSelectedAgents'),
  keywords: ['mcp', t('SettingsPage.servers'), 'server', t('SettingsPage.tools'), 'tool', t('SettingsPage.import'), t('SettingsPage.connection'), t('SettingsPage.tests'), 'token', t('SettingsPage.token'), t('McpSettingsSection.environmentVariables'), t('McpSettingsSection.requestHeaders'), ...AGENT_KINDS],
  Icon: PlugIcon,
  Body: McpSettingsSection,
  grouped: true
}))

// On a core that can carry settings between homes: what to export, and a file to preview and take in.
const CONFIG_TRANSFER_SECTION: Section = localized(() => ({
  id: 'config-transfer',
  group: t('SettingsPage.extensions'),
  title: t('SettingsPage.configTransfer'),
  description: t('SettingsPage.configTransferDescription'),
  keywords: ['export', 'import', 'config', 'migration', 'backup', '配置', '导出', '导入', '迁移', '备份', '智能体', '团队', 'MCP', '服务商', t('SettingsPage.import'), ...AGENT_KINDS],
  Icon: DownloadIcon,
  Body: ConfigTransferSettings,
  grouped: true
}))

// On a core that keeps them: the agents' accounts and switching between them; it follows 外部智能体.
const ACCOUNTS_SECTION: Section = localized(() => ({
  id: 'accounts',
  group: t('AgentProfiles.title'),
  title: t('AgentAccounts.title'),
  description: t('AgentAccounts.description'),
  keywords: [t('AgentAccounts.title'), 'account', 'login', t('AgentAccounts.signIn'), t('AgentAccounts.autoSwitch'), 'quota', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'claude', 'codex'],
  Icon: PersonIcon,
  Body: AgentAccountSettings,
  grouped: true
}))

// Sessions the agents ran in a terminal, taken in as conversations.
const SESSION_IMPORT_PANEL: SettingsPanel = localized(() => ({
  id: 'session-import',
  title: t('SettingsPage.sessionImport'),
  description: t('SettingsPage.sessionImportDescription'),
  keywords: [t('SettingsPage.sessionImport'), t('SettingsPage.import'), t('BrowserPanel.conversation'), t('SettingsPage.terminal'), 'import', 'session', 'resume', 'terminal', 'cli', ...AGENT_KINDS],
  Body: SessionImportSettings
}))

// On a core that keeps them: third-party coding plans agents can run on; it follows 账号.
const MODEL_PROVIDERS_SECTION: Section = localized(() => ({
  id: 'model-providers',
  group: t('AgentProfiles.title'),
  title: t('SettingsPage.modelProviders'),
  description: t('SettingsPage.modelProvidersDescription'),
  keywords: [t('SettingsPage.modelProviders'), 'provider', 'api key', 'key', t('ModelProviderSettings.plan'), 'coding plan', '火山', 'volcengine', 'ark', 'glm', '智谱', 'z.ai', 'kimi', 'minimax', 'anthropic', 'openai', ...AGENT_KINDS],
  Icon: CloudIcon,
  Body: ModelProviderSettings,
  grouped: true
}))

// The proxy used by external Agent CLIs.
const AGENT_PROXY_PANEL: SettingsPanel = localized(() => ({
  id: 'agent-proxy',
  title: t('AgentProxy.title'),
  description: t('AgentProxy.description'),
  keywords: [t('AgentProxy.title'), 'proxy', '代理', 'http', 'https', 'socks5', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'TUN', t('AgentProxy.modeSystem'), t('AgentProxy.modeManual'), t('AgentProxy.modeNone'), ...AGENT_KINDS],
  Body: AgentProxySettings,
  grouped: true
}))

// On a core that keeps a wire log: whether it does, and what it holds.
const DEBUG_SECTION: Section = localized(() => ({
  id: 'debug',
  group: t('ChatFontPicker.other'),
  title: t('SettingsPage.debug'),
  description: t('SettingsPage.rawDataExchangedBetweenAntumiAndAgents'),
  keywords: [t('SettingsPage.debug'), 'debug', t('Inspector.rawData'), t('SettingsPage.logs'), 'log', 'stdout', 'stderr', 'stdin', 'json', t('SettingsPage.protocol'), t('SettingsPage.traffic'), 'wire'],
  Icon: BugIcon,
  Body: DebugSettings
}))

// The user's local notes, on a core that hands them to agents; it sits before the browser.
const KNOWLEDGE_SECTION: Section = localized(() => ({
  id: 'knowledge',
  group: t('SettingsPage.integrations'),
  title: t('SettingsPage.knowledgeBase'),
  description: t('SettingsPage.connectAMarkdownFolderOrObsidianVaultSo'),
  keywords: [t('SettingsPage.knowledgeBase'), 'obsidian', 'vault', t('SettingsPage.notes'), t('DiscussionView.summary'), t('SettingsPage.records'), 'markdown', t('SettingsPage.wikilinks'), t('SettingsPage.integrations')],
  Icon: BookIcon,
  Body: KnowledgeBaseSettings
}))

// The browser Antumi hosts for chat agents, where core offers one; it follows the task sources.
const BROWSER_SECTION: Section = localized(() => ({
  id: 'browser',
  group: t('SettingsPage.integrations'),
  title: t('BrowserSidePanel.browser'),
  description: t('SettingsPage.builtInBrowserUsedByAgents'),
  keywords: [t('BrowserSidePanel.browser'), 'chromium', t('SettingsPage.webPages'), t('chatTools.screenshot'), t('SettingsPage.install'), t('SettingsPage.panel'), t('SettingsPage.integrations')],
  Icon: GlobeIcon,
  Body: BrowserRows
}))

const BACKEND_LOCATION_SECTION: Section = localized(() => ({
  id: 'backend-location',
  group: t('SettingsPage.workspace'),
  title: t('BackendLocation.title'),
  description: t('BackendLocation.description'),
  keywords: ['wsl', 'wsl 2', 'linux', 'ubuntu', 'debian', 'node', 'nvm', 'distro', 'backend location', '后端位置', '发行版', 'Windows', 'ssh', 'server', 'remote', '服务器', '远程', t('BackendLocation.local'), t('BackendLocation.choose'), t('BackendLocation.running')],
  Icon: LaptopIcon,
  Body: BackendLocationSettings
}))

const MOBILE_SECTION: Section = localized(() => ({
  id: 'mobile',
  group: t('SettingsPage.integrations'),
  title: t('MobileSettings.title'),
  description: t('MobileSettings.description'),
  keywords: ['微信', 'WeChat', 'iLink', 'phone', 'mobile', 'android', '鸿蒙', 'HarmonyOS', 'iPhone', 'Tailscale', 'WireGuard', 'Wi-Fi', 'ntfy', '手机', '配对', '二维码', '推送', '中转', '服务器', t('MobileSettings.addPhone'), t('MobileSettings.push'), t('MobileSettings.port'), t('MobileSettings.ways'), t('MobileSettings.extraHosts')],
  Icon: PhoneIcon,
  Body: MobileSettings,
  grouped: true
}))

const PLUGINS_SECTION: Section = localized(() => ({
  id: 'plugins',
  group: t('SettingsPage.integrations'),
  title: t('SettingsPage.plugins'),
  description: t('SettingsPage.taskSourcePluginsConfigureSignInAndFilters'),
  keywords: [t('SettingsPage.plugins'), t('SettingsPage.install'), t('SettingsPage.update'), t('PluginSettings.uninstall'), 'GitHub', 'Jira', 'Linear', '禅道', 'ZenTao', 'ZIP'],
  Icon: PuzzleIcon,
  Body: PluginSettings,
  grouped: true
}))

// Every task source on one page after 插件, a row each; a source's own id opens its row.
function sourcesSection(sources: readonly SourceDescriptor[]): Section[] {
  if (sources.length === 0) return []
  return [{
    id: SOURCES_SECTION,
    group: t('SettingsPage.integrations'),
    title: t('SettingsPage.taskSources'),
    description: t('SettingsPage.taskSourcesDescription'),
    keywords: ['token', t('SettingsPage.signIn'), t('InboxEntry.inbox_1125'), 'issue', 'bug', 'source', t('SettingsPage.integrations')],
    Icon: InboxIcon,
    Body: SourceSettingsList,
    grouped: true,
    rows: sources.map((source) => ({
      id: settingsSectionOf(source.provider),
      title: source.name,
      keywords: sourceSearchTerms(source),
      Body: SourceSettingsList,
      grouped: true
    }))
  }]
}

export function SettingsPage() {
  useOccludesBrowser()
  const locale = useLocale((state) => state.locale)
  const sidebarWidth = usePreferences((p) => p.sidebarWidth)
  const content = useRef<HTMLElement>(null)
  const sources = useCore((s) => s.sources)
  const plugins = useCore((s) => s.rpc?.features.includes('plugins') ?? false)
  const browser = useBrowserSupported()
  const phones = useMobileSupported()
  const storage = useAttachmentSweepSupported()
  const knowledge = useKnowledgeBaseSupported()
  const skills = useSkillsSupported()
  const mcp = useMcpServersSupported()
  const configTransfer = useConfigTransferSupported()
  const sessionImport = useSessionImportSupported()
  const archive = useConversationArchiveSupported()
  const isolation = useHistoryIsolationShown()
  const modelProviders = useModelProvidersSupported()
  const accounts = useAccountsSupported()
  const agentProxy = useAgentProxySupported()
  const chatCommands = useChatCommandsSupported()
  const codingRules = useCodingRulesSupported()
  const wireLog = useWireLogSupported()
  const run = useRunSettingsShown()
  const permissions = usePermissionSettingsShown()
  const antumiTools = useAntumiToolsShown()
  const backendLocation = useBackendLocationShown()
  const loginItem = canManageLoginItem()
  const closeBehavior = useCloseBehaviorSupported()
  const sections = useMemo<Section[]>(() => {
    // 更新 leads the final utility pages; 调试 sits last, after every section a user visits by choice.
    const update = SECTIONS.filter((section) => section.id === 'about')
    const support = SECTIONS.filter((section) => section.id === 'support')
    const own = SECTIONS.filter((section) => section.id !== 'about' && section.id !== 'support')
      .flatMap((section) => {
        if (section.id === 'keyboard-shortcuts') return [section, generalSection(loginItem, closeBehavior, storage)]
        if (section.id === 'projects' && codingRules) return [{
          ...section,
          tabs: [{ ...section, title: t('SettingsPage.projectList') }, CODING_RULES_PANEL]
        }]
        if (section.id === 'agents') {
          const agents = agentProxy ? {
            ...section,
            tabs: [{ ...section, title: t('SettingsPage.installation') }, AGENT_PROXY_PANEL]
          } : section
          const runTabs = [
            ...(run ? [RUN_PANEL] : []),
            ...(permissions ? [PERMISSIONS_PANEL] : []),
            ...(antumiTools ? [ANTUMI_TOOLS_PANEL] : [])
          ]
          const firstRunTab = runTabs[0]
          const conversationTabs: SettingsPanel[] = [
            { ...CONVERSATION_SECTION, title: t('ConversationSettings.general') }
          ]
          if (archive) conversationTabs.push({
            id: 'archived-conversations',
            title: t('ConversationSettings.archived'),
            keywords: [t('ArchivedConversationSettings.title'), t('ConversationActions.archive'), t('ChatCommandSettings.delete')],
            Body: ArchivedConversationSettings
          })
          if (isolation) conversationTabs.push({
            id: 'conversation-isolation',
            title: t('ConversationSettings.isolation'),
            description: t('ConversationSettings.isolationDescription'),
            Body: ConversationIsolationSettings
          })
          if (chatCommands) conversationTabs.push(CHAT_COMMANDS_PANEL)
          return [
            agents, ...(accounts ? [ACCOUNTS_SECTION] : []), ...(modelProviders ? [MODEL_PROVIDERS_SECTION] : []),
            ...(firstRunTab ? [{
              ...firstRunTab,
              id: 'run-permissions',
              group: t('AgentProfiles.title'),
              title: t('SettingsPage.runAndPermissions'),
              description: t('SettingsPage.runAndPermissionsDescription'),
              Icon: PulseIcon,
              tabs: runTabs
            }] : []),
            ...(backendLocation ? [BACKEND_LOCATION_SECTION] : []),
            { ...CONVERSATION_SECTION, tabs: conversationTabs, action: sessionImport ? SESSION_IMPORT_PANEL : undefined },
            VOICE_SECTION
          ]
        }
        return [section]
      })
    return [...own, ...(plugins ? [PLUGINS_SECTION] : []), ...sourcesSection(sources ?? []), ...(knowledge ? [KNOWLEDGE_SECTION] : []), ...(browser ? [BROWSER_SECTION] : []), ...(phones ? [MOBILE_SECTION] : []), ...(skills ? [SKILLS_SECTION] : []), ...(mcp ? [MCP_SECTION] : []), ...(configTransfer ? [CONFIG_TRANSFER_SECTION] : []), ...update, ...support, ...(wireLog ? [DEBUG_SECTION] : [])]
  }, [sources, browser, phones, storage, knowledge, skills, mcp, configTransfer, sessionImport, archive, isolation, accounts, modelProviders, agentProxy, chatCommands, codingRules, wireLog, plugins, run, permissions, antumiTools, backendLocation, loginItem, closeBehavior, locale])
  const requestedId = useCore((state) => state.settingsSection)
  let activeId = requestedId ?? SECTIONS[0]?.id ?? ''
  if ((requestedId === 'run' && !run) || (requestedId === 'permissions' && !permissions)) activeId = 'run-permissions'
  if (requestedId === 'danmaku') activeId = 'notifications'
  if (requestedId === 'startup' || requestedId === 'window-tray' || requestedId === 'storage') activeId = 'general'
  const [query, setQuery] = useState('')
  useEffect(() => { setQuery('') }, [requestedId])
  const needle = query.trim().toLowerCase()
  const danmakuMatches = needle !== '' && matchesTerms(DANMAKU_SEARCH_TERMS, needle)
  const visible = needle ? sections.filter((section) => matches(section, needle)
    || searchPanel(section, needle) || (section.id === 'notifications' && danmakuMatches)) : sections
  const exact = needle ? visible.find((section) => [section, ...sectionPanels(section)]
    .some((item) => matchesTitle(item.title, needle))) : undefined
  const active = exact ?? visible.find((section) => section.id === activeId
    || sectionPanels(section).some((panel) => panel.id === activeId)) ?? visible[0]
  const groups = [...new Set(visible.map((section) => section.group))]
  const panel = active && (searchPanel(active, needle)
    ?? sectionPanels(active).find((item) => item.id === activeId)
    ?? active.tabs?.[0]
    ?? active)
  const danmakuSelected = active?.id === 'notifications' && (
    (!canNotify() && !canShowRequestPopup()) || (needle ? danmakuMatches : requestedId === 'danmaku')
  )
  const selectedId = danmakuSelected ? 'danmaku' : panel?.id
  // A row opened by a link or a search scrolls itself into view.
  const rowSelected = active?.rows?.some((row) => row.id === selectedId) ?? false
  useEffect(() => { if (!rowSelected) content.current?.scrollTo({ top: 0 }) }, [selectedId])
  const select = (id: string) => {
    useCore.setState({ settingsSection: id, settingsCodingRulesProject: null })
    setQuery('')
  }
  const tabsLabel = useId()
  const action = active?.action
  const actionOpen = action !== undefined && action.id === selectedId
  const body = panel && selectedId ? <panel.Body key={panel.id} selectedId={selectedId} onSelect={select} /> : null

  return (
    <div className="settings">
      <aside className="settings-nav" aria-label={t('SettingsPage.settingsCategories')} style={{ '--sidebar-width': `${sidebarWidth}px` }}>
        <div className="settings-nav-top">
          <h1>{t('StatusBar.settings')}</h1>
          <button type="button" className="settings-back" onClick={() => setSettingsOpen(false)}>{tr('SettingsPage.back', { value1: <ArrowLeftIcon /> })}</button>
        </div>
        <div className="settings-search">
          <SearchIcon />
          <input
            className="input"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('SettingsPage.searchSettings')}
            aria-label={t('SettingsPage.searchSettings')}
          />
        </div>
        <nav className="settings-groups">
          {groups.map((group) => (
            <div key={group} className="settings-group">
              <p className="settings-group-title">{group}</p>
              {visible
                .filter((section) => section.group === group)
                .map((section) => (
                  <button
                    key={section.id}
                    type="button"
                    className="settings-nav-item"
                    aria-current={section.id === active?.id ? 'page' : undefined}
                    onClick={() => select(section.id === 'notifications' && danmakuMatches ? 'danmaku' : searchPanel(section, needle)?.id ?? section.id)}
                  >
                    <section.Icon />
                    {section.title}
                    <SettingsUpdateCount section={section.id} />
                  </button>
                ))}
            </div>
          ))}
        </nav>
        <footer className="settings-nav-footer"><span>Antumi</span><span>v{packageJson.version}</span></footer>
      </aside>

      <main className="settings-content" ref={content}>
        <div className="titlebar-drag" aria-hidden="true" />
        <div className="settings-inner" data-section={panel?.id}>
          {active ? (
            <section aria-labelledby={`settings-${active.id}`}>
              <header className="settings-section-header">
                <div className="settings-heading">
                  <h2 id={`settings-${active.id}`}>{actionOpen ? panel?.title : active.title}</h2>
                  {action && (
                    <button type="button" className="button" onClick={() => select(actionOpen ? active.id : action.id)}>
                      {actionOpen ? t('SettingsPage.backToConversations') : action.title}
                    </button>
                  )}
                </div>
                <p>{danmakuSelected ? t('Danmaku.description') : panel?.description ?? active.description}</p>
              </header>
              {!actionOpen && active.tabs && active.tabs.length > 1 && selectedId && (
                <div className="settings-panel-tabs">
                  <span id={tabsLabel} hidden>{active.title}</span>
                  <Segmented labelId={tabsLabel} value={selectedId} options={active.tabs.map(({ id, title }) => ({ value: id, label: title }))} onChange={select} />
                </div>
              )}
              {panel?.grouped ? body : (
                <div className="settings-card">
                  {body}
                </div>
              )}
            </section>
          ) : (
            <div className="settings-none" role="status"><SearchIcon /><p>{tr('SettingsPage.noSettingsFoundFor', { value1: query.trim() })}</p><button type="button" className="button" onClick={() => setQuery('')}>{t('SettingsPage.clearSearch')}</button></div>
          )}
        </div>
      </main>
    </div>
  )
}
