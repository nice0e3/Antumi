import { z } from 'zod'
import { AgentKind } from './agent'
import { ModelProviderId } from './model-provider-id'
import { UiLocale } from './localization'

export const DANMAKU_TONES = ['roast', 'encourage', 'custom'] as const
export const DanmakuTone = z.enum(DANMAKU_TONES)
export type DanmakuTone = z.infer<typeof DanmakuTone>

export const DANMAKU_SCROLL_VARIANTS = ['chatter', 'progress', 'highlight', 'spotlight'] as const
export const DanmakuScrollVariant = z.enum(DANMAKU_SCROLL_VARIANTS)
export type DanmakuScrollVariant = z.infer<typeof DanmakuScrollVariant>

export const DANMAKU_VARIANTS = [...DANMAKU_SCROLL_VARIANTS, 'milestone', 'alert'] as const
export const DanmakuVariant = z.enum(DANMAKU_VARIANTS)
export type DanmakuVariant = z.infer<typeof DanmakuVariant>

export const DANMAKU_MODES = ['conversation', 'task', 'delegation', 'squad', 'discussion'] as const
export const DanmakuMode = z.enum(DANMAKU_MODES)
export type DanmakuMode = z.infer<typeof DanmakuMode>

export const DANMAKU_EVENT_KINDS = ['started', 'progress', 'completed', 'awaiting', 'failed', 'round', 'nudge'] as const
export const DanmakuEventKind = z.enum(DANMAKU_EVENT_KINDS)
export type DanmakuEventKind = z.infer<typeof DanmakuEventKind>

export const MAX_DANMAKU_CUSTOM_PROMPT = 500
export const MAX_DANMAKU_SNAPSHOTS = 4
export const MAX_DANMAKU_BATCH = 8
// A tone's saved lines, oldest dropped first: as many as playing them back ever reaches.
export const MAX_DANMAKU_CORPUS_LINES = 400

export const MIN_DANMAKU_HOURLY_REQUESTS = 5
export const MAX_DANMAKU_HOURLY_REQUESTS = 60
export const DEFAULT_DANMAKU_HOURLY_REQUESTS = 20

// What a line leaves open, as {title}: the work it is played over fills it in. A written line names
// no task or step of its own, so one saved today still fits the work it is played over tomorrow.
export const DANMAKU_PLACEHOLDERS = ['title', 'actor', 'step', 'done', 'min', 'extra'] as const
export type DanmakuPlaceholder = (typeof DANMAKU_PLACEHOLDERS)[number]

const BRACED = /\{([^{}]*)\}/g
const isPlaceholder = (name: string): name is DanmakuPlaceholder => DANMAKU_PLACEHOLDERS.some((each) => each === name)

// Whether every {…} in a line is a placeholder: anything else would be shown as it is.
export function danmakuTemplateOk(text: string): boolean {
  return [...text.matchAll(BRACED)].every((match) => isPlaceholder(match[1] ?? ''))
}

export function fillDanmakuTemplate(template: string, values: Readonly<Record<DanmakuPlaceholder, string>>): string {
  return template.replace(BRACED, (whole, name: string) => (isPlaceholder(name) ? values[name] : whole))
}

// Names the persona a custom line was written for, so lines for another are not played as this
// one's. Not a secret: FNV-1a, which a browser and core both compute alike.
export function danmakuPersonaKey(prompt: string): string {
  const text = prompt.trim().replace(/\s+/g, ' ')
  if (!text) return ''
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}
export const DanmakuPersonaKey = z.string().regex(/^[0-9a-f]{8}$/)

// Compact activity summary sent to the small model: no code diffs or full transcript ever leaves.
export const DanmakuSnapshot = z.object({
  mode: DanmakuMode,
  title: z.string().trim().min(1).max(80),
  agent: AgentKind.optional(),
  actor: z.string().trim().max(60).optional(),
  recentDone: z.array(z.string().trim().min(1).max(80)).max(2).default([]),
  currentAction: z.string().trim().max(100).optional(),
  elapsedSec: z.number().int().nonnegative().max(86_400).default(0),
  eventKind: DanmakuEventKind,
  extra: z.string().trim().max(80).optional()
})
export type DanmakuSnapshot = z.infer<typeof DanmakuSnapshot>

