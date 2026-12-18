import { useEffect, useId, useState } from 'react'
import { ChatPermissionMode, checkStartMode, defaultStartMode, sourceStartMode, squadModes, squadTeamModes, startModes, type SourceTaskDraft, type TaskSource } from '@antumi/protocol'
import { agentDefaultModelChoice, resolveEffectiveModelChoice, resolveModel, useProviderCatalog } from '../agent-models'
import { perform, selectTask, setNewTaskOpen, useCore } from '../core-store'
import { t } from '../i18n'
import { agentLabel } from '../labels'
import { resolveSquadRoster, squadModeLabel } from '../squads'
import { ChatMarkdown } from './ChatMarkdown'
import { modeLabel, modeOptions, useAgentBackend, type RepairPermission } from './ChatOptionsBar'

function useSourceTaskDraft(id: string | null) {
  const rpc = useCore((s) => s.rpc)
  const [loaded, setLoaded] = useState<{ id: string; draft: SourceTaskDraft | null } | null>(null)
  useEffect(() => {
    if (!id || !rpc?.features.includes('source-task-drafts')) return
    let current = 0
    const load = () => {
      const request = ++current
      void rpc.call('sources.taskDraft', { id }).then((draft) => {
        if (request === current) setLoaded({ id, draft })
      }).catch(() => {
        if (request === current) setLoaded({ id, draft: null })
      })
    }
    const stop = rpc.on('sources.autoInvestigationChanged', ({ run }) => {
      if (run?.id === id) load()
    })
    load()
    return () => { ++current; stop() }
  }, [id, rpc])
  return loaded?.id === id ? loaded.draft : null
}

function editDraft(id: string, source: TaskSource, draft: SourceTaskDraft) {
  const { task } = draft
  setNewTaskOpen(true, {
    title: task.title, repos: task.repos.map(({ path }) => path), agent: task.agent, squadId: draft.squadId,
    sourceDraft: { conversationId: id, source, draft }
  })
}

export function SourceTaskDraftLink({ id, source }: { id: string; source: TaskSource }) {
  const canStart = useCore((s) => s.rpc?.features.includes('source-start-repair') ?? false)
  const draft = useSourceTaskDraft(canStart ? null : id)
  const imported = useCore((s) => Object.values(s.tasks).some((task) =>
    task.source?.provider === source.provider && task.source.instance === source.instance && task.source.key === source.key && !task.sourceInvestigationOnly))
  if (!draft || imported) return null
  return <button type="button" className="link-button" onClick={() => editDraft(id, source, draft)}>{t('SourceTaskDraft.review')}</button>
}

