import { z } from 'zod'
import './squad-org.css'
import { t, tr } from '../i18n'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { agentMode, forChannels, takesWork, AgentKind, SquadFields, SquadMember, squadMemberMode, type Squad, MAX_SQUAD_MEMBERS } from '@antumi/protocol'
import { openConversationDraft, perform, selectSquad, useCore, useDiscussionPresetsSupported, useReadsByInstruction, useSquadMemberModesSupported, useSquadsSupported } from '../core-store'
import { squadCopySeed } from '../configuration-copy'
import { useInstalledAgents } from '../installed-agents'
import { agentLabel, reasonText } from '../labels'
import { defaultAddedMember, defaultSquadMembers, fallbackWithoutSeat, readOnlySeat, resolveSquadRoster, saveSquad, squadModeLabel, squadReadOnlyIssueText, squadSeatIssues, teamMemberModes } from '../squads'
import { AgentIcon, AgentsIcon, CopyIcon, PencilIcon, PlusIcon, SlidersIcon, SquadIcon } from './icons'
import { ProfileAvatar } from './AgentAvatar'
import { AgentsPageHeader } from './AgentsPageHeader'
import { usePreferences } from '../preferences'
import { agentDefaultModelChoice, resolveEffectiveModelChoice, resolveModel, useProviderCatalogState } from '../agent-models'
import { providerFor } from '../model-provider-choice'
import { AgentRoutePicker } from './AgentRoutePicker'
import { effortLabel } from './ChatOptionsBar'
import { ChatPicker } from './ChatPicker'
import { MemberModePicker } from './MemberModePicker'
import { Segmented } from './SettingsControls'
import { ListSearch } from './ListSearch'
import { narrowList, searchNeedle } from '../list-search'
import { withGroupSections } from '../agent-groups'
import { askConfirm } from '../confirm-dialog'

const LEADER_DUTY = () => t('Squads.leaderDuty')

const SaveIssues = z.array(z.object({ message: z.string(), params: z.object({ reason: z.string().optional() }).optional() }))

function saveIssueText(message: string, reason?: string): string {
  if (reason === 'squad-developer-required') return t('Squads.chooseEditableMember')
  return reason ? reasonText(reason, message) : message
}

// What the first problem of a team's fields says, in words.
function problemText(problem: { code: string; message: string; path: PropertyKey[]; params?: { reason?: unknown } } | undefined): string {
  if (problem?.code === 'too_small' && problem.path[0] === 'members') return t('Squads.needTwoMembers')
  const reason: unknown = problem?.code === 'custom' ? problem.params?.reason : undefined
  return saveIssueText(problem?.message ?? t('Squads.checkSquadConfiguration'), typeof reason === 'string' ? reason : undefined)
}

function showSaveError(message: string) {
  let detail = message
  try {
    // Older backends send the validation issues as JSON in the RPC error message.
    const parsed = SaveIssues.safeParse(JSON.parse(message))
    if (parsed.success) {
      const issue = parsed.data[0]
      detail = issue ? saveIssueText(issue.message, issue.params?.reason) : t('Squads.checkSquadConfiguration')
    }
  } catch {
    // Transport and application errors already have a text message.
  }
  void askConfirm({ title: t('Squads.saveFailed'), message: detail, confirm: t('Updates.gotIt'), cancel: false })
}

// The squads live on a page of their own, opened from here like the routines; the sidebar keeps
// no list of them.
export function SquadsEntry() {
  const supported = useSquadsSupported()
  const profilesSupported = useCore((state) => state.rpc?.features.includes('agent-profiles') ?? false)
  const presetsSupported = useDiscussionPresetsSupported()
  const open = useCore((state) => state.section === 'squads' && !state.routinesOpen && !state.overviewOpen && !state.worktreesOpen)
  if (!supported && !profilesSupported && !presetsSupported) return null
  const hubTitle = profilesSupported || presetsSupported
  return (
    <button
      type="button"
      className="inbox-entry sidebar-squads"
      aria-current={open}
      aria-label={t(hubTitle ? 'AgentProfiles.title' : 'ChatPlan.squad')}
      title={t(hubTitle ? 'AgentProfiles.title' : 'ChatPlan.squad')}
      onClick={() => {
        selectSquad(null)
        if (profilesSupported) useCore.setState({ agentProfilesTab: 'profiles' })
        else if (presetsSupported) useCore.setState({ agentProfilesTab: 'discussions' })
      }}
    >
      {hubTitle ? <AgentsIcon /> : <SquadIcon />}
      <span className="sidebar-navigation-label">{t(hubTitle ? 'AgentProfiles.title' : 'ChatPlan.squad')}</span>
    </button>
  )
}

