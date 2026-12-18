import type { Rectangle } from 'electron'
import type { BrowserViewport } from '@antumi/protocol'
import { fitViewport } from './viewport'
import type { ShortcutSettings } from '../../shared/keyboard-shortcuts'

// The slice of a window the slot needs. A browser tab is a native view, so it can sit in only one
// window: the main window, or the browser's own window.
interface HostView {
  setBounds(bounds: Rectangle): void
  setVisible(visible: boolean): void
  // Only the browser's own view carries a webContents; the fake views a test builds may not.
  webContents?: { capturePage(): Promise<{ isEmpty(): boolean; toJPEG(quality: number): Buffer }> }
}
export interface SlotWindow {
  isDestroyed(): boolean
  contentView: {
    children: readonly HostView[]
    addChildView(view: HostView): void
    removeChildView(view: HostView): void
  }
  webContents: {
    send(channel: string, payload: unknown): void
    focus(): void
  }
  once(event: 'closed', listener: () => void): void
}

// Where the one tab on show sits. Whichever window asked for it last gets the view; a window that
// lets go of the tab does not take it out of a different window. Bounds can arrive before the
// show, so each window keeps its own rectangle. A dialog covers the view only in the window that
// has it. The tabs themselves live on regardless.
// A tab off the panel rests hidden in the main window, its frames and timers held back as any
// hidden page's are: a view out of every window counts as on show and runs them at full rate. One
// the agent works in leaves the window for that while, since its clicks wait on a page that paints;
// so does the tab on show while a menu or dialog covers the panel, which it must not paint over.
// That is macOS only. Elsewhere a view out of every window has nothing to paint with and never
// acknowledges a mouse event (#442), so the agent's tab stays hidden in the window, unthrottled,
// which paints there but only when asked: on macOS that makes every action wait a second or so.
export class WindowSlot {
  constructor(private readonly paintsOutOfWindow = process.platform === 'darwin') {}

  private main: SlotWindow | null = null
  private host: SlotWindow | null = null
  private shown: { tabId: string; view: HostView; viewport: BrowserViewport | null } | null = null
  private readonly boundsOf = new WeakMap<SlotWindow, Rectangle>()
  private readonly occludedBy = new WeakMap<SlotWindow, boolean>()
  private readonly hosts = new WeakSet<SlotWindow>()
  private occluded = false
  private readonly views = new Set<HostView>()
  private readonly awake = new Set<HostView>()
  private panelShortcuts: ShortcutSettings = { version: 1 }

  setPanelShortcuts(settings: ShortcutSettings): void {
    this.panelShortcuts = settings
  }

  getPanelShortcuts(): ShortcutSettings {
    return this.panelShortcuts
  }

  // The app window, for shortcuts that belong to the chat rather than the page.
  attachWindow(window: SlotWindow): void {
    if (this.main === window) return
    this.main = window
    window.once('closed', () => {
      if (this.main === window) this.main = null
    })
    for (const view of this.views) if (this.shown?.view !== view) this.park(view)
  }

  // The renderer's choice of tab, or none. Null from a window that is not showing it leaves the
  // view where it is.
  show(owner: SlotWindow, tabId: string | null, view: HostView | null, viewport: BrowserViewport | null): void {
    if (!tabId || !view) {
      if (this.host === owner) this.clearHost()
      return
    }
    const moved = this.host !== owner
    if (this.shown && (moved || this.shown.view !== view)) this.takeDown()
    if (moved) {
      this.host = owner
    }
    if (!this.hosts.has(owner)) {
      this.hosts.add(owner)
      owner.once('closed', () => {
        if (this.host === owner) this.clearHost()
      })
    }
    this.shown = { tabId, view, viewport }
    this.occluded = this.occludedBy.get(owner) === true
    if (!this.occluded) this.place()
  }

  setBounds(owner: SlotWindow, bounds: Rectangle): void {
    this.boundsOf.set(owner, bounds)
    if (this.host === owner && !this.occluded) this.place()
  }

