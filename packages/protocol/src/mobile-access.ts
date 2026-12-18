import type { MobileAccess } from './mobile'
import type { RpcMethod, RpcNotificationName } from './rpc'

// What a phone may call, and with which access (docs/MOBILE.md, 手机能调用什么). Core checks every
// request of a phone's connection against it before any handler runs; a method missing here is
// refused, so a new RPC stays off phones until it is added. The list says which features a phone
// gets, not a security boundary: a phone that operates drives the agents as the desktop does.
export const MOBILE_METHODS: Partial<Record<RpcMethod, MobileAccess>> = {
  'conversations.list': 'view',
  'conversations.get': 'view',
  'conversations.watchChat': 'view',
  'conversations.unwatchChat': 'view',
  'conversations.chatItems': 'view',
  'conversations.messages': 'view',
  'conversations.search': 'view',
  'conversations.chatCatalog': 'view',
  'conversations.configuration': 'view',
  'modelProviders.list': 'view',
  'attachments.stat': 'view',
  'attachments.read': 'view',
  'tasks.list': 'view',
  'mobile.routines': 'view',
  'routines.runs': 'view',
  // One run started by hand, as from the computer, even while the routine is paused; core refuses it
  // while the previous run is still at work.
  'routines.runNow': 'operate',
  'usage.list': 'view',
  'projects.recent': 'view',
  'system.environment': 'view',
  // A conversation's to-dos, as its inspector shows them on the computer.
  'todos.list': 'view',
  'agentCalls.list': 'view',
  // Saved agents and what they have on their hands (agent-mobile); setting them up stays on the
  // computer. The tasks a conversation handed out, as its acceptance cards show them.
  'agentProfiles.list': 'view',
  'agentProfiles.work': 'view',
  'taskCalls.list': 'view',
  // A phone that only views is told of conversations too.
  'mobile.pushKey': 'view',
  'mobile.setPush': 'view',
  // A phone may remove its own pairing; core refuses another device's id.
  'mobile.revoke': 'view',
  'mobile.setOfflineAlerts': 'view',
  'mobile.chatDefaults': 'view',
  'conversations.respond': 'operate',
  // An agent's home conversation, only where it has one: opening one anew stays on the computer.
  'agentProfiles.openHome': 'operate',
  // The user answering a member's or handed-out task's question in its caller's place, and
  // sending a handed-out task back from its acceptance card; core takes neither as the caller.
  'agentCalls.reply': 'operate',
  'taskCalls.message': 'operate',
  'conversations.send': 'operate',
  'conversations.cancelQueued': 'operate',
  'conversations.sendQueued': 'operate',
  'conversations.retryTurn': 'operate',
  'conversations.interrupt': 'operate',
  // One piece of background work, apart from the turn, as from the computer's working line.
  'conversations.stopBackground': 'operate',
  // Ticking a to-do off, or back on; adding, editing and removing stay on the computer.
  'todos.check': 'operate',
  'conversations.continue': 'operate',
  'conversations.setOption': 'operate',
  'conversations.setModelProvider': 'operate',
  // A free conversation only, as on the computer (core refuses a task's chat).
  'conversations.handoff': 'operate',
  'conversations.setArchived': 'operate',
  'conversations.setPinned': 'operate',
  'conversations.delete': 'operate',
  // A reply put into the user's language by the conversation's agent: it runs a model, so not
  // on a phone that only views.
  'conversations.translate': 'operate',
  // What an @ or a / in the input offers, looked up while writing a message (mobile-mentions): the
  // conversation's own files only, the agents and teams it may call, the user's own commands.
  'conversations.searchFiles': 'operate',
  'mobile.draftCompletions': 'operate',
  'agentCalls.targets': 'operate',
  'squadCalls.targets': 'operate',
  'chatCommands.list': 'operate',
  'mobile.projectFolders': 'operate',
  // Recent projects and directories shared by the computer.
  'conversations.create': 'operate',
  // Whether a project is a git repo, for offering a worktree.
  'projects.branches': 'operate',
  // Also only in recent projects, and without a squad (core checks).
  'tasks.create': 'operate',
  // In the mode the task keeps, as a start from its details on the computer.
  'tasks.start': 'operate',
  'tasks.resumeChat': 'operate',
  // Only ever to done (manualMoves).
  'tasks.move': 'operate',
  'tasks.cancel': 'operate',
  'attachments.begin': 'operate',
  'attachments.append': 'operate',
  'attachments.commit': 'operate',
  'attachments.commitFile': 'operate'
}

export const MOBILE_NOTIFICATIONS: ReadonlySet<RpcNotificationName> = new Set<RpcNotificationName>([
  'mobile.chatDefaultsChanged',
  'modelProviders.changed',
  'conversations.changed',
  'conversations.workFailed',
  'conversations.deleted',
  'conversations.chatItems',
  'conversations.chatDelta',
  'tasks.changed',
  'tasks.reviewReady',
  'mobile.routinesChanged',
  'tasks.deleted',
  'usage.changed',
  'quota.alert',
  'agentCalls.changed',
  'agentProfiles.changed',
  'agentProfiles.deleted',
  'taskCalls.changed',
  'todos.changed'
])

// Whether a device with this access may call the method.
export function mobileMayCall(method: RpcMethod, access: MobileAccess): boolean {
  const needs = MOBILE_METHODS[method]
  return needs !== undefined && (needs === 'view' || access === 'operate')
}
