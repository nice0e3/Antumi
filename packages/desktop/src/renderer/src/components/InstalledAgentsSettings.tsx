import { SupportActions } from './ContactAuthor'
import { getLocale, t, tr } from '../i18n'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { AGENT_KINDS, type ChatSettings, AUTO_BACKEND, agentDescriptor, agentReadiness, backendChoice, backendChoices, type AgentCliInstallation, type AgentKind, type AgentReadiness, type DetectedAgent, type EnvironmentCheck } from '@antumi/protocol'
import { refreshAgentCli, upgradeAgentCli, cancelAgentCliUpgrade, selectConversation, installAgentCli, refreshEnvironment, showTerminal, setChatSettings, useCore } from '../core-store'
import { cliStatusText, cliErrorText, cliBackendOutdated, cliChannelText, cliCompatibilityText } from '../agent-cli-text'
import { checkStatusText } from '../environment-text'
import { agentLabel, reasonText } from '../labels'
import { ProblemDetail } from './ProblemDetail'
import { setPreference, usePreferences } from '../preferences'
import { CopyButton } from './CopyButton'
import { AgentIcon, ChevronDownIcon, CloseIcon, GearIcon, RefreshIcon } from './icons'
import { useOccludesBrowser } from '../browser-occlusion'
import { Segmented, Toggle } from './SettingsControls'
import { agentReadinessText } from '../agent-readiness-text'
import { useProviderProbes } from '../provider-probes'
import { IntegrationHelp } from './IntegrationHelp'
import { ClaudeRuntimeFields, claudeRuntimeShown } from './ClaudeRuntimeSettings'
import { useAgentCatalog } from '../agent-models'
import { AgentRoutePicker } from './AgentRoutePicker'
import { StatusDot, type RowStatus } from './RowStatus'

// Settings only some agents have, shown in their runtime dialog under the default model.
const agentRunFields: Partial<Record<AgentKind, { Fields: () => ReactNode; shown: (settings: ChatSettings) => boolean }>> = {
  claude: { Fields: ClaudeRuntimeFields, shown: claudeRuntimeShown }
}

// How an agent runs, behind the gear on its row: which backend (`backend` is the check's runtime,
// null when unknown, absent for a single-backend agent), the default model, then its own fields.
export function RunSettingsDialog({ kind, model, backend, extra, fetchCatalog, onClose }: {
  kind: AgentKind
  model: boolean
  backend?: EnvironmentCheck['runtime'] | null
  extra: boolean
  fetchCatalog: boolean
  onClose: () => void
}) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  const Fields = extra ? agentRunFields[kind]?.Fields : undefined
  return (
    <dialog ref={dialog} className="modal agent-run-dialog" aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="modal-body">
        <header className="modal-header">
          <h2 id={titleId}>{t('InstalledAgentsSettings.runSettingsTitle', { agent: agentLabel(kind) })}</h2>
          <button type="button" className="icon-button modal-close" aria-label={t('BackdropPicker.close')} onClick={onClose}><CloseIcon /></button>
        </header>
        {backend !== undefined && <BackendControl kind={kind} runtime={backend ?? undefined} />}
        {model && <DefaultModelControl kind={kind} fetchCatalog={fetchCatalog} />}
        {Fields && <Fields />}
      </div>
    </dialog>
  )
}

// Turning one off takes it out of every choice of agent for new work; the last one on stays on.
function setEnabled(kind: AgentKind, enabled: boolean): void {
  const { disabledAgents } = usePreferences.getState()
  setPreference('disabledAgents', enabled ? disabledAgents.filter((each) => each !== kind) : [...new Set([...disabledAgents, kind])])
}

// What to type to put it right, copyable: an install for one that is not there, a sign-in for one
// with no account.
// `prose` for an instruction that is a sentence rather than one command, shown as text.
function Fix({ label, command, prose }: { label: string; command: string; prose?: boolean }) {
  return (
    <p className="environment-fix" data-prose={prose || undefined}>
      <span>{label}</span>
      <code>{command}</code>
      <CopyButton text={command} label={t('InstalledAgentsSettings.copyCommand')} />
    </p>
  )
}

// For an agent with more than one backend: which new conversations run on (agent-backend.ts).
function backendName(kind: AgentKind, backend: string): string {
  return backend === AUTO_BACKEND ? t('InstalledAgentsSettings.backendAuto') : agentDescriptor(kind, getLocale()).backendNames?.[backend] ?? backend
}

// A newer backend installed while an unchosen agent still runs on its legacy one, worth pointing at.
function preferredBackend(kind: AgentKind, settings: ChatSettings, runtime?: EnvironmentCheck['runtime']): string | null {
  const { legacyBackend } = agentDescriptor(kind)
  const chosen = settings.agentBackends?.[kind]
  if (chosen && backendChoices(kind).includes(chosen)) return null
  if (!legacyBackend || runtime?.active !== legacyBackend) return null
  return runtime.available.find((candidate) => candidate !== legacyBackend) ?? null
}

