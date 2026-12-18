import { t } from './i18n'
import { conversationAlert, conversationAsking, conversationCrashed, conversationWaiting, conversationWorking, isHelper, plainTeamMentions } from '@antumi/protocol'
import { isScheduleOpen, limitOf, PLAN_TOOLS, type AgentKind, type Conversation, type ConversationRequest, type Routine, type ScheduledRun, type SquadRun, type Task } from '@antumi/protocol'

// What waits on the user: a task or a conversation.
export type ActionableTarget = { kind: 'task' | 'conversation'; id: string }
// Where a notification leads when clicked: one of those, the page of routines (for a routine's
// run that has no conversation to show), an agent's usage card (for quota advice), or an inbox's
// tab (for issues it synced).
export type AttentionTarget = ActionableTarget | { kind: 'routines' } | { kind: 'providers' } | { kind: 'usage'; agent: AgentKind } | { kind: 'inbox'; key: string } | { kind: 'pullRequest'; taskId: string }

export const targetKey = (target: AttentionTarget): string =>
  target.kind === 'routines' || target.kind === 'providers' ? target.kind : target.kind === 'usage' ? `usage:${target.agent}` : target.kind === 'inbox' ? `inbox:${target.key}` : target.kind === 'pullRequest' ? `pullRequest:${target.taskId}` : `${target.kind}:${target.id}`

// A notification a plugin asked for may lead nowhere ('none'): the click only brings the window up.
export type Notice = { title: string; body: string; target: AttentionTarget | { kind: 'none' }; turnKey?: string }

export type Snapshot = {
  tasks: Readonly<Record<string, Task>>
  conversations: Readonly<Record<string, Conversation>>
  unseen: Readonly<Record<string, true>>
  // The routines, each with how many of its runs are unread; a core without routines has none.
  routines?: readonly Routine[]
  squadRuns?: Readonly<Record<string, SquadRun>>
}

export const waiting = conversationWaiting
const asking = conversationAsking
export const working = conversationWorking
const crashed = conversationCrashed
// Put away by the user: its agent was stopped and it takes no message until it is taken out, so
// nothing in it waits on them.
const archived = (conversation: Conversation) => conversation.archivedAt != null

export type ActionableReason = 'awaiting' | 'crashed' | 'review' | 'reply'
export type ActionableItem = {
  target: ActionableTarget
  title: string
  agent: AgentKind | null
  projectPaths: string[]
  conversationId: string | null
  primaryReason: ActionableReason
  reasons: ActionableReason[]
  // What the agent asks, while it waits; null when the core does not say.
  request: ConversationRequest | null
  updatedAt: number
}

// An approval the list can answer as it stands: allowed this once or denied. A plan, a question,
// or anything with no plain allow wants the chat.
export function quickApproval(request: ConversationRequest | null): request is ConversationRequest & { tool: string } {
  return request?.kind === 'approval' && request.tool !== null && !PLAN_TOOLS.has(request.tool) && request.decisions.includes('allow')
}

const requestOf = (conversation: Conversation | undefined, reasons: readonly ActionableReason[]) =>
  reasons[0] === 'awaiting' || reasons[0] === 'reply' ? conversation?.chat?.request ?? null : null

const REASON_PRIORITY: Record<ActionableReason, number> = { awaiting: 0, crashed: 1, review: 2, reply: 3 }

const waitingOrAsking = (conversation: Conversation | undefined) => Boolean(conversation && (waiting(conversation) || asking(conversation)))

export function squadMemberName(run: SquadRun, conversation: Conversation): string {
  const work = run.works.find((each) => each.conversationId === conversation.id)
  const member = work ? run.squad.members.find((each) => each.id === work.memberId) : undefined
  return member?.name || conversation.profile?.name || conversation.title
}

function squadLeaderName(runs: Snapshot['squadRuns'], taskId: string, conversationId: string | null): string | null {
  if (!conversationId || !runs) return null
  const run = Object.values(runs).find((each) => each.taskId === taskId && each.leaderConversationId === conversationId)
  return run?.squad.members.find((each) => each.id === run.squad.leaderId)?.name ?? null
}

function chatReasons(conversation: Conversation | undefined): ActionableReason[] {
  if (!conversation) return []
  if (waiting(conversation)) return ['awaiting']
  if (crashed(conversation)) return ['crashed']
  if (asking(conversation)) return ['reply']
  return []
}

