import { getLocale, t, tr } from '../i18n'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type RefObject, type HTMLAttributes } from 'react'
import type { EditorView } from '@codemirror/view'
import { agentDescriptor, forChannels, canDelegate, takesWork, PluginMentionResolved, PluginMentionResults } from '@antumi/protocol'
import type { AgentKind, AgentProfile, DelegationTarget, SquadCallTarget, PluginMentionItem, ProjectFileMatch, RpcParams } from '@antumi/protocol'
import { ALL_GROUPS, type GroupFilter } from '../agent-groups'
import { useCore, useFileMentionsSupported } from '../core-store'
import { attachPluginText } from '../composer-files'
import { isPluginMentionGroup, pluginMentionOrigin, pluginMentionResolve, pluginMentionSearch, pluginMentionTabs, type PluginMentionTab } from '../plugin-mention-sources'
import { fileTarget, insertMention, matchConversations, matchProjects, matchesMentionAgent, mentionAgentQuery, mentionGroupName, mentionQuery, partitionMentionAgents, placeMention, type MentionAgentItem, type MentionedText, type MentionTarget } from '../chat-mentions'
import type { SetText } from './ChatMentionField'
import { projectName } from './ProjectPicker'
import { baseName } from '../file-tree-rows'
import { AgentAvatar } from './AgentAvatar'
import { AgentIcon, ChatIcon, FolderIcon, PuzzleIcon, SquadIcon } from './icons'
import { FileTypeIcon } from './FileTypeIcon'
import { isDarkTheme, onThemeChange } from '../appearance'
import { agentLabel } from '../labels'
import { usePreferences } from '../preferences'
import { useNow } from '../usage-format'
import { delegationQuotaText } from './AgentQuota'
import './chat-mention-menu.css'

// Long enough that a word typed at speed asks once.
const SEARCH_DELAY_MS = 80
// A plugin's search can start its process: a little longer, so a word typed at speed asks once.
const PLUGIN_SEARCH_DELAY_MS = 200

type InputProps = Pick<HTMLAttributes<HTMLDivElement>, 'aria-autocomplete' | 'aria-expanded' | 'aria-controls' | 'aria-activedescendant'> & {
  input: RefObject<EditorView | null>
  onSelectionChange: () => void
}

// `opens`: what Tab puts after the @ to look inside a folder, its path under its project.
type BuiltInGroup = 'files' | 'projects' | 'profiles' | 'conversations' | 'squads'
// A plugin's source is a category of its own, `plugin:<plugin>:<source>`.
type MentionGroup = BuiltInGroup | `plugin:${string}`
type PluginPick = { tab: PluginMentionTab; item: PluginMentionItem }
type MentionEntry = { key: string; group: MentionGroup; plugin?: PluginPick; target: MentionTarget | null; name: string; detail: string; opens: string | null; icon: ReactNode; disabled?: boolean; section?: string; badge?: string }
type MentionSectionGroup = { id: string; label: string; rows: { entry: MentionEntry; index: number }[] }
const NO_FILES: readonly ProjectFileMatch[] = []
const NO_TARGETS: readonly DelegationTarget[] = []
const NO_TEAMS: readonly SquadCallTarget[] = []

function fileEntry(match: ProjectFileMatch, cwd: string | null, manyRoots: boolean, dark: boolean): MentionEntry {
  const folder = match.relative.includes('/') ? match.relative.slice(0, match.relative.lastIndexOf('/')) : ''
  const detail = manyRoots ? [projectName(match.root), folder].filter(Boolean).join('/') : folder
  const opens = match.kind === 'directory' ? `${match.relative}/` : null
  return { key: `file:${match.path}`, group: 'files', target: fileTarget(match, cwd), name: baseName(match.relative), detail, opens,
    icon: <FileTypeIcon path={match.path} directory={match.kind === 'directory'} dark={dark} /> }
}

