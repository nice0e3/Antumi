import { isPluginPanel, type UtilityPanelKind } from './utility-panel-order'

export type SidePanels = {
  terminalPanelOpen: boolean
  portsPanelOpen?: boolean
  filesPanelOpen?: boolean
  gitPanelOpen?: boolean
  inspectorOpen: boolean
  conversationInspectorOpen: boolean
  utilityPanelOrder: UtilityPanelKind[]
}

// Terminal, ports, files, Git, a plugin's panel and the inspectors take the same room beside the content, so one opening
// puts the other away, whichever way it was opened (a button, a shortcut, a plan or a review showing
// itself). The browser panel is not among them. Null when nothing need change.
export function exclusivePanels(next: SidePanels, previous: SidePanels): Partial<SidePanels> | null {
  const pluginOpen = (order: readonly UtilityPanelKind[]) => order.filter(isPluginPanel)
  const pluginOpened = pluginOpen(next.utilityPanelOrder).some((panel) => !previous.utilityPanelOrder.includes(panel))
  const dockOpened = pluginOpened || (next.terminalPanelOpen && !previous.terminalPanelOpen) || (next.portsPanelOpen && !previous.portsPanelOpen) || (next.filesPanelOpen && !previous.filesPanelOpen) || (next.gitPanelOpen && !previous.gitPanelOpen)
  const inspectorOpened = (next.inspectorOpen && !previous.inspectorOpen) || (next.conversationInspectorOpen && !previous.conversationInspectorOpen)
  if (dockOpened) {
    return next.inspectorOpen || next.conversationInspectorOpen ? { inspectorOpen: false, conversationInspectorOpen: false } : null
  }
  if (inspectorOpened && (pluginOpen(next.utilityPanelOrder).length > 0 || next.terminalPanelOpen || next.portsPanelOpen || next.filesPanelOpen || next.gitPanelOpen)) {
    const order = next.utilityPanelOrder.filter((panel) => panel === 'browser')
    return { terminalPanelOpen: false, ...(next.portsPanelOpen ? { portsPanelOpen: false } : {}), ...(next.filesPanelOpen ? { filesPanelOpen: false } : {}), ...(next.gitPanelOpen ? { gitPanelOpen: false } : {}), utilityPanelOrder: order }
  }
  return null
}
