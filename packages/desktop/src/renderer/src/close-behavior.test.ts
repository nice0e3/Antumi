import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { DEFAULT_CLOSE_BEHAVIOR, type CloseBehavior, type CloseBehaviorState, type CloseConfirmResponse } from '../../shared/close-behavior'

vi.mock('zustand', async (original) => {
  const actual = await original<typeof import('zustand')>()
  return {
    ...actual,
    create: <T>() => (initializer: StateCreator<T>) => {
      const store = actual.create(initializer)
      return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
    }
  }
})

type BridgeMock = {
  getCloseBehavior: ReturnType<typeof vi.fn<() => Promise<CloseBehaviorState>>>
  setCloseBehavior: ReturnType<typeof vi.fn<(behavior: CloseBehavior) => Promise<CloseBehaviorState>>>
  respondCloseConfirm: ReturnType<typeof vi.fn<(response: CloseConfirmResponse) => Promise<void>>>
  onCloseBehaviorChanged: ReturnType<typeof vi.fn<(listener: (behavior: CloseBehavior) => void) => () => void>>
  onCloseConfirmRequest: ReturnType<typeof vi.fn<(listener: () => void) => () => void>>
}

let bridge: BridgeMock
let emitBehaviorChanged: ((behavior: CloseBehavior) => void) | null
let emitConfirmRequest: (() => void) | null

vi.mock('./desktop-bridge', () => ({
  getCloseBehavior: () => bridge.getCloseBehavior(),
  setCloseBehavior: (behavior: CloseBehavior) => bridge.setCloseBehavior(behavior),
  respondCloseConfirm: (response: CloseConfirmResponse) => bridge.respondCloseConfirm(response),
  onCloseBehaviorChanged: (listener: (behavior: CloseBehavior) => void) => bridge.onCloseBehaviorChanged(listener),
  onCloseConfirmRequest: (listener: () => void) => bridge.onCloseConfirmRequest(listener)
}))

