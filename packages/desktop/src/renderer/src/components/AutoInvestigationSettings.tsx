import { SupportActions } from './ContactAuthor'
import { useEffect, useId, useRef, useState } from 'react'
import { AgentKind, AutoInvestigationConfig, ChatPermissionMode, DEFAULT_INVESTIGATION_PROMPT, SOURCE_RUN_AWAITING_REPLY, SOURCE_RUN_STOPPED, agentDescriptor, agentSupportsReadOnly, checkHubProfile, checkHubSquad, hubLeader, type Squad, type AgentProfile, type AutoInvestigationInfo, type AutoInvestigationRun } from '@antumi/protocol'
import { t, getLocale } from '../i18n'
import { perform, selectConversation, useCore } from '../core-store'
import { useInstalledAgents } from '../installed-agents'
import { useOccludesBrowser } from '../browser-occlusion'
import { agentLabel } from '../labels'
import { resolveSquadRoster } from '../squads'
import { agentDefaultModelChoice, resolveEffectiveModelChoice, resolveModel, useProviderCatalog } from '../agent-models'
import { AgentRoutePicker } from './AgentRoutePicker'
import { effortLabel, modeLabel, modeOptions, modeTone, startModes, useAgentBackend } from './ChatOptionsBar'
import { ChatPicker } from './ChatPicker'
import { ProjectPicker } from './ProjectPicker'
import { setPreference, usePreferences } from '../preferences'
import { SettingsRow, Toggle } from './SettingsControls'
import { AnalysisStop, SourceFixStatus } from './SourceFixStatus'
import { AnalysisQuestion } from './SourceQuestion'
import { sourceRunStopText } from '../source-run-stop'
import { AgentIcon, BoltIcon, ChevronRightIcon, CloseIcon, SquadIcon } from './icons'
import { AgentAvatar } from './AgentAvatar'
import { bareHubRunMode, hubChoices, hubRunMode, withCoordinator, type CoordinatorChoice } from '../source-hub'

const REASONS = {
  'daily-limit': 'AutoInvestigation.dailyLimitReached', 'agent-capacity': 'AutoInvestigation.capacity',
  'agent-unavailable': 'AutoInvestigation.agentUnavailable', 'model-provider-unavailable': 'AutoInvestigation.providerUnavailable',
  'agent-read-only-unsupported': 'AutoInvestigation.agentReadOnlyUnsupported',
  'quota-exhausted': 'AutoInvestigation.quota', 'rate-limited': 'AutoInvestigation.rateLimited', 'delivery-uncertain': 'AutoInvestigation.uncertain',
  'storage-failed': 'AutoInvestigation.storageFailed', 'user-input': 'AutoInvestigation.userInput',
  'already-handled': 'AutoInvestigation.alreadyHandled', 'conversation-deleted': 'AutoInvestigation.deleted',
  'agent-exited': 'AutoInvestigation.exited', 'user-stopped': 'AutoInvestigation.stopped'
} as const
export function autoInvestigationReason(reason: string | null, message: string | null = null, run?: Pick<AutoInvestigationRun, 'stop'>): string | null {
  if (!reason) return null
  if (reason === SOURCE_RUN_STOPPED && run?.stop) return sourceRunStopText(run.stop, message)
  const key = Object.entries(REASONS).find(([code]) => code === reason)?.[1]
  return key ? t(key) : message || t('AutoInvestigation.checkSettings')
}
// A run waiting on a reply on its issue says so, not that it needs the user.
export const autoInvestigationStatus = (status: AutoInvestigationRun['status'], reason: string | null = null) =>
  status === 'waiting-user' && reason === SOURCE_RUN_AWAITING_REPLY ? t('AutoInvestigation.awaitingReply') : t(`AutoInvestigation.${status}`)

