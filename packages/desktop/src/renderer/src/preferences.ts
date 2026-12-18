import { ModelProviderId, AgentKind, ChatPermissionMode, LanguagePreference, PROJECT_COLORS, TranslateLanguage } from '@antumi/protocol'
import { z } from 'zod'
import { create } from 'zustand'
import { BACKDROPS, BACKDROP_MODES, BACKDROP_SCOPES, BACKDROP_FITS } from './backdrops'
import { WallpaperAsset } from '../../shared/wallpaper'
import { PALETTES } from './palettes'
import { PLUGIN_PALETTE_SELECTION } from './plugin-palettes'
import { MarkdownThemeLibrary, MarkdownThemeSelection } from './markdown-theme-packs'
import { PetLevelPreference, PetSizePreference, PetStylePreference, PetModePreference, PetOpacityPreference, PetSavedPositionPreference, PetMiniEdgePreference } from './pet-preferences'
import { DanmakuPreferences } from './danmaku-preferences'
import { VoicePreferences } from './voice/voice-preferences'
import { COLLAPSED_NAVIGATION_WIDTH, DEFAULT_CONVERSATION_LIST_WIDTH, DEFAULT_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH } from './sidebar-width'
import { SetupProgress } from './setup-progress'
import { ShortcutSettings } from '../../shared/keyboard-shortcuts'

export const MAX_PROJECT_NAME = 100
export const MIN_FILE_TREE_WIDTH = 120
export const MAX_FILE_TREE_WIDTH = 600
export const DEFAULT_FILE_TREE_WIDTH = 220
export const CONVERSATION_GROUPS = ['none', 'project', 'agent', 'status'] as const
export const CONVERSATION_SORTS = ['recent', 'created', 'title', 'manual'] as const
export const CONVERSATION_DENSITIES = ['comfortable', 'compact'] as const
// auto: the project's own icon, else its letters; folder: the folder in its colour, as before letters.
export const PROJECT_ICON_STYLES = ['auto', 'letters', 'folder'] as const
export const CONVERSATION_KINDS = ['all', 'conversations', 'discussions', 'tasks'] as const
export const TASK_SORTS = ['recent', 'created', 'title'] as const

const IslandPreference = z.enum(['off', 'requests', 'always'])
let defaultIsland: z.infer<typeof IslandPreference> = 'requests'

// This window's UI preferences. They shape how the desktop looks and behaves,
// not what a task is, so they stay on this client instead of going to core.
export const ProjectMark = z.object({ name: z.string(), text: z.string().min(1).max(8) })
export type ProjectMark = z.infer<typeof ProjectMark>

