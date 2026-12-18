import { z } from 'zod'

export const WorkFailureReason = z.enum(['model-unavailable', 'credentials-invalid'])
export type WorkFailureReason = z.infer<typeof WorkFailureReason>

// Live only. The target is the ordinary conversation or the team's leader.
export const WorkFailureNotice = z.object({
  id: z.string().max(64),
  conversationId: z.string().uuid(),
  kind: z.enum(['turn', 'member']),
  reason: WorkFailureReason.optional().catch(undefined)
})
export type WorkFailureNotice = z.infer<typeof WorkFailureNotice>
