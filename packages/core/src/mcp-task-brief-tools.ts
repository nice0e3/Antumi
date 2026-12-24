import { z } from 'zod'
import { BriefCheckInput, BriefItemDraft, MAX_BRIEF_ITEMS, TASK_BRIEF_TOOLS, type RpcConnection } from '@antumi/protocol'
import { mcpInputSchema } from './mcp-schema'
import { briefSnapshotText } from './prompt-brief'

const KINDS = ['status', 'plan', 'check'] as const
type Kind = (typeof KINDS)[number]

const schemas = {
  status: z.object({}),
  plan: z.object({ items: z.array(BriefItemDraft).min(1).max(MAX_BRIEF_ITEMS) }),
  check: BriefCheckInput
}

const descriptions: Record<Kind, string> = {
  status:
    '查看当前任务说明书的已保存进度：每个小任务的 id、优先级、是否完成、备注和进度记录。' +
    '开始任务或中断后回来时先用它（或读取任务说明书文件），从第一个未勾选的小任务继续，不要重复已完成的工作。只读。',
  plan:
    '按优先级量化拆分任务执行清单，并保存到任务说明书：items 每项 { title, priority, verify? }。' +
    'priority 用 P0（必须完成/阻塞项）、P1（重要项）、P2（可选优化）；每项写成可独立验收的小任务（一次改动或一次验证），不要写大阶段；verify 写清验收标准。' +
    '标题匹配的项会保留已有勾选和备注，然后重写任务说明书文件。任务详情或计划太粗、清单为空时，开始执行前先用它拆分；之后每完成一项用 task_brief_check 打勾。',
  check:
    '每完成执行清单里的一个小任务就调用它打勾并保存进度：item 是清单里的编号（如 P0-1），默认 done=true；' +
    'note 写清改动或验证结果（会记入进度记录）。只给 note 不给 item 可以记录一次整体进度或阻塞；done=false 可改回未完成。' +
    '更新后任务说明书文件同步保存，下次开始或继续时可以接着做。'
}

const titles: Record<Kind, string> = {
  status: '查看任务书进度',
  plan: '拆分任务书清单',
  check: '勾选任务书小任务'
}

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError: boolean }
const result = (text: string, isError = false): ToolResult => ({ content: [{ type: 'text', text }], isError })

// The task brief tools: read and update the checklist stored beside the task's brief file in core.
// The server only offers them when the core serves task-briefs and the conversation has a brief.
export function taskBriefToolsOverCore(withCore: <T>(action: (rpc: RpcConnection) => Promise<T>) => Promise<T>, conversationId: string) {
  const run = async (kind: Kind, raw: Record<string, unknown>): Promise<ToolResult> => {
    const parsed = schemas[kind].safeParse(raw)
    if (!parsed.success) {
      return result(`参数不对：${parsed.error.issues.map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`).join('；')}`, true)
    }
    try {
      const snapshot = await withCore(async (rpc) => {
        if (kind === 'status') return rpc.call('taskBriefs.get', { id: conversationId })
        if (kind === 'plan') {
          const { items } = parsed.data as z.infer<typeof schemas.plan>
          return rpc.call('taskBriefs.plan', { id: conversationId, items })
        }
        const input = parsed.data as z.infer<typeof schemas.check>
        return rpc.call('taskBriefs.check', { id: conversationId, ...input })
      })
      const prefix = kind === 'plan'
        ? `已更新执行清单（${snapshot.progress.items.length} 项）。\n\n`
        : kind === 'check' ? '已保存进度。\n\n' : ''
      return result(`${prefix}${briefSnapshotText(snapshot)}`)
    } catch (error) {
      return result(`没能完成：${error instanceof Error ? error.message : String(error)}`, true)
    }
  }
  return KINDS.map((kind) => ({
    spec: {
      name: TASK_BRIEF_TOOLS[kind],
      title: titles[kind],
      description: descriptions[kind],
      inputSchema: mcpInputSchema(schemas[kind]),
      annotations: { readOnlyHint: kind === 'status', destructiveHint: false, idempotentHint: kind !== 'plan', openWorldHint: false }
    },
    run: (raw: Record<string, unknown>) => run(kind, raw)
  }))
}
