import { z } from 'zod'
import type { AcpDialect } from '../acp/acp-dialect'

const MCP_TOOL = /^mcp__(.+?)__(.+)$/
// Its plan review is the ExitPlanMode call's permission request; the plan is the file it wrote.
// A subagent runs inside the session: its words and calls name the Agent call it runs for.
const SubagentStep = z.looseObject({ _meta: z.looseObject({ 'codebuddy.ai/parentToolCallId': z.string() }) })
const PlanReview = z.looseObject({ toolCall: z.looseObject({ _meta: z.looseObject({ 'codebuddy.ai/toolName': z.literal('ExitPlanMode'), 'codebuddy.ai/planFilePath': z.string().optional() }) }) })
const EffortMeta = z.looseObject({ effortOptions: z.array(z.unknown()) })
const EffortOption = z.looseObject({ value: z.string().min(1) })

// Each model's reasoning levels arrive in models.availableModels[]._meta.effortOptions, whereas
// configOptions.thought_level only covers the active model.
export function codebuddyModelMeta(meta: unknown): { costRate: string | null; contextWindow: number | null; efforts?: string[] } {
  const raw = EffortMeta.safeParse(meta).data?.effortOptions
  if (!raw) return { costRate: null, contextWindow: null }
  const values = [...new Set(raw.flatMap((entry) => {
    const parsed = EffortOption.safeParse(entry)
    return parsed.success ? [parsed.data.value] : []
  }))]
  return { costRate: null, contextWindow: null, ...(values.length || raw.length === 0 ? { efforts: values } : {}) }
}

// CodeBuddy Code's ACP (`codebuddy --acp`): Claude Code's modes and tools under its own ACP
// server. A call's first update is titled with the bare tool name, a later one with what it does.
export const codebuddyDialect: AcpDialect = {
  name: 'CodeBuddy',
  idPrefix: 'codebuddy',
  modes: { ask: 'default', acceptEdits: 'acceptEdits', plan: 'plan', auto: 'auto', dontAsk: 'dontAsk', bypass: 'bypassPermissions', fullAccess: 'fullAccess' },
  modelMeta: codebuddyModelMeta,
  toolName: (_input, _name, title) => {
    const mcp = title?.match(MCP_TOOL)
    // Antumi knows an MCP tool as <server>.<tool>, as it does Codex's and Cursor's.
    if (mcp) return `${mcp[1]}.${mcp[2]}`
    if (title === 'Agent') return 'Task'
    if (title === 'ExitPlanMode') return title
    return null
  },
  permissionPrompt: (request) => {
    const path = PlanReview.safeParse(request).data?.toolCall._meta['codebuddy.ai/planFilePath']
    return path ? { kind: 'plan', path, runMode: 'ask' } : null
  },
  subagentOf: (update) => SubagentStep.safeParse(update).data?._meta['codebuddy.ai/parentToolCallId'] ?? null,
  planApprovalSetsMode: true,
  // Its ACP extension cuts the session at the edited message's parent; the edit then goes as a prompt.
  rewind: {
    method: '_codebuddy.ai/session/rollback',
    params: (sessionId, userMessageId, files) => ({ sessionId, targetMessageId: userMessageId, files, reason: 'resend_edit' }),
    outcome: (answer) => {
      const rolled = z.looseObject({ applied: z.boolean(), error: z.string().optional() }).safeParse(answer).data
      return rolled?.applied ? null : rolled?.error ?? 'CodeBuddy 没有回退会话'
    }
  },
  // session/steer buffers the message and the turn takes it before its next model request.
  steer: {
    method: 'session/steer',
    key: 'contentBlocks',
    outcome: (answer) => {
      const steered = z.looseObject({ steered: z.boolean(), reason: z.string().optional() }).safeParse(answer).data
      if (steered?.steered) return null
      // idle: no turn running; stale: a later one than the message was meant for.
      return steered?.reason === 'idle' || steered?.reason === 'stale' ? '这一轮刚好结束了' : 'CodeBuddy 没有接收这条消息'
    }
  },
  // Its ACP transport (the SDK's 1.7.0) caps a line at 32 MiB and then reads nothing more.
  maxLineBytes: 32 * 1024 * 1024
}
