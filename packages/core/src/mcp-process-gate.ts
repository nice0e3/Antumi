import type { RpcConnection } from '@antumi/protocol'

// What every call answers when the server is not under its conversation's agent: an agent's own
// background service, started from one chat's shell with that chat's config, may carry on another
// chat's turn, and would otherwise act as the first (#65).
export const OUTSIDE_AGENT_REFUSAL = 'Antumi 工具不可用：这个回合不在 Antumi 为本会话启动、仍在运行的智能体进程里（比如智能体自己的后台服务接手了续跑），Antumi 无法确认它属于哪条会话，不会代它行事。请回到 Antumi 的会话里继续。'

// Asks core once whether this process runs under its conversation's agent, and from then on
// answers each call with the refusal, or null to let it through. The tools stay listed either way:
// an agent fixes its list when the server starts, and a call must say why it cannot be made. A core
// or daemon that cannot tell lets it through, as before the check; a question that fails is asked
// again at the next call.
export function processGate(ask: () => Promise<boolean | null>): () => Promise<string | null> {
  let answer: string | null | undefined
  return async () => {
    if (answer !== undefined) return answer
    try {
      answer = (await ask()) === false ? OUTSIDE_AGENT_REFUSAL : null
      if (answer) console.error('antumi mcp: not under its conversation\'s agent process; refusing its tools')
      return answer
    } catch (error) {
      console.error(`antumi mcp: could not check its agent process: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }
}

// The question as asked of a core, which says nothing when it predates it.
export async function askOwnsProcess(rpc: RpcConnection, conversationId: string, pid: number): Promise<boolean | null> {
  if (!rpc.features.includes('agent-process-check')) return null
  return (await rpc.call('conversations.ownsProcess', { id: conversationId, pid })).owns
}