const leaderOf = (squad: Pick<Squad, 'members' | 'leaderId'>) => squad.members.find((member) => member.id === squad.leaderId) ?? null

function capabilityText(member: SquadMember, leader: boolean): string {
  // A lead that writes code says so here: nothing fences it, its instructions decide, and this seat
  // tag is the only place the user sees which one it is.
  if (leader) return member.capability === 'develop' ? t('SquadWorkPanel.leaderAlsoBuilds') : t('SquadWorkPanel.leader')
  return member.capability === 'develop' ? t('Squads.developmentTesting') : t('Squads.readOnlyAnalysis')
}

// What a member runs on, in a line: the agent, its model (or the agent's default) and effort.
function engineText(member: SquadMember): string {
  return [agentLabel(member.agent), member.model ?? t('ChatPicker.defaultModel'), member.effort ? effortLabel(member.effort) : null].filter(Boolean).join(' · ')
}

function rosterText(squad: Squad): string {
  const others = squad.members.filter((member) => member.id !== squad.leaderId)
  const developers = others.filter((member) => member.capability === 'develop').length
  const readers = others.length - developers
  return [t('SquadLaunchDialog.members', { value1: others.length }), developers ? t('Squads.developers', { developers: developers }) : null, readers ? t('Squads.readOnly', { readers: readers }) : null].filter(Boolean).join(' · ')
}

type Tab = 'active' | 'archived'

function SquadList() {
  const squads = useCore((state) => state.squads)
  const all = Object.values(squads).sort((a, b) => b.updatedAt - a.updatedAt)
  const archived = all.filter((squad) => squad.archivedAt !== null)
  const [tab, setTab] = useState<Tab>('active')
  const tabsId = useId()
  const [query, setQuery] = useState('')
  const shown = narrowList(all, tab, query)
  const searching = searchNeedle(query) !== ''
  return (
    <section className="squads-section" aria-label={t('Squads.developmentSquads')}>
      <div className="squads-tabs">
        <span id={tabsId} className="visually-hidden">{t('RoutinesSection.show')}</span>
        <Segmented labelId={tabsId} value={tab} options={[{ value: 'active', label: t('Squads.inUse', { value1: all.length - archived.length }) }, { value: 'archived', label: t('Squads.archived', { value1: archived.length }) }]} onChange={setTab} />
      </div>
      <ListSearch label={t('Squads.search')} hint={t('ListSearch.byNameOrDescription')} value={query} onChange={setQuery} />
      {searching && shown.length === 0 ? <p className="worktrees-empty muted">{t('Squads.noSearchMatches', { query: query.trim() })}</p> : tab === 'archived' && shown.length === 0 ? <p className="worktrees-empty muted">{t('Squads.noArchivedSquads')}</p> : (
        <ul className="squad-cards squad-org-list">
          {shown.map((squad) => <SquadCard key={squad.id} squad={squad} />)}
          {/* The header's button again, where the eye ends up: with none yet, it is the page. */}
          {tab === 'active' && !searching && (
            <li>
              <button type="button" className="squad-card squad-card-new" onClick={() => selectSquad(null, true)}>{tr('Squads.newSquad', { value1: <span className="squad-card-plus"><PlusIcon /></span>, value2: <span className="squad-card-new-hint">{t('Squads.preFillLeaderDeveloperReviewerRoles')}</span> })}</button>
            </li>
          )}
        </ul>
      )}
    </section>
  )
}

// The most members drawn under the leader; the rest are counted, the card stays one size.
const ORG_SEATS = 4

function OrgSeat({ member, lead }: { member: SquadMember; lead?: boolean }) {
  return (
    <span className="squad-org-seat" data-lead={lead || undefined} title={`${member.name} · ${engineText(member)}`}>
      <span className="squad-org-face">{member.profileId ? <ProfileAvatar profile={{ id: member.profileId, agent: member.agent }} /> : <AgentIcon agent={member.agent} />}</span>
      <span className="squad-org-name">{member.name}</span>
    </span>
  )
}

