import { DesktopPetWindow, desktopPetWindowOptions, supportsDesktopPetPlatform } from './desktop-pet'
import { DesktopPetAction, PetDragEvent, PetEdge, PetOverlayRequest, PetWindowConfig } from '../shared/desktop-pet'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { spawn } from 'node:child_process'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, protocol, safeStorage, screen, session, shell, systemPreferences, Tray, type OpenDialogOptions, type WebContents } from 'electron'
import { z } from 'zod'
import { AgentPreviewRef, connectRpc, coreUrl, PLUGIN_PAGE_SCHEME, PluginPageFiles, resolveUiLocale, UiLocale, type CoreEndpoint } from '@antumi/protocol'
import { AGENT_PREVIEW_SCHEME } from '../shared/agent-preview'
import { decodePreviewRequestPath } from '../shared/preview-path'
import { CloseBehavior, CloseConfirmResponse, DEFAULT_CLOSE_BEHAVIOR, supportsSystemTray } from '../shared/close-behavior'
import { readCloseBehavior, writeCloseBehavior } from './close-behavior-store'
import { launchesAtLogin, supportsLoginItem, type LoginItemState } from '../shared/login-item'
import { trayIconPath, trayMenuTemplate, WindowCloseController } from './system-tray'
import { applicationMenu } from './application-menu'
import type { BackendFileRead } from './linux-backend/backend-elsewhere'
import { ShortcutAction, ShortcutSettings } from '../shared/keyboard-shortcuts'
import { ensureBackend, installBlockers, readDaemonBuild, replaceStaleDaemon, stopBackendForInstall } from './backend'
import { AppBackend } from './app-backend'
import { BackendLocation, SaveBackendServer, sameLocation } from '../shared/backend-location'
import { NoticeTarget, openTargetArgument, pendingTargetArgument, takeWatchedBackend, writeWatchedBackend, type WatchedBackendRef } from './watched-backends'
import { popupWindowOptions, RequestPopup } from './request-popup'
import { defaultIslandMode, islandDisplay } from './popup-placement'
import { PanelWindows, parseDockPayload, parseHandoff, parsePanelCommands, parsePanelKind } from './panel-windows'
import { panelWindowBounds, panelWindowHash, type PanelKind } from '../shared/panel-window'
import { PanelBrowserContext, PanelQuote, PanelReceipt } from '../shared/panel-window'
import { startBrowserHost, type BrowserHost } from './browser/browser-host'
import { WindowSlot } from './browser/window-slot'
import { findBookmarkSources, htmlBookmarks, readBookmarkSource, type BookmarkPlaces } from './browser/bookmark-import'
import { defaultBrowserHomepage } from './browser/browser-homepage'
import { installedApps, openWith, type InstalledApp } from './open-with'
import { AppUpdater, InstallBlocked } from './app-update'
import { bundleOf, leftovers, relaunchBundle, stageFromDmg, swapBlocked, swapInto } from './app-bundle-swap'
import { appImageBlocked, replaceAppImage } from './app-image-swap'
import { replaceMacBundle } from './mac-update-backend'
import { VisualizationPages } from './visualization-pages'
import { AgentPreviewPages } from './agent-preview-pages'
import { PluginPageBundles } from './plugin-page-bundles'
import { WallpaperStore } from './wallpaper-store'
import { WALLPAPER_DIALOG_EXTENSIONS, WALLPAPER_SCHEME, MAX_WALLPAPER_BYTES } from '../shared/wallpaper'
import { VISUALIZATION_SCHEME } from '../shared/visualization-policy'
import { previewHtml } from './preview-html'
import { VoiceApiKeySaveRequest, VoiceApiPreset, VoiceDownloadRequest, VoiceQuotaQueryRequest, VoiceTestApiRequest, VoiceTranscribeRequest } from '../shared/voice'
import { VoiceService, isMainVoicePermissionAllowed } from './voice/voice-service'
import { trashNativeRuleFile } from './native-rule-trash'

// The built-in browser: its tabs live here, in main, so a window closing or its renderer going
// never touches a page an agent is on. The slot puts the one on show into the window that asked.
const slot = new WindowSlot()
let browserHost: BrowserHost | null = null
let mainWindow: BrowserWindow | null = null
let mainRendererReady = false
let uiLocale: UiLocale = 'en'
function broadcastCoreReady(endpoint: CoreEndpoint): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('antumi:core-ready', endpoint)
    }
  }
}

// Daemon and core, on this machine, in a WSL distro or on an SSH host: asked here for where core is
// and how a path of its reads on this machine.
const backend = new AppBackend({
  locationFile: join(app.getPath('userData'), 'backend.json'),
  serversFile: join(app.getPath('userData'), 'backend-servers.json'),
  privateHostFile: join(app.getPath('userData'), 'wsl-browser-host.json'),
  version: app.getVersion(),
  packaged: app.isPackaged,
  platform: process.platform,
  resources: process.resourcesPath,
  nodeCache: join(app.getPath('userData'), 'linux-node'),
  onSshStartup: (progress) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('antumi:ssh-startup', progress)
    }
  },
  onCoreReady: broadcastCoreReady,
  // From source: pack-linux-backend's output, to try a backend in WSL or on a server.
  ...(process.env.ANTUMI_LINUX_BACKEND ? { linuxBackendFolder: process.env.ANTUMI_LINUX_BACKEND } : {}),
  ...(process.env.ANTUMI_SSH_CONFIG ? { sshConfig: process.env.ANTUMI_SSH_CONFIG } : {})
})
const uiText = (en: string, zh: string): string => uiLocale === 'en' ? en : zh
const PRELOAD = join(__dirname, '../preload/index.js')

let tray: Tray | null = null
let appQuitting = false
const watchedFile = join(app.getPath('userData'), 'watched-backend.json')
// A chat a notification from the backend left behind wants opened once the app is there; carried
// over the restart in the relaunch's arguments.
let pendingOpen: NoticeTarget | null = pendingTargetArgument(process.argv)
// The backend the app left behind. Main keeps the tunnel and hands its endpoint to the window,
// which decides what is worth a notification; nothing here reads its tasks.
let watchedBackend: WatchedBackendRef | null = null
// Settles once this start has read whether it left a backend behind, so the window's question gets
// a final "nothing to watch" instead of asking again for the whole run.
let watchedDecided: () => void = () => {}
const watchedKnown = new Promise<void>((resolve) => { watchedDecided = resolve })
let mainWindowInitialized = false
const traySupported = supportsSystemTray(process.platform)
const isTrayActive = (): boolean => tray !== null && !tray.isDestroyed()
const closeBehaviorFile = join(app.getPath('userData'), 'window-close.json')
let closeBehavior: CloseBehavior = DEFAULT_CLOSE_BEHAVIOR
let closeBehaviorWrite = Promise.resolve()
function saveCloseBehavior(behavior: CloseBehavior): Promise<void> {
  const write = closeBehaviorWrite.then(async () => {
    await writeCloseBehavior(closeBehaviorFile, behavior)
    closeBehavior = behavior
  })
  closeBehaviorWrite = write.catch(() => {})
  return write
}
function sendCloseBehavior(behavior: CloseBehavior): void {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('antumi:close-behavior-changed', behavior)
  }
}
const closeController = new WindowCloseController({
  getBehavior: () => closeBehavior,
  setBehavior: saveCloseBehavior,
  hideWindow: () => mainWindow?.hide(),
  revealWindow: () => revealMainWindow(),
  quitApp: () => app.quit(),
  isAppQuitting: () => appQuitting,
  isTrayActive,
  onBehaviorChanged: sendCloseBehavior,
  requestRendererConfirm: () => {
    if (!mainRendererReady || !mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed() || mainWindow.webContents.isLoading()) return false
    mainWindow.webContents.send('antumi:close-confirm-request')
    return true
  },
  fallbackNativeConfirm: async () => {
    const options = {
      type: 'question' as const,
      title: 'Antumi',
      message: uiText('What should happen when you close the window?', '关闭窗口时要执行什么操作？'),
      buttons: [uiText('Minimize to tray', '最小化到系统托盘'), uiText('Quit', '退出'), uiText('Cancel', '取消')],
      checkboxLabel: uiText('Remember my choice', '记住我的选择'),
      defaultId: 0,
      cancelId: 2
    }
    const result = mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showMessageBox(mainWindow, options) : await dialog.showMessageBox(options)
    return { action: result.response === 0 ? 'tray' : result.response === 1 ? 'quit' : 'cancel', remember: result.checkboxChecked }
  }
})