function BackendControl({ kind, runtime }: { kind: AgentKind; runtime?: EnvironmentCheck['runtime'] }) {
  const labelId = useId()
  const settings = useCore((s) => s.chatSettings)
  // An older core keeps no choice.
  if (!settings?.agentBackends) return null
  const name = (backend: string) => backendName(kind, backend)
  const choices = backendChoices(kind)
  const active = runtime?.active
  const preferred = preferredBackend(kind, settings, runtime)
  return (
    <div>
      <div className="agent-install-actions">
        <span id={labelId} className="settings-row-description">{t('InstalledAgentsSettings.backend')}</span>
        <Segmented<string>
          labelId={labelId}
          value={backendChoice(settings, kind) ?? AUTO_BACKEND}
          options={choices.map((value) => ({ value, label: name(value) }))}
          onChange={(next) => void setChatSettings({ agentBackends: { [kind]: next } })}
        />
      </div>
      <p className="settings-row-description">
        {active ? t('InstalledAgentsSettings.backendActive', { active: name(active) }) : t('InstalledAgentsSettings.backendHint')}
      </p>
      {preferred && (
        <p className="settings-row-description" role="status">
          {t('InstalledAgentsSettings.backendUpgradeHint', { preferred: name(preferred) })}
        </p>
      )}
    </div>
  )
}

// Changing or clearing an installed agent's default model drops any remembered new-chat model/effort
// for that agent (keeping its remembered permission mode), so old draftChoices neither override the
// new default nor resurface after resetting back to the external default.
export function clearDraftModelChoice(kind: AgentKind): void {
  const { draftChoices } = usePreferences.getState()
  const current = draftChoices[kind]
  if (!current || (current.model === undefined && current.effort === undefined)) return
  const next = { ...draftChoices }
  if (current.mode !== undefined) next[kind] = { mode: current.mode }
  else delete next[kind]
  setPreference('draftChoices', next)
}

// Default model Antumi starts an external agent on when no conversation, profile or delegation
// picks one explicitly; unset follows the agent's own default and shows it by name.
function DefaultModelControl({ kind, fetchCatalog }: { kind: AgentKind; fetchCatalog: boolean }) {
  const settings = useCore((s) => s.chatSettings)
  const catalog = useAgentCatalog(kind, fetchCatalog)
  if (!settings?.agentDefaultModels) return null
  const saved = settings.agentDefaultModels[kind] ?? null
  const nativeDefault = catalog?.models.find((each) => each.isDefault)
  const resolved = saved?.model ?? nativeDefault?.id ?? null
  // Following the agent's own default, the picker already names its model: say only that it follows.
  const description = saved
    ? t('InstalledAgentsSettings.defaultModelOverrideHint')
    : nativeDefault
      ? null
      : t('InstalledAgentsSettings.defaultModelFollowHint')
  return (
    <div>
      <div className="agent-install-actions">
        <span className="settings-row-description">{t('InstalledAgentsSettings.defaultModel')}</span>
        {/* Not fetched, the list is not on its way: the picker names the agent's default rather than loading. */}
        <AgentRoutePicker agent={kind} catalog={fetchCatalog ? catalog : catalog ?? null} choice={{ model: saved?.model, effort: saved?.effort }}
          onChange={(next) => {
            const model = next.model ?? resolved
            clearDraftModelChoice(kind)
            if (!next.model && !next.effort) void setChatSettings({ agentDefaultModels: { [kind]: null } })
            else if (model) void setChatSettings({ agentDefaultModels: { [kind]: { model, ...(next.effort ? { effort: next.effort } : {}) } } })
          }} />
        {!saved && nativeDefault && <span className="settings-row-description">{t('InstalledAgentsSettings.defaultModelFollow')}</span>}
      </div>
      {description && <p className="settings-row-description">{description}</p>}
    </div>
  )
}