// A squad at a glance: its name, what it is for, and who is in it as a small chart: the leader on
// top, the members under it.
function SquadCard({ squad }: { squad: Squad }) {
  const profiles = useCore((state) => state.agentProfiles)
  const resolved = { ...squad, members: resolveSquadRoster(squad, profiles) }
  const leader = leaderOf(resolved)
  const others = resolved.members.filter((member) => member !== leader)
  const shownOthers = others.length > ORG_SEATS ? others.slice(0, ORG_SEATS - 1) : others
  const unsupported = squadSeatIssues(resolved, useReadsByInstruction()).length > 0
  return (
    <li>
      <button type="button" className="squad-card" data-archived={squad.archivedAt !== null || undefined} onClick={() => selectSquad(squad.id)}>
        <span className="squad-card-top">
          <span className="squad-card-name">{squad.name}</span>
          {squad.archivedAt !== null && <span className="squad-tag">{t('ConversationList.archived')}</span>}
          {unsupported && <span className="squad-tag" data-kind="error">{t('Squads.readOnlyUnsupportedTag')}</span>}
        </span>
        <span className="squad-card-description" data-empty={!squad.description || undefined}>{squad.description || t('Squads.noDescription')}</span>
        <span className="squad-org">
          {leader && <OrgSeat member={leader} lead />}
          {leader && shownOthers.length > 0 && <span className="squad-org-stem" aria-hidden="true" />}
          <span className="squad-org-row">
            {shownOthers.map((member) => <OrgSeat key={member.id} member={member} />)}
            {others.length > shownOthers.length && <span className="squad-org-seat" title={others.slice(shownOthers.length).map((member) => member.name).join('、')}><span className="squad-org-face squad-org-more">+{others.length - shownOthers.length}</span></span>}
          </span>
        </span>
        <span className="squad-card-foot"><span>{rosterText(squad)}</span></span>
      </button>
    </li>
  )
}

function OverviewActions({ squad, onEdit, onCopy }: { squad: Squad; onEdit: () => void; onCopy: () => void }) {
  const [busy, setBusy] = useState(false)
  const archived = squad.archivedAt !== null
  const archive = async () => {
    setBusy(true)
    const changed = await perform((rpc) => rpc.call('squads.archive', { id: squad.id, archived: !archived }))
    if (changed) useCore.setState((state) => ({ squads: { ...state.squads, [changed.id]: changed } }))
    setBusy(false)
  }
  return (
    <div className="squad-header-actions">
      {archived && <span className="squad-tag">{t('ConversationList.archived')}</span>}
      <button type="button" className="button ghost" disabled={busy} onClick={() => void archive()}>{archived ? t('Squads.restoreSquad') : t('Squads.archiveSquad')}</button>
      {!archived && <button type="button" className="button" onClick={onEdit}>{tr('Squads.edit', { value1: <PencilIcon /> })}</button>}
      <button type="button" className="button" onClick={onCopy}><CopyIcon />{t('CopyButton.copy')}</button>
    </div>
  )
}

// The chart as the editor draws it; a seat's engine and duties are its tooltip.
function SquadOverview({ squad }: { squad: Squad }) {
  const profiles = useCore((state) => state.agentProfiles)
  const resolved = { ...squad, members: resolveSquadRoster(squad, profiles) }
  const leader = leaderOf(resolved)
  const others = resolved.members.filter((member) => member !== leader)
  const issues = squadSeatIssues(resolved, useReadsByInstruction())
  const readOnlyIssue = issues[0]
  const seat = (member: SquadMember, lead?: boolean) => <ChartSeat key={member.id} member={member} lead={lead} selected={false} flagged={issues.some((issue) => issue.memberId === member.id)} />
  return (
    <div className="squad-page-body">
      {readOnlyIssue && <p className="modal-error" role="alert">{squadReadOnlyIssueText(readOnlyIssue)}</p>}
      <section className="squad-block" aria-label={t('Squads.teamMembers')}>
        <h3>{t('Squads.teamMembers')} <span className="muted">{others.length}</span></h3>
        <p className="muted squad-block-hint">{LEADER_DUTY()} {t('Squads.developmentAndTestingRunSequentiallyReadOnlyAnalysis')}</p>
        <div className="squad-org squad-chart">
          {leader && seat(leader, true)}
          {leader && others.length > 0 && <span className="squad-org-stem" aria-hidden="true" />}
          <div className="squad-org-row">{others.map((member) => seat(member))}</div>
        </div>
      </section>
      <section className="squad-block" aria-label={t('Squads.instructionsForTheLeader')}>
        <h3>{t('Squads.instructionsForTheLeader')}</h3>
        {squad.instructions ? <p className="squad-instructions">{squad.instructions}</p> : <p className="muted squad-block-hint">{t('Squads.noneTheLeaderAssignsWorkBasedOnThe')}</p>}
      </section>
      <p className="muted squad-footnote">{t('Squads.runningTasksKeepTheirStartupConfigurationChangesHere')}</p>
    </div>
  )
}

