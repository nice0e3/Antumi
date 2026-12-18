import { createContext, useEffect, useMemo, useState } from 'react'
import { create } from 'zustand'
import { isBrowserTool, type AgentKind, type AgentProfile, type BrowserTab, type RpcConnection } from '@antumi/protocol'
import { maximizedUtilityPanel, perform, showBrowserPanel, showBrowserTab, useCore, type CoreState } from './core-store'
import { urlPath } from './file-links'
import { usePreferences } from './preferences'
import { browserHomepage } from './desktop-bridge'
import { t } from './i18n'

// Browser tabs as core reports them while a view watches: a conversation's under its id, the
// user's own under USER_TABS, every tab there is under ALL_TABS (the detached window's scope); and
// which one each scope's live view shows.
type BrowserTabs = { tabs: BrowserTab[]; selectedId: string | null }
export const USER_TABS = 'user'
export const ALL_TABS = '*'
export const useBrowserTabs = create<Record<string, BrowserTabs>>()(() => ({}))
export const ChatBrowserTabs = createContext<readonly BrowserTab[] | undefined>(undefined)

// One watch per chat, shared by every historical browser card without opening the browser panel.
export function useWatchBrowserTabs(conversationId: string | null): readonly BrowserTab[] | undefined {
  const rpc = useCore((state) => state.rpc)
  const tabs = useBrowserTabs((state) => conversationId ? state[conversationId]?.tabs : undefined)
  const [known, setKnown] = useState<{ rpc: RpcConnection; id: string } | null>(null)
  useEffect(() => {
    if (!rpc || !conversationId || !rpc.features.includes('browser')) return
    let current = true
    let changed = false
    const off = rpc.on('browser.tabsChanged', ({ conversationId: id, tabs: next }) => {
      if (id !== conversationId) return
      changed = true
      receiveBrowserTabs(id, next)
      setKnown({ rpc, id })
    })
    void rpc.call('browser.watch', { conversationId }).then((next) => {
      if (!current) return
      if (!changed) receiveBrowserTabs(conversationId, next)
      setKnown({ rpc, id: conversationId })
    }).catch(() => {})
    return () => {
      current = false
      off()
      void rpc.call('browser.unwatch', { conversationId }).catch(() => {})
    }
  }, [rpc, conversationId])
  return known?.rpc === rpc && known?.id === conversationId ? tabs : undefined
}

function scopeOf(conversationId: string | null): string {
  return conversationId ?? USER_TABS
}

export function browserPanelScope(s: CoreState): string {
  if (s.settingsOpen || s.worktreesOpen || s.routinesOpen || s.overviewOpen || s.inboxOpen) return USER_TABS
  if (s.section === 'conversations') return s.conversationDraft ? USER_TABS : scopeOf(s.selectedConversationId)
  if (s.section !== 'tasks' || !s.selectedId) return USER_TABS
  return scopeOf((s.view === 'chat' ? s.taskMemberConversationId : null) ?? s.tasks[s.selectedId]?.conversationId ?? null)
}

// A tab asked for by name whose chat is not the one on screen (a port of another chat, a helper's
// page): the dock shows that chat's tabs until the user moves on.
type BrowserDetour = { scope: string; from: string }
export const useBrowserDetour = create<{ detour: BrowserDetour | null }>()(() => ({ detour: null }))
let endDetour: (() => void) | null = null

function detour(scope: string, from: string): void {
  if (browserPanelScope(useCore.getState()) !== from) return
  useBrowserDetour.setState({ detour: { scope, from } })
  endDetour ??= useCore.subscribe((s) => {
    if (browserPanelScope(s) === useBrowserDetour.getState().detour?.from) return
    useBrowserDetour.setState({ detour: null })
    endDetour?.()
    endDetour = null
  })
}

// The scope the dock shows: the chat on screen's, or the one a detour lent it.
export function dockScope(s: CoreState, lent = useBrowserDetour.getState().detour): string {
  const followed = browserPanelScope(s)
  return lent?.from === followed ? lent.scope : followed
}

export function useDockScope(): string {
  const lent = useBrowserDetour((s) => s.detour)
  return useCore((s) => dockScope(s, lent))
}