function MentionOption({ entry, id, active, onHover, onPick }: {
  entry: MentionEntry
  id: string
  active: boolean
  onHover: () => void
  onPick: () => void
}) {
  const row = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (active) row.current?.scrollIntoView({ block: 'nearest' })
  }, [active])
  return (
    <li
      ref={row}
      id={id}
      role="option"
      aria-selected={active}
      aria-disabled={entry.disabled || undefined}
      className="chat-mention-option"
      data-detail={Boolean(entry.detail) || undefined}
      data-badge={Boolean(entry.badge) || undefined}
      title={[entry.section ? `${entry.section} · ${entry.name}` : entry.name, entry.detail].filter(Boolean).join('\n')}
      // Keeps the focus in the input, which goes on taking the keys.
      onMouseDown={(event) => event.preventDefault()}
      // Only a pointer that moves picks a row, as in the command menu.
      onMouseMove={(event) => {
        if (!active && (event.movementX !== 0 || event.movementY !== 0)) onHover()
      }}
      onClick={onPick}
    >
      <span className="chat-mention-option-icon" data-reference-kind={entry.target?.kind} aria-hidden="true">{entry.icon}</span>
      <span className={`chat-mention-option-name${entry.group === 'files' || entry.group === 'projects' ? ' mono' : ''}`}>{entry.name}{entry.target?.kind === 'directory' ? '/' : ''}</span>
      {entry.detail && <span className="chat-mention-option-description">{entry.detail}</span>}
      {entry.badge && <span className="chat-mention-option-badge">{entry.badge}</span>}
    </li>
  )
}

// Agents, files, projects and conversations matching the @word above the input. Enter puts the
// one picked in as a mention, its icon and short name, written out for the agent as the message goes
// (see writeMentions); Tab on a folder opens it to pick inside, and elsewhere picks too; Esc puts
// the list away until the text changes.
type MentionKeyEvent = Pick<KeyboardEvent<HTMLElement>, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'preventDefault'> & {
  nativeEvent: Pick<KeyboardEvent<HTMLElement>['nativeEvent'], 'isComposing' | 'keyCode'>
}

