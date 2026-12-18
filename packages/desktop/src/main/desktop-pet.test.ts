import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserWindow } from 'electron'
import { PetSavedPosition, type PetWindowConfig } from '../shared/desktop-pet'
import type { PetDisplay } from './desktop-pet-placement'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return { screen: {}, BrowserWindow: class extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), { send: vi.fn(), isDestroyed: vi.fn(() => false) })
  isDestroyed = vi.fn(() => false)
  setAlwaysOnTop = vi.fn()
  setVisibleOnAllWorkspaces = vi.fn()
  setBounds = vi.fn()
  showInactive = vi.fn()
  getBounds = () => ({ x: 0, y: 0, width: 100, height: 100 })
  setIgnoreMouseEvents = vi.fn()
  destroy = vi.fn(() => this.emit('closed'))
} }
})
import { DesktopPetWindow, desktopPetWindowOptions, supportsDesktopPetPlatform } from './desktop-pet'

const primary: PetDisplay = { id: 1, bounds: { x: 0, y: 0, width: 1200, height: 900 }, workArea: { x: 0, y: 24, width: 1200, height: 836 } }
const config: PetWindowConfig = { mode: 'desktop', size: 80, rememberPosition: true, savedPosition: null, edgeSnap: true, miniEdge: null }
function fixture(platformSupported = true) {
  const window = new BrowserWindow()
  const events = window
  const loaded = window.webContents
  const send = vi.mocked(window.webContents.send)
  const create = vi.fn(() => window)
  const displays = new EventEmitter()
  const screenApi = { getAllDisplays: vi.fn(() => [primary]), getPrimaryDisplay: () => primary,
    getCursorScreenPoint: vi.fn(() => ({ x: 1100, y: 800 })), on: displays.on.bind(displays), off: displays.off.bind(displays) }
  const saved = vi.fn(); const mini = vi.fn()
  const pet = new DesktopPetWindow({ create, screenApi, platformSupported, onPositionSaved: saved, onMiniChanged: mini })
  return { pet, window, create, events, loaded, send, displays, screenApi, saved, mini }
}