// Whether the dock is showing this scope right now: the chat it follows, with the browser panel up
// and the browser not in a window of its own. Only the tab the user is looking at is worth keeping
// when the chat's first tab arrives.
function dockShowing(scope: string): boolean {
  const s = useCore.getState()
  const maximized = maximizedUtilityPanel(s)
  return s.browserPanelOpen && !s.panelWindows.includes('browser')
    && (!maximized || maximized === 'browser') && dockScope(s) === scope
}

// Every tab, grouped by owner, with the scope of all kept in step.
function withAll(state: Record<string, BrowserTabs>): Record<string, BrowserTabs> {
  const all = Object.entries(state).filter(([key]) => key !== ALL_TABS).flatMap(([, each]) => each.tabs)
  const awaited = wantedAmong(all)
  const next = selectAfter(state[ALL_TABS], all)
  const scopes: Record<string, BrowserTabs> = { ...state, [ALL_TABS]: next }
  if (awaited && wanted) {
    const scope = showScope(wanted, awaited)
    wanted = null
    return chooseTab(scopes, scope, awaited.id)
  }
  return scopes
}

// The selection stays where it was while that tab is open; otherwise the one the agent last used,
// else the newest. An empty list has no tab to keep, so the scope falls back on the user's own.
export function selectAfter(current: BrowserTabs | undefined, tabs: readonly BrowserTab[], personalTabs: readonly BrowserTab[] = []): BrowserTabs {
  const selected = current?.selectedId
  const kept = selected && tabs.length > 0 && (tabs.some((tab) => tab.id === selected) || personalTabs.some((tab) => tab.id === selected)) ? selected : null
  return { tabs: [...tabs], selectedId: kept ?? tabs.find((tab) => tab.active)?.id ?? tabs.at(-1)?.id ?? null }
}

// Which scope shows which tab, and the user's own selection kept in step: the tab picked in a chat is
// the one the next chat without tabs of its own shows.
function chooseTab(state: Record<string, BrowserTabs>, scope: string, tabId: string | null): Record<string, BrowserTabs> {
  const next: Record<string, BrowserTabs> = { ...state, [scope]: { tabs: state[scope]?.tabs ?? [], selectedId: tabId } }
  const personal = state[USER_TABS]
  if (tabId && scope !== USER_TABS && personal?.tabs.some((tab) => tab.id === tabId)) {
    next[USER_TABS] = { tabs: personal.tabs, selectedId: tabId }
  }
  return next
}

export function receiveBrowserTabs(conversationId: string | null, tabs: readonly BrowserTab[]): void {
  const scope = scopeOf(conversationId)
  useBrowserTabs.setState((s) => {
    const shown = shownTabs(s, scope, dockShowing(scope))
    const next = { ...s, [scope]: selectAfter(shown, tabs, conversationId ? s[USER_TABS]?.tabs : undefined) }
    if (!conversationId) {
      for (const [key, each] of Object.entries(s)) {
        if (key !== USER_TABS && key !== ALL_TABS) next[key] = selectAfter(each, each.tabs, tabs)
      }
    }
    return withAll(next)
  })
}

// Everything at once, as watchAll answers: each owner's tabs replace what was known of them.
export function receiveAllBrowserTabs(tabs: readonly BrowserTab[]): void {
  useBrowserTabs.setState((s) => {
    const groups = new Map<string, BrowserTab[]>()
    for (const tab of tabs) {
      const scope = scopeOf(tab.conversationId)
      const group = groups.get(scope)
      if (group) group.push(tab)
      else groups.set(scope, [tab])
    }
    const next: Record<string, BrowserTabs> = {}
    for (const scope of new Set([...Object.keys(s), ...groups.keys()])) {
      if (scope !== ALL_TABS) next[scope] = selectAfter(shownTabs(s, scope, dockShowing(scope)), groups.get(scope) ?? [], scope === USER_TABS ? undefined : groups.get(USER_TABS))
    }
    return withAll({ ...next, ...(s[ALL_TABS] ? { [ALL_TABS]: s[ALL_TABS] } : {}) })
  })
}

