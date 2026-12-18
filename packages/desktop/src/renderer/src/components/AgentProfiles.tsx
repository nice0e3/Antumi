import { useEffect, useId, useState } from 'react'
import { create } from 'zustand'
import type { AgentProfileFields, AgentProfile, AgentProfileDeletionBlocker, AgentProfileDraft } from '@antumi/protocol'
import { agentProfileTemplateSeed, type AgentProfileTemplate } from '../agent-profile-templates'
import { perform, selectSquad, useAgentGroupsSupported, useCore, useDiscussionPresetsSupported } from '../core-store'
import { askConfirm } from '../confirm-dialog'
import { agentProfileCopySeed } from '../configuration-copy'
import { PROFILE_DRAFTED_KEY, PROFILE_IMPORT_DRAFT_KEY, profileCopyDraftKey, saveProfileDraft } from '../agent-profile-drafts'
import { agentProfileDraftSeed } from '../agent-profile-drafting'
import { downloadAgentProfileMarkdown, type AgentProfileMarkdownWarning } from '../agent-profile-markdown'
import { useInstalledAgents } from '../installed-agents'
import { agentLabel } from '../labels'
import { t } from '../i18n'
import { agentAvatarMotion } from '../avatar-motion'
import { useJustFinished } from '../chat-motion'
import { usePinnedAgentStatus } from '../pinned-agent-status'
import { AgentAvatar } from './AgentAvatar'
import { AgentIcon, ArchiveIcon, ChannelPlatformIcon, ChatIcon, CheckIcon, ChevronDownIcon, CommentAddIcon, CopyIcon, DocumentIcon, DownloadIcon, FolderIcon, MoreIcon, PencilIcon, PinIcon, PlusIcon, RevertIcon, TrashIcon } from './icons'
import { AgentsPageHeader } from './AgentsPageHeader'
import { DiscussionPresetsView } from './DiscussionPresets'
import { SquadsView } from './Squads'
import { Segmented } from './SettingsControls'
import { AgentProfileTemplatesDialog } from './AgentProfileTemplates'
import { AgentProfileMarkdownDialog, type ImportedAgentMarkdown } from './AgentProfileMarkdownDialog'
import type { BatchImportResult } from './AgentMarkdownBatch'
import { runLimited } from '../agent-markdown-batch'
import { channelStateText } from './AgentChannels'
import { useChannels } from '../channels'
import { agentMode, channelPlatform, coordinates, forChannels, allowsChannels } from '@antumi/protocol'
import { usePreferences } from '../preferences'
import { newAgentConversation, pinAgent } from '../pinned-agents'
import { openAgentHome, useAgentHomeSupported } from '../agent-home'
import { AgentProfileEditor, type ProfileEditorSection } from './AgentProfileEditor'
import { ListSearch } from './ListSearch'
import { narrowList, searchNeedle } from '../list-search'
import { ALL_GROUPS, UNGROUPED, currentGroupFilter, groupOf, inGroupFilter, type GroupFilter } from '../agent-groups'
import { AgentGroupBar, MoveToGroupMenu, menuBelow } from './AgentGroups'
import { ContextMenu, MenuItem, type MenuPoint } from './ContextMenu'
import './agent-profiles.css'

