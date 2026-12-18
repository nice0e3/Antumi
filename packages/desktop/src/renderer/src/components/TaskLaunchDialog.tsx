import { usePreferences } from '../preferences'
import { SupportActions } from './ContactAuthor'
import { t } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import { agentDescriptor, ChatPermissionMode, checkStart, checkStartMode, heldMode, isAuthoritativeCatalog, type AgentKind, type Task } from '@antumi/protocol'
import { agentDefaultModelChoice, resolveEffectiveModelChoice, resolveModel, useAgentCatalog, type ModelChoice } from '../agent-models'
import { dismissError, openChatWhileStarting, updateTask, useCore } from '../core-store'
import { performStart } from '../start-report'
import { useInstalledAgents } from '../installed-agents'
import { agentLabel, reasonText } from '../labels'
import { useOccludesBrowser } from '../browser-occlusion'
import { AgentQuotaHint, confirmQuota, modelText, useRecommendation } from './AgentQuota'
import { AgentRoutePicker } from './AgentRoutePicker'
import { modeOptions, startModes, useAgentBackend } from './ChatOptionsBar'
import { ChatPicker } from './ChatPicker'
import { AgentIcon, CloseIcon } from './icons'
import { SquadLaunchDialog } from './SquadLaunchDialog'
import { useEditsInPlace } from './TaskLaunch'
import { OtherProjectsHint } from './OtherProjectsHint'
import { providerFor } from '../model-provider-choice'
import { taskProfile } from '../task-profile'
import { executorValue, pickedExecutor, profileOptions, useTaskProfiles } from './TaskExecutorPicker'


function closeTaskLaunch() {
  dismissError()
  useCore.setState({ taskLaunchId: null, squadLaunch: false, squadPlan: null })
}

export function TaskLaunchDialog({ taskId }: { taskId: string }) {
  const task = useCore((s) => s.tasks[taskId])
  const plan = useCore((state) => state.squadPlan)
  const [squad, setSquad] = useState(Boolean(task?.squadId || plan || useCore.getState().squadLaunch))
  useEffect(() => { if (!task) closeTaskLaunch() }, [task])
  return task ? squad ? <SquadLaunchDialog task={task} onSingle={() => setSquad(false)} /> : <LaunchForm task={task} onSquad={() => setSquad(true)} /> : null
}

