import { describe, expect, it, vi } from 'vitest'
import type { ContextMenuParams, MenuItemConstructorOptions } from 'electron'
import { browserContextMenuTemplate, type BrowserContextMenuActions } from './browser-context-menu'

type Page = Pick<ContextMenuParams, 'linkURL' | 'pageURL' | 'isEditable' | 'selectionText' | 'editFlags'>

const flags = (patch: Partial<ContextMenuParams['editFlags']> = {}): ContextMenuParams['editFlags'] => ({
  canUndo: false,
  canRedo: false,
  canCut: false,
  canCopy: false,
  canPaste: false,
  canDelete: false,
  canSelectAll: false,
  canEditRichly: false,
  ...patch
})

const page = (patch: Partial<Page> = {}): Page => ({ linkURL: '', pageURL: 'https://example.com/', isEditable: false, selectionText: '', editFlags: flags(), ...patch })

function recorded(): { [Name in keyof BrowserContextMenuActions]: ReturnType<typeof vi.fn<BrowserContextMenuActions[Name]>> } {
  return {
    openLink: vi.fn<BrowserContextMenuActions['openLink']>(),
    copyText: vi.fn<BrowserContextMenuActions['copyText']>(),
    navigate: vi.fn<BrowserContextMenuActions['navigate']>(),
    edit: vi.fn<BrowserContextMenuActions['edit']>()
  }
}

// The template shows separators as '—' so an exact shape comparison reads as the menu itself.
function shape(items: MenuItemConstructorOptions[]): string[] {
  return items.map((item) => item.type === 'separator' ? '—' : String(item.label))
}

// Electron hands the click handler the native arguments; the template only cares that a click fired.
function click(items: MenuItemConstructorOptions[], title: string): void {
  const handler = items.find((item) => item.label === title)?.click
  if (!handler) throw new Error(`no clickable menu item: ${title}`)
  Reflect.apply(handler, undefined, [undefined, undefined, undefined])
}