function windowIcon() {
  if (process.platform === 'darwin') return undefined
  const path = trayIconPath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, mainDir: __dirname, platform: process.platform, exists: existsSync })
  if (!path) return undefined
  const image = nativeImage.createFromPath(path)
  return image.isEmpty() ? undefined : image
}
function refreshTrayMenu(): void {
  if (!isTrayActive()) return
  tray?.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate(uiLocale, { onShow: () => revealMainWindow(), onQuit: () => app.quit() })))
}
function createSystemTray(): void {
  if (!traySupported) return
  const image = windowIcon()
  if (!image) return
  try {
    const icon = image.resize({ width: 16, height: 16, quality: 'best' })
    for (const size of [24, 32]) {
      icon.addRepresentation({ scaleFactor: size / 16, buffer: image.resize({ width: size, height: size, quality: 'best' }).toPNG() })
    }
    tray = new Tray(icon)
    tray.setToolTip('Antumi')
    refreshTrayMenu()
    tray.on('click', () => revealMainWindow())
    tray.on('double-click', () => revealMainWindow())
  } catch (error: unknown) {
    console.error('[antumi] system tray did not start', error)
    tray = null
  }
}

ipcMain.handle('antumi:close-behavior-get', () => ({ supported: isTrayActive(), behavior: closeBehavior }))
ipcMain.handle('antumi:close-behavior-set', async (event, behavior: unknown) => {
  if (!fromMain(event.sender)) return
  const parsed = CloseBehavior.safeParse(behavior)
  if (!parsed.success) return
  if (!isTrayActive()) return { supported: false, behavior: closeBehavior }
  await saveCloseBehavior(parsed.data)
  closeController.cancelPrompt()
  sendCloseBehavior(closeBehavior)
  return { supported: isTrayActive(), behavior: closeBehavior }
})
// The OS keeps the setting, so it is read back each time: turning Antumi off in Task Manager or
// System Settings shows. Unpackaged, the executable is Electron itself and is never registered.
function loginItemState(): LoginItemState {
  if (!supportsLoginItem(process.platform) || !app.isPackaged) return { supported: false, enabled: false }
  return { supported: true, enabled: launchesAtLogin(process.platform, app.getLoginItemSettings()) }
}
ipcMain.handle('antumi:login-item-get', () => loginItemState())
ipcMain.handle('antumi:login-item-set', (event, enabled: unknown) => {
  if (!fromMain(event.sender) || typeof enabled !== 'boolean') return
  if (loginItemState().supported) app.setLoginItemSettings({ openAtLogin: enabled })
  return loginItemState()
})
ipcMain.handle('antumi:close-confirm-response', async (event, response: unknown) => {
  if (!fromMain(event.sender)) return
  const parsed = CloseConfirmResponse.safeParse(response)
  if (parsed.success) await closeController.resolveConfirm(parsed.data)
})

// Files an agent wrote, served to the preview frames in the chat: antumi-preview://file/<path>.
// Registered before the app is ready, as a standard scheme so relative links inside a page resolve.
const PREVIEW_SCHEME = 'antumi-preview'
protocol.registerSchemesAsPrivileged([
  { scheme: PREVIEW_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  { scheme: AGENT_PREVIEW_SCHEME, privileges: { standard: true, secure: true, stream: true } },
  { scheme: VISUALIZATION_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: PLUGIN_PAGE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: WALLPAPER_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }
])
const visualizationPages = new VisualizationPages()
const agentPreviewPages = new AgentPreviewPages()
const pluginPages = new PluginPageBundles()
const wallpaperStore = new WallpaperStore(join(app.getPath('userData'), 'wallpaper'))
const voiceDir = join(app.getPath('userData'), 'voice')
const voiceService = new VoiceService({
  voiceDir,
  secretsFile: join(voiceDir, 'secrets.json'),
  platform: process.platform,
  arch: process.arch,
  cipher: {
    isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
    encryptString: (plain) => safeStorage.encryptString(plain),
    decryptString: (encrypted) => safeStorage.decryptString(encrypted)
  },
  // Uses Chromium's network stack when proxy is needed (Groq/OpenAI/GitHub), and Node's direct
  // fetch for domestic/local endpoints so audio uploads do not detour through overseas proxies.
  fetchImpl: (url, init) => net.fetch(url, init),
  directFetchImpl: (url, init) => fetch(url, init),
  microphoneAccess: process.platform === 'darwin' ? {
    getStatus: () => systemPreferences.getMediaAccessStatus('microphone'),
    ask: () => systemPreferences.askForMediaAccess('microphone')
  } : undefined,
  onInstallStateChanged: (state) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('antumi:voice-install-state', state)
    }
  }
})

const PREVIEW_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.avif': 'image/avif', '.bmp': 'image/bmp',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf'
}
// The page may style itself and run its own scripts, but reach nothing else: no network, no other
// frames, no forms, no parent. The renderer's sandbox on the frame keeps it off the app too. The
// frame has no origin of its own (sandboxed), so its files are named by scheme rather than 'self'.
const previewPolicy = (source: string) => [
  "default-src 'none'", `style-src ${source} 'unsafe-inline'`, `img-src ${source} data: blob:`, `font-src ${source} data:`,
  `script-src ${source} 'unsafe-inline'`, `media-src ${source} data: blob:`, "connect-src 'none'", "frame-src 'none'",
  "base-uri 'none'", "form-action 'none'"
].join('; ')

const PREVIEW_MAX_BYTES = 32 * 1024 * 1024

function previewResponse(real: string, body: Buffer, source = `${PREVIEW_SCHEME}:`): Response {
  const type = PREVIEW_TYPES[extname(real).toLowerCase()] ?? 'application/octet-stream'
  const content = type.startsWith('text/html') ? previewHtml(body.toString('utf8')) : body
  return new Response(content, { headers: { 'content-type': type, 'content-security-policy': previewPolicy(source), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })
}

async function servePreview(request: Request): Promise<Response> {
  const named = decodePreviewRequestPath(request.url, false)
  if (!named) return new Response('not found', { status: 404 })
  // A file of a backend this machine has no path to is read through its way there.
  const remote = backend.files()?.read(named, PREVIEW_MAX_BYTES)
  if (remote) {
    const found = await remote
    return found.kind === 'file' ? previewResponse(found.real, found.bytes) : new Response('not found', { status: 404 })
  }
  // A Windows path comes as /C:/x (see urlPath in the renderer).
  const spelled = decodePreviewRequestPath(request.url, process.platform === 'win32')
  if (!spelled) return new Response('not found', { status: 404 })
  // A file of a backend in WSL is read where this machine reaches it.
  const path = backend.fromBackendPath(spelled)
  if (!path || !isAbsolute(path)) return new Response('not found', { status: 404 })
  try {
    // The path as it really is: a link may not lead the frame somewhere else under a page's name.
    const real = await realpath(path)
    const info = await stat(real)
    if (!info.isFile() || info.size > PREVIEW_MAX_BYTES) return new Response('not found', { status: 404 })
    return previewResponse(real, await readFile(real))
  } catch {
    return new Response('not found', { status: 404 })
  }
}

// Main stays thin: tasks, git and PTYs live in core/daemon, so the window
// can close or crash without touching running agents. Browser tabs are the one exception, and
// they are kept apart from the window for the same reason.
// The lights sit in the middle of the title bar's row: the pane headers' height, or the lower title
// bar of its own the renderer shows with the menu collapsed to icons (styles.css, window-frame.css).
const TRAFFIC_LIGHTS = { x: 20, y: 19 }
const COMPACT_TRAFFIC_LIGHTS = { x: 20, y: 13 }

function createWindow(): void {
  // On macOS the sidebar and pane headers take the title bar's place; the renderer
  // mirrors this check (desktop-bridge applyTitleBar) to lay out around the lights.
  const insetTitleBar = process.platform === 'darwin'
  const win = new BrowserWindow({
    icon: windowIcon(),
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: 'Antumi',
    titleBarStyle: insetTitleBar ? 'hidden' : 'default',
    trafficLightPosition: insetTitleBar ? TRAFFIC_LIGHTS : undefined,
    // Elsewhere the frame stays the system's, without Electron's stock menu bar: Antumi has no menu
    // of its own, and Alt still shows that one.
    autoHideMenuBar: !insetTitleBar,
    show: false,
    webPreferences: {
      preload: PRELOAD,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  mainWindow = win
  mainRendererReady = false
  win.on('close', (event) => { void closeController.handleClose(event).catch((error: unknown) => console.error('[antumi] window close failed', error)) })
  win.webContents.on('render-process-gone', () => {
    if (mainWindow === win) { mainRendererReady = false; closeController.cancelPrompt(); desktopPet.setMainWindowAlive(false) }
  })
  win.webContents.on('did-start-navigation', (_event, _url, inPlace, isMainFrame) => {
    if (mainWindow === win && isMainFrame && !inPlace) {
      mainRendererReady = false
      closeController.cancelPrompt()
    }
  })
  win.once('ready-to-show', () => win.show())
  if (insetTitleBar) {
    // Fullscreen hides the traffic lights, so the renderer drops the space kept for them.
    // Resent on every load so a reload while fullscreen keeps the right layout.
    const sendFullScreen = () => win.webContents.send('antumi:full-screen', win.isFullScreen())
    win.on('enter-full-screen', sendFullScreen)
    win.on('leave-full-screen', sendFullScreen)
    win.webContents.on('did-finish-load', sendFullScreen)
  }
  // Back in the window, the user sees what waits in its chat; the card has done its job.
  win.on('focus', () => requestPopup.want(false))
  // The card is the window's: it goes with it, so a closed window leaves nothing on screen.
  win.once('closed', () => {
    closeController.cancelPrompt()
    if (mainWindow === win) { mainRendererReady = false; mainWindow = null }
    requestPopup.destroy()
    desktopPet.setMainWindowAlive(false)
    if (appQuitting || process.platform !== 'darwin') desktopPet.destroy()
  })
  loadRenderer(win)
  slot.attachWindow(win)
  win.webContents.on('did-finish-load', () => {
    if (mainWindow === win) { mainRendererReady = true; desktopPet.setMainWindowAlive(true); panelWindows.announce() }
  })
}

function loadRenderer(win: BrowserWindow, hash?: string): void {
  const owner = win.webContents.id
  // A visualization or a plugin page may run scripts, but cannot replace its sandbox with a remote
  // page, nor with another of its kind: only the renderer points a frame at one.
  const framed = [PREVIEW_SCHEME, AGENT_PREVIEW_SCHEME, VISUALIZATION_SCHEME, PLUGIN_PAGE_SCHEME].map((scheme) => `${scheme}:`)
  win.webContents.on('will-frame-navigate', (event) => {
    const from = event.frame?.url ?? ''
    if (!event.isMainFrame && (from.startsWith(`${AGENT_PREVIEW_SCHEME}:`) || from.startsWith(`${VISUALIZATION_SCHEME}:`) || from.startsWith(`${PLUGIN_PAGE_SCHEME}:`) || !framed.some((scheme) => event.url.startsWith(scheme)) && event.url !== 'about:blank')) event.preventDefault()
  })
  const release = () => { visualizationPages.remove(owner); agentPreviewPages.remove(owner); pluginPages.removeOwner(owner) }
  win.webContents.on('destroyed', release)
  win.webContents.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => { if (isMainFrame) release() })
  // A file dropped outside a drop target would otherwise replace the app with that file.
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== win.webContents.getURL()) {
      event.preventDefault()
    }
  })
  // A link in a reply: a web page goes to the browser (a dev server's http:// too), and a note to
  // Obsidian, whose scheme only opens, searches or makes notes in the user's own vaults; nothing
  // else may open a window, or start an app through its scheme.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) || /^obsidian:/i.test(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })
  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(hash ? `${process.env.ELECTRON_RENDERER_URL}#${hash}` : process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), hash ? { hash } : {})
  }
}

