import { z } from 'zod'
import type { AcpDialect } from '../acp/acp-dialect'

const MCP_TOOL = /^mcp__(.+?)__(.+)$/
// Its plan review is a permission request of kind switch_mode whose input is the proposed plan.
const PlanReview = z.looseObject({ toolCall: z.looseObject({ kind: z.literal('switch_mode'), rawInput: z.looseObject({ proposed_plan: z.string() }) }) })
// When a Plan turn ends with no plan block (a plain question answered in Plan), its model asks to
// leave Plan with no plan to show: a request that names the mode it would go to.
const PlanExit = z.looseObject({ toolCall: z.looseObject({ kind: z.string().optional(), rawInput: z.looseObject({ target_mode: z.literal('default'), allowed_prompts: z.array(z.unknown()) }) }) })
// A command's approval wraps the command in its app-server's bookkeeping (thread, turn and item
// ids, the policy amendment it proposes); its result reports output and exit code in fields of its
// own, with nothing as content when the command printed nothing.
const CommandInput = z.looseObject({ command: z.string(), reason: z.string().nullish(), cwd: z.string().optional(), threadId: z.string() })
const CommandOutput = z.looseObject({ exit_code: z.number().int().nullish(), aggregated_output: z.string().nullish(), formatted_output: z.string().nullish(), stderr: z.string().nullish() })
const LastTokens = z.looseObject({
  _meta: z.looseObject({
    '_trae/tokenUsage': z.looseObject({
      last: z.looseObject({
        outputTokens: z.number().int().nonnegative(),
        thoughtTokens: z.number().int().nonnegative().nullish()
      })
    })
  })
})

// How TRAE CLI 0.218.0 words a turn stopped by the account's allowance (its binary's own messages):
// the quota ones, not a rate limit ("too many requests", which lifts in seconds) nor a billing one
// an administrator must change ("Pay-as-you-go billing is not enabled"), which no wait or other
// account of the user's would fix. It gives no reset time.
const QUOTA_STOPPED = /\busageLimitExceeded\b|exceeded your usage quota|model quota exceeded|daily model quota|^\s*quota exceeded\b|\busage quota\b.*\b(?:exceeded|used up|exhausted)/i
export function traeUsageLimit(message: string): { resetsAt: number | null } | null {
  return QUOTA_STOPPED.test(message) ? { resetsAt: null } : null
}
// A failed prompt may say no more than "Internal error", with the cause in its data: a detail, and
// the kind of error as trae_error_info (usageLimitExceeded when the account's quota is spent).
const PromptErrorData = z.looseObject({ trae_error_info: z.string().optional() })
// TRAE CLI 2.0's ACP (`traecli acp serve`, its app-server under ACP). Its modes are its sessions'
// permission modes; a question comes as a form (elicitation/create) and a plan as the review that
// ends a Plan turn, which approved puts the session back in Workspace Edit unannounced.
export const traeDialect: AcpDialect = {
  name: 'TRAE CLI',
  idPrefix: 'trae',
  inlineSkillHint: 'optional skill instructions',
  modes: { acceptEdits: 'default', plan: 'plan', auto: 'auto', bypass: 'bypass_permissions' },
  toolName: (_input, _name, title, toolCallId) => {
    const mcp = title?.match(MCP_TOOL)
    // Antumi knows an MCP tool as <server>.<tool>, as it does Codex's and Cursor's.
    if (mcp) return `${mcp[1]}.${mcp[2]}`
    // The question form and the plan review each close a call of their own: name them as Claude's are.
    if (title === 'Ask User Question') return 'AskUserQuestion'
    if (toolCallId?.startsWith('plan-implementation-')) return 'ExitPlanMode'
    return null
  },
  toolInput: (rawInput) => {
    const command = CommandInput.safeParse(rawInput).data
    return command ? { command: command.command, ...(command.reason ? { description: command.reason } : {}) } : rawInput
  },
  toolOutput: (rawOutput) => {
    const result = CommandOutput.safeParse(rawOutput).data
    if (!result || !('exit_code' in (rawOutput as object))) return undefined
    return { text: result.aggregated_output || result.formatted_output || result.stderr || '', exitCode: result.exit_code ?? null }
  },
  // Both are the plan's review in Antumi: approved, it runs in Workspace Edit; a plan-only stage
  // refuses to leave Plan, as it does any plan, so neither leaves a turn waiting unanswered.
  permissionPrompt: (request) => {
    const plan = PlanReview.safeParse(request).data?.toolCall.rawInput.proposed_plan
    if (plan) return { kind: 'plan', text: plan, runMode: 'acceptEdits' }
    return PlanExit.safeParse(request).success ? { kind: 'plan', text: '（没有写出计划，批准后切回工作区编辑继续）', runMode: 'acceptEdits' } : null
  },
  usageLimit: traeUsageLimit,
  promptError: (detail, { message, data }) => {
    const kind = PromptErrorData.safeParse(data).data?.trae_error_info
    const said = detail && detail !== message ? `${message}：${detail}` : message
    return kind && !said.includes(kind) ? `${said}（${kind}）` : said
  },
  lastRequestTokens: (result) => {
    const last = LastTokens.safeParse(result).data?._meta['_trae/tokenUsage'].last
    return last ? { outputTokens: last.outputTokens, thoughtTokens: last.thoughtTokens ?? null } : null
  },
  planApprovalSetsMode: true,
  formQuestions: true,
  startNote: (options) => options.extraDirs.length ? `此会话还包含以下项目，请按绝对路径访问；命令分别指定各项目的工作目录：\n${options.extraDirs.map((dir) => `- ${dir}`).join('\n')}` : null
}
