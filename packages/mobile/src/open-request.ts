import type { ChatItem } from '@antumi/protocol'

type Request = Extract<ChatItem, { kind: 'approval' } | { kind: 'question' }>

// The request answered in the dock: the newest one the agent stopped for, else the newest question
// it asked in passing (Codex's async ones), so one holding the agent up is always answered first.
export function openRequest(items: readonly ChatItem[]): Request | null {
  let passing: Request | null = null
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if ((item.kind !== 'approval' && item.kind !== 'question') || item.resolution !== null) continue
    if (item.kind === 'approval' || !item.async) return item
    passing ??= item
  }
  return passing
}
