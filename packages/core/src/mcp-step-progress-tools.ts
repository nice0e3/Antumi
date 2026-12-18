import { MAX_STEP_PROGRESS_ITEMS, STEP_PROGRESS_TOOL, StepProgressInput, type StepProgressItem } from '@antumi/protocol'

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError: boolean }
const result = (text: string, isError = false): ToolResult => ({ content: [{ type: 'text', text }], isError })

function summaryText(steps: readonly StepProgressItem[]): string {
  if (steps.length === 0) return '已清空当前步骤进度清单。'
  const completed = steps.filter((step) => step.status === 'completed').length
  const current = steps.find((step) => step.status === 'in_progress')
  const detail = current
    ? `；进行中：${current.activeForm ?? current.content}`
    : completed === steps.length
      ? '；全部步骤已完成'
      : ''
  return `已更新步骤进度清单（已完成 ${completed}/${steps.length}${detail}）。`
}

// Reports the agent's own step checklist for the current work; its stream driver renders the list
// in-place in the chat and dock from the tool call itself, separate from user_todo_*.
export function stepProgressTools() {
  return [{
    spec: {
      name: STEP_PROGRESS_TOOL,
      title: '更新当前步骤进度清单',
      description:
        '在会话里展示并原地更新你当前多步骤任务的进度，也固定在输入框上方。每次传完整的 steps（按执行顺序），替换上一版：' +
        '开始时传全部步骤、第一步标 in_progress；每推进一步再传一次；全部完成时都标 completed。一两步的简单任务不用。' +
        '它只展示你自己的进度，留给用户之后处理的事用 user_todo_add。',
      inputSchema: {
        type: 'object',
        properties: {
          steps: {
            type: 'array',
            maxItems: MAX_STEP_PROGRESS_ITEMS,
            description: '完整步骤列表，每次传全部；空数组清空',
            items: {
              type: 'object',
              properties: {
                content: { type: 'string', description: '步骤名称，如「运行单元测试」' },
                status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
                activeForm: { type: 'string', description: '可选，进行中时显示的短语，如「正在运行单元测试」' }
              },
              required: ['content', 'status'],
              additionalProperties: false
            }
          }
        },
        required: ['steps'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    run: async (raw: Record<string, unknown>): Promise<ToolResult> => {
      const parsed = StepProgressInput.safeParse(raw)
      if (!parsed.success) {
        return result(`参数不对：${parsed.error.issues.map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`).join('；')}`, true)
      }
      return result(summaryText(parsed.data.steps))
    }
  }]
}
