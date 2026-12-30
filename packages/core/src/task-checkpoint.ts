/** Durable task checkpoints and context guards.
 *
 * Chat history is the model's working memory, not the task's source of truth. This module turns
 * the latest settled work into a small task-scoped note that a fresh provider session can read.
 */
import type { ConversationMessage, Task, TaskCheckpoint } from '@antumi/protocol'

export type CheckpointMessage = Pick<ConversationMessage, 'role' | 'text' | 'complete' | 'createdAt'>
export type CheckpointTurn = { state?: string | undefined; error?: string | null | undefined }

export const CONTEXT_COMPACT_RATIO = 0.7
export const CONTEXT_HARD_RATIO = 0.85
export const MAX_CHECKPOINT_SUMMARY = 12_000
const MAX_STEP_LENGTH = 1000
const MAX_NEXT_STEPS = 12

export function clipText(text: string, max: number): string {
  const clean = text.trim()
  return clean.length <= max ? clean : `${clean.slice(0, Math.max(0, max - 1))}…`
}

const OVERFLOW_PATTERNS: readonly RegExp[] = [
  /prompt is too long/i,
  /prompt too long/i,
  /context[_ -]?length[_ -]?exceeded/i,
  /context (?:window|length)[^.\n]{0,40}(?:exceed|too long|overflow)/i,
  /(?:maximum|max) context (?:length|window|tokens?)[^.\n]{0,40}(?:exceed|too|limit)/i,
  /exceeds? (?:the )?(?:model'?s? )?(?:maximum|max|allowed) context/i,
  /input (?:is )?too long/i,
  /too many (?:input )?tokens/i,
  /max_tokens[^.\n]{0,40}(?:exceed|too large)/i,
  /上下文(?:窗口|长度)?[^。\n]{0,30}(?:超出|超限|过长|太长)/,
  /提示词[^。\n]{0,30}(?:过长|太长|超出)/,
  /输入[^。\n]{0,30}(?:过长|太长|超出上限)/
]

/** Whether an agent/provider failure is a context-window overflow rather than a transient error. */
export function isContextOverflowText(text: string | null | undefined): boolean {
  if (!text) return false
  return OVERFLOW_PATTERNS.some((pattern) => pattern.test(text))
}

/** Ratio-based context guard: below compact is healthy, compact is due, hard should stop adding work. */
export function contextGuard(used: number | null | undefined, window: number | null | undefined):
  'healthy' | 'compact' | 'hard' | 'unknown' {
  if (used == null || window == null || !Number.isFinite(used) || !Number.isFinite(window) || window <= 0) return 'unknown'
  const ratio = Math.max(0, used) / window
  if (ratio >= CONTEXT_HARD_RATIO) return 'hard'
  if (ratio >= CONTEXT_COMPACT_RATIO) return 'compact'
  return 'healthy'
}

/**
 * Build the automatic checkpoint from persisted chat messages. It is deterministic and bounded;
 * an agent's last completed reply is the most useful short progress statement we already have.
 */
export function buildTaskCheckpoint(
  task: Pick<Task, 'title' | 'details' | 'plan'> & { checkpoint?: TaskCheckpoint | null },
  messages: readonly CheckpointMessage[],
  turns: readonly CheckpointTurn[] = [],
  now: number = Date.now()
): TaskCheckpoint {
  const complete = messages.filter((message) => message.complete && message.text.trim() !== '')
  const lastUser = complete.findLast((message) => message.role === 'user')
  const lastAssistant = complete.findLast((message) => message.role === 'assistant')
  const lastTurn = turns.at(-1)
  const parts = [`任务目标：${clipText(task.title, 500)}`]
  if (task.details.trim()) parts.push(`任务说明：${clipText(task.details, 2000)}`)
  if (task.plan?.markdown.trim()) parts.push(`已确认计划：${clipText(task.plan.markdown, 3000)}`)
  if (lastUser?.text.trim()) parts.push(`最近用户要求：${clipText(lastUser.text, 1200)}`)
  if (lastAssistant?.text.trim()) parts.push(`最近进展：${clipText(lastAssistant.text, 5000)}`)
  if (lastTurn?.state === 'failed' && lastTurn.error?.trim()) {
    parts.push(`上次回合失败：${clipText(lastTurn.error, 800)}`)
  }
  const summary = clipText(parts.join('\n\n'), MAX_CHECKPOINT_SUMMARY)
  return {
    summary: summary || `任务目标：${clipText(task.title, 500)}`,
    nextSteps: (task.checkpoint?.nextSteps ?? []).slice(0, MAX_NEXT_STEPS),
    updatedAt: now
  }
}

/** A compact continuation brief prepended to a fresh session. */
export function checkpointContinuationPrompt(checkpoint: TaskCheckpoint, task?: Pick<Task, 'title'>): string {
  const steps = checkpoint.nextSteps.length
    ? `\n待办/下一步：\n${checkpoint.nextSteps.map((step) => `- ${step}`).join('\n')}`
    : ''
  return [
    `继续任务${task ? `：${task.title}` : ''}。`,
    '上一个会话因上下文超限、模型长时间无响应或中断而结束；以下检查点是任务进度的唯一依据。',
    '开始前先核对当前工作区和 git 状态；不要重复已完成的工作，接着未完成的部分继续。',
    `<task-checkpoint>\n${checkpoint.summary}${steps}\n</task-checkpoint>`
  ].join('\n\n')
}

export function normalizeCheckpointInput(input: { summary: string; nextSteps?: readonly string[] }, now = Date.now()): TaskCheckpoint {
  const steps = (input.nextSteps ?? [])
    .map((step) => clipText(step, MAX_STEP_LENGTH))
    .filter((step) => step !== '')
    .slice(0, MAX_NEXT_STEPS)
  return {
    summary: clipText(input.summary, MAX_CHECKPOINT_SUMMARY),
    nextSteps: steps,
    updatedAt: now
  }
}