// section: the one the editor opens on, where something led here about it (an agent's memory).
// groupFilter: the group the list shows, kept while the user goes to other tabs and back.
// newGroupId: the group a profile being created goes in: the one shown, or the copied one's.
// describing: what the user wrote to have a new agent drafted, kept while they change the starting
// point. drafted: the words the form's draft came from.
type ImportedOrigin = { sourceName: string | null; warnings: readonly AgentProfileMarkdownWarning[] }
const useProfileEditor = create<{ editorKey: string; view: 'list' | 'editor'; templatesOpen: boolean; importOpen: boolean; profile: AgentProfile | null; seed: AgentProfileFields | null; template: AgentProfileTemplate | null; copyFrom: string | null; imported: ImportedOrigin | null; drafted: string | null; describing: string; section?: ProfileEditorSection; groupFilter: GroupFilter; newGroupId: string | null }>(() => ({ editorKey: crypto.randomUUID(), view: 'list', templatesOpen: false, importOpen: false, profile: null, seed: null, template: null, copyFrom: null, imported: null, drafted: null, describing: '', groupFilter: ALL_GROUPS, newGroupId: null }))
export function openAgentProfile(id: string, section?: ProfileEditorSection): void {
  const profile = useCore.getState().agentProfiles[id]
  if (!profile) return
  selectSquad(null)
  useCore.setState({ agentProfilesTab: 'profiles' })
  useProfileEditor.setState({ editorKey: crypto.randomUUID(), view: 'editor', templatesOpen: false, importOpen: false, profile, seed: null, template: null, copyFrom: null, imported: null, drafted: null, section })
}
export function editAgentProfile(seed: AgentProfileFields): void {
  selectSquad(null)
  useCore.setState({ agentProfilesTab: 'profiles' })
  useProfileEditor.setState({ editorKey: crypto.randomUUID(), view: 'editor', templatesOpen: false, importOpen: false, profile: null, seed, template: null, copyFrom: null, imported: null, drafted: null, section: undefined, newGroupId: null })
}
// As the page's own 新建智能体, from elsewhere: the agents page, with its templates to start from.
export function createAgentProfile(): void {
  selectSquad(null)
  useCore.setState({ agentProfilesTab: 'profiles' })
  useProfileEditor.setState({ templatesOpen: true, importOpen: false })
}
export function AgentsView() {
  const supported = useCore((state) => state.rpc?.features.includes('agent-profiles') ?? false)
  const squadsSupported = useCore((state) => state.rpc?.features.includes('squads') ?? false)
  const presetsSupported = useDiscussionPresetsSupported()
  const tab = useCore((state) => state.agentProfilesTab)
  const [presetSaving, setPresetSaving] = useState(false)
  if (!supported && !presetsSupported) return <SquadsView />
  const activeTab =
    tab === 'squads' && squadsSupported ? 'squads'
    : tab === 'discussions' && presetsSupported ? 'discussions'
    : supported ? 'profiles'
    : squadsSupported ? 'squads'
    : 'discussions'
  return <section className="agents-hub">
    <nav className="agents-tabs" aria-label={t('AgentProfiles.title')}>
      <div className="agents-tabs-inner">
        {supported && <button type="button" className="button ghost" aria-pressed={activeTab === 'profiles'} disabled={presetSaving} onClick={() => useCore.setState({ agentProfilesTab: 'profiles' })}>{t('AgentProfiles.roles')}</button>}
        {squadsSupported && <button type="button" className="button ghost" aria-pressed={activeTab === 'squads'} disabled={presetSaving} onClick={() => useCore.setState({ agentProfilesTab: 'squads' })}>{t('Squads.developmentSquads')}</button>}
        {presetsSupported && <button type="button" className="button ghost" aria-pressed={activeTab === 'discussions'} disabled={presetSaving} onClick={() => useCore.setState({ agentProfilesTab: 'discussions' })}>{t('AgentProfiles.discussions')}</button>}
      </div>
    </nav>
    {activeTab === 'squads' ? <SquadsView /> : activeTab === 'discussions' ? <DiscussionPresetsView editorBusy={presetSaving} onBusyChange={setPresetSaving} /> : <ProfilesView />}
  </section>
}

// A card's face moves with how all the agent has going stands, as its pinned row rings it.
function AgentCardFace({ profile }: { profile: AgentProfile }) {
  const { state } = usePinnedAgentStatus(profile)
  const finished = useJustFinished(state === 'running') && state === 'idle'
  return <span className="agent-badge-photo" data-avatar-motion={agentAvatarMotion(state, finished)}><AgentAvatar id={profile.id} /></span>
}

async function showDeletionBlockers(blockers: AgentProfileDeletionBlocker[]): Promise<void> {
  const lines = blockers.map(({ kind, name }) => `• ${t(`AgentProfiles.deleteBlocker.${kind}`)} · ${name}`)
  await askConfirm({
    title: t('AgentProfiles.deleteBlocked'),
    message: [t('AgentProfiles.deleteBlockedDescription'), '', ...lines].join('\n'),
    confirm: t('AgentProfiles.deleteBlockedClose'),
    cancel: false
  })
}

