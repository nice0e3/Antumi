import { useTeamCalls } from '../team-calls'
import { useTaskCalls } from '../task-calls'
import { Fragment, useEffect, useId, useRef, useState } from 'react'
import { agentDescriptor, type AgentKind, type AgentProfile, type ChatItem, type Conversation, type DelegationTarget } from '@antumi/protocol'
import { showAgentCalls, useAgentCalls } from '../agent-calls'
import { useOccludesBrowser } from '../browser-occlusion'
import { useDisclosure } from '../chat-disclosure'
import { DECLINED, useCore, withProjectTrust } from '../core-store'
import { agentQuestionCallIds, agentResultCallIds, deliveredQuestions, deliveredResults } from '../delegation-delivery'
import { usePreferences } from '../preferences'
import { t } from '../i18n'
import { agentLabel } from '../labels'
import { useNow } from '../usage-format'
import { delegationQuotaText } from './AgentQuota'
import { ChatCopyRegion } from './ChatCopyRegion'
import { ChatMarkdown } from './ChatMarkdown'
import { ChatPicker } from './ChatPicker'
import { useChatSurface } from './chat-surface'
import { AgentRoutePicker } from './AgentRoutePicker'
import { agentDefaultModelChoice, resolveEffectiveModelChoice, resolveModel, useProviderCatalog, type ModelChoice } from '../agent-models'
import { useConversationPane } from './conversation-pane'
import { AgentAvatar, ProfileAvatar } from './AgentAvatar'
import { AgentIcon, ChevronRightIcon, CloseIcon, SquadIcon } from './icons'
import { withGroupSections } from '../agent-groups'
import { useGitShortfall, worktreeBlockerText } from '../git-requirement'
import './agent-calls.css'

// A saved agent's face; an agent called as it is keeps its own logo.
function CallAvatar({ profile, profileId, agent }: { profile?: AgentProfile | null; profileId?: string | null; agent: AgentKind | null }) {
  if (profile) return <ProfileAvatar profile={profile} />
  if (profileId && agent) return <ProfileAvatar profile={{ id: profileId, agent }} />
  return <AgentIcon agent={agent} />
}