// The settings of the member picked in the chart.
function MemberEditor({ member, leader, agents, members, disabled, onChange, onLead, onRemove }: {
  member: SquadMember; leader: boolean; agents: readonly AgentKind[]; members: readonly SquadMember[]; disabled: boolean
  onChange(member: SquadMember): void; onLead(): void; onRemove(): void
}) {
  const profiles = useCore((state) => state.agentProfiles)
  const groups = useCore((state) => state.agentGroups)
  const agentDefaultModels = useCore((state) => state.chatSettings?.agentDefaultModels)
  const providersSupported = useCore((state) => state.rpc?.features.includes('provider-selection-v2') ?? false)
  const profile = member.profileId ? profiles[member.profileId] : null
  const effectiveAgent = profile ? profile.agent : member.agent
  const effectiveModel = profile ? profile.model : member.model
  const effectiveEffort = profile ? profile.effort : member.effort
  const modelProvider = profile ? profile.modelProvider : member.modelProvider ?? null
  const { catalog, refreshing, refreshFailed, refresh } = useProviderCatalogState(effectiveAgent, modelProvider, true)
  const provider = useCore((state) => providerFor(state.modelProviders, modelProvider, effectiveAgent))
  const modesSupported = useSquadMemberModesSupported()
  const byInstruction = useReadsByInstruction()
  const supportsReadOnly = readOnlySeat(effectiveAgent, byInstruction)
  const readOnlyUnsupported = !leader && member.capability === 'readOnly' && !supportsReadOnly
  // A refused work is rerouted to the member whose profile is the one set as the fallback. With no
  // such member here, that last round has nowhere to land and the work simply stays failed.
  const fallbackLanding = !leader && fallbackWithoutSeat(members, profile)
  const referenceIssue = !member.profileId ? null : !profile || forChannels(profile) ? 'Squads.unavailableMemberProfile'
    : profile.archivedAt !== null ? 'Squads.archivedMemberProfile'
    : !takesWork(profile) ? 'Squads.coordinatorMemberProfile'
    : readOnlyUnsupported || (member.capability === 'develop' && profile.capability !== 'develop') ? 'Squads.conflictingMemberProfile' : null
  const referenceName = profile?.name ?? member.profileId ?? ''
  const profileOptions = Object.values(profiles).filter((item) => item.archivedAt === null && !forChannels(item) && takesWork(item)
    && (item.id === member.profileId ? !referenceIssue : leader || (item.capability === 'readOnly' ? readOnlySeat(item.agent, byInstruction) : true)))
  return (
    <section className="squad-seat-detail" aria-label={member.name || t('Squads.untitled')}>
      <div className="squad-seat-detail-head">
        <span className="squad-member-icon">{profile ? <ProfileAvatar profile={profile} /> : <AgentIcon agent={effectiveAgent} />}</span>
        <span className="squad-member-main">
          <span className="squad-member-title">
            <strong>{member.name || t('Squads.untitled')}</strong>
            <span className="squad-tag" data-kind={leader ? 'leader' : member.capability}>{capabilityText(member, leader)}</span>
            {readOnlyUnsupported && <span className="squad-tag" data-kind="error">{t('Squads.readOnlyUnsupportedTag')}</span>}
            <span className="muted squad-member-engine">{engineText({ ...member, agent: effectiveAgent, model: effectiveModel, effort: effectiveEffort })}</span>
          </span>
          {referenceIssue && <span className="squad-member-role squad-member-reference-issue">{t(referenceIssue, { name: referenceName })}</span>}
          {fallbackLanding && <span className="squad-member-role squad-member-reference-issue">{t('Squads.fallbackHasNoSeat', { value1: profiles[profile?.fallbackProfileId ?? '']?.name ?? '' })}</span>}
        </span>
        {!leader && (
          <span className="squad-member-actions">
            <button type="button" className="link-button" disabled={disabled} onClick={onLead}>{t('Squads.makeLeader')}</button>
            <button type="button" className="link-button" disabled={disabled} onClick={onRemove}>{t('ChatQuoteCards.remove')}</button>
          </span>
        )}
      </div>
        <fieldset className="squad-seat-fields" disabled={disabled}>
          <label className="squad-field">{t('AgentProfiles.role')}
            <ChatPicker label={t('AgentProfiles.role')} value={member.profileId ?? ''} placeholder={t('AgentProfiles.customMember')} size="field" placement="below"
              options={[{ value: '', label: t('AgentProfiles.customMember'), icon: <SlidersIcon /> },
                ...(referenceIssue && member.profileId ? [{ value: member.profileId, label: referenceName, disabled: true, icon: <ProfileAvatar profile={{ id: member.profileId, agent: effectiveAgent }} /> }] : []),
                ...withGroupSections(profileOptions, (item) => item.groupId, groups, t('AgentGroups.ungrouped')).map((item) => ({ value: item.id, label: item.name, description: item.description, section: item.section, icon: <ProfileAvatar profile={item} /> }))]}
              onChange={(id) => {
                const picked = profiles[id]
                onChange(picked ? { ...member, profileId: id, name: picked.name, agent: picked.agent, model: picked.model, effort: picked.effort, modelProvider: picked.modelProvider, capability: picked.capability } : { ...member, profileId: null, profile: undefined, agent: effectiveAgent, model: effectiveModel, effort: effectiveEffort, modelProvider })
              }} />
          </label>
          <div className="squad-member-options">
            <label className="squad-field">{tr('Squads.name', { value1: <input className="input" value={member.name} maxLength={60} required onChange={(event) => onChange({ ...member, name: event.target.value })} /> })}</label>
            <div className="squad-field squad-field-route">{t('AgentProfiles.engineRoute')}
              <AgentRoutePicker agent={effectiveAgent} agents={agents}
                onAgent={(agent) => { if (agent !== member.agent) onChange({ ...member, agent, model: null, effort: null, modelProvider: null }) }}
                catalog={catalog} choice={{ model: effectiveModel ?? undefined, effort: effectiveEffort ?? undefined }} defaultSelection={agentDefaultModelChoice(effectiveAgent, modelProvider, agentDefaultModels, catalog)} size="field" disabled={Boolean(profile) || disabled}
                modelProvider={modelProvider} providerLocked={Boolean(profile)}
                onProvider={providersSupported ? (value) => onChange({ ...member, modelProvider: value, model: null, effort: null }) : undefined}
                onRefresh={profile || disabled ? undefined : refresh} refreshing={refreshing} refreshFailed={refreshFailed}
                onChange={(next) => onChange({ ...member, model: next.model ?? null, effort: next.effort ?? null })} /></div>
            {!leader && <div className="squad-field">{tr('Squads.capability', { value1: <ChatPicker label={t('Squads.capability_1905')} disabled={Boolean(profile && profile.capability !== 'develop')} value={member.capability} placeholder={t('Squads.readOnlyAnalysisReview')} size="field" placement="below"
                options={[
                  { value: 'readOnly', label: t('Squads.readOnlyAnalysisReview'), disabled: !supportsReadOnly && member.capability === 'develop',
                    description: supportsReadOnly ? t('Squads.readAnalyzeAndReviewCodeWithoutEditingMultiple') : t('Squads.capabilityReadOnlyUnsupported', { agent: agentLabel(effectiveAgent) }) },
                  { value: 'develop', label: t('Squads.developmentTesting'), description: t('Squads.editCodeAndRunTestsSequentiallyWithOther') }
                ]}
                onChange={(value) => onChange({ ...member, capability: value === 'develop' ? 'develop' : 'readOnly' })} /> })}</div>}
            {/* A developer's own; its pick goes back to the agent's default where a new agent lacks it. */}
            {modesSupported && !leader && member.capability === 'develop' && <div className="squad-field">{tr('Squads.permissionMode', { value1: <MemberModePicker
                agent={effectiveAgent} model={resolveModel(catalog, resolveEffectiveModelChoice({ model: effectiveModel ?? undefined }, agentDefaultModelChoice(effectiveAgent, modelProvider, agentDefaultModels, catalog))).model} onProvider={Boolean(provider)} loading={catalog === undefined}
                value={member.permissionMode ?? undefined} size="field" placement="below" disabled={disabled}
                offer={(modes) => teamMemberModes(effectiveAgent, modes)}
                settle={(offered) => squadMemberMode({ agent: effectiveAgent, profile: profile ?? undefined, permissionMode: member.permissionMode && offered.includes(member.permissionMode) ? member.permissionMode : null }, offered)}
                held={profile && agentMode(profile) ? (mode) => t('Squads.followsAgent', { mode: squadModeLabel(mode) }) : null}
                onChange={(permissionMode) => onChange({ ...member, permissionMode })} /> })}</div>}
          </div>
          {readOnlyUnsupported && <p className="modal-error" role="alert">{t('Squads.capabilityReadOnlyUnsupported', { agent: agentLabel(effectiveAgent) })}</p>}
          <label className="squad-field">{tr('Squads.roleDescription', { value1: <textarea className="input" value={member.role} maxLength={2000} rows={2} placeholder={t('Squads.responsibilitiesExpertiseAndDeliveryRequirements')} onChange={(event) => onChange({ ...member, role: event.target.value })} /> })}</label>
        </fieldset>
    </section>
  )
}

