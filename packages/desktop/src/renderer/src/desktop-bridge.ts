import { DesktopPetAction, DesktopPetGeometry, PetDragEvent, PetEdge, PetOverlayRequest, PetSavedPosition, PetWindowConfig } from '../../shared/desktop-pet'
import { LoginItemState } from '../../shared/login-item'
import { CloseBehavior, CloseBehaviorState, CloseConfirmResponse, DEFAULT_CLOSE_BEHAVIOR } from '../../shared/close-behavior'
import { t } from './i18n'
import { MAX_WALLPAPER_BYTES, WallpaperAsset, WallpaperResult } from '../../shared/wallpaper'
import { z } from 'zod'
import { AgentKind, BookmarkFields, CoreEndpoint, type AgentPreviewRef, type PluginPageFiles } from '@antumi/protocol'
import type { ActionableTarget, Notice } from './attention'
import { ShortcutAction, type ShortcutSettings } from '../../shared/keyboard-shortcuts'
import { BackendAccess, BackendLocation, BackendLocationState, SavedSshServer, SshStartupProgress, type SaveBackendServer } from '../../shared/backend-location'
import { askServerFolder } from './server-folder-dialog'
import type { PanelBrowserContext, PanelCommand, PanelDockPayload, PanelHandoff, PanelKind } from '../../shared/panel-window'
import { NativeRuleTrashResult, type NativeRuleTrashRequest } from '../../shared/native-rule-trash'

