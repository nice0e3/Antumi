import { AGENT_CALL_TOOLS, SQUAD_CALL_TOOLS, TASK_CALL_TOOLS, type SquadCall, type AgentCall, type ChatItem, type TaskCall } from '@antumi/protocol'
import type { ChatBlock } from './chat-state'
import { agentResultCallIds } from './delegation-delivery'

function itemsOf(block: ChatBlock): readonly ChatItem[] {
  if (block.kind === 'entry') return block.entry.kind === 'item' ? [block.entry.item] : []
  if (block.kind === 'fold') return block.blocks.flatMap(itemsOf)
  if ('tools' in block) return block.tools
  return []
}

// How a tool call is the call's dispatch: by the id its output names, or by the ref it passed alone.
function dispatched(item: ChatItem, call: { id: string; ref: string | null }, tool: string): 'id' | 'ref' | null {
  if (item.kind !== 'tool' || !item.name.endsWith(tool)) return null
  if (item.output?.includes(call.id)) return 'id'
  if (!call.ref || !item.input) return null
  try {
    const input: unknown = JSON.parse(item.input)
    return typeof input === 'object' && input !== null && 'ref' in input && input.ref === call.ref ? 'ref' : null
  } catch { return null }
}

// Where the call was dispatched: the tool call naming its id, else the latest one passing its ref
// that did not fail, as an attempt refused before may have passed the same ref.
function dispatchIndex(items: readonly (readonly ChatItem[])[], call: { id: string; ref: string | null }, tool: string): number {
  const byId = items.findIndex((group) => group.some((item) => dispatched(item, call, tool) === 'id'))
  if (byId !== -1) return byId
  const byRef = (group: readonly ChatItem[], settled: boolean) => group.some((item) => dispatched(item, call, tool) === 'ref' && (!settled || (item.kind === 'tool' && item.status !== 'failed' && item.status !== 'denied')))
  const ok = items.findLastIndex((group) => byRef(group, true))
  return ok !== -1 ? ok : items.findLastIndex((group) => byRef(group, false))
}

// Place each call's card beside its dispatch, outside folded steps, and those dispatched at the same
// place together, as one fan-out. A partial history may only contain the returned result; keep that
// card beside the return until its older dispatch is loaded.
function placeDelegations<T extends { id: string; ref: string | null; createdAt: number }>(blocks: readonly ChatBlock[], calls: readonly T[], hasOlder: boolean, tool: string, blockFor: (calls: T[]) => ChatBlock): ChatBlock[] {
  const items = blocks.map(itemsOf)
  const earliest = Math.min(...items.flatMap((group) => group.map((item) => item.at)))
  const slots = new Map<number, T[]>()
  for (const call of [...calls].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))) {
    let anchor = dispatchIndex(items, call, tool)
    if (anchor === -1) {
      const delivery = items.findIndex((group) => group.some((item) => agentResultCallIds(item).includes(call.id)))
      if (hasOlder && call.createdAt < earliest) {
        if (delivery === -1) continue
        anchor = delivery - 1
      } else {
        let latest = -Infinity
        items.forEach((group, index) => {
          const at = Math.min(...group.map((item) => item.at))
          if (at <= call.createdAt && at >= latest) { anchor = index; latest = at }
        })
        if (delivery !== -1) anchor = Math.min(anchor, delivery - 1)
      }
    }
    slots.set(anchor, [...(slots.get(anchor) ?? []), call])
  }
  const cards = (index: number): ChatBlock[] => {
    const calls = slots.get(index)
    return calls?.length ? [blockFor(calls)] : []
  }
  return [...cards(-1), ...blocks.flatMap((block, index) => [block, ...cards(index)])]
}

export function withDelegations(blocks: readonly ChatBlock[], calls: readonly AgentCall[], hasOlder: boolean): ChatBlock[] {
  return placeDelegations(blocks, calls, hasOlder, AGENT_CALL_TOOLS.dispatch, (calls) => ({ kind: 'delegation', key: `delegation:${calls[0]!.id}`, calls }))
}
export function withTaskDelegations(blocks: readonly ChatBlock[], calls: readonly TaskCall[], hasOlder: boolean): ChatBlock[] {
  return placeDelegations(blocks, calls, hasOlder, TASK_CALL_TOOLS.dispatch, (calls) => ({ kind: 'taskDelegation', key: `task:${calls[0]!.id}`, calls }))
}
export function withTeamDelegations(blocks: readonly ChatBlock[], calls: readonly SquadCall[], hasOlder: boolean): ChatBlock[] {
  return placeDelegations(blocks, calls, hasOlder, SQUAD_CALL_TOOLS.dispatch, (calls) => ({ kind: 'teamDelegation', key: `team:${calls[0]!.id}`, calls }))
}
