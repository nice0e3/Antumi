import { z } from 'zod'
import { handedOutItems, WORK_LIST_TOOL, type AgentWork, type HandedOutItem, type RpcConnection } from '@antumi/protocol'
import { mcpInputSchema } from './mcp-schema'

// Ended ones beyond this many, newest first, are left out: the list is for what is on hand.
const ENDED_SHOWN = 10
const description = '查看这条会话派出去的活：委派（kind agent）、团队（team）和任务（task），以及每一项现在在等谁（waits）：owner 在等用户处理（确认操作或只有用户能答的问题，你答不了），caller 在等你回答（用 antumi_agent_reply），running 在进行，review 交回了、等用户验收，ended 已经结束。以智能体身份运行的会话还会返回它自己手上的工作（agentWork：交给它的任务、派给它的委派、例程最近的运行，以及它别的会话派出去、还没结束的活 handedOutElsewhere）。只读，不消耗结果的交回。用户问「现在手上有什么」时用它，不要靠记忆回答。'

// What the caller has on hand, read as the user sees it: nothing here marks a result as handed back.
export function workToolsOverCore(withCore: <T>(action: (rpc: RpcConnection) => Promise<T>) => Promise<T>, id: string) {
  return [{
    spec: { name: WORK_LIST_TOOL, description, inputSchema: mcpInputSchema(z.object({})),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
    run: async (_raw: Record<string, unknown>) => {
      try {
        const result = await withCore(async (rpc) => {
          const conversation = await rpc.call('conversations.get', { id })
          const calls = await rpc.call('agentCalls.list', { id })
          const teams = rpc.features.includes('squad-calls') ? await rpc.call('squadCalls.list', { id }) : []
          const tasks = rpc.features.includes('task-calls') ? await rpc.call('taskCalls.list', { id }) : []
          const items = handedOutItems({ calls, teams, tasks })
          const agentWork = conversation.profile && rpc.features.includes('agent-work')
            ? await rpc.call('agentProfiles.work', { id: conversation.profile.id }).catch(() => null) : null
          return { handedOut: onHand(items), ...(agentWork ? { agentWork: workSummary(agentWork, id) } : {}) }
        })
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: false }
      } catch (error) {
        return { content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true }
      }
    }
  }]
}

// Everything still open, and the latest that ended.
export function onHand(items: readonly HandedOutItem[]): HandedOutItem[] {
  const open = items.filter((item) => item.waits !== 'ended')
  return [...open, ...items.filter((item) => item.waits === 'ended').sort((a, b) => b.updatedAt - a.updatedAt).slice(0, ENDED_SHOWN)]
}

// A saved agent's work as its own conversation reads it: what each is, and where it stands. What
// this conversation handed out is listed apart already; what its others did is the page's too.
export function workSummary(work: AgentWork, id: string) {
  const elsewhere = (work.handedOut ?? []).filter((item) => item.parentId !== id)
  return {
    tasks: work.tasks.filter((task) => task.status !== 'done').map((task) => ({ id: task.id, title: task.title, status: task.status, awaitingInput: task.awaitingInput, via: task.via })),
    calls: work.calls.map((call) => ({ id: call.id, from: call.parentTitle, instruction: call.instruction, state: call.state })),
    runs: work.runs.map((run) => ({ title: run.title, status: run.status, outcome: run.outcome, at: new Date(run.at).toLocaleString('zh-CN', { hour12: false }) })),
    ...(elsewhere.length ? { handedOutElsewhere: elsewhere.map((item) => ({ kind: item.kind, id: item.id, name: item.name, title: item.title, waits: item.waits, from: item.parentTitle })) } : {})
  }
}
