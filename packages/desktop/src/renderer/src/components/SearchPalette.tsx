import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { ConversationSearchHit, ProjectFileMatch } from '@antumi/protocol'
import { useOccludesBrowser } from '../browser-occlusion'
import { allCommands, commandKey, PLUGIN_COMMANDS_FEATURE, runPluginCommand, usePluginCommandRuns } from '../plugin-command-run'
import { closeSearch, selectConversation, selectDiscussion, selectTask, useCore, useFilesScope } from '../core-store'
import { revealFilesFolder, showResolvedFile } from '../file-actions'
import { requestChatFind } from '../chat-find-requests'
import { isDarkTheme, onThemeChange } from '../appearance'
import { t } from '../i18n'
import { agentEntries, commandEntries, conversationEntries, discussionEntries, matchScore, recentEntries, searchCategories, searchSections, taskEntries, type SearchCategory, type SearchEntry, type SearchKind, type SearchSection } from '../search-palette'
import { openAgentProfile } from './AgentProfiles'
import { FileTypeIcon } from './FileTypeIcon'
import { AgentAvatar, ProfileAvatar } from './AgentAvatar'
import { AgentIcon, BoardIcon, GroupChatIcon, PlugIcon, SearchIcon } from './icons'
import { projectName } from './ProjectPicker'
import './search-palette.css'

const FILE_DELAY_MS = 120
const MESSAGE_DELAY_MS = 200

const CATEGORY_LABEL = {
  all: 'SearchPalette.all', conversations: 'SearchPalette.conversations', tasks: 'SearchPalette.tasks', agents: 'SearchPalette.agents', files: 'SearchPalette.files', commands: 'SearchPalette.commands'
} as const satisfies Record<SearchCategory, string>

// Where a file sits under its project; empty at the top level, where the name says it all.
function folderOf(relative: string): string {
  return relative.replace(/[\\/]?[^\\/]*$/, '')
}

// Conversations found by what was said in them, kept with the query they answer so a slow reply
// for an older query cannot label rows for a newer one.
function useMessageHits(query: string, wanted: boolean): ReadonlyMap<string, ConversationSearchHit> {
  const rpc = useCore((s) => s.rpc)
  const [hits, setHits] = useState<{ query: string; found: ReadonlyMap<string, ConversationSearchHit> }>({ query: '', found: new Map() })
  useEffect(() => {
    if (!rpc || !wanted || !query) return
    let current = true
    const timer = setTimeout(() => {
      void rpc.call('conversations.search', { query: query.slice(0, 200) }).catch(() => []).then((found) => {
        if (current) setHits({ query, found: new Map(found.map((hit) => [hit.conversationId, hit])) })
      })
    }, MESSAGE_DELAY_MS)
    return () => { current = false; clearTimeout(timer) }
  }, [rpc, query, wanted])
  return hits.query === query ? hits.found : new Map()
}

// Files of the folders the files panel shows, by a few letters of their name.
function useFileMatches(query: string, wanted: boolean, roots: readonly string[]): ProjectFileMatch[] {
  const rpc = useCore((s) => s.rpc)
  const [matches, setMatches] = useState<{ query: string; found: ProjectFileMatch[] }>({ query: '', found: [] })
  useEffect(() => {
    if (!rpc || !wanted || roots.length === 0) return
    let current = true
    const timer = setTimeout(() => {
      void rpc.call('projects.searchFiles', { roots: [...roots], query }).catch(() => []).then((found) => {
        if (current) setMatches({ query, found })
      })
    }, FILE_DELAY_MS)
    return () => { current = false; clearTimeout(timer) }
  }, [rpc, query, wanted, roots.join('\0')])
  return matches.query === query ? matches.found : []
}

