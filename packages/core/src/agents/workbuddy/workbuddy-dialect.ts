import { z } from 'zod'
import type { UsageLimitHit } from '../../chat-items'
import type { AcpDialect } from '../acp/acp-dialect'
import { codebuddyDialect, codebuddyModelMeta } from '../codebuddy/codebuddy-dialect'

const WorkbuddyModelMeta = z.looseObject({ credits: z.unknown().optional(), maxInputTokens: z.unknown().optional() })
// A failed prompt's data carries the service's own code for the error (data.code, 14018 for an account out of credits).
const PromptErrorData = z.looseObject({ code: z.union([z.number(), z.string()]).optional() })

// What the CLI states for a model's cost, "x0.29 credits": the multiplier of the credits a turn costs, which is what a
// user compares models by. Null for any other words.
export function creditRate(words: unknown): string | null {
  return typeof words === 'string' ? /^\s*(x\d+(?:\.\d+)?)\s*credits?\s*$/i.exec(words)?.[1]?.toLowerCase() ?? null : null
}

// The CLI's words for a stop on quota, as its own classifier lists them (2.176.0): its heading ("Quota exceeded: …") for spent credits
// and for a rate limit alike. Said with 频率限制 or "rate limit", a rate limit.
const QUOTA_STOP = new RegExp([
  String.raw`exceeded your current quota`, String.raw`\binsufficient_quota\b`, String.raw`credit balance is too low`, String.raw`\bbilling_hard_limit_reached\b`,
  String.raw`\bquota (?:exhausted|exceeded)\b`, String.raw`\b(?:no available|insufficient) credits?\b`, String.raw`\bcredits? exhausted\b`,
  '额度已?用尽', '额度已用完', '额度不足', '积分已?用[尽完]'
].join('|'), 'i')
// An account with no credits left, only as WorkBuddy itself says it: "Credits exhausted", 额度已用尽, or its code for it, 14018
// (UsageLimitUserExhausted), which promptError puts in the turn's error (or a reply's own JSON carries). Not "Quota exceeded" alone:
// the CLI (2.176, 2.189) puts that before rate limits and overloads too, which lift in seconds. Nor insufficient_quota or 额度不足,
// which can be a model upstream's own quota rather than the account's credits. The code is matched as a whole value, as the CLI's
// integer codes are: 140185 and "14018abc" are not it. It gives no reset time.
const OUT_OF_CREDITS = /\bcredits? exhausted\b|额度已?用尽|错误码 14018(?![\w.])|["']code["']\s*:\s*(?:14018|"14018"|'14018')(?![\w.])/i
export function workbuddyUsageLimit(message: string): Omit<UsageLimitHit, 'message'> | null {
  // The CLI uses the same "Quota exceeded" heading for limits with a reset time and for spent credits.
  if (/频率限制|rate[ -]limit/i.test(message) && QUOTA_STOP.test(message)) {
    const reset = /(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})\s+UTC([+-])(\d{1,2})(?::([0-5]\d))?(?![\d:])/i.exec(message)
    const timestamp = reset ? Date.parse(`${reset[1]}T${reset[2]}${reset[3]}${reset[4]!.padStart(2, '0')}:${reset[5] ?? '00'}`) : NaN
    return { rateLimited: true, resetsAt: Number.isFinite(timestamp) ? timestamp : null }
  }
  return OUT_OF_CREDITS.test(message) ? { resetsAt: null } : null
}

// A failed prompt's words, with the service's code for the error where its data names one (the CLI's business codes are 1000 and up).
export function workbuddyPromptError(detail: string | null, error: { message: string; data?: unknown }): string {
  const said = detail && detail !== error.message ? `${error.message}：${detail}` : error.message
  const code = Number(PromptErrorData.safeParse(error.data).data?.code)
  return Number.isSafeInteger(code) && code >= 1000 && !said.includes(`错误码 ${code}`) ? `${said}（错误码 ${code}）` : said
}

// WorkBuddy runs on the published CodeBuddy Code CLI (`codebuddy --acp`): its modes, tools, plan review, subagents,
// steering and rewind are CodeBuddy's, so it is that dialect, with the credits of its own site read from each model.
export const workbuddyDialect: AcpDialect = {
  ...codebuddyDialect,
  name: 'WorkBuddy',
  idPrefix: 'workbuddy',
  usageLimit: workbuddyUsageLimit,
  promptError: workbuddyPromptError,
  // A model's credit multiplier, window and reasoning levels are in its _meta, not where the standard puts them.
  modelMeta: (meta) => {
    const fields = WorkbuddyModelMeta.safeParse(meta).data
    const contextWindow = typeof fields?.maxInputTokens === 'number' && Number.isInteger(fields.maxInputTokens) ? fields.maxInputTokens : null
    return { ...codebuddyModelMeta(meta), costRate: creditRate(fields?.credits), contextWindow }
  }
}
