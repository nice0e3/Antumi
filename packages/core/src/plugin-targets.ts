import { isHelper, isLocked, type Conversation, type PluginManifest, type PluginViewTarget, type Task } from '@antumi/protocol'
import { notFound, reading } from './plugin-refusal'

// The conversations a plugin may know of: those conversations.list can show it. Never one locked
// down for a chat platform's asker, a helper, nor a member a group chat, a team or a delegating
// conversation runs, which are reached from their parent. Reads by id, views, badges, mentions,
// notifications and events all hold to this one rule.
export type PluginVisibleFields = Pick<Conversation, 'channel' | 'helperOf' | 'discussionId' | 'squadRunId' | 'parentConversationId'>
export function pluginVisible(conversation: PluginVisibleFields): boolean {
  return !isLocked(conversation) && !isHelper(conversation) && !conversation.discussionId && !conversation.squadRunId && !conversation.parentConversationId
}

// A conversation by id as a plugin reads it: not-found for one gone, never there, or not its to see.
export async function pluginVisibleConversation(id: string, get: (id: string) => Conversation): Promise<Conversation> {
  const conversation = await reading(`会话 ${id}`, () => get(id))
  if (!pluginVisible(conversation)) throw notFound(`会话 ${id}`)
  return conversation
}

export type PluginTargetDeps = {
  // By its full id; null once deleted.
  task(id: string): Pick<Task, 'id'> | null
  // Throws when there is none.
  conversation(id: string): Conversation
}

// Why a plugin could not read the task or conversation a view, a badge or a view call is about
// through the host, null when it could: its access list lacks the scope (access-denied), or the
// record is not there for it to see as tasks.get and conversations.get see it (not-found).
export function pluginTargetRefusal(deps: PluginTargetDeps, manifest: PluginManifest, target: PluginViewTarget): 'access-denied' | 'not-found' | null {
  const scope = target.kind === 'task' ? 'tasks:read' : 'conversations:read'
  if (!manifest.access?.antumi.some((grant) => grant.scope === scope)) return 'access-denied'
  if (target.kind === 'task') return deps.task(target.id) ? null : 'not-found'
  try { return pluginVisible(deps.conversation(target.id)) ? null : 'not-found' } catch { return 'not-found' }
}
