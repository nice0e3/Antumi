import { SupportActions } from './ContactAuthor'
import { t, tr } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import { agentSupportsSquadPlanning, ChatPermissionMode, checkSquadStart, squadModes, type SquadPlanRef, type Task } from '@antumi/protocol'
import { dismissError, openChatWhileStarting, selectSquad, useCore, useReadsByInstruction, useSquadMemberModesSupported } from '../core-store'
import { useOccludesBrowser } from '../browser-occlusion'
import { performStart } from '../start-report'
import { reasonText } from '../labels'
import { providerFor } from '../model-provider-choice'
import { resolveSquadRoster, squadMemberModes, squadSeatIssues, rememberSquadMode, showSquadRun, squadModeLabel, squadModeVersion, squadReadOnlyIssueText } from '../squads'
import { usePreferences } from '../preferences'
import { useAgentBackend } from './ChatOptionsBar'
import { useEditsInPlace } from './TaskLaunch'
import { ChatPicker } from './ChatPicker'
import { CloseIcon, SquadIcon } from './icons'

export type SquadLaunchRequest = {
  taskId: string
  squadId: string
  // The team's, for a core whose developers share one; null where each has its own (squad-member-modes).
  mode: ChatPermissionMode | null
  plan: SquadPlanRef | null
  planning: boolean
}

// Closes the modal before awaiting squads.start so the chat can show startup and worktree setup
// progress (including "view in terminal") without blocking the window or flashing a stale blocker.
export async function launchSquadTask({ taskId, squadId, mode, plan, planning }: SquadLaunchRequest): Promise<boolean> {
  if (useCore.getState().startingTasks.includes(taskId)) return false
  const modeVersion = squadModeVersion(squadId)
  dismissError()
  useCore.setState({ taskLaunchId: null, squadPlan: null, squadLaunch: false })
  const result = await openChatWhileStarting(taskId, () => performStart(() => useCore.getState().tasks[taskId]?.conversationId, (rpc) => rpc.call('squads.start', {
    id: taskId, squadId, ...(mode ? { permissionMode: mode } : {}), allowBypass: true, ...(plan ? { plan } : {}), ...(planning ? { planFirst: true } : {})
  })))
  if (result) {
    // Keep any newer permission mode switched from the live run panel while setup was in progress.
    if (mode && squadModeVersion(squadId) === modeVersion) rememberSquadMode(squadId, mode)
    if (!planning) showSquadRun(taskId)
    return true
  }
  const current = useCore.getState().tasks[taskId]
  if (!planning && current?.squadId === squadId && current.status === 'running' && current.conversationId) showSquadRun(taskId)
  return false
}