// initial: what a call delegated before asked, to start the dialog from (`agent:<kind>` for an agent
// called as it is), as when a call that stopped short is sent again rather than taken up.
export function DelegationDialog({ conversation, onClose, onHistory, initial }: { conversation: Conversation; onClose(): void; onHistory(): void; initial?: { target: string; goal: string } }) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const rpc = useCore((state) => state.rpc)
  const [providerPick, setProviderPick] = useState<string | null | undefined>()
  const [modelChoice, setModelChoice] = useState<ModelChoice>({})
  const [serviceTier, setServiceTier] = useState<string | null>(null)
  const profiles = useCore((state) => state.agentProfiles)
  const groups = useCore((state) => state.agentGroups)
  const [targets, setTargets] = useState<DelegationTarget[]>([])
  const disabledAgents = usePreferences((state) => state.disabledAgents)
  const display = usePreferences((state) => state.usageDisplay)
  const now = useNow(60_000)
  const [develop, setDevelop] = useState(false)
  const [inWorktree, setInWorktree] = useState(false)
  const [loading, setLoading] = useState(true)
  const [profileId, setProfileId] = useState<string | null>(initial?.target ?? null)
  const [goal, setGoal] = useState(initial?.goal ?? '')
  const [context, setContext] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestRef = useRef(crypto.randomUUID())
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  useEffect(() => {
    if (!rpc) return
    let current = true
    // An older core knows only profiles, and nothing of their quota.
    const found: Promise<DelegationTarget[]> = rpc.features.includes('direct-agent-calls') ? rpc.call('agentCalls.targets', { id: conversation.id })
      : rpc.call('agentProfiles.available', { id: conversation.id }).then((items) => items.map((item) => ({ profileId: item.id, name: item.name, description: item.description,
        agent: item.agent, capability: item.capability, readOnly: true, quota: { state: 'unknown', window: null, stale: false } })))
    void found.then((items) => {
      if (current) { setTargets(items); setLoading(false) }
    }).catch((reason: unknown) => { if (current) { setError(String(reason)); setLoading(false) } })
    return () => { current = false }
  }, [rpc, conversation.id, profiles])
  const offered = targets.filter((item) => !disabledAgents.includes(item.agent))
  // A profile by its id, an agent called as it is by `agent:<kind>`.
  const valueOf = (item: DelegationTarget) => item.profileId ?? `agent:${item.agent}`
  const selected = offered.find((item) => valueOf(item) === profileId && (!item.profileId || item.quota.state !== 'exhausted'))
  const direct = selected?.profileId === null ? selected : null
  // Saved agents under their groups' names, then agents called as they are under theirs.
  const listed: (DelegationTarget & { section?: string })[] = [
    ...withGroupSections(offered.filter((item) => item.profileId), (item) => item.profileId ? profiles[item.profileId]?.groupId : null, groups, t('AgentGroups.ungrouped')),
    ...offered.filter((item) => !item.profileId).map((item) => groups.length > 0 ? { ...item, section: t('AgentProfiles.engine') } : item)
  ]
  const modelProvider = direct ? providerPick !== undefined ? providerPick : direct.modelProvider ?? null : selected?.profileId ? profiles[selected.profileId]?.modelProvider ?? null : null
  const catalog = useProviderCatalog(selected?.agent ?? null, modelProvider)
  const agentDefaultModels = useCore((state) => state.chatSettings?.agentDefaultModels)
  const agentDefault = agentDefaultModelChoice(selected?.agent, modelProvider, agentDefaultModels, catalog)
  const choice = direct ? modelChoice : { model: selected?.profileId ? profiles[selected.profileId]?.model ?? undefined : undefined,
    effort: selected?.profileId ? profiles[selected.profileId]?.effort ?? undefined : undefined }
  const effectiveChoice = resolveEffectiveModelChoice(choice, agentDefault)
  const serviceTiers = rpc?.features.includes('delegation-service-tier')
    ? resolveModel(catalog, effectiveChoice).model?.serviceTiers : undefined
  const edits = direct ? develop || !direct.readOnly : selected?.capability === 'develop'
  // A member that edits may work in a worktree of its own, where core lays them out and the
  // conversation has one writable project to branch from. Core checks the rest (committed, git).
  // Not for a caller that may only read now: its members read too, and core would refuse.
  const callerReads = Boolean(conversation.workspaceReadOnly || conversation.planOnly) || ['plan', 'readOnly'].includes(conversation.chatOptions?.permissionMode ?? '')
  const writable = conversation.projectPaths.filter((project) => !(conversation.referencePaths ?? []).includes(project))
  const worktreeShown = edits && !callerReads && (rpc?.features.includes('delegation-worktree') ?? false) && writable.length === 1
  // Its branch comes from git: without it, or in a plain folder, the box stays but says why it cannot.
  const gitShortfall = useGitShortfall(worktreeShown ? writable : []).shortfall
  const worktreeOffered = worktreeShown && gitShortfall === null
  const dispatch = async () => {
    if (!rpc || busy || !selected || !goal.trim() || conversation.archivedAt != null) return
    setBusy(true)
    setError(null)
    try {
      const target = selected.profileId ? { profileId: selected.profileId } : { agent: selected.agent, modelProvider, ...modelChoice, capability: edits ? 'develop' as const : 'readOnly' as const }
      const workspace = worktreeOffered && inWorktree ? { workspace: 'worktree' as const } : {}
      // The project's setup, asked about and tried again, as a start in a worktree is.
      await withProjectTrust(rpc, (connection) => connection.call('agentCalls.dispatch', { id: conversation.id, ...target, ...workspace, ...(serviceTiers && serviceTier ? { serviceTier } : {}), instruction: [goal.trim(), context.trim()].filter(Boolean).join('\n\n'), ref: requestRef.current }))
      onHistory()
      onClose()
    } catch (reason) {
      if (reason !== DECLINED) setError(reason instanceof Error ? reason.message : String(reason))
      setBusy(false)
    }
  }
  return <dialog ref={dialog} className="modal delegation-dialog" aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!busy) onClose() }}>
    <form className="modal-body" onSubmit={(event) => { event.preventDefault(); void dispatch() }}>
      <header className="modal-header"><h2 id={titleId}>{t('AgentProfiles.delegate')}</h2><button type="button" className="icon-button modal-close" aria-label={t('BackdropPicker.close')} disabled={busy} onClick={onClose}><CloseIcon /></button></header>
      <p className="delegation-hint muted">{t('AgentProfiles.dispatchHint')}</p>
      <div className="delegation-field"><span>{t('AgentProfiles.role')}</span><ChatPicker label={t('AgentProfiles.role')} value={profileId} placeholder={t('AgentProfiles.chooseRole')} size="field" placement="below" disabled={busy || loading} options={listed.map((item) => ({ value: valueOf(item), label: item.name, disabled: Boolean(item.profileId && item.quota.state === 'exhausted'), icon: item.profileId ? <ProfileAvatar profile={{ id: item.profileId, agent: item.agent }} /> : <AgentIcon agent={item.agent} />, section: item.section,
        description: [item.profileId ? item.description || agentLabel(item.agent) : t('AgentProfiles.engine'), direct && valueOf(item) === valueOf(direct) && modelProvider ? t('ProviderPicker.provider') : delegationQuotaText(item.quota, display, now)].filter(Boolean).join(' · ') }))}
        onChange={(value) => { setProfileId(value); setProviderPick(undefined); setModelChoice({}); setServiceTier(null); requestRef.current = crypto.randomUUID() }} /></div>
      {selected && rpc?.features.includes('provider-selection-v2') && <div className="delegation-field"><span>{t(agentDescriptor(selected.agent).capabilities.modelProviders.length > 0 ? 'ProfileEditor.route' : 'AgentModelPicker.model')}</span>
        <AgentRoutePicker agent={selected.agent} catalog={catalog} choice={choice} defaultSelection={agentDefault} disabled={busy || Boolean(selected.profileId)} size="field"
          modelProvider={modelProvider} providerLocked={Boolean(selected.profileId)}
          onProvider={(value) => { setProviderPick(value); setModelChoice({}); setServiceTier(null); requestRef.current = crypto.randomUUID() }}
          onChange={(value) => { if (value.model !== modelChoice.model) setServiceTier(null); setModelChoice(value); requestRef.current = crypto.randomUUID() }}
          serviceTier={serviceTier} tierFollowsAgent onServiceTier={direct && serviceTiers ? (value) => { setServiceTier(value); requestRef.current = crypto.randomUUID() } : undefined} />
      </div>}
      {/* A saved agent's model is its own, so its picker above is locked: its speed is still the caller's to pick. */}
      {serviceTiers && !direct && <div className="delegation-field"><span>{t('AgentProfiles.speed')}</span>
        <ChatPicker label={t('AgentProfiles.speed')} placeholder={t('AgentProfiles.defaultSpeed')} value={serviceTier ?? ''} size="field" placement="below" disabled={busy}
          options={[{ value: '', label: t('AgentProfiles.defaultSpeed') }, { value: 'default', label: 'Standard' },
            ...serviceTiers.filter((tier) => tier.id !== 'default').map((tier) => ({ value: tier.id, label: tier.name, description: tier.description }))]}
          onChange={(value) => { setServiceTier(value || null); requestRef.current = crypto.randomUUID() }} /></div>}
      {!loading && !offered.length && <p className="muted">{t('AgentProfiles.noAvailable')}</p>}
      {direct && <label className="delegation-check"><input type="checkbox" checked={edits} disabled={busy || !direct.readOnly} onChange={(event) => { setDevelop(event.target.checked); requestRef.current = crypto.randomUUID() }} />{t('AgentProfiles.allowEdits')}</label>}
      {worktreeShown && <div className="delegation-check-group"><label className="delegation-check"><input type="checkbox" checked={worktreeOffered && inWorktree} disabled={busy || !worktreeOffered} onChange={(event) => { setInWorktree(event.target.checked); requestRef.current = crypto.randomUUID() }} />{t('AgentProfiles.inWorktree')}</label><p className="delegation-check-hint muted">{gitShortfall ? worktreeBlockerText(gitShortfall) : t('AgentProfiles.inWorktreeHint')}</p></div>}
      <label className="delegation-field">{t('AgentProfiles.goal')}<textarea className="input" autoFocus required rows={3} maxLength={10000} placeholder={t('AgentProfiles.goalPlaceholder')} value={goal} disabled={busy} onChange={(event) => { setGoal(event.target.value); requestRef.current = crypto.randomUUID() }} /></label>
      <label className="delegation-field">{t('AgentProfiles.context')}<textarea className="input" rows={2} maxLength={9998} placeholder={t('AgentProfiles.contextPlaceholder')} value={context} disabled={busy} onChange={(event) => { setContext(event.target.value); requestRef.current = crypto.randomUUID() }} /></label>
      {error && <p className="modal-error" role="alert">{error}</p>}
      <footer className="modal-footer"><button type="button" className="link-button delegation-history" disabled={busy} onClick={() => { onHistory(); onClose() }}>{t('AgentProfiles.history')}</button><button type="button" className="button ghost" disabled={busy} onClick={onClose}>{t('ChatCommandSettings.cancel')}</button><button type="submit" className="button primary" disabled={busy || !selected || !goal.trim() || conversation.archivedAt != null}>{busy ? t('AgentProfiles.starting') : t('AgentProfiles.dispatch')}</button></footer>
    </form>
  </dialog>
}