export function useChatMentionMenu({ value, setText, setValue, roots, cwd, agent, conversationId, draft, input: externalInput, suppressed = false }: {
  conversationId?: string
  draft?: RpcParams<'conversations.mentionTargets'>
  value: MentionedText
  setText: SetText
  setValue: (value: MentionedText) => void
  // The folders the agent works in, its working folder first.
  roots: readonly string[]
  cwd: string | null
  agent: AgentKind | null
  input?: RefObject<EditorView | null>
  suppressed?: boolean
}): {
  menu: ReactNode
  inputProps: InputProps
  onKeyDown: (event: MentionKeyEvent) => boolean
  caret: number
} {
  const listId = useId()
  const { text } = value
  const fallbackInput = useRef<EditorView>(null)
  const input = externalInput ?? fallbackInput
  const [caret, setCaret] = useState(() => text.length)
  // Where the caret goes once a pick's text is in the input.
  const placed = useRef<number | null>(null)
  const [highlight, setHighlight] = useState(0)
  const [closedAt, setClosedAt] = useState<string | null>(null)
  const [group, setGroup] = useState<MentionGroup | null>(null)
  const [agentGroupFilter, setAgentGroupFilter] = useState<GroupFilter>(ALL_GROUPS)
  const fileMentions = useFileMentionsSupported()
  const rpc = useCore((s) => s.rpc)
  const conversations = useCore((s) => s.conversations)
  const readHistory = useCore((s) => s.chatSettings?.readHistory === true)
  const references = Boolean(rpc?.features.includes('conversation-references') && readHistory)
  const profiles = useCore((s) => s.agentProfiles)
  const agentGroups = useCore((s) => s.agentGroups)
  const conversation = useCore((s) => conversationId ? s.conversations[conversationId] : null)
  const tasks = useCore((state) => state.tasks)
  const draftSupported = Boolean(draft && agent && agentDescriptor(agent).capabilities.antumiMcp !== false && rpc?.features.includes('draft-mention-targets'))
  const eligible = conversation ? canDelegate(conversation, Boolean(conversation.taskId && tasks[conversation.taskId]?.squadId), conversation.profile ? profiles[conversation.profile.id] ?? null : null) : draftSupported
  const delegates = Boolean(rpc?.features.includes('agent-profiles') && eligible)
  const teamsSupported = Boolean(rpc?.features.includes('squad-calls') && eligible)
  const directSupported = delegates && Boolean(rpc?.features.includes('direct-agent-calls'))
  // Each `@` source of an enabled plugin is a category of its own, after the built-in ones. Picking one
  // of its items attaches its text as pasted text, which a core without pasted text cannot keep.
  const pluginsList = useCore((s) => s.plugins)
  const pluginsOn = Boolean(rpc?.features.includes('plugin-mentions') && rpc.features.includes('pasted-text'))
  const pluginTabs = useMemo(() => pluginsOn ? pluginMentionTabs(pluginsList, getLocale()) : [], [pluginsOn, pluginsList, getLocale()])
  const supported = (fileMentions || references || delegates || teamsSupported || pluginTabs.length > 0) && agent !== null
  const draftProfileId = draft?.profileId
  const draftMode = draft?.permissionMode
  const draftBypass = draft?.allowBypass
  const targetKey = JSON.stringify([conversationId, draftProfileId, draftMode, draftBypass])
  const [targetResult, setTargetResult] = useState<{ key: string; agents: readonly DelegationTarget[]; squads: readonly SquadCallTarget[] } | null>(null)
  const targets = targetResult?.key === targetKey ? targetResult.agents : NO_TARGETS
  const teams = targetResult?.key === targetKey ? targetResult.squads : NO_TEAMS
  const callerProfile = conversation?.profile ?? (draftProfileId ? profiles[draftProfileId] : null)
  const disabledAgents = usePreferences((s) => s.disabledAgents)
  const callable = useMemo(
    () => Object.values(profiles).filter((profile) => delegates && profile.archivedAt === null && !forChannels(profile) && takesWork(profile) && profile.id !== callerProfile?.id
      && !disabledAgents.includes(profile.agent) && (!callerProfile || callerProfile.callableProfiles.includes(profile.id))
      && (!(directSupported || draftSupported) || targets.some((target) => target.profileId === profile.id))),
    [profiles, delegates, callerProfile, disabledAgents, directSupported, draftSupported, targets]
  )
  // What core says of whom it can delegate to: their quota, and the agents called as they are.
  const display = usePreferences((s) => s.usageDisplay)
  const now = useNow(60_000)
  const quotaOf = (target: DelegationTarget | undefined) => target ? delegationQuotaText(target.quota, display, now) : null
  // Less those the user turned off and any a profile already goes by.
  const direct = useMemo(
    () => targets.filter((entry) => entry.profileId === null && !disabledAgents.includes(entry.agent)
      && !callable.some((profile) => profile.name.toLocaleLowerCase() === entry.name.toLocaleLowerCase())),
    [targets, disabledAgents, callable]
  )
  const baseProfileSections = useMemo(
    () => partitionMentionAgents(callable, direct, agentGroups, { ungrouped: t('AgentGroups.ungrouped'), engine: t('AgentProfiles.engine') }),
    [callable, direct, agentGroups, getLocale()]
  )
  const groupedProfiles = baseProfileSections.some((section) => section.label !== null)
  const searchableGroupNames = useMemo(
    () => baseProfileSections.flatMap((section) => mentionGroupName(section) ?? []),
    [baseProfileSections]
  )
  const range = supported
    ? (delegates && groupedProfiles
      ? mentionAgentQuery(
          text,
          Math.min(caret, text.length),
          value.mentions,
          searchableGroupNames,
          (candidate) => baseProfileSections.some((section) => section.items.some((entry) => matchesMentionAgent(entry.item.name, mentionGroupName(section), candidate)))
        )
      : mentionQuery(text, Math.min(caret, text.length), value.mentions))
    : null
  const query = range?.query ?? null
  const rootsKey = roots.join('\0')
  const [fileResult, setFileResult] = useState<{ query: string; roots: string; matches: ProjectFileMatch[] } | null>(null)
  const files = fileResult?.query === query && fileResult.roots === rootsKey ? fileResult.matches : NO_FILES
  const filesLoading = query !== null && fileMentions && Boolean(rpc && rootsKey) && (fileResult?.query !== query || fileResult.roots !== rootsKey)
  const [projects, setProjects] = useState<string[] | null>(null)
  const dark = useSyncExternalStore(onThemeChange, isDarkTheme, () => false)

  useLayoutEffect(() => {
    if (placed.current === null || !input.current) return
    input.current.dispatch({ selection: { anchor: placed.current } })
    setCaret(placed.current)
    placed.current = null
  }, [value])

  useEffect(() => {
    if (suppressed || query === null || !rpc || !rootsKey || !fileMentions) return
    let current = true
    const timer = setTimeout(() => {
      // Not through perform: a failed search only offers nothing.
      rpc.call('projects.searchFiles', { roots: rootsKey.split('\0'), query }).then(
        (found) => current && setFileResult({ query, roots: rootsKey, matches: found }),
        () => current && setFileResult({ query, roots: rootsKey, matches: [] })
      )
    }, SEARCH_DELAY_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [suppressed, query, rootsKey, rpc, fileMentions])

  const asking = !suppressed && query !== null
  useEffect(() => {
    if (!asking || !rpc || projects !== null) return
    let current = true
    rpc.call('projects.recent', {}).then((found) => current && setProjects(found), () => current && setProjects([]))
    return () => { current = false }
  }, [asking, rpc, projects])

  useEffect(() => {
    if (!asking || !rpc || (!conversationId && !draftSupported)) return
    let current = true
    const found = conversationId ? Promise.all([
      directSupported ? rpc.call('agentCalls.targets', { id: conversationId }).catch(() => NO_TARGETS) : Promise.resolve(NO_TARGETS),
      teamsSupported ? rpc.call('squadCalls.targets', { id: conversationId }).catch(() => NO_TEAMS) : Promise.resolve(NO_TEAMS)
    ]).then(([agents, squads]) => ({ agents, squads })) : rpc.call('conversations.mentionTargets', { profileId: draftProfileId, permissionMode: draftMode, allowBypass: draftBypass })
    found.then((result) => { if (current) setTargetResult({ key: targetKey, ...result }) }, () => { if (current) setTargetResult({ key: targetKey, agents: [], squads: [] }) })
    return () => { current = false }
  }, [asking, rpc, conversationId, directSupported, teamsSupported, draftSupported, draftProfileId, draftMode, draftBypass, targetKey])

  const profileSections = useMemo(() => {
    if (query === null) return []
    const toEntry = (entry: MentionAgentItem<AgentProfile, DelegationTarget>, sectionLabel: string | null): MentionEntry => {
      if (entry.kind === 'profile') {
        const profile = entry.item
        return {
          key: `profile:${profile.id}`,
          group: 'profiles',
          target: { kind: 'agent', id: profile.id, name: profile.name },
          name: profile.name,
          detail: [profile.description || agentLabel(profile.agent), quotaOf(targets.find((each) => each.profileId === profile.id))].filter(Boolean).join(' · '),
          opens: null,
          icon: <AgentAvatar id={profile.id} />,
          ...(sectionLabel ? { section: sectionLabel } : {})
        }
      }
      const directEntry = entry.item
      // Named in the text only: the agent finds it by name among those antumi_agent_list returns.
      return {
        key: `agent:${directEntry.agent}`,
        group: 'profiles',
        target: null,
        name: directEntry.name,
        detail: [sectionLabel ? null : t('AgentProfiles.engine'), quotaOf(directEntry)].filter(Boolean).join(' · '),
        opens: null,
        icon: <AgentIcon agent={directEntry.agent} />,
        ...(sectionLabel ? { section: sectionLabel } : {})
      }
    }
    return baseProfileSections.map((section) => ({
      id: section.id,
      label: section.label,
      items: section.items
        .filter((entry) => matchesMentionAgent(entry.item.name, mentionGroupName(section), query))
        .map((entry) => toEntry(entry, section.label))
    }))
  }, [baseProfileSections, query, targets, display, now, getLocale()])

  const entries = useMemo(() => {
    if (query === null) return { profiles: [], files: [], projects: [], conversations: [], squads: [] }
    const fileRows = rootsKey ? files.map((match) => fileEntry(match, cwd, roots.length > 1, dark)) : []
    const projectRows = matchProjects(projects ?? [], query).map((projectPath): MentionEntry => ({
      key: `project:${projectPath}`,
      group: 'projects',
      target: { kind: 'project', path: projectPath, relative: null },
      name: projectName(projectPath),
      detail: projectPath,
      opens: null,
      icon: <FolderIcon />
    }))
    const profileRows = profileSections.flatMap((section) => section.items)
    const conversationRows = references ? matchConversations(Object.values(conversations), query, conversationId).map((entry): MentionEntry => ({
      key: `conversation:${entry.id}`, group: 'conversations', target: { kind: 'conversation', id: entry.id, title: entry.title },
      name: entry.title || entry.id.slice(0, 8),
      detail: [agentLabel(entry.agent), ...entry.projectPaths.map(projectName), entry.archivedAt != null ? t('ConversationList.archived') : '', entry.id.slice(0, 8)].filter(Boolean).join(' · '),
      opens: null, icon: <ChatIcon />
    })) : []
    const squadRows = teamsSupported ? teams.filter((entry) => entry.squad.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())).map((entry): MentionEntry => ({
      key: `squad:${entry.squad.id}`, group: 'squads', target: { kind: 'squad', id: entry.squad.id, name: entry.squad.name },
      name: entry.squad.name, disabled: entry.reason !== null, detail: entry.reason ?? [entry.squad.description, entry.squad.members.map((member) => [member.name, delegationQuotaText(entry.quotas.find((quota) => quota.memberId === member.id)?.quota ?? { state: 'unknown', window: null, stale: false }, display, now)].filter(Boolean).join(' ')).join(' · ')].filter(Boolean).join(' · '), opens: null, icon: <SquadIcon />
    })) : []
    return { profiles: profileRows, files: fileRows, projects: projectRows, conversations: conversationRows, squads: squadRows }
  }, [profileSections, teams, teamsSupported, query, files, projects, cwd, rootsKey, roots.length, display, now, conversations, conversationId, references, dark, getLocale()])
  const targetsLoading = asking && targetResult?.key !== targetKey
  const [pluginResult, setPluginResult] = useState<{ key: string; items: readonly PluginMentionItem[]; error: string | null } | null>(null)
  const pluginKeyOf = (tab: PluginMentionTab) => query === null ? null : `${tab.group}\0${conversationId ?? ''}\0${query}`
  const pluginAnswer = (tab: PluginMentionTab) => pluginResult !== null && pluginResult.key === pluginKeyOf(tab) ? pluginResult : null
  const tabs: { id: MentionGroup; label: string; loading: boolean; count: number | null; owner?: string }[] = [
    ...(delegates ? [{ id: 'profiles' as const, label: t('AgentProfiles.title'), loading: targetsLoading && (directSupported || draftSupported), count: entries.profiles.length }] : []),
    ...(teamsSupported ? [{ id: 'squads' as const, label: t('TeamCalls.title'), loading: targetsLoading, count: entries.squads.length }] : []),
    { id: 'files', label: t('ChatMentionMenu.files'), loading: filesLoading, count: entries.files.length },
    { id: 'projects', label: t('ChatMentionMenu.projects'), loading: projects === null, count: entries.projects.length },
    ...(references ? [{ id: 'conversations' as const, label: t('ChatMentionMenu.conversations'), loading: false, count: entries.conversations.length }] : []),
    // Only the one being looked at is searched, so the others show no count.
    ...pluginTabs.map((tab) => {
      const answer = pluginAnswer(tab)
      return { id: tab.group, label: tab.label, owner: tab.pluginName, loading: group === tab.group && answer === null, count: answer && !answer.error ? answer.items.length : null }
    })
  ]
  const preferred: BuiltInGroup = delegates && (callable.length || direct.length || targetsLoading) ? 'profiles' : rootsKey ? 'files' : 'projects'
  // Until the user picks a category, one with something for what they typed rather than an empty one.
  const fallback = !query || entries[preferred].length > 0 ? preferred : tabs.find((tab) => !isPluginMentionGroup(tab.id) && entries[tab.id].length > 0)?.id ?? preferred
  const selectedGroup = tabs.some((tab) => tab.id === group) && group !== null ? group : fallback
  const activePlugin = pluginTabs.find((tab) => tab.group === selectedGroup) ?? null
  const activeAnswer = activePlugin ? pluginAnswer(activePlugin) : null
  const searchKey = activePlugin ? pluginKeyOf(activePlugin) : null
  useEffect(() => {
    if (suppressed || !activePlugin || searchKey === null || query === null || !rpc) return
    let current = true
    // A newer word supersedes an older one: its answer is dropped, and core drops one not yet started.
    const timer = setTimeout(() => {
      rpc.call('plugins.mention', pluginMentionSearch(activePlugin, query, conversationId, getLocale())).then((answer) => {
        if (!current) return
        const results = PluginMentionResults.safeParse(answer)
        setPluginResult({ key: searchKey, items: results.success ? results.data.items : [], error: results.success ? null : t('PluginMention.badAnswer') })
      }, (error: unknown) => {
        if (current) setPluginResult({ key: searchKey, items: [], error: error instanceof Error ? error.message : String(error) })
      })
    }, PLUGIN_SEARCH_DELAY_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [suppressed, activePlugin, searchKey, query, rpc, conversationId])
  const pluginRows = useMemo(() => activePlugin && activeAnswer ? activeAnswer.items.map((item): MentionEntry => ({
    key: `${activePlugin.group}:${item.id}`, group: activePlugin.group, plugin: { tab: activePlugin, item }, target: null,
    name: item.title, detail: item.subtitle ?? '', opens: null, icon: <PuzzleIcon />
  })) : [], [activePlugin, activeAnswer])
  const showGroupFilter = selectedGroup === 'profiles' && groupedProfiles && baseProfileSections.length > 1
  const activeAgentGroup = showGroupFilter && baseProfileSections.some((section) => section.id === agentGroupFilter) ? agentGroupFilter : ALL_GROUPS
  const groupFilters = showGroupFilter
    ? [
        { id: ALL_GROUPS, label: t('AgentGroups.all'), count: entries.profiles.length },
        ...profileSections.flatMap((section) => section.label ? [{ id: section.id, label: section.label, count: section.items.length }] : [])
      ]
    : []
  const { shown, shownSections } = useMemo<{ shown: MentionEntry[]; shownSections: MentionSectionGroup[] | null }>(() => {
    if (selectedGroup !== 'profiles' || !groupedProfiles) {
      return { shown: isPluginMentionGroup(selectedGroup) ? pluginRows : entries[selectedGroup], shownSections: null }
    }
    if (activeAgentGroup !== ALL_GROUPS) {
      return {
        shown: profileSections.find((section) => section.id === activeAgentGroup)?.items ?? [],
        shownSections: null
      }
    }
    const matched = profileSections.flatMap((section) => section.items.length > 0 && section.label !== null
      ? [{ id: section.id, label: section.label, items: section.items }]
      : [])
    const showRowBadge = matched.length > 1
    const flat: MentionEntry[] = []
    const sections: MentionSectionGroup[] = matched.map((section) => ({
      id: section.id,
      label: section.label,
      rows: section.items.map((item) => {
        const entry = showRowBadge ? { ...item, badge: section.label } : item
        const index = flat.length
        flat.push(entry)
        return { entry, index }
      })
    }))
    return { shown: flat, shownSections: sections }
  }, [selectedGroup, groupedProfiles, entries, activeAgentGroup, profileSections, pluginRows])
  const loading = tabs.find((tab) => tab.id === selectedGroup)?.loading ?? false
  const open = !suppressed && range !== null && text !== closedAt
  const active = Math.min(highlight, Math.max(0, shown.length - 1))
  useEffect(() => setHighlight(0), [query])
  useEffect(() => { setResolveError(null) }, [query, selectedGroup])
  useEffect(() => {
    if (query !== null) return
    setGroup(null)
    setAgentGroupFilter(ALL_GROUPS)
    setClosedAt(null)
  }, [query])

  const latest = useRef({ value, caret })
  latest.current = { value, caret }
  const [resolving, setResolving] = useState<string | null>(null)
  const [resolveError, setResolveError] = useState<{ key: string; message: string } | null>(null)
  // The item's text comes from the plugin and goes in as pasted text. Until it does the composer is
  // untouched; if it fails the menu says why and the @word stays to try again.
  const pickPluginItem = async (picked: PluginPick, key: string, at: typeof range) => {
    if (!rpc || !at || resolving !== null) return
    const textAtPick = value.text
    setResolving(key)
    setResolveError(null)
    try {
      const resolved = PluginMentionResolved.safeParse(await rpc.call('plugins.mention', pluginMentionResolve(picked.tab, picked.item, conversationId, getLocale())))
      if (!resolved.success) throw new Error(t('PluginMention.badAnswer'))
      const target = await attachPluginText(conversationId ?? null, resolved.data.text, pluginMentionOrigin(picked.tab, picked.item, resolved.data))
      if (!target) throw new Error(t('PluginMention.notKept'))
      // Typing went on meanwhile: the pick goes where the @word is now, or nowhere if it is gone.
      const now = latest.current
      const where = now.value.text === textAtPick ? at : mentionQuery(now.value.text, Math.min(now.caret, now.value.text.length), now.value.mentions)
      if (!where) return
      const next = placeMention(now.value, where, target)
      placed.current = next.caret
      setValue(next.value)
    } catch (error) {
      setResolveError({ key, message: t('PluginMention.resolveFailed', { title: picked.item.title, error: error instanceof Error ? error.message : String(error) }) })
    } finally {
      setResolving(null)
    }
  }

  const pick = (entry: MentionEntry, tab: boolean) => {
    if (!range || entry.disabled) return
    if (entry.plugin) {
      void pickPluginItem(entry.plugin, entry.key, range)
      return
    }
    const placeCaret = (nextText: string, nextCaret: number, update: () => void) => {
      if (nextText === text) {
        input.current?.dispatch({ selection: { anchor: nextCaret } })
        setCaret(nextCaret)
      } else {
        placed.current = nextCaret
        update()
      }
    }
    if (!entry.target) {
      const next = insertMention(text, range, `@${entry.name}`, true)
      placeCaret(next.text, next.caret, () => setText(next.text, next.caret))
      setClosedAt(next.text)
    } else if (tab && entry.opens !== null) {
      const next = insertMention(text, range, `@${entry.opens}`, false)
      placeCaret(next.text, next.caret, () => setText(next.text, next.caret))
    } else {
      const next = placeMention(value, range, entry.target)
      placed.current = next.caret
      setValue(next.value)
    }
  }

  const onKeyDown = (event: MentionKeyEvent): boolean => {
    if (!open || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.metaKey || event.ctrlKey || event.altKey) return false
    const entry = shown[active]
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : -1
      if (shown.length) setHighlight((active + step + shown.length) % shown.length)
    } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.shiftKey) {
      // The query is a few letters: the arrows go between categories, Esc gives them back to the text.
      const at = tabs.findIndex((tab) => tab.id === selectedGroup)
      const next = tabs[(at + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length]
      if (next) chooseGroup(next.id)
    } else if (event.key === 'Escape') {
      setClosedAt(text)
    } else if ((event.key === 'Enter' && !event.shiftKey) || (event.key === 'Tab' && !event.shiftKey)) {
      if (entry) pick(entry, event.key === 'Tab')
    } else {
      return false
    }
    event.preventDefault()
    return true
  }

  const optionId = (index: number) => `${listId}-${selectedGroup}-${index}`
  const tabId = (id: MentionGroup) => `${listId}-tab-${id}`
  const chooseGroup = (id: MentionGroup) => { setGroup(id); setHighlight(0) }
  const chooseAgentGroup = (id: GroupFilter) => { setAgentGroupFilter(id); setHighlight(0) }
  const tabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      setClosedAt(text)
      input.current?.focus()
      return
    }
    const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index - 1 + tabs.length) % tabs.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null
    if (next === null) return
    event.preventDefault()
    chooseGroup(tabs[next]!.id)
    event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
  }
  const groupChipKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      setClosedAt(text)
      input.current?.focus()
      return
    }
    const next = event.key === 'ArrowRight' ? (index + 1) % groupFilters.length : event.key === 'ArrowLeft' ? (index - 1 + groupFilters.length) % groupFilters.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? groupFilters.length - 1 : null
    if (next === null) return
    event.preventDefault()
    const picked = groupFilters[next]
    if (picked) chooseAgentGroup(picked.id)
    event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
  }

  const menu = open ? (
    <div className="menu menu-up chat-mention-menu">
      <div className="chat-mention-tabs" role="tablist" aria-label={t('ChatMentionMenu.categories')}>
        {tabs.map((tab, index) => <button key={tab.id} type="button" role="tab" id={tabId(tab.id)} aria-selected={selectedGroup === tab.id} aria-controls={`${listId}-panel`} tabIndex={selectedGroup === tab.id ? 0 : -1}
          onMouseDown={(event) => event.preventDefault()} onClick={(event) => { chooseGroup(tab.id); event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' }); input.current?.focus() }} onKeyDown={(event) => tabKeyDown(event, index)}>
          {tab.label}{tab.owner && <span className="chat-mention-tab-owner">{tab.owner}</span>}{(tab.loading || tab.count !== null) && <span className="chat-mention-count" title={t('ChatMentionMenu.matchingResults')}>{tab.loading ? '…' : tab.count}</span>}
        </button>)}
      </div>
      {showGroupFilter && (
        <div className="chat-mention-groups" role="group" aria-label={t('AgentGroups.groups')}>
          {groupFilters.map((filter, index) => (
            <button
              key={filter.id}
              type="button"
              className="chat-mention-group-chip"
              title={filter.label}
              aria-pressed={activeAgentGroup === filter.id}
              data-empty={filter.count === 0 || undefined}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => { chooseAgentGroup(filter.id); input.current?.focus() }}
              onKeyDown={(event) => groupChipKeyDown(event, index)}
            >
              <span className="chat-mention-group-chip-name">{filter.label}</span>
              <span className="chat-mention-group-chip-count">{filter.count}</span>
            </button>
          ))}
        </div>
      )}
      <div id={`${listId}-panel`} role="tabpanel" aria-labelledby={tabId(selectedGroup)} className="chat-mention-panel">
        <ul id={listId} role="listbox" aria-labelledby={tabId(selectedGroup)} aria-busy={loading} className="menu-list chat-mention-results" data-grouped={shownSections && shownSections.length > 0 ? 'true' : undefined}>
          {shownSections
            ? shownSections.map((section) => (
                <li key={section.id} role="presentation" className="chat-mention-section">
                  <div className="menu-label chat-mention-section-heading" title={section.label} aria-hidden="true">
                    <span className="chat-mention-section-name">{section.label}</span>
                    <span className="chat-mention-section-count">{section.rows.length}</span>
                  </div>
                  <ul role="group" aria-label={section.label} className="menu-list">
                    {section.rows.map(({ entry, index }) => (
                      <MentionOption key={entry.key} entry={entry} id={optionId(index)} active={index === active} onHover={() => setHighlight(index)} onPick={() => pick(entry, false)} />
                    ))}
                  </ul>
                </li>
              ))
            : shown.map((entry, index) => <MentionOption key={entry.key} entry={entry} id={optionId(index)} active={index === active} onHover={() => setHighlight(index)} onPick={() => pick(entry, false)} />)}
        </ul>
        {resolving !== null && <p className="chat-mention-empty" role="status">{t('PluginMention.resolving')}</p>}
        {resolveError && <p className="chat-mention-empty chat-mention-quiet" role="status">{resolveError.message}</p>}
        {shown.length === 0 && <p className="chat-mention-empty" role="status">{loading ? t('ChatMentionMenu.searching') : activeAnswer?.error ? activeAnswer.error : selectedGroup === 'files' && !rootsKey ? t('ChatMentionMenu.noProject') : selectedGroup === 'profiles' && !query ? t('AgentProfiles.noAvailable') : t('ChatMentionMenu.noMatches')}</p>}
      </div>
      <div className="chat-mention-keys" aria-hidden="true">{tr('ChatMentionMenu.navigateReferenceOpenFolderClose', { value1: <kbd>↑↓</kbd>, value2: <kbd>Enter</kbd>, value3: <kbd>Tab</kbd>, value4: <kbd>Esc</kbd>, value5: <kbd>←→</kbd> })}</div>
    </div>
  ) : null

  const track = () => setCaret(input.current?.state.selection.main.head ?? 0)
  const inputProps: InputProps = {
    input,
    onSelectionChange: track,
    // Only while open: the command menu describes the input otherwise.
    ...(open ? {
      'aria-autocomplete': 'list' as const,
      'aria-expanded': true,
      'aria-controls': listId,
      ...(shown.length ? { 'aria-activedescendant': optionId(active) } : {})
    } : {})
  }
  return { menu, inputProps, onKeyDown, caret }
}
