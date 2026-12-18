import { z } from 'zod'
import { ChannelPlatform } from './channel'
import { RoutineOutcome, ScheduleStatus } from './schedule'
import { TaskStatus } from './task'

// What a saved agent has on its hands (agentProfiles.work, feature agent-work), read from what is
// there already: nothing is kept for it.
// - tasks: those given to it (via assigned), and those a chat platform connection of its collected
//   (via channel), cancelled ones left out.
// - calls: the delegations to it that have not ended.
// - runs: the latest runs of the routines that run it.
// - threads: the open conversations its connections hold for their askers (feature channel-open),
//   not archived. awaiting: an approval or question waits on the user; working: a turn runs.
//   Older cores leave it out.
// - handedOut: what its conversations not archived handed out (delegations, teams, tasks) and has
//   not ended, by whom it waits on (handedOutItems), as its antumi_work_list reads it. taskId: the
//   board task of a task or a team; conversationId: a delegation's member. Older cores leave it out.
export const AgentWork = z.object({
  tasks: z.array(z.object({
    id: z.string(), title: z.string(), status: TaskStatus, awaitingInput: z.boolean(), via: z.enum(['assigned', 'channel']), updatedAt: z.number()
  })),
  calls: z.array(z.object({
    id: z.string().uuid(), parentId: z.string().uuid(), parentTitle: z.string(), conversationId: z.string().uuid(),
    instruction: z.string(), state: z.string(), updatedAt: z.number()
  })),
  runs: z.array(z.object({
    id: z.string(), routineId: z.string(), title: z.string(), status: ScheduleStatus.catch('cancelled'), outcome: RoutineOutcome.nullable().catch(null),
    conversationId: z.string().nullable(), at: z.number()
  })),
  threads: z.array(z.object({
    conversationId: z.string().uuid(), title: z.string(), platform: ChannelPlatform, place: z.string(), asker: z.string(),
    awaiting: z.boolean(), working: z.boolean(), updatedAt: z.number()
  })).optional(),
  handedOut: z.array(z.object({
    kind: z.enum(['agent', 'team', 'task']), id: z.string(), name: z.string(), title: z.string(), state: z.string(),
    waits: z.enum(['owner', 'caller', 'running', 'review']), parentId: z.string().uuid(), parentTitle: z.string(),
    taskId: z.string().nullable(), conversationId: z.string().nullable(), updatedAt: z.number()
  })).optional()
})
export type AgentWork = z.infer<typeof AgentWork>