const ENDED = { completed: 'AgentProfiles.completed', failed: 'AgentProfiles.failed', cancelled: 'AgentProfiles.cancelled' } as const
const endedText = (state: string) => state === 'review' ? t('TeamCalls.review') : state === 'completed' || state === 'failed' || state === 'cancelled' ? t(ENDED[state]) : state

// Results back in the main conversation: one row for the message they came in, saying whose and
// how each ended, opening on what the main agent was given. Each one's details open its call in
// the inspector.
export function AgentDelegationResult({ conversationId, item }: { conversationId: string; item: Extract<ChatItem, { kind: 'user' }> }) {
  const surface = useChatSurface()
  const pane = useConversationPane()
  const [open, setOpen] = useDisclosure(`delivery:${item.id}`)
  const calls = useAgentCalls(conversationId).calls
  const teams = useTeamCalls(conversationId).calls
  const tasks = useTaskCalls(conversationId).calls
  const delivered = deliveredResults(item.text)
  const results = agentResultCallIds(item).flatMap((id) => {
    const given = delivered.find((each) => each.callId === id)
    const call = calls?.find((each) => each.id === id)
    const team = teams?.find((each) => each.id === id)
    const task = tasks?.find((each) => each.id === id)
    const name = given?.name ?? call?.profile.name ?? team?.squad.name ?? task?.name
    return name ? [{ id, name, profile: call?.profile ?? null, profileId: task?.profileId ?? null, agent: call?.profile.agent ?? task?.agent ?? null, state: given?.state ?? call?.state ?? task?.state ?? '', result: given?.result ?? null, error: given?.error ?? null }] : []
  })
  const show = (callId: string | null) => { pane?.focus(); showAgentCalls(surface.inspector, callId) }
  if (!results.length) {
    return <div className="delegation-delivery-plain"><SquadIcon /><span>{t('AgentProfiles.resultReturned')}</span><button type="button" className="link-button" onClick={() => show(null)}>{t('AgentProfiles.history')}</button></div>
  }
  return <div className="chat-tool-line delegation-delivery" data-open={open || undefined}>
    <button type="button" className="chat-tool-row" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="chat-tool-icon" aria-hidden="true"><SquadIcon /></span>
      <span className="chat-tool-name">{results.length > 1 ? t('AgentProfiles.resultsReceived', { count: results.length }) : t('AgentProfiles.resultReceived')}</span>
      <span className="chat-tool-summary">{results.map((each, index) => <Fragment key={each.id}>
        {index > 0 && ' · '}
        <span className="delegation-delivery-agent"><CallAvatar profile={each.profile} profileId={each.profileId} agent={each.agent} />{each.name} <span className="delegation-delivery-state" data-state={each.state}>{endedText(each.state)}</span></span>
      </Fragment>)}</span>
      <span className="chat-tool-chevron" aria-hidden="true"><ChevronRightIcon /></span>
    </button>
    {open && <div className="delegation-delivery-body">{results.map((each) => <section key={each.id} className="delegation-delivery-result">
      <header>
        <CallAvatar profile={each.profile} profileId={each.profileId} agent={each.agent} />
        <strong>{each.name}</strong>
        <span className="delegation-delivery-state" data-state={each.state}>{endedText(each.state)}</span>
        <button type="button" className="link-button" onClick={() => show(each.id)}>{t('AgentProfiles.details')}</button>
      </header>
      {each.result
        ? <ChatCopyRegion text={each.result}><div className="chat-subagent-result"><ChatMarkdown text={each.result} /></div></ChatCopyRegion>
        : <div className="chat-subagent-text">{each.error ?? t('AgentProfiles.noResult')}</div>}
    </section>)}</div>}
  </div>
}

