import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesktopPetAction, PetEdge, PetSavedPosition } from '../../shared/desktop-pet'
import * as bridge from './desktop-bridge'
import * as core from './core-store'
import { usePreferences, DEFAULT_PREFERENCES } from './preferences'
import { startDesktopPetHost } from './desktop-pet-host'

const handlers = vi.hoisted(() => ({
  position: (_value: PetSavedPosition) => {}, mini: (_value: PetEdge | null) => {}, action: (_value: DesktopPetAction) => {},
  cleanup: vi.fn()
}))
vi.mock('./desktop-bridge', async (importOriginal) => ({
  ...await importOriginal<typeof import('./desktop-bridge')>(),
  canShowDesktopPet: vi.fn(() => true), syncDesktopPet: vi.fn(), tellDesktopPetAttention: vi.fn(), tellDesktopPetViewing: vi.fn(), pickFolder: vi.fn(async (): Promise<string | null> => '/picked'),
  onDesktopPetPositionSaved: (listener: typeof handlers.position) => { handlers.position = listener; return handlers.cleanup },
  onDesktopPetMiniChanged: (listener: typeof handlers.mini) => { handlers.mini = listener; return handlers.cleanup },
  onDesktopPetAction: (listener: typeof handlers.action) => { handlers.action = listener; return handlers.cleanup }
}))
vi.mock('./core-store', async (importOriginal) => ({
  ...await importOriginal<typeof import('./core-store')>(), selectTask: vi.fn(), openConversationTarget: vi.fn(), openConversationDraft: vi.fn(), setSettingsOpen: vi.fn()
}))
let stop: (() => void) | undefined
beforeEach(() => {
  usePreferences.setState(DEFAULT_PREFERENCES, true)
  core.useCore.setState(core.useCore.getInitialState(), true)
  vi.clearAllMocks()
  vi.mocked(bridge.canShowDesktopPet).mockReturnValue(true)
})
afterEach(() => { stop?.(); stop = undefined; vi.unstubAllGlobals() })