export const DanmakuGenerateParams = z.object({
  tone: DanmakuTone,
  customPrompt: z.string().trim().max(MAX_DANMAKU_CUSTOM_PROMPT).optional(),
  locale: UiLocale.default('zh-CN'),
  count: z.number().int().min(2).max(MAX_DANMAKU_BATCH).default(6),
  snapshots: z.array(DanmakuSnapshot).min(1).max(MAX_DANMAKU_SNAPSHOTS),
  // Who writes: a model provider, else an agent, else whatever answers small jobs for
  // conversationId, else the first ready of the agents with a one-off command and the providers.
  agent: AgentKind.optional(),
  providerId: ModelProviderId.optional(),
  model: z.string().trim().min(1).max(200).optional(),
  conversationId: z.string().uuid().optional(),
  // How many requests an hour the user allows. Core counts them, so a second window or a reload
  // does not start the hour over.
  hourlyLimit: z.number().int().min(MIN_DANMAKU_HOURLY_REQUESTS).max(MAX_DANMAKU_HOURLY_REQUESTS).default(DEFAULT_DANMAKU_HOURLY_REQUESTS)
})
export type DanmakuGenerateParams = z.infer<typeof DanmakuGenerateParams>

// text may hold placeholders. sourceIndex: the snapshot it was written for.
export const DanmakuGeneratedLine = z.object({
  text: z.string().trim().min(1).max(80),
  variant: DanmakuScrollVariant.default('chatter'),
  badge: z.string().trim().min(1).max(18).optional(),
  sourceIndex: z.number().int().min(0).max(MAX_DANMAKU_SNAPSHOTS - 1).optional()
})
export type DanmakuGeneratedLine = z.infer<typeof DanmakuGeneratedLine>

export const DanmakuGenerateResult = z.object({
  lines: z.array(DanmakuGeneratedLine),
  model: z.string().nullable(),
  // Why no model was asked: the hour's requests are spent, or one is still out.
  skipped: z.enum(['limit', 'busy']).optional(),
  // Requests made this hour, this one counted.
  hourRequests: z.number().int().nonnegative().optional()
})
export type DanmakuGenerateResult = z.infer<typeof DanmakuGenerateResult>

// A line kept to play again at no cost. persona: the custom persona it was written for (custom
// only). kind: what had just happened when it was written, where it fits best.
export const DanmakuCorpusEntry = z.object({
  text: z.string().trim().min(1).max(80),
  variant: DanmakuScrollVariant.default('chatter'),
  badge: z.string().trim().min(1).max(18).optional(),
  tone: DanmakuTone,
  persona: DanmakuPersonaKey.optional(),
  kind: DanmakuEventKind.optional(),
  locale: UiLocale.default('zh-CN'),
  createdAt: z.number().int().nonnegative()
})
export type DanmakuCorpusEntry = z.infer<typeof DanmakuCorpusEntry>

export const DanmakuCorpusParams = z.object({
  tone: DanmakuTone.optional(),
  // Of the custom lines, this persona's only.
  persona: DanmakuPersonaKey.optional(),
  limit: z.number().int().min(0).max(MAX_DANMAKU_CORPUS_LINES * DANMAKU_TONES.length).optional()
})
export type DanmakuCorpusParams = z.infer<typeof DanmakuCorpusParams>

export const DanmakuCorpusInfo = z.object({
  dir: z.string(),
  totalBytes: z.number().int().nonnegative(),
  totalLines: z.number().int().nonnegative(),
  byTone: z.record(DanmakuTone, z.number().int().nonnegative()),
  // Newest first.
  entries: z.array(DanmakuCorpusEntry)
})
export type DanmakuCorpusInfo = z.infer<typeof DanmakuCorpusInfo>

export const DanmakuStatusParams = z.object({
  agent: AgentKind.optional(),
  providerId: ModelProviderId.optional(),
  model: z.string().trim().min(1).max(200).optional(),
  conversationId: z.string().uuid().optional()
})
export type DanmakuStatusParams = z.infer<typeof DanmakuStatusParams>

export const DanmakuResolvedRoute = z.object({
  agent: AgentKind,
  providerId: ModelProviderId.optional(),
  providerName: z.string().optional(),
  model: z.string().nullable(),
  modelLabel: z.string().nullable().optional(),
  source: z.enum(['provider', 'conversation', 'agent', 'auto'])
})
export type DanmakuResolvedRoute = z.infer<typeof DanmakuResolvedRoute>

export const DanmakuUsageStats = z.object({
  requests: z.number().int().nonnegative(),
  todayRequests: z.number().int().nonnegative(),
  hourRequests: z.number().int().nonnegative(),
  failedRequests: z.number().int().nonnegative().default(0),
  measuredRequests: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  todayTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative().nullable(),
  lastAgent: AgentKind.nullable(),
  lastModel: z.string().nullable(),
  lastModelLabel: z.string().nullable().optional()
})
export type DanmakuUsageStats = z.infer<typeof DanmakuUsageStats>

export const DanmakuStatus = z.object({
  // Who would write now, null when nobody can.
  route: DanmakuResolvedRoute.nullable(),
  usage: DanmakuUsageStats,
  // The agents the user may pick to write: those with a one-off command, and those whose adapter
  // runs one over the chat driver and clears away the session it leaves.
  agents: z.array(AgentKind)
})
export type DanmakuStatus = z.infer<typeof DanmakuStatus>
