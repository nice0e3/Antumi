import { z } from 'zod'

// A task brief's progress checklist. The brief file itself is regenerated from the task
// document plus this state, so checking an item or resuming a task keeps the progress across
// sessions, restarts and handoffs.
export const BRIEF_PRIORITIES = ['P0', 'P1', 'P2'] as const
export const BriefPriority = z.enum(BRIEF_PRIORITIES)
export type BriefPriority = z.infer<typeof BriefPriority>

export const MAX_BRIEF_ITEMS = 60
export const MAX_BRIEF_NOTES = 80
export const MAX_BRIEF_TITLE = 300
export const MAX_BRIEF_NOTE = 500

export const BriefItem = z.object({
  id: z.string().min(1).max(20),
  priority: BriefPriority,
  title: z.string().trim().min(1).max(MAX_BRIEF_TITLE),
  verify: z.string().trim().max(MAX_BRIEF_NOTE).nullable().default(null),
  done: z.boolean().default(false),
  note: z.string().trim().max(MAX_BRIEF_NOTE).nullable().default(null),
  doneAt: z.number().nullable().default(null)
})
export type BriefItem = z.infer<typeof BriefItem>

export const BriefNote = z.object({
  at: z.number(),
  text: z.string().trim().min(1).max(MAX_BRIEF_NOTE),
  itemId: z.string().nullable().default(null)
})
export type BriefNote = z.infer<typeof BriefNote>

export const BriefProgress = z.object({
  items: z.array(BriefItem).max(MAX_BRIEF_ITEMS).default([]),
  notes: z.array(BriefNote).max(MAX_BRIEF_NOTES).default([]),
  // True once the agent has replaced the auto-extracted items with task_brief_plan. A later
  // start keeps that checklist instead of mixing it with items extracted from the updated base.
  planned: z.boolean().default(false),
  updatedAt: z.number()
})
export type BriefProgress = z.infer<typeof BriefProgress>

export const BriefItemDraft = z.object({
  title: z.string().trim().min(1).max(MAX_BRIEF_TITLE),
  priority: BriefPriority.optional(),
  verify: z.string().trim().max(MAX_BRIEF_NOTE).optional()
})
export type BriefItemDraft = z.infer<typeof BriefItemDraft>

export const BriefCheckInput = z.object({
  item: z.string().trim().min(1).max(20).optional(),
  done: z.boolean().optional(),
  note: z.string().trim().min(1).max(MAX_BRIEF_NOTE).optional()
})
export type BriefCheckInput = z.infer<typeof BriefCheckInput>

export const BriefSnapshot = z.object({
  path: z.string(),
  progress: BriefProgress
})
export type BriefSnapshot = z.infer<typeof BriefSnapshot>

export const TASK_BRIEF_TOOLS = {
  status: 'task_brief_status',
  plan: 'task_brief_plan',
  check: 'task_brief_check'
} as const

export type BriefCounts = {
  total: number
  done: number
  percent: number
  next: BriefItem | null
  byPriority: Record<BriefPriority, { total: number; done: number }>
}

export const BRIEF_PRIORITY_LABELS: Record<BriefPriority, string> = {
  P0: '必须完成',
  P1: '重要',
  P2: '可选'
}

export function briefCounts(progress: Pick<BriefProgress, 'items'>): BriefCounts {
  const byPriority: BriefCounts['byPriority'] = {
    P0: { total: 0, done: 0 },
    P1: { total: 0, done: 0 },
    P2: { total: 0, done: 0 }
  }
  for (const item of progress.items) {
    byPriority[item.priority].total++
    if (item.done) byPriority[item.priority].done++
  }
  const total = progress.items.length
  const done = progress.items.filter((item) => item.done).length
  const next = BRIEF_PRIORITIES.flatMap((priority) => progress.items.filter((item) => item.priority === priority))
    .find((item) => !item.done) ?? null
  return {
    total,
    done,
    percent: total === 0 ? 0 : Math.round((done / total) * 100),
    next,
    byPriority
  }
}