function bringMainWindowUp(): BrowserWindow | null {
  if (appQuitting) return null
  if (!mainWindow || mainWindow.isDestroyed()) createWindow()
  const win = mainWindow
  if (!win) return null
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  return win
}

function sendWhenLoaded(win: BrowserWindow, channel: string, payload: unknown): void {
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', () => win.webContents.send(channel, payload))
  else win.webContents.send(channel, payload)
}

// Brings the main window up, on a page the renderer is told of when there is one.
function revealMainWindow(target?: unknown): void {
  const win = bringMainWindowUp()
  if (win && target !== undefined) sendWhenLoaded(win, 'antumi:notification-click', target)
}

// A notification from the backend left behind: the window confirms the switch, as the picker does.
function revealWatchedNotification(location: BackendLocation, target: NoticeTarget): void {
  const win = bringMainWindowUp()
  if (win) sendWhenLoaded(win, 'antumi:watched-notification-click', { location, target })
}

// The arguments of the relaunched instance: an older target is dropped, and the one wanted now
// carried in its place, so a click that starts the app again opens what was clicked.
function relaunchArgs(target?: NoticeTarget): string[] {
  const args = process.argv.slice(1)
  const at = args.indexOf('--open-target')
  if (at >= 0) args.splice(at, 2)
  if (target) args.push('--open-target', openTargetArgument(target))
  return args
}

// Switching restarts the app; what is left behind is written down first, so the next instance can
// watch it, and a target a notification asked for rides along to be opened on the other side.
async function switchBackend(location: BackendLocation, target?: NoticeTarget): Promise<boolean> {
  try {
    const current = await backend.runningLocation()
    if (sameLocation(current, location)) {
      if (target) revealMainWindow(target)
      return true
    }
    await writeWatchedBackend(watchedFile, current)
    await backend.choose(location)
    app.relaunch({ args: relaunchArgs(target) })
    app.quit()
    return true
  } catch (error) {
    console.error('[antumi] the backend did not switch', error)
    return false
  }
}

// The app just started: watch the backend it was on before the switch, unless it came back to it.
function startWatchedBackend(): Promise<void> {
  return takeWatchedBackend(watchedFile).then(async (location) => {
    if (!location || appQuitting) return
    const current = await backend.runningLocation()
    if (sameLocation(current, location)) return
    const watched = backend.watch(location)
    // WSL is not watched for now: the picker offers it, but nothing here can look inside.
    if (!watched) return
    watchedBackend = { location, backend: watched }
  })
}

const requestPopup = new RequestPopup(() => {
  const win = new BrowserWindow(popupWindowOptions(PRELOAD))
  loadRenderer(win, 'request-popup')
  return win
})

const desktopPet = new DesktopPetWindow({
  create: () => {
    const win = new BrowserWindow(desktopPetWindowOptions(PRELOAD))
    loadRenderer(win, 'desktop-pet')
    return win
  },
  onPositionSaved: (position) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('antumi:desktop-pet-position-saved', position)
    else desktopPet.notifyPositionSaved(position)
  },
  onMiniChanged: (edge) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('antumi:desktop-pet-mini-changed', edge)
    else desktopPet.notifyMiniChanged(edge)
  }
})

const PANEL_TITLE: Record<PanelKind, { en: string; zh: string }> = {
  browser: { en: 'Browser', zh: '浏览器' },
  files: { en: 'Files', zh: '文件' },
  git: { en: 'Git', zh: 'Git' },
  terminal: { en: 'Terminal', zh: '终端' }
}

function createPanelWindow(kind: PanelKind, slot: number): BrowserWindow {
  const win = new BrowserWindow({
    icon: windowIcon(),
    width: 1100,
    height: 760,
    minWidth: 720,
    minHeight: 480,
    title: uiText(PANEL_TITLE[kind].en, PANEL_TITLE[kind].zh),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  // The page's title is the app name; this window is one panel, and says so.
  win.on('page-title-updated', (event) => event.preventDefault())
  const displays = screen.getAllDisplays()
  const mainBounds = mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : null
  const mainDisplay = mainBounds ? screen.getDisplayMatching(mainBounds) : screen.getPrimaryDisplay()
  win.setBounds(panelWindowBounds(mainDisplay.workArea, displays.filter((display) => display.id !== mainDisplay.id).map((display) => display.workArea), slot))
  win.once('ready-to-show', () => win.show())
  loadRenderer(win, panelWindowHash(kind))
  return win
}

const panelWindows = new PanelWindows(createPanelWindow, (message) => {
  mainWindow?.webContents.send('antumi:panel-windows', message)
})

function fromMain(sender: WebContents): boolean {
  return sender === mainWindow?.webContents
}

// The browser panel's say over the tab on show: which one, where it sits, whether something is
// over it. Bounds arrive as the renderer's CSS pixels; the window's zoom turns them into points.
const Bounds = z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().finite().min(0), height: z.number().finite().min(0) })
ipcMain.on('antumi:compact-title-bar', (event, compact: unknown) => {
  const owner = BrowserWindow.fromWebContents(event.sender)
  if (!owner || process.platform !== 'darwin' || typeof compact !== 'boolean') return
  owner.setWindowButtonPosition(compact ? COMPACT_TRAFFIC_LIGHTS : TRAFFIC_LIGHTS)
})
ipcMain.on('antumi:panel-shortcuts', (event, settings: unknown) => {
  if (event.sender !== mainWindow?.webContents) return
  const parsed = ShortcutSettings.safeParse(settings)
  if (parsed.success) slot.setPanelShortcuts(parsed.data)
})
ipcMain.handle('antumi:browser-show', (event, tabId: unknown) => {
  const owner = BrowserWindow.fromWebContents(event.sender)
  if (!owner) return
  const id = typeof tabId === 'string' ? tabId : null
  slot.show(owner, id, id ? (browserHost?.viewOf(id) ?? null) : null, id ? (browserHost?.viewportOf(id) ?? null) : null)
})
ipcMain.on('antumi:browser-bounds', (event, bounds: unknown) => {
  const owner = BrowserWindow.fromWebContents(event.sender)
  const parsed = Bounds.safeParse(bounds)
  if (!owner || !parsed.success) return
  const zoom = event.sender.getZoomFactor()
  const { x, y, width, height } = parsed.data
  slot.setBounds(owner, { x: Math.round(x * zoom), y: Math.round(y * zoom), width: Math.round(width * zoom), height: Math.round(height * zoom) })
})
ipcMain.handle('antumi:browser-occluded', (event, occluded: unknown) => {
  const owner = BrowserWindow.fromWebContents(event.sender)
  if (owner) slot.setOccluded(owner, occluded === true)
})
ipcMain.handle('antumi:browser-snapshot', async (event) => {
  const owner = BrowserWindow.fromWebContents(event.sender)
  return owner ? slot.snapshot(owner) : null
})