// Members' questions handed to the main conversation: one row naming who asks, opening on what
// they asked. Each opens its call in the inspector, where the user may answer in the caller's place.
export function AgentDelegationQuestion({ conversationId, item }: { conversationId: string; item: Extract<ChatItem, { kind: 'user' }> }) {
  const surface = useChatSurface()
  const pane = useConversationPane()
  const [open, setOpen] = useDisclosure(`delivery:${item.id}`)
  const calls = useAgentCalls(conversationId).calls
  const tasks = useTaskCalls(conversationId).calls
  const given = deliveredQuestions(item.text)
  const asked = agentQuestionCallIds(item).flatMap((id) => {
    const question = given.find((each) => each.callId === id)
    const call = calls?.find((each) => each.id === id)
    const task = tasks?.find((each) => each.id === id)
    const name = question?.name ?? call?.profile.name ?? task?.name
    return name ? [{ id, name, profile: call?.profile ?? null, profileId: task?.profileId ?? null, agent: call?.profile.agent ?? task?.agent ?? null, question: question?.question ?? null }] : []
  })
  const show = (callId: string | null) => { pane?.focus(); showAgentCalls(surface.inspector, callId) }
  return <div className="chat-tool-line delegation-delivery" data-open={open || undefined}>
    <button type="button" className="chat-tool-row" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="chat-tool-icon" aria-hidden="true"><SquadIcon /></span>
      <span className="chat-tool-name">{asked.length > 1 ? t('AgentCallQuestions.receivedMany', { count: asked.length }) : t('AgentCallQuestions.received')}</span>
      <span className="chat-tool-summary">{asked.map((each, index) => <Fragment key={each.id}>
        {index > 0 && ' · '}
        <span className="delegation-delivery-agent"><CallAvatar profile={each.profile} profileId={each.profileId} agent={each.agent} />{each.name}</span>
      </Fragment>)}</span>
      <span className="chat-tool-chevron" aria-hidden="true"><ChevronRightIcon /></span>
    </button>
    {open && <div className="delegation-delivery-body">{asked.map((each) => <section key={each.id} className="delegation-delivery-result">
      <header>
        <CallAvatar profile={each.profile} profileId={each.profileId} agent={each.agent} />
        <strong>{each.name}</strong>
        <button type="button" className="link-button" onClick={() => show(each.id)}>{t('AgentProfiles.details')}</button>
      </header>
      <div className="chat-subagent-text">{each.question ?? ''}</div>
    </section>)}</div>}
  </div>
}
