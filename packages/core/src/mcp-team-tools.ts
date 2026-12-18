import { z } from 'zod'
import { AttachmentId, DelegationMode, MAX_TASK_IMAGES, SQUAD_CALL_TOOLS, squadCallState, type RpcConnection } from '@antumi/protocol'
import { mcpInputSchema } from './mcp-schema'

const schemas = {
  list: z.object({}),
  dispatch: z.object({ squadId: z.string().uuid(), instruction: z.string().trim().min(1).max(20000), ref: z.string().min(1).max(200), images: z.array(AttachmentId).max(MAX_TASK_IMAGES).optional() }),
  status: z.object({}),
  cancel: z.object({ callId: z.string().uuid() })
}
// On a core that takes the mode a caller names for the team; an older one would drop it.
const dispatchInMode = schemas.dispatch.extend({ permissionMode: DelegationMode.optional() })
const PICKED_MODE = '可传 permissionMode 让团队按它运行，不能比当前会话的模式宽；不传跟当前会话。'
const descriptions = {
  list: '查找当前会话可以调用的团队：准确的团队 id、成员分工、权限、额度和不可用原因。团队成员按需启动。',
  dispatch: '把独立开发工作交给指定团队，立即返回调用和任务记录。instruction 写目标、背景、文件范围和验收要求，团队看不到聊天历史；必要的图片传 images 附件 id。core 从当前会话干净的 Git 项目和提交创建独立任务 worktree，按已有授权直接开始，不提交或复制主目录的改动。ref 是唯一引用，重试沿用。',
  status: '查看团队调用和结果，不反复轮询。这里看到的结果不再自动投递。收到待验收成果后先重读最新版本，再按当前授权合并提交并重新验证；未提交改动不可覆盖。',
  cancel: '取消本会话的一项团队调用，通过现有任务流程停止团队；保留任务、分支和文件。继续或重试使用任务原有入口。'
}
// features: what the core serves; naming the team's mode needs caller-permission-mode.
export function teamToolsOverCore(withCore: <T>(action: (rpc: RpcConnection) => Promise<T>) => Promise<T>, id: string, features: readonly string[] = []) {
  const modes = features.includes('caller-permission-mode')
  return (['list', 'dispatch', 'status', 'cancel'] as const).map((kind) => ({
    spec: { name: SQUAD_CALL_TOOLS[kind], description: kind === 'dispatch' && modes ? `${descriptions.dispatch}${PICKED_MODE}` : descriptions[kind],
      inputSchema: mcpInputSchema(kind === 'dispatch' && modes ? dispatchInMode : schemas[kind]),
      annotations: { readOnlyHint: kind === 'list' || kind === 'status', destructiveHint: false, idempotentHint: true, openWorldHint: false } },
    run: async (raw: Record<string, unknown>) => {
      try {
        const result = await withCore(async (rpc) => {
          if (kind === 'list') return rpc.call('squadCalls.targets', { id })
          if (kind === 'status') {
            const calls = await rpc.call('squadCalls.list', { id, read: true })
            return calls.map((call) => ({ ...call, state: squadCallState(call) }))
          }
          if (kind === 'dispatch') return rpc.call('squadCalls.dispatch', { id, ...(modes ? dispatchInMode : schemas.dispatch).parse(raw) })
          return rpc.call('squadCalls.cancel', { id, ...schemas.cancel.parse(raw) })
        })
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: false }
      } catch (error) {
        return { content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true }
      }
    }
  }))
}