// A place on the chart: pick it to edit that member below, or just look at it when nothing is to pick.
function ChartSeat({ member, lead, selected, flagged, onSelect }: { member: SquadMember; lead?: boolean; selected: boolean; flagged: boolean; onSelect?: () => void }) {
  const title = [`${member.name} · ${engineText(member)}`, member.role].filter(Boolean).join('\n')
  const content = (
    <>
      <span className="squad-org-face">{member.profileId ? <ProfileAvatar profile={{ id: member.profileId, agent: member.agent }} /> : <AgentIcon agent={member.agent} />}</span>
      <span className="squad-org-name">{member.name || t('Squads.untitled')}</span>
      <span className="squad-tag" data-kind={lead ? 'leader' : member.capability}>{capabilityText(member, !!lead)}</span>
      {flagged && <span className="squad-tag" data-kind="error">{t('Squads.readOnlyUnsupportedTag')}</span>}
    </>
  )
  return (
    <span className="squad-org-slot">
      {onSelect
        ? <button type="button" title={title} className="squad-org-seat squad-chart-seat" data-lead={lead || undefined} data-selected={selected || undefined} data-flagged={flagged || undefined} aria-pressed={selected} onClick={onSelect}>{content}</button>
        : <span title={title} className="squad-org-seat squad-chart-seat" data-lead={lead || undefined} data-flagged={flagged || undefined}>{content}</span>}
    </span>
  )
}

