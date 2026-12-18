import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCore } from './core-store'
import { usePreferences } from './preferences'
import { closesSettings, MODAL_OVERLAY_SELECTOR, modalOverlayOpen, replyQuoteOwns, runShortcutChord, SHORTCUT_PLATFORM } from './panel-shortcuts'
import { ownsShortcut } from './components/ChatFind'

const primary = (key: string, code: string) => ({ key, code, metaKey: SHORTCUT_PLATFORM === 'darwin', ctrlKey: SHORTCUT_PLATFORM !== 'darwin', altKey: false, shiftKey: false })

class FakeElement extends EventTarget {
  constructor(
    private readonly selectors: readonly string[] = [],
    private readonly attrs: Readonly<Record<string, string>> = {},
    private readonly visible = true
  ) {
    super()
  }

  getClientRects() {
    return this.visible ? [{}] : []
  }

  getAttribute(name: string) {
    return this.attrs[name] ?? null
  }

  closest(selector: string) {
    const parts = selector.split(',').map((part) => part.trim())
    return parts.some((part) => this.selectors.includes(part)) ? this : null
  }
}

function stubDocument(entries: Readonly<Record<string, readonly FakeElement[]>>): void {
  vi.stubGlobal('Element', FakeElement)
  vi.stubGlobal('document', {
    querySelector(selector: string) {
      return entries[selector]?.[0] ?? null
    },
    querySelectorAll(selector: string) {
      return entries[selector] ?? []
    }
  })
}

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  usePreferences.setState(usePreferences.getInitialState(), true)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('a chord pressed outside the window', () => {
  it('runs the app shortcut it matches', () => {
    expect(runShortcutChord(primary('k', 'KeyK'))).toBe(true)
    expect(useCore.getState().search).toBe('all')
    expect(runShortcutChord(primary(',', 'Comma'))).toBe(true)
    expect(useCore.getState().settingsOpen).toBe(true)
  })

  it('does nothing for a chord that matches none', () => {
    const before = useCore.getState()
    expect(runShortcutChord({ key: 'q', code: 'KeyQ', metaKey: false, ctrlKey: false, altKey: true, shiftKey: true })).toBe(false)
    expect(runShortcutChord({ key: 'k', code: 'KeyK', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false })).toBe(false)
    expect(useCore.getState()).toBe(before)
  })

  it('does not toggle the hidden sidebar while settings are open', () => {
    useCore.setState({ settingsOpen: true })
    const collapsed = usePreferences.getState().sidebarMenuCollapsed
    expect(runShortcutChord(primary('b', 'KeyB'))).toBe(false)
    expect(usePreferences.getState().sidebarMenuCollapsed).toBe(collapsed)
    expect(runShortcutChord(primary(',', 'Comma'))).toBe(true)
    expect(useCore.getState().settingsOpen).toBe(false)
  })
})

describe('overlay shortcut guards and Esc in settings', () => {
  it('ignores non-modal floating boxes while blocking shortcuts under modal dialogs', () => {
    stubDocument({})
    expect(modalOverlayOpen()).toBe(false)
    expect(runShortcutChord(primary('k', 'KeyK'))).toBe(true)

    useCore.setState({ search: null })
    stubDocument({ [MODAL_OVERLAY_SELECTOR]: [new FakeElement()] })
    expect(modalOverlayOpen()).toBe(true)
    expect(runShortcutChord(primary('k', 'KeyK'))).toBe(false)
    expect(useCore.getState().search).toBeNull()
  })

  it('yields Mod+L to a visible reply selection quote box without blocking other app shortcuts', () => {
    stubDocument({ '[data-quote-chord]': [new FakeElement()] })
    expect(replyQuoteOwns(primary('l', 'KeyL'))).toBe(true)
    expect(runShortcutChord(primary('l', 'KeyL'))).toBe(false)
    expect(runShortcutChord(primary('k', 'KeyK'))).toBe(true)
    expect(useCore.getState().search).toBe('all')
  })

  it('allows chat find on selected prose with a non-modal selection box, but not inside the box input or under a modal', () => {
    const scope = { getClientRects: () => ({ length: 1 }) }
    stubDocument({})
    expect(ownsShortcut(scope, new FakeElement([]))).toBe(true)
    expect(ownsShortcut(scope, new FakeElement(['[role="dialog"]']))).toBe(false)

    stubDocument({ [MODAL_OVERLAY_SELECTOR]: [new FakeElement()] })
    expect(ownsShortcut(scope, new FakeElement([]))).toBe(false)
  })

  it('keeps settings open on Esc when a sub-dialog or text field owns Escape, but still closes from toggles and sliders', () => {
    useCore.setState({ settingsOpen: true })
    stubDocument({})
    expect(closesSettings({ defaultPrevented: false, target: new FakeElement([]) })).toBe(true)
    expect(closesSettings({ defaultPrevented: false, target: new FakeElement(['input'], { type: 'checkbox' }) })).toBe(true)
    expect(closesSettings({ defaultPrevented: false, target: new FakeElement(['input'], { type: 'radio' }) })).toBe(true)
    expect(closesSettings({ defaultPrevented: false, target: new FakeElement(['input'], { type: 'range' }) })).toBe(true)
    expect(closesSettings({ defaultPrevented: false, target: new FakeElement(['input'], { type: 'search' }) })).toBe(false)
    expect(closesSettings({ defaultPrevented: false, target: new FakeElement(['input']) })).toBe(false)

    stubDocument({ [MODAL_OVERLAY_SELECTOR]: [new FakeElement()] })
    expect(closesSettings({ defaultPrevented: false, target: new FakeElement([]) })).toBe(false)
  })
})
