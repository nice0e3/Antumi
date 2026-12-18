import type { ChatItem } from '@antumi/protocol'
import { MAX_FRAME_BYTES } from '@antumi/protocol/mobile'

// Leave room for the JSON-RPC envelope, cursor and notification metadata.
const ITEMS_BYTES = MAX_FRAME_BYTES - 1024

type ChatPage = { items: ChatItem[]; before: string | null; truncated?: boolean }

export function fitMobileChatPage(page: ChatPage): ChatPage {
  const { items } = page
  // Keep the same stage cursor as count-based pagination. Whole stages can be read later.
  let end = items.length
  let available = ITEMS_BYTES - 1 // brackets, counting the final comma as one bracket
  while (end > 0) {
    const stageId = items[end - 1]!.stageId
    let start = end - 1
    while (start > 0 && items[start - 1]!.stageId === stageId) start--
    const stage = items.slice(start, end)
    const bytes = Buffer.byteLength(JSON.stringify(stage)) - 1 // contents plus a separator
    if (bytes > available) {
      if (end < items.length) {
        return { items: items.slice(end), before: items[end]!.stageId }
      }
      // The newest stage alone is too large. Keep its options and as much recent chat as fits.
      const state = stage.find((item) => item.kind === 'state')
      const stateBytes = state ? itemBytes(state) : 0
      const keepState = state !== undefined && stateBytes <= available
      if (keepState) available -= stateBytes
      const roomForChat = available
      const recent: ChatItem[] = []
      for (let index = stage.length - 1; index >= 0; index--) {
        const item = stage[index]!
        if (item === state) continue
        const size = itemBytes(item)
        if (size > roomForChat) continue
        if (size > available) break
        recent.push(item)
        available -= size
      }
      if (keepState) recent.push(state)
      // Cut further than core's limit did: its resume no longer names where this page stops.
      return { items: recent.reverse(), before: start > 0 ? stageId : page.before, truncated: true }
    }
    available -= bytes
    end = start
  }
  return page
}

// Live edits are incremental, so fitting several frames preserves updates to separate items.
export function* mobileChatUpdates(items: ChatItem[], replaceStage?: string): Generator<ChatItem[]> {
  if (replaceStage !== undefined) {
    yield fitMobileChatPage({ items, before: null }).items
    return
  }
  let batch: ChatItem[] = []
  let bytes = 1
  for (const item of items) {
    const size = itemBytes(item)
    if (size + 1 > ITEMS_BYTES) continue
    if (bytes + size > ITEMS_BYTES) {
      yield batch
      batch = []
      bytes = 1
    }
    batch.push(item)
    bytes += size
  }
  if (batch.length) yield batch
}

function itemBytes(item: ChatItem): number {
  return Buffer.byteLength(JSON.stringify(item)) + 1
}