export function SquadLaunchDialog({ task, onSingle }: { task: Task; onSingle(): void }) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const squads = useCore((state) => state.squads)
  const profiles = useCore((state) => state.agentProfiles)
  const tasks = useCore((state) => state.tasks)
  const plan = useCore((state) => state.squadPlan)
  const starting = useCore((state) => state.startingTasks.includes(task.id))
  const inPlace = useEditsInPlace(task)
  const error = useCore((state) => state.error)
  const available = Object.values(squads).filter((squad) => squad.archivedAt === null)
  const byInstruction = useReadsByInstruction()
  const memberModes = useSquadMemberModesSupported()
  const environment = useCore((state) => state.environment)
  const providers = useCore((state) => state.modelProviders)
  const [squadId, setSquadId] = useState(task.squadId ?? available[0]?.id ?? '')
  // Each team starts in the mode it last started or ran in, until another is picked here.
  const remembered = usePreferences((state) => state.squadModes)
  const [picked, setPicked] = useState<ChatPermissionMode | null>(null)
  const requested = picked ?? remembered[squadId] ?? 'ask'
  // Without a plan to go by, the leader plans with the user first unless told to divide the work up
  // as it goes.
  const leaderPlans = useCore((state) => state.rpc?.features.includes('squad-leader-planning') ?? false) && !plan && !task.plan
  const [planFirst, setPlanFirst] = useState(true)
  const squad = squads[squadId]
  const resolvedSquad = squad ? { ...squad, members: resolveSquadRoster(squad, profiles) } : null
  const leader = resolvedSquad?.members.find((member) => member.id === resolvedSquad.leaderId) ?? null
  const leaderBackend = useAgentBackend(leader?.agent ?? null)
  const leaderCanPlan = leader ? agentSupportsSquadPlanning(leader.agent, leaderBackend) : true
  const planning = leaderPlans && leaderCanPlan && planFirst
  const planTitle = <b>{t('SquadLaunchDialog.planWithTheLeaderFirst')}</b>
  const planDetail = <span className="muted">{t(leaderCanPlan ? 'SquadLaunchDialog.theLeaderReadsCodeAndDiscussesThePlan' : 'SquadLaunchDialog.leaderPlanUnsupported')}</span>
  const modes = resolvedSquad && !memberModes ? squadModes(resolvedSquad, true) : []
  const readOnlyIssue = resolvedSquad ? squadSeatIssues(resolvedSquad, byInstruction)[0] ?? null : null
  const mode = memberModes ? null : modes.includes(requested) ? requested : modes[0] ?? 'ask'
  const developers = squad && memberModes ? squadMemberModes(squad, profiles,
    (agent) => environment?.checks.find((check) => check.tool === agent)?.runtime?.active ?? null,
    (member) => Boolean(providerFor(providers, member.modelProvider, member.agent))) : []
  const noMode = !memberModes && !modes.length
  const dependencies = task.dependsOn.flatMap((id) => tasks[id] ? [tasks[id]] : [])
  // Planning reads only, so it may begin before the dependencies are done.
  const blocker = planning ? (task.status !== 'pending' ? 'not-pending' : task.repos.length ? null : 'missing-repo') : checkSquadStart(task, dependencies, Boolean(plan))
  const close = () => { dismissError(); useCore.setState({ taskLaunchId: null, squadPlan: null, squadLaunch: false }) }
  useEffect(() => { dialog.current?.showModal(); return () => dialog.current?.close() }, [])
  const start = () => {
    if (starting || blocker || readOnlyIssue || !squad || squad.archivedAt !== null || noMode) return
    void launchSquadTask({ taskId: task.id, squadId, mode, plan, planning })
  }
  return <dialog ref={dialog} className="modal task-launch-dialog" aria-labelledby="squad-launch-title"
    onCancel={(event) => { event.preventDefault(); close() }}
    onClick={(event) => { if (event.target === event.currentTarget) close() }}>
    <form className="modal-body" onSubmit={(event) => { event.preventDefault(); start() }}>
      <header className="modal-header"><h2 id="squad-launch-title">{plan ? t('SquadLaunchDialog.assignPlanningToSquad') : t('SquadLaunchDialog.assignToDevelopmentSquad')}</h2><button type="button" className="icon-button modal-close" aria-label={t('BackdropPicker.close')} onClick={close}><CloseIcon /></button></header>
      <p className="task-launch-name">{task.title}</p>
      {!plan && <button type="button" className="link-button" disabled={starting} onClick={onSingle}>{t('SquadLaunchDialog.useASingleAgent')}</button>}
      <fieldset className="task-launch-fields" disabled={starting}>
        <div className="task-launch-field"><span>{t('NewTaskDialog.developmentSquad')}</span>
          <ChatPicker label={t('NewTaskDialog.developmentSquad')} value={squadId} placeholder={t('SquadLaunchDialog.chooseSquad')} size="field" placement="below" onChange={(value) => { setSquadId(value); setPicked(null) }}
            options={available.map((each) => ({ value: each.id, label: each.name, description: each.description || t('SquadLaunchDialog.members', { value1: each.members.length - 1 }), icon: <SquadIcon /> }))} />
        </div>
        {/* Each developer's own, set in the team's settings. */}
        {memberModes ? squad && developers.length > 0 && <div className="task-launch-field"><span>{t('SquadLaunchDialog.developmentPermissions')}</span>
          <span className="squad-launch-modes">
            <span>{developers.map(({ member, mode: each }) => t('SquadLaunchDialog.memberMode', { name: member.name, mode: squadModeLabel(each) })).join(' · ')}</span>
            <button type="button" className="link-button" onClick={() => { close(); selectSquad(squad.id) }}>{t('SquadLaunchDialog.editSquad')}</button>
          </span>
        </div> : <div className="task-launch-field"><span>{t('SquadLaunchDialog.developmentPermissions')}</span>
          <ChatPicker label={t('SquadLaunchDialog.developmentPermissions')} value={mode ?? 'ask'} placeholder={t('ChatPlan.askEachTime')} size="field" placement="below"
            options={modes.map((each) => ({ value: each, label: squadModeLabel(each) }))}
            onChange={(value) => { const parsed = ChatPermissionMode.safeParse(value); if (parsed.success) setPicked(parsed.data) }} />
        </div>}
      </fieldset>
      {leaderPlans && (
        <fieldset className="squad-launch-ways" disabled={starting}>
          <label>
            <input type="radio" name="squad-launch-way" disabled={!leaderCanPlan} checked={leaderCanPlan && planFirst} onChange={() => setPlanFirst(true)} />
            <span>{leaderCanPlan ? tr('SquadLaunchDialog.recommended', { value1: planTitle, value2: planDetail }) : <>{planTitle}{planDetail}</>}</span>
          </label>
          <label><input type="radio" name="squad-launch-way" checked={!leaderCanPlan || !planFirst} onChange={() => setPlanFirst(false)} /><span><b>{t('SquadLaunchDialog.startDirectly')}</b><span className="muted">{t('SquadLaunchDialog.theLeaderBreaksDownTaskDetailsAndAssigns')}</span></span></label>
        </fieldset>
      )}
      {resolvedSquad && <p className="muted">{tr('SquadLaunchDialog.coordinatesMembersUsingTheSquadSModelsAnd', { value1: resolvedSquad.members.find((member) => member.id === resolvedSquad.leaderId)?.name, value2: resolvedSquad.members.length - 1, value3: planning ? t('SquadLaunchDialog.developmentPermissionsApplyAfterPlanApproval') : '' })}</p>}
      {inPlace && <p className="muted">{t('SquadLaunchDialog.thisProjectIsNotAGitRepositoryChanges')}</p>}
      {!available.length && <button type="button" className="button" onClick={() => { close(); selectSquad(null, true) }}>{t('SquadLaunchDialog.createADevelopmentSquadFirst')}</button>}
      {readOnlyIssue && squad ? (
        <p className="modal-error" role="alert">{squadReadOnlyIssueText(readOnlyIssue)}<button type="button" className="link-button" onClick={() => { close(); selectSquad(squad.id) }}>{t('SquadLaunchDialog.editSquad')}</button></p>
      ) : blocker ? <p className="modal-error" role="alert">{reasonText(blocker, blocker)}</p>
        : error && <p className="modal-error" role="alert">{error}<SupportActions error={error} /></p>}
      <footer className="modal-footer"><button type="button" className="button ghost" onClick={close}>{t('ChatCommandSettings.cancel')}</button><button type="submit" className="button primary" disabled={starting || Boolean(blocker || readOnlyIssue) || !squad || squad.archivedAt !== null || noMode}>{starting ? t('DiscussionDraft.starting') : planning ? t('SquadLaunchDialog.startPlanning') : t('ChatPlan.startSquadDevelopment')}</button></footer>
    </form>
  </dialog>
}