const Preferences = z.object({
  releaseNotesVersion: z.string().nullable().catch(null),
  ignoredAgentUpdates: z.record(z.string(), z.partialRecord(AgentKind, z.string().min(1))).catch({}),
  panelShortcuts: ShortcutSettings.catch({ version: 1 }),
  language: LanguagePreference.catch('system'),
  theme: z.enum(['system', 'light', 'dark']).catch('system'),
  // The set of colours the interface is drawn in; each has a light and a dark side.
  palette: z.enum(PALETTES).catch('terracotta'),
  // A palette a plugin ships (plugin:<plugin id>:<palette id>), worn instead of `palette` while its
  // plugin is on. Null, and in storage from before plugins shipped any, the palette above shows.
  pluginPalette: z.string().regex(PLUGIN_PALETTE_SELECTION).nullable().catch(null),
  projectColors: z.record(z.string(), z.enum(PROJECT_COLORS)).catch({}),
  // The letters each project was given when it first showed up, by projectColorKey.
  projectMarks: z.record(z.string(), ProjectMark).catch({}),
  projectIconStyle: z.enum(PROJECT_ICON_STYLES).catch('auto'),
  // Names the user gave projects, by projectColorKey, in place of their folder's.
  projectNames: z.record(z.string(), z.string().max(MAX_PROJECT_NAME)).catch({}),
  markdownTheme: MarkdownThemeSelection.catch('default'),
  markdownThemePacks: MarkdownThemeLibrary,
  backdropMode: z.enum(BACKDROP_MODES).catch('none'),
  backdropPreset: z.enum(BACKDROPS).catch('aurora'),
  backdropScope: z.enum(BACKDROP_SCOPES).catch('full'),
  backdropOpacity: z.number().int().min(5).max(100).catch(65),
  backdropBlur: z.number().int().min(0).max(30).catch(0),
  backdropSurfaceOpacity: z.number().int().min(30).max(95).catch(68),
  backdropGlassBlur: z.number().int().min(0).max(24).catch(12),
  backdropFit: z.enum(BACKDROP_FITS).catch('cover'),
  wallpaper: WallpaperAsset.nullable().catch(null),
  petStyle: PetStylePreference,
  petLevel: PetLevelPreference,
  petSize: PetSizePreference,
  petMode: PetModePreference,
  petOpacity: PetOpacityPreference,
  petShowHud: z.boolean().catch(true),
  petShowPermissionBubble: z.boolean().catch(true),
  petNotifyEvents: z.boolean().catch(true),
  petNotifySound: z.boolean().catch(false),
  petEdgeSnap: z.boolean().catch(true),
  petDnd: z.boolean().catch(false),
  petRememberPosition: z.boolean().catch(true),
  petSavedPosition: PetSavedPositionPreference,
  petMiniEdge: PetMiniEdgePreference,
  danmaku: DanmakuPreferences,
  voice: VoicePreferences,
  terminalFontSize: z.number().int().min(10).max(20).catch(12),
  // How far apart the terminal's lines are, as a multiple of the font's own line: Geist Mono's is
  // already a third taller than its size, enough as it is.
  terminalLineHeight: z.number().min(1).max(2).catch(1),
  // On, a new terminal's zsh gets a prompt in colour where the user never set one (core's ShellPrompt).
  colorPrompt: z.boolean().catch(true),
  // The family code and the terminal are set in, as the user picked it; empty, the bundled one.
  codeFontFamily: z.string().max(200).catch(''),
  // The family Chinese in code and the terminal is set in, where the code font has none; empty,
  // the platform's own.
  codeCjkFontFamily: z.string().max(200).catch(''),
  chatFontSize: z.number().int().min(10).max(20).catch(14),
  // Shared by replies, plans and Markdown files; themes never own reading preferences.
  chatLineHeight: z.number().min(1.4).max(2.4).catch(1.7),
  chatParagraphSpacing: z.number().min(0.2).max(1.6).catch(0.4),
  // What the chat is set in: the system's font, a serif for the prose, or a family the user
  // picked from those installed (chatFontFamily). A preset since dropped reads as the system's.
  chatFont: z.enum(['system', 'serif', 'custom']).catch('system'),
  chatFontFamily: z.string().max(200).catch(''),
  // The family the chat's Chinese is set in, whatever the font above; empty, the one that goes
  // with it (PingFang, or Songti beside a serif).
  chatCjkFontFamily: z.string().max(200).catch(''),
  // How wide a chat's messages and composer may grow: 800px, 1200px, or the whole chat pane.
  chatWidth: z.enum(['narrow', 'medium', 'full']).catch('narrow'),
  // Off, a finished turn's work stays in view rather than behind how long it worked.
  foldTurns: z.boolean().catch(true),
  showUsage: z.boolean().catch(true),
  // Hidden only from the status bar; quota tracking and agent availability stay unchanged.
  hiddenUsageAgents: z.array(AgentKind).catch([]),
  // Model providers (by id) whose plan usage stays off the status bar.
  hiddenUsageProviders: z.array(z.string()).catch([]),
  // Off, nothing is said when the window is not in front; the dock count stays.
  notifications: z.boolean().catch(true),
  pauseBackgroundAnimations: z.boolean().catch(true),
  // Ask before switching a runtime location; the dialog's「不再提醒」turns this off.
  backendSwitchConfirm: z.boolean().catch(true),
  // Where an agent held up on the user shows outside the window: on a card at the top of the
  // screen when its request comes while they are in another app; on macOS always, as an island at
  // the notch that also shows the agents at work (components/RequestPopup.tsx); or nowhere.
  island: IslandPreference.catch(() => defaultIsland),
  usageDisplay: z.enum(['used', 'remaining']).catch('used'),
  // On, the usage card says how to spend each agent's quota against its clock, pickers mark the
  // agent best used now, and notifications tell of quota about to go unused or running out early.
  quotaAdvice: z.boolean().catch(true),
  // The permission mode a plan is carried out in, as last picked; where the stage lacks it, auto,
  // then accepting edits.
  planRunMode: z.enum(['auto', 'acceptEdits', 'ask', 'bypass']).catch('auto'),
  // The development permissions each team last started or ran in, by team.
  squadModes: z.record(z.string(), ChatPermissionMode).catch({}),
  // The mode each agent looks into an issue in, as last picked; until then, the one it only reads in.
  investigationModes: z.partialRecord(AgentKind, ChatPermissionMode).catch({}),
  // What each agent last started with on the new conversation page, on its own account or a provider.
  defaultProviders: z.partialRecord(AgentKind, ModelProviderId.nullable()).catch({}),
  draftChoices: z.partialRecord(AgentKind, z.object({
    mode: ChatPermissionMode.optional().catch(undefined),
    model: z.string().max(200).optional().catch(undefined),
    effort: z.string().max(50).optional().catch(undefined)
  })).catch({}),
  providerDraftChoices: z.record(z.string(), z.object({
    mode: ChatPermissionMode.optional().catch(undefined),
    model: z.string().max(200).optional().catch(undefined),
    effort: z.string().max(50).optional().catch(undefined)
  })).catch({}),
  // Agents the user turned off: found here, but not offered for new tasks and conversations.
  // Every agent found is on until turned off.
  disabledAgents: z.array(AgentKind).catch([]),
  // On, the browser panel appears with the agent's first tab; off, the page's card in the chat
  // offers to open it and the browser works in the background.
  openBrowserOnTab: z.boolean().catch(false),
  // On, the browser's history lists and suggests the pages agents opened too, not only the user's.
  browserHistoryAgents: z.boolean().catch(false),
  // Set once Antumi has decided whether to show the guide at first launch, so it never comes up
  // unasked again.
  guideSeen: z.boolean().catch(false),
  setup: SetupProgress,
  // On, the menu shrinks to icons and the conversation list stands beside it, a column of its own.
  sidebarMenuCollapsed: z.boolean().catch(false),
  // On, that list is put away and only the icons stay. Ignored while the menu is expanded.
  sidebarHidden: z.boolean().catch(false),
  conversationListWidth: z.number().int().min(MIN_SIDEBAR_WIDTH).max(MAX_SIDEBAR_WIDTH).catch(DEFAULT_CONVERSATION_LIST_WIDTH),
  // As the user dragged it, before the cap a small window puts on it.
  sidebarWidth: z.number().int().min(MIN_SIDEBAR_WIDTH).max(MAX_SIDEBAR_WIDTH).catch(DEFAULT_SIDEBAR_WIDTH),
  // The file tree's width beside the inspector's editor, as the user dragged it.
  fileTreeWidth: z.number().int().min(MIN_FILE_TREE_WIDTH).max(MAX_FILE_TREE_WIDTH).catch(DEFAULT_FILE_TREE_WIDTH),
  // The app the file panel's open button uses, by its id; empty until one is picked.
  openWithApp: z.string().max(100).catch(''),
  // The two conversations side by side, left then right; empty, one conversation at a time. The
  // last pair is the one put away last, which ⌘\ brings back as it was; the ratio is the right
  // column's share.
  splitPanes: z.array(z.string()).max(2).catch([]),
  splitLast: z.array(z.string()).max(2).catch([]),
  splitRatio: z.number().min(0.25).max(0.75).catch(0.5),
  // On, the task board has a column for cancelled tasks.
  showAbandonedTasks: z.boolean().catch(false),
  // Creation order preserves the task list's original behavior.
  taskSort: z.enum(TASK_SORTS).catch('created'),
  taskBoardView: z.enum(['board', 'list', 'table', 'swimlanes']).catch('board'),
  // How the Git page takes in a remote that rejected a push before pushing again; ask leaves it to the user.
  gitLastProject: z.string().catch(''),
  gitBranchWidth: z.number().min(160).max(480).catch(240),
  gitDetailWidth: z.number().min(240).max(640).catch(320),
  gitGroupByDirectory: z.boolean().catch(true),
  // How the inspector's changes list its files: flat, each with its folder, or as a folder tree.
  changedFilesView: z.enum(['list', 'tree']).catch('list'),
  // A file's diff in the inspector: side by side once it is wide enough (auto), or always one way.
  diffLayout: z.enum(['auto', 'unified', 'split']).catch('auto'),
  gitShowRecent: z.boolean().catch(true),
  gitShowTags: z.boolean().catch(true),
  gitFoldedGroups: z.record(z.string(), z.array(z.string())).catch({}),
  gitPushRejectedUpdate: z.enum(['ask', 'merge', 'rebase']).catch('ask'),
  conversationGroup: z.enum(CONVERSATION_GROUPS).catch('project'),
  // Saved agents kept atop the conversation list, in its 智能体 section, in the order pinned.
  pinnedAgentIds: z.array(z.string().uuid()).catch([]),
  // Pinned agents whose conversations are folded under their row there; the rest show theirs.
  foldedPinnedAgents: z.array(z.string()).catch([]),
  // Conversation groups folded in the sidebar, by grouping and group ("project:group:antumi").
  foldedConversationGroups: z.array(z.string()).catch([]),
  // Families in the list (a row with what was delegated, forked or drafted from it) opened by the
  // user, by their root row's id; the rest stay folded.
  expandedConversationFamilies: z.array(z.string()).catch([]),
  conversationSort: z.enum(CONVERSATION_SORTS).catch('recent'),
  conversationSidebarOrder: z.object({
    projects: z.array(z.string()).catch([]),
    rows: z.record(z.string(), z.array(z.string())).catch({}),
    children: z.record(z.string(), z.array(z.string())).catch({}),
  }).catch({ projects: [], rows: {}, children: {} }),
  // Compact, a conversation's row is its title alone; the rest is in the details its row shows on hover.
  conversationDensity: z.enum(CONVERSATION_DENSITIES).catch('comfortable'),
  // Which the conversation list shows: conversations, group chats and started tasks, or one kind of them.
  conversationKinds: z.enum(CONVERSATION_KINDS).catch('all'),
  // Off, archived conversations and group chats stay out of the sidebar, found only by a search.
  showArchivedConversations: z.boolean().catch(false),
  // On, a group chat's first round shows its independent answers side by side, for comparing them.
  discussionSideBySide: z.boolean().catch(false),
  // What an agent's reply in another language is translated into, and whether that happens as it
  // comes into view rather than when asked.
  translateTo: TranslateLanguage.catch('zh-CN'),
  autoTranslate: z.boolean().catch(false),
  // The model each agent does small jobs with (helpers, translation, commit messages), where
  // the user picked one; otherwise its cheapest.
  quickModels: z.partialRecord(AgentKind, z.string().min(1)).catch({}),
  // Whether a new helper is given the main conversation's latest messages: as last chosen.
  helperContext: z.boolean().catch(false)
})
export type Preferences = z.infer<typeof Preferences>

