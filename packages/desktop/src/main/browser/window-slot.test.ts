import { describe, expect, it } from 'vitest'
import type { Rectangle } from 'electron'
import { WindowSlot, type SlotWindow } from './window-slot'

function fakeWindow(): SlotWindow & { views: { setBounds(bounds: Rectangle): void; setVisible(visible: boolean): void }[]; sent: [string, unknown][]; focused: () => number; close(): void } {
  const views: { setBounds(bounds: Rectangle): void; setVisible(visible: boolean): void }[] = []
  const sent: [string, unknown][] = []
  let focused = 0
  const onClosed: (() => void)[] = []
  const window: SlotWindow = {
    isDestroyed: () => false,
    contentView: {
      get children() { return views },
      addChildView(view) { views.push(view) },
      removeChildView(view) {
        const index = views.indexOf(view)
        if (index >= 0) views.splice(index, 1)
      }
    },
    webContents: {
      send(channel, payload) { sent.push([channel, payload]) },
      focus() { focused += 1 }
    },
    once(_event, listener) { onClosed.push(listener) }
  }
  return Object.assign(window, { views, sent, focused: () => focused, close: () => { for (const listener of onClosed.splice(0)) listener() } })
}

function page(bounds: Rectangle | null = null, webContents?: { capturePage(): Promise<{ isEmpty(): boolean; toJPEG(quality: number): Buffer }> }) {
  return { bounds, visible: true, setBounds(next: Rectangle) { this.bounds = next }, setVisible(next: boolean) { this.visible = next }, ...(webContents ? { webContents } : {}) }
}

