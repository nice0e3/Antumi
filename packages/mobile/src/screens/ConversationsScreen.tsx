import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { Archive, MessageSquare, Pin, Search, SquarePen, Trash2, X } from 'lucide-react-native'
import type { Conversation } from '@antumi/protocol'
import { canArchiveConversation, canManageConversation } from '../conversation-actions'
import { listedProjects } from '../conversation-projects'
import { conversationSections, filterConversations } from '../conversation-rows'
import { isListedMobileConversation } from '../listed-conversations'
import { ConversationRow, MoreRow } from '../components/conversation-row'
import { ConversationSwipe, type SwipeAction } from '../components/conversation-swipe'
import { ProjectFilter } from '../components/project-filter'
import { Sheet } from '../components/sheet'
import { UpdateBanner } from '../components/update-banner'
import { TabScreen } from '../components/tab-screen'
import { ActionToast, Button, EmptyState, IconButton, ListGroup, tap } from '../components/ui'
import { NEEDS_YOU_HEIGHT, NeedsYouBar, useWaitingConversations } from '../components/waiting'
import { locale, t } from '../i18n'
import { push } from '../navigation'
import { useProjectFilter } from '../project-filter'
import { archiveConversation, canOperate, deleteConversation, computerOf, refresh, searchConversations, setConversationPinned, unarchiveConversation, useSession } from '../session'
import { radius, space, type, useTheme } from '../theme'
import { groupedUnderRoutine } from '../routines'

// Recent conversations shown at a time; scrolling to the bottom shows as many more. Kept short so
// a tab first shown lays out a screenful, not fifty rows at once.
const RECENT = 20
// Running conversations shown before the rest fold behind a row.
const RUNNING = 3