// What the Electron preload exposes; absent when the UI runs in a plain browser.
declare global {
  interface Window {
    antumi?: {
      desktopPetSupported?: boolean
      onDesktopPetMainState?(listener: (alive: boolean) => void): () => void
      desktopPetSync?(config: unknown): Promise<unknown>
      desktopPetAttention?(unseen: string[]): void
      desktopPetViewing?(viewing: string[]): void
      desktopPetOverlay?(overlay: unknown): void
      desktopPetInteractive?(interactive: boolean): void
      desktopPetDrag?(event: unknown): void
      desktopPetSetMini?(edge: unknown): Promise<unknown>
      desktopPetResetPosition?(): Promise<unknown>
      desktopPetAction?(action: unknown): Promise<unknown>
      onDesktopPetGeometry?(listener: (value: unknown) => void): () => void
      onDesktopPetAttention?(listener: (value: unknown) => void): () => void
      onDesktopPetViewing?(listener: (value: unknown) => void): () => void
      onDesktopPetPositionSaved?(listener: (value: unknown) => void): () => void
      onDesktopPetMiniChanged?(listener: (value: unknown) => void): () => void
      onDesktopPetAction?(listener: (value: unknown) => void): () => void

      getCloseBehavior?(): Promise<unknown>
      setCloseBehavior?(behavior: unknown): Promise<unknown>
      respondCloseConfirm?(response: unknown): Promise<unknown>
      getLoginItem?(): Promise<unknown>
      setLoginItem?(enabled: boolean): Promise<unknown>
      onCloseBehaviorChanged?(listener: (behavior: unknown) => void): () => void
      onCloseConfirmRequest?(listener: () => void): () => void
      platform: string
      onFullScreenChange(listener: (fullScreen: boolean) => void): () => void
      getCoreEndpoint(): Promise<unknown>
      onCoreReady?(listener: (endpoint: unknown) => void): () => void
      // Absent from a main older than the renderer.
      appVersion?(): Promise<unknown>
      wallpaperGet?(): Promise<unknown>
      wallpaperPick?(): Promise<unknown>
      wallpaperSetFile?(path: string): Promise<unknown>
      wallpaperSetBytes?(bytes: Uint8Array): Promise<unknown>
      wallpaperClear?(): Promise<unknown>
      visualizationCreate?(document: string): Promise<unknown>
      visualizationRemove?(url: string): Promise<unknown>
      agentPreviewCreate?(reference: AgentPreviewRef): Promise<unknown>
      agentPreviewRemove?(host: string): Promise<unknown>
      // A plugin page's files, served to its frame as antumi-plugin://<id>/<entry>; absent from an older main.
      pluginPageCreate?(files: PluginPageFiles): Promise<unknown>
      pluginPageRemove?(url: string): Promise<unknown>
      pickPlugin?(kind: 'directory' | 'zip'): Promise<unknown>
      pickPet?(kind: 'directory' | 'zip'): Promise<unknown>
      // title: the dialog's, where it is not a code repository being picked; a main older than the
      // renderer ignores it.
      pickFolder(defaultPath?: string, title?: string): Promise<unknown>
      setTheme(theme: string): Promise<unknown>
      setLanguage?(locale: string): Promise<unknown>
      // Absent from a main older than the renderer.
      revealFile?(candidates: string[]): Promise<unknown>
      openFile?(path: string): Promise<unknown>
      trashNativeRuleFile?(request: unknown): Promise<unknown>
      pathForFile?(file: File): string
      openWithApps?(): Promise<unknown>
      openWith?(path: string, app: string): Promise<unknown>
      notify?(notice: unknown): Promise<unknown>
      watchedBackendEndpoint?(): Promise<unknown>
      takePendingOpen?(): Promise<unknown>
      setBadge?(count: number): Promise<unknown>
      onNotificationClick?(listener: (target: unknown) => void): () => void
      onWatchedNotificationClick?(listener: (click: unknown) => void): () => void
      requestPopup?(wanted: boolean): Promise<unknown>
      requestPopupDefaultMode?(): Promise<unknown>
      requestPopupMode?(mode: 'requests' | 'always'): Promise<unknown>
      requestPopupAttention?(unseen: string[]): void
      onRequestPopupAttention?(listener: (unseen: unknown) => void): () => void
      onRequestPopupWanted?(listener: (wanted: boolean) => void): () => void
      onRequestPopupGeometry?(listener: (geometry: unknown) => void): () => void
      requestPopupLayout?(layout: { visible: boolean; height: number }): void
      requestPopupInteractive?(interactive: boolean): void
      requestPopupComposing?(composing: boolean): void
      openFromRequestPopup?(target: unknown): Promise<unknown>
      // The built-in browser's tab on show, a native view main places over the panel.
      browserShow?(tabId: string | null): Promise<unknown>
      browserHomepage?(): Promise<unknown>
      browserBounds?(bounds: { x: number; y: number; width: number; height: number }): void
      browserOccluded?(occluded: boolean): Promise<unknown>
      browserSnapshot?(): Promise<unknown>
      syncPanelShortcuts?(settings: ShortcutSettings): void
      // Moves the traffic lights to the lower title bar; absent from a main older than the renderer.
      compactTitleBar?(compact: boolean): void
      // Bookmarks to import, read by main; absent from a main older than the renderer.
      bookmarkSources?(): Promise<unknown>
      readBookmarks?(id: string): Promise<unknown>
      pickBookmarksFile?(): Promise<unknown>
      onBrowserFocused?(listener: (event: unknown) => void): () => void
      onBrowserShortcut?(listener: (event: unknown) => void): () => void
      openPanelWindow?(kind: string, commands: unknown): Promise<unknown>
      focusPanelWindow?(kind: string): Promise<unknown>
      closePanelWindow?(kind: string): Promise<unknown>
      sendPanelCommand?(kind: string, command: unknown): void
      onPanelWindows?(listener: (message: unknown) => void): () => void
      onPanelCommand?(listener: (command: unknown) => void): () => void
      dockPanelWindow?(payload: unknown): void
      hidePanelWindow?(payload: unknown): void
      onPanelRequestClose?(listener: () => void): () => void
      panelHostReady?(): void
      panelReceipt?(receipt: unknown): void
      sendPanelQuote?(quote: unknown): Promise<unknown>
      sendPanelBrowserContext?(payload: unknown): Promise<unknown>
      forwardPanelShortcut?(shortcut: unknown): void
      onPanelShortcut?(listener: (shortcut: unknown) => void): () => void
      // Newer releases (main's app-update.ts); absent from a main older than the renderer.
      updateState?(): Promise<unknown>
      checkForUpdate?(): Promise<unknown>
      installUpdate?(confirmed?: string[]): Promise<unknown>
      skipUpdate?(version: string | null): Promise<unknown>
      setUpdateAutomatic?(automatic: boolean): Promise<unknown>
      setUpdatePrerelease?(prerelease: boolean): Promise<unknown>
      onUpdate?(listener: (state: unknown) => void): () => void
      daemonBuild?(): Promise<unknown>
      replaceStaleDaemon?(confirmed?: string[]): Promise<unknown>
      onDaemonBuild?(listener: (state: unknown) => void): () => void
      // Where the backend runs (main's app-backend.ts); setting it restarts the app. Absent from a
      // main older than the renderer.
      backendLocation?(): Promise<unknown>
      sshStartup?(): Promise<unknown>
      onSshStartup?(listener: (progress: unknown) => void): () => void
      backendAccess?(): Promise<unknown>
      localPathForFile?(file: File): string
      putDropped?(path: string): Promise<unknown>
      setBackendLocation?(location: unknown, target?: unknown): Promise<unknown>
      setBackendServerSaved?(request: unknown): Promise<unknown>
      // Built-in voice input (main/voice); absent from a main older than the renderer.
      voiceInstallState?(customModelDir?: string | null): Promise<unknown>
      voiceInstallStart?(request: unknown, customModelDir?: string | null): Promise<unknown>
      voiceInstallCancel?(): Promise<unknown>
      voiceUninstall?(): Promise<unknown>
      voicePickModelDir?(): Promise<unknown>
      voiceSecretState?(preset: string): Promise<unknown>
      voiceSaveApiKey?(request: unknown): Promise<unknown>
      voiceTestApi?(request: unknown): Promise<unknown>
      voiceApiQuota?(request: unknown): Promise<unknown>
      voiceEnsurePermission?(): Promise<unknown>
      voiceTranscribe?(request: unknown): Promise<unknown>
      voiceOpenExternal?(url: string): Promise<unknown>
      onVoiceInstallState?(listener: (state: unknown) => void): () => void
    }
  }
}