describe('window slot', () => {
  it('moves the page into the window that asked, and ignores the one that let go', () => {
    const slot = new WindowSlot()
    const main = fakeWindow()
    const browser = fakeWindow()
    const view = page()
    slot.attachWindow(main)
    slot.setBounds(main, { x: 1, y: 2, width: 300, height: 200 })
    slot.show(main, 'tab', view, null)
    expect(main.views).toEqual([view])
    slot.setBounds(browser, { x: 4, y: 5, width: 800, height: 600 })
    slot.show(browser, 'tab', view, null)
    expect(main.views).toEqual([])
    expect(browser.views).toEqual([view])
    expect(view.bounds).toEqual({ x: 4, y: 5, width: 800, height: 600 })
    slot.show(main, null, null, null)
    expect(browser.views).toEqual([view])
  })

  it('on macOS, rests a tab off the panel hidden in the main window, and lets it out while the agent works there', () => {
    const slot = new WindowSlot(true)
    const main = fakeWindow()
    const browser = fakeWindow()
    const [first, second] = [page(), page()]
    slot.attachWindow(main)
    slot.setBounds(main, { x: 0, y: 0, width: 300, height: 200 })
    slot.rest(first)
    slot.rest(second)
    expect(main.views).toEqual([first, second])
    expect([first.visible, second.visible]).toEqual([false, false])
    slot.show(main, 'first', first, null)
    expect(first.visible).toBe(true)
    slot.wake(second)
    expect(main.views).toEqual([first])
    slot.rest(second)
    expect(main.views).toEqual([first, second])
    expect(second.visible).toBe(false)
    // Shown in the browser's own window, it leaves the main one, and comes back when let go.
    slot.setBounds(browser, { x: 0, y: 0, width: 800, height: 600 })
    slot.show(browser, 'first', first, null)
    expect([main.views, browser.views]).toEqual([[second], [first]])
    slot.show(browser, null, null, null)
    expect([main.views, browser.views]).toEqual([[second, first], []])
    expect(first.visible).toBe(false)
    slot.release(second)
    expect(main.views).toEqual([first])
  })

  it('on macOS, lets the tab on show paint out of every window while the agent works under a dialog', () => {
    const slot = new WindowSlot(true)
    const main = fakeWindow()
    const view = page()
    slot.attachWindow(main)
    slot.setBounds(main, { x: 0, y: 0, width: 300, height: 200 })
    slot.rest(view)
    slot.show(main, 'tab', view, null)
    slot.setOccluded(main, true)
    expect([main.views, view.visible]).toEqual([[view], false])
    slot.wake(view)
    expect([main.views, view.visible]).toEqual([[], true])
    // Still covered when the agent is done: back to resting hidden.
    slot.rest(view)
    expect([main.views, view.visible]).toEqual([[view], false])
    // Covered while the agent works, then uncovered: the panel gets it back.
    slot.setOccluded(main, false)
    slot.wake(view)
    slot.setOccluded(main, true)
    expect([main.views, view.visible]).toEqual([[], true])
    slot.setOccluded(main, false)
    expect([main.views, view.visible]).toEqual([[view], true])
    slot.rest(view)
    expect([main.views, view.visible]).toEqual([[view], true])
  })

  it('on macOS, puts the tab back in the panel when the dialog goes before the agent is done', () => {
    const slot = new WindowSlot(true)
    const main = fakeWindow()
    const browser = fakeWindow()
    const view = page()
    slot.attachWindow(main)
    slot.setBounds(browser, { x: 0, y: 0, width: 800, height: 600 })
    slot.rest(view)
    slot.show(browser, 'tab', view, null)
    slot.setOccluded(browser, true)
    slot.wake(view)
    expect([main.views, browser.views, view.visible]).toEqual([[], [], true])
    slot.setOccluded(browser, false)
    slot.rest(view)
    expect([main.views, browser.views, view.visible]).toEqual([[], [view], true])
  })

  // Out of every window a view gets no mouse input off macOS (#442).
  it('elsewhere, keeps the tab the agent works in hidden in a window', () => {
    const slot = new WindowSlot(false)
    const main = fakeWindow()
    const browser = fakeWindow()
    const [first, second] = [page(), page()]
    slot.attachWindow(main)
    slot.rest(first)
    slot.rest(second)
    slot.wake(second)
    expect([main.views, second.visible]).toEqual([[first, second], false])
    slot.rest(second)
    expect(main.views).toEqual([first, second])
    // The tab on show, covered by a dialog while the agent works in it.
    slot.setBounds(browser, { x: 0, y: 0, width: 800, height: 600 })
    slot.show(browser, 'first', first, null)
    slot.wake(first)
    slot.setOccluded(browser, true)
    expect([main.views, browser.views, first.visible]).toEqual([[second, first], [], false])
    slot.setOccluded(browser, false)
    expect([main.views, browser.views, first.visible]).toEqual([[second], [first], true])
    slot.rest(first)
    expect([main.views, browser.views]).toEqual([[second], [first]])
    // Taken off the panel while the agent works: back to the main window, hidden.
    slot.wake(first)
    slot.show(browser, null, null, null)
    expect([main.views, browser.views, first.visible]).toEqual([[second, first], [], false])
  })

  it('keeps a rectangle that arrived before the page was claimed', () => {
    const slot = new WindowSlot()
    const browser = fakeWindow()
    const view = page()
    slot.setBounds(browser, { x: 8, y: 9, width: 100, height: 80 })
    slot.show(browser, 'tab', view, null)
    expect(view.bounds).toEqual({ x: 8, y: 9, width: 100, height: 80 })
  })

  it('sends page focus to the window showing it, and app shortcuts to the main window', () => {
    const slot = new WindowSlot()
    const main = fakeWindow()
    const browser = fakeWindow()
    slot.attachWindow(main)
    slot.show(browser, 'tab', page(), null)
    slot.sendToRenderer('antumi:browser-focused', { tabId: 'tab', focused: true })
    slot.sendToRenderer('antumi:browser-shortcut', { kind: 'toggle-files' })
    expect(browser.sent).toEqual([['antumi:browser-focused', { tabId: 'tab', focused: true }]])
    expect(main.sent).toEqual([['antumi:browser-shortcut', { kind: 'toggle-files' }]])
    slot.focusApp()
    expect(browser.focused()).toBe(1)
  })

  it('drops the page when its window closes, not when the main window does', () => {
    const slot = new WindowSlot()
    const main = fakeWindow()
    const browser = fakeWindow()
    const view = page()
    slot.attachWindow(main)
    slot.setBounds(browser, { x: 0, y: 0, width: 10, height: 10 })
    slot.show(browser, 'tab', view, null)
    main.close()
    expect(browser.views).toEqual([view])
    browser.close()
    expect(browser.views).toEqual([])
    expect(slot.shownTabId()).toBeNull()
  })
})