// The conversation tab: what waits on the user first, answered in place, then what is at work, then
// the rest; narrowed by project or a search, each row swiped or long-pressed to archive or delete.
export function ConversationsScreen() {
  const theme = useTheme()
  const conversations = useSession((s) => s.conversations)
  const tasks = useSession((s) => s.tasks)
  const computer = useSession(computerOf)
  const routines = useSession((s) => s.routines)
  const status = useSession((s) => s.status)
  const welcome = useSession((s) => s.welcome)
  const access = welcome?.access
  const online = status === 'online'
  const supported = useSession((s) => s.welcome?.features.includes('mobile-conversation-actions') ?? false)
  const pinSupported = useSession((s) => s.welcome?.features.includes('mobile-conversation-pin') ?? false)
  const waitingCount = useWaitingConversations().length
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const needle = query.trim()
  const searching = needle !== ''
  const request = useMemo(() => needle && online && welcome ? { query: needle } : null, [needle, online, welcome])
  const [result, setResult] = useState<{ request: NonNullable<typeof request>; snippets: Map<string, string>; failed: boolean } | null>(null)
  useEffect(() => {
    if (!request) return
    let current = true
    const timer = setTimeout(() => {
      void searchConversations(request.query).then((hits) => {
        if (current) setResult({ request, snippets: new Map(hits?.map((hit) => [hit.conversationId, hit.snippet])), failed: hits === null })
      })
    }, 200)
    return () => { current = false; clearTimeout(timer) }
  }, [request])
  const search = result?.request === request ? result : null
  const snippets = search?.snippets
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [archived, setArchived] = useState<{ id: string; title: string } | null>(null)
  const selected = selectedId ? conversations[selectedId] : undefined
  const manageable = online && access === 'operate' && supported
  const operate = canOperate()
  const openActions = useCallback((conversation: Conversation) => {
    tap()
    setSelectedId(conversation.id)
  }, [])
  const archive = async (conversation: Conversation) => {
    if (!canArchiveConversation(conversation)) {
      Alert.alert(t('archiveWhenIdle'))
      return false
    }
    const done = await archiveConversation(conversation.id)
    if (done) setArchived({ id: conversation.id, title: conversation.title || t('untitled') })
    return done
  }
  const archiveSelected = async () => {
    if (!selected || busy || !canArchiveConversation(selected)) return
    setBusy(true)
    const done = await archive(selected)
    setBusy(false)
    if (done) setSelectedId(null)
  }
  const togglePin = async () => {
    if (!selected || busy) return
    setBusy(true)
    await setConversationPinned(selected.id, selected.pinnedAt == null)
    setBusy(false)
  }
  const remove = (conversation: Conversation) => {
    const id = conversation.id
    const computerKey = computer?.key
    setSelectedId(null)
    Alert.alert(t('deleteConversation'), t('deleteConversationConfirm', { title: conversation.title || t('untitled') }), [
      { text: t('close'), style: 'cancel' },
      { text: t('deleteConversation'), style: 'destructive', onPress: () => {
        if (useSession.getState().current === computerKey) void deleteConversation(id)
      } }
    ])
  }
  const swipeFor = (conversation: Conversation): SwipeAction[] | undefined => manageable && canManageConversation(conversation) ? [
    { key: 'archive', label: t('archive'), icon: Archive, onPress: () => void archive(conversation) },
    { key: 'delete', label: t('delete'), icon: Trash2, danger: true, onPress: () => remove(conversation) }
  ] : undefined
  const undo = useCallback(() => {
    if (archived) void unarchiveConversation(archived.id)
    setArchived(null)
  }, [archived])
  const dismissUndo = useCallback(() => setArchived(null), [])
  const [recentShown, setRecentShown] = useState(RECENT)
  const [pinnedOpen, setPinnedOpen] = useState(true)
  const [runningOpen, setRunningOpen] = useState(false)
  // Managed members (delegated, squad, group chat) are listed only while they wait on the user.
  const visible = useMemo(() => Object.values(conversations).filter((conversation) =>
    isListedMobileConversation(conversation, conversation.taskId ? tasks[conversation.taskId]?.status : undefined)), [conversations, tasks])
  const routineIds = useMemo(() => new Set(routines?.map((routine) => routine.id)), [routines])
  const projects = useMemo(() => listedProjects(visible, tasks, locale), [visible, tasks])
  const { project, setProject } = useProjectFilter('conversations', projects)
  const matching = useMemo(() => filterConversations(
    // A routine's runs are reached from the routine, unless a search looks for them.
    searching ? visible : visible.filter((conversation) => !groupedUnderRoutine(conversation, routineIds)),
    { project, query: needle, hits: snippets ? new Set(snippets.keys()) : undefined, tasks }
  ), [visible, searching, routineIds, project, needle, snippets, tasks])
  const sections = useMemo(() => conversationSections(matching), [matching])
  const running = runningOpen ? sections.running : sections.running.slice(0, RUNNING)
  const more = sections.recent.length > recentShown
  // The needs-you bar shows once the waiting section has scrolled away above the top.
  const [waitingBottom, setWaitingBottom] = useState(0)
  const [scrolled, setScrolled] = useState(false)
  const offset = useRef(0)
  const hasWaiting = sections.waiting.length > 0
  const onScroll = (y: number) => {
    offset.current = y
    const away = hasWaiting && y > waitingBottom
    if (away !== scrolled) setScrolled(away)
  }
  useEffect(() => { setScrolled(hasWaiting && offset.current > waitingBottom) }, [hasWaiting, waitingBottom])
  // Narrowed to a project or a search, the section may hold fewer than wait; the bar then shows too.
  const barShown = waitingCount > 0 && (scrolled || sections.waiting.length < waitingCount)
  const row = (conversation: Conversation) => (
    <ConversationSwipe key={conversation.id} actions={swipeFor(conversation)}>
      <ConversationRow conversation={conversation} snippet={snippets?.get(conversation.id)}
        onActions={manageable && canManageConversation(conversation) ? openActions : undefined} operate={operate} />
    </ConversationSwipe>
  )
  const nothing = matching.length === 0 && online && (!searching || (search && !search.failed))
  return (
    <TabScreen
      title={t('tabConversations')}
      note={waitingCount > 0 ? t('waitingNote', { count: waitingCount }) : undefined}
      onRefresh={online ? refresh : undefined}
      onEndReached={more ? () => setRecentShown((count) => count + RECENT) : undefined}
      onScroll={onScroll}
      actions={<>
        <IconButton icon={Search} label={t('searchConversations')} onPress={() => {
          if (searchOpen) setQuery('')
          setSearchOpen(!searchOpen)
        }} />
        {online && access === 'operate' ? <IconButton icon={SquarePen} label={t('newConversation')} onPress={() => push({ name: 'new' })} /> : null}
      </>}
      overlay={<>
        {barShown ? <NeedsYouBar bottom={space.sm} /> : null}
        {archived ? <ActionToast key={archived.id} text={t('archivedConversation', { title: archived.title })} action={t('undo')} onAction={undo} onDone={dismissUndo}
          bottom={space.sm + (barShown ? NEEDS_YOU_HEIGHT + space.sm : 0)} /> : null}
      </>}
    >
      {manageable && selected && canManageConversation(selected) ? (
        <Sheet title={selected.title || t('untitled')} onClose={() => { if (!busy) setSelectedId(null) }}>
          {pinSupported ? <Button icon={Pin} label={t(selected.pinnedAt != null ? 'unpin' : 'pin')} disabled={busy} onPress={() => void togglePin()} /> : null}
          <Button icon={Archive} label={t('archiveConversation')} disabled={!canArchiveConversation(selected)} busy={busy} onPress={() => void archiveSelected()} />
          {!canArchiveConversation(selected) ? <Text style={[type.caption, { color: theme.textMuted }]}>{t('archiveWhenIdle')}</Text> : null}
          <Button icon={Trash2} label={t('deleteConversation')} kind="danger" disabled={busy} onPress={() => remove(selected)} />
        </Sheet>
      ) : null}
      <UpdateBanner />
      {searchOpen ? (
        <View style={[styles.search, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <Search size={18} color={theme.text3} />
          <TextInput accessibilityLabel={t('searchConversations')} placeholder={t('searchConversationsPlaceholder')} autoFocus
            placeholderTextColor={theme.text3} selectionColor={theme.text} maxLength={200}
            value={query} onChangeText={setQuery}
            autoCapitalize="none" autoCorrect={false} returnKeyType="search" style={[type.body, styles.searchInput, { color: theme.text }]} />
          <Pressable accessibilityRole="button" accessibilityLabel={t('clearSearch')} hitSlop={8} onPress={() => { setQuery(''); setSearchOpen(false) }} style={styles.clearSearch}>
            <X size={18} color={theme.textMuted} />
          </Pressable>
        </View>
      ) : null}
      {searching && (!online || !search || search.failed) ? <Text accessibilityLiveRegion="polite" style={[type.caption, { color: search?.failed ? theme.danger : theme.textMuted }]}>
        {t(!online ? 'searchOffline' : search?.failed ? 'searchConversationsFailed' : 'searchingConversations')}
      </Text> : null}
      <ProjectFilter projects={projects} project={project} onChange={setProject} />
      {hasWaiting ? (
        <View onLayout={({ nativeEvent: { layout } }) => setWaitingBottom(layout.y + layout.height)}>
          <ListGroup title={t('waiting')} count={sections.waiting.length}>{sections.waiting.map(row)}</ListGroup>
        </View>
      ) : null}
      {sections.pinned.length > 0 ? (
        <ListGroup title={t('pinned')} count={sections.pinned.length}
          disclosure={searching ? undefined : { expanded: pinnedOpen, onToggle: () => setPinnedOpen((open) => !open) }}>
          {searching || pinnedOpen ? sections.pinned.map(row) : null}
        </ListGroup>
      ) : null}
      {sections.running.length > 0 ? (
        <ListGroup title={t('stateWorking')} count={sections.running.length}>
          {running.map(row)}
          {sections.running.length > RUNNING ? (
            <MoreRow label={runningOpen ? t('showFewer') : t('moreRows', { count: sections.running.length - RUNNING })} expanded={runningOpen} onPress={() => setRunningOpen(!runningOpen)} />
          ) : null}
        </ListGroup>
      ) : null}
      {sections.recent.length > 0 ? (
        <ListGroup title={t('recent')}>{sections.recent.slice(0, recentShown).map(row)}</ListGroup>
      ) : null}
      {nothing ? (
        <EmptyState icon={searching ? Search : MessageSquare} title={t(searching ? 'noSearchMatches' : project ? 'noProjectConversations' : 'noConversations')}
          body={!searching && !project && access === 'operate' ? t('noConversationsHint') : undefined} />
      ) : null}
    </TabScreen>
  )
}

const styles = StyleSheet.create({
  search: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.md, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.control },
  searchInput: { flex: 1, minWidth: 0, minHeight: 44, paddingVertical: space.sm },
  clearSearch: { padding: space.sm }
})