let f: ReturnType<typeof fixture>
beforeEach(() => { f = fixture() })
describe('desktop pet platform support', () => {
  it.each<{ platform: NodeJS.Platform; env: Record<string, string | undefined>; supported: boolean }>([
    { platform: 'win32', env: { WAYLAND_DISPLAY: 'wayland-0' }, supported: true },
    { platform: 'darwin', env: { XDG_SESSION_TYPE: 'wayland' }, supported: true },
    { platform: 'linux', env: {}, supported: true },
    { platform: 'linux', env: { DISPLAY: ':0', XDG_SESSION_TYPE: 'x11' }, supported: true },
    { platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' }, supported: false },
    { platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland' }, supported: false },
    { platform: 'linux', env: { XDG_SESSION_TYPE: 'Wayland' }, supported: false }
  ])('supports $platform with $env: $supported', ({ platform, env, supported }) => {
    expect(supportsDesktopPetPlatform(platform, env)).toBe(supported)
  })
})

describe('desktop pet window', () => {
  it('refuses desktop mode when the platform is unsupported', () => {
    f = fixture(false)
    f.pet.syncConfig(config)
    f.pet.syncConfig(config)
    expect(f.create).not.toHaveBeenCalled()
    expect(f.pet.isOpen()).toBe(false)
    expect(f.displays.eventNames()).toEqual([])
  })
  it('sends main window state changes and repeats the latest state on load', () => {
    f.pet.setMainWindowAlive(false)
    expect(f.send).not.toHaveBeenCalled()
    f.pet.syncConfig(config)
    f.loaded.emit('did-finish-load')
    expect(f.send).toHaveBeenCalledWith('antumi:desktop-pet-main-state', { alive: false })
    f.send.mockClear()
    f.pet.setMainWindowAlive(true)
    expect(f.send).toHaveBeenCalledExactlyOnceWith('antumi:desktop-pet-main-state', { alive: true })
    f.loaded.emit('did-finish-load')
    expect(f.send.mock.calls.filter(([channel]) => channel === 'antumi:desktop-pet-main-state')).toHaveLength(2)
    f.pet.setMainWindowAlive(false)
    expect(f.send).toHaveBeenLastCalledWith('antumi:desktop-pet-main-state', { alive: false })
  })
  it('does not send attention or main state to destroyed windows or contents', () => {
    f.pet.syncConfig(config)
    f.send.mockClear()
    vi.mocked(f.window.isDestroyed).mockReturnValue(true)
    f.pet.setMainWindowAlive(false)
    f.pet.setAttention(['one'])
    const boundsBefore = vi.mocked(f.window.setBounds).mock.calls.length
    f.pet.setOverlay({ kind: 'hud', width: 320, height: 260 })
    f.pet.handleDrag({ phase: 'start', screenX: 0, screenY: 0 })
    expect(vi.mocked(f.window.setBounds).mock.calls.length).toBe(boundsBefore)
    expect(f.send).not.toHaveBeenCalled()
    vi.mocked(f.window.isDestroyed).mockReturnValue(false)
    vi.mocked(f.loaded.isDestroyed).mockReturnValue(true)
    f.pet.setMainWindowAlive(true)
    f.pet.setAttention(['two'])
    expect(f.send).not.toHaveBeenCalled()
    vi.mocked(f.loaded.isDestroyed).mockReturnValue(false)
    f.loaded.emit('did-finish-load')
    expect(f.send).toHaveBeenCalledWith('antumi:desktop-pet-main-state', { alive: true })
    expect(f.send).toHaveBeenCalledWith('antumi:desktop-pet-attention', ['two'])
  })
  it('uses a sandboxed transparent window without taking focus', () => {
    expect(desktopPetWindowOptions('/preload')).toMatchObject({ frame: false, transparent: true, show: false, skipTaskbar: true,
      webPreferences: { preload: '/preload', sandbox: true, contextIsolation: true, nodeIntegration: false } })
    f.pet.syncConfig(config)
    expect(f.window.showInactive).not.toHaveBeenCalled()
    f.events.emit('ready-to-show')
    expect(f.window.showInactive).toHaveBeenCalledOnce()
    if (process.platform === 'darwin') expect(f.window.setAlwaysOnTop).toHaveBeenCalledWith(true, 'floating')
    else expect(f.window.setAlwaysOnTop).toHaveBeenCalledWith(true)
  })
  it('creates nothing in off or in-app mode and destroys immediately on switching away', () => {
    f.pet.syncConfig({ ...config, mode: 'off' }); f.pet.syncConfig({ ...config, mode: 'in-app' })
    expect(f.create).not.toHaveBeenCalled()
    f.pet.syncConfig(config)
    expect(f.pet.isOpen()).toBe(true)
    f.pet.syncConfig({ ...config, mode: 'in-app' })
    expect(f.window.destroy).toHaveBeenCalledOnce()
    expect(f.pet.isOpen()).toBe(false)
    expect(f.displays.eventNames()).toEqual([])
  })
  it('sends attention on load and deduplicates click-through calls', () => {
    f.pet.setAttention(['one']); f.pet.setViewing(['two']); f.pet.syncConfig(config); f.loaded.emit('did-finish-load')
    expect(f.send).toHaveBeenCalledWith('antumi:desktop-pet-attention', ['one'])
    expect(f.send).toHaveBeenCalledWith('antumi:desktop-pet-viewing', ['two'])
    f.pet.setMainWindowAlive(false)
    expect(f.send).toHaveBeenCalledWith('antumi:desktop-pet-viewing', [])
    const pos = { x: 120, y: 240, displayId: 1, relX: 0.1, relY: 0.3 }
    f.pet.notifyPositionSaved(pos)
    f.pet.notifyMiniChanged('left')
    expect(f.send).toHaveBeenCalledWith('antumi:desktop-pet-position-saved', pos)
    expect(f.send).toHaveBeenCalledWith('antumi:desktop-pet-mini-changed', 'left')
    f.pet.setInteractive(false); f.pet.setInteractive(false)
    expect(f.window.setIgnoreMouseEvents).toHaveBeenCalledExactlyOnceWith(true, { forward: true })
    f.pet.setInteractive(true); f.pet.setInteractive(true)
    expect(f.window.setIgnoreMouseEvents).toHaveBeenCalledTimes(2)
    expect(f.window.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true })
  })
  it('uses native DIP cursor coordinates, locks dragging and persists a snapped outer edge', () => {
    f.pet.syncConfig(config); f.loaded.emit('did-finish-load')
    const drag = (phase: 'start' | 'move' | 'end') => f.pet.handleDrag({ phase, screenX: -999, screenY: -999 })
    drag('start')
    f.pet.setInteractive(false)
    expect(f.window.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true })
    const calls = vi.mocked(f.window.setBounds).mock.calls.length
    f.pet.setOverlay({ kind: 'hud', width: 300, height: 200 })
    expect(vi.mocked(f.window.setBounds).mock.calls.length).toBe(calls)
    f.screenApi.getCursorScreenPoint.mockReturnValue({ x: 1120.4, y: 600.3 })
    drag('move'); drag('end')
    expect(f.screenApi.getCursorScreenPoint).toHaveBeenCalledTimes(3)
    expect(f.mini).toHaveBeenCalledWith('right')
    expect(f.saved).toHaveBeenCalledOnce()
    expect(PetSavedPosition.safeParse(f.saved.mock.calls[0]?.[0]).success).toBe(true)
    for (const [bounds] of vi.mocked(f.window.setBounds).mock.calls) for (const value of Object.values(bounds)) expect(Number.isInteger(value)).toBe(true)
  })
  it('snaps cleanly when dragged firmly past the outer screen edge', () => {
    f.pet.syncConfig(config); f.loaded.emit('did-finish-load')
    f.screenApi.getCursorScreenPoint.mockReturnValue({ x: 1100, y: 500 })
    f.pet.handleDrag({ phase: 'start', screenX: 0, screenY: 0 })
    // Cursor pushed all the way to the right screen boundary while grabbing left of center.
    f.screenApi.getCursorScreenPoint.mockReturnValue({ x: 1199, y: 500 })
    f.pet.handleDrag({ phase: 'move', screenX: 0, screenY: 0 })
    f.pet.handleDrag({ phase: 'end', screenX: 0, screenY: 0 })
    expect(f.mini).toHaveBeenCalledWith('right')
  })
  it.each([true, false])('restores desired interactivity %s immediately after dragging', (desired) => {
    f.pet.syncConfig({ ...config, edgeSnap: false })
    f.loaded.emit('did-finish-load')
    f.pet.setInteractive(desired)
    f.pet.handleDrag({ phase: 'start', screenX: 0, screenY: 0 })
    expect(f.window.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true })
    f.pet.handleDrag({ phase: 'end', screenX: 0, screenY: 0 })
    expect(f.window.setIgnoreMouseEvents).toHaveBeenLastCalledWith(!desired, { forward: true })
    const calls = vi.mocked(f.window.setIgnoreMouseEvents).mock.calls.length
    f.pet.setInteractive(desired)
    expect(f.window.setIgnoreMouseEvents).toHaveBeenCalledTimes(calls)
  })
  it('restores the latest pointer state received during dragging', () => {
    f.pet.syncConfig({ ...config, edgeSnap: false })
    f.pet.setInteractive(true)
    f.pet.handleDrag({ phase: 'start', screenX: 0, screenY: 0 })
    f.pet.setInteractive(false)
    expect(f.window.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true })
    f.pet.handleDrag({ phase: 'end', screenX: 0, screenY: 0 })
    expect(f.window.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, { forward: true })
  })
  it('expands compact mini mode for native dragging and clears it away from the edge', () => {
    f.pet.syncConfig({ ...config, miniEdge: 'right' })
    f.screenApi.getCursorScreenPoint.mockReturnValue({ x: 1180, y: 800 })
    f.pet.handleDrag({ phase: 'start', screenX: 0, screenY: 0 })
    expect(f.send).toHaveBeenLastCalledWith('antumi:desktop-pet-geometry', expect.objectContaining({ miniEdge: null }))
    f.screenApi.getCursorScreenPoint.mockReturnValue({ x: 600, y: 500 })
    f.pet.handleDrag({ phase: 'move', screenX: 0, screenY: 0 })
    f.pet.handleDrag({ phase: 'end', screenX: 0, screenY: 0 })
    expect(f.mini).toHaveBeenCalledWith(null)
    expect(f.saved).toHaveBeenCalledOnce()
  })
  it('does not persist drags with rememberPosition off or snap when edgeSnap is off', () => {
    f.pet.syncConfig({ ...config, rememberPosition: false, edgeSnap: false })
    f.pet.handleDrag({ phase: 'start', screenX: 0, screenY: 0 })
    f.screenApi.getCursorScreenPoint.mockReturnValue({ x: 1120, y: 800 })
    f.pet.handleDrag({ phase: 'end', screenX: 0, screenY: 0 })
    expect(f.saved).not.toHaveBeenCalled()
    expect(f.mini).not.toHaveBeenCalled()
    f.pet.resetPosition()
    expect(f.saved).toHaveBeenCalledOnce()
  })
  it('does not reset the anchor from configuration while dragging', () => {
    f.pet.syncConfig(config)
    f.pet.handleDrag({ phase: 'start', screenX: 0, screenY: 0 })
    f.screenApi.getCursorScreenPoint.mockReturnValue({ x: 700, y: 500 })
    f.pet.handleDrag({ phase: 'move', screenX: 0, screenY: 0 })
    const before = vi.mocked(f.window.setBounds).mock.lastCall
    f.pet.syncConfig({ ...config, savedPosition: { x: 100, y: 100, displayId: 1, relX: 0.1, relY: 0.1 } })
    expect(vi.mocked(f.window.setBounds).mock.lastCall).toEqual(before)
  })
  it('reclamps after display removal and metrics changes, then removes listeners on close', () => {
    const secondary = { ...primary, id: 2, bounds: { ...primary.bounds, x: -1200 }, workArea: { ...primary.workArea, x: -1200 } }
    f.screenApi.getAllDisplays.mockReturnValue([primary, secondary])
    f.pet.syncConfig({ ...config, savedPosition: { x: -600, y: 442, displayId: 2, relX: 0.5, relY: 0.5 } })
    f.screenApi.getAllDisplays.mockReturnValue([primary])
    f.displays.emit('display-removed')
    expect(f.send).toHaveBeenLastCalledWith('antumi:desktop-pet-geometry', expect.objectContaining({ displayId: 1, position: expect.objectContaining({ x: 600 }) }))
    f.displays.emit('display-metrics-changed')
    f.events.emit('closed')
    expect(f.displays.eventNames()).toEqual([])
    expect(f.pet.isOpen()).toBe(false)
  })
  it('changes mini mode and resets position without creating an off-mode window', () => {
    f.pet.resetPosition(); f.pet.setMiniEdge('left'); expect(f.create).not.toHaveBeenCalled()
    f.pet.syncConfig(config); f.pet.setMiniEdge('left'); f.pet.setMiniEdge(null); f.pet.resetPosition()
    expect(f.mini.mock.calls.map(([edge]) => edge)).toEqual(['left', null, null])
    expect(f.saved).toHaveBeenLastCalledWith(expect.objectContaining({ x: 1136, y: 800 }))
    f.pet.destroy(); f.pet.destroy(); expect(f.displays.eventNames()).toEqual([])
  })
})