const PanelShortcut = z.object({ action: ShortcutAction, addressFocused: z.boolean() })

ipcMain.on('antumi:panel-host-ready', (event) => {
  if (fromMain(event.sender)) panelWindows.announce()
})
ipcMain.on('antumi:panel-receipt', (event, payload: unknown) => {
  if (!fromMain(event.sender)) return
  const parsed = PanelReceipt.safeParse(payload)
  if (parsed.success) panelWindows.acknowledge(parsed.data.id, parsed.data.accepted)
})

ipcMain.handle('antumi:panel-window-open', (event, kind: unknown, commands: unknown) => {
  if (!fromMain(event.sender)) return false
  const parsedKind = parsePanelKind(kind)
  const parsedCommands = parsePanelCommands(commands)
  if (!parsedKind || !parsedCommands) return false
  panelWindows.open(parsedKind, parsedCommands)
  return true
})
ipcMain.handle('antumi:panel-window-focus', (event, kind: unknown) => {
  if (!fromMain(event.sender)) return
  const parsed = parsePanelKind(kind)
  if (parsed) panelWindows.focus(parsed)
})
ipcMain.handle('antumi:panel-window-close', (event, kind: unknown) => {
  if (!fromMain(event.sender)) return
  const parsed = parsePanelKind(kind)
  if (parsed) panelWindows.dismiss(parsed)
})
ipcMain.on('antumi:panel-window-command', (event, kind: unknown, command: unknown) => {
  if (!fromMain(event.sender)) return
  const parsedKind = parsePanelKind(kind)
  const parsedCommands = parsePanelCommands([command])
  const parsed = parsedCommands?.[0]
  if (parsedKind && parsed) panelWindows.send(parsedKind, parsed)
})
ipcMain.on('antumi:panel-window-dock', (event, payload: unknown) => {
  const kind = panelWindows.owns(event.sender)
  const parsed = parseDockPayload(payload)
  if (kind && parsed && parsed.docked === kind) {
    if (!mainWindow) createWindow()
    panelWindows.dock(kind, parsed)
  }
})
ipcMain.on('antumi:panel-window-hide', (event, payload: unknown) => {
  const kind = panelWindows.owns(event.sender)
  const parsed = parseHandoff(payload)
  if (kind && parsed) {
    // On Windows/Linux the last window closes the app, including any unclaimed file handoff.
    if (parsed.files && !mainWindow && process.platform !== 'darwin') createWindow()
    panelWindows.hide(kind, parsed)
  }
})
ipcMain.handle('antumi:panel-quote', (event, payload: unknown) => {
  if (!panelWindows.owns(event.sender)) return false
  const parsed = PanelQuote.safeParse(payload)
  if (!parsed.success) return false
  if (!mainWindow) createWindow()
  return panelWindows.deliver({ type: 'quote', ...parsed.data })
})
ipcMain.handle('antumi:panel-browser-context', (event, payload: unknown) => {
  if (!panelWindows.owns(event.sender)) return false
  const parsed = PanelBrowserContext.safeParse(payload)
  if (!parsed.success) return false
  if (!mainWindow) createWindow()
  return panelWindows.deliver({ type: 'browser-context', ...parsed.data })
})
ipcMain.on('antumi:panel-shortcut', (event, payload: unknown) => {
  if (!panelWindows.owns(event.sender)) return
  const parsed = PanelShortcut.safeParse(payload)
  if (parsed.success) mainWindow?.webContents.send('antumi:panel-shortcut', parsed.data)
})