// Mirrors main's titleBarStyle: macOS hides the title bar, so the page draws its own drag area.
export function applyTitleBar(): void {
  if (window.antumi?.platform !== 'darwin') {
    return
  }
  const root = document.documentElement
  root.dataset.titlebar = 'inset'
  window.antumi.onFullScreenChange((fullScreen) => {
    if (fullScreen) {
      root.dataset.fullscreen = ''
    } else {
      delete root.dataset.fullscreen
    }
  })
}

// The version of the app that runs; null outside Electron or from an older main.
export async function appVersion(): Promise<string | null> {
  const version = await window.antumi?.appVersion?.().catch(() => null)
  return typeof version === 'string' && version ? version : null
}

// Where the backend runs and could run; null outside Electron or from an older main.
export async function backendLocation(): Promise<BackendLocationState | null> {
  const found = await window.antumi?.backendLocation?.().catch(() => null)
  const parsed = BackendLocationState.safeParse(found)
  return parsed.success ? parsed.data : null
}

export function watchSshStartup(listener: (progress: SshStartupProgress) => void): () => void {
  let live = true
  let received = false
  const accept = (value: unknown) => {
    const parsed = SshStartupProgress.safeParse(value)
    if (parsed.success) listener(parsed.data)
  }
  const stop = window.antumi?.onSshStartup?.((progress) => {
    received = true
    accept(progress)
  })
  // A pushed update can arrive while the initial snapshot is in flight.
  void window.antumi?.sshStartup?.().then((progress) => {
    if (live && !received) accept(progress)
  }).catch(() => {})
  return () => {
    live = false
    stop?.()
  }
}

// This machine, and its files reached by path, where main does not say otherwise (outside Electron).
const HERE: BackendAccess = { where: null, filesHere: true }

// Where the backend runs, and whether this machine reaches its files by a path.
export async function backendAccess(): Promise<BackendAccess> {
  const found = await window.antumi?.backendAccess?.().catch(() => null)
  const parsed = BackendAccess.safeParse(found)
  knownAccess = parsed.success ? parsed.data : HERE
  return knownAccess
}

// The same, for what must be known at once (whether to offer a file manager): asked as the window
// opens, and the backend's place does not change while the app runs.
let knownAccess: BackendAccess = HERE
if (typeof window !== 'undefined' && window.antumi?.backendAccess) void backendAccess()

// Whether this machine reaches the backend's files by a path (here, or WSL's): false where they are
// only reached through the backend (a server), which the folder dialog, Finder and drops follow.
export function filesHere(): boolean {
  return knownAccess.filesHere
}

const Dropped = z.union([z.object({ path: z.string() }), z.object({ error: z.string() })])

// A file or folder dropped on the window, put where the backend runs when this machine has no path
// to its files: its path there, or why not. Null where it is read where it is (this machine, or
// WSL through /mnt).
export function putDropped(file: File): Promise<z.infer<typeof Dropped>> | null {
  const local = filesHere() ? undefined : window.antumi?.localPathForFile?.(file)
  const put = window.antumi?.putDropped
  if (!local || !put) return null
  return put(local).then((answer) => {
    const parsed = Dropped.safeParse(answer)
    return parsed.success ? parsed.data : { error: t('desktopBridge.putDroppedFailed') }
  }, () => ({ error: t('desktopBridge.putDroppedFailed') }))
}

// Saves the choice and restarts the app, so a true answer is seldom seen.
export async function setBackendLocation(location: BackendLocation, target?: Notice['target']): Promise<boolean> {
  const done = await window.antumi?.setBackendLocation?.(location, target).catch(() => false)
  return done === true
}

// Keeps or forgets a server for the picker; null where main would not take it. Restarts nothing.
export async function saveBackendServer(request: SaveBackendServer): Promise<SavedSshServer[] | null> {
  const found = await window.antumi?.setBackendServerSaved?.(request).catch(() => null)
  const parsed = SavedSshServer.array().safeParse(found)
  return parsed.success ? parsed.data : null
}

export function canPickFolder(): boolean {
  return window.antumi !== undefined
}

// The system's folder dialog where core reads this machine's files (or WSL's, which Windows
// reaches), the server's folders listed through core where it runs on one. Paths are core's.
export async function pickFolder(defaultPath?: string, title?: string): Promise<string | null> {
  if (!(await backendAccess()).filesHere) return askServerFolder({ ...(title ? { title } : {}), ...(defaultPath ? { start: defaultPath } : {}) })
  const picked = await window.antumi?.pickFolder(defaultPath, title)
  return typeof picked === 'string' && picked !== '' ? picked : null
}

