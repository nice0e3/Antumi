import type { ContextMenuParams, MenuItemConstructorOptions } from 'electron'

export type BrowserContextMenuLabels = (en: string, zh: string) => string

export type BrowserContextMenuActions = {
  openLink(url: string): void
  copyText(text: string): void
  navigate(step: 'back' | 'forward' | 'reload'): void
  edit(action: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll'): void
}

// The menu a right-click in a tab shows, as plain template items: what the page offers decides which
// appear. A link the user right-clicked on is theirs to open or copy; an editable page gets the
// editing tools; anywhere gets the page's own navigation back.
export function browserContextMenuTemplate(
  params: Pick<ContextMenuParams, 'linkURL' | 'pageURL' | 'isEditable' | 'selectionText' | 'editFlags'>,
  can: { back: boolean; forward: boolean },
  label: BrowserContextMenuLabels,
  actions: BrowserContextMenuActions
): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = []
  const separator = () => items.push({ type: 'separator' })

  if (params.linkURL) {
    if (/^https?:\/\//i.test(params.linkURL)) {
      items.push({ label: label('Open Link in New Tab', '在新标签页中打开链接'), click: () => actions.openLink(params.linkURL) })
    }
    items.push({ label: label('Copy Link Address', '复制链接地址'), click: () => actions.copyText(params.linkURL) })
    separator()
  }

  if (params.isEditable) {
    items.push({ label: label('Undo', '撤销'), enabled: params.editFlags.canUndo, click: () => actions.edit('undo') })
    items.push({ label: label('Redo', '重做'), enabled: params.editFlags.canRedo, click: () => actions.edit('redo') })
    separator()
    items.push({ label: label('Cut', '剪切'), enabled: params.editFlags.canCut, click: () => actions.edit('cut') })
    items.push({ label: label('Copy', '复制'), enabled: params.editFlags.canCopy, click: () => actions.edit('copy') })
    items.push({ label: label('Paste', '粘贴'), enabled: params.editFlags.canPaste, click: () => actions.edit('paste') })
    items.push({ label: label('Select All', '全选'), enabled: params.editFlags.canSelectAll, click: () => actions.edit('selectAll') })
    separator()
  } else if (params.selectionText.trim()) {
    items.push({ label: label('Copy', '复制'), click: () => actions.edit('copy') })
    separator()
  }

  items.push({ label: label('Back', '后退'), enabled: can.back, click: () => actions.navigate('back') })
  items.push({ label: label('Forward', '前进'), enabled: can.forward, click: () => actions.navigate('forward') })
  items.push({ label: label('Reload', '重新加载'), click: () => actions.navigate('reload') })
  if (/^https?:\/\//i.test(params.pageURL)) {
    items.push({ label: label('Copy Page Address', '复制页面地址'), click: () => actions.copyText(params.pageURL) })
  }

  return items
}