const STORAGE_KEY = 'antumi.preferences'
let islandChosen = false

export function migratePreferencesRecord(saved: unknown): unknown {
  // 0.15.8 kept them as translateModels, before commit messages used them too.
  if (typeof saved === 'object' && saved !== null && 'translateModels' in saved && !('quickModels' in saved)) {
    saved = { ...saved, quickModels: saved.translateModels }
  }
  // 0.21.3 had the card as a switch, requestPopup, before the island could stay up.
  if (typeof saved === 'object' && saved !== null && 'requestPopup' in saved && !('island' in saved)) {
    saved = { ...saved, island: saved.requestPopup === false ? 'off' : 'requests' }
  }
  // Up to 0.21.3 group chats had a sidebar section of their own, which could be hidden, with its own
  // switch for archived ones. Once, the conversation list takes both on, hiding nothing that showed.
  if (typeof saved === 'object' && saved !== null && !('conversationKinds' in saved)) {
    const hidden = 'sidebarDiscussions' in saved && saved.sidebarDiscussions === false
    const archived = ('showArchivedConversations' in saved && saved.showArchivedConversations === true) || ('showArchivedDiscussions' in saved && saved.showArchivedDiscussions === true)
    saved = { ...saved, conversationKinds: hidden ? 'conversations' : 'all', showArchivedConversations: archived }
  }
  // Up to 0.21.7 the sidebar was one column, put away whole. Its list keeps the room the icons
  // leave it, and a sidebar put away stays out of the way, down to the icons.
  if (typeof saved === 'object' && saved !== null && !('sidebarMenuCollapsed' in saved)) {
    const width = 'sidebarWidth' in saved && typeof saved.sidebarWidth === 'number' ? saved.sidebarWidth : DEFAULT_SIDEBAR_WIDTH
    saved = {
      ...saved,
      sidebarMenuCollapsed: 'sidebarHidden' in saved && saved.sidebarHidden === true,
      conversationListWidth: Math.round(Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, width - COLLAPSED_NAVIGATION_WIDTH)))
    }
  }
  if (typeof saved === 'object' && saved !== null && 'backdrop' in saved && !('backdropMode' in saved)) {
    const preset = z.enum(BACKDROPS).safeParse(saved.backdrop)
    const { backdrop: _legacyBackdrop, ...rest } = saved
    saved = {
      ...rest,
      backdropMode: preset.success ? 'preset' : 'none',
      ...(preset.success ? { backdropPreset: preset.data } : {})
    }
  }
  if (typeof saved === 'object' && saved !== null && !('petMode' in saved) && 'petLevel' in saved && saved.petLevel === 'off') {
    saved = { ...saved, petMode: 'off', petLevel: 'medium' }
  }
  return saved
}