// Files this machine has no path to are in no file manager here.
export function canRevealFile(): boolean {
  return window.antumi?.revealFile !== undefined && filesHere()
}

export function canOpenFile(): boolean {
  return window.antumi?.openFile !== undefined
}

// Trashing a native rule file uses the local OS Recycle Bin / Trash, so it is offered only when
// core runs on this machine rather than over WSL or SSH.
export function canTrashNativeRuleFile(): boolean {
  return window.antumi?.trashNativeRuleFile !== undefined && knownAccess.where === null
}

export async function trashNativeRuleFile(request: NativeRuleTrashRequest): Promise<NativeRuleTrashResult> {
  const trash = window.antumi?.trashNativeRuleFile
  if (!trash) return { ok: false, reason: 'trash-failed' }
  const answer = await trash(request).catch(() => null)
  const parsed = NativeRuleTrashResult.safeParse(answer)
  return parsed.success ? parsed.data : { ok: false, reason: 'trash-failed' }
}

export function canPathFiles(): boolean {
  return window.antumi?.pathForFile !== undefined
}

// A dropped file's path on disk, or null in a plain browser, from a main older than the renderer,
// or for something dragged from no file.
export function pathForFile(file: File): string | null {
  return window.antumi?.pathForFile?.(file) || null
}

export async function openFile(path: string): Promise<string | null> {
  const error = await window.antumi?.openFile?.(path)
  return typeof error === 'string' ? error || null : t('desktopBridge.thisClientCannotOpenFilesWithTheSystem')
}

const OpenWithApp = z.object({ id: z.string(), name: z.string(), kind: z.enum(['editor', 'terminal']), icon: z.string().nullable() })
export type OpenWithApp = z.infer<typeof OpenWithApp>

export function canOpenWith(): boolean {
  return window.antumi?.openWithApps !== undefined
}

// The editors and terminals installed here, asked of main once.
let openWithApps: Promise<OpenWithApp[]> | null = null
export function installedOpenWithApps(): Promise<OpenWithApp[]> {
  openWithApps ??= (window.antumi?.openWithApps?.() ?? Promise.resolve([])).then((found) => z.array(OpenWithApp).catch([]).parse(found), () => [])
  return openWithApps
}

export async function openWith(path: string, app: string): Promise<string | null> {
  const error = await window.antumi?.openWith?.(path, app)
  return typeof error === 'string' ? error || null : t('desktopBridge.thisClientCannotOpenFilesWithOtherApps')
}

// Shows the first of the paths that exists in the system's file manager; which one, or null.
export async function revealFile(candidates: readonly string[]): Promise<string | null> {
  const shown = await window.antumi?.revealFile?.([...candidates])
  return typeof shown === 'string' ? shown : null
}

// Whether main can show notifications and count on the dock icon: in Electron, and one new enough.
export function canNotify(): boolean {
  return window.antumi?.notify !== undefined && window.antumi.setBadge !== undefined && window.antumi.onNotificationClick !== undefined
}

// A notice from the backend left behind carries its location, so its click goes through the switch
// confirmation rather than straight to a task this window cannot show.
export function notify(notice: Notice & { watched?: BackendLocation }): void {
  void window.antumi?.notify?.(notice).catch(() => {})
}

const WatchedEndpoint = z.object({ location: BackendLocation, endpoint: CoreEndpoint })

const NothingWatched = z.object({ watching: z.literal(false) })

// Where the backend left behind answers right now, for the window's own reader. Null while it
// cannot be reached, so asking again is the retry; 'none' when this run left nothing behind, or
// outside Electron, so there is nothing to ask again about.
export async function watchedBackendEndpoint(): Promise<z.infer<typeof WatchedEndpoint> | 'none' | null> {
  const ask = window.antumi?.watchedBackendEndpoint
  if (!ask) return 'none'
  const value = await ask().catch(() => null)
  if (NothingWatched.safeParse(value).success) return 'none'
  const parsed = WatchedEndpoint.safeParse(value)
  return parsed.success ? parsed.data : null
}

export function setBadge(count: number): void {
  void window.antumi?.setBadge?.(count).catch(() => {})
}

const Target = z.union([
  z.object({ kind: z.enum(['task', 'conversation']), id: z.string() }),
  z.object({ kind: z.literal('routines') }),
  z.object({ kind: z.literal('providers') }),
  z.object({ kind: z.literal('usage'), agent: AgentKind }),
  z.object({ kind: z.literal('inbox'), key: z.string() }),
  z.object({ kind: z.literal('pullRequest'), taskId: z.string() })
])

// A notification from a backend this window was not on left what it wants opened; taken once the
// window is on that backend and its core has answered.
export async function takePendingOpen(): Promise<Notice['target'] | null> {
  const found = await window.antumi?.takePendingOpen?.().catch(() => null)
  const parsed = Target.safeParse(found)
  return parsed.success ? parsed.data : null
}