function SquadEditor({ squad, seed, onDone }: { squad: Squad | null; seed?: SquadFields; onDone: (saved: boolean) => void }) {
  const installed = useInstalledAgents()
  const defaultProvider = (agent: AgentKind) => usePreferences.getState().defaultProviders[agent] ?? null
  const profiles = useCore((state) => state.agentProfiles)
  const baseline = squad ?? seed
  const [name, setName] = useState(baseline?.name ?? '')
  const [description, setDescription] = useState(baseline?.description ?? '')
  const [instructions, setInstructions] = useState(baseline?.instructions ?? '')
  const [members, setMembers] = useState<SquadMember[]>(() => squad?.members ?? seed?.members.map((member) => SquadMember.parse(member)) ?? defaultSquadMembers(installed, defaultProvider, {
    leader: t('SquadWorkPanel.leader'), leaderRole: t('Squads.breakDownWorkCoordinateDevelopmentAndReviewSummarize'),
    developer: t('Squads.development'), developerRole: t('Squads.implementFeaturesAndRunRelevantChecksAndTests'),
    reviewer: t('ConversationChat.review'), reviewerRole: t('Squads.reviewCorrectnessEdgeCasesAndCodeQualityReport')
  }))
  const [leaderId, setLeaderId] = useState(baseline?.leaderId ?? members[0]!.id)
  const form = useRef<HTMLFormElement>(null)
  const saving = useRef(false)
  // The seat being edited below the chart.
  const [opened, setOpened] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const leader = members.find((member) => member.id === leaderId) ?? null
  const others = members.filter((member) => member.id !== leaderId)
  const byInstruction = useReadsByInstruction()
  const seatIssues = squadSeatIssues({ members: resolveSquadRoster({ members, leaderId }, profiles), leaderId }, byInstruction)
  const readOnlyIssue = seatIssues[0] ?? null
  const change = (next: SquadMember) => setMembers(members.map((each) => each.id === next.id ? next : each))
  const editor = (member: SquadMember) => (
    <MemberEditor key={member.id} member={member} leader={member.id === leaderId} agents={installed} members={members} disabled={busy} onChange={change}
      onLead={() => setLeaderId(member.id)}
      onRemove={() => { setMembers(members.filter((each) => each.id !== member.id)); setOpened(null) }} />
  )
  const add = () => {
    const member = defaultAddedMember(installed, defaultProvider, t('Squads.member', { value1: members.length }))
    setMembers([...members, member])
    setOpened(member.id)
  }
  // A team that exists saves itself a moment after each change, so there is no button to miss; a new
  // one is created on purpose.
  const autosave = squad !== null
  const [status, setStatus] = useState<{ state: 'saved' | 'saving' } | { state: 'error'; message: string }>({ state: 'saved' })
  const latest = useRef({ name, description, instructions, members, leaderId })
  latest.current = { name, description, instructions, members, leaderId }
  const lastSaved = useRef(JSON.stringify(latest.current))
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const changed = () => JSON.stringify(latest.current) !== lastSaved.current
  const persist = async (): Promise<boolean> => {
    if (!squad || !changed()) return true
    if (saving.current) return false
    const next = latest.current
    const issue = squadSeatIssues({ members: resolveSquadRoster(next, profiles), leaderId: next.leaderId }, byInstruction)[0]
    if (issue) { setStatus({ state: 'error', message: squadReadOnlyIssueText(issue) }); return false }
    const parsed = SquadFields.safeParse(next)
    if (!parsed.success) {
      setStatus({ state: 'error', message: problemText(parsed.error.issues[0]) })
      return false
    }
    saving.current = true
    setStatus({ state: 'saving' })
    const failure: { message: string | null } = { message: null }
    const saved = await saveSquad(parsed.data, squad.id, () => false, (message) => { failure.message = message })
    saving.current = false
    if (!saved) { setStatus({ state: 'error', message: failure.message ?? t('Squads.checkSquadConfiguration') }); return false }
    lastSaved.current = JSON.stringify(next)
    if (changed()) return persistRef.current()
    setStatus({ state: 'saved' })
    return true
  }
  const persistRef = useRef(persist)
  persistRef.current = persist
  useEffect(() => {
    if (!autosave || !changed()) return
    setStatus({ state: 'saving' })
    clearTimeout(timer.current)
    timer.current = setTimeout(() => void persistRef.current(), 600)
  }, [name, description, instructions, members, leaderId])
  // Leaving the page keeps what was typed last.
  useEffect(() => () => { clearTimeout(timer.current); void persistRef.current() }, [])
  const save = async () => {
    if (saving.current) return
    if (readOnlyIssue) {
      setOpened(readOnlyIssue.memberId)
      showSaveError(squadReadOnlyIssueText(readOnlyIssue))
      return
    }
    const parsed = SquadFields.safeParse({ name, description, instructions, members, leaderId })
    if (!parsed.success) {
      showSaveError(problemText(parsed.error.issues[0]))
      return
    }
    saving.current = true
    setBusy(true)
    const saved = await saveSquad(parsed.data, squad?.id, () => form.current !== null, (message) => {
      if (form.current) showSaveError(message)
    })
    saving.current = false
    if (!form.current) return
    setBusy(false)
    if (saved) onDone(true)
  }
  return (
    <form ref={form} className="squad-page-body squad-editor-form" onSubmit={(event) => { event.preventDefault(); void (autosave ? persistRef.current() : save()) }}>
      {autosave && (
        <p className="squad-save-status" role="status" data-error={status.state === 'error' || undefined}>
          {status.state === 'error' ? t('Squads.notSaved', { message: status.message }) : status.state === 'saving' ? t('SourceSettingsSection.saving') : t('Squads.autosaved')}
        </p>
      )}
      <fieldset className="squad-fields" disabled={busy}>
        {!baseline && <p className="squad-block-hint muted">{t('Squads.createWithAgentHint')}<button type="button" className="link-button" onClick={() => openConversationDraft()}>{t('AgentsPageHeader.openNewConversation')}</button></p>}
        <div className="squad-fields-row">
        <label className="squad-field squad-field-name">{tr('Squads.squadName', { value1: <input className="input" autoFocus={!squad} value={name} maxLength={200} required placeholder={t('Squads.forExampleWebsiteTeam')} onChange={(event) => setName(event.target.value)} /> })}</label>
        <label className="squad-field squad-field-description">{tr('Squads.shortDescription', { value1: <input className="input" value={description} maxLength={2000} placeholder={t('Squads.whatThisSquadDoesShownInTheSquad')} onChange={(event) => setDescription(event.target.value)} /> })}</label>
        </div>
      </fieldset>
      <section className="squad-block" aria-label={t('Squads.teamMembers')}>
        <h3>{t('Squads.teamMembers')} <span className="muted">{others.length}</span></h3>
        <p className="muted squad-block-hint">{LEADER_DUTY()} {t('Squads.developmentAndTestingRunSequentiallyReadOnlyAnalysis')}</p>
        <div className="squad-org squad-chart">
          {leader && <ChartSeat member={leader} lead selected={opened === leader.id} flagged={seatIssues.some((issue) => issue.memberId === leader.id)} onSelect={() => setOpened(opened === leader.id ? null : leader.id)} />}
          <span className="squad-org-stem" aria-hidden="true" />
          <div className="squad-org-row">
            {others.map((member) => <ChartSeat key={member.id} member={member} selected={opened === member.id} flagged={seatIssues.some((issue) => issue.memberId === member.id)} onSelect={() => setOpened(opened === member.id ? null : member.id)} />)}
            {members.length < MAX_SQUAD_MEMBERS && (
              <span className="squad-org-slot">
                <button type="button" className="squad-org-seat squad-chart-add" disabled={busy} onClick={add}>
                  <span className="squad-org-face"><PlusIcon /></span>
                  <span className="squad-org-name">{t('Squads.addMember')}</span>
                </button>
              </span>
            )}
          </div>
        </div>
        {members.length >= MAX_SQUAD_MEMBERS && <p className="muted squad-block-hint">{t('Squads.upToMembersIncludingTheLeader', { MAX_MEMBERS: MAX_SQUAD_MEMBERS })}</p>}
        {(() => { const picked = members.find((member) => member.id === opened); return picked ? editor(picked) : <p className="muted squad-block-hint squad-seat-empty">{t('Squads.pickSeatToEdit')}</p> })()}
      </section>
      <section className="squad-block" aria-label={t('Squads.instructionsForTheLeader')}>
        <label className="squad-field"><span><b>{t('Squads.instructionsForTheLeader')}</b> <span className="muted">{t('Squads.optional')}</span></span>
          <textarea className="input" value={instructions} maxLength={10000} rows={3} disabled={busy} placeholder={t('Squads.assignmentRulesCollaborationAndAcceptanceCriteriaReadBy')} onChange={(event) => setInstructions(event.target.value)} />
        </label>
      </section>
      {readOnlyIssue && <p className="modal-error" role="alert">{squadReadOnlyIssueText(readOnlyIssue)}</p>}
      {!autosave && (
        <footer className="squad-editor-footer">
          <button type="button" className="button ghost" disabled={busy} onClick={() => onDone(false)}>{t('ChatCommandSettings.cancel')}</button>
          <button className="button primary" type="submit" disabled={busy || Boolean(readOnlyIssue)}>{busy ? t('SourceSettingsSection.saving') : t('Squads.createSquad')}</button>
        </footer>
      )}
    </form>
  )
}