export function AutoInvestigationSummary({ info }: { info: AutoInvestigationInfo }) {
  const { config, summary } = info
  if (!config.enabled) return null
  const reason = autoInvestigationReason(summary.reason, summary.message)
  return <div className="auto-investigation-summary" role="status">
    <span>{t('AutoInvestigation.today', { count: summary.today, limit: config.dailyLimit, queued: summary.queued })}</span>
    {!summary.baselineReady && <span>{t('AutoInvestigation.baseline')}</span>}
    {reason && <span>{reason}{summary.reason === 'daily-limit' ? ` · ${new Date(summary.resetsAt).toLocaleString(getLocale())}` : ''}</span>}
    {summary.possiblyTruncated && <span>{t('AutoInvestigation.truncated')}</span>}
  </div>
}

export function AutoInvestigationHistory({ provider, instance, onClose }: { provider: string; instance: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const rpc = useCore((s) => s.rpc)
  const [items, setItems] = useState<AutoInvestigationRun[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const generation = useRef(0)
  const loading = useRef(false)
  const updates = useRef(new Map<string, AutoInvestigationRun>())
  useOccludesBrowser()
  const load = async (more = false) => {
    if (!rpc || loading.current) return
    loading.current = true
    const current = generation.current
    setBusy(true); setError(null)
    try {
      const result = await rpc.call('sources.autoInvestigations', { provider, instance, ...(more && cursor ? { cursor } : {}) })
      if (current !== generation.current) return
      const fresh = result.items.map((item) => updates.current.get(item.id) ?? item)
      setItems((known) => more ? [...known, ...fresh.filter((item) => !known.some((old) => old.id === item.id))] : fresh)
      setCursor(result.nextCursor)
    } catch (failure) { if (current === generation.current) setError(failure instanceof Error ? failure.message : String(failure)) }
    finally { if (current === generation.current) { loading.current = false; setBusy(false) } }
  }
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    void load()
    const unsubscribe = rpc?.on('sources.autoInvestigationChanged', (event) => {
      if (event.provider !== provider || event.instance !== instance || !event.run) return
      const run = event.run
      updates.current.set(run.id, run)
      setItems((known) => known.map((item) => item.id === run.id ? run : item))
    })
    return () => { generation.current += 1; loading.current = false; unsubscribe?.(); element?.close() }
  }, [rpc, provider, instance])
  const replace = (run: AutoInvestigationRun) => {
    updates.current.set(run.id, run)
    setItems((known) => known.map((entry) => entry.id === run.id ? run : entry))
  }
  const act = async (item: AutoInvestigationRun, retry: boolean) => {
    const result = await perform((client) => retry ? client.call('sources.retryAutoInvestigation', { id: item.id }) : client.call('sources.cancelAutoInvestigation', { id: item.id }))
    if (result) setItems((known) => known.map((entry) => entry.id === result.id ? result : entry))
  }
  return <dialog ref={dialog} className="auto-investigation-history" onCancel={(event) => { event.preventDefault(); onClose() }}>
    <header className="auto-investigation-history-header"><h3>{t('AutoInvestigation.history')}</h3><div className="toolbar"><button type="button" className="button ghost" disabled={busy} onClick={() => void load()}>{t('AutoInvestigation.refresh')}</button><button type="button" className="tool-button" aria-label={t('AutoInvestigation.close')} onClick={onClose}><CloseIcon /></button></div></header>
    <div className="auto-investigation-history-body">
      {error && <p role="alert">{error}<SupportActions error={error} /> <button type="button" className="link-button" onClick={() => void load()}>{t('AutoInvestigation.retry')}</button></p>}
      {items.length === 0 && !busy && !error && <p className="muted">{t('AutoInvestigation.empty')}</p>}
      {items.map((item) => <article key={item.id} className="auto-investigation-record">
        <div><a href={item.url} target="_blank" rel="noreferrer">{item.key}</a><span className="muted">{autoInvestigationStatus(item.status, item.reason)}</span><time className="muted">{new Date(item.createdAt).toLocaleString(getLocale())}</time></div>
        <strong>{item.title}</strong>
        {item.fix && <SourceFixStatus info={item.fix} runId={item.id} onContinued={replace} />}
        {item.reason === SOURCE_RUN_STOPPED && item.status === 'waiting-user' ? <AnalysisStop run={item} onContinued={replace} />
          : item.reason === SOURCE_RUN_AWAITING_REPLY && item.status === 'waiting-user' ? <AnalysisQuestion run={item} />
          : item.reason && <p className="muted">{autoInvestigationReason(item.reason, item.message, item)}</p>}
        <div className="toolbar">
          {item.conversationId && item.reason !== 'conversation-deleted' && <button type="button" className="button" onClick={() => { onClose(); selectConversation(item.conversationId!) }}>{t('AutoInvestigation.openConversation')}</button>}
          {item.canRetry && <button type="button" className="button" onClick={() => void act(item, true)}>{t('AutoInvestigation.retry')}</button>}
          {['queued', 'retry-wait'].includes(item.status) && <button type="button" className="button ghost" onClick={() => void act(item, false)}>{t('AutoInvestigation.cancel')}</button>}
        </div>
      </article>)}
      {busy && <p className="muted" role="status">{t('AutoInvestigation.loading')}</p>}
      {cursor && <button type="button" className="button" disabled={busy} onClick={() => void load(true)}>{t('AutoInvestigation.more')}</button>}
    </div>
  </dialog>
}

