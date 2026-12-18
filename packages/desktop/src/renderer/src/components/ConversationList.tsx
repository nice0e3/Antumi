import { SourceUpdatesPanel, SourceCommentBadge } from './SourceUpdatesPanel'
import { PullRequestChip } from './PullRequestChip'
import { livePullRequests, usePullRequests } from '../pull-requests'
import { getLocale, localized, t, tr } from '../i18n'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { checkMoveConversationProject, conversationProject, sourceLabel, type Conversation, type ConversationSearchHit, type Discussion, type ItemOrigin, type LineageNode, type OriginKind, type Task } from '@antumi/protocol'
import { openBeside, perform, selectConversation, selectDiscussion, selectTask, useCore, useDiscussionsSupported, useSplitPanes, useTaskRowsSupported } from '../core-store'
import { arrangeItems, conversationItem, discussionItem, GROUP_LIMIT, itemArchived, itemConversation, itemMatches, itemOrigin, itemShown, itemSourceKey, itemTitle, shownFamilies, sortItems, taskItem, type ItemGroup, type ListItem } from '../conversation-list-items'
import { familySummary, foldedChildren, listCandidate, originSource, pinnedAgentFamilies, pinnedAgentRows, relationLabel, visibleItems, type OriginTarget } from '../conversation-list-lineage'
import { requestChatFind } from '../chat-find-requests'
import { attentionSummaryMode } from '../attention-summaries'
import { saveTaskText } from '../unsaved-edits'
import { STATUS_LABEL } from '../labels'
import { StatusIcon } from './StatusIcon'
import { TaskContextMenu } from './TaskActions'
import { discussionProgress, renameDiscussion } from '../discussions'
import { DiscussionContextMenu, DiscussionMark, DiscussionMarks } from './DiscussionActions'
import { canSplit } from '../conversation-split'
import { askConfirm } from '../confirm-dialog'
import { endConversationDrag, startConversationDrag } from '../conversation-drag'
import { moveSidebarItem, moveSidebarRowToProject, orderSidebarGroups, PROJECT_ORDER_SCOPE, sidebarChildScope, sidebarKeyboardMove, useSidebarOrderDrag, useSidebarProjectDrag, type ProjectDragSource } from '../sidebar-order'
import { hasPrimaryModifier } from '../shortcut-keys'
import { conversationGlyph, conversationState, shortTimeAgo } from '../conversation-state'
import { agentLabel } from '../labels'
import { CONVERSATION_DENSITIES, CONVERSATION_GROUPS, CONVERSATION_KINDS, CONVERSATION_SORTS, MAX_PROJECT_NAME, setPreference, usePreferences, type Preferences } from '../preferences'
import { archiveConversations, beginHandoff, ConversationContextMenu, deleteConversations, newConversation, newConversationInProject, renameConversation } from './ConversationActions'
import { ConversationMark } from './ConversationStatus'
import { PinnedAgentSection } from './PinnedAgentSection'
import { arrangePinnedAgents } from '../pinned-agent-items'
import { arrangePinnedDiscussions } from '../pinned-discussion-items'
import { PinnedDiscussionSection } from './PinnedDiscussionSection'
import { pinnedAgents } from '../pinned-agents'
import { agentHome, useAgentHomeSupported } from '../agent-home'
import { ConversationGroupActivity } from './ConversationGroupActivity'
import { ConversationPeek, DiscussionPeek, useConversationPeek } from './ConversationPeek'
import { conversationActivity, latestSquadRun, squadStatusLabel } from '../work-activity'
import { ContextMenu, MenuCheckboxItem, MenuItem, menuPoint, MenuRadioItem, MenuSubmenu, type MenuPoint } from './ContextMenu'
import { AgentIcon, ArchiveIcon, BoardIcon, ChatIcon, ChevronDownIcon, CloseIcon, FolderIcon, GroupChatIcon, PencilIcon, PinIcon, PlusIcon, SlidersIcon, TrashIcon } from './icons'
import { ProfileAvatar } from './AgentAvatar'
import { ProjectIcon } from './ProjectIcon'
import { defaultProjectColor, PROJECT_COLORS, projectColorKey, setProjectColor } from '../project-colors'
import { projectName, projectNames } from './ProjectPicker'
import { SidebarSearchField, SidebarSearchToggle } from './SidebarSearch'
import { TitleEditor } from './TitleEditor'
import { renameProject } from '../project-names'
import { assignProjectMarks } from '../project-marks'
import { ContextUsage } from './ContextUsage'
import { ChannelOrigin } from './ChannelOrigin'
import { PluginBadges } from './PluginBadges'

type GroupBy = Preferences['conversationGroup']
type SortBy = Preferences['conversationSort']
type Density = Preferences['conversationDensity']
type Kinds = Preferences['conversationKinds']

const GROUP_LABEL: Record<GroupBy, string> = localized(() => ({ none: t('ConversationList.noGrouping'), project: t('ChatMentionMenu.project'), agent: t('ConversationList.agent'), status: t('ConversationList.runStatus') }))
const SORT_LABEL: Record<SortBy, string> = localized(() => ({ recent: t('ConversationList.recentActivity'), created: t('ConversationList.created'), title: t('ConversationList.title'), manual: t('ConversationList.manualOrder') }))
const DENSITY_LABEL: Record<Density, string> = localized(() => ({ comfortable: t('ConversationList.comfortable'), compact: t('ConversationList.compact') }))
const KINDS_LABEL: Record<Kinds, string> = localized(() => ({ all: t('ConversationList.kindsAll'), conversations: t('ConversationList.kindsConversations'), discussions: t('ConversationList.kindsDiscussions'), tasks: t('ConversationList.kindsTasks') }))

// Project folders, pins, agent marks and the group chat mark head their groups; status groups keep a chevron.
function groupMark(group: ItemGroup, by: GroupBy) {
  if (group.key === 'pinned') return <PinIcon />
  if (group.agent) return <AgentIcon agent={group.agent} />
  if (group.discussions) return <GroupChatIcon />
  if (by === 'project') return group.project ? <ProjectIcon path={group.project} /> : <FolderIcon />
  return null
}

// How a row stands among those around it. `origin` names its source unless it sits right under it
// (`relation`, said from the root's side); `child` indents it under a family's root, and `family`
// is a root's own fold. `underAgent`: listed under its pinned agent, whose name it need not carry.
type RevealKeyboardMove = (target: string, through: number) => void
type RowPlace = { origin: ItemOrigin | null; orderScope?: string; revealKeyboardMove?: RevealKeyboardMove; child?: true; relation?: OriginKind; family?: { node: LineageNode<ListItem>; expanded: boolean; toggle: () => void }; underAgent?: true; project?: string | null }

// Beside a row's title: a child's relation to its root, or a root's family in counts, with what its
// hidden rows are up to while folded.
function RowLineage({ place }: { place: RowPlace }) {
  if (place.relation) return <span className="conversation-relation">{relationLabel(place.relation)}</span>
  const family = place.family
  if (!family) return null
  const summary = familySummary(family.node)
  return <>
    <span className="conversation-family-chip" title={summary}>{summary}</span>
    {!family.expanded && <ConversationGroupActivity items={family.node.children.map((child) => child.item)} />}
  </>
}