export function parsePreferences(saved: unknown): Preferences {
  const parsed = Preferences.safeParse(migratePreferencesRecord(saved))
  return parsed.success ? parsed.data : Preferences.parse({})
}

// Each field falls back on its own, so one bad or outdated value never resets the rest.
function load(): Preferences {
  let saved: unknown = {}
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
  } catch {
    // Unreadable storage: start from defaults.
  }
  const original = saved
  saved = migratePreferencesRecord(saved)
  // Windows write only what they change, so what was carried over is stored now, or the carrying
  // over would run again on old fields and undo a later change.
  if (saved !== original) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved))
    } catch {
      // Storage full or blocked: carried over again next time.
    }
  }
  islandChosen = typeof saved === 'object' && saved !== null && 'island' in saved && IslandPreference.safeParse(saved.island).success
  return parsePreferences(saved)
}

// What each preference is before the user changes it, for a setting's 恢复默认.
export const DEFAULT_PREFERENCES: Preferences = Preferences.parse({})

export const usePreferences = create<Preferences>()(() => load())

let syncingFromStorage = false

// Another window of the app changed them (the card of waiting requests follows the main window's
// theme and settings); storage events come only from other windows.
export function followPreferences(): void {
  // The display is known only to main. A saved or newly picked mode wins over this late default.
  void window.antumi?.requestPopupDefaultMode?.().then((mode) => {
    if (mode !== 'requests' && mode !== 'always') return
    defaultIsland = mode
    DEFAULT_PREFERENCES.island = mode
    if (!islandChosen) usePreferences.setState({ island: mode })
  }).catch(() => {})
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return
    syncingFromStorage = true
    try {
      usePreferences.setState(load())
    } finally {
      syncingFromStorage = false
    }
  })
}

// Every window holds its own copy, so each writes only what it changed onto what is stored: a whole
// copy would put back what another window changed a moment ago (or a version this one doesn't know).
usePreferences.subscribe((preferences, previous) => {
  if (syncingFromStorage) return
  const changed = Object.fromEntries(Object.entries(preferences).filter(([key, value]) => value !== Reflect.get(previous, key)))
  if (Object.keys(changed).length === 0) return
  try {
    let stored: unknown = {}
    try {
      stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    } catch {
      // Unreadable: what this window holds replaces it.
    }
    const base = typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? stored : {}
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...base, ...changed }))
  } catch {
    // Storage full or blocked: the change still applies for this session.
  }
})

export function setPreference<K extends keyof Preferences>(key: K, value: Preferences[K]): void {
  if (key === 'island') islandChosen = true
  usePreferences.setState({ [key]: value })
}