async function loadModule() {
  vi.resetModules()
  return import('./close-behavior')
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

describe('close behavior store', () => {
  beforeEach(() => {
    emitBehaviorChanged = null
    emitConfirmRequest = null
    bridge = {
      getCloseBehavior: vi.fn(async () => ({ supported: true, behavior: 'ask' })),
      setCloseBehavior: vi.fn(async (behavior: CloseBehavior) => ({ supported: true, behavior })),
      respondCloseConfirm: vi.fn(async () => {}),
      onCloseBehaviorChanged: vi.fn((listener) => {
        emitBehaviorChanged = listener
        return () => {}
      }),
      onCloseConfirmRequest: vi.fn((listener) => {
        emitConfirmRequest = listener
        return () => {}
      })
    }
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('fetches initial state once even if startCloseBehavior is called repeatedly', async () => {
    const mod = await loadModule()
    mod.startCloseBehavior()
    mod.startCloseBehavior()
    await flushMicrotasks()

    expect(bridge.getCloseBehavior).toHaveBeenCalledOnce()
    expect(bridge.onCloseBehaviorChanged).toHaveBeenCalledOnce()
    expect(bridge.onCloseConfirmRequest).toHaveBeenCalledOnce()
    // Read via selectors directly by invoking hook internals isn't needed in node; verify through store behavior.
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { createElement } = await import('react')
    function Probe() {
      return createElement('div', null, `${mod.useCloseBehaviorSupported()}|${mod.useCloseBehavior()}|${mod.useCloseConfirmOpen()}`)
    }
    expect(renderToStaticMarkup(createElement(Probe))).toBe('<div>true|ask|false</div>')
  })

  it('persists updates and rolls back if persistence fails', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { createElement } = await import('react')
    const mod = await loadModule()
    function readState() {
      function Probe() {
        return createElement('div', null, `${mod.useCloseBehaviorSupported()}|${mod.useCloseBehavior()}`)
      }
      return renderToStaticMarkup(createElement(Probe))
    }

    mod.startCloseBehavior()
    await flushMicrotasks()
    expect(readState()).toBe('<div>true|ask</div>')

    await mod.updateCloseBehavior('quit')
    expect(bridge.setCloseBehavior).toHaveBeenCalledWith('quit')
    expect(readState()).toBe('<div>true|quit</div>')

    bridge.setCloseBehavior.mockResolvedValueOnce({ supported: false, behavior: DEFAULT_CLOSE_BEHAVIOR })
    await mod.updateCloseBehavior('tray')
    expect(readState()).toBe('<div>true|quit</div>')
  })

  it('syncs behavior pushed by main and avoids overwriting it with a stale initial fetch', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { createElement } = await import('react')
    let resolveInitial: ((state: CloseBehaviorState) => void) | undefined
    bridge.getCloseBehavior.mockImplementationOnce(() => new Promise((resolve) => { resolveInitial = resolve }))

    const mod = await loadModule()
    function readBehavior() {
      function Probe() {
        return createElement('div', null, `${mod.useCloseBehaviorSupported()}|${mod.useCloseBehavior()}`)
      }
      return renderToStaticMarkup(createElement(Probe))
    }

    mod.startCloseBehavior()
    emitBehaviorChanged?.('quit')
    resolveInitial?.({ supported: true, behavior: 'tray' })
    await flushMicrotasks()
    expect(readBehavior()).toBe('<div>true|quit</div>')

    emitBehaviorChanged?.('ask')
    expect(readBehavior()).toBe('<div>true|ask</div>')
  })

  it('opens confirm modal on main request and submits tray, quit, and cancel with remember and re-entrancy guard', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { createElement } = await import('react')
    const mod = await loadModule()
    function readConfirm() {
      function Probe() {
        return createElement('div', null, `${mod.useCloseConfirmOpen()}|${mod.useCloseConfirmSubmitting()}`)
      }
      return renderToStaticMarkup(createElement(Probe))
    }

    mod.startCloseBehavior()
    await flushMicrotasks()
    expect(readConfirm()).toBe('<div>false|false</div>')

    // Ignored when modal is closed.
    await mod.submitCloseConfirm('tray', true)
    expect(bridge.respondCloseConfirm).not.toHaveBeenCalled()

    // Tray with remember + re-entrancy guard while in flight.
    let finishFirst: (() => void) | undefined
    bridge.respondCloseConfirm.mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve }))
    emitConfirmRequest?.()
    expect(readConfirm()).toBe('<div>true|false</div>')

    const first = mod.submitCloseConfirm('tray', true)
    expect(readConfirm()).toBe('<div>true|true</div>')
    const second = mod.submitCloseConfirm('quit', false)
    expect(bridge.respondCloseConfirm).toHaveBeenCalledTimes(1)
    expect(bridge.respondCloseConfirm).toHaveBeenCalledWith({ action: 'tray', remember: true })
    finishFirst?.()
    await Promise.all([first, second])
    expect(readConfirm()).toBe('<div>false|false</div>')

    // Quit without remember.
    emitConfirmRequest?.()
    await mod.submitCloseConfirm('quit', false)
    expect(bridge.respondCloseConfirm).toHaveBeenLastCalledWith({ action: 'quit', remember: false })
    expect(readConfirm()).toBe('<div>false|false</div>')

    // Cancel forces remember: false and still closes on IPC error.
    bridge.respondCloseConfirm.mockRejectedValueOnce(new Error('closed'))
    emitConfirmRequest?.()
    await mod.submitCloseConfirm('cancel', true)
    expect(bridge.respondCloseConfirm).toHaveBeenLastCalledWith({ action: 'cancel', remember: false })
    expect(readConfirm()).toBe('<div>false|false</div>')
  })

  it('defaults to ask before hydration and preserves an explicitly saved preference', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { createElement } = await import('react')
    bridge.getCloseBehavior.mockResolvedValueOnce({ supported: true, behavior: 'tray' })
    const mod = await loadModule()
    function readState() {
      function Probe() {
        return createElement('div', null, `${mod.useCloseBehaviorSupported()}|${mod.useCloseBehavior()}`)
      }
      return renderToStaticMarkup(createElement(Probe))
    }

    expect(DEFAULT_CLOSE_BEHAVIOR).toBe('ask')
    expect(readState()).toBe('<div>false|ask</div>')

    mod.startCloseBehavior()
    await flushMicrotasks()
    expect(readState()).toBe('<div>true|tray</div>')
  })

  it('degrades cleanly when unsupported', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { createElement } = await import('react')
    bridge.getCloseBehavior.mockResolvedValueOnce({ supported: false, behavior: DEFAULT_CLOSE_BEHAVIOR })
    const mod = await loadModule()
    function readState() {
      function Probe() {
        return createElement('div', null, `${mod.useCloseBehaviorSupported()}|${mod.useCloseBehavior()}`)
      }
      return renderToStaticMarkup(createElement(Probe))
    }

    mod.startCloseBehavior()
    await flushMicrotasks()
    expect(readState()).toBe(`<div>false|${DEFAULT_CLOSE_BEHAVIOR}</div>`)

    await mod.updateCloseBehavior('quit')
    expect(bridge.setCloseBehavior).not.toHaveBeenCalled()
    expect(readState()).toBe(`<div>false|${DEFAULT_CLOSE_BEHAVIOR}</div>`)
  })
})