// Main hands back the target the renderer gave it; only a well-formed one is acted on.
export function onNotificationClick(listener: (target: Notice['target']) => void): () => void {
  return (
    window.antumi?.onNotificationClick?.((target) => {
      const parsed = Target.safeParse(target)
      if (parsed.success) listener(parsed.data)
    }) ?? (() => {})
  )
}

const WatchedClick = z.object({ location: BackendLocation, target: Target })

// A notification from the backend left behind: where it wants the window to go, and what to open
// once there. The switch itself is confirmed here, as from the picker.
export function onWatchedNotificationClick(listener: (click: { location: BackendLocation; target: Notice['target'] }) => void): () => void {
  return (
    window.antumi?.onWatchedNotificationClick?.((click) => {
      const parsed = WatchedClick.safeParse(click)
      if (parsed.success) listener(parsed.data)
    }) ?? (() => {})
  )
}

// Whether main can put up the card of waiting requests (request-popup.ts): in Electron, and one
// new enough.
export function canShowRequestPopup(): boolean {
  return window.antumi?.requestPopup !== undefined
}

// Asked for when a request comes in while the user is away; put away when it should go.
export function wantRequestPopup(wanted: boolean): void {
  void window.antumi?.requestPopup?.(wanted).catch(() => {})
}

// Whether the card can stay up as an island at the notch: on macOS, with a main new enough.
export function canShowIsland(): boolean {
  return window.antumi?.platform === 'darwin' && window.antumi.requestPopupMode !== undefined
}

// Up only when asked for, or kept up always, as an island that the card expands.
export function setRequestPopupMode(mode: 'requests' | 'always'): void {
  void window.antumi?.requestPopupMode?.(mode).catch(() => {})
}

// From the main window: the chats with a reply the user has not looked at, for the island to
// show. Only the main window knows, since it is where they are looked at.
export function tellRequestPopupAttention(unseen: string[]): void {
  window.antumi?.requestPopupAttention?.(unseen)
}

export function onRequestPopupAttention(listener: (unseen: string[]) => void): () => void {
  return window.antumi?.onRequestPopupAttention?.((unseen) => {
    const parsed = z.array(z.string()).safeParse(unseen)
    if (parsed.success) listener(parsed.data)
  }) ?? (() => {})
}

export function onRequestPopupWanted(listener: (wanted: boolean) => void): () => void {
  return window.antumi?.onRequestPopupWanted?.(listener) ?? (() => {})
}

// From main: how the card is drawn where it came up. On macOS an island over the menu bar, grown
// out of the notch when the display has one; elsewhere a plain card under the menu bar.
export type PopupGeometry = { island: boolean; notch: { width: number; height: number } | null }
const PopupGeometry = z.object({ island: z.boolean(), notch: z.object({ width: z.number(), height: z.number() }).nullable() })
export function onRequestPopupGeometry(listener: (geometry: PopupGeometry) => void): () => void {
  return window.antumi?.onRequestPopupGeometry?.((geometry) => {
    const parsed = PopupGeometry.safeParse(geometry)
    if (parsed.success) listener(parsed.data)
  }) ?? (() => {})
}

// From the card: whether it has anything to show, and how tall it is in CSS pixels.
export function layoutRequestPopup(visible: boolean, height: number): void {
  window.antumi?.requestPopupLayout?.({ visible, height })
}

// From the card: whether the pointer is on it, for an island's window to take clicks or let them
// through to the menu bar and whatever is under the card.
export function setRequestPopupInteractive(interactive: boolean): void {
  window.antumi?.requestPopupInteractive?.(interactive)
}

// From the card: an answer is being composed with an input method, so the island steps below the
// candidate panel instead of drawing over it.
export function setRequestPopupComposing(composing: boolean): void {
  window.antumi?.requestPopupComposing?.(composing)
}

// Without a target, keep the main window on its current page.
export function openFromRequestPopup(target?: ActionableTarget): void {
  void window.antumi?.openFromRequestPopup?.(target).catch(() => {})
}

// Whether main shows browser tabs natively: in Electron, and one new enough.
export function canShowNativeBrowser(): boolean {
  return window.antumi?.browserShow !== undefined
}

export async function browserHomepage(): Promise<string | null> {
  const result = await window.antumi?.browserHomepage?.().catch(() => null)
  if (result === 'about:blank') return result
  const url = z.url().max(4096).safeParse(result)
  if (!url.success) return null
  const parsed = new URL(url.data)
  return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : null
}

// Which tab main puts over the panel; null takes it down.
export function showNativeBrowserTab(tabId: string | null): void {
  void window.antumi?.browserShow?.(tabId).catch(() => {})
}

// Where the panel's stage is, in CSS pixels, for main to place the view.
export function reportBrowserBounds(rect: { x: number; y: number; width: number; height: number }): void {
  window.antumi?.browserBounds?.({ x: rect.x, y: rect.y, width: rect.width, height: rect.height })
}