  setViewport(tabId: string, viewport: BrowserViewport | null): void {
    if (this.shown?.tabId === tabId) {
      this.shown.viewport = viewport
      this.place()
    }
  }

  setOccluded(owner: SlotWindow, occluded: boolean): void {
    this.occludedBy.set(owner, occluded)
    if (this.host !== owner || this.occluded === occluded) return
    this.occluded = occluded
    if (occluded) this.takeDown()
    else this.place()
  }

  // A still picture of the tab on show, for the app to keep behind a dialog that hides the native
  // view. Null when this slot is not showing that view, or the view cannot be captured.
  async snapshot(owner: SlotWindow): Promise<{ tabId: string; image: string } | null> {
    if (this.host !== owner || !this.shown) return null
    const { tabId, view } = this.shown
    if (!view.webContents) return null
    try {
      const image = await view.webContents.capturePage()
      if (image.isEmpty()) return null
      return { tabId, image: `data:image/jpeg;base64,${image.toJPEG(80).toString('base64')}` }
    } catch {
      return null
    }
  }

  rest(view: HostView): void {
    this.views.add(view)
    this.awake.delete(view)
    if (this.shown?.view !== view || this.occluded) this.park(view)
    else this.place()
  }

  wake(view: HostView): void {
    this.awake.add(view)
    if (this.freed(view) && (this.shown?.view !== view || this.occluded)) this.free(view)
  }

  // Its tab went: the view is no window's to hold.
  release(view: HostView): void {
    this.views.delete(view)
    this.awake.delete(view)
    this.unpark(view)
  }

  // The tab went: nothing to show until a window picks another.
  tabClosed(tabId: string): void {
    if (this.shown?.tabId === tabId) {
      this.takeDown()
      this.shown = null
    }
  }

  shownTabId(): string | null {
    return this.shown?.tabId ?? null
  }

  // The page's focus stays with the window that shows it. Shortcuts that drive the app go to the
  // main window, which still has the chat.
  sendToRenderer(channel: string, payload: unknown): void {
    const target = channel === 'antumi:browser-focused' ? (this.host ?? this.main) : (this.main ?? this.host)
    target?.webContents.send(channel, payload)
  }

  focusApp(): void {
    ;(this.host ?? this.main)?.webContents.focus()
  }

  private place(): void {
    const { host, shown } = this
    if (!host || host.isDestroyed() || !shown || this.occluded) return
    const bounds = this.boundsOf.get(host)
    if (!bounds) return
    if (!host.contentView.children.includes(shown.view)) {
      this.unpark(shown.view)
      host.contentView.addChildView(shown.view)
    }
    shown.view.setBounds(fitViewport(bounds, shown.viewport))
    shown.view.setVisible(true)
  }

  private takeDown(): void {
    const { host, shown } = this
    if (!host || host.isDestroyed() || !shown) return
    shown.view.setVisible(false)
    if (host.contentView.children.includes(shown.view)) host.contentView.removeChildView(shown.view)
    if (this.freed(shown.view)) this.free(shown.view)
    else this.park(shown.view)
  }

  private park(view: HostView): void {
    const { main } = this
    if (!main || main.isDestroyed() || !this.views.has(view) || this.freed(view)) return
    view.setVisible(false)
    if (!main.contentView.children.includes(view)) main.contentView.addChildView(view)
  }

  private freed(view: HostView): boolean {
    return this.paintsOutOfWindow && this.awake.has(view)
  }

  private free(view: HostView): void {
    this.unpark(view)
    view.setVisible(true)
  }

  private unpark(view: HostView): void {
    const { main } = this
    if (main && !main.isDestroyed() && main.contentView.children.includes(view)) main.contentView.removeChildView(view)
  }

  private clearHost(): void {
    this.takeDown()
    this.host = null
    this.shown = null
    this.occluded = false
  }
}