// hubMode: the mode the analysis conversation is in, which a task given to an agent with none set follows.
export function useSourceRepair(id: string, source: TaskSource | null, started: boolean, blocked: boolean, hubMode: string | null) {
  const rpc = useCore((s) => s.rpc)
  const canStart = Boolean(source && rpc?.features.includes('source-start-repair'))
  const draft = useSourceTaskDraft(canStart && !started ? id : null)
  const [startRequest, setStartRequest] = useState<{ id: string } | null>(null)
  const [choice, setChoice] = useState<{ key: string; mode: ChatPermissionMode } | null>(null)
  const tasks = useCore((s) => canStart ? s.tasks : null)
  const linked = tasks ? Object.values(tasks).find((task) => task.sourceInvestigationConversationId === id) : undefined
  const configured = linked?.sourceInvestigationOnly ? null : linked
  const draftId = draft?.id ?? configured?.id
  const agent = configured ? configured.agent : draft?.task.agent ?? null
  const launch = configured?.launch ?? draft?.task
  const squadId = configured ? configured.squadId : draft?.squadId
  const imported = source && draftId && !linked && tasks && Object.values(tasks).some((task) =>
    task.source?.provider === source.provider && task.source.instance === source.instance && task.source.key === source.key)
  const showStart = canStart && draftId && !started && !imported && (!configured || configured.status === 'pending')
  const canChoose = Boolean(showStart) && rpc?.features.includes('source-repair-permission') === true
  const catalog = useProviderCatalog(squadId ? null : agent, launch?.modelProvider, canChoose)
  const backend = useAgentBackend(agent)
  const squad = useCore((s) => squadId ? s.squads[squadId] : undefined)
  const profiles = useCore((s) => squadId ? s.agentProfiles : null)
  const profileId = configured ? configured.profileId : draft?.task.profileId
  const given = useCore((s) => profileId ? s.agentProfiles[profileId] : undefined)
  const agentDefaultModels = useCore((s) => s.chatSettings?.agentDefaultModels)
  if (!showStart || !source || !tasks) return started && configured ? { configured } : null

  const agentDefault = agentDefaultModelChoice(agent, launch?.modelProvider, agentDefaultModels, catalog)
  const { model } = resolveModel(catalog, resolveEffectiveModelChoice({ model: launch?.model ?? undefined }, agentDefault))
  const offered = squadId && rpc?.features.includes('squad-member-modes') ? squadTeamModes(true) : squadId
    ? squad && profiles ? squadModes({ members: resolveSquadRoster(squad, profiles) }, true) : []
    : agent ? startModes(agent, model, backend) : []
  const dependencyIds = configured?.dependsOn ?? draft?.task.dependsOn
  const dependencies = dependencyIds?.flatMap((id) => tasks[id] ? [tasks[id]] : []) ?? []
  const available = offered.filter((mode) => !checkStartMode(dependencies, mode))
  const preferred = squadId ? 'ask' : agent && defaultStartMode(agent, available)
  const initial = squadId ? null : sourceStartMode(given, hubMode, available, preferred)
  const defaultMode = squadId ? (preferred && available.includes(preferred) ? preferred : available[0]) : initial?.mode
  // Saving an edited draft replaces its id with the task id. Keep the choice for the same team.
  const choiceKey = squadId ? `${id}:${squadId}` : draftId
  const mode = choice?.key === choiceKey ? choice.mode : configured?.launch.permissionMode ?? defaultMode
  const held = given && initial?.from === 'agent' ? initial.mode : null
  const note = given && held ? t('SourceTaskDraft.agentMode', { name: given.name, mode: modeLabel(given.agent, held) }) : undefined
  const listed = mode && !offered.includes(mode) ? [mode, ...offered] : offered
  const options = squadId
    ? listed.map((value) => ({ value, label: squadModeLabel(value), disabled: !available.includes(value) }))
    : agent ? modeOptions(agent, listed, available) : []
  // A start can consume its draft before the conversation has switched to the task's stage.
  const starting = startRequest?.id === id
  const permission: RepairPermission | undefined = canChoose ? {
    value: mode ?? null, options, note, disabled: starting || catalog === undefined || available.length === 0,
    onChange: (value) => {
      const selected = ChatPermissionMode.safeParse(value)
      if (selected.success && available.includes(selected.data)) setChoice({ key: choiceKey, mode: selected.data })
    }
  } : undefined
  const cannotStart = blocked || (canChoose && (!mode || !available.includes(mode) || catalog === undefined))
  const start = async () => {
    if (starting || cannotStart) return
    const request = { id }
    setStartRequest(request)
    try { await perform((rpc) => rpc.call('sources.startRepair', { id, draftId, ...(canChoose && mode ? { permissionMode: mode } : {}) })) }
    finally { setStartRequest((current) => current === request ? null : current) }
  }
  return { source, draft, linked, permission, starting, cannotStart, start, squad }
}

type SourceRepair = NonNullable<ReturnType<typeof useSourceRepair>>

export function SourceTaskDraftButton({ id, repair }: { id: string; repair: SourceRepair }) {
  const [planOpen, setPlanOpen] = useState(false)
  const planId = useId()
  if (!repair.start) {
    const task = repair.configured
    return <div className="chat-entry source-repair-entry">
      {task.status === 'running' && <span className="muted">{t('SourceTaskDraft.running')}</span>}
      <button type="button" className="link-button" onClick={() => selectTask(task.id, 'detail')}>{t('SourceFix.openTask')}</button>
    </div>
  }
  const { source, draft, linked, starting, cannotStart, start } = repair
  return <div className="chat-entry source-repair-entry">
    {starting ? <span role="status" className="muted">{t('SourceTaskDraft.starting')}</span> : <>
      <button type="button" className="button primary" disabled={cannotStart} onClick={() => void start()}>{t('SourceTaskDraft.start')}</button>
      {draft && <button type="button" className="button ghost" aria-controls={planId} aria-expanded={planOpen} onClick={() => setPlanOpen(!planOpen)}>{t('SourceTaskDraft.plan')}</button>}
      {linked && <button type="button" className="button ghost" onClick={() => selectTask(linked.id, 'detail')}>{t('SourceFix.openTask')}</button>}
    </>}
    {draft && <div id={planId} className="source-repair-plan" hidden={!planOpen || starting}>
      <div className="muted">{repair.squad?.name ?? agentLabel(draft.task.agent)} · {draft.task.repos.map(({ path }) => path).join(' · ')}</div>
      <ChatMarkdown text={draft.task.details} />
      <button type="button" className="link-button" onClick={() => editDraft(id, source, draft)}>{t('SourceTaskDraft.edit')}</button>
    </div>}
  </div>
}
