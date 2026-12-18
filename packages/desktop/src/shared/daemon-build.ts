import { z } from 'zod'
import { AgentKind } from '@antumi/protocol'

export const DaemonBuildState = z.object({
  stale: z.boolean(),
  version: z.string().nullable(),
  pid: z.number().int().nullable(),
  executable: z.string().nullable(),
  bundle: z.string().nullable(),
  busy: z.boolean(),
  blockers: z.array(z.object({ sessionId: z.string(), agent: AgentKind.optional() }))
})
export type DaemonBuildState = z.infer<typeof DaemonBuildState>

export const StaleDaemonStop = z.discriminatedUnion('stopped', [
  z.object({ stopped: z.literal(true) }),
  z.object({ stopped: z.literal(false), blockers: z.array(z.object({ sessionId: z.string(), agent: AgentKind.optional() })) }),
  z.object({ stopped: z.literal(false), blockers: z.null(), process: z.enum(['daemon', 'core']) })
])
export type StaleDaemonStop = z.infer<typeof StaleDaemonStop>