function SquadPage({ squad, onCopy }: { squad: Squad; onCopy: () => void }) {
  const [editing, setEditing] = useState(false)
  return (
    <>
      <PageHeader title={editing ? t('Squads.edit_1926', { value1: squad.name }) : squad.name} description={editing ? null : squad.description || null} back={editing ? { label: t('Squads.backToSquad', { name: squad.name }), onClick: () => setEditing(false) } : true}
        actions={editing ? null : <OverviewActions squad={squad} onCopy={onCopy} onEdit={() => setEditing(true)} />} />
      {editing ? <SquadEditor squad={squad} onDone={() => setEditing(false)} /> : <SquadOverview squad={squad} />}
    </>
  )
}

function PageHeader({ title, description, back, actions = null }: { title: string; description: string | null; back: boolean | { label: string; onClick(): void }; actions?: ReactNode }) {
  return <AgentsPageHeader title={title} description={description} back={!back ? undefined : back === true ? { label: t('Squads.backToSquadList'), onClick: () => selectSquad(null) } : back} actions={actions} />
}

export function SquadsView() {
  const selected = useCore((state) => state.selectedSquadId)
  const draft = useCore((state) => state.squadDraft)
  const squads = useCore((state) => state.squads)
  const squad = selected ? squads[selected] ?? null : null
  const [copy, setCopy] = useState<{ sourceId: string; fields: SquadFields } | null>(null)
  const cancelCopy = () => setCopy(null)
  return (
    <section className="worktrees-page agents-page squads-page" aria-label={t('Squads.developmentSquads')}>
      {copy && squad?.id === copy.sourceId ? (
        <>
          <AgentsPageHeader title={t('Squads.newDevelopmentSquad')} back={{ label: t('ChatCommandSettings.cancel'), onClick: cancelCopy }} />
          <SquadEditor key="copy" squad={null} seed={copy.fields} onDone={cancelCopy} />
        </>
      ) : draft ? (
        <>
          <PageHeader title={t('Squads.newDevelopmentSquad')} description={t('Squads.preFilledWithLeaderDeveloperAndReviewerChange')} back />
          <SquadEditor key="new" squad={null} onDone={(saved) => { if (!saved) selectSquad(null) }} />
        </>
      ) : squad ? (
        <SquadPage key={squad.id} squad={squad} onCopy={() => setCopy({ sourceId: squad.id, fields: squadCopySeed(squad, Object.values(squads)) })} />
      ) : (
        <>
          <PageHeader title={t('Squads.developmentSquads')} description={t('Squads.aReadOnlyLeaderCoordinatesMembersBreaksDown')} back={false}
            actions={<button type="button" className="button primary" onClick={() => selectSquad(null, true)}>{tr('Squads.newSquad_1931', { value1: <PlusIcon /> })}</button>} />
          <SquadList />
        </>
      )}
    </section>
  )
}
