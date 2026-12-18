import type { ChatItem } from '@antumi/protocol'

export const backgroundWork = (items: readonly ChatItem[]) => items.flatMap((item) =>
  item.kind === 'tool' && item.background && item.status === 'running' ? [(item.title || item.name).slice(0, 160)] : [])