// The version that runs, which a build may set apart from the source's package.json (a beta).
ipcMain.handle('antumi:app-version', () => app.getVersion())
ipcMain.handle('antumi:visualization-create', (event, document: unknown) => {
  if (event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid visualization owner')
  return visualizationPages.create(event.sender.id, document)
})
ipcMain.handle('antumi:visualization-remove', (event, url: unknown) => {
  if (event.senderFrame === event.sender.mainFrame && typeof url === 'string') visualizationPages.remove(event.sender.id, url)
})
ipcMain.handle('antumi:agent-preview-create', (event, reference: unknown) => {
  if (event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid preview owner')
  return agentPreviewPages.create(event.sender.id, AgentPreviewRef.parse(reference))
})
ipcMain.handle('antumi:agent-preview-remove', (event, host: unknown) => {
  if (event.senderFrame === event.sender.mainFrame && typeof host === 'string') agentPreviewPages.remove(event.sender.id, host)
})
ipcMain.handle('antumi:plugin-page-create', (event, files: unknown) => {
  if (event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid plugin page owner')
  return pluginPages.create(event.sender.id, PluginPageFiles.parse(files))
})
ipcMain.handle('antumi:plugin-page-remove', (event, url: unknown) => {
  if (event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid plugin page owner')
  if (typeof url === 'string') pluginPages.remove(event.sender.id, url)
})

const validWallpaperSender = (event: Electron.IpcMainInvokeEvent) => event.senderFrame === event.sender.mainFrame && !requestPopup.owns(event.sender) && !desktopPet.owns(event.sender)
ipcMain.handle('antumi:wallpaper-get', (event) => validWallpaperSender(event) ? wallpaperStore.getState() : null)
ipcMain.handle('antumi:wallpaper-pick', async (event) => {
  if (!validWallpaperSender(event)) return { ok: false, reason: 'invalid-file' }
  const options: OpenDialogOptions = {
    title: uiText('Choose background image', '选择背景图片'),
    properties: ['openFile'],
    filters: [{ name: uiText('Images', '图片'), extensions: [...WALLPAPER_DIALOG_EXTENSIONS] }]
  }
  const window = BrowserWindow.fromWebContents(event.sender)
  const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
  if (result.canceled || !result.filePaths[0]) return { ok: false, reason: 'canceled' }
  return wallpaperStore.setFromFile(result.filePaths[0])
})
ipcMain.handle('antumi:wallpaper-set-file', (event, localPath: unknown) => {
  if (!validWallpaperSender(event) || typeof localPath !== 'string') return { ok: false, reason: 'invalid-file' }
  return wallpaperStore.setFromFile(localPath)
})
ipcMain.handle('antumi:wallpaper-set-bytes', (event, bytes: unknown) => {
  if (!validWallpaperSender(event) || !(bytes instanceof Uint8Array)) return { ok: false, reason: 'invalid-file' }
  if (bytes.byteLength > MAX_WALLPAPER_BYTES) return { ok: false, reason: 'too-large' }
  return wallpaperStore.setFromBytes(bytes)
})
ipcMain.handle('antumi:wallpaper-clear', async (event) => {
  if (!validWallpaperSender(event)) return false
  return wallpaperStore.clear().then(() => true, () => false)
})

// Built-in voice input: audio capture happens in the main window while model downloads, encrypted
// API keys and local sherpa-onnx execution stay in main.
const validVoiceSender = (event: Electron.IpcMainInvokeEvent) => fromMain(event.sender) && event.senderFrame === event.sender.mainFrame
ipcMain.handle('antumi:voice-install-state', (event, customModelDir: unknown) => {
  if (!validVoiceSender(event)) return null
  return voiceService.getInstallState(typeof customModelDir === 'string' ? customModelDir : null)
})
ipcMain.handle('antumi:voice-install-start', (event, payload: unknown, customModelDir: unknown) => {
  if (!validVoiceSender(event)) return null
  const parsed = VoiceDownloadRequest.safeParse(payload)
  if (!parsed.success) return null
  return voiceService.installLocal(parsed.data.source, typeof customModelDir === 'string' ? customModelDir : null)
})
ipcMain.handle('antumi:voice-install-cancel', (event) => {
  if (!validVoiceSender(event)) return
  voiceService.cancelInstall()
})
ipcMain.handle('antumi:voice-uninstall', (event) => {
  if (!validVoiceSender(event)) return null
  return voiceService.uninstallLocal()
})
ipcMain.handle('antumi:voice-pick-model-dir', async (event) => {
  if (!validVoiceSender(event)) return { ok: false, reason: 'canceled' }
  const options: OpenDialogOptions = {
    title: uiText('Choose SenseVoiceSmall model folder', '选择 SenseVoiceSmall 模型目录'),
    properties: ['openDirectory']
  }
  const window = BrowserWindow.fromWebContents(event.sender)
  const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
  if (result.canceled || !result.filePaths[0]) return { ok: false, reason: 'canceled' }
  return voiceService.validateCustomModel(result.filePaths[0])
})
ipcMain.handle('antumi:voice-secret-state', (event, preset: unknown) => {
  if (!validVoiceSender(event)) return null
  const parsed = VoiceApiPreset.safeParse(preset)
  if (!parsed.success) return null
  return voiceService.getSecretState(parsed.data)
})
ipcMain.handle('antumi:voice-save-api-key', (event, payload: unknown) => {
  if (!validVoiceSender(event)) return null
  const parsed = VoiceApiKeySaveRequest.safeParse(payload)
  if (!parsed.success) return null
  return voiceService.saveApiKey(parsed.data.preset, parsed.data.apiKey)
})
ipcMain.handle('antumi:voice-test-api', (event, payload: unknown) => {
  if (!validVoiceSender(event)) return { ok: false, code: 'canceled', message: 'Invalid sender' }
  const parsed = VoiceTestApiRequest.safeParse(payload)
  if (!parsed.success) return { ok: false, code: 'invalid-url', message: 'Invalid voice API parameters' }
  return voiceService.testApi(parsed.data)
})
ipcMain.handle('antumi:voice-api-quota', (event, payload: unknown) => {
  if (!validVoiceSender(event)) return { ok: false, code: 'network-error', message: 'Invalid sender' }
  const parsed = VoiceQuotaQueryRequest.safeParse(payload)
  if (!parsed.success) return { ok: false, code: 'invalid-url', message: 'Invalid voice quota parameters' }
  return voiceService.getApiQuota(parsed.data)
})
ipcMain.handle('antumi:voice-permission', (event) => {
  if (!validVoiceSender(event)) return { granted: false, status: 'denied' }
  return voiceService.ensureMicrophonePermission()
})
ipcMain.handle('antumi:voice-transcribe', (event, payload: unknown) => {
  if (!validVoiceSender(event)) return { ok: false, code: 'canceled', message: 'Invalid sender' }
  const parsed = VoiceTranscribeRequest.safeParse(payload)
  if (!parsed.success) return { ok: false, code: 'invalid-response', message: 'Invalid audio payload' }
  return voiceService.transcribe(parsed.data)
})
ipcMain.handle('antumi:voice-open-external', async (event, url: unknown) => {
  if (!validVoiceSender(event) || typeof url !== 'string' || !/^https:\/\//i.test(url)) return false
  await shell.openExternal(url)
  return true
})

ipcMain.handle('antumi:core-endpoint', () => {
  // Not while an update stops core to replace its files.
  if (updater?.current().status !== 'installing') backend.restoreCore()
  return backend.coreEndpoint()
})

// Where the backend runs, and the choice of it for the next start: the app talks to one backend
// for as long as it runs, so a new choice restarts it.
ipcMain.handle('antumi:backend-location', () => backend.state())
ipcMain.handle('antumi:ssh-startup', () => backend.sshStartup())
// Where the backend runs and whether its files are reached here, without listing WSL distros:
// asked as each window opens, and each time a folder is picked.
ipcMain.handle('antumi:backend-access', async () => {
  await backend.start()
  return backend.access()
})
ipcMain.handle('antumi:backend-location-set', async (_event, location: unknown, target: unknown) => {
  const parsed = BackendLocation.safeParse(location)
  if (!parsed.success) return false
  const wanted = target === undefined ? null : NoticeTarget.safeParse(target)
  if (wanted && !wanted.success) return false
  return switchBackend(parsed.data, wanted?.success ? wanted.data : undefined)
})
// Keep or forget a server in the runtime location picker; this restarts nothing.
ipcMain.handle('antumi:backend-server-saved', async (_event, request: unknown) => {
  const parsed = SaveBackendServer.safeParse(request)
  if (!parsed.success) return null
  try {
    return await backend.setServerSaved(parsed.data)
  } catch {
    return null
  }
})
// A file or folder dropped on the window, put where the backend runs for core to read there: its
// path there, or what went wrong as { error }. Refused where core reads this machine's files itself.
ipcMain.handle('antumi:put-dropped', async (_event, local: unknown) => {
  if (typeof local !== 'string' || !isAbsolute(local)) return { error: uiText('Invalid file path', '文件路径无效') }
  const files = backend.files()
  if (!files) return { error: uiText('Antumi reads the files of this computer itself', 'Antumi 能直接读到这台电脑上的文件') }
  const done = await files.put(local, 'drops')
  if (done.kind === 'ok') return { path: done.path }
  if (done.kind === 'too-large') return { error: uiText('Over 100 MB, too large to put on the server', '超过 100 MB，不能放到服务器上') }
  return { error: uiText(`Could not put it on the server: ${done.detail}`, `没能放到服务器上：${done.detail}`) }
})

// A file dropped on the window, named as core reads it. Synchronous, as the drop's handler is.
ipcMain.on('antumi:backend-path', (event, path: unknown) => {
  event.returnValue = typeof path === 'string' ? backend.toBackendPath(path) : null
})

// A folder or file the user picked, as core names it. One a backend in WSL cannot reach (another
// distro's, a network share), or any on this machine for a backend that has no path to them (a
// server), is said so rather than handed over as a path that leads nowhere.
function picked(window: BrowserWindow | null, path: string | undefined): string | null {
  if (!path) return null
  const named = backend.toBackendPath(path)
  if (named) return named
  const message = backend.files()
    ? uiText('Antumi runs on another machine, which cannot reach the files of this computer', 'Antumi 运行在另一台机器上，访问不到这台电脑上的文件')
    : uiText('This place cannot be reached from the WSL distro Antumi runs in', '运行 Antumi 的 WSL 发行版访问不到这个位置')
  const options = { type: 'warning' as const, message, detail: path }
  if (window && !window.isDestroyed()) dialog.showMessageBoxSync(window, options)
  else dialog.showMessageBoxSync(options)
  return null
}

// Drives prefers-color-scheme in every window and the native chrome with it.
ipcMain.handle('antumi:set-theme', (_event, theme: unknown) => {
  if (theme === 'system' || theme === 'light' || theme === 'dark') {
    nativeTheme.themeSource = theme
  }
})

ipcMain.handle('antumi:set-language', (event, locale: unknown) => {
  if (event.sender !== mainWindow?.webContents && !requestPopup.owns(event.sender)) return
  const parsed = UiLocale.safeParse(locale)
  if (!parsed.success || parsed.data === uiLocale) return
  uiLocale = parsed.data
  refreshTrayMenu()
  Menu.setApplicationMenu(Menu.buildFromTemplate(applicationMenu(uiLocale, process.platform)))
})

// Chrome's words for a page that asks before it is left, over the window the user is in. Modal and
// synchronous: Electron needs the answer before the page's leaving goes on or is called off.
function confirmLeavePage(): boolean {
  const window = BrowserWindow.getFocusedWindow() ?? mainWindow
  const options = {
    type: 'question' as const,
    buttons: [uiText('Leave', '离开'), uiText('Stay', '留下')],
    defaultId: 1,
    cancelId: 1,
    message: uiText('Leave site?', '离开此网站？'),
    detail: uiText('Changes you made may not be saved.', '系统可能不会保存您所做的更改。')
  }
  return (window && !window.isDestroyed() ? dialog.showMessageBoxSync(window, options) : dialog.showMessageBoxSync(options)) === 0
}

ipcMain.handle('antumi:pick-plugin', async (event, kind: unknown) => {
  if (kind !== 'directory' && kind !== 'zip') return null
  const options: OpenDialogOptions = kind === 'directory'
    ? { title: uiText('Choose plugin directory', '选择插件目录'), properties: ['openDirectory'] }
    : { title: uiText('Choose plugin ZIP', '选择插件 ZIP'), properties: ['openFile'], filters: [{ name: uiText('Plugin ZIP', '插件 ZIP'), extensions: ['zip'] }] }
  const window = BrowserWindow.fromWebContents(event.sender)
  const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
  return result.canceled ? null : picked(window, result.filePaths[0])
})

ipcMain.handle('antumi:pick-pet', async (event, kind: unknown) => {
  if (kind !== 'directory' && kind !== 'zip') return null
  const options: OpenDialogOptions = kind === 'directory'
    ? { title: uiText('Choose pet folder', '选择宠物文件夹'), properties: ['openDirectory'] }
    : { title: uiText('Choose pet ZIP', '选择宠物压缩包'), properties: ['openFile'], filters: [{ name: uiText('Pet ZIP', '宠物压缩包'), extensions: ['zip'] }] }
  const window = BrowserWindow.fromWebContents(event.sender)
  const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
  return result.canceled ? null : picked(window, result.filePaths[0])
})

ipcMain.handle('antumi:pick-folder', async (event, defaultPath: unknown, title: unknown) => {
  const options: OpenDialogOptions = {
    title: typeof title === 'string' && title ? title : uiText('Choose code repository', '选择代码仓库'),
    properties: ['openDirectory'],
    // The renderer names a place as core does.
    defaultPath: (typeof defaultPath === 'string' ? backend.fromBackendPath(defaultPath) : null) ?? backend.dialogStart()
  }
  const window = BrowserWindow.fromWebContents(event.sender)
  const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
  return result.canceled ? null : picked(window, result.filePaths[0])
})

// Bookmarks to bring into the built-in browser: from another browser's profile on this machine, or
// from a page of them a browser exported. Read here, where the user's files are; core keeps them.
// A path the renderer named, which is core's, as this machine opens it. `~` is core's home: a
// backend in WSL has put the distro's there already, one on this machine has this machine's.
function hereOf(path: string): string | null {
  const here = backend.fromBackendPath(path)
  return here !== null && (here === '~' || /^~[\\/]/.test(here)) ? join(homedir(), here.slice(1)) : here
}

const bookmarkPlaces = (): BookmarkPlaces => ({ platform: process.platform, home: homedir(), env: process.env })
ipcMain.handle('antumi:browser-homepage', async () => {
  try { return await defaultBrowserHomepage(app.getApplicationNameForProtocol('https://'), bookmarkPlaces()) } catch { return null }
})
ipcMain.handle('antumi:bookmark-sources', () => findBookmarkSources(bookmarkPlaces()))
ipcMain.handle('antumi:bookmark-read', (_event, id: unknown) => (typeof id === 'string' ? readBookmarkSource(id, bookmarkPlaces()) : []))
ipcMain.handle('antumi:bookmark-pick-html', async (event) => {
  const options: OpenDialogOptions = {
    title: uiText('Choose exported bookmarks', '选择导出的收藏文件'),
    properties: ['openFile'],
    filters: [{ name: uiText('Bookmarks page', '收藏网页文件'), extensions: ['html', 'htm'] }]
  }
  const window = BrowserWindow.fromWebContents(event.sender)
  const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
  const file = result.canceled ? null : result.filePaths[0]
  if (!file) return null
  const info = await stat(file)
  if (info.size > 64 * 1024 * 1024) return []
  return htmlBookmarks(await readFile(file, 'utf8'))
})

// Shows a file a reply names in the system's file manager: the first of the paths the renderer
// resolved it to that exists. Showing never opens or runs it, so a path an agent wrote cannot start
// anything.
ipcMain.handle('antumi:reveal-file', async (_event, candidates: unknown) => {
  // Files this machine has no path to are in no file manager here.
  if (!Array.isArray(candidates) || backend.files()) return null
  for (const candidate of candidates.slice(0, 20)) {
    if (typeof candidate !== 'string') continue
    const path = hereOf(candidate)
    if (!path || !isAbsolute(path)) continue
    try {
      await stat(path)
    } catch {
      continue
    }
    shell.showItemInFolder(path)
    return path
  }
  return null
})

// A file of a backend this machine has no path to, opened here: a copy in this machine's temporary
// folder, as VS Code's remote windows open one, so the default app shows it. Changes stay here.
const SERVER_COPY_MAX_BYTES = 100 * 1024 * 1024
async function openServerFile(named: string, read: Promise<BackendFileRead>): Promise<string> {
  const found = await read
  if (found.kind === 'not-a-file') return uiText('A folder on the server cannot be opened on this computer', '服务器上的文件夹不能在这台电脑上打开')
  if (found.kind === 'too-large') return uiText('The file is over 100 MB, too large to open from the server', '文件超过 100 MB，不能从服务器上打开')
  if (found.kind !== 'file') return uiText(`Cannot open file: ${named}`, `无法打开文件：${named}`)
  const folder = join(app.getPath('temp'), 'antumi-server-files', createHash('sha256').update(found.real).digest('hex').slice(0, 16))
  await mkdir(folder, { recursive: true })
  const copy = join(folder, basename(found.real))
  await writeFile(copy, found.bytes)
  return shell.openPath(copy)
}

ipcMain.handle('antumi:open-file', async (_event, named: unknown) => {
  const remote = typeof named === 'string' ? backend.files()?.read(named, SERVER_COPY_MAX_BYTES) : undefined
  if (remote && typeof named === 'string') return openServerFile(named, remote).catch(() => uiText(`Cannot open file: ${named}`, `无法打开文件：${named}`))
  const file = typeof named === 'string' ? backend.fromBackendPath(named) : null
  if (!file || !isAbsolute(file) || file.includes('\0')) return uiText('Invalid file path', '文件路径无效')
  try {
    const info = await stat(file)
    if (!info.isFile() && !info.isDirectory()) return uiText('This file cannot be opened', '不支持打开此文件')
    return await shell.openPath(file)
  } catch {
    return uiText(`Cannot open file: ${file}`, `无法打开文件：${file}`)
  }
})

// Moves a core-verified native agent rule file to the local OS Recycle Bin / Trash on explicit user
// request from Settings -> Coding Rules. Refuses subframes, remote/WSL backends, and arbitrary paths.
ipcMain.handle('antumi:trash-native-rule-file', (event, payload: unknown) => {
  if (!fromMain(event.sender) || event.senderFrame !== event.sender.mainFrame) {
    return { ok: false, reason: 'invalid-sender' }
  }
  return trashNativeRuleFile(payload, {
    isLocalBackend: () => backend.access().where === null,
    getCoreEndpoint: () => backend.coreEndpoint(),
    trashItem: (filePath) => shell.trashItem(filePath)
  })
})

// The editors and terminals installed here, looked for once a run: apps come and go rarely, and a
// new one shows after a restart.
let apps: Promise<InstalledApp[]> | null = null
const exists = (path: string) => stat(path).then(() => true, () => false)
const foundApps = () => (apps ??= installedApps(process.platform, homedir(), exists))

// Each with its own icon, read from the app itself, so nothing of a brand is bundled here. As the
// Finder shows it: getFileIcon goes by the extension on macOS, so every .app gets the same one.
// Where this machine has no path to the backend's files, only those that open them there themselves.
ipcMain.handle('antumi:open-with-apps', async () => Promise.all((await foundApps()).filter((entry) => backend.files()?.editors.includes(entry.id) ?? true).map(async ({ path, ...entry }) => {
  const icon = await nativeImage.createThumbnailFromPath(path, { width: 64, height: 64 }).then((image) => image.toDataURL(), () => null)
  return { ...entry, icon }
})))

// A file opened in one of those apps, named by its id: the renderer never names what runs.
ipcMain.handle('antumi:open-with', async (_event, named: unknown, id: unknown) => {
  // Where this machine has no path to the file, only an editor that reaches it itself, by its URL.
  const files = backend.files()
  if (files) {
    if (typeof named !== 'string' || !named.startsWith('/') || named.includes('\0')) return uiText('Invalid file path', '文件路径无效')
    const url = typeof id === 'string' ? files.editorUrl(id, named, (await files.isDirectory(named)) === false) : null
    if (!url) return uiText('This app cannot open files on the server', '这个应用打不开服务器上的文件')
    try {
      await shell.openExternal(url)
      return ''
    } catch {
      return uiText(`Cannot open on the server: ${named}`, `无法打开服务器上的：${named}`)
    }
  }
  const file = typeof named === 'string' ? backend.fromBackendPath(named) : null
  if (!file || !isAbsolute(file) || file.includes('\0')) return uiText('Invalid file path', '文件路径无效')
  const chosen = (await foundApps()).find((entry) => entry.id === id)
  if (!chosen) return uiText('App not found', '找不到这个应用')
  try {
    await openWith(chosen, file)
    return ''
  } catch {
    return uiText(`Cannot open with ${chosen.name}: ${file}`, `无法用 ${chosen.name} 打开：${file}`)
  }
})

// What the renderer says and where a click leads; the target is handed back as it came. A notice
// from the backend left behind also carries its location: the window confirms that switch.
const Notice = z.object({ title: z.string().max(200), body: z.string().max(1000), target: z.unknown(), watched: BackendLocation.optional() })

// A system notification from the renderer, which decides what is worth one; clicking it brings
// the window up and tells the renderer where to go. Main only relays: what is said is the
// renderer's, so an older or newer renderer changes nothing here.
ipcMain.handle('antumi:notify', (event, notice: unknown) => {
  if (event.sender !== mainWindow?.webContents) return false
  const parsed = Notice.safeParse(notice)
  if (!Notification.isSupported() || !parsed.success) return false
  const { title, body, target, watched } = parsed.data
  const notification = new Notification({ title, body })
  notification.on('click', () => {
    if (!watched) {
      revealMainWindow(target)
      return
    }
    const wanted = NoticeTarget.safeParse(target)
    if (wanted.success) revealWatchedNotification(watched, wanted.data)
  })
  notification.show()
  return true
})

// Where the backend left behind answers, for the window to connect to and judge by its own rules.
// The tunnel stays here; the window only gets the local address and token while it is its main
// window. Null while the backend cannot be reached, and asked again on the next reconnect; once this
// start is known to have left nothing behind, it says so and the window stops asking.
ipcMain.handle('antumi:watched-backend-endpoint', async (event) => {
  if (event.sender !== mainWindow?.webContents) return null
  await watchedKnown
  if (!watchedBackend || appQuitting) return { watching: false }
  const endpoint = await watchedBackend.backend.endpoint().catch(() => null)
  return endpoint ? { location: watchedBackend.location, endpoint } : null
})

// The chat a notification from the backend left behind asked for, once the window can open it.
ipcMain.handle('antumi:take-pending-open', (event) => {
  if (event.sender !== mainWindow?.webContents) return null
  const target = pendingOpen
  pendingOpen = null
  return target
})

// How many things wait on the user, on the dock icon (macOS) or launcher (Linux). Windows shows
// no count without an overlay icon, which this does not draw.
ipcMain.handle('antumi:set-badge', (_event, count: unknown) => {
  if (typeof count === 'number' && Number.isInteger(count) && count >= 0) app.setBadgeCount(count)
})

// The card of waiting requests (request-popup.ts). Only the main window asks for it or puts it
// away, and only the card says how it is laid out or where a click on it leads.
ipcMain.handle('antumi:request-popup-default-mode', () => {
  return defaultIslandMode(islandDisplay(screen.getAllDisplays(), screen.getPrimaryDisplay()), process.platform)
})
ipcMain.handle('antumi:request-popup', (event, wanted: unknown) => {
  if (event.sender !== mainWindow?.webContents || typeof wanted !== 'boolean') return
  requestPopup.want(wanted)
})
ipcMain.handle('antumi:request-popup-mode', (event, mode: unknown) => {
  if (event.sender !== mainWindow?.webContents || (mode !== 'requests' && mode !== 'always')) return
  requestPopup.setMode(mode)
})
const PopupAttention = z.array(z.string()).max(10_000)
ipcMain.on('antumi:request-popup-attention', (event, unseen: unknown) => {
  const parsed = PopupAttention.safeParse(unseen)
  if (event.sender !== mainWindow?.webContents || !parsed.success) return
  requestPopup.setAttention(parsed.data)
})
const PopupLayout = z.object({ visible: z.boolean(), height: z.number().finite().min(0).max(10_000) })
ipcMain.on('antumi:request-popup-layout', (event, layout: unknown) => {
  const parsed = PopupLayout.safeParse(layout)
  if (!requestPopup.owns(event.sender) || !parsed.success) return
  requestPopup.layout(parsed.data.visible, parsed.data.height)
})
ipcMain.on('antumi:request-popup-interactive', (event, interactive: unknown) => {
  if (!requestPopup.owns(event.sender) || typeof interactive !== 'boolean') return
  requestPopup.setInteractive(interactive)
})
ipcMain.on('antumi:request-popup-composing', (event, composing: unknown) => {
  if (!requestPopup.owns(event.sender) || typeof composing !== 'boolean') return
  requestPopup.setComposing(composing)
})
// The target goes to the main window as a notification's would, which checks it the same way.
ipcMain.handle('antumi:request-popup-open', (event, target: unknown) => {
  if (!requestPopup.owns(event.sender)) return
  requestPopup.want(false)
  revealMainWindow(target)
})

ipcMain.on('antumi:desktop-pet-supported', (event) => {
  event.returnValue = supportsDesktopPetPlatform(process.platform, process.env)
})
ipcMain.handle('antumi:desktop-pet-sync', (event, config: unknown) => {
  const parsed = PetWindowConfig.safeParse(config)
  if (!parsed.success) return
  if (fromMain(event.sender)) {
    desktopPet.syncConfig(parsed.data)
    return
  }
  // On macOS the desktop pet may outlive a closed main window; allow it to switch itself off or back to in-app.
  if (desktopPet.owns(event.sender) && parsed.data.mode !== 'desktop') {
    desktopPet.syncConfig(parsed.data)
    if (parsed.data.mode === 'in-app' && (!mainWindow || mainWindow.isDestroyed())) {
      revealMainWindow()
    }
  }
})
ipcMain.on('antumi:desktop-pet-attention', (event, unseen: unknown) => {
  if (!fromMain(event.sender)) return
  const parsed = PopupAttention.safeParse(unseen)
  if (parsed.success) desktopPet.setAttention(parsed.data)
})
ipcMain.on('antumi:desktop-pet-viewing', (event, viewing: unknown) => {
  if (!fromMain(event.sender)) return
  const parsed = PopupAttention.safeParse(viewing)
  if (parsed.success) desktopPet.setViewing(parsed.data)
})
ipcMain.handle('antumi:desktop-pet-reset-position', (event) => {
  if (fromMain(event.sender) || desktopPet.owns(event.sender)) desktopPet.resetPosition()
})
ipcMain.on('antumi:desktop-pet-overlay', (event, overlay: unknown) => {
  if (!desktopPet.owns(event.sender)) return
  const parsed = PetOverlayRequest.safeParse(overlay)
  if (parsed.success) desktopPet.setOverlay(parsed.data)
})
ipcMain.on('antumi:desktop-pet-interactive', (event, interactive: unknown) => {
  if (desktopPet.owns(event.sender) && typeof interactive === 'boolean') desktopPet.setInteractive(interactive)
})
ipcMain.on('antumi:desktop-pet-drag', (event, drag: unknown) => {
  if (!desktopPet.owns(event.sender)) return
  const parsed = PetDragEvent.safeParse(drag)
  if (parsed.success) desktopPet.handleDrag(parsed.data)
})
ipcMain.handle('antumi:desktop-pet-mini', (event, edge: unknown) => {
  if (!fromMain(event.sender) && !desktopPet.owns(event.sender)) return
  const parsed = PetEdge.nullable().safeParse(edge)
  if (parsed.success) desktopPet.setMiniEdge(parsed.data)
})
ipcMain.handle('antumi:desktop-pet-action', (event, action: unknown) => {
  if (!desktopPet.owns(event.sender)) return
  const parsed = DesktopPetAction.safeParse(action)
  if (!parsed.success || appQuitting) return
  revealMainWindow()
  const win = mainWindow
  if (!win || parsed.data.kind === 'reveal') return
  const deliver = () => {
    if (!win.isDestroyed()) win.webContents.send('antumi:desktop-pet-action', parsed.data)
  }
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', deliver)
  else deliver()
})

// Newer Antumi releases on GitHub. Only a packaged app looks, unless ANTUMI_UPDATE_API points it at
// a stand-in for GitHub's API (to try an update by hand). On macOS the app replaces its own bundle;
// elsewhere the user downloads the installer.
const updateApi = process.env.ANTUMI_UPDATE_API
const updater = app.isPackaged || updateApi ? new AppUpdater({
  current: app.getVersion(),
  platform: process.platform,
  arch: process.arch,
  linuxPackage: process.env.APPIMAGE ? 'AppImage' : 'deb',
  api: updateApi ?? 'https://api.github.com',
  preferencesFile: join(app.getPath('userData'), 'update.json'),
  downloads: join(app.getPath('userData'), 'updates'),
  // Chromium's network stack, so the system proxy applies as in the browser.
  fetch: (url, init) => net.fetch(url, init),
  installBlocked: async () => {
    if (!app.isPackaged) return 'not-packaged'
    if (process.platform === 'darwin') return swapBlocked(bundleOf(app.getPath('exe')))
    // Only an app the NSIS installer put there can be updated by running the next one.
    if (process.platform === 'win32') return (await exists(join(dirname(app.getPath('exe')), 'Uninstall Antumi.exe'))) ? null : 'not-installed'
    if (process.platform === 'linux') return appImageBlocked(process.env.APPIMAGE)
    return 'unsupported'
  },
  install: async (installer, version, confirmed) => {
    if (process.platform === 'win32') return installOnWindows(installer, confirmed)
    if (process.platform === 'linux') return installAppImage(installer)
    const bundle = bundleOf(app.getPath('exe'))
    if (!bundle) throw new Error('not-a-bundle')
    // Named before staging, so the user is asked before the new version is copied out.
    if (!confirmed) {
      const blockers = await installBlockers()
      if (blockers?.length) throw new InstallBlocked(blockers)
    }
    const staged = await stageFromDmg(installer, bundle, version)
    await replaceMacBundle({
      stop: () => stopBackendForInstall(confirmed),
      restore: () => ensureBackend(broadcastCoreReady),
      replaceBundle: () => swapInto(bundle, staged)
    })
    try {
      await relaunchBundle(bundle)
    } catch (error) {
      // The old bundle is already renamed: better a relaunch with the wrong attribution than none.
      console.error('[antumi] could not relaunch through LaunchServices', error)
      app.relaunch()
    }
    app.quit()
  },
  publish: (state) => mainWindow?.webContents.send('antumi:update', state)
}) : null

// Windows will not overwrite an exe that runs, and daemon and core run as Antumi.exe from the
// install folder, so both must exit before the installer starts.
// The installer then runs silently into the same folder (--updated keeps it an update) and starts
// the new version when done (--force-run).
async function installOnWindows(installer: string, confirmed?: readonly string[]): Promise<void> {
  const backend = await stopBackendForInstall(confirmed)
  if (!backend.stopped) {
    if (backend.blockers) throw new InstallBlocked(backend.blockers)
    // Part of it may have gone before the rest would not: bring back what is missing.
    void ensureBackend(broadcastCoreReady)
    throw new Error(backend.process === 'core' ? 'core-unresponsive' : 'daemon-unresponsive')
  }
  const child = spawn(installer, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: true })
  try {
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', reject)
    })
  } catch (error) {
    // Nothing replaced the app: bring back what was stopped for it.
    void ensureBackend(broadcastCoreReady)
    throw error
  }
  child.unref()
  app.quit()
}

// The executable this runs from lives in the AppImage's mount, gone once it quits: the relaunch
// goes through the AppImage, by then the new version. Daemon and core outlive the app, as on macOS.
async function installAppImage(installer: string): Promise<void> {
  const appImage = process.env.APPIMAGE
  if (!appImage) throw new Error('not-appimage')
  await replaceAppImage(appImage, installer)
  app.relaunch({ execPath: appImage, args: process.argv.slice(1) })
  app.quit()
}

// The bundles an update put aside, gone once the new version runs.
async function removeUpdateLeftovers(): Promise<void> {
  const bundle = process.platform === 'darwin' && app.isPackaged ? bundleOf(app.getPath('exe')) : null
  if (!bundle) return
  for (const path of await leftovers(bundle)) await shell.trashItem(path).catch(() => {})
}

ipcMain.handle('antumi:update-state', () => updater?.current() ?? null)
ipcMain.handle('antumi:update-check', () => updater?.check())
ipcMain.handle('antumi:update-install', (event, confirmed: unknown) => {
  if (event.sender !== mainWindow?.webContents) return
  const ids = z.array(z.string().min(1)).nonempty().optional().safeParse(confirmed)
  // The state it leaves, so the window that asked can offer to stop what blocked it.
  if (ids.success) return updater?.install(ids.data).then(() => updater.current())
})
ipcMain.handle('antumi:update-skip', (_event, version: unknown) => updater?.skip(typeof version === 'string' ? version : null))
ipcMain.handle('antumi:update-automatic', (event, automatic: unknown) => {
  if (event.sender !== mainWindow?.webContents || typeof automatic !== 'boolean') return
  return updater?.setAutomatic(automatic)
})
ipcMain.handle('antumi:update-prerelease', (_event, prerelease: unknown) => updater?.setPrerelease(prerelease === true))

function publishDaemonBuild(): void {
  void readDaemonBuild().then((state) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('antumi:daemon-build', state)
    }
  }).catch((error: unknown) => console.error('[antumi] leftover daemon state was not read', error))
}