function ProfilesView() {
  const installed = useInstalledAgents()
  const profiles = useCore((state) => state.agentProfiles)
  const squads = useCore((state) => state.squads)
  const pinned = usePreferences((state) => state.pinnedAgentIds)
  const channels = useChannels()
  const homes = useAgentHomeSupported()
  const canDelete = useCore((state) => state.rpc?.features.includes('agent-profile-deletion') ?? false)
  const canDeleteActive = useCore((state) => state.rpc?.features.includes('agent-profile-active-deletion') ?? false)
  const [tab, setTab] = useState<'active' | 'archived'>('active')
  const tabsId = useId()
  const { view, templatesOpen, importOpen, profile, seed, template, editorKey, copyFrom, imported, drafted, describing, section, groupFilter, newGroupId } = useProfileEditor()
  const defaultProviders = usePreferences((state) => state.defaultProviders)
  const editing = view === 'editor'
  const all = Object.values(profiles).sort((a, b) => b.updatedAt - a.updatedAt)
  const archived = all.filter((item) => item.archivedAt !== null)
  const [query, setQuery] = useState('')
  const groupsSupported = useAgentGroupsSupported()
  const groups = useCore((state) => state.agentGroups)
  const filter = groupsSupported ? currentGroupFilter(groupFilter, groups) : ALL_GROUPS
  const inTab = narrowList(all, tab, '')
  const shown = narrowList(all, tab, query).filter((item) => inGroupFilter(item, filter, groups))
  const searching = searchNeedle(query) !== ''
  const emptyText = searching ? t('AgentProfiles.noSearchMatches', { query: query.trim() }) : filter !== ALL_GROUPS && inTab.length > 0 ? t('AgentGroups.empty') : tab === 'archived' ? t('AgentProfiles.noArchived') : t('AgentTemplates.emptyHint')
  const [busy, setBusy] = useState(false)
  // Choosing several agents to move at once; a click on a card then picks it rather than opening it.
  const [selecting, setSelecting] = useState(false)
  const [chosen, setChosen] = useState<string[]>([])
  const picked = chosen.filter((id) => shown.some((item) => item.id === id))
  const [moving, setMoving] = useState<{ at: MenuPoint; trigger: HTMLElement; ids: string[]; current?: string | null; batch: boolean } | null>(null)
  // A card's ⋯ menu: what a card does less often, so its row of buttons stays one row.
  const [cardMenu, setCardMenu] = useState<{ at: MenuPoint; trigger: HTMLElement; item: AgentProfile } | null>(null)
  const stopSelecting = () => { setSelecting(false); setChosen([]) }
  // What a batch import did, said for a few seconds above the list.
  const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 8000)
    return () => clearTimeout(timer)
  }, [notice])
  const toggle = (id: string) => setChosen((current) => current.includes(id) ? current.filter((each) => each !== id) : [...current, id])
  const setFilter = (next: GroupFilter) => { useProfileEditor.setState({ groupFilter: next }); setChosen([]) }
  const shownGroup = filter !== ALL_GROUPS && filter !== UNGROUPED ? filter : null
  const create = () => useProfileEditor.setState({ templatesOpen: true, importOpen: false, newGroupId: shownGroup })
  const openImport = () => useProfileEditor.setState({ templatesOpen: false, importOpen: true, newGroupId: shownGroup })
  const blank = () => useProfileEditor.setState({ editorKey: crypto.randomUUID(), view: 'editor', templatesOpen: false, importOpen: false, profile: null, seed: null, template: null, copyFrom: null, imported: null, drafted: null, section: undefined })
  const pick = (template: AgentProfileTemplate) => useProfileEditor.setState({ editorKey: crypto.randomUUID(), view: 'editor', templatesOpen: false, importOpen: false, profile: null, seed: agentProfileTemplateSeed(template, installed), template, copyFrom: null, imported: null, drafted: null, section: undefined })
  // A new draft starts from what it says, not from edits left over from an earlier one.
  const applyDraft = (draft: AgentProfileDraft, description: string) => {
    saveProfileDraft(PROFILE_DRAFTED_KEY, null)
    useProfileEditor.setState({
      editorKey: crypto.randomUUID(), view: 'editor', templatesOpen: false, importOpen: false, profile: null,
      seed: agentProfileDraftSeed(draft, defaultProviders[draft.agent] ?? null), template: null, copyFrom: null, imported: null, drafted: description, section: undefined
    })
  }
  const applyImport = (result: ImportedAgentMarkdown) => {
    saveProfileDraft(PROFILE_IMPORT_DRAFT_KEY, null)
    useProfileEditor.setState({
      editorKey: crypto.randomUUID(), view: 'editor', templatesOpen: false, importOpen: false, profile: null,
      seed: result.fields, template: null, copyFrom: null, drafted: null,
      imported: { sourceName: result.sourceName, warnings: result.warnings }, section: undefined
    })
  }
  const edit = (profile: AgentProfile) => useProfileEditor.setState({ editorKey: crypto.randomUUID(), view: 'editor', templatesOpen: false, importOpen: false, profile, seed: null, template: null, copyFrom: null, imported: null, drafted: null, section: undefined })
  const copy = (source: AgentProfile) => useProfileEditor.setState({
    editorKey: crypto.randomUUID(), view: 'editor', templatesOpen: false, importOpen: false, profile: null,
    seed: agentProfileCopySeed(source, all), template: null, copyFrom: source.id, imported: null, drafted: null, section: undefined, newGroupId: source.groupId ?? null
  })
  const leave = () => {
    if (copyFrom) {
      saveProfileDraft(profileCopyDraftKey(copyFrom), null)
      setTab(profiles[copyFrom]?.archivedAt != null ? 'archived' : 'active')
    }
    if (imported) saveProfileDraft(PROFILE_IMPORT_DRAFT_KEY, null)
    if (drafted) saveProfileDraft(PROFILE_DRAFTED_KEY, null)
    useProfileEditor.setState({ view: 'list', templatesOpen: false, importOpen: false, copyFrom: null, imported: null, drafted: null })
  }
  // Back to the starting points, with what was written to draft from still in its box.
  const restart = () => { leave(); useProfileEditor.setState({ templatesOpen: true }) }
  const showSaved = (saved: AgentProfile) => {
    const current = useProfileEditor.getState()
    if (current.view !== 'editor' || current.editorKey !== editorKey) return
    if (!current.profile) setQuery('')
    setTab('active')
    useProfileEditor.setState({ profile: saved, seed: null, template: null, copyFrom: null, imported: null, drafted: null, ...(current.drafted ? { describing: '' } : {}) })
  }
  const batchImported = ({ count, groupId }: BatchImportResult) => {
    setTab('active')
    setQuery('')
    useProfileEditor.setState({ importOpen: false, ...(groupId ? { groupFilter: groupId } : {}) })
    setChosen([])
    setNotice(t('AgentMarkdown.batchImported', { count }))
  }
  const routines = useCore((state) => state.routines)
  // One question for the lot; core pauses the routines of each, as it does for one.
  const archiveChosen = async () => {
    const ids = picked
    if (ids.length === 0 || !await askConfirm({ message: t('AgentProfiles.archiveSelectedQuestion', { count: ids.length }), confirm: t('AgentProfiles.archive') })) return
    setBusy(true)
    await runLimited(ids, 3, async (id) => {
      const saved = await perform((rpc) => rpc.call('agentProfiles.archive', { id, archived: true }))
      if (saved) useCore.setState((state) => ({ agentProfiles: { ...state.agentProfiles, [saved.id]: saved } }))
    })
    setBusy(false)
    stopSelecting()
  }
  const archive = async (item: AgentProfile) => {
    // Core pauses the routines that run it; restoring it leaves them paused, for the user to start.
    const running = item.archivedAt === null ? routines.filter((routine) => routine.enabled && routine.target.kind === 'profile' && routine.target.profileId === item.id).length : 0
    if (running > 0 && !await askConfirm({ message: t('AgentProfiles.archiveWithRoutines', { name: item.name, count: running }), confirm: t('AgentProfiles.archive') })) return
    setBusy(true)
    const saved = await perform((rpc) => rpc.call('agentProfiles.archive', { id: item.id, archived: item.archivedAt === null }))
    if (saved) useCore.setState((state) => ({ agentProfiles: { ...state.agentProfiles, [saved.id]: saved } }))
    setBusy(false)
  }
  const deleteProfile = async (item: AgentProfile) => {
    setBusy(true)
    try {
      const blockers = await perform((rpc) => rpc.call('agentProfiles.deleteCheck', { id: item.id }))
      if (!blockers) return
      if (blockers.length) return await showDeletionBlockers(blockers)
      if (!await askConfirm({
        title: t('AgentProfiles.deleteQuestion', { name: item.name }),
        message: t('AgentProfiles.deleteDescription'),
        confirm: t('AgentProfiles.delete'),
        danger: true
      })) return
      const remaining = await perform((rpc) => rpc.call('agentProfiles.delete', { id: item.id }))
      if (remaining?.length) await showDeletionBlockers(remaining)
    } finally {
      setBusy(false)
    }
  }
  // The card that starts a new agent, there even before the first one.
  const newCard = tab === 'active' && !searching && !selecting
  return <section className="worktrees-page agents-page agent-profiles-page" data-editing={editing || undefined} aria-label={t('AgentProfiles.roles')}>
    <AgentsPageHeader title={editing ? t(profile ? 'AgentProfiles.configure' : 'AgentProfiles.create') : t('AgentProfiles.roles')}
      description={editing && !profile ? t('AgentProfiles.createSubtitle') : undefined}
      back={!editing ? undefined : profile || copyFrom ? { label: t('AgentProfiles.back'), onClick: leave } : { label: t('AgentProfiles.restart'), labelled: true, onClick: restart }}
      actions={view === 'list' && <div className="agent-profiles-actions"><button type="button" className="button" onClick={openImport}><DocumentIcon />{t('AgentMarkdown.importButton')}</button><button type="button" className="button primary" onClick={create}><PlusIcon />{t('AgentProfiles.create')}</button></div>} />
    {editing ? <AgentProfileEditor key={editorKey} profile={profile} seed={seed} template={template} copyFrom={copyFrom} imported={imported} drafted={drafted} groupId={newGroupId} draftKey={imported ? PROFILE_IMPORT_DRAFT_KEY : drafted ? PROFILE_DRAFTED_KEY : undefined} initialSection={section} onCancel={leave} onSaved={showSaved} /> : <section className="agent-profiles-section" aria-label={t('AgentProfiles.roles')}>
      <div className="squads-tabs">
        <span id={tabsId} className="visually-hidden">{t('RoutinesSection.show')}</span>
        <Segmented labelId={tabsId} value={tab} options={[{ value: 'active', label: t('Squads.inUse', { value1: all.length - archived.length }) }, { value: 'archived', label: t('Squads.archived', { value1: archived.length }) }]} onChange={setTab} />
      </div>
      {notice && <p className="muted" role="status">{notice}</p>}
      <ListSearch label={t('AgentProfiles.search')} hint={t('ListSearch.byNameOrDescription')} value={query} onChange={setQuery} />
      {groupsSupported && <AgentGroupBar items={inTab} everything={all} filter={filter} onFilter={setFilter} end={selecting
        ? <div className="agent-selection-bar" role="toolbar" aria-label={t('AgentGroups.select')}>
          <span className="muted" role="status">{t('AgentGroups.selectedCount', { count: picked.length })}</span>
          <button type="button" className="button ghost" disabled={shown.length === 0} onClick={() => setChosen(picked.length === shown.length ? [] : shown.map((item) => item.id))}>{t('AgentGroups.selectAll')}</button>
          <button type="button" className="button" aria-haspopup="menu" disabled={picked.length === 0} onClick={(event) => { const trigger = event.currentTarget; setMoving({ at: menuBelow(trigger), trigger, ids: picked, batch: true }) }}><FolderIcon />{t('AgentGroups.moveTo')}<ChevronDownIcon /></button>
          {tab === 'active' && <button type="button" className="button" disabled={picked.length === 0 || busy} onClick={() => void archiveChosen()}><ArchiveIcon />{t('AgentProfiles.archive')}</button>}
          <button type="button" className="button primary" onClick={stopSelecting}>{t('AgentGroups.done')}</button>
        </div>
        : shown.length > 0 && <button type="button" className="button ghost agent-select-button" onClick={() => setSelecting(true)}>{t('AgentGroups.select')}</button>} />}
      {shown.length === 0 && <p className={!searching && tab === 'active' && filter === ALL_GROUPS ? 'agent-templates-empty muted' : 'worktrees-empty muted'}>{emptyText}</p>}
      {(shown.length > 0 || newCard) && <ul className="squad-cards agent-profile-list" data-selecting={selecting || undefined}>{shown.map((item) => <li key={item.id}>
        <article className="squad-card agent-profile-card" data-archived={item.archivedAt !== null || undefined} data-selected={(selecting && picked.includes(item.id)) || undefined}>
          <button type="button" className="agent-profile-card-main" aria-pressed={selecting ? picked.includes(item.id) : undefined} onClick={() => selecting ? toggle(item.id) : edit(item)}>
            <span className="squad-card-top">{selecting && <span className="agent-profile-select" aria-hidden="true"><CheckIcon /></span>}<AgentCardFace profile={item} /><span className="squad-card-name">{item.name}</span></span>
            <span className="squad-card-description" data-empty={!item.description || undefined}>{item.description || t('Squads.noDescription')}</span>
            <span className="squad-card-members">{item.archivedAt !== null && <span className="squad-card-member">{t('ConversationList.archived')}</span>}{filter === ALL_GROUPS && groupOf(item, groups) && <span className="squad-card-member agent-profile-group"><FolderIcon />{groups.find((group) => group.id === item.groupId)?.name}</span>}{!forChannels(item) && <span className="squad-card-member">{t(item.capability === 'readOnly' ? 'Squads.readOnlyAnalysis' : 'Squads.developmentTesting')}</span>}
              {!forChannels(item) && agentMode(item) === 'bypass' && <span className="squad-card-member agent-profile-allowed">{t('ChatPlan.allowEverything')}</span>}
              {coordinates(item) && <span className="squad-card-member">{t('AgentCoordinator.coordinates')}</span>}
              {allowsChannels(item) && !channels.some((channel) => channel.profileId === item.id) && <span className="squad-card-member">{t('AgentProfiles.audienceChannels')}</span>}
              {channels.filter((channel) => channel.profileId === item.id).map((channel) => <span key={channel.id} className="squad-card-member agent-profile-channel" title={t('AgentChannels.onPlatform', { platform: channelPlatform(channel.platform).label, state: channelStateText(channel) })}>
                <span className="agent-channel-dot" data-state={channel.enabled ? channel.state : 'off'} aria-hidden="true" /><ChannelPlatformIcon platform={channel.platform} />{channelPlatform(channel.platform).label}</span>)}</span>
            <span className="agent-profile-engine" title={[agentLabel(item.agent), item.model].filter(Boolean).join(' · ')}><AgentIcon agent={item.agent} /><span>{[agentLabel(item.agent), item.model].filter(Boolean).join(' · ')}</span></span>
          </button>
          {!selecting && <button type="button" className="tool-button agent-profile-more" aria-label={t('AgentProfiles.moreActions')} data-tooltip={t('AgentProfiles.moreActions')} aria-haspopup="menu" aria-expanded={cardMenu?.item.id === item.id}
            onClick={(event) => { const trigger = event.currentTarget; setCardMenu(cardMenu ? null : { at: { ...menuBelow(trigger), x: trigger.getBoundingClientRect().right }, trigger, item }) }}><MoreIcon /></button>}
          {!selecting && <footer className="agent-profile-card-actions">
            {item.archivedAt === null && !forChannels(item) && <>
              {homes && <button type="button" className="tool-button" aria-label={t('AgentHome.title')} data-tooltip={t('AgentHome.title')} onClick={() => void openAgentHome(item.id)}><ChatIcon /></button>}
              <button type="button" className="tool-button" aria-label={t('AgentProfiles.chat')} data-tooltip={t('AgentProfiles.chat')} onClick={() => newAgentConversation(item.id)}><CommentAddIcon /></button>
              <button type="button" className="tool-button" aria-label={t(pinned.includes(item.id) ? 'AgentProfiles.unpinFromSidebar' : 'AgentProfiles.pinToSidebar')} data-tooltip={t(pinned.includes(item.id) ? 'AgentProfiles.unpinFromSidebar' : 'AgentProfiles.pinToSidebar')} aria-pressed={pinned.includes(item.id)} onClick={() => pinAgent(item.id, !pinned.includes(item.id))}><PinIcon /></button>
            </>}
            <button type="button" className="tool-button" aria-label={t('AgentProfiles.edit')} data-tooltip={t('AgentProfiles.edit')} onClick={() => edit(item)}><PencilIcon /></button>
            <button type="button" className="tool-button" aria-label={t('CopyButton.copy')} data-tooltip={t('CopyButton.copy')} onClick={() => copy(item)}><CopyIcon /></button>
            {item.archivedAt !== null && <button type="button" className="tool-button" aria-label={t('AgentProfiles.restore')} data-tooltip={t('AgentProfiles.restore')} disabled={busy} onClick={() => void archive(item)}><RevertIcon /></button>}
          </footer>}
        </article>
      </li>)}
      {newCard && <li><button type="button" className="squad-card squad-card-new" onClick={create}><span className="squad-card-plus"><PlusIcon /></span>{t('AgentProfiles.create')}</button></li>}
      </ul>}
    </section>}
    {templatesOpen && <AgentProfileTemplatesDialog description={describing} onDescriptionChange={(text) => useProfileEditor.setState({ describing: text })} onDrafted={applyDraft} onPick={pick} onBlank={blank} onImportMarkdown={openImport} onClose={() => useProfileEditor.setState({ templatesOpen: false })} />}
    {cardMenu && <ContextMenu at={cardMenu.at} align="end" trigger={cardMenu.trigger} label={t('AgentProfiles.moreActions')} onClose={() => setCardMenu(null)}>
      {groupsSupported && <MenuItem label={t('AgentGroups.moveTo')} icon={<FolderIcon />} onSelect={() => { const { trigger, item } = cardMenu; setCardMenu(null); setMoving({ at: menuBelow(trigger), trigger, ids: [item.id], current: groupOf(item, groups), batch: false }) }} />}
      <MenuItem label={t('AgentMarkdown.exportButton')} icon={<DownloadIcon />} onSelect={() => { setCardMenu(null); downloadAgentProfileMarkdown(cardMenu.item) }} />
      {(cardMenu.item.archivedAt === null || canDelete) && <>
        <div className="menu-separator" role="separator" />
        {cardMenu.item.archivedAt === null && <MenuItem label={t('AgentProfiles.archive')} icon={<ArchiveIcon />} disabled={busy} onSelect={() => { setCardMenu(null); void archive(cardMenu.item) }} />}
        {canDelete && (cardMenu.item.archivedAt !== null || canDeleteActive) && <MenuItem label={t('AgentProfiles.delete')} icon={<TrashIcon />} danger disabled={busy} onSelect={() => { setCardMenu(null); void deleteProfile(cardMenu.item) }} />}
      </>}
    </ContextMenu>}
    {moving && <MoveToGroupMenu at={moving.at} trigger={moving.trigger} ids={moving.ids} current={moving.current} onClose={() => setMoving(null)} onMoved={moving.batch ? stopSelecting : undefined} />}
    {importOpen && <AgentProfileMarkdownDialog onImported={applyImport} onBatchImported={batchImported} onClose={() => useProfileEditor.setState({ importOpen: false })} />}
  </section>
}