type CoordinatorConfig = CoordinatorChoice

const PROFILE = 'profile:'
const SQUAD = 'squad:'
// No mode picked: a hub run as a saved agent goes by the agent's, a bare one only reads.
const AGENT_MODE = ''

function teamLabel(squad: Squad): string {
  return t('AutoInvestigation.team', { team: squad.name, leader: hubLeader(squad).name })
}

function CoordinatorDialog({ choice, installed, profiles, squads, catalog, restrictPermissions, configuredPermissions, onChange, onClose, onApply }: {
  choice: CoordinatorConfig
  installed: readonly AgentKind[]
  profiles: readonly AgentProfile[] | null
  squads: readonly Squad[] | null
  catalog: ReturnType<typeof useProviderCatalog>
  restrictPermissions: boolean
  configuredPermissions: boolean
  onChange: (choice: CoordinatorConfig) => void
  onClose: () => void
  onApply: () => void
}) {
  const titleId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const providerChanged = useRef(false)
  const agentDefaultModels = useCore((s) => s.chatSettings?.agentDefaultModels)
  const backend = useAgentBackend(choice.agent)
  useOccludesBrowser()
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  const { agent } = choice
  const profile = choice.profileId ? profiles?.find((each) => each.id === choice.profileId) ?? null : null
  const squad = squads?.find((each) => each.id === choice.squadId)
  const unavailable = Boolean(choice.squadId && (!squad || checkHubSquad(squad)))
  const bare = !choice.squadId && !profile
  const descriptor = agent ? agentDescriptor(agent) : null
  const available = agent ? startModes(agent, resolveModel(catalog, resolveEffectiveModelChoice(choice, agentDefaultModelChoice(agent, choice.modelProvider, agentDefaultModels, catalog))).model, backend) : []
  const modes = restrictPermissions ? available.filter((mode) => mode === descriptor?.readOnlyMode || mode === descriptor?.discussionMode) : available
  const configuredMode = descriptor ? bareHubRunMode(choice.permissionMode, descriptor.discussionMode, configuredPermissions) : choice.permissionMode
  const mode = restrictPermissions && !modes.some((mode) => mode === configuredMode) ? descriptor?.readOnlyMode : configuredMode
  const close = () => { dialog.current?.close(); onClose() }
  return <dialog ref={dialog} className="modal source-coordinator-dialog" aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); close() }}>
    <form className="modal-body" onSubmit={(event) => {
      event.preventDefault()
      if (!agent || unavailable) return
      if (providerChanged.current) setPreference('defaultProviders', { ...usePreferences.getState().defaultProviders, [agent]: choice.modelProvider ?? null })
      dialog.current?.close()
      onApply()
    }}>
      <header className="modal-header"><h2 id={titleId}>{t('SourceAutomation.configureCoordinator')}</h2><button type="button" className="icon-button modal-close" aria-label={t('BackdropPicker.close')} onClick={close}><CloseIcon /></button></header>
      <div className="source-coordinator-fields">
        <div className="modal-field">
          <span className="modal-label">{t('SourceFix.coordinator')}</span>
          <ChatPicker size="field" placement="below" label={t('SourceFix.coordinator')} placeholder={t(unavailable ? 'AutoInvestigation.teamUnavailable' : 'AutoInvestigation.chooseAgent')}
            value={choice.squadId ? `${SQUAD}${choice.squadId}` : choice.profileId ? `${PROFILE}${choice.profileId}` : agent ?? ''} options={[
            ...(squads ?? []).map((each) => ({
              value: `${SQUAD}${each.id}`, label: teamLabel(each), icon: <SquadIcon />, disabled: !!checkHubSquad(each),
              description: checkHubSquad(each) ? t('AutoInvestigation.teamUnavailable') : [t('Squads.developmentSquads'), agentLabel(hubLeader(each).agent)].join(' · ')
            })),
            ...hubChoices(profiles ?? [], choice.profileId).map((each) => ({
              value: `${PROFILE}${each.id}`, label: each.name, icon: <AgentAvatar id={each.id} />,
              description: t('RoutineEditor.savedAgentOn', { agent: agentLabel(each.agent) }) + (checkHubProfile(each) === null ? '' : t('AutoInvestigation.profileUnavailable'))
            })),
            ...[...new Set([...installed, ...(agent && bare ? [agent] : [])])].map((item) => ({ value: item, label: agentLabel(item), icon: <AgentIcon agent={item} /> }))
          ]} onChange={(value) => {
            if (value.startsWith(SQUAD)) {
              const picked = squads?.find((each) => `${SQUAD}${each.id}` === value)
              if (!picked) return
              providerChanged.current = false
              onChange({ agent: hubLeader(picked).agent, squadId: picked.id, profileId: null })
              return
            }
            if (value.startsWith(PROFILE)) {
              const picked = profiles?.find((each) => `${PROFILE}${each.id}` === value)
              if (!picked || picked.id === choice.profileId) return
              providerChanged.current = false
              onChange({ agent: picked.agent, profileId: picked.id, ...(squads ? { squadId: null } : {}) })
              return
            }
            const next = AgentKind.safeParse(value)
            if (!next.success || (next.data === agent && bare)) return
            providerChanged.current = false
            onChange({ agent: next.data, modelProvider: usePreferences.getState().defaultProviders[next.data] ?? undefined, ...(profiles ? { profileId: null } : {}), ...(squads ? { squadId: null } : {}) })
          }} />
        </div>
        {bare && agent && <div className="modal-field">
          <span className="modal-label">{t(descriptor && descriptor.capabilities.modelProviders.length > 0 ? 'ProfileEditor.route' : 'AgentModelPicker.model')}</span>
          <AgentRoutePicker size="field" agent={agent} catalog={catalog} choice={choice} defaultSelection={agentDefaultModelChoice(agent, choice.modelProvider, agentDefaultModels, catalog)} modelProvider={choice.modelProvider ?? null} remember={false}
            onProvider={(value) => {
              if (value === (choice.modelProvider ?? null)) return
              providerChanged.current = true
              onChange({ ...choice, modelProvider: value ?? undefined, model: undefined, effort: undefined })
            }}
            onChange={(model) => onChange({ ...choice, model: model.model, effort: model.effort })} />
        </div>}
        {profile && agent && profile.capability === 'develop' && <div className="modal-field">
          <span className="modal-label">{t('ChatHandoff.permissionMode')}</span>
          <ChatPicker size="field" placement="below" label={t('ChatHandoff.permissionMode')} placeholder={t('ChatHandoff.permissionMode')} value={choice.permissionMode ?? AGENT_MODE}
            options={[{ value: AGENT_MODE, label: t('AutoInvestigation.profileMode') }, ...modeOptions(agent, available)]} tone={choice.permissionMode ? modeTone(choice.permissionMode) : undefined} onChange={(value) => {
              const next = ChatPermissionMode.safeParse(value)
              onChange({ ...choice, permissionMode: next.success ? next.data : undefined })
            }} />
        </div>}
        {bare && agent && (mode || configuredPermissions) && <div className="modal-field">
          <span className="modal-label">{t('ChatHandoff.permissionMode')}</span>
          <ChatPicker size="field" placement="below" label={t('ChatHandoff.permissionMode')} placeholder={t('ChatHandoff.permissionMode')} value={mode ?? AGENT_MODE}
            options={[
              ...(configuredPermissions ? [{ value: AGENT_MODE, label: t('AutoInvestigation.readsAnalysis'), description: t('AutoInvestigation.readsAnalysisDescription') }] : []),
              ...(mode ? modeOptions(agent, modes.includes(mode) ? modes : [mode, ...modes], modes) : modeOptions(agent, modes))
            ]} tone={mode ? modeTone(mode) : undefined} onChange={(value) => {
              const next = ChatPermissionMode.safeParse(value)
              if (next.success) onChange({ ...choice, permissionMode: next.data })
              else if (configuredPermissions) onChange({ ...choice, permissionMode: undefined })
            }} />
        </div>}
      </div>
      {choice.squadId ? <p className="settings-field-hint">{t(unavailable ? 'AutoInvestigation.teamUnavailable' : 'AutoInvestigation.teamHint')}</p>
        : profile ? <p className="settings-field-hint">{t(profile.capability === 'develop' ? 'AutoInvestigation.profileModeHint' : 'AutoInvestigation.profileReadsHint')}</p>
        : agent && <p className="settings-field-hint">{t(configuredPermissions ? 'AutoInvestigation.configuredModeHint' : restrictPermissions ? 'AutoInvestigation.readOnlyHint' : 'AutoInvestigation.modeHint')}</p>}
      <footer className="modal-footer"><button type="button" className="button ghost" onClick={close}>{t('ChatCommandSettings.cancel')}</button><button type="submit" className="button primary" disabled={!agent || unavailable}>{t('SourceAutomation.applyCoordinator')}</button></footer>
    </form>
  </dialog>
}

