import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'

declare const location: { readonly hash: string } | undefined

contextBridge.exposeInMainWorld('antumi', {
  platform: process.platform,
  desktopPetSupported: ipcRenderer.sendSync('antumi:desktop-pet-supported') === true,
  desktopPetSync: (config: unknown): Promise<unknown> => ipcRenderer.invoke('antumi:desktop-pet-sync', config),
  desktopPetAttention: (unseen: string[]): void => ipcRenderer.send('antumi:desktop-pet-attention', unseen),
  desktopPetViewing: (viewing: string[]): void => ipcRenderer.send('antumi:desktop-pet-viewing', viewing),
  desktopPetOverlay: (overlay: unknown): void => ipcRenderer.send('antumi:desktop-pet-overlay', overlay),
  desktopPetInteractive: (interactive: boolean): void => ipcRenderer.send('antumi:desktop-pet-interactive', interactive),
  desktopPetDrag: (event: unknown): void => ipcRenderer.send('antumi:desktop-pet-drag', event),
  desktopPetSetMini: (edge: unknown): Promise<unknown> => ipcRenderer.invoke('antumi:desktop-pet-mini', edge),
  desktopPetResetPosition: (): Promise<unknown> => ipcRenderer.invoke('antumi:desktop-pet-reset-position'),
  desktopPetAction: (action: unknown): Promise<unknown> => ipcRenderer.invoke('antumi:desktop-pet-action', action),
  onDesktopPetMainState: (listener: (alive: boolean) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, payload: unknown) => listener(typeof payload === 'object' && payload !== null && 'alive' in payload && payload.alive === true)
    ipcRenderer.on('antumi:desktop-pet-main-state', handler)
    return () => ipcRenderer.removeListener('antumi:desktop-pet-main-state', handler)
  },
  onDesktopPetGeometry: (listener: (value: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, value: unknown) => listener(value)
    ipcRenderer.on('antumi:desktop-pet-geometry', handler)
    return () => ipcRenderer.removeListener('antumi:desktop-pet-geometry', handler)
  },
  onDesktopPetAttention: (listener: (value: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, value: unknown) => listener(value)
    ipcRenderer.on('antumi:desktop-pet-attention', handler)
    return () => ipcRenderer.removeListener('antumi:desktop-pet-attention', handler)
  },
  onDesktopPetViewing: (listener: (value: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, value: unknown) => listener(value)
    ipcRenderer.on('antumi:desktop-pet-viewing', handler)
    return () => ipcRenderer.removeListener('antumi:desktop-pet-viewing', handler)
  },
  onDesktopPetPositionSaved: (listener: (value: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, value: unknown) => listener(value)
    ipcRenderer.on('antumi:desktop-pet-position-saved', handler)
    return () => ipcRenderer.removeListener('antumi:desktop-pet-position-saved', handler)
  },
  onDesktopPetMiniChanged: (listener: (value: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, value: unknown) => listener(value)
    ipcRenderer.on('antumi:desktop-pet-mini-changed', handler)
    return () => ipcRenderer.removeListener('antumi:desktop-pet-mini-changed', handler)
  },
  onDesktopPetAction: (listener: (value: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, value: unknown) => listener(value)
    ipcRenderer.on('antumi:desktop-pet-action', handler)
    return () => ipcRenderer.removeListener('antumi:desktop-pet-action', handler)
  },

  onFullScreenChange: (listener: (fullScreen: boolean) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, fullScreen: unknown) => listener(fullScreen === true)
    ipcRenderer.on('antumi:full-screen', handler)
    return () => ipcRenderer.removeListener('antumi:full-screen', handler)
  },
  getCoreEndpoint: (): Promise<unknown> => ipcRenderer.invoke('antumi:core-endpoint'),
  onCoreReady: (listener: (endpoint: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, endpoint: unknown) => listener(endpoint)
    ipcRenderer.on('antumi:core-ready', handler)
    return () => ipcRenderer.removeListener('antumi:core-ready', handler)
  },
  appVersion: (): Promise<unknown> => ipcRenderer.invoke('antumi:app-version'),
  wallpaperGet: (): Promise<unknown> => ipcRenderer.invoke('antumi:wallpaper-get'),
  wallpaperPick: (): Promise<unknown> => ipcRenderer.invoke('antumi:wallpaper-pick'),
  wallpaperSetFile: (path: string): Promise<unknown> => ipcRenderer.invoke('antumi:wallpaper-set-file', path),
  wallpaperSetBytes: (bytes: Uint8Array): Promise<unknown> => ipcRenderer.invoke('antumi:wallpaper-set-bytes', bytes),
  wallpaperClear: (): Promise<unknown> => ipcRenderer.invoke('antumi:wallpaper-clear'),
  visualizationCreate: (document: string): Promise<unknown> => ipcRenderer.invoke('antumi:visualization-create', document),
  agentPreviewCreate: (reference: unknown): Promise<unknown> => ipcRenderer.invoke('antumi:agent-preview-create', reference),
  agentPreviewRemove: (host: string): Promise<unknown> => ipcRenderer.invoke('antumi:agent-preview-remove', host),
  visualizationRemove: (url: string): Promise<unknown> => ipcRenderer.invoke('antumi:visualization-remove', url),
  pluginPageCreate: (files: unknown): Promise<unknown> => ipcRenderer.invoke('antumi:plugin-page-create', files),
  pluginPageRemove: (url: string): Promise<unknown> => ipcRenderer.invoke('antumi:plugin-page-remove', url),
  pickPlugin: (kind: 'directory' | 'zip'): Promise<unknown> => ipcRenderer.invoke('antumi:pick-plugin', kind),
  pickPet: (kind: 'directory' | 'zip'): Promise<unknown> => ipcRenderer.invoke('antumi:pick-pet', kind),
  pickFolder: (defaultPath?: string, title?: string): Promise<unknown> => ipcRenderer.invoke('antumi:pick-folder', defaultPath, title),
  getCloseBehavior: (): Promise<unknown> => ipcRenderer.invoke('antumi:close-behavior-get'),
  setCloseBehavior: (behavior: unknown): Promise<unknown> => ipcRenderer.invoke('antumi:close-behavior-set', behavior),
  getLoginItem: (): Promise<unknown> => ipcRenderer.invoke('antumi:login-item-get'),
  setLoginItem: (enabled: boolean): Promise<unknown> => ipcRenderer.invoke('antumi:login-item-set', enabled),
  respondCloseConfirm: (response: unknown): Promise<unknown> => ipcRenderer.invoke('antumi:close-confirm-response', response),
  onCloseBehaviorChanged: (listener: (behavior: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, behavior: unknown) => listener(behavior)
    ipcRenderer.on('antumi:close-behavior-changed', handler)
    return () => ipcRenderer.removeListener('antumi:close-behavior-changed', handler)
  },
  onCloseConfirmRequest: (listener: () => void): (() => void) => {
    const handler = () => listener()
    ipcRenderer.on('antumi:close-confirm-request', handler)
    return () => ipcRenderer.removeListener('antumi:close-confirm-request', handler)
  },
  ...(typeof location === 'undefined' || location.hash !== '#desktop-pet' ? {
    setLanguage: (locale: string): Promise<unknown> => ipcRenderer.invoke('antumi:set-language', locale)
  } : {}),
  setTheme: (theme: string): Promise<unknown> => ipcRenderer.invoke('antumi:set-theme', theme),
  revealFile: (candidates: string[]): Promise<unknown> => ipcRenderer.invoke('antumi:reveal-file', candidates),
  openFile: (path: string): Promise<unknown> => ipcRenderer.invoke('antumi:open-file', path),
  trashNativeRuleFile: (request: unknown): Promise<unknown> => ipcRenderer.invoke('antumi:trash-native-rule-file', request),
  // Where a file dropped on the window is on disk; empty for one that is not a file there.
  // As core names it: a backend in a WSL distro reads this machine's files under /mnt, and main
  // knows which backend this is.
  pathForFile: (file: File): string => {
    const path = webUtils.getPathForFile(file)
    const named: unknown = path ? ipcRenderer.sendSync('antumi:backend-path', path) : path
    return typeof named === 'string' ? named : ''
  },
  // Where a dropped file is on this machine, for main to put on the server when core runs there.
  localPathForFile: (file: File): string => webUtils.getPathForFile(file),
  putDropped: (path: string): Promise<unknown> => ipcRenderer.invoke('antumi:put-dropped', path),
  backendLocation: (): Promise<unknown> => ipcRenderer.invoke('antumi:backend-location'),
  sshStartup: (): Promise<unknown> => ipcRenderer.invoke('antumi:ssh-startup'),
  onSshStartup: (listener: (progress: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, progress: unknown) => listener(progress)
    ipcRenderer.on('antumi:ssh-startup', handler)
    return () => ipcRenderer.removeListener('antumi:ssh-startup', handler)
  },
  backendAccess: (): Promise<unknown> => ipcRenderer.invoke('antumi:backend-access'),
  setBackendLocation: (location: unknown, target?: unknown): Promise<unknown> => ipcRenderer.invoke('antumi:backend-location-set', location, target),
  setBackendServerSaved: (request: unknown): Promise<unknown> => ipcRenderer.invoke('antumi:backend-server-saved', request),
  openWithApps: (): Promise<unknown> => ipcRenderer.invoke('antumi:open-with-apps'),
  openWith: (path: string, app: string): Promise<unknown> => ipcRenderer.invoke('antumi:open-with', path, app),
  notify: (notice: unknown): Promise<unknown> => ipcRenderer.invoke('antumi:notify', notice),
  watchedBackendEndpoint: (): Promise<unknown> => ipcRenderer.invoke('antumi:watched-backend-endpoint'),
  takePendingOpen: (): Promise<unknown> => ipcRenderer.invoke('antumi:take-pending-open'),
  setBadge: (count: number): Promise<unknown> => ipcRenderer.invoke('antumi:set-badge', count),
  onNotificationClick: (listener: (target: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, target: unknown) => listener(target)
    ipcRenderer.on('antumi:notification-click', handler)
    return () => ipcRenderer.removeListener('antumi:notification-click', handler)
  },
  // A notification from the backend left behind: where it is, and what it wants opened.
  onWatchedNotificationClick: (listener: (click: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, click: unknown) => listener(click)
    ipcRenderer.on('antumi:watched-notification-click', handler)
    return () => ipcRenderer.removeListener('antumi:watched-notification-click', handler)
  },
  // The card of waiting requests: the main window asks for it, the card lays itself out.
  requestPopup: (wanted: boolean): Promise<unknown> => ipcRenderer.invoke('antumi:request-popup', wanted),
  requestPopupDefaultMode: (): Promise<unknown> => ipcRenderer.invoke('antumi:request-popup-default-mode'),
  requestPopupMode: (mode: 'requests' | 'always'): Promise<unknown> => ipcRenderer.invoke('antumi:request-popup-mode', mode),
  requestPopupAttention: (unseen: string[]): void => ipcRenderer.send('antumi:request-popup-attention', unseen),
  onRequestPopupAttention: (listener: (unseen: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, unseen: unknown) => listener(unseen)
    ipcRenderer.on('antumi:request-popup-attention', handler)
    return () => ipcRenderer.removeListener('antumi:request-popup-attention', handler)
  },
  onRequestPopupWanted: (listener: (wanted: boolean) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, wanted: unknown) => listener(wanted === true)
    ipcRenderer.on('antumi:request-popup-wanted', handler)
    return () => ipcRenderer.removeListener('antumi:request-popup-wanted', handler)
  },
  onRequestPopupGeometry: (listener: (geometry: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, geometry: unknown) => listener(geometry)
    ipcRenderer.on('antumi:request-popup-geometry', handler)
    return () => ipcRenderer.removeListener('antumi:request-popup-geometry', handler)
  },
  requestPopupLayout: (layout: { visible: boolean; height: number }): void => ipcRenderer.send('antumi:request-popup-layout', layout),
  requestPopupInteractive: (interactive: boolean): void => ipcRenderer.send('antumi:request-popup-interactive', interactive),
  requestPopupComposing: (composing: boolean): void => ipcRenderer.send('antumi:request-popup-composing', composing),
  openFromRequestPopup: (target: unknown): Promise<unknown> => ipcRenderer.invoke('antumi:request-popup-open', target),
  // The built-in browser's tab on show, placed over the panel by main.
  browserShow: (tabId: string | null): Promise<unknown> => ipcRenderer.invoke('antumi:browser-show', tabId),
  browserHomepage: (): Promise<unknown> => ipcRenderer.invoke('antumi:browser-homepage'),
  browserBounds: (bounds: { x: number; y: number; width: number; height: number }): void => ipcRenderer.send('antumi:browser-bounds', bounds),
  browserOccluded: (occluded: boolean): Promise<unknown> => ipcRenderer.invoke('antumi:browser-occluded', occluded),
  browserSnapshot: (): Promise<unknown> => ipcRenderer.invoke('antumi:browser-snapshot'),
  syncPanelShortcuts: (settings: unknown): void => ipcRenderer.send('antumi:panel-shortcuts', settings),
  compactTitleBar: (compact: boolean): void => ipcRenderer.send('antumi:compact-title-bar', compact),
  bookmarkSources: (): Promise<unknown> => ipcRenderer.invoke('antumi:bookmark-sources'),
  readBookmarks: (id: string): Promise<unknown> => ipcRenderer.invoke('antumi:bookmark-read', id),
  pickBookmarksFile: (): Promise<unknown> => ipcRenderer.invoke('antumi:bookmark-pick-html'),
  onBrowserFocused: (listener: (event: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, payload: unknown) => listener(payload)
    ipcRenderer.on('antumi:browser-focused', handler)
    return () => ipcRenderer.removeListener('antumi:browser-focused', handler)
  },
  updateState: (): Promise<unknown> => ipcRenderer.invoke('antumi:update-state'),
  checkForUpdate: (): Promise<unknown> => ipcRenderer.invoke('antumi:update-check'),
  installUpdate: (confirmed?: string[]): Promise<unknown> => ipcRenderer.invoke('antumi:update-install', confirmed),
  skipUpdate: (version: string | null): Promise<unknown> => ipcRenderer.invoke('antumi:update-skip', version),
  setUpdateAutomatic: (automatic: boolean): Promise<unknown> => ipcRenderer.invoke('antumi:update-automatic', automatic),
  setUpdatePrerelease: (prerelease: boolean): Promise<unknown> => ipcRenderer.invoke('antumi:update-prerelease', prerelease),
  onUpdate: (listener: (state: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: unknown) => listener(state)
    ipcRenderer.on('antumi:update', handler)
    return () => ipcRenderer.removeListener('antumi:update', handler)
  },
  daemonBuild: (): Promise<unknown> => ipcRenderer.invoke('antumi:daemon-build'),
  replaceStaleDaemon: (confirmed?: string[]): Promise<unknown> => ipcRenderer.invoke('antumi:replace-stale-daemon', confirmed),
  onDaemonBuild: (listener: (state: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: unknown) => listener(state)
    ipcRenderer.on('antumi:daemon-build', handler)
    return () => ipcRenderer.removeListener('antumi:daemon-build', handler)
  },
  onBrowserShortcut: (listener: (event: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, payload: unknown) => listener(payload)
    ipcRenderer.on('antumi:browser-shortcut', handler)
    return () => ipcRenderer.removeListener('antumi:browser-shortcut', handler)
  },
  openPanelWindow: (kind: string, commands: unknown): Promise<unknown> => ipcRenderer.invoke('antumi:panel-window-open', kind, commands),
  focusPanelWindow: (kind: string): Promise<unknown> => ipcRenderer.invoke('antumi:panel-window-focus', kind),
  closePanelWindow: (kind: string): Promise<unknown> => ipcRenderer.invoke('antumi:panel-window-close', kind),
  sendPanelCommand: (kind: string, command: unknown): void => ipcRenderer.send('antumi:panel-window-command', kind, command),
  onPanelWindows: (listener: (message: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, message: unknown) => listener(message)
    ipcRenderer.on('antumi:panel-windows', handler)
    return () => ipcRenderer.removeListener('antumi:panel-windows', handler)
  },
  onPanelCommand: (listener: (command: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, command: unknown) => listener(command)
    ipcRenderer.on('antumi:panel-command', handler)
    return () => ipcRenderer.removeListener('antumi:panel-command', handler)
  },
  dockPanelWindow: (payload: unknown): void => ipcRenderer.send('antumi:panel-window-dock', payload),
  hidePanelWindow: (payload: unknown): void => ipcRenderer.send('antumi:panel-window-hide', payload),
  onPanelRequestClose: (listener: () => void): (() => void) => {
    const handler = () => listener()
    ipcRenderer.on('antumi:panel-request-close', handler)
    return () => ipcRenderer.removeListener('antumi:panel-request-close', handler)
  },
  panelHostReady: (): void => ipcRenderer.send('antumi:panel-host-ready'),
  panelReceipt: (receipt: unknown): void => ipcRenderer.send('antumi:panel-receipt', receipt),
  sendPanelQuote: (quote: unknown): Promise<unknown> => ipcRenderer.invoke('antumi:panel-quote', quote),
  sendPanelBrowserContext: (payload: unknown): Promise<unknown> => ipcRenderer.invoke('antumi:panel-browser-context', payload),
  forwardPanelShortcut: (shortcut: unknown): void => ipcRenderer.send('antumi:panel-shortcut', shortcut),
  onPanelShortcut: (listener: (shortcut: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, shortcut: unknown) => listener(shortcut)
    ipcRenderer.on('antumi:panel-shortcut', handler)
    return () => ipcRenderer.removeListener('antumi:panel-shortcut', handler)
  },
  voiceInstallState: (customModelDir?: string | null): Promise<unknown> => ipcRenderer.invoke('antumi:voice-install-state', customModelDir ?? null),
  voiceInstallStart: (request: unknown, customModelDir?: string | null): Promise<unknown> => ipcRenderer.invoke('antumi:voice-install-start', request, customModelDir ?? null),
  voiceInstallCancel: (): Promise<unknown> => ipcRenderer.invoke('antumi:voice-install-cancel'),
  voiceUninstall: (): Promise<unknown> => ipcRenderer.invoke('antumi:voice-uninstall'),
  voicePickModelDir: (): Promise<unknown> => ipcRenderer.invoke('antumi:voice-pick-model-dir'),
  voiceSecretState: (preset: string): Promise<unknown> => ipcRenderer.invoke('antumi:voice-secret-state', preset),
  voiceSaveApiKey: (request: unknown): Promise<unknown> => ipcRenderer.invoke('antumi:voice-save-api-key', request),
  voiceTestApi: (request: unknown): Promise<unknown> => ipcRenderer.invoke('antumi:voice-test-api', request),
  voiceApiQuota: (request: unknown): Promise<unknown> => ipcRenderer.invoke('antumi:voice-api-quota', request),
  voiceEnsurePermission: (): Promise<unknown> => ipcRenderer.invoke('antumi:voice-permission'),
  voiceTranscribe: (request: unknown): Promise<unknown> => ipcRenderer.invoke('antumi:voice-transcribe', request),
  voiceOpenExternal: (url: string): Promise<unknown> => ipcRenderer.invoke('antumi:voice-open-external', url),
  onVoiceInstallState: (listener: (state: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: unknown) => listener(state)
    ipcRenderer.on('antumi:voice-install-state', handler)
    return () => ipcRenderer.removeListener('antumi:voice-install-state', handler)
  }
})