// Code spans in a descriptor's prose (`codex app-server`) read as code, not as backticks.
function withInlineCode(text: string): ReactNode[] {
  return text.split(/`([^`]+)`/).map((part, index) => index % 2 ? <code key={index}>{part}</code> : part)
}

// An installed CLI's update state, read once for the row's header and its expanded part.
function useCliMaintenance(kind: AgentKind, check: EnvironmentCheck) {
  const supported = useCore((s) => s.rpc?.features.includes('agent-cli-maintenance') ?? false)
  const status = useCore((s) => supported ? s.agentCli[kind] : undefined)
  const conversations = useCore((s) => s.conversations)
  const [opening, setOpening] = useState(false)
  const busy = opening || status?.phase === 'checking' || status?.phase === 'starting' || status?.phase === 'running'
  const running = status?.phase === 'running' || status?.phase === 'starting'
  const upgrade = async () => {
    if (opening) return
    setOpening(true)
    try { await upgradeAgentCli(kind) } finally { setOpening(false) }
  }
  const backendOutdated = cliBackendOutdated(status?.error ?? null)
  const operationVisible = Boolean(status && status.phase !== 'idle' && !backendOutdated)
  const updateAvailable = status?.availability === 'available'
  const canUpgradeInApp = Boolean(status?.canUpgrade && !backendOutdated)
  // Only core proves how a CLI was installed; a guessed command could install a second copy.
  const upgradeCommand = status?.upgradeCommand ?? null
  return {
    supported, status, opening, busy, running, upgrade, backendOutdated, operationVisible, updateAvailable, canUpgradeInApp, upgradeCommand,
    blockers: Object.values(conversations).filter((each) => each.sessionId && status?.blockers.includes(each.sessionId)),
    error: status?.error && !backendOutdated ? cliErrorText(status.error) : null,
    path: check.path ?? status?.path,
    // An update Antumi cannot run itself shows what to type, not only under details.
    manualUpdate: updateAvailable && !operationVisible && !canUpgradeInApp ? upgradeCommand : null
  }
}

type CliMaintenanceState = ReturnType<typeof useCliMaintenance>

// updateShown: the row's header already names the update.
function CliMaintenance({ kind, check, cli, updateShown }: { kind: AgentKind; check: EnvironmentCheck; cli: CliMaintenanceState; updateShown: boolean }) {
  const terminals = useCore((s) => s.terminals)
  const { supported, status, busy, running, operationVisible, updateAvailable, error, canUpgradeInApp, upgradeCommand, manualUpdate, backendOutdated, path } = cli
  const terminal = terminals.find((each) => each.id === status?.terminalId)
  const channelText = cliChannelText(status?.channel)
  const settled = status !== undefined && status.checkedAt !== null
  const compatibility = running ? null : status?.compatibility ?? null
  // Updating is the row's own action; here only what has no place in its header.
  const checkUpgradeButton = canUpgradeInApp && !updateAvailable && status?.availability !== 'current' && (
    <button type="button" className="button" disabled={busy} onClick={() => void cli.upgrade()}>
      {cli.opening ? t('agentCli.starting') : t('agentCli.checkUpgrade')}
    </button>
  )
  return (
    <div className="agent-cli-maintenance">
      {operationVisible && status ? (
        !running && <p className="settings-row-description" role="status">{cliStatusText(status)}</p>
      ) : updateAvailable && !updateShown && (
        <p className="settings-row-description">{status?.latestVersion ? t('agentCli.updateTo', { version: status.latestVersion }) : t('agentCli.available')}</p>
      )}
      {manualUpdate && <Fix label={t('agentCli.upgradeUnavailableInApp')} command={manualUpdate} />}
      {compatibility && (
        <>
          <p className="settings-row-description">
            {cliCompatibilityText(compatibility, status?.currentVersion ?? null, status?.latestVersion ?? null)}
            {!compatibility.rollbackCommand && t('agentCli.rollbackTo', { checked: compatibility.checkedVersion })}
          </p>
          {compatibility.rollbackCommand && <Fix label={t('agentCli.rollback')} command={compatibility.rollbackCommand} />}
        </>
      )}
      {operationVisible && error && <p className="settings-row-description" role="status">{error}<SupportActions error={error} /></p>}
      {(cli.blockers.length > 0 || terminal) && (
        <div className="agent-install-actions">
          {cli.blockers.map((conversation) => (
            <button key={conversation.id} type="button" className="button ghost" onClick={() => selectConversation(conversation.id)}>
              {t('agentCli.openConversation', { title: conversation.title })}
            </button>
          ))}
          {terminal && (
            <button type="button" className="button ghost" onClick={() => showTerminal(terminal.id)}>
              {t('agentCli.output')}
            </button>
          )}
        </div>
      )}
      <details className="agent-cli-details">
        <summary>{t('InstalledAgentsSettings.details')}</summary>
        {check.signedIn === null && !agentDescriptor(kind).environment.verifyNativeModels && <p className="settings-row-description">{t('InstalledAgentsSettings.signInUnknown')}</p>}
        {(channelText || path) && (
          <p className="settings-row-description mono agent-row-where" title={path ?? undefined}>
            {channelText ? (path ? `${channelText} · ${path}` : channelText) : path}
          </p>
        )}
        {supported && <p className="settings-row-description">{status ? cliStatusText(status) : t('agentCli.checking')}</p>}
        {!operationVisible && error && <p className="settings-row-description">{error}<SupportActions error={error} /></p>}
        {settled && (canUpgradeInApp ? (
          <>
            <div className="agent-install-actions">
              {!running && checkUpgradeButton}
              <button type="button" className="button ghost" disabled={busy} onClick={() => void refreshAgentCli(kind, true)}>
                {t('agentCli.check')}
              </button>
              {status.availability === 'managed' && (
                <span className="settings-row-description">{t('agentCli.checkUpgradeHint')}</span>
              )}
            </div>
            {upgradeCommand && <Fix label={t('agentCli.orRunInTerminal')} command={upgradeCommand} />}
          </>
        ) : (
          <>
            {manualUpdate ? null : upgradeCommand ? (
              <Fix
                label={backendOutdated ? t('agentCli.backendOutdatedUpgradeHint') : t('agentCli.upgradeUnavailableInApp')}
                command={upgradeCommand}
              />
            ) : status.channel !== 'desktop' && status.phase === 'idle' && status.availability !== 'missing' && status.error !== 'agent-cli-source-unknown' && (
              <p className="settings-row-description">{t('agentCli.manual')}</p>
            )}
            {!backendOutdated && (
              <div className="agent-install-actions">
                <button type="button" className="button ghost" disabled={busy} onClick={() => void refreshAgentCli(kind, true)}>
                  {t('agentCli.check')}
                </button>
              </div>
            )}
          </>
        ))}
      </details>
    </div>
  )
}

type NativeModelsCheck = { state: 'idle' } | { state: 'checking' } | { state: 'listed'; count: number } | { state: 'unavailable'; reason?: string; detail?: string }

function nativeModelsBadge(check: NativeModelsCheck): { text: string; level?: 'ok' | 'warning' } {
  if (check.state === 'listed') return { text: t('InstalledAgentsSettings.nativeModelsListed', { count: check.count }), level: 'ok' }
  if (check.state === 'unavailable') return { text: t('InstalledAgentsSettings.nativeModelsUnavailable'), level: 'warning' }
  return { text: t(check.state === 'checking' ? 'InstalledAgentsSettings.nativeModelsChecking' : 'InstalledAgentsSettings.nativeModelsUnchecked') }
}

// The one thing a row says in its header: what needs the user first, else an update, else that it is
// ready. The full sentence stays in the expanded part.
function rowStatus({ kind, enabled, check, readiness, cli, native }: {
  kind: AgentKind
  enabled: boolean
  check: EnvironmentCheck
  readiness: AgentReadiness
  cli: CliMaintenanceState
  native: RowStatus | null
}): RowStatus {
  const status = cli.status
  if (cli.running && status) return { text: cliStatusText(status), level: 'progress' }
  if (cli.operationVisible && status?.phase === 'error') return { text: cliStatusText(status), level: 'danger' }
  if (!enabled) return { text: t('InstalledAgentsSettings.disabled'), level: 'muted' }
  if (check.requiresStandaloneCli) return { text: t('InstalledAgentsSettings.needsCli'), level: 'warning' }
  switch (readiness.state) {
    case 'incompatible-version': return { text: t('InstalledAgentsSettings.needsUpdate'), level: 'danger' }
    case 'probe-failed': return { text: t('InstalledAgentsSettings.launchCheckFailed'), level: 'danger' }
    case 'provider-failed': return { text: t('InstalledAgentsSettings.providerFailed'), level: 'danger' }
    case 'needs-check': return { text: t('InstalledAgentsSettings.needsCheck'), level: 'warning' }
    case 'needs-account': return { text: t('InstalledAgentsSettings.needsSignIn'), level: 'warning' }
    case 'needs-provider': return { text: t('InstalledAgentsSettings.needsProvider'), level: 'warning' }
  }
  if (cli.updateAvailable) {
    return { text: status?.latestVersion ? t('InstalledAgentsSettings.updateShort', { version: status.latestVersion }) : t('agentCli.available'), level: 'warning', update: true }
  }
  if (native) return native
  switch (readiness.state) {
    case 'ready': return { text: t('InstalledAgentsSettings.ready'), level: 'ok' }
    case 'authorize-on-use': return { text: t('InstalledAgentsSettings.authorizeOnUse'), level: 'ok' }
    case 'unknown-auth': return { text: t(agentDescriptor(kind).setup === 'provider' ? 'InstalledAgentsSettings.providerUnconfirmed' : 'InstalledAgentsSettings.signInUnconfirmed'), level: 'muted' }
    default: return { text: agentReadinessText(readiness, kind), level: 'muted' }
  }
}

function AgentRow({ kind, check, enabled, last }: { kind: AgentKind; check: EnvironmentCheck; enabled: boolean; last: boolean }) {
  const labelId = useId()
  const bodyId = useId()
  const environment = useCore((s) => s.environment)
  const rpc = useCore((s) => s.rpc)
  const providers = useCore((s) => s.modelProviders)
  const disabled = usePreferences((s) => s.disabledAgents)
  const probes = useProviderProbes((s) => s.probes)
  const readiness = agentReadiness(kind, environment, disabled, providers, probes)
  const cli = useCliMaintenance(kind, check)
  const [nativeModels, setNativeModels] = useState<NativeModelsCheck>({ state: 'idle' })
  const [expanded, setExpanded] = useState<boolean | null>(null)
  const checkNative = enabled && check.status === 'ok' && !check.problem && agentDescriptor(kind).environment.verifyNativeModels
  const canVerifyNative = rpc?.features.includes('chat-catalog-refresh') ?? false
  const nativeBadge = checkNative && readiness.state === 'unknown-auth'
  const nativeStatus = nativeModelsBadge(nativeModels)
  const nativeHelp = t('InstalledAgentsSettings.nativeModelsHelp', { agent: agentLabel(kind) })
  const status = rowStatus({
    kind, enabled, check, readiness, cli,
    native: nativeBadge ? { text: nativeStatus.text, level: nativeStatus.level ?? (nativeModels.state === 'checking' ? 'progress' : 'muted') } : null
  })
  const readinessText = enabled ? agentReadinessText(readiness, kind) : null
  const verifyNative = async () => {
    if (!rpc || !canVerifyNative || nativeModels.state === 'checking') return
    setNativeModels({ state: 'checking' })
    try {
      const catalog = await rpc.call('conversations.chatCatalog', { agent: kind, refresh: true })
      if (catalog?.models.length) {
        setNativeModels({ state: 'listed', count: catalog.models.length })
        return
      }
      const problem = await rpc.call('conversations.chatCatalogProblem', { agent: kind })
      setNativeModels({ state: 'unavailable', ...(problem ? { reason: reasonText(problem.reason, problem.message), ...(problem.detail ? { detail: problem.detail } : {}) } : {}) })
    } catch {
      setNativeModels({ state: 'unavailable' })
    }
  }
  const currentVersion = useCore((s) => {
    const cli = s.agentCli[kind]
    return cli?.path === check.path ? cli.currentVersion : null
  })
  const runFields = agentRunFields[kind]
  const extraRunSettings = useCore((s) => Boolean(runFields && s.chatSettings && runFields.shown(s.chatSettings))) && !check.requiresStandaloneCli
  const modelSetting = useCore((s) => Boolean(s.chatSettings?.agentDefaultModels)) && enabled && check.status === 'ok' && !check.problem
  const backendSetting = useCore((s) => Boolean(s.chatSettings?.agentBackends)) && backendChoices(kind).length > 0
  const backendHint = useCore((s) => backendSetting && s.chatSettings ? preferredBackend(kind, s.chatSettings, check.runtime) : null)
  const [runSettingsOpen, setRunSettingsOpen] = useState(false)
  const version = check.requiresStandaloneCli ? null : currentVersion ?? check.version ?? (check.status === 'unknown' ? t('InstalledAgentsSettings.versionUnknown') : null)
  // What went wrong, or a conversation holding an upgrade back, is shown without asking.
  const open = expanded ?? (Boolean(cli.operationVisible && cli.error) || cli.blockers.length > 0)
  const toggle = () => setExpanded(!open)
  // The row's one action: stopping what runs, else the update, else the check its state asks for.
  const action = cli.running ? (
    <button type="button" className="button" onClick={() => void cancelAgentCliUpgrade(kind)}>{t('agentCli.cancel')}</button>
  ) : cli.canUpgradeInApp && cli.updateAvailable ? (
    <button type="button" className="button" disabled={cli.busy} onClick={() => void cli.upgrade()}>
      {cli.opening ? t('agentCli.starting') : t('agentCli.upgrade')}
    </button>
  ) : nativeBadge && canVerifyNative ? (
    <button type="button" className="button" onClick={() => void verifyNative()} disabled={nativeModels.state === 'checking'}>
      {t(nativeModels.state === 'idle' || nativeModels.state === 'checking' ? 'InstalledAgentsSettings.verifyNativeModels' : 'InstalledAgentsSettings.verifyNativeModelsAgain')}
    </button>
  ) : !open && (readiness.state === 'needs-account' || readiness.state === 'needs-provider') ? (
    // Signing in happens in a terminal; the instruction is in the row's body.
    <button type="button" className="button" onClick={() => setExpanded(true)}>
      {t(readiness.state === 'needs-account' ? 'InstalledAgentsSettings.signInAction' : 'InstalledAgentsSettings.setUpProviderAction')}
    </button>
  ) : null
  return (
    <div className="agent-item" data-off={!enabled || undefined} data-open={open || undefined}>
      <div className="agent-item-main" onClick={(event) => { if (!(event.target instanceof Element) || !event.target.closest('button, a, input, label')) toggle() }}>
        <span className="agent-row-icon" aria-hidden="true"><AgentIcon agent={kind} /></span>
        <div className="agent-item-text">
          <div className="agent-row-head">
            <span id={labelId} className="settings-row-label">{agentLabel(kind)}</span>
            {version && <span className="agent-row-version mono" title={check.path ?? undefined}>{version}</span>}
          </div>
          <StatusDot status={status} title={readinessText && readinessText !== status.text ? readinessText : undefined} />
        </div>
        <div className="agent-item-actions">
          {action}
          {(modelSetting || backendSetting || extraRunSettings) && (
            <button
              type="button"
              className="icon-button agent-item-run"
              aria-haspopup="dialog"
              aria-label={t('InstalledAgentsSettings.runSettingsTitle', { agent: agentLabel(kind) })}
              title={t('ClaudeAutoCompactSettings.runtime')}
              onClick={() => setRunSettingsOpen(true)}
            >
              <GearIcon />
            </button>
          )}
          <Toggle
            labelId={labelId}
            checked={enabled}
            disabled={enabled && last}
            title={enabled && last ? t('InstalledAgentsSettings.keepAtLeastOneAgentEnabled') : undefined}
            onChange={(next) => setEnabled(kind, next)}
          />
          <button
            type="button"
            className="icon-button agent-item-disclosure"
            aria-expanded={open}
            aria-controls={bodyId}
            aria-label={t('InstalledAgentsSettings.agentSettings', { agent: agentLabel(kind) })}
            title={t('InstalledAgentsSettings.agentSettings', { agent: agentLabel(kind) })}
            onClick={toggle}
          >
            <ChevronDownIcon />
          </button>
        </div>
      </div>
      <div id={bodyId} className="agent-item-body" hidden={!open}>
        {readinessText && <p className="settings-row-description">{readinessText}</p>}
        {readiness.state === 'ready' && readiness.via === 'account' && readiness.authSource === 'native-provider' && <p className="settings-row-description">{t('InstalledAgentsSettings.nativeProviderHint')}</p>}
        {check.requiresStandaloneCli ? (
          <Fix label={checkStatusText(check)} command={agentDescriptor(kind, getLocale()).environment.install} />
        ) : check.status === 'unknown' && <p className="settings-row-description">{tr('InstalledAgentsSettings.checkWhetherTheCliCanStart', { value1: checkStatusText(check), value2: agentDescriptor(kind, getLocale()).environment.outdated?.hint ?? '' })}</p>}
        {checkNative ? (
          <div className="agent-install-actions">
            {!nativeBadge && canVerifyNative && (
              <button type="button" className="button" onClick={() => void verifyNative()} disabled={nativeModels.state === 'checking'}>
                {t(nativeModels.state === 'idle' || nativeModels.state === 'checking' ? 'InstalledAgentsSettings.verifyNativeModels' : 'InstalledAgentsSettings.verifyNativeModelsAgain')}
              </button>
            )}
            {!nativeBadge && nativeModels.state !== 'idle' && <span className="environment-pill" data-level={nativeStatus.level} aria-live="polite">{nativeStatus.text}</span>}
            <span className="settings-row-description" aria-live="polite">
              {nativeModels.state === 'unavailable' ? nativeModels.reason ?? nativeHelp : canVerifyNative ? t('InstalledAgentsSettings.nativeModelsHint') : nativeHelp}
              {nativeModels.state === 'unavailable' && nativeModels.reason && nativeModels.detail && <ProblemDetail summary={nativeModels.reason} detail={nativeModels.detail} />}
            </span>
          </div>
        ) : (readiness.state === 'needs-account' || readiness.state === 'needs-provider' || readiness.state === 'unknown-auth' || readiness.state === 'authorize-on-use') && <Fix label={t('InstalledAgentsSettings.signIn')} command={agentDescriptor(kind, getLocale()).environment.signIn} />}
        {backendHint && <p className="settings-row-description" role="status">{t('InstalledAgentsSettings.backendUpgradeHintRow', { preferred: backendName(kind, backendHint) })}</p>}
        <CliMaintenance kind={kind} check={check} cli={cli} updateShown={status.update === true} />
      </div>
      {runSettingsOpen && (
        <RunSettingsDialog kind={kind} model={modelSetting} extra={extraRunSettings} {...(backendSetting ? { backend: check.runtime ?? null } : {})}
          fetchCatalog={!checkNative || nativeModels.state === 'listed'} onClose={() => setRunSettingsOpen(false)} />
      )}
    </div>
  )
}

// One Antumi can run but this machine does not have: a card with what it is and how to install it.
function MissingAgentCard({ kind, installation }: { kind: AgentKind; installation?: AgentCliInstallation }) {
  const environment = agentDescriptor(kind, getLocale()).environment
  const windows = useCore((s) => s.rpc?.home?.windows)
  // An installation is offered without the application too, for a runtime Antumi downloads itself.
  const appFound = useCore((s) => s.environment?.detectedAgents?.some((each) => each.id === kind && each.locations.some((location) => location.source === 'application')) ?? false)
  const [opening, setOpening] = useState(false)
  const terminal = useCore((s) => installation ? s.terminals.findLast((each) => !each.conversationId && each.command === installation.command) : undefined)
  const running = terminal && !terminal.exited
  const failed = terminal?.exited && terminal.exitCode !== 0
  const install = async () => {
    if (opening) return
    if (running) { showTerminal(terminal.id); return }
    setOpening(true)
    try { await installAgentCli(kind) } finally { setOpening(false) }
  }
  // Every card here is not installed; only a status that says more earns a pill.
  const pill = environment.missing?.status ?? (appFound ? t('InstalledAgentsSettings.cliNotFound') : null)
  const description = environment.missing?.hint ?? (appFound ? t('InstalledAgentsSettings.appDetectedInstallItsCliToUseIt', { value1: agentLabel(kind) }) : environment.role)
  const zcodeHelp = kind === 'zcode' && windows
  const hasBackends = backendChoices(kind).length > 0
  return (
    <div className="agent-install-card">
      <div className="agent-install-card-head">
        <span className="agent-row-icon" aria-hidden="true"><AgentIcon agent={kind} /></span>
        <span className="settings-row-label">{agentLabel(kind)}</span>
        {pill && <span className="agent-row-pill">{pill}</span>}
      </div>
      <p className="settings-row-description agent-install-card-description" title={description.replace(/`/g, '')}>{withInlineCode(description)}</p>
      {!installation && <Fix label={t('InstalledAgentsSettings.install')} command={environment.install} prose />}
      {installation && (
        <div className="agent-install-actions">
          <button type="button" className="button" disabled={opening} onClick={() => void install()}>
            {opening ? t('InstalledAgentsSettings.openingTerminal') : running ? t('InstalledAgentsSettings.viewInstallationProgress') : failed ? t('InstalledAgentsSettings.retryInstallation') : t('InstalledAgentsSettings.installInTerminal')}
          </button>
          {terminal?.exited && <button type="button" className="button ghost" onClick={() => showTerminal(terminal.id)}>{t('InstalledAgentsSettings.viewInstallationOutput')}</button>}
          {terminal?.exited && <span className="settings-row-description">{failed ? t('InstalledAgentsSettings.installationFailedExitCodeReviewOutputAndRetry', { value1: terminal.exitCode ?? t('InstalledAgentsSettings.unknown') }) : t('InstalledAgentsSettings.installationCommandFinishedIfCliIsStillMissing')}</span>}
        </div>
      )}
      {(installation || hasBackends) && (
        <details className="agent-cli-details">
          <summary>{t('InstalledAgentsSettings.details')}</summary>
          {hasBackends && <BackendControl kind={kind} />}
          {installation && <Fix label={t('agentCli.orRunInTerminal')} command={installation.command} />}
        </details>
      )}
      {zcodeHelp && (
        <details className="agent-cli-details">
          <summary>{t('InstalledAgentsSettings.zcodeCustomInstall')}</summary>
          <p className="settings-row-description">{t('InstalledAgentsSettings.zcodeJunctionHelp')}</p>
          <Fix label={t('InstalledAgentsSettings.zcodeJunctionCommand')} command={String.raw`mklink /J "%LOCALAPPDATA%\Programs\ZCode" "D:\Apps\ZCode"`} />
        </details>
      )}
    </div>
  )
}