export function setBrowserOccluded(occluded: boolean): Promise<void> {
  return Promise.resolve(window.antumi?.browserOccluded?.(occluded)).then(() => {}, () => {})
}

const BrowserSnapshot = z.object({ tabId: z.string(), image: z.string().startsWith('data:image/jpeg;base64,') })

// A still picture of the tab on show, for the renderer to keep behind a dialog that hides the native
// view. Null when main cannot show it, or the picture does not come back as a jpeg data URL.
export async function browserSnapshot(): Promise<{ tabId: string; image: string } | null> {
  const result = await window.antumi?.browserSnapshot?.().catch(() => null)
  const parsed = BrowserSnapshot.safeParse(result)
  return parsed.success ? parsed.data : null
}

// Whether main can read other browsers' bookmarks for import.
export function canImportBookmarks(): boolean {
  return window.antumi?.bookmarkSources !== undefined
}

const BookmarkSource = z.object({ id: z.string(), browser: z.string(), profile: z.string(), count: z.number() })
export type BookmarkSource = z.infer<typeof BookmarkSource>

// The browser profiles on this machine that have bookmarks.
export async function bookmarkSources(): Promise<BookmarkSource[]> {
  const found = await window.antumi?.bookmarkSources?.().catch(() => [])
  return z.array(BookmarkSource).catch([]).parse(found ?? [])
}

// The bookmarks of one of those profiles; throws when it cannot be read.
export async function readBookmarks(id: string): Promise<BookmarkFields[]> {
  return z.array(BookmarkFields).parse(await window.antumi?.readBookmarks?.(id))
}

// The bookmarks in an exported page the user picks; null when they pick none.
export async function pickBookmarksFile(): Promise<BookmarkFields[] | null> {
  const picked = await window.antumi?.pickBookmarksFile?.()
  return picked === null || picked === undefined ? null : z.array(BookmarkFields).parse(picked)
}

const Focused = z.object({ tabId: z.string(), focused: z.boolean() })

// The native view taking or losing the keyboard, so the panel can say where keys go.
export function onBrowserFocused(listener: (tabId: string, focused: boolean) => void): () => void {
  return (
    window.antumi?.onBrowserFocused?.((event) => {
      const parsed = Focused.safeParse(event)
      if (parsed.success) listener(parsed.data.tabId, parsed.data.focused)
    }) ?? (() => {})
  )
}

const Shortcut = z.object({ kind: z.union([ShortcutAction, z.literal('settings')]) })

export function syncPanelShortcuts(settings: ShortcutSettings): void {
  window.antumi?.syncPanelShortcuts?.(settings)
}

export function compactTitleBar(compact: boolean): void {
  window.antumi?.compactTitleBar?.(compact)
}

// An app shortcut pressed while a page had the keyboard; main caught it and passes it on.
export function onBrowserShortcut(listener: (kind: ShortcutAction | 'settings') => void): () => void {
  return (
    window.antumi?.onBrowserShortcut?.((event) => {
      const parsed = Shortcut.safeParse(event)
      if (parsed.success) listener(parsed.data.kind)
    }) ?? (() => {})
  )
}

// Without the bridge (plain browser) the page still themes itself via data-theme.
export function setNativeTheme(theme: 'system' | 'light' | 'dark'): void {
  void window.antumi?.setTheme(theme).catch(() => {})
}

export async function pickPlugin(kind: 'directory' | 'zip'): Promise<string | null> {
  if (!(await backendAccess()).filesHere) return askServerFolder(kind === 'zip' ? { files: ['zip'] } : {})
  const picked = await window.antumi?.pickPlugin?.(kind)
  return typeof picked === 'string' && picked ? picked : null
}

export function canPickPet(): boolean {
  return window.antumi?.pickPet !== undefined || window.antumi?.pickPlugin !== undefined
}

export async function pickPet(kind: 'directory' | 'zip'): Promise<string | null> {
  if (!(await backendAccess()).filesHere) return askServerFolder(kind === 'zip' ? { files: ['zip'] } : {})
  const picked = await (window.antumi?.pickPet ?? window.antumi?.pickPlugin)?.(kind)
  return typeof picked === 'string' && picked ? picked : null
}

export function canOpenPanelWindow(): boolean {
  return window.antumi?.openPanelWindow !== undefined
}

export async function openPanelWindow(kind: PanelKind, commands: readonly PanelCommand[]): Promise<boolean> {
  return await window.antumi?.openPanelWindow?.(kind, commands) === true
}

export function focusPanelWindow(kind: PanelKind): void {
  void window.antumi?.focusPanelWindow?.(kind).catch(() => {})
}

export function closePanelWindow(kind: PanelKind): void {
  void window.antumi?.closePanelWindow?.(kind).catch(() => {})
}