export function AutoInvestigationSettings({ provider, instance, info, connected }: { provider: string; instance: string; info: AutoInvestigationInfo | undefined; connected: boolean }) {
  const id = useId()
  const rpc = useCore((s) => s.rpc)
  const taskFirst = rpc?.features.includes('source-investigation-tasks') ?? false
  const configuredPermissions = rpc?.features.includes('source-investigation-configured-permissions') ?? false
  const restrictPermissions = taskFirst && !configuredPermissions
  const installed = useInstalledAgents().filter((agent) => !restrictPermissions || agentSupportsReadOnly(agent))
  const agents = useCore((state) => state.agentProfiles)
  const profiles = rpc?.features.includes('source-profiles') ? Object.values(agents) : null
  const teams = useCore((state) => provider === 'github' && state.rpc?.features.includes('source-squads') ? state.squads : null)
  const saved = info?.config ?? AutoInvestigationConfig.parse({})
  const [draft, setDraft] = useState(saved)
  const [busy, setBusy] = useState(false)
  const [history, setHistory] = useState(false)
  const [editing, setEditing] = useState<CoordinatorConfig | null>(null)
  const selected = editing ?? draft
  const squads = teams && Object.values(teams).filter((each) => each.archivedAt === null || each.id === draft.squadId)
    .map((each) => ({ ...each, members: resolveSquadRoster(each, agents) })).sort((a, b) => a.name.localeCompare(b.name))
  const squad = squads?.find((each) => each.id === draft.squadId)
  const catalog = useProviderCatalog(selected.squadId ? null : selected.agent, selected.modelProvider, draft.enabled && rpc?.features.includes('source-auto-investigation'))
  const providerName = useCore((state) => state.modelProviders.find((entry) => entry.id === draft.modelProvider)?.name)
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  const savedKey = JSON.stringify(saved)
  const lastSaved = useRef(savedKey)
  useEffect(() => {
    if (lastSaved.current !== savedKey) { lastSaved.current = savedKey; setDraft(saved) }
  }, [savedKey])
  if (!rpc?.features.includes('source-auto-investigation')) return null
  const autoFix = draft.autoFix ?? { enabled: false }
  const tasksSupported = rpc.features.includes('source-hub-tasks')
  const coordinator = draft.agent ? agentDescriptor(draft.agent) : null
  const configuredMode = coordinator ? bareHubRunMode(draft.permissionMode, coordinator.discussionMode, configuredPermissions) : draft.permissionMode
  const mode = restrictPermissions && configuredMode !== coordinator?.discussionMode && configuredMode !== coordinator?.readOnlyMode ? coordinator?.readOnlyMode : configuredMode
  const steps = [
    ...(taskFirst ? ['SourceAutomation.task'] as const : []),
    'SourceAutomation.analyze',
    ...(autoFix.enabled ? [
      ...(!taskFirst ? ['SourceAutomation.task'] as const : []), 'SourceAutomation.check', 'SourceAutomation.pr'
    ] as const : ['SourceAutomation.findings'] as const)
  ] as const
  const model = resolveModel(selected.agent === draft.agent && selected.modelProvider === draft.modelProvider ? catalog : null, draft)
  const hub = draft.profileId ? profiles?.find((each) => each.id === draft.profileId) ?? null : undefined
  const hubMode = hub ? hubRunMode(hub, draft.permissionMode) : null
  const coordinatorSummary = draft.squadId
    ? squad && !checkHubSquad(squad) ? teamLabel(squad) : t('AutoInvestigation.teamUnavailable')
    : hub !== undefined && draft.agent ? [
    hub?.name ?? t('AutoInvestigation.profileGone'),
    agentLabel(draft.agent),
    hub && (hubMode ? modeLabel(draft.agent, hubMode) : t('AutoInvestigation.readsAnalysis'))
  ].filter(Boolean).join(' · ') : draft.agent && coordinator ? [
    agentLabel(draft.agent),
    coordinator.capabilities.modelProviders.length > 0 && (draft.modelProvider ? providerName ?? t('ProviderPicker.unavailable') : t('ProviderPicker.ownAccount', { value1: agentLabel(draft.agent) })),
    model.model?.label ?? draft.model,
    model.effort && effortLabel(model.effort),
    mode ? modeLabel(draft.agent, mode) : configuredPermissions && t('AutoInvestigation.readsAnalysis')
  ].filter(Boolean).join(' · ') : t('AutoInvestigation.chooseAgent')
  // An empty note is the default prompt, shown so it can be edited from.
  const prompt = draft.note || DEFAULT_INVESTIGATION_PROMPT[getLocale()]
  const save = async () => {
    setBusy(true)
    const result = await perform((client) => client.call('sources.saveAutoInvestigation', { provider, instance, config: draft }))
    if (result) {
      const next = result.instances.find((entry) => entry.instance === instance)?.autoInvestigation?.config
      if (next) setDraft(next)
    }
    setBusy(false)
  }
  return <section className="auto-investigation-settings source-automation-settings" aria-labelledby={id}>
    <header className="source-automation-header">
      <div><h3 id={id} className="source-settings-title"><BoltIcon />{t('AutoInvestigation.title')}</h3><p className="settings-field-hint">{t('AutoInvestigation.hint')}</p></div>
      <div className="source-automation-actions"><button type="button" className="link-button" onClick={() => setHistory(true)}>{t('AutoInvestigation.history')}</button><Toggle labelId={id} checked={draft.enabled} disabled={busy} onChange={(enabled) => setDraft((known) => ({ ...known, enabled, agent: known.agent ?? installed[0] ?? null }))} /></div>
    </header>
    {draft.enabled && <>
      <ol className="source-automation-flow" aria-label={t('SourceAutomation.flow')}>
        {steps.map((step) => <li key={step}><ChevronRightIcon /><span>{t(step)}</span></li>)}
      </ol>
      <div className="source-automation-controls">
        <SettingsRow label={t('SourceFix.coordinator')} description={t(autoFix.enabled && !taskFirst ? 'SourceFix.coordinatorHint' : 'SourceAutomation.agentHint')} control={() => (
          <div className="source-coordinator-summary">
            <span>{coordinatorSummary}</span>
            <button type="button" className="button" aria-haspopup="dialog" aria-label={t('SourceAutomation.configureCoordinator')} disabled={busy} onClick={() => setEditing({ agent: draft.agent, modelProvider: draft.modelProvider, model: draft.model, effort: draft.effort, permissionMode: draft.permissionMode, profileId: draft.profileId, squadId: draft.squadId })}>{t('SourceAutomation.configure')}</button>
          </div>
        )} />
        {tasksSupported && <SettingsRow label={t(taskFirst ? 'SourceFix.autoStart' : 'SourceFix.enable')} description={t(taskFirst ? 'SourceFix.autoStartHint' : 'SourceFix.enableHint')} control={(labelId) => <Toggle labelId={labelId} checked={autoFix.enabled} disabled={busy} onChange={(enabled) => setDraft((known) => ({ ...known, autoFix: { enabled } }))} />} />}
      </div>
      <div className="settings-field"><span className="settings-field-label">{t(autoFix.enabled || taskFirst ? 'SourceFix.projects' : 'AutoInvestigation.projects')}</span>{(autoFix.enabled || taskFirst) && <p className="settings-field-hint">{t('SourceAutomation.projectsHint')}</p>}<ProjectPicker projects={draft.projectPaths.map((path) => ({ path, worktreePath: null }))} onChange={(projectPaths) => setDraft((known) => ({ ...known, projectPaths }))} locked={busy} /></div>
      <div className="settings-field">
        <div className="source-automation-prompt-head"><label className="settings-field-label" htmlFor={`${id}-note`}>{t('AutoInvestigation.note')}</label>{draft.note && <button type="button" className="link-button" disabled={busy} onClick={() => setDraft((known) => ({ ...known, note: '' }))}>{t('AutoInvestigation.noteReset')}</button>}</div>
        <p className="settings-field-hint">{t('AutoInvestigation.noteHint')}</p>
        <textarea id={`${id}-note`} className="input settings-textarea" rows={6} maxLength={100000} value={prompt} disabled={busy} onChange={(event) => setDraft((known) => ({ ...known, note: event.target.value === DEFAULT_INVESTIGATION_PROMPT[getLocale()] ? '' : event.target.value }))} />
      </div>
      <div className="source-automation-limits" role="group" aria-label={t('SourceAutomation.limits')}>
        <label className="source-automation-limit"><span className="settings-field-label">{t('AutoInvestigation.limit')}</span><span className="source-automation-number"><input className="input" type="number" inputMode="numeric" aria-label={t('AutoInvestigation.limit')} min={1} max={100} value={draft.dailyLimit} disabled={busy} onChange={(event) => { const dailyLimit = Number(event.target.value); setDraft((known) => ({ ...known, dailyLimit })) }} /><span>{t('SourceAutomation.perDay')}</span></span></label>
      </div>
      {!connected && <p className="settings-field-hint">{t('AutoInvestigation.connectionHint')}</p>}
    </>}
    {info && <AutoInvestigationSummary info={info} />}
    <div className="settings-form-footer source-automation-footer">{dirty && <span className="settings-field-hint" role="status">{t('SourceAutomation.unsaved')}</span>}<button type="button" className="button primary" disabled={busy || !dirty || !Number.isInteger(draft.dailyLimit) || draft.dailyLimit < 1 || draft.dailyLimit > 100 || (draft.enabled && (!draft.agent || (restrictPermissions && !agentSupportsReadOnly(draft.agent)) || (!taskFirst && !autoFix.enabled && !draft.projectPaths.length)))} onClick={() => void save()}>{busy ? t('AutoInvestigation.saving') : t('AutoInvestigation.save')}</button></div>
    {history && <AutoInvestigationHistory provider={provider} instance={instance} onClose={() => setHistory(false)} />}
    {editing && <CoordinatorDialog restrictPermissions={restrictPermissions} configuredPermissions={configuredPermissions} choice={editing} installed={installed} profiles={profiles} squads={squads} catalog={catalog} onChange={setEditing} onClose={() => setEditing(null)} onApply={() => {
      setDraft((known) => withCoordinator(known, editing))
      setEditing(null)
    }} />}
  </section>
}