// A root's fold, after its age. Clicked, it folds rather than opens the row; keyboards reach the
// same fold through the row's own toggle (see `row`).
function FamilyFold({ place }: { place: RowPlace }) {
  const family = place.family
  if (!family) return null
  return <span className="conversation-family-fold" data-expanded={family.expanded || undefined} title={family.expanded ? t('ChatVisualization.collapse') : t('ChatVisualization.expand')}
    onClick={(event) => { event.stopPropagation(); event.preventDefault(); family.toggle() }}>
    <ChevronDownIcon />
  </span>
}

// The list's age, short, with the moment itself on hover.
function Age({ at, now }: { at: number; now: number }) {
  return <span className="conversation-age" title={new Date(at).toLocaleString(getLocale())}>{shortTimeAgo(at, now)}</span>
}

const SEARCH_DELAY_MS = 200

// Hits by conversation id, kept with the query they answer so a slow reply for an older
// query cannot label rows for a newer one.
type MessageHits = { query: string; hits: Map<string, ConversationSearchHit> }

// Asks core once typing pauses. An older core without the method answers with no hits,
// which leaves title and project matches.
function useMessageHits(query: string, includeTasks: boolean): MessageHits {
  const rpc = useCore((s) => s.rpc)
  const [hits, setHits] = useState<MessageHits>({ query: '', hits: new Map() })
  useEffect(() => {
    if (!query) return
    if (!rpc) {
      setHits({ query, hits: new Map() })
      return
    }
    let current = true
    const timer = setTimeout(() => {
      void rpc.call('conversations.search', { query: query.slice(0, 200), ...(includeTasks ? { includeTasks } : {}) })
        .catch(() => [])
        .then((found) => {
          if (current) setHits({ query, hits: new Map(found.map((hit) => [hit.conversationId, hit])) })
        })
    }, SEARCH_DELAY_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [rpc, query, includeTasks])
  return hits
}

function Highlighted({ text, query }: { text: string; query: string }) {
  const at = text.toLowerCase().indexOf(query.toLowerCase())
  if (at < 0) return <>{text}</>
  return <>{text.slice(0, at)}<mark>{text.slice(at, at + query.length)}</mark>{text.slice(at + query.length)}</>
}

// Under a project's heading, the primary project goes without saying: only the others it reaches.
export function metaProjects(paths: readonly string[], underProject: boolean): string | null {
  if (!underProject) return projectNames(paths)
  const others = paths.slice(1)
  return others.length > 0 ? `+${others.map(projectName).join('、')}` : null
}

// A saved agent's name stays beside the topic, including when a source mark leads the row.
function ConversationIdentity({ profile }: { profile: Conversation['profile'] }) {
  if (!profile) return null
  return <span className="conversation-identity" title={profile.name} aria-label={`${t('ConversationPeek.agent')}: ${profile.name}`}>
    <span className="conversation-identity-name">{profile.name}</span>
  </span>
}

// The agent by its mark, which reads faster than its name and leaves room for the project; the name
// is its label and tooltip.
// Its agent and projects, then how it stands: while its agent works, what it is on; while it waits
// on the user, what it asked. `heading` is what the group it is listed under is named after, which
// the row leaves out.
// Where it came from, for a row standing apart from its source: 「分叉自「X」」.
function OriginLabel({ label }: { label: string | null }) {
  if (!label) return null
  return <><span className="conversation-row-origin" title={label}>{label}</span>{' · '}</>
}

function ConversationMeta({ conversation, heading = 'none', origin = null }: { conversation: Conversation; heading?: GroupBy; origin?: string | null }) {
  const agent = agentLabel(conversation.agent)
  const activity = conversationActivity(conversation, conversation.agent)
  const state = activity?.detail ?? conversationState(conversation).label
  const paths = conversation.projectGroupPath ? [conversation.projectGroupPath, ...conversation.projectPaths.slice(1)] : conversation.projectPaths
  const projects = metaProjects(paths, heading === 'project')
  const marked = usePreferences((state) => state.projectIconStyle !== 'folder')
  return (
    <>
      <OriginLabel label={origin} />
      {conversation.source && <><span className="conversation-source-info" title={sourceLabel(conversation.source)}>{sourceLabel(conversation.source)}</span><span aria-hidden="true">·</span></>}
      {/* Opened for a chat platform's asker, which the title alone does not say. */}
      {conversation.channel && <><span className="conversation-source-info"><ChannelOrigin conversation={conversation} /></span><span aria-hidden="true">·</span></>}
      {conversation.autoInvestigationId && <span className="conversation-auto-label">{t('AutoInvestigation.automatic')}</span>}
      {/* A saved agent's avatar takes the main icon's place, so its agent's logo shows here; a source's
          icon takes it instead, so a saved agent under a source shows its avatar here. */}
      {heading !== 'agent' && (conversation.source && conversation.profile
        ? <span className="conversation-agent" role="img" aria-label={conversation.profile.name} title={conversation.profile.name}><ProfileAvatar profile={conversation.profile} /></span>
        : (conversation.profile || conversation.source) && <span className="conversation-agent" role="img" aria-label={agent} title={agent}><AgentIcon agent={conversation.agent} /></span>)}
      {projects !== null && <><span className="conversation-projects">{marked && heading !== 'project' && paths[0] && <ProjectIcon path={paths[0]} />}{projects}</span>{' · '}</>}
      <span className="conversation-live" data-state={activity?.state}>{state}</span>
    </>
  )
}

// Only a running team task has a status of its own to show: the rest skip scanning the runs,
// which every store change would repeat for each row.
function useSquadStatus(task: Task) {
  return useCore((s) => task.squadId && task.status === 'running' ? squadStatusLabel(task, latestSquadRun(task.id, s.squadRuns)) : null)
}

// A task's row carries the board's icon, as the sidebar's 任务 entry has it, in the same status ring
// as a conversation's mark; the task's own status is the pill in the meta line.
function TaskMark({ task, conversation }: { task: Task; conversation: Conversation }) {
  const team = useSquadStatus(task)
  const unseen = useCore((s) => Boolean(s.unseen[conversation.id]))
  const glyph = conversationGlyph(conversation, unseen)
  const state = conversationState(conversation)
  const label = glyph === 'unseen' ? t('ConversationStatus.newActivity') : state.label
  const status = (detail: string) => team && glyph === 'idle' ? team : `${team ?? STATUS_LABEL[task.status]} · ${detail}`
  return (
    <span className="agent-status-mark task-mark" data-glyph={glyph} role="img" aria-label={`${t('sidebar.tasks')} · ${status(label)}`} title={status(state.detail ?? label)}>
      <BoardIcon />
      {glyph !== 'idle' && <span className="agent-status-ring" aria-hidden="true" />}
    </span>
  )
}

// As a conversation's, with the task's status between the projects and how its chat stands.
function TaskMeta({ task, conversation, heading = 'none', origin = null }: { task: Task; conversation: Conversation; heading?: GroupBy; origin?: string | null }) {
  const agent = agentLabel(conversation.agent)
  const team = useSquadStatus(task)
  const activity = conversationActivity(conversation, conversation.agent)
  const state = activity?.detail ?? conversationState(conversation).label
  const showActivity = !team || Boolean(activity)
  const projects = metaProjects(task.repos.map((repo) => repo.path), heading === 'project')
  const pullRequest = livePullRequests(usePullRequests(task.id))[0]
  return (
    <>
      <OriginLabel label={origin} />
      {heading !== 'agent' && (conversation.profile
        ? <span className="conversation-agent" role="img" aria-label={conversation.profile.name} title={conversation.profile.name}><ProfileAvatar profile={conversation.profile} /></span>
        : <span className="conversation-agent" role="img" aria-label={agent} title={agent}><AgentIcon agent={conversation.agent} /></span>)}
      {projects !== null && <>{projects}{' · '}</>}
      <span className="status-pill conversation-task-status" data-status={task.status}>{team ?? STATUS_LABEL[task.status]}</span>{(showActivity || pullRequest) && ' · '}
      {pullRequest && <><PullRequestChip link={pullRequest} />{showActivity && ' · '}</>}
      {showActivity && <span className="conversation-live" data-state={activity?.state}>{state}</span>}
    </>
  )
}

// Its members' marks and where it stands; that it is a group chat, its status mark says.
function DiscussionMeta({ discussion, heading = 'none' }: { discussion: Discussion; heading?: GroupBy }) {
  const projects = metaProjects(discussion.projectPaths, heading === 'project')
  return (
    <>
      <DiscussionMarks discussion={discussion} />
      {projects !== null && <>{projects}{' · '}</>}
      <span className="conversation-live">{discussionProgress(discussion)}</span>
    </>
  )
}

// The time, a minute at a time, for how long ago each row last changed.
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

export function ProjectContextMenu({ path, at, conversations, onRename, onClose }: {
  path: string
  at: MenuPoint
  // The plain conversations the project's group holds; tasks and group chats keep their own menus.
  conversations: readonly Conversation[]
  onRename: () => void
  onClose: () => void
}) {
  const [colorOpen, setColorOpen] = useState(false)
  const key = projectColorKey(path)
  const chosen = usePreferences((state) => state.projectColors[key])
  const fallback = defaultProjectColor(path)
  const activeColor = chosen ?? fallback
  const swatch = (color: string) => <span className="project-color-swatch" data-project-color={color} aria-hidden="true" />
  return (
    <ContextMenu at={at} label={t('GitInspector.actionsFor', { value1: projectName(path) })} onClose={onClose}>
      <MenuItem label={t('ConversationList.renameProject')} icon={<PencilIcon />} onSelect={() => {
        onClose()
        onRename()
      }} />
      <MenuSubmenu
        label={t('ProjectColor.label')}
        icon={swatch(activeColor)}
        value={chosen ? t(`ProjectColor.${chosen}`) : t('ProjectColor.default')}
        open={colorOpen}
        onOpen={() => setColorOpen(true)}
        onClose={() => setColorOpen(false)}
      >
        <MenuRadioItem
          label={t('ProjectColor.default')}
          icon={swatch(fallback)}
          checked={!chosen}
          onSelect={() => {
            setProjectColor(path, 'default')
            onClose()
          }}
        />
        {PROJECT_COLORS.map((color) => (
          <MenuRadioItem
            key={color}
            label={t(`ProjectColor.${color}`)}
            icon={swatch(color)}
            checked={chosen === color}
            onSelect={() => {
              setProjectColor(path, color)
              onClose()
            }}
          />
        ))}
      </MenuSubmenu>
      {conversations.length > 0 && <>
        <MenuItem label={t('ConversationActions.archiveAllInProject')} icon={<ArchiveIcon />} onSelect={() => {
          onClose()
          void archiveConversations(conversations.filter((each) => each.archivedAt == null).map((each) => each.id))
        }} />
        <MenuItem label={t('ConversationActions.deleteAllInProject')} icon={<TrashIcon />} danger onSelect={() => {
          onClose()
          void deleteConversations(conversations.map((each) => each.id))
        }} />
      </>}
    </ContextMenu>
  )
}

// kinds: what the list can be kept to, beyond all; the submenu goes when there is only one kind.
function ViewMenu({ at, trigger, archived, kinds, onClose }: { at: MenuPoint; trigger: HTMLElement | null; archived: number; kinds: readonly Kinds[]; onClose: () => void }) {
  const shownKinds = usePreferences((p) => p.conversationKinds)
  const groupBy = usePreferences((p) => p.conversationGroup)
  const savedSort = usePreferences((p) => p.conversationSort)
  const sortBy = savedSort === 'manual' && groupBy !== 'project' ? 'recent' : savedSort
  const showArchived = usePreferences((p) => p.showArchivedConversations)
  const density = usePreferences((p) => p.conversationDensity)
  const [open, setOpen] = useState<'kinds' | 'group' | 'sort' | 'density' | null>(null)
  const closeSubmenu = () => setOpen(null)
  return (
    <ContextMenu at={at} align="end" trigger={trigger} label={t('ConversationList.groupAndSortConversations')} onClose={onClose}>
      {kinds.length > 2 && (
        <MenuSubmenu label={t('ConversationList.show')} value={KINDS_LABEL[shownKinds]} open={open === 'kinds'} onOpen={() => setOpen('kinds')} onClose={closeSubmenu}>
          {kinds.map((value) => (
            <MenuRadioItem
              key={value}
              label={KINDS_LABEL[value]}
              checked={value === shownKinds}
              onSelect={() => {
                setPreference('conversationKinds', value)
                onClose()
              }}
            />
          ))}
        </MenuSubmenu>
      )}
      <MenuSubmenu label={t('ConversationList.groupBy')} value={GROUP_LABEL[groupBy]} open={open === 'group'} onOpen={() => setOpen('group')} onClose={closeSubmenu}>
        {CONVERSATION_GROUPS.map((value) => (
          <MenuRadioItem
            key={value}
            label={GROUP_LABEL[value]}
            checked={value === groupBy}
            onSelect={() => {
              setPreference('conversationGroup', value)
              onClose()
            }}
          />
        ))}
      </MenuSubmenu>
      <MenuSubmenu label={t('ConversationList.sortBy')} value={SORT_LABEL[sortBy]} open={open === 'sort'} onOpen={() => setOpen('sort')} onClose={closeSubmenu}>
        {CONVERSATION_SORTS.filter((value) => value !== 'manual' || groupBy === 'project').map((value) => (
          <MenuRadioItem
            key={value}
            label={SORT_LABEL[value]}
            checked={value === sortBy}
            onSelect={() => {
              setPreference('conversationSort', value)
              onClose()
            }}
          />
        ))}
      </MenuSubmenu>
      <MenuSubmenu label={t('ConversationList.density')} value={DENSITY_LABEL[density]} open={open === 'density'} onOpen={() => setOpen('density')} onClose={closeSubmenu}>
        {CONVERSATION_DENSITIES.map((value) => (
          <MenuRadioItem
            key={value}
            label={DENSITY_LABEL[value]}
            checked={value === density}
            onSelect={() => {
              setPreference('conversationDensity', value)
              onClose()
            }}
          />
        ))}
      </MenuSubmenu>
      {archived > 0 && (
        <>
          <div className="menu-separator" role="separator" />
          <MenuCheckboxItem label={t('ConversationList.showArchived', { archived: archived })} checked={showArchived} onSelect={() => setPreference('showArchivedConversations', !showArchived)} />
        </>
      )}
    </ContextMenu>
  )
}

export function ConversationList() {
  const now = useMinute()
  const conversations = useCore((s) => s.conversations)
  const discussions = useCore((s) => s.discussions)
  const tasks = useCore((s) => s.tasks)
  const selected = useCore((s) => s.selectedConversationId)
  const selectedDiscussion = useCore((s) => s.selectedDiscussionId)
  const selectedTask = useCore((s) => s.selectedId)
  const panes = useSplitPanes()
  // Opening beside the conversation in front: there has to be one, and another to put next to it.
  const splitWith = (conversation: Conversation): 'right' | 'other' | null => {
    const front = section === 'conversations' && selected ? conversations[selected] : undefined
    if (!front || front.id === conversation.id || !canSplit(front) || !canSplit(conversation) || panes?.includes(conversation.id)) return null
    return panes ? 'other' : 'right'
  }
  const section = useCore((s) => s.section)
  const groupBy = usePreferences((p) => p.conversationGroup)
  const savedSort = usePreferences((p) => p.conversationSort)
  const sortBy = savedSort === 'manual' ? 'recent' : savedSort
  const sidebarOrder = usePreferences((p) => p.conversationSidebarOrder)
  // Group chats are listed beside conversations where core runs them, and started tasks where core
  // sends their chats; the view menu can keep to one kind.
  const discussionsSupported = useDiscussionsSupported()
  const tasksListed = useCore((s) => (s.rpc ? attentionSummaryMode(s.rpc) === 'complete' : false))
  const taskRowsSupported = useTaskRowsSupported()
  const kindChoices: readonly Kinds[] = CONVERSATION_KINDS.filter((kind) => (kind !== 'discussions' || discussionsSupported) && (kind !== 'tasks' || tasksListed))
  const savedKinds = usePreferences((p) => p.conversationKinds)
  const kinds = kindChoices.includes(savedKinds) ? savedKinds : 'all'
  // A task's chat is listed as the task's row; a routine's conversation is reached from the
  // routine's history; a group chat member's from the group chat. A delegated agent's is listed
  // only where it explains itself (visibleItems).
  const free = [
    ...Object.values(conversations).filter(listCandidate).map(conversationItem),
    ...(discussionsSupported ? Object.values(discussions).map(discussionItem) : []),
    ...(tasksListed ? Object.values(tasks).flatMap((task) => {
      const conversation = task.conversationId ? conversations[task.conversationId] : undefined
      return conversation ? [taskItem(task, conversation)] : []
    }) : [])
  ].filter((item) => itemShown(item, kinds))
  const byId = new Map(free.map((item) => [item.id, item]))
  const conversationsById = useCore((s) => s.conversations)
  // Oldest first: the first conversation in a project stands for when it was added.
  const projectOrder = Object.values(conversationsById).toSorted((a, b) => a.createdAt - b.createdAt).flatMap((conversation) => conversationProject(conversation) ?? []).join('\n')
  useEffect(() => { if (projectOrder) assignProjectMarks([...new Set(projectOrder.split('\n'))]) }, [projectOrder])
  const showArchived = usePreferences((p) => p.showArchivedConversations)
  const [archivedOpen, setArchivedOpen] = useState(true)
  // Null while the search box is closed. Groups left empty by a search drop out.
  const [query, setQuery] = useState<string | null>(null)
  const needle = query?.trim() ?? ''
  const searching = needle !== ''
  const messageHits = useMessageHits(needle, tasksListed && taskRowsSupported)
  // Null until core has answered this query. Only conversations and tasks' chats are searched by
  // what was said; a hit names the chat, which a task's row holds.
  const hits = messageHits.query === needle ? messageHits.hits : null
  const snippetOf = (item: ListItem) => hits?.get(itemConversation(item)?.id ?? '')?.snippet
  const found = (item: ListItem) => itemMatches(item, needle) || snippetOf(item) !== undefined
  // Pinned agents head the list, each with all that runs as it; the groups hold the rest.
  const profilesSupported = useCore((s) => s.rpc?.features.includes('agent-profiles') ?? false)
  const pinnedIds = usePreferences((p) => p.pinnedAgentIds)
  const profiles = useCore((s) => s.agentProfiles)
  const homesSupported = useAgentHomeSupported()
  const agents = profilesSupported ? pinnedAgents(pinnedIds, profiles) : []
  const homes = new Map(agents.flatMap((profile) => {
    const home = homesSupported ? agentHome(profile, conversations) : null
    return home ? [[profile.id, home] as const] : []
  }))
  // Pinned group chats have a section of their own, under the agents.
  const pinnedDiscussions = arrangePinnedDiscussions(free, { sort: sortBy, query: needle, found })
  const arranged = arrangePinnedAgents(pinnedDiscussions.rest, { agents, homes, sort: sortBy, kinds, showArchived, query: needle, found })
  const sectioned = arranged.agents.length > 0 || pinnedDiscussions.discussions.length > 0
  // Archived ones are out of the list unless asked for in the view menu, then in a group of their
  // own at the end; a search finds them either way.
  const all = arranged.rest.filter((item) => !itemArchived(item))
  const archivedAll = sortItems(arranged.rest.filter(itemArchived), sortBy)
  // The open one, a conversation, a group chat or a task, stays in sight in its group.
  const current = section === 'conversations' ? selected : section === 'discussions' ? selectedDiscussion : section === 'tasks' ? selectedTask : null
  const visible = visibleItems(all, { by: groupBy, selected: current, match: searching ? found : null })
  const grouped = arrangeItems(visible, groupBy, sortBy, { flat: searching })
  const manual = groupBy === 'project' && savedSort === 'manual' && !searching
  const { groups, scopes } = manual ? orderSidebarGroups(grouped, sidebarOrder) : { groups: grouped, scopes: new Map<string, string[]>() }
  const sidebar = useRef<HTMLElement>(null)
  const refocus = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!refocus.current) return
    sidebar.current?.querySelector<HTMLButtonElement>(`[data-sidebar-order-id="${CSS.escape(refocus.current)}"]`)?.focus()
    refocus.current = null
  }, [sidebarOrder])

  const moveRow = (scope: string, id: string, target: string, edge: 'before' | 'after') => {
    const order = scopes.get(scope)
    if (!order) return
    const latest = usePreferences.getState().conversationSidebarOrder
    const child = scope.startsWith('children:') ? scope.slice('children:'.length) : null
    const projects = scope === PROJECT_ORDER_SCOPE
    const saved = projects ? latest.projects : child ? latest.children[child] : latest.rows[scope]
    const moved = moveSidebarItem(saved ?? [], order, id, target, edge, projects ? 'last' : 'first')
    if (!moved) return
    if (projects) setPreference('conversationSidebarOrder', { ...latest, projects: moved })
    else if (child) setPreference('conversationSidebarOrder', { ...latest, children: { ...latest.children, [child]: moved } })
    else setPreference('conversationSidebarOrder', { ...latest, rows: { ...latest.rows, [scope]: moved } })
  }

  const sidebarDrag = useSidebarOrderDrag((source, target) => moveRow(source.scope, source.id, target.id, target.edge))

  // A row dragged onto another project's group changes that project, which the list then re-derives:
  // its old project keeps its remaining rows and drops out once they are gone.
  const moveProjectSupported = useCore((s) => s.rpc?.features.includes('conversation-move-project') ?? false)
  const projectMoveEnabled = moveProjectSupported && groupBy === 'project' && !searching
  // The agent cannot take its session to another folder, so a slip of the mouse would cost it: ask.
  const moveToProject = async (source: ProjectDragSource, project: string) => {
    const confirmed = await askConfirm({
      message: t('ConversationList.moveToProjectConfirm', { value1: source.title, value2: projectName(project) }),
      confirm: t('ConversationList.moveToProject'),
    })
    if (!confirmed) return
    const moved = await perform((rpc) => rpc.call('conversations.moveToProject', { id: source.id, projectPath: project }))
    if (!moved || !manual) return
    const latest = usePreferences.getState().conversationSidebarOrder
    const next = moveSidebarRowToProject(latest, source.scope ?? null, `project:${project}`, source.id)
    if (next !== latest) setPreference('conversationSidebarOrder', next)
  }
  const projectDrag = useSidebarProjectDrag((source, project) => void moveToProject(source, project))
  const sortableProps = (id: string, scope?: string, reveal?: RevealKeyboardMove, split = false, projectMove?: ProjectDragSource) => ({
    draggable: Boolean(scope) || split || Boolean(projectMove),
    'data-sidebar-order-id': scope ? id : undefined,
    'aria-keyshortcuts': scope ? 'Alt+ArrowUp Alt+ArrowDown' : undefined,
    onKeyDown: scope ? (event: KeyboardEvent<HTMLButtonElement>) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      const move = sidebarKeyboardMove(scopes.get(scope) ?? [], id, event.key === 'ArrowDown' ? 1 : -1)
      if (!move) return
      event.preventDefault()
      // Reveal both affected positions so a step across a fold is visible.
      reveal?.(move.target, move.revealThrough)
      refocus.current = id
      moveRow(scope, id, move.target, move.edge)
    } : undefined,
    onDragStart: scope || split || projectMove ? (event: DragEvent<HTMLButtonElement>) => {
      if (split) startConversationDrag(event.dataTransfer, id)
      else {
        event.dataTransfer.setData('application/x-antumi-sidebar-row', id)
        event.dataTransfer.effectAllowed = 'move'
      }
      if (projectMove) {
        event.dataTransfer.setData('application/x-antumi-conversation-project', projectMove.id)
        projectDrag.start(projectMove)
      }
      if (scope) sidebarDrag.start({ scope, id })
    } : undefined,
    onDragEnd: scope || split || projectMove ? () => {
      if (split) endConversationDrag()
      sidebarDrag.finish()
      projectDrag.finish()
    } : undefined,
  })
  // A delegated member under a pinned agent shows as it would in a project's group.
  const agentEntries = searching ? arranged.agents : arranged.agents.map((entry) => ({ ...entry, items: pinnedAgentRows(entry.items, current) }))
  const agentFamilies = new Map(agentEntries.map((entry) => [entry.profile.id, pinnedAgentFamilies(entry.items, { sort: sortBy, searching })]))
  const agentRowCount = [...agentFamilies.values()].reduce((count, families) => count + families.filter((family) => !itemArchived(family.item)).length, 0)
  const rowCount = groups.reduce((count, group) => count + group.families.length, agentRowCount + pinnedDiscussions.discussions.length)
  const archived = searching ? archivedAll.filter(found) : showArchived ? archivedAll : []
  // A family (a row with what came from it) stays folded until the user opens it.
  const expandedFamilies = usePreferences((p) => p.expandedConversationFamilies)
  const toggleFamily = (id: string) => {
    const { conversations, tasks } = useCore.getState()
    // Forget rows that are gone, so the list does not grow forever.
    const kept = expandedFamilies.filter((each) => each !== id && (conversations[each] || tasks[each]))
    setPreference('expandedConversationFamilies', expandedFamilies.includes(id) ? kept : [...kept, id])
  }
  const openTarget = (target: OriginTarget) => target.kind === 'task' ? selectTask(target.id, 'chat') : selectConversation(target.id)
  // A search opens every group, so nothing it found is folded away.
  const folded = usePreferences((p) => p.foldedConversationGroups)
  const foldKey = (key: string) => `${groupBy}:${key}`
  const legacyFoldKey = (group: ItemGroup) => group.project && group.label !== null ? foldKey(`group:${group.label}`) : undefined
  const wasFolded = (group: ItemGroup) => {
    const legacy = legacyFoldKey(group)
    return folded.includes(foldKey(group.key)) || (legacy !== undefined && folded.includes(legacy))
  }
  const toggleFold = (group: ItemGroup) => {
    const id = foldKey(group.key)
    const legacy = legacyFoldKey(group)
    const next = new Set(folded)
    // Carry over a saved fold by name for groups that now have their own path keys.
    if (legacy && next.delete(legacy)) {
      for (const other of groups) {
        if (legacyFoldKey(other) === legacy) next.add(foldKey(other.key))
      }
    }
    if (!next.delete(id)) next.add(id)
    setPreference('foldedConversationGroups', [...next])
  }
  // How many rows each group shows beyond the first few; a search shows every row anyway.
  const [limits, setLimits] = useState<Record<string, number>>({})
  const limitOf = (key: string) => searching ? Infinity : limits[foldKey(key)] ?? GROUP_LIMIT
  const showMore = (key: string) => setLimits((current) => ({ ...current, [foldKey(key)]: limitOf(key) + GROUP_LIMIT }))
  const showLess = (key: string) => setLimits(({ [foldKey(key)]: _gone, ...rest }) => rest)
  const [menu, setMenu] = useState<{ id: string; at: MenuPoint } | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])
  const [viewAt, setViewAt] = useState<MenuPoint | null>(null)
  const closeView = useCallback(() => setViewAt(null), [])
  const viewButton = useRef<HTMLButtonElement>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [projectMenu, setProjectMenu] = useState<{ path: string; at: MenuPoint; conversations: Conversation[] } | null>(null)
  const closeProjectMenu = useCallback(() => setProjectMenu(null), [])
  const [renamingProject, setRenamingProject] = useState<string | null>(null)
  const menuItem = menu ? byId.get(menu.id) : undefined
  const menuTarget = menuItem ? originSource(itemOrigin(menuItem), conversations, tasks)?.target : undefined
  const openMenuSource = menuTarget ? () => openTarget(menuTarget) : null
  const density = usePreferences((p) => p.conversationDensity)
  const { peek, rowProps } = useConversationPeek()
  const peekable = peek && !menu && !renamingId ? peek : null
  const peekedItem = peekable ? byId.get(peekable.id) : undefined
  // A task's row peeks at its chat, which is what the row's activity is about.
  const peeked = peekedItem && peekedItem.kind !== 'discussion' ? peekedItem.conversation : undefined
  const peekedDiscussion = peekedItem?.kind === 'discussion' ? peekedItem.discussion : undefined
  const openMenu = (id: string) => (event: MouseEvent<HTMLElement>) => {
    event.preventDefault()
    setMenu({ id, at: menuPoint(event) })
  }

  // heading: what the group the row is listed under is named after (its primary project, its agent).
  const originText = (place: RowPlace) => place.relation ? null : originSource(place.origin, conversations, tasks)?.label ?? null

  const conversationRow = (conversation: Conversation, heading: GroupBy, place: RowPlace) => {
    const hit = searching ? hits?.get(conversation.id) : undefined
    const snippet = hit?.snippet
    const origin = originText(place)
    // A row that stands for itself carries its own project (null when it has none, as in 无项目); one
    // listed under a pinned agent belongs to that agent, and a task's or a group chat's chat has its
    // project where the task or chat stands.
    const projectMove = place.project !== undefined && projectMoveEnabled && !place.underAgent && checkMoveConversationProject(conversation) === null
      ? { id: conversation.id, title: conversation.title, project: place.project, ...(place.orderScope ? { scope: place.orderScope } : {}) }
      : undefined
    return renamingId === conversation.id
        ? <div className="task-row conversation-row" data-renaming>
          <ConversationMark conversation={conversation} />
          <span className="conversation-row-title">
            {!place.underAgent && <ConversationIdentity profile={conversation.profile} />}
            <TitleEditor title={conversation.title} label={t('ConversationList.conversationTitle')} onSave={(title) => void renameConversation(conversation.id, title)} onDone={() => setRenamingId(null)} />
          </span>
          <span className="task-row-meta" data-source={Boolean(conversation.source || conversation.channel) || undefined}><ConversationMeta conversation={conversation} heading={heading} origin={origin} /></span>
        </div>
        : <button
          type="button"
          className="task-row conversation-row"
          data-conversation-id={conversation.id}
          data-menu-open={menu?.id === conversation.id || undefined}
          aria-current={section === 'conversations' && selected === conversation.id}
          {...rowProps(conversation.id)}
          {...sortableProps(conversation.id, place.orderScope, place.revealKeyboardMove, canSplit(conversation), projectMove)}
          // ⌘-click opens it beside the one in front, as a link opens in a new tab.
          onClick={(event) => {
            if (hit) requestChatFind(conversation.id, needle, hit.message)
            if (hasPrimaryModifier(event) && splitWith(conversation)) openBeside(conversation.id)
            else selectConversation(conversation.id)
          }}
          onContextMenu={openMenu(conversation.id)}
        >
          <ConversationMark conversation={conversation} />
          <span className="conversation-row-title">
            {!place.underAgent && <ConversationIdentity profile={conversation.profile} />}
            <span className="task-row-title">{conversation.title}</span><SourceCommentBadge target={{ kind: 'conversation', id: conversation.id }} />
            <PluginBadges kind="conversation" id={conversation.id} />
            <RowLineage place={place} />
          </span>
          <span className="conversation-trailing">
            <span className="conversation-trailing-top">
              {panes?.includes(conversation.id)
                ? <span className="pane-chip" data-active={selected === conversation.id} aria-label={t('ConversationList.inPane', { value1: panes.indexOf(conversation.id) + 1 })}>{panes.indexOf(conversation.id) + 1}</span>
                : <Age at={conversation.updatedAt} now={now} />}
              <FamilyFold place={place} />
            </span>
            {conversation.context && <ContextUsage context={conversation.context} showTokens shape="meter" />}
          </span>
          <span className="task-row-meta" data-source={Boolean(conversation.source || conversation.channel) || undefined}><ConversationMeta conversation={conversation} heading={heading} origin={origin} /></span>
          {snippet && <span className="conversation-snippet"><Highlighted text={snippet} query={needle} /></span>}
        </button>
  }

  // A group chat opens its page: it is not dragged into a split, as its members' conversations are not.
  const discussionRow = (discussion: Discussion, heading: GroupBy, place: RowPlace) => (
    renamingId === discussion.id
        ? <div className="task-row conversation-row" data-renaming>
          <DiscussionMark discussion={discussion} />
          <TitleEditor title={discussion.title} label={t('DiscussionView.groupChatTitle')} onSave={(title) => void renameDiscussion(discussion.id, title)} onDone={() => setRenamingId(null)} />
          <span className="task-row-meta"><DiscussionMeta discussion={discussion} heading={heading} /></span>
        </div>
        : <button
          type="button"
          className="task-row conversation-row"
          data-discussion-id={discussion.id}
          data-menu-open={menu?.id === discussion.id || undefined}
          aria-current={section === 'discussions' && selectedDiscussion === discussion.id}
          {...rowProps(discussion.id)}
          {...sortableProps(discussion.id, place.orderScope, place.revealKeyboardMove)}
          onClick={() => selectDiscussion(discussion.id)}
          onContextMenu={openMenu(discussion.id)}
        >
          <DiscussionMark discussion={discussion} />
          <span className="task-row-title">{discussion.title}</span>
          <Age at={discussion.updatedAt} now={now} />
          <span className="task-row-meta"><DiscussionMeta discussion={discussion} heading={heading} /></span>
        </button>
  )

  // A task's row opens the task on its chat, where the task's own header and toolbar are; it is not
  // dragged into a split, as its chat cannot stand beside a conversation.
  const taskRow = (task: Task, conversation: Conversation, heading: GroupBy, place: RowPlace) => {
    const hit = searching ? hits?.get(conversation.id) : undefined
    const snippet = hit?.snippet
    const origin = originText(place)
    return renamingId === task.id
        ? <div className="task-row conversation-row" data-renaming>
          <TaskMark task={task} conversation={conversation} />
          <span className="conversation-row-title">
            <TitleEditor title={task.title} label={t('NewTaskDialog.taskTitle')} onSave={(title) => saveTaskText(task.id, 'title', title)} onDone={() => setRenamingId(null)} />
          </span>
          <span className="task-row-meta"><TaskMeta task={task} conversation={conversation} heading={heading} origin={origin} /></span>
        </div>
        : <button
          type="button"
          className="task-row conversation-row"
          data-task-id={task.id}
          data-menu-open={menu?.id === task.id || undefined}
          aria-current={section === 'tasks' && selectedTask === task.id}
          {...rowProps(task.id)}
          {...sortableProps(task.id, place.orderScope, place.revealKeyboardMove)}
          onClick={() => {
            if (hit) requestChatFind(conversation.id, needle, hit.message)
            selectTask(task.id, 'chat')
          }}
          onContextMenu={openMenu(task.id)}
        >
          <TaskMark task={task} conversation={conversation} />
          <span className="conversation-row-title">
            <span className="task-row-title">{task.title}</span><SourceCommentBadge target={{ kind: 'task', id: task.id }} />
            <PluginBadges kind="task" id={task.id} />
            <RowLineage place={place} />
          </span>
          <span className="conversation-trailing">
            <span className="conversation-trailing-top"><Age at={Math.max(task.updatedAt, conversation.updatedAt)} now={now} /><FamilyFold place={place} /></span>
            {conversation.context && <ContextUsage context={conversation.context} showTokens shape="meter" />}
          </span>
          <span className="task-row-meta"><TaskMeta task={task} conversation={conversation} heading={heading} origin={origin} /></span>
          {snippet && <span className="conversation-snippet"><Highlighted text={snippet} query={needle} /></span>}
        </button>
  }

  // A family's root carries its fold for keyboards beside the row, never inside it: the row is a button
  // too. It stays out of sight, and shows its focus on the counts the mouse clicks.
  const row = (item: ListItem, heading: GroupBy, place: RowPlace) => {
    const body = item.kind === 'conversation' ? conversationRow(item.conversation, heading, place)
      : item.kind === 'discussion' ? discussionRow(item.discussion, heading, place)
      : taskRow(item.task, item.conversation, heading, place)
    const family = place.family
    const label = t('ConversationList.familyToggle', { value1: itemTitle(item) })
    return <li key={item.id} className={family ? 'conversation-family' : place.child ? 'conversation-family-child' : undefined}
      onKeyDown={family || place.child ? familyKeys(family) : undefined}
      {...(place.orderScope && sidebarDrag.target({ scope: place.orderScope, id: item.id }))}>
      {body}
      {family && <button type="button" className="conversation-family-toggle" aria-expanded={family.expanded} aria-label={label} onClick={family.toggle} />}
    </li>
  }
  const flatRow = (item: ListItem) => row(item, 'none', { origin: itemOrigin(item) })

  // ← and → walk a family as a tree does: → opens a root, then steps to its first child; ← closes
  // an open root, or steps from a child back to its root. Only on the row itself, not while renaming.
  const familyKeys = (family: RowPlace['family']) => (event: KeyboardEvent<HTMLLIElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (!(event.target instanceof HTMLElement) || !event.target.matches('.conversation-row')) return
    const focusRow = (li: Element | null | undefined) => li?.querySelector<HTMLElement>(':scope > .conversation-row')?.focus()
    if (event.key === 'ArrowRight' && family) {
      event.preventDefault()
      if (family.expanded) focusRow(event.currentTarget.nextElementSibling)
      else family.toggle()
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      if (family?.expanded) family.toggle()
      else if (!family) {
        let root = event.currentTarget.previousElementSibling
        while (root && !root.classList.contains('conversation-family')) root = root.previousElementSibling
        focusRow(root)
      }
    }
  }

  // A family is its root, then what came from it: all of it when opened, else only what waits on
  // the user or is open. A child names the root's side of the relation; one drawn from a sibling
  // further down names its own source instead.
  // underAgent: the family is listed under its pinned agent.
  const familyRows = (family: LineageNode<ListItem>, heading: GroupBy, underAgent = false, orderScope?: string, revealKeyboardMove?: RevealKeyboardMove, project?: string | null) => {
    const under = underAgent ? { underAgent: true as const } : {}
    const place = { origin: family.origin, orderScope, revealKeyboardMove, project, ...under }
    if (family.children.length === 0) return [row(family.item, heading, place)]
    const expanded = expandedFamilies.includes(family.item.id)
    const rootKey = itemSourceKey(family.item)
    const children = expanded ? family.children : foldedChildren(family, current)
    const childScope = orderScope ? sidebarChildScope(family.item.id) : undefined
    const revealChild: RevealKeyboardMove | undefined = childScope && !expanded ? (target) => {
      if (!children.some((child) => child.item.id === target)) toggleFamily(family.item.id)
    } : undefined
    return [
      row(family.item, heading, { ...place, family: { node: family, expanded, toggle: () => toggleFamily(family.item.id) } }),
      ...children.map((child) => row(child.item, heading, {
        origin: child.origin, orderScope: childScope, revealKeyboardMove: revealChild, child: true, project,
        ...(child.origin?.sourceId === rootKey ? { relation: child.origin.kind } : {}), ...under,
      })),
    ]
  }

  return (
    <nav ref={sidebar} className="conversation-list" data-density={density} aria-label={t('ConversationList.conversations')}>
      <header className="task-list-header">
        <h2 className="sidebar-section-title">
          <span className="sidebar-section-icon"><ChatIcon /></span>
          <span>{t('sidebar.conversations')}</span>
          <span className="count">{rowCount}</span>
        </h2>
        <SidebarSearchToggle
          label={t('ConversationList.searchConversations')}
          query={query}
          onToggle={() => setQuery((current) => (current === null ? '' : null))}
        />
        <button
          ref={viewButton}
          type="button"
          className="icon-button sidebar-tool"
          aria-label={t('ConversationList.groupAndSort')}
          aria-haspopup="menu"
          aria-expanded={viewAt !== null}
          data-tooltip={t('ConversationList.groupAndSort')}
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect()
            setViewAt((current) => (current ? null : { x: box.right, y: box.bottom + 4 }))
          }}
        >
          <SlidersIcon />
        </button>
        <button type="button" className="icon-button task-list-add sidebar-add" aria-label={t('ConversationList.newConversation')} onClick={() => newConversation()}><PlusIcon /></button>
      </header>
      {query !== null && (
        <SidebarSearchField label={t('ConversationList.searchConversations')} placeholder={t('ConversationList.titleProjectNameOrChatContent')} query={query} onChange={setQuery} />
      )}
      {kinds !== 'all' && (
        <p className="conversation-list-filter">
          <span>{KINDS_LABEL[kinds]}</span>
          <button type="button" className="icon-button" aria-label={t('ConversationList.showAllKinds')} data-tooltip={t('ConversationList.showAllKinds')} onClick={() => setPreference('conversationKinds', 'all')}><CloseIcon /></button>
        </p>
      )}
      <div id="sidebar-conversations" className="sidebar-section-content">
      <PinnedAgentSection agents={agentEntries} homes={homes} searching={searching} current={section === 'conversations' ? selected : null} now={now}
        rows={(entry) => (agentFamilies.get(entry.profile.id) ?? []).flatMap((family) => familyRows(family, 'none', true))} />
      <PinnedDiscussionSection discussions={pinnedDiscussions.discussions} searching={searching} current={section === 'discussions' ? selectedDiscussion : null} now={now} />
      {free.length === 0 || (!searching && visible.length === 0 && archivedAll.length === 0) ? sectioned ? null : <p className="task-list-empty">{kinds === 'discussions' ? t('ConversationList.noGroupChatsYet') : kinds === 'tasks' ? t('ConversationList.noStartedTasksYet') : t('ConversationList.noConversationsYetClickAtTheTopRight')}</p> :
        visible.length === 0 && archived.length === 0 ? sectioned ? null : hits && <p className="task-list-empty">{tr('ConversationList.noConversationsMatch', { needle: needle })}</p> :
        groups.map((group) => {
          if (group.label === null) return <ul key={group.key}>{group.families.map((family) => row(family.item, 'none', { origin: family.origin }))}</ul>
          const mark = groupMark(group, groupBy)
          const isFolded = !searching && wasFolded(group)
          const orderScope = manual && group.project ? group.key : undefined
          const projectRow = { scope: PROJECT_ORDER_SCOPE, id: group.key }
          const limit = limitOf(group.key)
          const families = shownFamilies(group.families, current, limit)
          const revealKeyboardMove: RevealKeyboardMove | undefined = orderScope ? (_target, through) => {
            if (through < limit) return
            const next = Math.ceil((through + 1) / GROUP_LIMIT) * GROUP_LIMIT
            setLimits((saved) => ({ ...saved, [foldKey(group.key)]: next }))
          } : undefined
          // A whole project group takes a dropped row, heading and empty space alike; a group without a
          // project, as under a pinned agent or 无项目, has nowhere to move it to.
          const drop = projectMoveEnabled && group.project ? projectDrag.target(group.project) : {}
          // Rows in a project group carry its path; rows in 无项目 carry null and may move to any project.
          const rowProject = projectMoveEnabled ? (group.project ?? (group.key === 'pinned' ? undefined : null)) : undefined
          return <section key={group.key} className="conversation-group" data-tree={mark ? '' : undefined} aria-label={group.label} {...drop}>
            <h3 className="conversation-group-title" {...(orderScope && sidebarDrag.target(projectRow))}>
              {group.project && renamingProject === group.project
                ? <TitleEditor title={projectName(group.project)} label={t('ConversationList.projectName')} maxLength={MAX_PROJECT_NAME} onSave={(name) => group.project && renameProject(group.project, name)} onDone={() => setRenamingProject(null)} />
                : <button
                  type="button"
                  className="conversation-group-fold"
                  aria-expanded={!isFolded}
                  {...(orderScope && sortableProps(group.key, PROJECT_ORDER_SCOPE))}
                  onClick={() => toggleFold(group)}
                  onContextMenu={group.project ? (event) => {
                    event.preventDefault()
                    if (group.project) setProjectMenu({ path: group.project, at: menuPoint(event), conversations: group.items.flatMap((item) => item.kind === 'conversation' && !item.conversation.parentConversationId && !item.conversation.squadRunId && !item.conversation.discussionId ? [item.conversation] : []) })
                  } : undefined}
                >
                  {mark ? <span className="conversation-group-mark">{mark}</span> : <ChevronDownIcon />}
                  <span className="conversation-group-label" title={group.project}>{group.label}</span>
                  <span className="count">{group.families.length}</span>
                  {isFolded && <ConversationGroupActivity items={group.items} />}
                  {mark && <ChevronDownIcon />}
                </button>}
              {group.project && renamingProject !== group.project && (
                <button
                  type="button"
                  className="icon-button conversation-group-new sidebar-add"
                  aria-label={t('ConversationList.newConversationIn', { value1: group.label })}
                  title={t('ConversationList.newConversationIn', { value1: group.label })}
                  onClick={() => group.project && void newConversationInProject(group.project)}
                >
                  <PlusIcon />
                </button>
              )}
            </h3>
            {!isFolded && <ul>
              {families.flatMap((family) => familyRows(family, group.key === 'pinned' ? 'none' : groupBy, false, orderScope, revealKeyboardMove, rowProject))}
              {!searching && group.families.length > GROUP_LIMIT && (() => {
                const hidden = group.families.length - families.length
                const more = limit > GROUP_LIMIT
                return (
                  <li className="conversation-group-more-row">
                    {hidden > 0 && (
                      <button type="button" className="conversation-group-more" onClick={() => showMore(group.key)}>
                        {t('ConversationList.showMore', { hidden })}
                        <ChevronDownIcon />
                      </button>
                    )}
                    {more && (
                      <button type="button" className="conversation-group-more" data-beside={hidden > 0 || undefined} aria-expanded onClick={() => showLess(group.key)}>
                        {t('ConversationList.showLess')}
                        {hidden === 0 && <ChevronDownIcon />}
                      </button>
                    )}
                  </li>
                )
              })()}
            </ul>}
          </section>
        })}
      {archived.length > 0 && (
        <section className="conversation-group conversation-archive" aria-label={t('ConversationList.archived')}>
          <h3 className="conversation-group-title">
            <button type="button" className="conversation-group-fold" aria-expanded={searching || archivedOpen} onClick={() => setArchivedOpen(!archivedOpen)}>{tr('ConversationList.archived_718', { value1: <ChevronDownIcon />, value2: <span className="count">{archived.length}</span> })}</button>
          </h3>
          {(searching || archivedOpen) && <ul>{archived.map(flatRow)}</ul>}
        </section>
      )}
      </div>
      {peekable && peeked && <ConversationPeek conversation={peeked} row={peekable.row} />}
      {peekable && peekedDiscussion && <DiscussionPeek discussion={peekedDiscussion} row={peekable.row} />}
      {viewAt && <ViewMenu at={viewAt} trigger={viewButton.current} archived={free.filter(itemArchived).length} kinds={kindChoices} onClose={closeView} />}
      {projectMenu && (
        <ProjectContextMenu
          path={projectMenu.path}
          at={projectMenu.at}
          conversations={projectMenu.conversations}
          onRename={() => setRenamingProject(projectMenu.path)}
          onClose={closeProjectMenu}
        />
      )}
      {menu && menuItem?.kind === 'conversation' && (
        <ConversationContextMenu
          conversation={menuItem.conversation}
          at={menu.at}
          onClose={closeMenu}
          onRename={() => setRenamingId(menuItem.id)}
          onHandoff={() => beginHandoff(menuItem.conversation)}
          split={splitWith(menuItem.conversation)}
          onOpenSource={openMenuSource}
        />
      )}
      {menu && menuItem?.kind === 'discussion' && (
        <DiscussionContextMenu discussion={menuItem.discussion} at={menu.at} onClose={closeMenu} onRename={() => setRenamingId(menuItem.id)} />
      )}
      {menu && menuItem?.kind === 'task' && (
        <TaskContextMenu task={menuItem.task} chat={menuItem.conversation} at={menu.at} onClose={closeMenu} onRename={() => setRenamingId(menuItem.id)} onOpenSource={openMenuSource} />
      )}
    </nav>
  )
}