// Limited cores must not depend on which task chats this window happened to open.
export function actionableItems(s: Pick<Snapshot, 'tasks' | 'conversations' | 'squadRuns'> & { schedules?: readonly ScheduledRun[] }, includeTaskSummaries = true): ActionableItem[] {
  const items: ActionableItem[] = []
  const automaticResumes = new Set((s.schedules ?? []).flatMap((run) =>
    (run.target.kind === 'conversation' || run.target.kind === 'resume') && isScheduleOpen(run) && limitOf(run.target) ? [run.target.conversationId] : []
  ))
  const owned = new Set<string>()
  const byTask = new Map<string, Conversation>()
  for (const conversation of Object.values(s.conversations)) {
    if (isHelper(conversation)) continue
    if (conversation.taskId) {
      owned.add(conversation.id)
      byTask.set(conversation.taskId, conversation)
    }
  }
  for (const task of Object.values(s.tasks)) {
    if (task.conversationId) owned.add(task.conversationId)
    if (task.status === 'done' || task.status === 'abandoned') continue
    const conversation = includeTaskSummaries ? (task.conversationId ? s.conversations[task.conversationId] : undefined) ?? byTask.get(task.id) : undefined
    const reasons = task.squadId && !waitingOrAsking(conversation) ? [] : chatReasons(conversation)
    if (task.status === 'review') reasons.push('review')
    const waitingMember = task.squadId && Object.values(s.conversations).some((member) => member.squadRunId && s.squadRuns?.[member.squadRunId]?.taskId === task.id && waitingOrAsking(member))
    if (!waitingMember && task.awaitingInput && conversation?.chat?.turn !== 'running' && !reasons.includes('awaiting') && !reasons.includes('crashed') && !reasons.includes('reply') &&
      !automaticResumes.has(task.conversationId ?? conversation?.id ?? '')) reasons.push('reply')
    const primaryReason = reasons[0]
    if (!primaryReason) continue
    const conversationId = task.conversationId ?? conversation?.id ?? null
    const leaderName = task.squadId && primaryReason === 'awaiting' ? squadLeaderName(s.squadRuns, task.id, conversationId) : null
    items.push({
      target: { kind: 'task', id: task.id }, title: leaderName ? `${task.title} · ${leaderName}` : task.title, agent: task.agent,
      projectPaths: task.repos.map((repo) => repo.path),
      conversationId,
      primaryReason, reasons, request: requestOf(conversation, reasons), updatedAt: task.updatedAt
    })
  }
  for (const conversation of Object.values(s.conversations)) {
    if (isHelper(conversation) || archived(conversation)) continue
    if (owned.has(conversation.id)) continue
    if (conversation.parentConversationId && !waitingOrAsking(conversation)) continue
    if (conversation.squadRunId) {
      const run = s.squadRuns?.[conversation.squadRunId]
      const task = run ? s.tasks[run.taskId] : undefined
      if (!run || !task || task.status === 'done' || task.status === 'abandoned' || !waitingOrAsking(conversation)) continue
      const reasons = conversation.delegation?.open && !waitingOrAsking(conversation) ? [] : chatReasons(conversation)
      const primaryReason = reasons[0]
      if (primaryReason) items.push({ target: { kind: 'task', id: task.id }, title: `${task.title} · ${squadMemberName(run, conversation)}`, agent: conversation.agent,
        projectPaths: task.repos.map((repo) => repo.path), conversationId: conversation.id, primaryReason, reasons, request: requestOf(conversation, reasons), updatedAt: conversation.updatedAt })
      continue
    }
    const reasons = conversation.delegation?.open && !waitingOrAsking(conversation) ? [] : chatReasons(conversation)
    const primaryReason = reasons[0]
    if (!primaryReason) continue
    items.push({
      target: { kind: 'conversation', id: conversation.id }, title: conversation.title,
      agent: conversation.agent, projectPaths: conversation.projectPaths, conversationId: conversation.id,
      primaryReason, reasons, request: requestOf(conversation, reasons), updatedAt: conversation.updatedAt
    })
  }
  return items.sort((a, b) =>
    REASON_PRIORITY[a.primaryReason] - REASON_PRIORITY[b.primaryReason] || a.updatedAt - b.updatedAt ||
    targetKey(a.target).localeCompare(targetKey(b.target)) || (a.conversationId ?? '').localeCompare(b.conversationId ?? '')
  )
}

// The tasks the user must act on for work to go on: an agent asking or waiting for a reply, or one
// that stopped. A task waiting only to be looked over is not, nor is one at work; a squad's task
// with several members asking counts once.
export function tasksWaitingOnUser(items: readonly ActionableItem[]): number {
  return new Set(items.filter((item) => item.target.kind === 'task' && item.reasons.some((reason) => reason !== 'review')).map((item) => targetKey(item.target))).size
}

// How many things wait on the user: an agent asking, a turn that finished while they were
// elsewhere, a task's agent done with its turn, and a routine's runs not yet looked at. A task's
// chat is counted once; a routine's conversation counts through the routine, which keeps the
// unread state, not through what this window saw.
export function attentionCount(s: Snapshot): number {
  const counted = new Set<string>()
  for (const conversation of Object.values(s.conversations)) {
    if (!counts(conversation, s) || !(waiting(conversation) || asking(conversation) || s.unseen[conversation.id])) continue
    counted.add(conversation.id)
  }
  let count = counted.size
  for (const task of Object.values(s.tasks)) {
    if (task.status === 'done' || task.status === 'abandoned') continue
    const memberCounted = Object.values(s.conversations).some((member) => member.squadRunId && s.squadRuns?.[member.squadRunId]?.taskId === task.id && counted.has(member.id))
    if (task.awaitingInput && !memberCounted && !(task.conversationId && counted.has(task.conversationId))) count += 1
  }
  for (const routine of s.routines ?? []) count += routine.unread
  return count
}