export function sendPanelCommand(kind: PanelKind, command: PanelCommand): void {
  window.antumi?.sendPanelCommand?.(kind, command)
}

export function onPanelWindows(listener: (message: unknown) => void): () => void {
  return window.antumi?.onPanelWindows?.(listener) ?? (() => {})
}

export function onPanelCommand(listener: (command: unknown) => void): () => void {
  return window.antumi?.onPanelCommand?.(listener) ?? (() => {})
}

export function dockPanelWindow(payload: PanelDockPayload): void {
  window.antumi?.dockPanelWindow?.(payload)
}

export function hidePanelWindow(payload: PanelHandoff): void {
  window.antumi?.hidePanelWindow?.(payload)
}

export function onPanelRequestClose(listener: () => void): () => void {
  return window.antumi?.onPanelRequestClose?.(listener) ?? (() => {})
}

export function panelHostReady(): void {
  window.antumi?.panelHostReady?.()
}

export function panelReceipt(id: number, accepted: boolean): void {
  window.antumi?.panelReceipt?.({ id, accepted })
}

export async function sendPanelQuote(quote: { conversationId: string; text: string; note?: string }): Promise<boolean> {
  return await window.antumi?.sendPanelQuote?.(quote) === true
}

export async function sendPanelBrowserContext(payload: PanelBrowserContext): Promise<boolean> {
  return await window.antumi?.sendPanelBrowserContext?.(payload) === true
}

export function forwardPanelShortcut(shortcut: { action: ShortcutAction; addressFocused: boolean }): void {
  window.antumi?.forwardPanelShortcut?.(shortcut)
}

export function onPanelShortcut(listener: (shortcut: unknown) => void): () => void {
  return window.antumi?.onPanelShortcut?.(listener) ?? (() => {})
}

const UNSUPPORTED_CLOSE_BEHAVIOR: CloseBehaviorState = { supported: false, behavior: DEFAULT_CLOSE_BEHAVIOR }

export async function getCloseBehavior(): Promise<CloseBehaviorState> {
  const found = await window.antumi?.getCloseBehavior?.().catch(() => null)
  const parsed = CloseBehaviorState.safeParse(found)
  return parsed.success ? parsed.data : UNSUPPORTED_CLOSE_BEHAVIOR
}

export async function setCloseBehavior(behavior: CloseBehavior): Promise<CloseBehaviorState> {
  const input = CloseBehavior.parse(behavior)
  const found = await window.antumi?.setCloseBehavior?.(input).catch(() => null)
  const parsed = CloseBehaviorState.safeParse(found)
  return parsed.success ? parsed.data : UNSUPPORTED_CLOSE_BEHAVIOR
}

const UNSUPPORTED_LOGIN_ITEM: LoginItemState = { supported: false, enabled: false }

// Whether this build has a login item to offer: the desktop app on macOS or Windows. Main still
// reports `supported: false` when running from source.
export function canManageLoginItem(): boolean {
  const platform = window.antumi?.platform
  return (platform === 'darwin' || platform === 'win32') && window.antumi?.getLoginItem !== undefined && window.antumi.setLoginItem !== undefined
}

export async function getLoginItem(): Promise<LoginItemState> {
  const found = await window.antumi?.getLoginItem?.().catch(() => null)
  const parsed = LoginItemState.safeParse(found)
  return parsed.success ? parsed.data : UNSUPPORTED_LOGIN_ITEM
}

export async function setLoginItem(enabled: boolean): Promise<LoginItemState> {
  const found = await window.antumi?.setLoginItem?.(enabled).catch(() => null)
  const parsed = LoginItemState.safeParse(found)
  return parsed.success ? parsed.data : UNSUPPORTED_LOGIN_ITEM
}

export async function respondCloseConfirm(response: CloseConfirmResponse): Promise<void> {
  await window.antumi?.respondCloseConfirm?.(CloseConfirmResponse.parse(response))
}

export function onCloseBehaviorChanged(listener: (behavior: CloseBehavior) => void): () => void {
  return window.antumi?.onCloseBehaviorChanged?.((behavior) => {
    const parsed = CloseBehavior.safeParse(behavior)
    if (parsed.success) listener(parsed.data)
  }) ?? (() => {})
}

export function onCloseConfirmRequest(listener: () => void): () => void {
  return window.antumi?.onCloseConfirmRequest?.(listener) ?? (() => {})
}

export function canManageWallpaper(): boolean {
  return window.antumi?.wallpaperPick !== undefined && window.antumi?.wallpaperGet !== undefined
}

export async function getWallpaper(): Promise<WallpaperAsset | null> {
  try {
    const parsed = WallpaperAsset.nullable().safeParse(await window.antumi?.wallpaperGet?.())
    return parsed.success ? parsed.data : null
  } catch { return null }
}

