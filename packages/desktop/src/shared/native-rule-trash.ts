import { z } from 'zod'

export const NativeRuleTrashRequest = z.object({
  path: z.string().trim().min(1).max(4096),
  projectPaths: z.array(z.string().trim().min(1).max(4096)).max(16).default([])
})
export type NativeRuleTrashRequest = z.input<typeof NativeRuleTrashRequest>

export const NativeRuleTrashReason = z.enum([
  'invalid-sender',
  'invalid-request',
  'remote-backend',
  'core-unavailable',
  'not-found',
  'trash-failed'
])
export type NativeRuleTrashReason = z.infer<typeof NativeRuleTrashReason>

export const NativeRuleTrashResult = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    path: z.string(),
    displayPath: z.string()
  }),
  z.object({
    ok: z.literal(false),
    reason: NativeRuleTrashReason,
    detail: z.string().optional()
  })
])
export type NativeRuleTrashResult = z.infer<typeof NativeRuleTrashResult>