// Whether a chat is the user's to attend to on its own: not a helper, not put away, and not a
// member of something (a routine, a group chat, a team) that is attended to as a whole, unless
// it is held up on the user itself.
function counts(conversation: Conversation, s: Pick<Snapshot, 'tasks' | 'squadRuns'>): boolean {
  if (isHelper(conversation) || archived(conversation)) return false
  const taskId = conversation.taskId ?? (conversation.squadRunId ? s.squadRuns?.[conversation.squadRunId]?.taskId : undefined)
  const task = taskId ? s.tasks[taskId] : Object.values(s.tasks).find((task) => task.conversationId === conversation.id)
  if (task?.status === 'done' || task?.status === 'abandoned') return false
  if (conversation.routineId || (conversation.parentConversationId && !waitingOrAsking(conversation)) || (conversation.squadRunId && !waitingOrAsking(conversation))) return false
  const coordinated = conversation.taskId && s.tasks[conversation.taskId]?.squadId
  return !(coordinated && !waitingOrAsking(conversation))
}

// The chats with a reply the user has not looked at, as the dock count has them.
export function unseenConversations(s: Snapshot): string[] {
  return Object.values(s.conversations).filter((conversation) => s.unseen[conversation.id] && counts(conversation, s)).map((conversation) => conversation.id)
}

// A task's chat is told of under the task's name, and leads to the task.
export function named(conversation: Conversation, tasks: Snapshot['tasks'], runs?: Snapshot['squadRuns']): { title: string; target: AttentionTarget } {
  const taskId = conversation.taskId ?? (conversation.squadRunId ? runs?.[conversation.squadRunId]?.taskId : undefined)
  const task = taskId ? tasks[taskId] : undefined
  return task ? { title: task.title, target: { kind: 'task', id: task.id } } : { title: conversation.title, target: { kind: 'conversation', id: conversation.id } }
}

// Team delivery follows the task entering review. The request card can replace waiting notices,
// and the island can replace notices for ordinary turn completions.
export function noticesBetween(prev: Snapshot, next: Snapshot, tellWaiting = true, tellFinished = true): Notice[] {
  const notices: Notice[] = []
  const runs = Object.values(next.squadRuns ?? {})
  if (prev.conversations !== next.conversations) {
    for (const conversation of Object.values(next.conversations)) {
      const before = prev.conversations[conversation.id]
      const alert = conversationAlert(before, conversation, (taskId) => Boolean(next.tasks[taskId]?.squadId))
      if (!alert) continue
      const { title: rawTitle, target } = named(conversation, next.tasks, next.squadRuns)
      const title = plainTeamMentions(rawTitle)
      if (alert === 'crashed') {
        notices.push({ title, body: t('attention.agentExitedUnexpectedlyCodeSendAMessageTo', { value1: conversation.lastExit?.code }), target })
      } else if (alert === 'waiting') {
        if (!tellWaiting) continue
        const memberRun = conversation.squadRunId ? next.squadRuns?.[conversation.squadRunId] : undefined
        const run = memberRun ?? (conversation.taskId ? runs.find((run) => run.taskId === conversation.taskId && run.leaderConversationId === conversation.id && run.state === 'running') : undefined)
        notices.push(run
          ? { title: run.squad.name, body: t('attention.teamMemberNeedsYourApprovalOrAnswer'), target: memberRun ? { kind: 'conversation', id: conversation.id } : target }
          : { title, body: t('attention.agentNeedsYourApprovalOrAnswer'), target })
      } else if (tellFinished) {
        const turn = conversation.lastTurn
        notices.push({
          title, body: alert === 'finishedAsking' ? t('attention.agentFinishedThisTurnAndHasAQuestion') : t('attention.agentFinishedThisTurn'), target,
          ...(turn ? { turnKey: `${conversation.id}:${turn.stageId}:${turn.id}` } : {})
        })
      }
    }
  }
  if (prev.squadRuns !== next.squadRuns) {
    for (const run of runs) {
      if (run.state === 'paused' && run.delivery?.wakeRetry?.retryAt === null && prev.squadRuns?.[run.id]?.state === 'running') {
        notices.push({ title: run.squad.name, body: t('SquadWorkPanel.wakeTimeout'), target: { kind: 'task', id: run.taskId } })
      }
    }
  }
  if (prev.tasks !== next.tasks) {
    for (const task of Object.values(next.tasks)) {
      if (!task.squadId || task.status !== 'review' || prev.tasks[task.id]?.status !== 'running') continue
      const run = runs.find((run) => run.taskId === task.id && run.leaderConversationId === task.conversationId && run.state === 'review')
      if (run) notices.push({ title: run.squad.name, body: t('attention.teamDeliveredForReview'), target: { kind: 'task', id: task.id } })
    }
  }
  return notices
}