export async function pickWallpaper(): Promise<WallpaperResult> {
  try {
    const parsed = WallpaperResult.safeParse(await window.antumi?.wallpaperPick?.())
    return parsed.success ? parsed.data : { ok: false, reason: 'read-failed' }
  } catch { return { ok: false, reason: 'read-failed' } }
}

export async function setWallpaperFromDrop(file: File): Promise<WallpaperResult> {
  if (file.size <= 0) return { ok: false, reason: 'invalid-file' }
  if (file.size > MAX_WALLPAPER_BYTES) return { ok: false, reason: 'too-large' }
  try {
    const local = window.antumi?.localPathForFile?.(file)
    let result: unknown
    if (local && window.antumi?.wallpaperSetFile) result = await window.antumi.wallpaperSetFile(local)
    else if (window.antumi?.wallpaperSetBytes) result = await window.antumi.wallpaperSetBytes(new Uint8Array(await file.arrayBuffer()))
    else return { ok: false, reason: 'read-failed' }
    const parsed = WallpaperResult.safeParse(result)
    return parsed.success ? parsed.data : { ok: false, reason: 'read-failed' }
  } catch { return { ok: false, reason: 'read-failed' } }
}

export async function clearWallpaper(): Promise<boolean> {
  try { return await window.antumi?.wallpaperClear?.() === true } catch { return false }
}

export function canShowDesktopPet(): boolean {
  return typeof window !== 'undefined' && window.antumi?.desktopPetSync !== undefined && window.antumi.desktopPetSupported !== false
}

export function syncDesktopPet(config: PetWindowConfig): void {
  void window.antumi?.desktopPetSync?.(PetWindowConfig.parse(config)).catch(() => {})
}

export function tellDesktopPetAttention(unseen: string[]): void {
  window.antumi?.desktopPetAttention?.(z.array(z.string()).max(10_000).parse(unseen))
}

export function tellDesktopPetViewing(viewing: string[]): void {
  window.antumi?.desktopPetViewing?.(z.array(z.string()).max(10_000).parse(viewing))
}

export function layoutDesktopPetOverlay(overlay: PetOverlayRequest): void {
  window.antumi?.desktopPetOverlay?.(PetOverlayRequest.parse(overlay))
}

export function setDesktopPetInteractive(interactive: boolean): void {
  window.antumi?.desktopPetInteractive?.(z.boolean().parse(interactive))
}

export function dragDesktopPet(event: PetDragEvent): void {
  window.antumi?.desktopPetDrag?.(PetDragEvent.parse(event))
}

export function setDesktopPetMini(edge: PetEdge | null): void {
  void window.antumi?.desktopPetSetMini?.(PetEdge.nullable().parse(edge)).catch(() => {})
}

export function sendDesktopPetAction(action: DesktopPetAction): void {
  void window.antumi?.desktopPetAction?.(DesktopPetAction.parse(action)).catch(() => {})
}

export function resetDesktopPetPosition(): void {
  void window.antumi?.desktopPetResetPosition?.().catch(() => {})
}

export function onDesktopPetGeometry(listener: (value: DesktopPetGeometry) => void): () => void {
  return window.antumi?.onDesktopPetGeometry?.((value) => {
    const parsed = DesktopPetGeometry.safeParse(value)
    if (parsed.success) listener(parsed.data)
  }) ?? (() => {})
}

export function onDesktopPetAttention(listener: (value: string[]) => void): () => void {
  return window.antumi?.onDesktopPetAttention?.((value) => {
    const parsed = z.array(z.string()).max(10_000).safeParse(value)
    if (parsed.success) listener(parsed.data)
  }) ?? (() => {})
}

export function onDesktopPetViewing(listener: (value: string[]) => void): () => void {
  return window.antumi?.onDesktopPetViewing?.((value) => {
    const parsed = z.array(z.string()).max(10_000).safeParse(value)
    if (parsed.success) listener(parsed.data)
  }) ?? (() => {})
}

export function onDesktopPetPositionSaved(listener: (value: PetSavedPosition) => void): () => void {
  return window.antumi?.onDesktopPetPositionSaved?.((value) => {
    const parsed = PetSavedPosition.safeParse(value)
    if (parsed.success) listener(parsed.data)
  }) ?? (() => {})
}

export function onDesktopPetMiniChanged(listener: (value: PetEdge | null) => void): () => void {
  return window.antumi?.onDesktopPetMiniChanged?.((value) => {
    const parsed = PetEdge.nullable().safeParse(value)
    if (parsed.success) listener(parsed.data)
  }) ?? (() => {})
}

export function onDesktopPetAction(listener: (value: DesktopPetAction) => void): () => void {
  return window.antumi?.onDesktopPetAction?.((value) => {
    const parsed = DesktopPetAction.safeParse(value)
    if (parsed.success) listener(parsed.data)
  }) ?? (() => {})
}

export function onDesktopPetMainState(listener: (alive: boolean) => void): () => void {
  return window.antumi?.onDesktopPetMainState?.(listener) ?? (() => {})
}
