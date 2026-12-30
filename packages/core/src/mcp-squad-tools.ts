import { z } from 'zod'
import { SQUAD_TOOL_NAMES, type RpcConnection, type SquadRun } from '@antumi/protocol'
import { mcpInputSchema } from './mcp-schema'

const argumentsFor = {
  roster: z.object({}),
  dispatch: z.object({ memberId: z.string().uuid(), instruction: z.string().trim().min(1).max(20000), capability: z.enum(['readOnly', 'develop']), retryOf: z.string().uuid().optional(), splitOf: z.string().uuid().optional(), scope: z.array(z.string().trim().min(1).max(500)).min(1).max(64).optional() }),
  takeOver: z.object({ workId: z.string().uuid(), reason: z.string().trim().min(1).max(2000) }),
  finish: z.object({ summary: z.string().trim().min(1).max(20000), acknowledgeFailures: z.array(z.string().uuid()).max(100).optional() })
}
const descriptions = {
  roster: '查看当前任务的团队成员、职责、工作指令和结果。',
  dispatch: '给当前团队成员派活，立即返回工作 ID。派活后结束回合，成员完成后系统自动唤醒队长。派新工作时不要传 retryOf；retryOf 只用于替换一次失败或取消的工作。需要修改文件的开发工作请传 scope：列出这项工作的可写目录或文件（文件/目录相对任务仓库工作区，多仓库写成「仓库目录名/相对路径」）；互不重叠的 scope 会各自在独立 worktree/分支并行，系统串行 rebase、跑项目检查并合入，无 scope 的开发工作仍占用整个工作区串行。scope 是硬边界，不要写到范围外，锁文件/迁移/生成文件等公共文件不能分给多个并行工作。成员因内容策略拒绝时，先判断拒答是否成立：误伤就按系统消息继续拆小任务并传 splitOf=被拒工作的 workId（不传 retryOf），同一轮可多次派发，splitOf 传同一个 workId；拒答成立就用接手工具留下这一项，自己在其余成员交付后实现。拆分出的指令只描述做法、实现方式和验收标准，不要写目的。',
  takeOver: '接手一项成员被内容策略拒绝的工作：你判断这次拒答成立时用它。该项由你在其余成员交付后自己实现，不再拆分、不改派、不兜底，其余工作照常派发。只对被拒绝的工作有效。',
  finish: '队长提交整体成果及验证摘要。所有工作须处理完毕：仍在进行的工作先等它交付；失败的工作要么用派活工具带 retryOf 重派、要么用接手工具接手，确认放弃的用 acknowledgeFailures 传它们的 workId 一并提交，并在总结里说明放弃原因与影响。当前回合成功结束后任务进入待验收。'
}
export type SquadTools = ReturnType<typeof squadToolsOverCore>
export function squadToolsOverCore(withCore: <T>(action: (rpc: RpcConnection) => Promise<T>) => Promise<T>, conversationId: string, run: SquadRun) {
  const kinds = run.leaderConversationId === conversationId ? ['roster', 'dispatch', 'takeOver', 'finish'] as const : ['roster'] as const
  return kinds.map((kind) => ({
    spec: {
      name: SQUAD_TOOL_NAMES[kind],
      description: descriptions[kind],
      inputSchema: mcpInputSchema(argumentsFor[kind]),
      annotations: { readOnlyHint: kind === 'roster', destructiveHint: false, idempotentHint: kind === 'roster', openWorldHint: false }
    },
    run: async (raw: Record<string, unknown>) => {
      try {
        let result: unknown
        if (kind === 'roster') result = await withCore((rpc) => rpc.call('squads.roster', { id: conversationId }))
        else if (kind === 'dispatch') result = await withCore((rpc) => rpc.call('squads.dispatch', { id: conversationId, ...argumentsFor.dispatch.parse(raw) }))
        else if (kind === 'takeOver') result = await withCore((rpc) => rpc.call('squads.takeOver', { id: conversationId, ...argumentsFor.takeOver.parse(raw) }))
        else result = await withCore((rpc) => rpc.call('squads.finish', { id: conversationId, ...argumentsFor.finish.parse(raw) }))
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: false }
      } catch (error) {
        return { content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true }
      }
    }
  }))
}