export function SearchPalette({ initial }: { initial: SearchCategory }) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const scrollSelection = useRef(false)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<SearchCategory>(initial)
  const [selected, setSelected] = useState(0)
  const conversations = useCore((s) => s.conversations)
  const discussions = useCore((s) => s.discussions)
  const tasks = useCore((s) => s.tasks)
  const profiles = useCore((s) => s.agentProfiles)
  const plugins = useCore((s) => s.plugins)
  const commandsOn = useCore((s) => s.rpc?.features.includes(PLUGIN_COMMANDS_FEATURE) ?? false)
  const running = usePluginCommandRuns((s) => s.running)
  const commands = useMemo(() => allCommands(plugins, commandsOn), [plugins, commandsOn])
  const categories = searchCategories(commands.length > 0)
  const scope = useFilesScope()
  const dark = useSyncExternalStore(onThemeChange, isDarkTheme, () => false)
  const roots = scope?.roots ?? []
  const needle = query.trim()
  const wants = (kind: SearchKind) => category === 'all' || category === kind
  const messageHits = useMessageHits(needle, wants('conversations'))
  const snippets = useMemo(() => new Map([...messageHits].map(([id, hit]) => [id, hit.snippet])), [messageHits])
  const files = useFileMatches(needle, wants('files') && (needle !== '' || category === 'files'), roots)

  useEffect(() => { dialog.current?.showModal() }, [])

  const sections: SearchSection[] = useMemo(() => {
    const conversationProject = (conversation: { projectPaths: readonly string[] }) => {
      const [primary] = conversation.projectPaths
      return primary ? projectName(primary) : null
    }
    const taskProject = (task: { repos: readonly { path: string }[] }) => (task.repos[0] ? projectName(task.repos[0].path) : null)
    if (!needle && category === 'all') {
      const recent = recentEntries(Object.values(conversations), Object.values(tasks), { conversation: conversationProject, task: taskProject }, Object.values(discussions))
      return recent.length > 0 ? [{ kind: 'conversations', entries: recent }] : []
    }
    const fileEntries: SearchEntry[] = files.map((match, index) => ({
      kind: 'files', id: match.path, title: `${match.path.split(/[\\/]/).at(-1) ?? match.path}${match.kind === 'directory' ? '/' : ''}`,
      detail: folderOf(match.relative) || null, at: -index, score: needle ? Math.max(1, matchScore(match.path.split(/[\\/]/).at(-1) ?? '', needle)) : 1
    }))
    const entries = needle
      ? [...conversationEntries(Object.values(conversations), needle, snippets, conversationProject), ...discussionEntries(Object.values(discussions), needle, conversationProject), ...taskEntries(Object.values(tasks), needle, taskProject), ...agentEntries(Object.values(profiles), needle), ...fileEntries, ...commandEntries(commands, needle)]
      : category === 'files' ? fileEntries
        : category === 'commands' ? commandEntries(commands, '')
        : category === 'conversations' || category === 'tasks' ? recentEntries(Object.values(conversations), Object.values(tasks), { conversation: conversationProject, task: taskProject }, Object.values(discussions)).filter((entry) => entry.kind === category)
          : category === 'agents' ? agentEntries(Object.values(profiles), '') : []
    return searchSections(entries, category)
  }, [needle, category, conversations, discussions, tasks, profiles, snippets, files, commands])

  const rows = sections.flatMap((section) => section.entries)
  const recent = !needle && category === 'all'
  const active = rows.length ? Math.min(selected, rows.length - 1) : -1
  useEffect(() => {
    scrollSelection.current = false
    setSelected(0)
  }, [needle, category])
  useEffect(() => {
    if (!scrollSelection.current || active < 0) return
    scrollSelection.current = false
    list.current?.querySelector(`#search-palette-${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const choose = (entry: SearchEntry | undefined) => {
    if (!entry) return
    if (entry.command) {
      // Stays up while it runs, as the row says; the result is told once it is done.
      const { pluginId, id } = entry.command
      if (running[commandKey(pluginId, id)]) return
      void runPluginCommand({ pluginId, command: id, title: entry.title }).finally(closeSearch)
      return
    }
    closeSearch()
    if (entry.discussion) selectDiscussion(entry.id)
    else if (entry.kind === 'conversations') {
      const hit = messageHits.get(entry.id)
      if (hit) requestChatFind(entry.id, needle, hit.message)
      selectConversation(entry.id)
    }
    else if (entry.kind === 'tasks') selectTask(entry.id)
    else if (entry.kind === 'agents') openAgentProfile(entry.id)
    else if (scope) {
      const match = files.find((each) => each.path === entry.id)
      if (!match) return
      if (match.kind === 'file') showResolvedFile(scope, { path: match.path, root: match.root, relative: match.relative, kind: 'file' }, null)
      else revealFilesFolder(scope, match.path)
    }
  }

  const icon = (entry: SearchEntry): ReactNode => {
    if (entry.discussion) return <GroupChatIcon />
    if (entry.kind === 'conversations') {
      const conversation = conversations[entry.id]
      return conversation?.profile ? <ProfileAvatar profile={conversation.profile} /> : <AgentIcon agent={conversation?.agent ?? null} />
    }
    if (entry.kind === 'commands') return <PlugIcon />
    if (entry.kind === 'tasks') return <BoardIcon />
    if (entry.kind === 'agents') return <AgentAvatar id={entry.id} />
    return <FileTypeIcon path={entry.id} directory={entry.title.endsWith('/')} dark={dark} />
  }

  const moveCategory = (step: number) => {
    const at = categories.indexOf(category)
    setCategory(categories[(at + step + categories.length) % categories.length]!)
  }

  let index = -1
  return <dialog ref={dialog} className="modal search-palette" aria-label={t('SearchPalette.label')} onCancel={(event) => { event.preventDefault(); closeSearch() }}
    onClick={(event) => { if (event.target === event.currentTarget) closeSearch() }}>
    <label className="search-palette-field">
      <SearchIcon />
      <input
        autoFocus
        value={query}
        spellCheck={false}
        autoComplete="off"
        placeholder={t(category === 'files' && roots.length === 0 ? 'FilesPanel.openAConversationWithAProject' : 'SearchPalette.placeholder')}
        aria-label={t('SearchPalette.label')}
        aria-controls="search-palette-list"
        aria-activedescendant={active >= 0 ? `search-palette-${active}` : undefined}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Tab') {
            event.preventDefault()
            moveCategory(event.shiftKey ? -1 : 1)
          } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            if (rows.length) {
              const next = (active + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
              if (next !== active) {
                scrollSelection.current = true
                setSelected(next)
              }
            }
          } else if (event.key === 'Enter') {
            event.preventDefault()
            choose(active >= 0 ? rows[active] : undefined)
          }
        }}
      />
    </label>
    <div className="search-palette-tabs" role="tablist" aria-label={t('SearchPalette.label')}>
      {categories.map((each) => <button key={each} type="button" role="tab" aria-selected={each === category} className="search-palette-tab"
        onMouseDown={(event) => event.preventDefault()} onClick={() => setCategory(each)}>{t(CATEGORY_LABEL[each])}</button>)}
    </div>
    <div ref={list} id="search-palette-list" className="search-palette-list" role="listbox" aria-label={t('SearchPalette.label')}>
      {sections.map((section) => <section key={section.kind} className="search-palette-section">
        {(recent || category === 'all') && <h3 className="search-palette-heading">{recent ? t('SearchPalette.recent') : t(CATEGORY_LABEL[section.kind])}</h3>}
        {section.entries.map((entry) => {
          index += 1
          const at = index
          return <div key={`${entry.kind}/${entry.id}`} id={`search-palette-${at}`} role="option" aria-selected={at === active}
            className="search-palette-row" onMouseMove={(event) => {
              if (event.movementX === 0 && event.movementY === 0) return
              scrollSelection.current = false
              setSelected(at)
            }} onClick={() => choose(entry)}>
            <span className="search-palette-icon">{icon(entry)}</span>
            <span className="search-palette-title">{entry.title}</span>
            {entry.command && running[commandKey(entry.command.pluginId, entry.command.id)] && <span className="search-palette-detail muted">{t('PluginCommands.runningShort')}</span>}
            {entry.detail && <span className="search-palette-detail muted" title={entry.detail}>{entry.detail}</span>}
          </div>
        })}
      </section>)}
      {rows.length === 0 && (needle || category !== 'all') && <p className="search-palette-empty muted">{t('SearchPalette.noMatches')}</p>}
    </div>
    <p className="search-palette-hint muted">{t('SearchPalette.hint')}</p>
  </dialog>
}