describe('desktop pet host', () => {
  it('does nothing without the desktop bridge', () => {
    vi.mocked(bridge.canShowDesktopPet).mockReturnValue(false)
    stop = startDesktopPetHost()
    usePreferences.setState({ petMode: 'desktop' })
    expect(bridge.syncDesktopPet).not.toHaveBeenCalled()
  })
  it('syncs only config changes and relays attention only in desktop mode', () => {
    stop = startDesktopPetHost()
    expect(bridge.syncDesktopPet).toHaveBeenCalledExactlyOnceWith({ mode: 'in-app', size: 80, rememberPosition: true, savedPosition: null, edgeSnap: true, miniEdge: null })
    expect(bridge.tellDesktopPetAttention).not.toHaveBeenCalled()
    usePreferences.setState({ petDnd: true, petOpacity: 70 })
    expect(bridge.syncDesktopPet).toHaveBeenCalledTimes(1)
    usePreferences.setState({ petMode: 'desktop' })
    expect(bridge.tellDesktopPetAttention).toHaveBeenCalledWith([])
    core.useCore.setState({ unseen: { a: true }, conversations: { a: { id: 'a', title: 'a', titleLocked: false, agent: 'claude', sessionId: 's', workspacePath: '/w', projectPaths: [], managedWorkspace: true, createdAt: 1, updatedAt: 1 } } })
    expect(bridge.tellDesktopPetAttention).toHaveBeenLastCalledWith(['a'])
    usePreferences.setState({ petMode: 'off' })
    const calls = vi.mocked(bridge.tellDesktopPetAttention).mock.calls.length
    core.useCore.setState({ unseen: {} })
    expect(bridge.tellDesktopPetAttention).toHaveBeenCalledTimes(calls)
  })
  it('deduplicates unchanged attention and resends after leaving desktop mode', () => {
    usePreferences.setState({ petMode: 'desktop' })
    stop = startDesktopPetHost()
    expect(bridge.tellDesktopPetAttention).toHaveBeenCalledExactlyOnceWith([])
    const conversation = { id: 'a', title: 'a', titleLocked: false, agent: 'claude' as const, sessionId: 's', workspacePath: '/w', projectPaths: [], managedWorkspace: true, createdAt: 1, updatedAt: 1 }
    core.useCore.setState({ conversations: { a: conversation } })
    core.useCore.setState({ tasks: {}, unseen: {} })
    expect(bridge.tellDesktopPetAttention).toHaveBeenCalledTimes(1)
    core.useCore.setState({ unseen: { a: true } })
    expect(bridge.tellDesktopPetAttention).toHaveBeenCalledTimes(2)
    expect(bridge.tellDesktopPetAttention).toHaveBeenLastCalledWith(['a'])
    core.useCore.setState({ conversations: { a: { ...conversation, title: 'Renamed', updatedAt: 2 } } })
    expect(bridge.tellDesktopPetAttention).toHaveBeenCalledTimes(2)
    usePreferences.setState({ petMode: 'off' })
    core.useCore.setState({ conversations: { a: conversation } })
    expect(bridge.tellDesktopPetAttention).toHaveBeenCalledTimes(2)
    usePreferences.setState({ petMode: 'desktop' })
    expect(bridge.tellDesktopPetAttention).toHaveBeenCalledTimes(3)
    expect(bridge.tellDesktopPetAttention).toHaveBeenLastCalledWith(['a'])
    core.useCore.setState({ unseen: {} })
    expect(bridge.tellDesktopPetAttention).toHaveBeenCalledTimes(4)
    expect(bridge.tellDesktopPetAttention).toHaveBeenLastCalledWith([])
  })
  it('persists mini and remembered positions without needless config echoes', () => {
    stop = startDesktopPetHost()
    const position = { x: 100, y: 200, displayId: 1, relX: 0.1, relY: 0.2 }
    handlers.position(position); handlers.mini('left')
    expect(usePreferences.getState()).toMatchObject({ petSavedPosition: position, petMiniEdge: 'left' })
    const calls = vi.mocked(bridge.syncDesktopPet).mock.calls.length
    handlers.position({ ...position })
    expect(bridge.syncDesktopPet).toHaveBeenCalledTimes(calls)
    usePreferences.setState({ petRememberPosition: false })
    handlers.position({ ...position, x: 500 })
    expect(usePreferences.getState().petSavedPosition).toEqual(position)
  })
  it('routes every main-window action to its existing command', async () => {
    stop = startDesktopPetHost()
    handlers.action({ kind: 'open-target', target: { kind: 'task', id: 't' } })
    handlers.action({ kind: 'open-target', target: { kind: 'conversation', id: 'c' } })
    handlers.action({ kind: 'new-conversation', projectPath: '/project' })
    handlers.action({ kind: 'new-conversation' })
    handlers.action({ kind: 'open-settings', section: 'pet' })
    handlers.action({ kind: 'reveal' })
    handlers.action({ kind: 'pick-project-new-conversation' })
    await Promise.resolve()
    expect(core.selectTask).toHaveBeenCalledWith('t')
    expect(core.openConversationTarget).toHaveBeenCalledWith('c')
    expect(core.openConversationDraft).toHaveBeenCalledWith(['/project'])
    expect(core.openConversationDraft).toHaveBeenCalledWith(undefined)
    expect(core.openConversationDraft).toHaveBeenCalledWith(['/picked'])
    expect(core.setSettingsOpen).toHaveBeenCalledWith(true, 'pet')
  })
  it('unsubscribes all listeners and ignores a folder picker finishing after cleanup', async () => {
    stop = startDesktopPetHost()
    handlers.action({ kind: 'pick-project-new-conversation' })
    stop(); stop = undefined
    await Promise.resolve()
    expect(core.openConversationDraft).not.toHaveBeenCalled()
    expect(handlers.cleanup).toHaveBeenCalledTimes(3)
    vi.mocked(bridge.syncDesktopPet).mockClear()
    usePreferences.setState({ petMode: 'desktop' })
    expect(bridge.syncDesktopPet).not.toHaveBeenCalled()
  })
})

