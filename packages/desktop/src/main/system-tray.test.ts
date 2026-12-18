import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_CLOSE_BEHAVIOR, supportsSystemTray, type CloseBehavior, type CloseConfirmResponse } from '../shared/close-behavior'
import { trayIconPath, trayMenuTemplate, WindowCloseController } from './system-tray'

describe('tray icons', () => {
  it.each([false, true])('locates icons when packaged=%s', (packaged) => {
    const options = { packaged, resourcesPath: '/resources', mainDir: '/desktop/out/main', platform: 'win32' as const }
    const folder = packaged ? join('/resources', 'icons') : join('/desktop/build')
    expect(trayIconPath({ ...options, exists: () => true })).toBe(join(folder, 'icon-win.ico'))
    expect(trayIconPath({ ...options, exists: (path) => path.endsWith('.png') })).toBe(join(folder, 'icon-win.png'))
    expect(trayIconPath({ ...options, exists: () => false })).toBeNull()
    expect(trayIconPath({ ...options, platform: 'linux', exists: () => true })).toBe(join(folder, 'icon-win.png'))
    expect(trayIconPath({ ...options, platform: 'darwin', exists: () => true })).toBe(join(folder, 'icon-win.png'))
  })
  it('supports only Windows and Linux', () => {
    expect(supportsSystemTray('win32')).toBe(true)
    expect(supportsSystemTray('linux')).toBe(true)
    expect(supportsSystemTray('darwin')).toBe(false)
    expect(supportsSystemTray('freebsd')).toBe(false)
  })
})

describe('tray menu', () => {
  it.each([
    ['en', 'Show Antumi', 'Quit Antumi'], ['zh-CN', '显示 Antumi', '退出 Antumi']
  ] as const)('translates %s with the same actions', (locale, show, quit) => {
    const actions = { onShow: vi.fn(), onQuit: vi.fn() }
    const menu = trayMenuTemplate(locale, actions)
    expect(menu).toEqual([{ label: show, click: actions.onShow }, { type: 'separator' }, { label: quit, click: actions.onQuit }])
    menu[0]?.click?.()
    menu[2]?.click?.()
    expect(actions.onShow).toHaveBeenCalledOnce()
    expect(actions.onQuit).toHaveBeenCalledOnce()
  })
})

function setup(behavior: CloseBehavior = DEFAULT_CLOSE_BEHAVIOR) {
  const actions = {
    getBehavior: vi.fn(() => behavior),
    setBehavior: vi.fn(async (_behavior: CloseBehavior) => {}),
    hideWindow: vi.fn(), revealWindow: vi.fn(), quitApp: vi.fn(),
    requestRendererConfirm: vi.fn(() => true),
    fallbackNativeConfirm: vi.fn(async (): Promise<CloseConfirmResponse> => ({ action: 'cancel', remember: false })),
    isAppQuitting: vi.fn(() => false), isTrayActive: vi.fn(() => true), onBehaviorChanged: vi.fn()
  }
  return { actions, controller: new WindowCloseController(actions), event: { preventDefault: vi.fn() } }
}