export function selectBrowserTab(scope: string, tabId: string | null): void {
  useBrowserTabs.setState((s) => chooseTab(s, scope, tabId))
}

const NO_TABS: BrowserTabs = { tabs: [], selectedId: null }

// What the dock shows for a scope: its own tabs, then the user's own. A chat without tabs of
// its own keeps showing one the user opened; ALL_TABS and USER_TABS already hold every tab.
export function dockTabs(state: Record<string, BrowserTabs>, scope: string): BrowserTabs {
  const own = state[scope] ?? NO_TABS
  const personal = scope === ALL_TABS || scope === USER_TABS ? NO_TABS : state[USER_TABS] ?? NO_TABS
  return {
    tabs: [...own.tabs, ...personal.tabs],
    selectedId: own.selectedId
      ?? own.tabs.find((tab) => tab.active)?.id
      ?? own.tabs.at(-1)?.id
      ?? personal.selectedId
      ?? personal.tabs.find((tab) => tab.active)?.id
      ?? personal.tabs.at(-1)?.id
      ?? null
  }
}

// A chat with no tabs of its own shows one of the user's. While the dock shows that chat, carry
// the shown tab's id as the selection (it can be a personal tab, absent from this scope's own
// tabs), so the agent's first tab joins the strip without pulling the panel off the page. A chat
// the dock is not showing follows its own tabs.
function shownTabs(state: Record<string, BrowserTabs>, scope: string, shown: boolean): BrowserTabs | undefined {
  const own = state[scope]
  if (!shown || (own && own.tabs.length > 0)) return own
  return { tabs: [], selectedId: dockTabs(state, scope).selectedId }
}

export function useBrowserPanelTabs(scope: string): BrowserTabs {
  const state = useBrowserTabs()
  return useMemo(() => dockTabs(state, scope), [state, scope])
}

// What the panel should show once it knows the tabs: a conversation's own, or one tab by id,
// asked for before the list has arrived (the panel just opened, or the tab is being made).
type BrowserFocus = { conversationId: string } | { tabId: string; scope: string }
let wanted: BrowserFocus | null = null

function focusScope(want: BrowserFocus, tab: BrowserTab): string {
  if ('conversationId' in want || want.scope === ALL_TABS) return ALL_TABS
  return tab.conversationId ?? want.scope
}

function showScope(want: BrowserFocus, tab: BrowserTab): string {
  const scope = focusScope(want, tab)
  if ('scope' in want && want.scope !== ALL_TABS && scope !== want.scope) detour(scope, want.scope)
  return scope
}

function wantedAmong(tabs: readonly BrowserTab[]): BrowserTab | undefined {
  if (!wanted) return undefined
  if ('tabId' in wanted) {
    const id = wanted.tabId
    return tabs.find((tab) => tab.id === id)
  }
  const conversationId = wanted.conversationId
  const own = tabs.filter((tab) => tab.conversationId === conversationId)
  return own.find((tab) => tab.active) ?? own.at(-1)
}

function focus(want: NonNullable<typeof wanted>): void {
  wanted = want
  const found = wantedAmong(useBrowserTabs.getState()[ALL_TABS]?.tabs ?? [])
  if (found) {
    wanted = null
    selectBrowserTab(showScope(want, found), found.id)
  }
}

export function focusBrowserConversation(conversationId: string): void {
  focus({ conversationId })
}

export function focusBrowserTab(tabId: string, scope = browserPanelScope(useCore.getState())): void {
  focus({ tabId, scope })
}

// Only tabs the user starts without an address inherit the local browser's homepage.
export async function openUserBrowserTab(scope = browserPanelScope(useCore.getState())): Promise<void> {
  const url = await browserHomepage()
  const opened = await perform((rpc) => rpc.call('browser.newTab', url ? { url } : {}))
  if (opened) focusBrowserTab(opened.id, scope)
}

// A file URL for an absolute path.
export function fileUrl(path: string): string {
  return `file://${urlPath(path)}`
}