describe('browser context menu template', () => {
  it('offers to open an http(s) link in a new tab and to copy the link address, each firing its action', () => {
    const actions = recorded()
    const items = browserContextMenuTemplate(page({ linkURL: 'https://example.com/a' }), { back: false, forward: false }, (en, zh) => zh, actions)
    expect(shape(items)).toEqual(['在新标签页中打开链接', '复制链接地址', '—', '后退', '前进', '重新加载', '复制页面地址'])
    click(items, '在新标签页中打开链接')
    click(items, '复制链接地址')
    expect(actions.openLink).toHaveBeenCalledWith('https://example.com/a')
    expect(actions.copyText).toHaveBeenCalledWith('https://example.com/a')
  })

  it('copies a link of any scheme but opens only http(s) links in a tab', () => {
    const actions = recorded()
    const items = browserContextMenuTemplate(page({ linkURL: 'javascript:void(0)' }), { back: false, forward: false }, (en, zh) => zh, actions)
    expect(shape(items)).toEqual(['复制链接地址', '—', '后退', '前进', '重新加载', '复制页面地址'])
    click(items, '复制链接地址')
    expect(actions.copyText).toHaveBeenCalledWith('javascript:void(0)')
    expect(actions.openLink).not.toHaveBeenCalled()
  })

  it('shows the editing tools on an editable page, each following the page\'s edit flags', () => {
    const actions = recorded()
    const items = browserContextMenuTemplate(page({
      isEditable: true,
      selectionText: 'hello',
      editFlags: flags({ canUndo: true, canRedo: true, canCut: true, canCopy: true, canPaste: true, canSelectAll: true })
    }), { back: true, forward: true }, (en, zh) => zh, actions)
    expect(shape(items)).toEqual(['撤销', '重做', '—', '剪切', '复制', '粘贴', '全选', '—', '后退', '前进', '重新加载', '复制页面地址'])
    for (const title of ['撤销', '重做', '剪切', '复制', '粘贴', '全选']) {
      expect(items.find((item) => item.label === title)?.enabled).toBe(true)
    }
    click(items, '剪切')
    click(items, '粘贴')
    click(items, '全选')
    expect(actions.edit).toHaveBeenNthCalledWith(1, 'cut')
    expect(actions.edit).toHaveBeenNthCalledWith(2, 'paste')
    expect(actions.edit).toHaveBeenNthCalledWith(3, 'selectAll')
    expect(actions.openLink).not.toHaveBeenCalled()
  })

  it('disables the editing tools the page refuses', () => {
    const actions = recorded()
    const items = browserContextMenuTemplate(page({ isEditable: true, selectionText: 'hello', editFlags: flags({ canUndo: false, canCut: false, canCopy: false, canPaste: false, canSelectAll: false }) }), { back: false, forward: false }, (en, zh) => zh, actions)
    expect(items.find((item) => item.label === '撤销')?.enabled).toBe(false)
    expect(items.find((item) => item.label === '复制')?.enabled).toBe(false)
    expect(items.find((item) => item.label === '粘贴')?.enabled).toBe(false)
    expect(items.find((item) => item.label === '重做')?.enabled).toBe(false)
    expect(actions.edit).not.toHaveBeenCalled()
  })

  it('copies selected text on a page that is not editable', () => {
    const actions = recorded()
    const items = browserContextMenuTemplate(page({ selectionText: 'hello' }), { back: false, forward: false }, (en, zh) => zh, actions)
    expect(shape(items)).toEqual(['复制', '—', '后退', '前进', '重新加载', '复制页面地址'])
    click(items, '复制')
    expect(actions.edit).toHaveBeenCalledWith('copy')
  })

  it('follows the navigation state: back and forward enable with the history, reload never', () => {
    const actions = recorded()
    const items = browserContextMenuTemplate(page(), { back: true, forward: false }, (en, zh) => zh, actions)
    expect(items.find((item) => item.label === '后退')?.enabled).toBe(true)
    expect(items.find((item) => item.label === '前进')?.enabled).toBe(false)
    expect(items.find((item) => item.label === '重新加载')?.enabled).not.toBe(false)
    click(items, '后退')
    click(items, '重新加载')
    expect(actions.navigate).toHaveBeenNthCalledWith(1, 'back')
    expect(actions.navigate).toHaveBeenNthCalledWith(2, 'reload')
  })

  it('copies the page address only for an http(s) page', () => {
    const actions = recorded()
    const web = browserContextMenuTemplate(page({ pageURL: 'https://example.com/deep/page' }), { back: false, forward: false }, (en, zh) => zh, actions)
    expect(shape(web)).toContain('复制页面地址')
    click(web, '复制页面地址')
    expect(actions.copyText).toHaveBeenCalledWith('https://example.com/deep/page')

    const local = browserContextMenuTemplate(page({ pageURL: 'file:///tmp/page' }), { back: false, forward: false }, (en, zh) => zh, actions)
    expect(shape(local)).not.toContain('复制页面地址')
  })

  it('labels every item through the given label function, in both interface languages', () => {
    const actions = recorded()
    const params = page({ linkURL: 'https://example.com/a', isEditable: true, selectionText: 'hello' })
    const zh = (en: string, zh: string) => zh
    const en = (en: string, zh: string) => en
    expect(shape(browserContextMenuTemplate(params, { back: true, forward: true }, zh, actions))).toContain('撤销')
    expect(shape(browserContextMenuTemplate(params, { back: true, forward: true }, en, actions))).toContain('Undo')
    expect(shape(browserContextMenuTemplate(params, { back: true, forward: true }, en, actions))).toContain('Select All')
  })

  it('leaves no empty section behind: a blank or whitespace-only selection shows the navigation alone', () => {
    const actions = recorded()
    const blank = browserContextMenuTemplate(page(), { back: false, forward: false }, (en, zh) => zh, actions)
    expect(shape(blank)).toEqual(['后退', '前进', '重新加载', '复制页面地址'])
    const whitespace = browserContextMenuTemplate(page({ selectionText: '   ' }), { back: false, forward: false }, (en, zh) => zh, actions)
    expect(shape(whitespace)).toEqual(['后退', '前进', '重新加载', '复制页面地址'])
    expect(whitespace[whitespace.length - 1]?.type).not.toBe('separator')
    expect(blank[0]?.type).not.toBe('separator')
  })
})
