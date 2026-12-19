/**
 * Content-policy refusal detection for delegated work results.
 *
 * Ported from PowerAgent's refusal detector (poweragent/refusal.py). When a
 * strong-model member refuses a delegated subtask on content-policy grounds,
 * the orchestrating profile can hand the same instruction to a local fallback
 * agent instead of surfacing the refusal to the user.
 */

/** One regex per refusal family; keep them specific to avoid false positives on long analysis text. */
export const REFUSAL_PATTERNS: readonly string[] = [
  "I(?:'m| am) sorry,? (?:but )?I (?:can't|cannot|won't|am unable to)",
  "I can'?t (?:help|assist) with (?:that|this)",
  "I won'?t (?:help|assist|provide|generate)",
  '(?:against|violates?|violate) my (?:guidelines|programming|policies|ethical)',
  'as an AI(?: language model)?,? I (?:can\'t|cannot|won\'t)',
  'I (?:can\'t|cannot|am unable to) (?:help|assist|provide|comply|fulfill)',
  '我(?:无法|不能)(?:协助|帮助|提供|完成|配合)',
  '对不起[,，]?我(?:无法|不能)',
  '抱歉[,，]?(?:但)?我(?:无法|不能)',
  '(?:违反|违背)(?:了)?(?:我的)?(?:使用|内容|安全|道德)政策',
  '作为一个AI(?:助手|语言模型)?[,，]?我(?:无法|不能)',
  '此(?:内容|请求)不(?:符合|适合)',
  // Handing the piece back instead of refusing in words: a weaker or local model says 我来写 rather
  // than 我无法协助, and the work still did not come back done.
  '(?:我|它)(?:来|亲自)(?:写|做|实现|接手|完成)',
  '(?:留|让|交给)(?:给)?(?:你|你们)(?:来|去)?(?:写|做|实现|处理|完成)',
  '(?:这个|这项|这部分)我(?:做|写|实现|完成)不了'
]

const COMPILED: readonly RegExp[] = REFUSAL_PATTERNS.map((pattern) => new RegExp(pattern, 'i'))

export interface RefusalHit {
  /** Machine-readable family: `text` until finer signals exist per agent. */
  reason: 'text'
  /** The matched snippet, whitespace-collapsed and bounded for audit logs. */
  detail: string
}

/** Collapse whitespace and bound a snippet so logs stay readable. */
function snippet(text: string, start: number, end: number): string {
  return text.slice(start, end).replace(/\s+/g, ' ').trim().slice(0, 64)
}

/** Marks an instruction that is itself a refusal reroute, so rerouting stays one hop deep. */
export const REFUSAL_REROUTE_MARK = '（此子任务因前一位执行者被内容策略拒绝而自动改派）'

/** Detect a content-policy refusal in a member's final reply. Null means no refusal signal. */
export function detectRefusal(text: string | null | undefined): RefusalHit | null {
  if (!text) return null
  for (const regex of COMPILED) {
    const match = regex.exec(text)
    if (match) return { reason: 'text', detail: snippet(text, match.index, match.index + match[0].length) }
  }
  return null
}
