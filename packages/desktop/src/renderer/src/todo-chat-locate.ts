import { todoGroupMarker, todoItemMarker, todoToolKind, type ChatItem } from '@antumi/protocol'

export type TodoToolItem = Extract<ChatItem, { kind: 'tool' }>

export type TodoLocateQuery = {
  groupId: string
  itemId: string | null
  title: string
  text: string
  createdAt: number
}

export type TodoLocateTarget = TodoLocateQuery & { conversationId: string }

export type TodoLocateResult =
  | { kind: 'found'; tool: TodoToolItem }
  | { kind: 'load-older' }
  | { kind: 'not-found' }

// Tool start time (tool.at) precedes or coincides with TodoStore.add (createdAt). Keep a wider
// lookback for permission waits, but a tight forward tolerance so a later call echoing old ids
// never short-circuits loading the older creation page.
const CREATION_BEFORE_MS = 60_000
const CREATION_AFTER_MS = 5_000

const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasTargetId(tool: TodoToolItem, target: TodoLocateQuery): boolean {
  if (!tool.output) return false
  const marker = target.itemId !== null ? todoItemMarker(target.itemId) : todoGroupMarker(target.groupId)
  return tool.output.includes(marker)
}

function parseInputRecord(input: string | null): Record<string, unknown> | null {
  if (!input) return null
  try {
    const parsed: unknown = JSON.parse(input)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function inputMatchesTarget(tool: TodoToolItem, target: TodoLocateQuery): boolean {
  const input = parseInputRecord(tool.input)
  if (!input) return false
  if (target.itemId === null) {
    return (typeof input.group === 'string' && input.group === target.groupId)
      || (typeof input.title === 'string' && sameText(input.title, target.title))
  }
  if (!Array.isArray(input.items)) return false
  return input.items.some((entry) => {
    if (typeof entry === 'string') return sameText(entry, target.text)
    if (!isRecord(entry)) return false
    return typeof entry.text === 'string' && sameText(entry.text, target.text)
  })
}

function closestToCreatedAt(candidates: readonly TodoToolItem[], createdAt: number): TodoToolItem | null {
  let best: TodoToolItem | null = null
  let bestDelta = Infinity
  for (const candidate of candidates) {
    const delta = Math.abs(candidate.at - createdAt)
    if (delta < bestDelta) {
      best = candidate
      bestDelta = delta
    }
  }
  return best
}

// Finds the user_todo_add call that created a todo item (or group) so the chat can scroll right
// to the surrounding reply. Subsequent calls echo earlier ids in their output, so while older
// history is still unloaded we only accept a call near createdAt without paging further back.
export function findTodoChatTool(
  items: readonly ChatItem[],
  target: TodoLocateQuery,
  hasOlder: boolean
): TodoLocateResult {
  const addCalls = items.filter(
    (item): item is TodoToolItem =>
      item.kind === 'tool' && todoToolKind(item.name) === 'add' && item.status !== 'denied' && item.status !== 'failed'
  )

  const exactAtCreation = addCalls.find(
    (tool) => hasTargetId(tool, target) && tool.at >= target.createdAt - CREATION_BEFORE_MS && tool.at <= target.createdAt + CREATION_AFTER_MS
  )
  if (exactAtCreation) return { kind: 'found', tool: exactAtCreation }

  // Truncated pages keep earlier `state` metadata whose `at` is fixed to the stage start; ignore
  // those so paging back to older todo creations is not short-circuited.
  const earliestAt = items.reduce((min, item) => (item.kind === 'state' ? min : Math.min(min, item.at)), Infinity)
  if (hasOlder && earliestAt > target.createdAt - CREATION_BEFORE_MS) {
    return { kind: 'load-older' }
  }

  // Every later add echoes the whole list, so only a call begun before the to-do existed made it;
  // one the user added by hand has none and falls through to find.
  const earliestById = addCalls.find((tool) => hasTargetId(tool, target) && tool.at <= target.createdAt + CREATION_AFTER_MS)
  if (earliestById) return { kind: 'found', tool: earliestById }

  const byInput = addCalls.filter((tool) => inputMatchesTarget(tool, target))
  const fallback = closestToCreatedAt(byInput, target.createdAt)
  if (fallback) return { kind: 'found', tool: fallback }

  return { kind: 'not-found' }
}