// Opens a file the agent wrote as a tab of its conversation, with the panel up on it: the page then
// runs as a page of its own, full size, and the agent's browser tools see it too. A tab already
// showing it is reloaded instead, so a page opened again is the file as it stands now. Core lets a
// connection open tabs only while it watches them, which the panel does once it is up; asking here
// as well spares waiting for it, and answers with the tabs there are.
export async function openFileInBrowser(path: string, conversationId: string): Promise<void> {
  showBrowserPanel(null)
  const url = fileUrl(path)
  const tab = await perform(async (rpc) => {
    const open = (await rpc.call('browser.watchAll', {})).find((each) => each.conversationId === conversationId && each.url === url)
    return open
      ? rpc.call('browser.userNavigate', { tabId: open.id, to: { history: 'reload' } })
      : rpc.call('browser.newTab', { conversationId, url })
  })
  if (!tab) return
  if (useCore.getState().panelWindows.includes('browser')) showBrowserTab(tab.id, conversationId)
  else focusBrowserTab(tab.id, conversationId)
}

// A web page the user asked for from outside the browser (a link in a plugin's page), in a tab of
// their own with the panel up on it, as a port is opened. Without a browser in core it goes to the
// system's, as a link in a reply does.
export async function openWebPage(url: string): Promise<void> {
  const state = useCore.getState()
  if (!state.rpc?.features.includes('browser')) {
    window.open(url, '_blank', 'noreferrer')
    return
  }
  showBrowserPanel(null)
  const tab = await perform(async (rpc) => {
    await rpc.call('browser.watchAll', {})
    return rpc.call('browser.newTab', { url })
  })
  if (tab) {
    showBrowserTab(tab.id, browserPanelScope(state))
    return
  }
  // A core that refused, or one that is not there, leaves the page nowhere to open. The Harmony shell
  // has no window of its own to try in, so the system's browser takes it; a desktop failure stays
  // visible as the error above rather than scattering the page.
  if (window.antumi?.platform === 'ohos') window.open(url, '_blank', 'noreferrer')
}

// Follows every tab while the browser panel is up.
export function useWatchAllBrowser(): void {
  const rpc = useCore((s) => s.rpc)
  useEffect(() => {
    if (!rpc) return
    let live = true
    void rpc.call('browser.watchAll', {}).then((tabs) => {
      if (live) receiveAllBrowserTabs(tabs)
    }).catch(() => {})
    return () => {
      live = false
      void rpc.call('browser.unwatchAll', {}).catch(() => {})
    }
  }, [rpc])
}

// The key of the first browser call under way, or null: the panel opens on it, once.
export function firstBrowserCall(items: readonly { kind: string; name?: string; status?: string; stageId: string; id: string }[]): string | null {
  const found = items.find((item) => item.kind === 'tool' && item.name !== undefined && isBrowserTool(item.name) && item.status === 'running')
  return found ? `${found.stageId}/${found.id}` : null
}

// Whether the panel should open on its own for that call, as the user prefers.
export function shouldOpenBrowser(): boolean {
  return usePreferences.getState().openBrowserOnTab
}

// Whose a tab or a visited page is, where everyone's show: a conversation by its title, the
// user's own by nothing.
// The agent of the conversation holding a tab, for its mark; null for a tab of the user's own.
export function useConversationAgents(): (conversationId: string | null) => AgentKind | null {
  const conversations = useCore((s) => s.conversations)
  const tasks = useCore((s) => s.tasks)
  return (conversationId) => {
    if (conversationId === null) return null
    return conversations[conversationId]?.agent ?? Object.values(tasks).find((each) => each.conversationId === conversationId)?.agent ?? null
  }
}

export function useConversationProfiles(): (conversationId: string | null) => AgentProfile | null {
  const conversations = useCore((s) => s.conversations)
  return (conversationId) => conversationId === null ? null : conversations[conversationId]?.profile ?? null
}

export function useConversationNames(): (conversationId: string | null) => string | null {
  const conversations = useCore((s) => s.conversations)
  const tasks = useCore((s) => s.tasks)
  return (conversationId) => {
    if (conversationId === null) return null
    const conversation = conversations[conversationId]
    if (conversation) return conversation.title
    const task = Object.values(tasks).find((each) => each.conversationId === conversationId)
    return task?.title ?? t('BrowserPanel.conversation')
  }
}
