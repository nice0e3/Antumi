import { z } from 'zod'
import { promptPatternProblem, PROMPT_PATTERN_MAX_LENGTH } from './plugin-prompt-match'

// A plugin adding a short piece of context to a message the user sends (docs/PLUGIN-SYSTEM-PLAN.md,
// 发送前补充上下文): asked only when the message matches, and only in a conversation the plugin
// could send into. It reads the message and adds to what the agent reads, so the manifest must ask
// for conversations:content and conversations:send.
export const PROMPT_CONTEXT_SCOPES = ['conversations:content', 'conversations:send'] as const
export const PluginPromptContextMatch = z.object({
  // Case-insensitive substrings.
  keywords: z.array(z.string().min(2).max(40)).min(1).max(16).optional(),
  // A regular expression in the subset plugin-prompt-match.ts runs, case-sensitive.
  pattern: z.string().min(1).max(PROMPT_PATTERN_MAX_LENGTH).optional()
}).superRefine((match, context) => {
  if (!match.keywords && match.pattern === undefined) context.addIssue({ code: 'custom', message: 'A match needs keywords or a pattern' })
  const problem = match.pattern === undefined ? null : promptPatternProblem(match.pattern)
  if (problem) context.addIssue({ code: 'custom', path: ['pattern'], message: `The pattern is refused: ${problem}` })
})
export const PluginPromptContextDeclaration = z.object({
  label: z.string().min(1).max(64),
  translations: z.object({ en: z.object({ label: z.string().min(1).max(64).optional() }) }).optional(),
  match: PluginPromptContextMatch
})
export type PluginPromptContextDeclaration = z.infer<typeof PluginPromptContextDeclaration>

export const PROMPT_CONTEXT_TEXT_LIMIT = 4000
// How much of the message the plugin is sent, as much as it reads of a user's item through the host.
export const PROMPT_CONTEXT_MESSAGE_LIMIT = 16_000
// What the plugin adds; null (or an empty text) adds nothing.
export const PluginPromptContextAnswer = z.object({ title: z.string().min(1).max(120).optional(), text: z.string().max(PROMPT_CONTEXT_TEXT_LIMIT) }).nullable()
export type PluginPromptContextAnswer = z.infer<typeof PluginPromptContextAnswer>
