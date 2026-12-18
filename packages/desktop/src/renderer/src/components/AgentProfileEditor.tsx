import { SupportActions } from './ContactAuthor'
import { Fragment, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { agentDescriptor, agentMode, agentSupportsReadOnly, AgentProfileFields, DELEGATION_MODES, AGENT_KINDS, delegatesUnattended, forChannels, allowsChannels, unattendedPermission, savesMemoryDirectly, takesWork, rerolledAvatar, type AgentKind, type AgentProfile, type DelegationMode, type SkillRef, type SkillRepo } from '@antumi/protocol'
import { agentDefaultModelChoice, useAgentCatalogState } from '../agent-models'
import { agentProfileTemplateModel, startingAgent, type AgentProfileTemplate } from '../agent-profile-templates'
import { draftAskers, draftedText, redrafted, redraftOverwrites, requestAgentProfileDraft, type DraftFailure } from '../agent-profile-drafting'
import { dispatchesToNobody, runtimeSummary, withCapability } from '../agent-profile-form'
import { newAgentConversation } from '../pinned-agents'
import { composerDraft } from '../composer-drafts'
import { insertIntoComposer } from '../composer-insertions'
import { perform, useReadsByInstruction, useAgentAvatarSupported, useAgentCoordinatorSupported, useAgentMemorySupported, useAgentPermissionsSupported, useCodingRulesEnabled, useCore, useProfileDelegationModeSupported } from '../core-store'
import { coordinatesNow, newlyCoordinating } from '../agent-coordinator-fields'
import { useInstalledAgents } from '../installed-agents'
import { agentLabel, channelBlockerText } from '../labels'
import { t } from '../i18n'
import { usePreferences } from '../preferences'
import { useAgentProfileDraft } from '../agent-profile-drafts'
import { downloadAgentProfileMarkdown, type AgentProfileMarkdownWarning } from '../agent-profile-markdown'
import { askConfirm } from '../confirm-dialog'
import { channelAgentChoices, channelBlocker, newlyAllowed, openChannelRun, withMemory, withMode, withUnattendedDelegation } from '../agent-permission-fields'
import { MascotAvatar } from './AgentAvatar'
import { AgentIcon, BoardIcon, BookmarkIcon, ChatIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, ClockIcon, DownloadIcon, GroupChatIcon, PencilIcon, PersonIcon, RefreshIcon, ShieldCheckIcon, SlidersIcon, WarningIcon } from './icons'
import { Spinner } from './Spinner'
import { hasWork, useAgentWork, useAgentWorkSupported, workCounts } from '../agent-work'
import { agentPageSection, agentPageSections, type AgentPageSection } from '../agent-page-sections'
import { conversationState } from '../conversation-state'
import { AgentWork } from './AgentWork'
import { AgentRoutePicker } from './AgentRoutePicker'
import { ChatPicker } from './ChatPicker'
import { modeLabel, modeOptions } from './ChatOptionsBar'
import { AgentWechatAccess } from './AgentWechatAccess'
import { InfoTip } from './InfoTip'
import { Segmented, Toggle } from './SettingsControls'
import { GroupedChecklist } from './GroupedChecklist'
import type { ChecklistGroup } from '../grouped-checklist'
import { AgentChannels } from './AgentChannels'
import { useChannelOpenSupported, useChannels, useChannelsSupported } from '../channels'
import { AgentMemories } from './AgentMemories'
import { ProjectPicker } from './ProjectPicker'
import { agentHome, openAgentHome, resetAgentHome, useAgentHomeSupported } from '../agent-home'
import { useAgentMemories } from '../agent-memories'
import { useAgentPatrolSupported } from '../agent-patrol'
import { AgentPatrol } from './AgentPatrol'
import { AgentRoutines } from './AgentRoutines'
import { AgentHomeStatus } from './AgentHomeStatus'
import { AgentChannelThreads } from './AgentChannelThreads'
import { groupSections } from '../agent-groups'
import './agent-profile-editor.css'

// A skill as the checklist names it, and the skills of each repository as its groups.
const skillId = (ref: SkillRef) => `${ref.repo}/${ref.skill}`
function skillGroups(repos: readonly SkillRepo[]): ChecklistGroup[] {
  return repos.flatMap((repo) => {
    const items = repo.skills.filter((skill) => skill.problem === null).map((skill) => ({ id: skillId({ repo: repo.id, skill: skill.name }), label: skill.name, detail: skill.description }))
    return items.length > 0 ? [{ id: repo.id, label: repo.plugin?.name ?? repo.id, items }] : []
  })
}

// The skills picked, back from the checklist's names: one no longer installed keeps its reference.
function skillRefs(ids: readonly string[], repos: readonly SkillRepo[], current: readonly SkillRef[]): SkillRef[] {
  const known = new Map([...current, ...repos.flatMap((repo) => repo.skills.map((skill) => ({ repo: repo.id, skill: skill.name })))].map((ref) => [skillId(ref), ref]))
  return ids.flatMap((id) => known.get(id) ?? [])
}

// The modes a developing profile can be delegated in: those of its agent's that Antumi may pick for it.
const delegationModes = (agent: AgentKind): DelegationMode[] => DELEGATION_MODES.filter((mode) => mode in agentDescriptor(agent).modes)
const CALLER_MODE = 'caller'
// Allowing everything also needs a native bypass or an unattended mode Antumi can answer for.
const HELD_MODES: readonly DelegationMode[] = ['ask', 'acceptEdits', 'auto']
const heldModes = (agent: AgentKind): DelegationMode[] => HELD_MODES.filter((mode) => mode in agentDescriptor(agent).modes)
const HANDS = 'hands'
const COORDINATES = 'coordinates'

// How an agent open on chat platforms runs there, in words (openChannelRun): an agent held to no
// mode runs everything allowed, which a bare "in its permission mode" would hide.
function openChannelRunText(fields: Parameters<typeof openChannelRun>[0]): string {
  const run = openChannelRun(fields)
  return run.kind === 'reads' ? t('AgentPermissions.channelsRunReads')
    : run.kind === 'waits' ? t('AgentPermissions.channelsRunWaits', { mode: modeLabel(fields.agent, run.mode) })
    : t(run.modeSet ? 'AgentPermissions.channelsRunAllowed' : 'AgentPermissions.channelsRunUnset')
}

export type ProfileEditorSection = AgentPageSection

function markdownWarningText(warning: AgentProfileMarkdownWarning): string {
  if (warning.kind === 'truncated') {
    const field = warning.field === 'name' ? t('AgentProfiles.name')
      : warning.field === 'description' ? t('ProfileEditor.when')
      : warning.field === 'instructions' ? t('ProfileEditor.instructions')
      : warning.field === 'skills' ? t('AgentProfiles.skills')
      : 'MCP'
    return t('AgentMarkdown.warningTruncated', { field, limit: warning.limit })
  }
  if (warning.kind === 'unmatched-skills') return t('AgentMarkdown.warningUnmatchedSkills', { names: warning.names.join(', ') })
  return t('AgentMarkdown.warningUnmatchedMcp', { names: warning.names.join(', ') })
}

// A setting's name with a line under it saying what it is, and its control at the row's end.
function SettingRow({ id, label, hint, tip, fit, after, children }: { id: string; label: string; hint?: string | null; tip?: string | null; fit?: boolean; after?: ReactNode; children: ReactNode }) {
  return <div className="profile-editor-row">
    <div className="profile-editor-row-text"><span id={id} className="profile-editor-label">{label}{tip && <InfoTip text={tip} />}</span>{hint && <small>{hint}</small>}</div>
    <div className="profile-editor-row-control" data-fit={fit || undefined}>{children}</div>
    {after}
  </div>
}

// A list to pick from, folded into a row that says what is picked.
function ListRow({ label, hint, value, open, list, children }: { label: string; hint: string; value: string; open?: boolean; list?: RefObject<HTMLDetailsElement | null>; children: ReactNode }) {
  return <details ref={list} className="profile-editor-resource" open={open || undefined}>
    <summary><span className="profile-editor-row-text"><span className="profile-editor-label">{label}</span><small>{hint}</small></span><span className="profile-editor-resource-value">{value}<ChevronRightIcon /></span></summary>
    <div className="profile-editor-resource-body">{children}</div>
  </details>
}

// initialSection: the one to open on, for whatever leads here about one of them. groupId: the group
// a new profile goes in; the form has no group field, and saving an existing profile keeps its own.
// drafted: the user's words a new agent's draft came from (agentProfiles.draft).
export function AgentProfileEditor({ profile, seed, template, copyFrom, imported, drafted = null, draftKey, onCancel, initialSection, groupId = null, onSaved }: { profile: AgentProfile | null; seed: AgentProfileFields | null; template: AgentProfileTemplate | null; copyFrom?: string | null; imported?: { sourceName: string | null; warnings: readonly AgentProfileMarkdownWarning[] } | null; drafted?: string | null; draftKey?: string; onCancel?: () => void; initialSection?: ProfileEditorSection; groupId?: string | null; onSaved: (profile: AgentProfile) => void }) {
  const formId = useId()
  const installed = useInstalledAgents()
  const agentDefaultModels = useCore((s) => s.chatSettings?.agentDefaultModels)
  const draft = useAgentProfileDraft(profile, seed, template?.id, startingAgent(installed), copyFrom, draftKey)
  const { fields, setFields, replaceBaseline } = draft
  // Until its first save the page is only the form: what the other sections hold needs a saved agent,
  // so they are left out rather than shown as waiting for one.
  const creating = profile === null
  const [moreOpen, setMoreOpen] = useState(() => !creating || Boolean(imported || copyFrom))
  const [picked, setSection] = useState<ProfileEditorSection | null>(initialSection ?? null)
  const [saved, setSaved] = useState(false)
  const profiles = useCore((state) => state.agentProfiles)
  const squads = useCore((state) => state.squads)
  const groups = useCore((state) => state.agentGroups)
  const groupName = groups.find((group) => group.id === (profile ? profile.groupId : groupId))?.name ?? null
  const repos = useCore((state) => state.skillRepos)
  // Only once the library has loaded: before, every picked skill would read as gone.
  const skillsMissing = repos.length > 0 && !!fields.skills?.some((ref) => !repos.some((repo) => repo.id === ref.repo && repo.skills.some((skill) => skill.name === ref.skill && skill.problem === null)))
  const servers = useCore((state) => state.mcpServers)
  const provider = useCore((state) => state.modelProviders.find((item) => item.id === fields.modelProvider) ?? null)
  const hasProviders = agentDescriptor(fields.agent).capabilities.modelProviders.length > 0
  const modeSupported = useProfileDelegationModeSupported()
  const permissionsSupported = useAgentPermissionsSupported()
  const coordinatorSupported = useAgentCoordinatorSupported()
  const codingRulesEnabled = useCodingRulesEnabled()
  // Only a saved agent has a face to reroll, and only on a core that keeps it.
  const faces = useAgentAvatarSupported()
  const rerolls = faces && profile !== null
  // A new agent has no id to draw its face from yet: it gets a random one now, which the user may
  // reroll and which is saved with it, so the face seen here is the one it keeps.
  const [faceKey] = useState(() => crypto.randomUUID())
  const [newFace] = useState(() => rerolledAvatar(faceKey, undefined))
  const homes = useAgentHomeSupported()
  const patrols = useAgentPatrolSupported()
  // The agent as core has it now, which names its home conversation once one is open.
  const home = useCore((state) => { const current = profile ? state.agentProfiles[profile.id] : null; return current ? agentHome(current, state.conversations) : null })
  // Left out where the agent never had any, so a form opened and closed again is not a change.
  const setProjects = (paths: string[]) => {
    const { projectPaths: _none, ...rest } = fields
    setFields(paths.length > 0 || profile?.projectPaths ? { ...rest, projectPaths: paths } : rest)
  }
  const channels = useChannels()
  // A core that tells one that only reads to read takes any agent kind for it.
  const readsByInstruction = useReadsByInstruction()
  const readOnlyUnsupported = !readsByInstruction && !forChannels(fields) && fields.capability !== 'develop' && !agentSupportsReadOnly(fields.agent)
  const { catalog, refreshing, refreshFailed, refresh } = useAgentCatalogState(readOnlyUnsupported ? null : fields.agent, true, provider, fields.modelProvider)
  const quickPreference = usePreferences((state) => state.quickModels[fields.agent])
  const [modelPending, setModelPending] = useState(Boolean(template))
  // Only check imported model/effort while still targeting the imported engine/provider; if a
  // restored draft already switched engines, checking baseline against the new catalog would
  // wipe a valid model from the imported baseline.
  const [importedModelCheck, setImportedModelCheck] = useState(Boolean(
    imported && (seed?.model || seed?.effort)
    && fields.agent === seed?.agent
    && (fields.modelProvider ?? null) === (seed?.modelProvider ?? null)
  ))
  useEffect(() => {
    if (!template || !modelPending || catalog === undefined) return
    setFields((current) => ({ ...current, ...agentProfileTemplateModel(template, current.agent, catalog, provider?.smallModel ?? quickPreference, Boolean(provider)) }))
    setModelPending(false)
  }, [template, modelPending, catalog, provider, quickPreference])
  useEffect(() => {
    if (!importedModelCheck || readOnlyUnsupported || catalog === undefined) return
    setImportedModelCheck(false)
    if (!catalog?.models.length) return
    replaceBaseline((current) => {
      if (!current.model && !current.effort) return current
      const matched = current.model
        ? catalog.models.find((item) => item.id === current.model)
        : catalog.models.find((item) => item.isDefault) ?? catalog.models[0]
      if (!matched) return { ...current, model: null, effort: null }
      if (current.effort && !matched.efforts.includes(current.effort)) return { ...current, effort: null }
      return current
    })
  }, [importedModelCheck, readOnlyUnsupported, catalog, replaceBaseline])
  const form = useRef<HTMLFormElement>(null)
  const usage = useRef<HTMLElement>(null)
  const callableList = useRef<HTMLDetailsElement>(null)
  const saving = useRef(false)
  const [busy, setBusy] = useState(false)
  const [trying, setTrying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // tryIt: then start a conversation with it, its first question written for the user to send.
  const save = async (tryIt = false) => {
    if (modelPending || importedModelCheck || readOnlyUnsupported || platformUnsupported || saving.current) return
    if (!fields.name.trim()) { setError(t('ProfileEditor.nameRequired')); setSection('config'); requestAnimationFrame(() => document.getElementById(`${formId}-name`)?.focus()); return }
    const parsed = AgentProfileFields.safeParse(permissionsSupported ? { ...fields, permissions: fields.permissions ?? null } : fields)
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? ''); return }
    // Allowing everything, and memory taking effect at once, are said out loud once more before they
    // take effect, however they got into the form: picked here, copied from another agent or read
    // from a file. Opening a chat platform is said where its connection is opened (AgentChannels).
    // Turned down, the form stays as it is.
    const opening = newlyAllowed(profile, parsed.data)
    if (permissionsSupported && opening.bypass && !await askConfirm({
      message: t('AgentPermissions.confirmEverything', { name: parsed.data.name }) + (opening.memory ? t('AgentPermissions.confirmMemory') : ''), confirm: t('ChatPlan.allowEverything')
    })) return
    if (permissionsSupported && opening.memory && !opening.bypass && !await askConfirm({
      message: t('AgentPermissions.confirmMemoryOnly', { name: parsed.data.name }), confirm: t('AgentPermissions.memoryDirect')
    })) return
    // Coming to only coordinate changes where its conversations work and what it takes, said once;
    // going back to doing the work itself is not asked about.
    if (coordinatorSupported && newlyCoordinating(profile, parsed.data) && !await askConfirm({
      message: t('AgentCoordinator.confirm', { name: parsed.data.name }), confirm: t('ProfileEditor.dispatchOnly')
    })) return
    if (saving.current || !form.current) return
    saving.current = true
    setBusy(true)
    setTrying(tryIt)
    setError(null)
    const saved = await perform((rpc) => rpc.call('agentProfiles.save', { ...parsed.data, ...(profile ? { id: profile.id } : groupId ? { groupId } : {}), ...(!profile && faces && !parsed.data.avatar ? { avatar: newFace } : {}) }))
    saving.current = false
    if (saved) {
      useCore.setState((state) => ({ agentProfiles: { ...state.agentProfiles, [saved.id]: saved } }))
      draft.commit(saved, saved.id)
    }
    if (!form.current) return
    setBusy(false)
    if (!saved) { setError(useCore.getState().error); return }
    setSaved(true)
    onSaved(saved)
    if (!tryIt) return
    // Into the new conversation's own input, only where nothing written there would be added to.
    if (!composerDraft(null).text.trim()) insertIntoComposer(null, { text: t('ProfileEditor.tryPrompt'), images: [] })
    newAgentConversation(saved.id)
  }
  const agents = installed.includes(fields.agent) ? installed : [fields.agent, ...installed]
  const onPlatform = channels.some((channel) => channel.profileId === profile?.id)
  const channelsSupported = useChannelsSupported()
  const audience = fields.audience ?? 'user'
  const toChannels = audience === 'channels'
  const channelsEnabled = audience !== 'user'
  // Open on a connection of its, which is the user's choice for each (ChannelFields.open): there it
  // runs as it does anywhere else. Locked down on all, an agent that only answers on chat platforms
  // has no tools, mode or memory of its own to set.
  const channelOpen = useChannelOpenSupported()
  const ownedChannels = channels.filter((channel) => channel.profileId === profile?.id)
  const opened = channelOpen && ownedChannels.some((channel) => channel.open === true)
  const lockedDown = toChannels && !opened
  const antumiMcp = agentDescriptor(fields.agent).capabilities.antumiMcp !== false
  const targets = [
    {
      field: 'callableProfiles', label: t('ProfileEditor.callable'), hint: t('ProfileEditor.callableHint'), empty: t('ProfileEditor.noAgents'),
      records: profiles, available: Object.values(profiles).filter((item) => item.archivedAt === null && !forChannels(item) && takesWork(item) && item.id !== profile?.id)
    },
    {
      field: 'callableSquads', label: t('ProfileEditor.callableTeams'), hint: t('ProfileEditor.callableTeamsHint'), empty: t('ProfileEditor.noTeams'),
      records: squads, available: Object.values(squads).filter((item) => item.archivedAt === null)
    }
  ] as const
  // Agents it may call under their groups' names; teams have no groups.
  const targetSections = (field: (typeof targets)[number]['field'], available: readonly { id: string; name: string; groupId?: string | null }[]) =>
    field === 'callableProfiles' ? groupSections(available, (item) => item.groupId, groups, t('AgentGroups.ungrouped')) : [{ id: field, label: null, items: available }]
  const targetGroups = antumiMcp ? targets.map((group) => {
    const selected = fields[group.field] ?? []
    const missing = selected.filter((id) => !group.available.some((item) => item.id === id))
    return { ...group, selected, missing }
  }) : []
  // A fallback has to be a real worker in the same team and, for development work, able to
  // change files. Keep a saved value that no longer qualifies selectable so it can be cleared.
  const fallbackCandidates = Object.values(profiles).filter((item) => item.id !== profile?.id
    && item.archivedAt === null && !forChannels(item) && takesWork(item)
    && (fields.capability !== 'develop' || item.capability === 'develop'))
  const fallbackMissing = Boolean(fields.fallbackProfileId)
    && !fallbackCandidates.some((item) => item.id === fields.fallbackProfileId)
  const fallbackName = fields.fallbackProfileId
    ? profiles[fields.fallbackProfileId]?.name ?? fields.fallbackProfileId
    : null
  // An agent for a chat platform is one its agent kind can run on each of its connections as set.
  const opens = channelOpen ? ownedChannels.map((channel) => channel.open === true) : null
  const blocker = channelsEnabled ? channelBlocker(fields, opens) : null
  const platformUnsupported = blocker !== null
  const problem = error ?? (blocker ? channelBlockerText(blocker, channelOpen) : readOnlyUnsupported ? t('AgentTemplates.readOnlyUnsupported') : null)
  // Who has a memory is core's to say, a conversation at a time (docs/ARCHITECTURE.md, 智能体记忆);
  // this only leaves out a page that would stay empty. A saved agent's conversations have one
  // except those a chat platform opens locked down, and an agent that only answers there locked
  // down has no others. core still keeps and lists one for it, should it come to work for the user.
  const memoryOn = useAgentMemorySupported() && (!forChannels(profile ?? fields) || opened)
  const remembering = memoryOn ? profile : null
  const memory = useAgentMemories(remembering?.id ?? null)
  const waiting = memory?.memories.filter((each) => each.status === 'pending').length ?? 0
  const memoryCount = !remembering ? t('ProfileEditor.afterSaving') : !memory ? '' : !memory.enabled ? t('ProfileEditor.memoryOff')
    : waiting > 0 ? t('ProfileEditor.memoryCountWaiting', { count: memory.memories.length - waiting, waiting }) : t('ProfileEditor.memoryCount', { count: memory.memories.length })
  // What it has on its hands is read from what is saved, so an agent being made has none to show.
  const workSupported = useAgentWorkSupported()
  const working = workSupported ? profile : null
  // Read while the page is open: its work, its routines' runs and its threads on chat platforms.
  const work = useAgentWork(working?.id ?? null, true)
  const { underWay, waiting: waitingOnUser } = work ? workCounts(work) : { underWay: 0, waiting: 0 }
  const workSummary = [underWay > 0 && t('ProfileEditor.workUnderWay', { count: underWay }), waitingOnUser > 0 && t('ProfileEditor.workWaiting', { count: waitingOnUser })].filter(Boolean).join(' · ')
  const threads = work?.threads ?? []
  const threadsWaiting = threads.filter((thread) => thread.awaiting).length
  // What the user lets it do, wherever it runs. An agent that only reads has no mode to be held to.
  const develops = fields.capability === 'develop'
  // One that only reads has a mode of its own on a core that holds it to reading by its instructions.
  const holdsMode = develops || readsByInstruction
  const mode = agentMode(fields)
  const direct = savesMemoryDirectly(fields)
  // What this core has come to read beyond the mode and the memory: offered once there is an entry that reads it.
  const routineProfiles = useCore((state) => state.rpc?.features.includes('routine-profiles') ?? false)
  const offers = { unattendedDelegation: routineProfiles && antumiMcp }
  const delegating = delegatesUnattended(fields)
  // How it works, for a developing agent of the user's own: doing the work too, or coordinating only.
  const workModes = coordinatorSupported && develops && !toChannels
  const coordinating = workModes && coordinatesNow(fields)
  // Left out where the agent never had it, so picking it and back again is no change.
  const setCoordinating = (on: boolean) => {
    const { coordinator: _none, ...rest } = fields
    setFields(on || profile?.coordinator !== undefined ? { ...rest, coordinator: on } : rest)
  }
  const inheritCodingRules = fields.inheritCodingRules !== false
  const setInheritCodingRules = (on: boolean) => {
    const { inheritCodingRules: _none, ...rest } = fields
    setFields(!on || profile?.inheritCodingRules !== undefined ? { ...rest, inheritCodingRules: on } : rest)
  }
  const coordinatorHint = coordinating ? [
    t('AgentCoordinator.coordinatesHint'),
    ...(offers.unattendedDelegation && !delegating ? [t('AgentCoordinator.unattendedHint')] : [])
  ].join('') : null
  const widest = unattendedPermission(fields.agent, 'bypass', Object.keys(agentDescriptor(fields.agent).modes))
  const ownBypass = 'bypass' in agentDescriptor(fields.agent).modes
  const modeShown = permissionsSupported && holdsMode && !lockedDown
  const modeSummary = !permissionsSupported || !mode ? null : mode === 'bypass' && !ownBypass ? t('ChatPlan.allowEverything') : modeLabel(fields.agent, mode)
  const memoryWriteShown = permissionsSupported && memoryOn
  const memorySummary = [memoryCount, memoryWriteShown && direct && t('AgentPermissions.memoryDirect')].filter(Boolean).join(' · ')
  const routines = useCore((state) => profile ? state.routines.filter((routine) => routine.target.kind === 'profile' && routine.target.profileId === profile.id).length : 0)
  // The same sections whatever a saved agent has on; what each has going on decides only where the
  // page opens. An agent being made has only its configuration.
  const shown = agentPageSections({
    home: homes, work: workSupported, routines: routineProfiles, channels: channelsSupported, memory: memoryOn
  })
  const activity = {
    home: !toChannels && home !== null, work: work !== null && hasWork(work), routines: routines > 0,
    channels: channelsEnabled && (ownedChannels.length > 0 || threads.length > 0)
  }
  const configDetail = lockedDown ? t('ProfileEditor.platformOnly')
    : [t(fields.capability === 'develop' ? 'ProfileEditor.develops' : 'ProfileEditor.readOnly'), coordinating && t('ProfileEditor.dispatchOnly'), modeSummary].filter(Boolean).join(' · ')
  const homeDetail = toChannels ? t('ProfileEditor.platformOnly') : !profile ? t('ProfileEditor.afterSaving') : home ? conversationState(home).label : t('ProfileEditor.homeNone')
  const workDetail = !working ? t('ProfileEditor.afterSaving') : workSummary || t('ProfileEditor.workIdle')
  const routinesDetail = toChannels ? t('ProfileEditor.platformOnly') : !profile ? t('ProfileEditor.afterSaving') : routines > 0 ? t('ProfileEditor.routineCount', { count: routines }) : t('ProfileEditor.none')
  const channelsDetail = !channelsEnabled ? t('ProfileEditor.notEnabled') : !profile ? t('ProfileEditor.afterSaving')
    : [ownedChannels.length > 0 ? t('ProfileEditor.connectionCount', { count: ownedChannels.length }) : t('ProfileEditor.none'), threadsWaiting > 0 && t('ProfileEditor.workWaiting', { count: threadsWaiting })].filter(Boolean).join(' · ')
  const nav: Record<ProfileEditorSection, { title: string; detail: string; icon: typeof PersonIcon }> = {
    config: { title: t('ProfileEditor.config'), detail: configDetail, icon: SlidersIcon },
    home: { title: t('AgentHome.title'), detail: homeDetail, icon: ChatIcon },
    work: { title: t('ProfileEditor.work'), detail: workDetail, icon: BoardIcon },
    routines: { title: t('ProfileEditor.routines'), detail: routinesDetail, icon: ClockIcon },
    channels: { title: t('ProfileEditor.channels'), detail: channelsDetail, icon: GroupChatIcon },
    memory: { title: t('ProfileEditor.memory'), detail: memorySummary, icon: BookmarkIcon }
  }
  const sections = shown.map((id) => ({ id, ...nav[id] }))
  const section = creating ? 'config' : agentPageSection(shown, picked, activity)
  // Opened on what it has going on once that is known, then held there: work arriving while the
  // user fills in its configuration does not take the page away.
  const settled = !working || work !== null
  useEffect(() => { if (picked === null && settled) setSection(section) }, [picked, settled, section])
  // Where an ability that needs it used elsewhere points: the setting that turns it on.
  const showUsage = () => { setSection('channels'); requestAnimationFrame(() => usage.current?.scrollIntoView({ block: 'start' })) }
  const usagePointer = (text: string) => <p className="profile-editor-note">{text}<button type="button" className="link-button" onClick={showUsage}>{t('ProfileEditor.goTo', { section: t('ProfileEditor.channels') })}</button></p>
  // A field's name with its why behind an info icon, so the form reads as a list of choices.
  const named = (text: string, tip?: string | null) => <span className="profile-editor-label">{text}{tip && <InfoTip text={tip} />}</span>
  const capabilityTip = t(fields.capability !== 'develop' ? (readsByInstruction ? 'AgentTemplates.readOnlyByInstructionHint' : 'AgentTemplates.readOnlyHint')
    : permissionsSupported ? 'AgentPermissions.developHint' : !modeSupported || !fields.delegationMode ? 'AgentTemplates.developHint' : fields.delegationMode === 'bypass' ? 'AgentTemplates.developBypassHint' : 'AgentTemplates.developModeHint')
  const modeTip = !mode ? t(develops ? 'AgentPermissions.modeUnsetHint' : 'AgentPermissions.modeUnsetReadOnly')
    : t(mode !== 'bypass' ? 'AgentPermissions.modeHeldHint' : ownBypass ? 'AgentPermissions.modeBypassHint' : 'AgentPermissions.modeBypassAnsweredHint', { agent: agentLabel(fields.agent), mode: widest ? modeLabel(fields.agent, widest) : '' })
  // Saving to memory is one of the agent's fields, saved with the form, set among its memory's switches.
  // A choice of two, on or off, is a switch, as the memory's other settings are.
  const memoryWrite = memoryWriteShown && <div className="agent-memories-review">
    <div><h4 id={`${formId}-memory-direct`}>{t('AgentPermissions.memoryDirectSwitch')}<InfoTip text={t(direct ? 'AgentPermissions.memoryDirectHint' : 'AgentPermissions.memoryConfirmHint')} /></h4></div>
    <Toggle labelId={`${formId}-memory-direct`} checked={direct} onChange={(on) => setFields(withMemory(fields, on))} />
  </div>
  const discard = async () => {
    if (!draft.dirty || !await askConfirm({ message: t('ProfileEditor.discardQuestion'), confirm: t('ProfileEditor.discard'), danger: true })) return
    draft.reset()
    if (imported && (seed?.model || seed?.effort)) setImportedModelCheck(true)
    setError(null)
    setSaved(false)
  }
  const capability = fields.capability ?? 'readOnly'
  const setCapability = (value: 'readOnly' | 'develop') => { if (value !== capability) setFields(withCapability(fields, value, permissionsSupported)) }
  // Drafting again from the same words: asked of the agent and provider the form is on now first.
  const rpc = useCore((state) => state.rpc)
  const draftSupported = useCore((state) => state.rpc?.features.includes('agent-profile-draft') ?? false)
  const quickModels = usePreferences((state) => state.quickModels)
  const lastDraft = useRef(drafted && seed ? draftedText(seed) : null)
  const [redrafting, setRedrafting] = useState<{ asking: boolean; failure: DraftFailure | null }>({ asking: false, failure: null })
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const redraft = async () => {
    const previous = lastDraft.current
    if (!rpc || !drafted || !previous || redrafting.asking) return
    if (redraftOverwrites(fields, previous) && !await askConfirm({ message: t('ProfileEditor.redraftOverwrite'), confirm: t('ProfileEditor.redraft') })) return
    setRedrafting({ asking: true, failure: null })
    const outcome = await requestAgentProfileDraft(rpc, drafted, draftAskers({ agent: fields.agent, modelProvider: fields.modelProvider ?? null, providerSmallModel: provider?.smallModel }, installed, quickModels))
    if (!mounted.current) return
    if (!('draft' in outcome)) { setRedrafting({ asking: false, failure: outcome.failure }); return }
    setRedrafting({ asking: false, failure: null })
    setFields((current) => redrafted(current, previous, outcome.draft, (each, value) => withCapability(each, value, permissionsSupported)))
    lastDraft.current = draftedText(outcome.draft)
  }
  // How it asks before acting, said in the folded settings' one-line summary where it has a say.
  const legacyModeShown = modeSupported && !permissionsSupported && !lockedDown && develops
  const asking = lockedDown ? null
    : modeShown ? (mode ? t('ProfileEditor.askMode', { mode: modeSummary ?? '' }) : t('ProfileEditor.askFollows'))
    : legacyModeShown ? (fields.delegationMode ? t('ProfileEditor.askMode', { mode: modeLabel(fields.agent, fields.delegationMode) }) : t('ProfileEditor.askFollows'))
    : null
  const summary = runtimeSummary({ agent: agentLabel(fields.agent), model: catalog?.models.find((item) => item.id === fields.model)?.label ?? fields.model, asking })
  const callable = (field: (typeof targets)[number]['field']) => { const group = targetGroups.find((each) => each.field === field); return group ? group.selected.length - group.missing.length : 0 }
  const dispatchWarning = dispatchesToNobody(coordinating, { agents: callable('callableProfiles'), teams: callable('callableSquads') })
  // Opened where something inside needs the user: an agent that cannot run this, a selection gone.
  const needsAttention = readOnlyUnsupported || blocker !== null || skillsMissing || targetGroups.some((group) => group.missing.length > 0)
  useEffect(() => { if (needsAttention) setMoreOpen(true) }, [needsAttention])
  const showCallable = () => {
    setMoreOpen(true)
    const list = callableList.current
    if (!list) return
    list.open = true
    requestAnimationFrame(() => { list.scrollIntoView({ block: 'nearest' }); list.querySelector('summary')?.focus() })
  }
  // A new agent for the user's own use can be tried at once; one only for chat platforms cannot.
  const tries = creating && !forChannels(fields)
  const saveBlocked = busy || modelPending || importedModelCheck || readOnlyUnsupported || platformUnsupported
  const createNote = draft.dirty && (copyFrom || imported || drafted) ? 'ProfileEditor.unsavedNewDiscarded' : draft.dirty && !draft.persisted ? 'ProfileEditor.draftMemory' : tries ? 'ProfileEditor.createHint' : 'ProfileEditor.saveHint'
  const sameAsAgent = t('ProfileEditor.sameAsAgent', { agent: agentLabel(fields.agent) })
  const moreSettings = <>
    <div className="profile-editor-group">
      <h4>{t('ProfileEditor.groupRunner')}{lockedDown && <InfoTip text={t('AgentProfiles.channelsRunHint')} />}</h4>
      <SettingRow id={`${formId}-model`} label={t('ProfileEditor.engineRoute')} hint={t('ProfileEditor.engineRouteHint')} tip={[template ? t('AgentTemplates.modelHint') : null, agentDescriptor(fields.agent).capabilities.keepsOwnMemory ? t('AgentProfiles.engineOwnMemory', { agent: agentLabel(fields.agent) }) : null].filter(Boolean).join(' ') || null}>
        <AgentRoutePicker agent={fields.agent} agents={agents} onAgent={(agent) => { setImportedModelCheck(false); setFields({ ...fields, agent, model: null, effort: null, modelProvider: null, ...(permissionsSupported ? {} : { delegationMode: fields.delegationMode && delegationModes(agent).includes(fields.delegationMode) ? fields.delegationMode : null }) }); setModelPending(Boolean(template)) }}
          agentBlocker={(agent) => channelsEnabled && channelAgentChoices(fields, [agent], opens)[0]?.blocker ? t(ownedChannels.length > 0 ? 'ProfileEditor.agentUnfitForConnections' : 'labels.agentNoLockdown') : null}
          catalog={catalog} choice={{ model: fields.model ?? undefined, effort: fields.effort ?? undefined }} defaultSelection={agentDefaultModelChoice(fields.agent, fields.modelProvider, agentDefaultModels, catalog)} modelProvider={fields.modelProvider ?? null} size="field" disabled={busy} onRefresh={busy || readOnlyUnsupported ? undefined : refresh} refreshing={refreshing} refreshFailed={refreshFailed}
          onProvider={hasProviders ? (modelProvider) => { setImportedModelCheck(false); setFields({ ...fields, modelProvider, model: null, effort: null }); setModelPending(Boolean(template)) } : undefined}
          onChange={(choice) => { setImportedModelCheck(false); setModelPending(false); setFields({ ...fields, model: choice.model ?? null, effort: choice.effort ?? null }) }} />
      </SettingRow>
      {legacyModeShown && <SettingRow id={`${formId}-delegation-mode`} label={t('ProfileEditor.ask')} hint={t('ProfileEditor.askHint')}>
        <ChatPicker label={t('ProfileEditor.ask')} value={fields.delegationMode ?? CALLER_MODE} placeholder="" size="field" placement="below"
          options={[{ value: CALLER_MODE, label: t('AgentProfiles.delegationModeCaller') }, ...modeOptions(fields.agent, delegationModes(fields.agent))]}
          onChange={(value) => setFields({ ...fields, delegationMode: delegationModes(fields.agent).find((mode) => mode === value) ?? null })} />
      </SettingRow>}
      {modeShown && <SettingRow id={`${formId}-mode`} label={t('ProfileEditor.ask')} hint={t('ProfileEditor.askHint')} tip={modeTip}>
        <ChatPicker label={t('ProfileEditor.ask')} value={mode ?? CALLER_MODE} placeholder="" size="field" placement="below"
          options={[{ value: CALLER_MODE, label: t('AgentPermissions.modeUnset'), description: t(develops ? 'AgentPermissions.modeUnsetHint' : 'AgentPermissions.modeUnsetReadOnly') }, ...modeOptions(fields.agent, heldModes(fields.agent)),
            ...(ownBypass ? modeOptions(fields.agent, ['bypass']) : widest ? [{ value: 'bypass', label: t('ChatPlan.allowEverything'), description: t('AgentPermissions.bypassAnswered', { mode: modeLabel(fields.agent, widest) }) }] : [])]}
          onChange={(value) => setFields(withMode(fields, [...heldModes(fields.agent), 'bypass' as const].find((each) => each === value) ?? null))} />
      </SettingRow>}
      {workModes && <SettingRow id={`${formId}-work-mode`} label={t('AgentCoordinator.workMode')} hint={t('ProfileEditor.workModeHint')} tip={coordinatorHint ?? t('AgentCoordinator.coordinatesHint')} fit
        after={dispatchWarning && <p className="profile-editor-warning" role="status"><WarningIcon /><span>{t('ProfileEditor.dispatchNobody')}{targetGroups.length > 0 && !lockedDown && <button type="button" className="link-button" onClick={showCallable}>{t('ProfileEditor.pickCallable')}</button>}</span></p>}>
        <Segmented labelId={`${formId}-work-mode`} value={coordinating ? COORDINATES : HANDS} options={[{ value: HANDS, label: t('AgentCoordinator.hands') }, { value: COORDINATES, label: t('ProfileEditor.dispatchOnly') }]} disabled={busy} onChange={(value) => setCoordinating(value === COORDINATES)} />
      </SettingRow>}
      {blocker && <p className="modal-error" role="alert">{channelBlockerText(blocker, channelOpen)}</p>}
    </div>
    {lockedDown && <p className="profile-editor-note">{t('ProfileEditor.channelToolsNotice')}</p>}
    <div className="profile-editor-group">
      <h4>{t('ProfileEditor.groupOthers')}</h4>
      <div className="squad-field profile-editor-stacked">
        <label htmlFor={`${formId}-description`} className="profile-editor-label">{t('ProfileEditor.when')}</label>
        <small>{t('ProfileEditor.whenHint')}</small>
        <textarea id={`${formId}-description`} className="input" rows={2} maxLength={2000} value={fields.description ?? ''} onChange={(event) => setFields({ ...fields, description: event.target.value })} />
      </div>
      {permissionsSupported && offers.unattendedDelegation && !lockedDown && <SettingRow id={`${formId}-unattended`} label={t('ProfileEditor.unattended')} hint={t('ProfileEditor.unattendedHint')} tip={t(delegating ? 'AgentPermissions.unattendedDelegationOnHint' : 'AgentPermissions.unattendedDelegationOffHint')} fit>
        <Toggle labelId={`${formId}-unattended`} checked={delegating} onChange={(on) => setFields(withUnattendedDelegation(fields, on))} />
      </SettingRow>}
      {targetGroups.filter((group) => !lockedDown || group.missing.length > 0).map(({ field, label, hint, empty, records, available, selected, missing }) =>
        <ListRow key={field} list={field === 'callableProfiles' ? callableList : undefined} label={label} hint={hint} value={selected.length > 0 ? t('ProfileEditor.selectedCount', { count: selected.length }) : t('ProfileEditor.noneSelected')} open={missing.length > 0}>
          {missing.map((id) => <label key={id} className="agent-profile-check"><input type="checkbox" checked onChange={() => setFields({ ...fields, [field]: selected.filter((each) => each !== id) })} />{t('ProfileEditor.unavailableTarget', { name: records[id]?.name ?? id })}</label>)}
          {!lockedDown && available.length === 0 && <p className="muted">{empty}</p>}
          {!lockedDown && targetSections(field, available).map((section) => <Fragment key={section.id}>
            {section.label && <p className="profile-editor-group-heading">{section.label}</p>}
            {section.items.map((item) => <label key={item.id} className="agent-profile-check"><input type="checkbox" checked={selected.includes(item.id)} onChange={(event) => setFields({ ...fields, [field]: event.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id) })} />{item.name}</label>)}
          </Fragment>)}
        </ListRow>)}
      {!lockedDown && <SettingRow id={`${formId}-fallback-label`} label={t('ProfileEditor.fallback')} hint={fallbackMissing ? t('ProfileEditor.fallbackMissing') : t('ProfileEditor.fallbackHint')} tip={t('ProfileEditor.fallbackTip')}>
        <select id={`${formId}-fallback`} className="input" aria-label={t('ProfileEditor.fallback')} value={fields.fallbackProfileId ?? ''} onChange={(event) => { const value = event.target.value; setFields({ ...fields, fallbackProfileId: value || null }) }}>
          <option value="">{t('ProfileEditor.fallbackNone')}</option>
          {fallbackMissing && fields.fallbackProfileId && <option value={fields.fallbackProfileId}>{t('ProfileEditor.fallbackUnavailable', { name: fallbackName ?? fields.fallbackProfileId })}</option>}
          {fallbackCandidates.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </SettingRow>}
    </div>
    {!lockedDown && <div className="profile-editor-group">
      <h4>{t('ProfileEditor.groupRules')}<InfoTip text={t('AgentTemplates.toolsHint')} /></h4>
      {codingRulesEnabled && <SettingRow id={`${formId}-coding-rules`} label={t('CodingRules.profileInherit')} hint={t('ProfileEditor.codingRulesHint')} tip={t(inheritCodingRules ? 'CodingRules.profileInheritOnHint' : 'CodingRules.profileInheritOffHint')} fit>
        <Toggle labelId={`${formId}-coding-rules`} checked={inheritCodingRules} onChange={setInheritCodingRules} />
      </SettingRow>}
      {/* A selection kept for an agent that cannot take skills would read as working: it is kept, not shown. */}
      {agentDescriptor(fields.agent).capabilities.skills
        ? <ListRow label={t('AgentProfiles.skills')} hint={t('ProfileEditor.skillsHint')} value={fields.skills == null ? sameAsAgent : fields.skills.length > 0 ? t('ProfileEditor.selectedCount', { count: fields.skills.length }) : t('ProfileEditor.noneSelected')} open={skillsMissing}>
          <label className="agent-profile-check"><input type="checkbox" checked={fields.skills == null} onChange={(event) => setFields({ ...fields, skills: event.target.checked ? null : [] })} />{sameAsAgent}</label>
          {fields.skills != null && <GroupedChecklist groups={skillGroups(repos)} selected={fields.skills.map(skillId)} searchLabel={t('AgentProfiles.searchSkills')} onChange={(ids) => setFields({ ...fields, skills: skillRefs(ids, repos, fields.skills ?? []) })} />}
        </ListRow>
        : <ListRow label={t('AgentProfiles.skills')} hint={t('ProfileEditor.skillsHint')} value={t('AgentProfiles.skillsUnsupportedShort')}>
          <p className="muted">{t('AgentProfiles.skillsUnsupported', { agent: agentLabel(fields.agent) })}</p>
        </ListRow>}
      {antumiMcp && <ListRow label="MCP" hint={t('ProfileEditor.mcpHint')} value={fields.mcpServers == null ? sameAsAgent : fields.mcpServers.length > 0 ? t('ProfileEditor.selectedCount', { count: fields.mcpServers.length }) : t('ProfileEditor.noneSelected')}>
        <label className="agent-profile-check"><input type="checkbox" checked={fields.mcpServers == null} onChange={(event) => setFields({ ...fields, mcpServers: event.target.checked ? null : [] })} />{sameAsAgent}</label>
        {fields.mcpServers != null && <GroupedChecklist groups={[{ id: 'mcp', label: '', items: servers.map((server) => ({ id: server.name, label: server.name })) }]} selected={fields.mcpServers} searchLabel={t('AgentProfiles.searchMcp')} onChange={(mcpServers) => setFields({ ...fields, mcpServers })} />}
      </ListRow>}
    </div>}
  </>
  const audienceChoice = <div className="profile-editor-audience" role="group" aria-label={t('AgentProfiles.audience')}>
    {([['user', PersonIcon, 'AgentProfiles.audienceUser', 'AgentProfiles.audienceUserHint', null], ['channels', GroupChatIcon, 'AgentProfiles.audienceChannels', 'AgentProfiles.audienceChannelsHint', 'AgentProfiles.audienceChannelsDetail']] as const).map(([value, Icon, title, hint, detail]) =>
      <button key={value} type="button" role="checkbox" aria-checked={value === 'user' ? !toChannels : channelsEnabled} className="profile-editor-entry" disabled={busy || (audience === value) || (onPlatform && value === 'channels' && channelsEnabled)}
        title={onPlatform && value === 'channels' ? t('AgentProfiles.audienceLocked') : undefined} data-tooltip={detail ? t(channelOpen ? 'AgentProfiles.audienceChannelsOpenDetail' : detail) : t(hint)}
        onClick={() => setFields({ ...fields, audience: audience === 'both' ? (value === 'user' ? 'channels' : 'user') : 'both' })}>
        <span className="profile-editor-entry-icon"><Icon /></span>
        <span className="profile-editor-entry-text"><strong>{t(title)}</strong></span>
        <span className="profile-editor-entry-check" aria-hidden="true"><CheckIcon /></span>
      </button>)}
  </div>
  return <div className="squad-page-body profile-editor" data-creating={creating || undefined} onKeyDown={(event) => { if (event.target instanceof HTMLElement && event.target.closest('dialog')) return; if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); if (!busy && (draft.dirty || !profile)) event.currentTarget.querySelector('form')?.requestSubmit() } }}>
    {profile && <header className="profile-editor-summary">
      <div className="profile-editor-face">
        <span className="profile-editor-avatar"><MascotAvatar id={profile.id} avatar={fields.avatar} /></span>
        {rerolls && <button type="button" className="link-button profile-editor-reroll" disabled={busy} title={t('ProfileEditor.rerollAvatarHint')} onClick={() => setFields({ ...fields, avatar: rerolledAvatar(profile.id, fields.avatar) })}>{t('ProfileEditor.rerollAvatar')}</button>}
      </div>
      <div><h3>{fields.name.trim() || t('AgentProfiles.create')}</h3><p>{[agentLabel(fields.agent), fields.model].filter(Boolean).join(' · ')} · {t(toChannels ? 'ProfileEditor.platformOnly' : 'ProfileEditor.localAvailable')}{permissionsSupported && !lockedDown && mode === 'bypass' ? ` · ${t('ChatPlan.allowEverything')}` : ''}{groupName && <> · {t('AgentGroups.inGroup', { name: groupName })}</>}</p></div>
    </header>}
    <div className="profile-editor-layout">
      {!creating && <nav className="profile-editor-nav" aria-label={t('ProfileEditor.navigation')}>
        {sections.map(({ id, title, detail, icon: Icon }) => <button key={id} type="button" aria-current={section === id ? 'page' : undefined} onClick={() => setSection(id)}><Icon /><span><strong>{title}</strong><small>{detail}</small></span></button>)}
      </nav>}
      <div className="profile-editor-content" data-tip-area="">

  <form ref={form} id={formId} className="profile-editor-fields" onInvalidCapture={(event) => { event.preventDefault(); setSection('config'); setError(t('ProfileEditor.nameRequired')); const field = event.target; if (field instanceof HTMLElement) requestAnimationFrame(() => field.focus()) }}
    onSubmit={(event) => { event.preventDefault(); const submitter = event.nativeEvent instanceof SubmitEvent ? event.nativeEvent.submitter : null; void save(submitter instanceof HTMLElement && submitter.dataset.tryIt !== undefined) }}>
    <fieldset className="squad-fields" disabled={busy}>
    <div hidden={section !== 'config'} className="profile-editor-basics">
      {imported && <div className="agent-template-origin">
        <strong>{imported.sourceName ? t('AgentMarkdown.fromFile', { name: imported.sourceName }) : t('AgentMarkdown.fromMarkdown')}</strong>
        {imported.warnings.length > 0 && <ul>{imported.warnings.map((warning, index) => <li key={index}>{markdownWarningText(warning)}</li>)}</ul>}
      </div>}
      <div className="squad-field">
        <label htmlFor={`${formId}-name`} className="profile-editor-label">{t('AgentProfiles.name')}</label>
        <div className="profile-editor-identity">
          {creating && (faces
            ? <span className="profile-editor-face"><span className="profile-editor-avatar" aria-hidden="true"><MascotAvatar id={faceKey} avatar={fields.avatar ?? newFace} /></span>
              <button type="button" className="link-button profile-editor-reroll" disabled={busy} title={t('ProfileEditor.rerollAvatarHint')} onClick={() => setFields({ ...fields, avatar: rerolledAvatar(faceKey, fields.avatar ?? newFace) })}>{t('ProfileEditor.rerollAvatar')}</button></span>
            : <span className="profile-editor-avatar" aria-hidden="true"><AgentIcon agent={fields.agent} /></span>)}
          <input id={`${formId}-name`} className="input" required autoFocus={creating} maxLength={60} value={fields.name} onChange={(event) => setFields({ ...fields, name: event.target.value })} />
        </div>
      </div>
      <div className="squad-field">
        <div className="profile-editor-field-head"><label htmlFor={`${formId}-instructions`} className="profile-editor-label">{t('ProfileEditor.instructions')}</label>{creating && <small>{t('ProfileEditor.editable')}</small>}</div>
        <textarea id={`${formId}-instructions`} className="input" rows={6} maxLength={20000} value={fields.instructions ?? ''} onChange={(event) => setFields({ ...fields, instructions: event.target.value })} />
        {drafted && <div className="profile-editor-origin">
          <span title={drafted}>{t('ProfileEditor.fromDescription', { text: drafted })}</span>
          {draftSupported && <button type="button" className="button ghost" disabled={redrafting.asking} onClick={() => void redraft()}>{redrafting.asking ? <><Spinner />{t('ProfileEditor.redrafting')}</> : <><RefreshIcon />{t('ProfileEditor.redraft')}</>}</button>}
        </div>}
        {redrafting.failure && <p className="modal-error" role="alert">{redrafting.failure.unsupported ? t('AgentDraft.unsupported') : t('AgentDraft.failed', { detail: redrafting.failure.detail })}</p>}
        {template && <p className="profile-editor-origin">{t('ProfileEditor.fromTemplate', { name: template.name })}</p>}
      </div>
      {!lockedDown && <div className="squad-field">
        <span id={`${formId}-capability`} className="profile-editor-label">{t('ProfileEditor.capability')}{!readOnlyUnsupported && <InfoTip text={capabilityTip} />}</span>
        <div className="profile-editor-capabilities" role="radiogroup" aria-labelledby={`${formId}-capability`}>
          {([['readOnly', ShieldCheckIcon, 'ProfileEditor.readOnly'], ['develop', PencilIcon, 'ProfileEditor.develops']] as const).map(([value, Icon, label]) =>
            <button key={value} type="button" role="radio" aria-checked={capability === value} className="profile-editor-capability" onClick={() => setCapability(value)}>
              <span className="profile-editor-capability-icon"><Icon /></span>
              <strong>{t(label)}</strong>
              <span className="profile-editor-capability-check" aria-hidden="true"><CheckIcon /></span>
            </button>)}
        </div>
        <small className="profile-editor-hint">{t(capability === 'develop' ? 'ProfileEditor.developHelp' : 'ProfileEditor.readOnlyHelp')}</small>
        {readOnlyUnsupported && <p className="modal-error" role="alert">{t('AgentTemplates.readOnlyUnsupported')}</p>}
      </div>}
      {creating ? <section className="profile-editor-more" data-open={moreOpen || undefined}>
        <button type="button" className="profile-editor-more-head" aria-expanded={moreOpen} aria-controls={`${formId}-more`} onClick={() => setMoreOpen(!moreOpen)}>
          <strong>{t('ProfileEditor.moreSettings')}</strong>
          <span className="profile-editor-more-summary">{moreOpen ? null : summary}</span>
          <ChevronDownIcon />
        </button>
        <div id={`${formId}-more`} className="profile-editor-more-body" hidden={!moreOpen}>{moreSettings}</div>
      </section> : <div className="profile-editor-more-body">{moreSettings}</div>}
      {creating && (channelsSupported || routineProfiles || memoryOn) && <p className="profile-editor-later">{t('ProfileEditor.laterNote')}</p>}
    </div>
    {!creating && homes && <div hidden={section !== 'home'}>
      <section className="profile-editor-section">
        <div className="profile-editor-section-heading"><h3>{t('AgentHome.title')}<InfoTip text={`${t('AgentHome.hint')}${t('AgentHome.followsHint')}`} /></h3></div>
        {toChannels ? usagePointer(t('AgentHome.forChannels')) : <>
          {profile && <AgentHomeStatus profile={profile} />}
          {!profile ? <div className="agent-home-actions">
            <p className="muted" role="status">{t('ProfileEditor.afterSaving')}</p>
            <button type="button" className="button" disabled>{t('AgentHome.open')}</button>
          </div> : profile.archivedAt === null && <div className="agent-home-actions">
            <p className="muted" role="status">{home ? null : t('AgentHome.none')}</p>
            {home && <button type="button" className="button" onClick={() => void resetAgentHome(profile.id)}>{t('AgentHome.reset')}</button>}
            <button type="button" className="button" onClick={() => void openAgentHome(profile.id)}>{t('AgentHome.open')}</button>
          </div>}
          {profile && <AgentWechatAccess profile={profile} />}
          <div className="squad-field">{named(t('AgentHome.projects'), t('AgentHome.projectsHint'))}<ProjectPicker projects={(fields.projectPaths ?? []).map((path) => ({ path, worktreePath: null }))} onChange={setProjects} locked={busy} /></div>
        </>}
      </section>
    </div>}
    </fieldset>
  </form>
  {!creating && workSupported && <div hidden={section !== 'work'}>{working ? <AgentWork work={work} />
    : <section className="profile-editor-section"><div className="profile-editor-section-heading"><h3>{t('ProfileEditor.work')}</h3></div><p className="profile-editor-note">{t('ProfileEditor.afterSaving')}</p></section>}</div>}
  {!creating && routineProfiles && <div hidden={section !== 'routines'}>
    <section className="agent-work">
      <div className="profile-editor-section-heading"><h3>{t('ProfileEditor.routines')}<InfoTip text={t('AgentRoutines.hint')} /></h3></div>
      {toChannels ? usagePointer(t('ProfileEditor.routinesForChannels')) : <>
        {patrols && <AgentPatrol profile={profile} />}
        {profile ? <AgentRoutines profile={profile} work={work} /> : !patrols && <p className="profile-editor-note">{t('ProfileEditor.afterSaving')}</p>}
      </>}
    </section>
  </div>}
  {!creating && channelsSupported && <div hidden={section !== 'channels'} className="profile-editor-connections">
    <section ref={usage} className="profile-editor-section">
      <div className="profile-editor-section-heading"><h3>{t('AgentProfiles.audience')}</h3></div>
      {audienceChoice}
      {!channelsEnabled && <p className="profile-editor-note">{t('ProfileEditor.platformOffNote')}</p>}
    </section>
    {channelsEnabled && <>
      {profile && (draft.dirty || !allowsChannels(profile)) && <p className="profile-editor-note">{t('ProfileEditor.saveBeforeConnect')}</p>}
      <fieldset className="profile-editor-connection" disabled={draft.dirty || busy} aria-label={t('ProfileEditor.channels')}><AgentChannels profileId={profile && allowsChannels(profile) ? profile.id : null} agent={profile?.agent ?? fields.agent} hasProvider={Boolean(profile ? profile.modelProvider : fields.modelProvider)}
        capability={profile?.capability ?? fields.capability} blocker={channelBlocker(profile ?? fields, opens)} how={openChannelRunText(profile ?? fields)} /></fieldset>
      <AgentChannelThreads work={work} />
    </>}
  </div>}
  {!creating && memoryOn && <div hidden={section !== 'memory'}>{remembering ? <AgentMemories profile={remembering} settings={memoryWrite} />
    : <section className="profile-editor-section"><div className="profile-editor-section-heading"><h3>{t('ProfileEditor.memory')}<InfoTip text={t('AgentMemories.hint')} /></h3></div>{memoryWrite}<p className="profile-editor-note">{t('ProfileEditor.afterSaving')}</p></section>}</div>}
      </div>
    </div>
    <footer className="profile-editor-save">
      <div role="status">{problem ? <p className="modal-error" role="alert">{problem}<SupportActions error={problem} /></p>
        : creating ? <><strong>{draft.dirty ? t('ProfileEditor.unsaved') : t('ProfileEditor.newDraft')}</strong><p>{t(createNote)}</p></>
        : <><strong>{draft.dirty ? t('ProfileEditor.unsaved') : saved ? t('ProfileEditor.saved') : t('ProfileEditor.savedConfiguration')}</strong>{(draft.dirty || section !== 'work') && <p>{draft.dirty ? t(draft.persisted ? 'ProfileEditor.draftRetained' : 'ProfileEditor.draftMemory') : t(section === 'memory' ? 'ProfileEditor.memorySaveHint' : section === 'home' ? 'ProfileEditor.homeSaveHint' : section === 'routines' ? 'ProfileEditor.routinesSaveHint' : section === 'channels' ? 'ProfileEditor.channelsSaveHint' : 'ProfileEditor.saveHint')}</p>}</>}</div>
      {creating ? <>
        <button type="button" className="button ghost" disabled={busy} onClick={onCancel}>{t('ChatCommandSettings.cancel')}</button>
        {/* First in the form's order, so Enter in a field saves without starting a conversation. */}
        <button type="submit" form={formId} className={tries ? 'button ghost' : 'button primary'} disabled={saveBlocked}>{t(busy && !trying ? 'ProfileEditor.saving' : tries ? 'ProfileEditor.saveOnly' : 'FileEditor.save')}</button>
        {tries && <button type="submit" form={formId} data-try-it="" className="button primary" disabled={saveBlocked}>{t(busy && trying ? 'ProfileEditor.saving' : 'ProfileEditor.saveAndTry')}</button>}
      </> : <>
        <button type="button" className="button ghost" disabled={busy || (!fields.name.trim() && !(fields.instructions ?? '').trim())} onClick={() => downloadAgentProfileMarkdown(fields)}><DownloadIcon />{t('AgentMarkdown.exportShort')}</button>
        {draft.dirty && <button type="button" className="button ghost" disabled={busy} onClick={() => void discard()}>{t('ProfileEditor.discard')}</button>}
        <button type="submit" form={formId} className="button primary" disabled={saveBlocked || !draft.dirty}>{t(busy ? 'ProfileEditor.saving' : 'FileEditor.save')}</button>
      </>}
    </footer>
  </div>
}
