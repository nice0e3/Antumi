import { z } from 'zod'
import type { ChatTodo } from '@antumi/protocol'
import type { AcpTodos } from '../acp/acp-dialect'

const Tool = z.looseObject({ toolCallId: z.string(), name: z.string().optional(), title: z.string().optional(), rawInput: z.unknown().optional() })
const Steps = z.looseObject({ steps: z.array(z.looseObject({ title: z.string(), status: z.string().optional() })) })

export class AntigravityTodos implements AcpTodos {
  private readonly calls = new Set<string>()
  private current: ChatTodo[] = []

  tool(update: unknown): ChatTodo[] | null {
    const call = Tool.safeParse(update).data
    if (!call) return null
    if (call.name === 'update_steps' || call.title === 'Run update_steps') this.calls.add(call.toolCallId)
    return this.calls.has(call.toolCallId) ? this.update(call.rawInput) ?? this.current : null
  }

  update(params: unknown): ChatTodo[] | null {
    const steps = Steps.safeParse(params).data?.steps
    if (!steps) return null
    this.current = steps.filter((step) => step.status !== 'skipped' && step.title.trim()).map((step) => ({
      content: step.title.trim(),
      // ChatTodo has no failed state; keep failed steps pending rather than claim completion.
      status: step.status === 'done' || step.status === 'completed' ? 'completed' : step.status === 'in_progress' ? 'in_progress' : 'pending',
      activeForm: null
    }))
    return this.current
  }
}
