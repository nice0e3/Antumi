import type { ChatItem } from '@antumi/protocol'

type Turn = Extract<ChatItem, { kind: 'turn' }>

// A retried request is a fresh model call on the same provider session. It does not replay the
// original user message (which may be a very large team result); the agent only resumes the work
// it had started before the request went unanswered.
export const STREAM_IDLE_RETRY_PROMPT = [
  '上一次模型请求没有返回任何数据就超时了。',
  '请从中断处继续之前的工作，不要重复已经完成或已经验证过的操作；',
  '开始前先核对当前工作区、待办和已有结果，接着未完成的部分继续。'
].join('')

// Wait a little before the first continuation, then back off. Three attempts leave a failed turn
// visible again instead of retrying an unavailable gateway forever.
export const STREAM_IDLE_RETRY_DELAYS_MS = [5_000, 30_000, 120_000] as const
export const STREAM_IDLE_RETRY_LIMIT = STREAM_IDLE_RETRY_DELAYS_MS.length

export const STREAM_IDLE_TIMEOUT_PATTERN = /No data arrived for more than \d+ minutes/i
// Claude Code's own five-minute default is too short for a custom gateway with a long prompt.
// Antumi gives each request the documented maximum. The no-progress watchdog sits just past it:
// if Claude Code's own retry loop hides the timeout instead of ending the turn, Antumi tears down
// that request and performs a bounded continuation itself.
export const CLAUDE_STREAM_TIMEOUT_MS = 30 * 60_000
export const CLAUDE_STREAM_NO_PROGRESS_MS = 35 * 60_000

export function isStreamIdleTimeoutText(text: string | null | undefined): boolean {
  return typeof text === 'string' && STREAM_IDLE_TIMEOUT_PATTERN.test(text)
}

// Only a turn that produced nothing is safe to continue automatically. If the CLI had already
// streamed text or a tool may have acted, a retry could repeat work and is left to the user.
export function isRetryableEmptyStreamTimeout(turn: Pick<Turn, 'state' | 'error' | 'usage'>): boolean {
  if (turn.state !== 'failed' || !isStreamIdleTimeoutText(turn.error)) return false
  const usage = turn.usage
  return Boolean(usage && 'output' in usage && usage.output === 0)
}