describe('window closing', () => {
  it('defaults to asking before hiding or quitting', async () => {
    expect(DEFAULT_CLOSE_BEHAVIOR).toBe('ask')
    const { actions, controller, event } = setup()
    await controller.handleClose(event)
    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(actions.revealWindow).toHaveBeenCalledOnce()
    expect(actions.requestRendererConfirm).toHaveBeenCalledOnce()
    expect(actions.hideWindow).not.toHaveBeenCalled()
    expect(actions.quitApp).not.toHaveBeenCalled()
  })
  it.each(['tray', 'quit'] as const)('performs %s without asking', async (behavior) => {
    const { actions, controller, event } = setup(behavior)
    await controller.handleClose(event)
    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(actions.hideWindow).toHaveBeenCalledTimes(behavior === 'tray' ? 1 : 0)
    expect(actions.quitApp).toHaveBeenCalledTimes(behavior === 'quit' ? 1 : 0)
    expect(actions.requestRendererConfirm).not.toHaveBeenCalled()
  })
  it.each(['quitting', 'no tray'])('allows closing with %s', async (condition) => {
    const { actions, controller, event } = setup()
    if (condition === 'quitting') actions.isAppQuitting.mockReturnValue(true)
    else actions.isTrayActive.mockReturnValue(false)
    await controller.handleClose(event)
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(actions.revealWindow).not.toHaveBeenCalled()
  })
  it.each(['tray', 'quit', 'cancel'] as const)('resolves renderer choice %s with and without remembering', async (action) => {
    for (const remember of [false, true]) {
      const { actions, controller, event } = setup()
      await controller.handleClose(event)
      expect(actions.revealWindow).toHaveBeenCalledOnce()
      expect(actions.requestRendererConfirm).toHaveBeenCalledOnce()
      expect(actions.fallbackNativeConfirm).not.toHaveBeenCalled()
      await controller.resolveConfirm({ action, remember })
      expect(actions.hideWindow).toHaveBeenCalledTimes(action === 'tray' ? 1 : 0)
      expect(actions.quitApp).toHaveBeenCalledTimes(action === 'quit' ? 1 : 0)
      if (remember && action !== 'cancel') {
        expect(actions.setBehavior).toHaveBeenCalledWith(action)
        expect(actions.onBehaviorChanged).toHaveBeenCalledWith(action)
        expect(actions.setBehavior.mock.invocationCallOrder[0]).toBeLessThan(actions.onBehaviorChanged.mock.invocationCallOrder[0] ?? 0)
      } else expect(actions.setBehavior).not.toHaveBeenCalled()
      await controller.resolveConfirm({ action: 'quit', remember: true })
      expect(actions.quitApp).toHaveBeenCalledTimes(action === 'quit' ? 1 : 0)
    }
  })
  it('focuses repeated close requests without another prompt', async () => {
    const { actions, controller, event } = setup()
    await controller.handleClose(event)
    await controller.handleClose(event)
    expect(event.preventDefault).toHaveBeenCalledTimes(2)
    expect(actions.revealWindow).toHaveBeenCalledTimes(2)
    expect(actions.requestRendererConfirm).toHaveBeenCalledOnce()
    await controller.resolveConfirm({ action: 'cancel', remember: false })
    await controller.handleClose(event)
    expect(actions.requestRendererConfirm).toHaveBeenCalledTimes(2)
  })
  it.each(['tray', 'quit', 'cancel'] as const)('uses native fallback for %s', async (action) => {
    const { actions, controller, event } = setup()
    actions.requestRendererConfirm.mockReturnValue(false)
    actions.fallbackNativeConfirm.mockResolvedValue({ action, remember: true })
    await controller.handleClose(event)
    expect(actions.fallbackNativeConfirm).toHaveBeenCalledOnce()
    expect(actions.hideWindow).toHaveBeenCalledTimes(action === 'tray' ? 1 : 0)
    expect(actions.quitApp).toHaveBeenCalledTimes(action === 'quit' ? 1 : 0)
    expect(actions.setBehavior).toHaveBeenCalledTimes(action === 'cancel' ? 0 : 1)
  })
  it('ignores responses outside a prompt and permits a new prompt after cancellation', async () => {
    const { actions, controller, event } = setup()
    await controller.resolveConfirm({ action: 'quit', remember: true })
    await controller.handleClose(event)
    controller.cancelPrompt()
    await controller.resolveConfirm({ action: 'quit', remember: true })
    expect(actions.quitApp).not.toHaveBeenCalled()
    expect(actions.setBehavior).not.toHaveBeenCalled()
    await controller.handleClose(event)
    expect(actions.requestRendererConfirm).toHaveBeenCalledTimes(2)
  })
  it('ignores a native dialog result after cancellation even when a new prompt exists', async () => {
    const { actions, controller, event } = setup()
    let answer: ((response: CloseConfirmResponse) => void) | undefined
    actions.requestRendererConfirm.mockReturnValueOnce(false)
    actions.fallbackNativeConfirm.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    const closing = controller.handleClose(event)
    controller.cancelPrompt()
    await controller.handleClose(event)
    answer?.({ action: 'quit', remember: true })
    await closing
    expect(actions.quitApp).not.toHaveBeenCalled()
    await controller.resolveConfirm({ action: 'tray', remember: false })
    expect(actions.hideWindow).toHaveBeenCalledOnce()
  })
  it('propagates persistence errors without performing the chosen action', async () => {
    const { actions, controller, event } = setup()
    actions.setBehavior.mockRejectedValue(new Error('disk full'))
    await controller.handleClose(event)
    await expect(controller.resolveConfirm({ action: 'quit', remember: true })).rejects.toThrow('disk full')
    expect(actions.quitApp).not.toHaveBeenCalled()
    expect(actions.onBehaviorChanged).not.toHaveBeenCalled()
    await controller.handleClose(event)
    expect(actions.requestRendererConfirm).toHaveBeenCalledTimes(2)
  })
})