describe('window slot snapshot', () => {
  it('hands back a still of the tab on show to the window showing it', async () => {
    const slot = new WindowSlot()
    const main = fakeWindow()
    const fakeImage = { toJPEG: () => Buffer.from('show'), isEmpty: () => false }
    const view = page(null, { capturePage: async () => fakeImage })
    slot.attachWindow(main)
    slot.setBounds(main, { x: 0, y: 0, width: 300, height: 200 })
    slot.show(main, 'tab', view, null)
    await expect(slot.snapshot(main)).resolves.toEqual({ tabId: 'tab', image: `data:image/jpeg;base64,${Buffer.from('show').toString('base64')}` })
  })

  it('hands back nothing when the tab is on another window, the view cannot be captured, or the page is blank', async () => {
    const slot = new WindowSlot()
    const main = fakeWindow()
    const browser = fakeWindow()
    const fakeImage = { toJPEG: () => Buffer.from('show'), isEmpty: () => false }
    const view = page(null, { capturePage: async () => fakeImage })
    slot.attachWindow(main)
    slot.setBounds(main, { x: 0, y: 0, width: 300, height: 200 })
    slot.show(main, 'tab', view, null)
    // Another window asked for the same view, so this one no longer shows it.
    slot.show(browser, 'tab', view, null)
    await expect(slot.snapshot(main)).resolves.toBeNull()
    await expect(slot.snapshot(browser)).resolves.toEqual({ tabId: 'tab', image: `data:image/jpeg;base64,${Buffer.from('show').toString('base64')}` })
    // A view without a webContents cannot be captured.
    const plain = page(null)
    slot.show(browser, 'tab', plain, null)
    await expect(slot.snapshot(browser)).resolves.toBeNull()
  })

  it('hands back nothing when the page is blank, or capturing it fails', async () => {
    const slot = new WindowSlot()
    const main = fakeWindow()
    slot.attachWindow(main)
    slot.setBounds(main, { x: 0, y: 0, width: 300, height: 200 })
    const blankImage = { toJPEG: () => Buffer.alloc(0), isEmpty: () => true }
    slot.show(main, 'tab', page(null, { capturePage: async () => blankImage }), null)
    await expect(slot.snapshot(main)).resolves.toBeNull()
    slot.show(main, 'tab', page(null, { capturePage: async () => { throw new Error('cannot capture') } }), null)
    await expect(slot.snapshot(main)).resolves.toBeNull()
  })

  it('hands back the picture while a dialog hides the tab', async () => {
    const slot = new WindowSlot()
    const main = fakeWindow()
    slot.attachWindow(main)
    slot.setBounds(main, { x: 0, y: 0, width: 300, height: 200 })
    const fakeImage = { toJPEG: () => Buffer.from('show'), isEmpty: () => false }
    const view = page(null, { capturePage: async () => fakeImage })
    slot.show(main, 'tab', view, null)
    // A picture is still taken while the view is up; a dialog hides it, and then the view goes down.
    await expect(slot.snapshot(main)).resolves.toEqual({ tabId: 'tab', image: `data:image/jpeg;base64,${Buffer.from('show').toString('base64')}` })
    slot.setOccluded(main, true)
    // The native view is down, but the slot still knows the tab, so the picture is still there.
    await expect(slot.snapshot(main)).resolves.toEqual({ tabId: 'tab', image: `data:image/jpeg;base64,${Buffer.from('show').toString('base64')}` })
  })
})