it('validates desktop bridge payloads and removes incoming IPC listeners', async () => {
  const actual = await vi.importActual<typeof import('./desktop-bridge')>('./desktop-bridge')
  const invoke = vi.fn(async () => {})
  const send = vi.fn()
  let receive: (value: unknown) => void = () => {}
  const unsubscribe = vi.fn()
  const subscribe = (listener: typeof receive) => { receive = listener; return unsubscribe }
  vi.stubGlobal('window', { antumi: {
    desktopPetSync: invoke, desktopPetAttention: send, desktopPetViewing: send, desktopPetOverlay: send, desktopPetInteractive: send,
    desktopPetDrag: send, desktopPetSetMini: invoke, desktopPetResetPosition: invoke, desktopPetAction: invoke,
    onDesktopPetGeometry: subscribe, onDesktopPetAttention: subscribe, onDesktopPetViewing: subscribe, onDesktopPetPositionSaved: subscribe,
    onDesktopPetMiniChanged: subscribe, onDesktopPetAction: subscribe
  } })
  expect(actual.canShowDesktopPet()).toBe(true)
  actual.syncDesktopPet({ mode: 'desktop', size: 80, rememberPosition: true, savedPosition: null, edgeSnap: true, miniEdge: null })
  actual.tellDesktopPetAttention(['one'])
  actual.tellDesktopPetViewing(['two'])
  actual.layoutDesktopPetOverlay({ kind: 'hud', width: 300, height: 200 })
  actual.setDesktopPetInteractive(true)
  actual.dragDesktopPet({ phase: 'start', screenX: 10, screenY: 20 })
  actual.setDesktopPetMini('left'); actual.resetDesktopPetPosition(); actual.sendDesktopPetAction({ kind: 'reveal' })
  expect(invoke).toHaveBeenCalledTimes(4)
  expect(send).toHaveBeenCalledTimes(5)
  const listener = vi.fn()
  const position = { x: 100, y: 200, displayId: 1, relX: 0.1, relY: 0.2 }
  const geometry = { windowWidth: 140, windowHeight: 140, petLeft: 28, petTop: 32, petSize: 80, overlaySide: 'top', overlayAlign: 'center', miniEdge: null, peekExpanded: false, displayId: 1, position }
  const disposers = [actual.onDesktopPetGeometry(listener)]
  receive({ ...geometry, petSize: 400 }); receive(geometry)
  expect(listener).toHaveBeenCalledExactlyOnceWith(geometry)
  listener.mockClear()
  disposers.push(actual.onDesktopPetAttention(listener)); receive([5]); receive(['one'])
  expect(listener).toHaveBeenCalledExactlyOnceWith(['one'])
  listener.mockClear()
  disposers.push(actual.onDesktopPetViewing(listener)); receive([5]); receive(['two'])
  expect(listener).toHaveBeenCalledExactlyOnceWith(['two'])
  listener.mockClear()
  disposers.push(actual.onDesktopPetPositionSaved(listener)); receive({ ...position, x: Infinity }); receive(position)
  expect(listener).toHaveBeenCalledExactlyOnceWith(position)
  listener.mockClear()
  disposers.push(actual.onDesktopPetMiniChanged(listener)); receive('top'); receive(null)
  expect(listener).toHaveBeenCalledExactlyOnceWith(null)
  listener.mockClear()
  disposers.push(actual.onDesktopPetAction(listener)); receive({ kind: 'delete' }); receive({ kind: 'reveal' })
  expect(listener).toHaveBeenCalledExactlyOnceWith({ kind: 'reveal' })
  disposers.forEach((dispose) => dispose())
  expect(unsubscribe).toHaveBeenCalledTimes(6)
})

it('honors platform support and forwards main window state through the desktop bridge', async () => {
  const actual = await vi.importActual<typeof import('./desktop-bridge')>('./desktop-bridge')
  const desktopPetSync = vi.fn(async () => {})
  for (const supported of [undefined, true, false]) {
    vi.stubGlobal('window', { antumi: { desktopPetSync, desktopPetSupported: supported } })
    expect(actual.canShowDesktopPet()).toBe(supported !== false)
  }
  let receive: (alive: boolean) => void = () => {}
  const unsubscribe = vi.fn()
  vi.stubGlobal('window', { antumi: { desktopPetSync, onDesktopPetMainState: (listener: typeof receive) => { receive = listener; return unsubscribe } } })
  const listener = vi.fn()
  const stopListening = actual.onDesktopPetMainState(listener)
  receive(false)
  receive(true)
  expect(listener.mock.calls).toEqual([[false], [true]])
  stopListening()
  expect(unsubscribe).toHaveBeenCalledOnce()
  vi.stubGlobal('window', {})
  expect(actual.canShowDesktopPet()).toBe(false)
  expect(() => actual.onDesktopPetMainState(listener)()).not.toThrow()
})
