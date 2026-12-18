import { chatItemKey } from './chat'
import type { ChatItem, ToolCall } from './chat'
import { isSubagent } from './chat-text'

// The chat as rows to draw, as the Android chat screen's rowsOf: runs of tool calls become one,
// each turn opens with the agent's name, a working line closes it while the agent is at it.
export interface ChatRow {
  key: string
  // item, tools, turn or working
  kind: string
  item: ChatItem | null
  tools: ToolCall[]
  // Changes whenever what the row shows does, so a list redraws it.
  version: string
}

function solo(tool: ToolCall): boolean {
  return tool.diffs.length > 0 || isSubagent(tool.name) || tool.images.length > 0
}

export function chatRows(items: ChatItem[], working: boolean, docked: ChatItem | null): ChatRow[] {
  const rows: ChatRow[] = []
  let afterUser = true
  let lastSolo = true
  for (const item of items) {
    // The open request is answered in the dock; the stream keeps it once it is answered.
    if (item.kind === 'state' || item === docked) continue
    if (item.kind === 'user') {
      afterUser = true
      rows.push({ key: chatItemKey(item), kind: 'item', item: item, tools: [], version: `${item.revision}:${item.text.length}` })
      continue
    }
    if (afterUser) {
      rows.push({ key: `turn:${chatItemKey(item)}`, kind: 'turn', item: null, tools: [], version: '' })
      afterUser = false
    }
    const last = rows.length > 0 ? rows[rows.length - 1] : null
    const tool = item.tool
    if (tool !== null) {
      const alone = solo(tool)
      if (last !== null && last.kind === 'tools' && !lastSolo && !alone) {
        last.tools.push(tool)
        last.version = `${last.version}|${item.revision}:${tool.status}`
      } else {
        rows.push({ key: `tools:${chatItemKey(item)}`, kind: 'tools', item: item, tools: [tool], version: `${item.revision}:${tool.status}` })
        lastSolo = alone
      }
      continue
    }
    rows.push({ key: chatItemKey(item), kind: 'item', item: item, tools: [], version: `${item.revision}:${item.text.length}` })
  }
  if (working) {
    if (afterUser) rows.push({ key: 'turn:working', kind: 'turn', item: null, tools: [], version: '' })
    rows.push({ key: 'working', kind: 'working', item: null, tools: [], version: '' })
  }
  return rows
}
