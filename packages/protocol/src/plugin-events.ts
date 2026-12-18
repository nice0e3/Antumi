import { z } from 'zod'
import type { PluginAccessScope } from './plugin-access'

// The events a plugin may subscribe to (contributes.events), each with the access scope it needs
// (docs/PLUGIN-SYSTEM-PLAN.md, 事件). A plugin's own lifecycle needs none.
export const PLUGIN_EVENTS = [
  'task.created', 'task.deleted', 'task.statusChanged',
  'conversation.created', 'conversation.archived', 'turn.ended', 'request.waiting',
  'pullRequest.changed', 'source.itemArrived', 'source.commentArrived', 'quota.alert',
  'plugin.installed', 'plugin.updated', 'plugin.uninstalling'
] as const
export const PluginEventName = z.enum(PLUGIN_EVENTS)
export type PluginEventName = z.infer<typeof PluginEventName>
export const PLUGIN_EVENT_SCOPES: Record<PluginEventName, PluginAccessScope | null> = {
  'task.created': 'tasks:read',
  'task.deleted': 'tasks:read',
  'task.statusChanged': 'tasks:read',
  'conversation.created': 'conversations:read',
  'conversation.archived': 'conversations:read',
  'turn.ended': 'conversations:read',
  'request.waiting': 'conversations:read',
  'pullRequest.changed': 'workspace:read',
  'source.itemArrived': 'sources:read',
  'source.commentArrived': 'sources:read',
  'quota.alert': 'usage:read',
  'plugin.installed': null,
  'plugin.updated': null,
  'plugin.uninstalling': null
}
export const MAX_PLUGIN_EVENT_BATCH = 20
// One event as the event method delivers it. data holds IDs and a few facts, never content: the
// plugin fetches that through the host, where access is checked. On the wire it stays a plain
// record, so a plugin reads an event whose fields a newer Antumi adds; PLUGIN_EVENT_DATA is what
// each event's data holds today.
export const PluginEvent = z.object({ name: PluginEventName, at: z.number(), data: z.record(z.string(), z.json()) })
export type PluginEvent = z.infer<typeof PluginEvent>

// Statuses, outcomes and agent kinds are plain strings: a plugin keeps working when Antumi adds a
// value. Every field is present (null for none), so a handler reads them without checking for undefined.
const TaskId = z.object({ taskId: z.string() })
const ConversationRef = z.object({ conversationId: z.string(), taskId: z.string().nullable() })
export const PLUGIN_EVENT_DATA = {
  'task.created': TaskId,
  'task.deleted': TaskId,
  'task.statusChanged': z.object({ taskId: z.string(), before: z.string(), after: z.string() }),
  'conversation.created': ConversationRef,
  'conversation.archived': ConversationRef,
  // outcome: completed, interrupted or failed; failure: why it failed, where Antumi knows.
  'turn.ended': ConversationRef.extend({
    outcome: z.string(), failure: z.string().nullable(), durationMs: z.number().nullable(),
    usage: z.object({ input: z.number().nullable(), output: z.number().nullable(), total: z.number().nullable() }).nullable()
  }),
  // kind: approval or question. Only a reminder: a plugin cannot answer either.
  'request.waiting': ConversationRef.extend({ kind: z.string() }),
  'pullRequest.changed': z.object({ taskId: z.string(), pullRequests: z.array(z.object({ number: z.number(), state: z.string().nullable(), draft: z.boolean().nullable() })) }),
  'source.itemArrived': z.object({ provider: z.string(), instance: z.string(), key: z.string() }),
  'source.commentArrived': z.object({ provider: z.string(), instance: z.string(), key: z.string() }),
  // window: five-hour, weekly, key, balance and the like; level: low, exhausted or restored. The
  // account is not given: agent is null for a model provider's quota.
  'quota.alert': z.object({ agent: z.string().nullable(), window: z.string(), model: z.string().nullable(), level: z.string(), resetsAt: z.number().nullable() }),
  'plugin.installed': z.object({}),
  'plugin.updated': z.object({ previousVersion: z.string() }),
  'plugin.uninstalling': z.object({})
} as const satisfies Record<PluginEventName, z.ZodType>
export type PluginEventData<N extends PluginEventName> = z.output<(typeof PLUGIN_EVENT_DATA)[N]>
// An event of one name with its typed data: what an SDK handler for that name receives.
export type PluginEventOf<N extends PluginEventName> = { name: N; at: number; data: PluginEventData<N> }