function DetectedAgentRow({ agent }: { agent: DetectedAgent }) {
  const cli = agent.cliCheck
  let cliLabel = t('InstalledAgentsSettings.appFoundAgentCommandNotFound')
  if (cli?.status === 'responded') cliLabel = t('InstalledAgentsSettings.commandResponded', { value1: cli.version ? ` · ${cli.version}` : t('InstalledAgentsSettings.versionNotRecognized') })
  else if (cli?.reason === 'windows-shim') cliLabel = t('InstalledAgentsSettings.commandFoundCannotVerifyVersionThroughWindowsCommand')
  else if (cli?.reason === 'probe-failed') cliLabel = t('InstalledAgentsSettings.commandFoundVersionCheckFailedMayNotStart')
  else if (agent.locations.some((location) => location.source === 'cli')) cliLabel = t('InstalledAgentsSettings.commandFoundVersionNotVerified')
  return (
    <div className="settings-row agent-row">
      <span className="agent-row-icon" aria-hidden="true"><AgentIcon agent={null} /></span>
      <div className="settings-row-text">
        <div className="agent-row-head">
          <span className="settings-row-label">{agent.name}</span>
          <span className="agent-row-pill">{t('InstalledAgentsSettings.notSupportedYet')}</span>
        </div>
        <p className="settings-row-description">{cliLabel}</p>
        {agent.locations.map(({ source, path }) => (
          <p key={`${source}:${path}`} className="settings-row-description mono agent-row-where" title={path}>
            {source === 'cli' ? t('chatTools.command') : t('InstalledAgentsSettings.app')} · {path}
          </p>
        ))}
      </div>
    </div>
  )
}