function LaunchForm({ task, onSquad }: { task: Task; onSquad(): void }) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const installed = useInstalledAgents()
  const recommended = useRecommendation(installed)?.agent ?? null
  // A saved agent the task is given to runs it as that agent is now; its external agent is its own.
  const profiles = useTaskProfiles()
  const saved = useCore((s) => s.agentProfiles)
  const [profileId, setProfileId] = useState<string | null>(task.profileId ?? null)
  const profile = taskProfile({ profileId }, saved)
  const [kind, setKind] = useState<AgentKind | null>(task.agent)
  const agent = profile ? profile.agent : kind
  const key = executorValue({ agent, profileId })
  const agents = agent && !installed.includes(agent) ? [...installed, agent] : installed
  const rpc = useCore((s) => s.rpc)
  const squadsSupported = rpc?.features.includes('squads') ?? false
  const supported = rpc?.features.includes('task-launch-options') ?? false
  const error = useCore((s) => s.error)
  const tasks = useCore((s) => s.tasks)
  const dependencies = task.dependsOn.flatMap((id) => tasks[id] ? [tasks[id]] : [])
  const [busy, setBusy] = useState(false)
  const inPlace = useEditsInPlace(task)
  const conversation = useCore((s) => s.conversations[task.conversationId ?? ''])
  // The provider the task runs on: settled with its conversation, picked here until it has one.
  const providers = useCore((s) => s.modelProviders)
  const providersSupported = rpc?.features.includes('model-providers') ?? false
  const providerFixed = Boolean(task.conversationId)
  const [pickedProvider, setProviderId] = useState<string | null>(() => conversation ? conversation.modelProvider ?? null : task.launch.modelProvider !== undefined ? task.launch.modelProvider : (agent ? usePreferences.getState().defaultProviders[agent] : null) ?? null)
  const providerId = profile && !providerFixed ? profile.modelProvider : pickedProvider
  const provider = providerFor(providers, providerId, agent)
  const catalog = useAgentCatalog(agent, supported, provider, providerId)
  // What the task keeps (a core with Task.launch), else what its chat last ran in; a saved agent's
  // chat ran in the agent's own, which is not a pick.
  const [choices, setChoices] = useState<Partial<Record<string, ModelChoice>>>(() => {
    if (!task.agent) return {}
    const chat = !task.profileId && conversation?.agent === task.agent ? conversation.chatOptions : null
    return { [executorValue({ agent: task.agent, profileId: task.profileId })]: {
      model: task.launch.model ?? chat?.model ?? undefined,
      effort: task.launch.effort ?? chat?.effort ?? undefined
    } }
  })
  // Unpicked, each agent starts the task planning, and a saved agent in the mode the user holds it to.
  const [modes, setModes] = useState<Partial<Record<string, ChatPermissionMode>>>(() =>
    task.agent && task.launch.permissionMode ? { [executorValue({ agent: task.agent, profileId: task.profileId })]: task.launch.permissionMode } : {})

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    dismissError()
    return () => element?.close()
  }, [])

  const activeBackend = useAgentBackend(agent, Boolean(provider))
  const agentDefaultModels = useCore((s) => s.chatSettings?.agentDefaultModels)
  const agentDefault = agentDefaultModelChoice(agent, providerId, agentDefaultModels, catalog)
  const picked = agent ? choices[key] ?? {} : {}
  // A saved agent's model (or the installed agent's configured default) shows until one is picked
  // here, and only an explicit pick goes to the task so unpicked launches stay dynamic.
  const defaultSelection = profile
    ? resolveEffectiveModelChoice({ model: profile.model ?? undefined, effort: profile.effort ?? undefined }, agentDefault)
    : agentDefault
  const pickedResolved = resolveModel(catalog, picked)
  const authoritative = isAuthoritativeCatalog(catalog)
  const catalogLoaded = Boolean(catalog?.models.length)
  const explicitModel = picked.model ? (authoritative ? pickedResolved.modelId ?? null : picked.model) : null
  const retiredModel = Boolean(picked.model && authoritative && !explicitModel)
  const effectiveChoice = resolveEffectiveModelChoice({ model: explicitModel ?? undefined, effort: retiredModel ? undefined : picked.effort }, defaultSelection)
  const effectiveResolved = resolveModel(catalog, effectiveChoice)
  const { model } = effectiveResolved
  const effectiveKnown = Boolean(effectiveChoice.model ? effectiveResolved.modelId : effectiveResolved.defaultModel)
  const explicitEffort = !picked.effort
    ? null
    : picked.model
      ? (pickedResolved.modelId ? pickedResolved.effort ?? null : retiredModel ? null : picked.effort)
      : (catalogLoaded && effectiveKnown ? (effectiveResolved.effort ?? null) : picked.effort)
  const offered = agent ? startModes(agent, model, activeBackend, Boolean(provider)) : []
  const requestedMode = (agent ? modes[key] : undefined) ?? (profile ? heldMode(profile, offered) : null) ?? 'plan'
  const mode = supported && offered.includes(requestedMode) && !checkStartMode(dependencies, requestedMode) ? requestedMode : 'plan'
  const options = agent ? modeOptions(agent, ['plan', ...offered.filter((each) => each !== 'plan')]) : []
  const blocker = checkStart({ ...task, agent, profileId }, dependencies, profileId ? profile : undefined)
  const label = mode === 'plan' ? t('SquadLaunchDialog.startPlanning') : mode === 'readOnly' || mode === 'read-only' ? t('TaskActions.startAnalysis') : t('TaskActions.startExecution')
  const providerPickable = providersSupported && agent !== null && !profileId && agentDescriptor(agent).capabilities.modelProviders.length > 0
  const choose = (next: ModelChoice) => {
    if (agent) setChoices((known) => ({ ...known, [key]: next }))
  }
  // Once the agent is settled, the dialog closes and the chat opens while the task starts; an error
  // from then on is the app's, not the closed dialog's.
  const submit = async () => {
    // On a provider it spends the provider's plan, not the agent's own quota.
    if (!agent || busy || blocker || (!providerId && !await confirmQuota(agent, modelText(model)))) return
    setBusy(true)
    dismissError()
    const moved = profileId ? profileId !== task.profileId : agent !== task.agent || Boolean(task.profileId)
    const next = profileId ? { profileId } : { agent, ...(task.squadId ? { squadId: null } : {}), ...(task.profileId ? { profileId: null } : {}) }
    if ((moved || task.squadId) && !await updateTask(task.id, next)) {
      setBusy(false)
      return
    }
    const params = {
      id: task.id,
      ...(rpc?.features.includes('chat-options') ? { allowBypass: true } : {}),
      ...(supported ? { permissionMode: mode, model: explicitModel, effort: explicitEffort } : {}),
      ...(providersSupported && !providerFixed && !profileId ? { modelProvider: providerId } : {})
    }
    closeTaskLaunch()
    await openChatWhileStarting(task.id, () => performStart(() => useCore.getState().tasks[task.id]?.conversationId, (connection) => connection.call('tasks.start', params)))
  }

  return (
    <dialog ref={dialog} className="modal task-launch-dialog" aria-labelledby="task-launch-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) closeTaskLaunch() }}
      onClick={(event) => { if (event.target === event.currentTarget && !busy) closeTaskLaunch() }}>
      <form className="modal-body" onSubmit={(event) => { event.preventDefault(); void submit() }}>
        <header className="modal-header">
          <h2 id="task-launch-title">{t('TaskLaunchDialog.startTask')}</h2>
          <button type="button" className="icon-button modal-close" aria-label={t('BackdropPicker.close')} disabled={busy} onClick={closeTaskLaunch}><CloseIcon /></button>
        </header>
        <p className="task-launch-name">{task.title}</p>
        {squadsSupported && <button type="button" className="link-button" disabled={busy} onClick={onSquad}>{t('SquadLaunchDialog.assignToDevelopmentSquad')}</button>}
        <fieldset className="task-launch-fields" disabled={busy}>
          <div className="task-launch-field"><span>{profiles.length > 0 ? t('NewTaskDialog.assignee') : 'Agent'}</span>
            <ChatPicker
              label={profiles.length > 0 ? t('NewTaskDialog.assignee') : 'Agent'}
              value={key}
              placeholder={t('AgentPicker.chooseAgent')}
              size="field"
              placement="below"
              options={[
                ...profileOptions(profiles, profileId),
                ...agents.map((each) => ({ value: each, label: agentLabel(each), icon: <AgentIcon agent={each} />, description: installed.includes(each) ? (each === recommended ? t('AgentPicker.recommended') : null) : t('AgentPicker.notInstalled') }))
              ]}
              onChange={(value) => {
                const chosen = pickedExecutor(value)
                if (chosen.kind === 'profile') { setProfileId(chosen.id); setChoices({}) }
                const next = chosen.kind === 'agent' ? agents.find((each) => each === chosen.agent) : undefined
                if (next) { setProfileId(null); setKind(next); if (!providerFixed) setProviderId(usePreferences.getState().defaultProviders[next] ?? null); setChoices({}) }
              }}
            />
          </div>
          {agent && (supported || providerPickable) && (
            <div className="task-launch-field"><span>{t(providerPickable ? 'ProfileEditor.route' : 'AgentModelPicker.model')}</span>
              <AgentRoutePicker agent={agent} catalog={supported ? catalog : null} choice={retiredModel ? {} : picked}
                defaultSelection={defaultSelection} modelProvider={providerId ?? null} providerLocked={providerFixed}
                onProvider={providerPickable ? (next) => { setProviderId(next); setChoices({}) } : undefined}
                size="field" onChange={choose} />
            </div>
          )}
          {supported && <>
            <div className="task-launch-field"><span>{t('TaskLaunchDialog.mode')}</span>
              <ChatPicker
                label={t('TaskLaunchDialog.mode')}
                value={mode}
                placeholder={t('SettingsPage.planning')}
                size="field"
                placement="below"
                options={options.map((each) => ({ ...each, disabled: each.disabled || checkStartMode(dependencies, each.value) !== null }))}
                onChange={(value) => {
                  const selected = ChatPermissionMode.safeParse(value)
                  if (agent && selected.success) setModes((known) => ({ ...known, [key]: selected.data }))
                }}
              />
            </div>
          </>}
        </fieldset>
        <p className="task-launch-description muted">
          {checkStartMode(dependencies, 'ask') ? t('TaskLaunchDialog.dependenciesAreUnfinishedOnlyPlanningIsAvailableNow') : options.find((each) => each.value === mode)?.description ?? t('TaskLaunchDialog.planFirstThenExecuteAfterApproval')}
        </p>
        {profile && <p className="task-launch-description muted">{t('TaskLaunchDialog.runsAsAgent', { name: profile.name })}</p>}
        {inPlace && mode !== 'plan' && mode !== 'readOnly' && mode !== 'read-only' && <p className="task-launch-description muted">{t('SquadLaunchDialog.thisProjectIsNotAGitRepositoryChanges')}</p>}
        <OtherProjectsHint agent={agent} projectCount={task.repos.length} />
        {agent && !providerId && <AgentQuotaHint agent={agent} model={modelText(model)} />}
        {blocker && <p className="modal-error">{reasonText(blocker, blocker)}</p>}
        {error && <p className="modal-error" role="alert">{error}<SupportActions error={error} /></p>}
        <footer className="modal-footer">
          <button type="button" className="button ghost" disabled={busy} onClick={closeTaskLaunch}>{t('ChatCommandSettings.cancel')}</button>
          <button type="submit" className="button primary" disabled={busy || !agent || blocker !== null}>{busy ? t('DiscussionDraft.starting') : label}</button>
        </footer>
      </form>
    </dialog>
  )
}