ipcMain.handle('antumi:daemon-build', () => readDaemonBuild())
ipcMain.handle('antumi:replace-stale-daemon', async (event, confirmed: unknown) => {
  if (event.sender !== mainWindow?.webContents) return
  const ids = z.array(z.string().min(1)).nonempty().optional().safeParse(confirmed)
  if (!ids.success) return
  const stop = await replaceStaleDaemon(ids.data)
  publishDaemonBuild()
  return stop
})

// How often a daemon an update left running, busy at launch, is asked again whether it can go,
// and a daemon that is gone is started again.
const OLD_DAEMON_CHECK_MS = 5 * 60_000

// Packaged, a second launch would race the first for daemon and core; hand it to the open window.
const primary = !app.isPackaged || app.requestSingleInstanceLock()
if (!primary) {
  app.quit()
}
app.on('second-instance', () => {
  if (mainWindowInitialized && !appQuitting) revealMainWindow()
})

void app.whenReady().then(async () => {
  if (!primary) return
  protocol.handle(PREVIEW_SCHEME, servePreview)
  protocol.handle(AGENT_PREVIEW_SCHEME, (request) => agentPreviewPages.serve(request, async ({ conversationId, path }, resource, origin) => {
    const endpoint = await backend.coreEndpoint()
    if (!endpoint) return new Response('not found', { status: 404 })
    const rpc = await connectRpc(coreUrl(endpoint))
    try {
      const file = await rpc.call('previews.read', { conversationId, path, resource })
      return file ? previewResponse(resource, Buffer.from(file.data, 'base64'), origin) : new Response('not found', { status: 404 })
    } finally {
      rpc.close()
    }
  }))
  protocol.handle(VISUALIZATION_SCHEME, (request) => visualizationPages.serve(request))
  protocol.handle(PLUGIN_PAGE_SCHEME, (request) => pluginPages.serve(request))
  protocol.handle(WALLPAPER_SCHEME, (request) => wallpaperStore.serve(request))
  // Only the main window's top-level frame may acquire audio-only microphone access; subframes
  // (agent previews, visualizations, plugins) and secondary windows never receive media permission.
  session.defaultSession.setPermissionCheckHandler((webContents, permission, _origin, details) => {
    const isMain = webContents !== null && fromMain(webContents)
    const isTopFrame = details?.isMainFrame !== false
    if (permission === 'media') {
      return isMainVoicePermissionAllowed({
        permission,
        isMainWindow: isMain,
        isMainFrame: isTopFrame,
        mediaTypes: details?.mediaType ? [details.mediaType] : undefined
      })
    }
    return isTopFrame && (permission === 'clipboard-read' || permission === 'clipboard-sanitized-write')
  })
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const isMain = fromMain(webContents)
    const isTopFrame = details.isMainFrame !== false
    if (permission === 'media') {
      callback(isMainVoicePermissionAllowed({
        permission,
        isMainWindow: isMain,
        isMainFrame: isTopFrame,
        mediaTypes: 'mediaTypes' in details && Array.isArray(details.mediaTypes) ? details.mediaTypes : undefined
      }))
      return
    }
    callback(isTopFrame && (permission === 'clipboard-read' || permission === 'clipboard-sanitized-write' || permission === 'fullscreen'))
  })
  // Windows names a notification's sender by this id, the installer's shortcut carries the same.
  if (process.platform === 'win32') app.setAppUserModelId('dev.antumi.desktop')
  uiLocale = resolveUiLocale('system', app.getPreferredSystemLanguages())
  Menu.setApplicationMenu(Menu.buildFromTemplate(applicationMenu(uiLocale, process.platform)))
  // Apply a previously verified download before opening a window or starting the backend.
  if (await updater?.start()) return
  closeBehavior = await readCloseBehavior(closeBehaviorFile)
  if (appQuitting) return
  // Start launching daemon and core alongside tray/window creation once pending updates are cleared.
  const backendStart = backend.start()
  createSystemTray()
  mainWindowInitialized = true
  createWindow()
  void removeUpdateLeftovers()
  // After the backend: ensureBackend may move the home, and the host file belongs in the one core reads.
  // Elsewhere, tabs go out through the backend's machine where it can, and downloads are put where
  // the agent reads them where this machine has no path to its files.
  const browserServer = async () => {
    const files = backend.files()
    return {
      proxy: await backend.browserProxy(),
      mirror: files ? async (local: string) => { const put = await files.put(local, 'downloads'); return put.kind === 'ok' ? put.path : null } : null
    }
  }
  void backendStart.then(browserServer).catch(() => null).then((remote) => startBrowserHost(slot, backend.browserHostFile(), confirmLeavePage, remote, uiText).then(
    (host) => {
      browserHost = host
      backend.browserHostStarted(host.server)
    },
    (error: unknown) => console.error('[antumi] the browser host did not start', error)
  ))
  // The place the app switched away from is still running; its requests and finished turns are
  // told of while this one is shown.
  void backendStart.then(startWatchedBackend, () => {}).catch(() => {}).finally(watchedDecided)
  void backendStart.then(() => publishDaemonBuild(), () => {})
  // A failed check is only logged: the next tick tries again.
  setInterval(
    () => {
      if (updater?.current().status !== 'installing') {
        void backend.replaceOldDaemon()
          .then(() => publishDaemonBuild())
          .catch((error: unknown) => console.error('[antumi] the old daemon was not replaced', error))
      }
    },
    OLD_DAEMON_CHECK_MS
  ).unref()
  app.on('activate', () => {
    if (!mainWindowInitialized || appQuitting) return
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow()
      return
    }
    const win = bringMainWindowUp()
    if (!win || win.isFocused()) return
    // macOS can give a floating panel focus while switching Spaces. Wait for the
    // transition, and leave focus alone if the user has switched to another app.
    setTimeout(() => {
      if (appQuitting || mainWindow !== win) return
      const focused = BrowserWindow.getFocusedWindow()
      if (focused && (requestPopup.owns(focused.webContents) || desktopPet.owns(focused.webContents))) win.focus()
    }, 500).unref()
  })
})

// The tabs go with the app, and the host file with them, so core sees the browser as closed
// rather than finding a port nothing answers on.
let browserShuttingDown = false
app.on('before-quit', (event) => {
  appQuitting = true
  desktopPet.destroy()
  closeController.cancelPrompt()
  // Preferences live in localStorage, which Chromium writes to disk a little later; an update's
  // relaunch could otherwise start on the choice made just before it.
  session.defaultSession.flushStorageData()
  panelWindows.beginQuit()
  voiceService.dispose()
  updater?.stop()
  backend.stop()
  watchedBackend?.backend.stop()
  watchedBackend = null
  if (browserShuttingDown || !browserHost) return
  event.preventDefault()
  browserShuttingDown = true
  void browserHost.shutdown().finally(() => app.quit())
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('will-quit', () => {
  tray?.destroy()
  tray = null
})