// collapsible: the user can close it. It starts open, so what can be installed is in view.
function Group({ title, count, note, collapsible = false, children }: { title: string; count: number; note?: string | null; collapsible?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(true)
  if (count === 0) return null
  const head = <>
    <span className="agent-group-title">{title}</span>
    <span className="agent-list-count">{count}</span>
    {note && <span className="agent-group-note">{note}</span>}
  </>
  if (collapsible) return (
    <details className="agent-group" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="agent-group-head">{head}</summary>
      {children}
    </details>
  )
  return (
    <div className="agent-group">
      <div className="agent-group-head">{head}</div>
      {children}
    </div>
  )
}

// Every agent in one place, as core found them: the ones Antumi runs, each on until turned off (off,
// it is not offered for new tasks and conversations; what already runs on it carries on); the
// ones it runs that are not installed, with how to install them; and others it found but cannot
// run yet. Git, which is not an agent, is under 关于.
export function InstalledAgentsSettings() {
  const environment = useCore((s) => s.environment)
  const installationSupported = useCore((s) => s.rpc?.features.includes('agent-cli-installation') ?? false)
  const maintenanceSupported = useCore((s) => s.rpc?.features.includes('agent-cli-maintenance') ?? false)
  const cliStatuses = useCore((s) => s.agentCli)
  useEffect(() => { if (maintenanceSupported) void refreshAgentCli() }, [maintenanceSupported])
  const disabled = usePreferences((s) => s.disabledAgents)
  const [checking, setChecking] = useState(false)
  const checkOf = (kind: AgentKind) => environment?.checks.find((each) => each.tool === kind)
  const found = AGENT_KINDS.flatMap((kind) => {
    const check = checkOf(kind)
    return check && check.status !== 'missing' ? [{ kind, check }] : []
  })
  const missing = AGENT_KINDS.filter((kind) => checkOf(kind)?.status === 'missing')
  const other = environment?.detectedAgents?.filter((agent) => !AGENT_KINDS.some((kind) => kind === agent.id)) ?? []
  const enabledCount = found.filter(({ kind }) => !disabled.includes(kind)).length
  const updates = maintenanceSupported ? found.filter(({ kind }) => cliStatuses[kind]?.availability === 'available').length : 0
  const recheck = async () => {
    setChecking(true)
    try {
      await Promise.all([refreshEnvironment(), ...(maintenanceSupported ? [refreshAgentCli(undefined, true)] : [])])
    } finally {
      setChecking(false)
    }
  }
  return (
    <div className="agent-list">
      <div className="agent-list-head">
        <span className="agent-list-title">{t('InstalledAgentsSettings.agentsOnThisComputer')}</span>
        <button type="button" className="button ghost agent-list-refresh" onClick={() => void recheck()} disabled={checking} title={t('InstalledAgentsSettings.scanAgainAfterInstallingOrSigningIn')}>
          <RefreshIcon />
          {checking ? t('InstalledAgentsSettings.scanning') : t('InstalledAgentsSettings.scanAgain')}
        </button>
      </div>
      {!environment && <p className="settings-row-description agent-list-note">{t('InstalledAgentsSettings.notScannedYet')}</p>}
      {maintenanceSupported && found.some(({ kind }) => cliBackendOutdated(cliStatuses[kind]?.error ?? null)) && (
        <div className="agent-cli-notice" role="status">
          <p className="settings-row-description">{t('agentCli.backendNotice')}</p>
          <details className="agent-cli-details">
            <summary>{t('InstalledAgentsSettings.details')}</summary>
            <p className="settings-row-description">{t('agentCli.backendNoticeDetails')}</p>
          </details>
        </div>
      )}
      <Group title={t('InstalledAgentsSettings.installed')} count={found.length} note={updates > 0 ? t('InstalledAgentsSettings.updatesCount', { count: updates }) : null}>
        {found.map(({ kind, check }) => (
          <AgentRow key={JSON.stringify([kind, check.path, check.version])} kind={kind} check={check} enabled={!disabled.includes(kind)} last={enabledCount <= 1} />
        ))}
      </Group>
      <Group title={t('InstalledAgentsSettings.availableToInstall')} count={missing.length} collapsible={found.length > 0}>
        <div className="agent-install-cards">
          {missing.map((kind) => <MissingAgentCard key={kind} kind={kind} installation={installationSupported ? environment?.cliInstallations?.find((each) => each.agent === kind) : undefined} />)}
        </div>
      </Group>
      <Group title={t('InstalledAgentsSettings.notSupportedYet')} count={other.length}>
        <p className="settings-row-description agent-list-note">{t('InstalledAgentsSettings.foundOnThisComputerButCannotRunIn')}</p>
        {other.map((agent) => <DetectedAgentRow key={agent.id} agent={agent} />)}
      </Group>
      {environment && (
        <details className="environment-search-path">
          <summary>{tr('InstalledAgentsSettings.antumiSearchesTheseDirectoriesForCommands', { value1: environment.searchPath.length })}</summary>
          <p className="settings-row-description">{t('InstalledAgentsSettings.pathUsedByCoreAndAgentsPlusCommon')}</p>
          <ul className="mono">
            {environment.searchPath.map((dir) => (
              <li key={dir}>{dir}</li>
            ))}
          </ul>
        </details>
      )}
      <IntegrationHelp kind="agent" />
    </div>
  )
}
