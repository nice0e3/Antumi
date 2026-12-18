import { conversationAsking, isHelper, isLocked, plainTeamMentions, type AgentKind, type AgentProfile, type Conversation, type WorkFailureNotice } from '@antumi/protocol'
import type { DesktopPetGeometry, PetEdge } from '../../shared/desktop-pet'
import { actionableItems, named, waiting, working, type ActionableItem, type ActionableTarget, type Snapshot } from './attention'
import { popupQueue, type PopupEntry } from './request-popup'
import { crashFailureKey, workFailureKey } from './pet-dismissed-failures'
import { petMood } from './pet-mood'
import type { Mood } from './pet-brain'
import { projectName } from './project-names'
import { agentLabel } from './labels'
import { toolLabel } from './chat-tools'

export type CompanionActivityState = 'idle' | 'thinking' | 'tool_running' | 'collaborating' | 'awaiting_approval' | 'awaiting_input' | 'completed' | 'failed'
export type CompanionSessionEntry = {
  conversationId: string; title: string; target: ActionableTarget; agent: AgentKind; agentName: string
  profileId: string | null; projectPath: string | null; projectName: string | null; isTask: boolean
  isSquad: boolean; squadName: string | null; state: CompanionActivityState; activityText: string | null
  toolName: string | null; pendingCount: number; updatedAt: number; unread: boolean
  failureKeys?: readonly string[]
}
export type CompanionSnapshot = Snapshot & {
  agentProfiles?: Readonly<Record<string, AgentProfile>>
  workFailure?: WorkFailureNotice | null
}
export type CompanionSummary = {
  state: CompanionActivityState; mood: Mood; attention: ActionableItem | null; activeCount: number
  waitingCount: number; failedCount: number; unreadCount: number; collaboratingCount: number
  activeTool: string | null; sessions: CompanionSessionEntry[]; pendingQueue: PopupEntry[]
}
const EMPTY_SET: ReadonlySet<string> = new Set()
const priority: Record<CompanionActivityState, number> = { awaiting_approval: 0, awaiting_input: 0, collaborating: 1, tool_running: 1, thinking: 1, failed: 2, completed: 3, idle: 4 }
const isClosedTask = (task: Snapshot['tasks'][string] | undefined) => task?.status === 'done' || task?.status === 'abandoned'
const isCompanionConversation = (c: Conversation) =>
  c.archivedAt == null && !isHelper(c) && !c.discussionId && !isLocked(c) && !c.routineId

export function companionMood(state: CompanionActivityState): Mood {
  if (state === 'awaiting_approval' || state === 'awaiting_input') return 'waiting'
  if (state === 'failed') return 'failed'
  if (state === 'completed') return 'review'
  return state === 'idle' ? 'idle' : 'running'
}

export function mergeDesktopPetUnseen(
  mainAlive: boolean,
  hostUnseen: Readonly<Record<string, true>>,
  coreUnseen: Readonly<Record<string, true>>
): Readonly<Record<string, true>> {
  return mainAlive ? hostUnseen : { ...hostUnseen, ...coreUnseen }
}

function isSettledConversation(c: Conversation, snapshot: Pick<CompanionSnapshot, 'tasks' | 'squadRuns'>): boolean {
  const run = (c.squadRunId ? snapshot.squadRuns?.[c.squadRunId] : undefined)
    ?? Object.values(snapshot.squadRuns ?? {}).find((r) => r.leaderConversationId === c.id)
  const task = (c.taskId ? snapshot.tasks[c.taskId] : undefined)
    ?? (run ? snapshot.tasks[run.taskId] : undefined)
    ?? Object.values(snapshot.tasks).find((t) => t.conversationId === c.id)
  return isClosedTask(task)
}

// A delegated job can outlive the turn that started it.
function turnFailureRecovered(conversation: Conversation): boolean {
  return conversation.chat?.turn === 'running' || waiting(conversation) ||
    conversationAsking(conversation) || conversation.lastTurn?.state === 'completed'
}

export function shouldClearFailedNotice(
  snapshot: CompanionSnapshot,
  dismissedFailures: ReadonlySet<string>,
  notice: {
    kind: string
    conversationId: string | null
    failureKey?: string
    failureKind?: 'crash' | WorkFailureNotice['kind']
  } | null
): boolean {
  if (!notice || notice.kind !== 'failed') return false
  if (notice.failureKey && dismissedFailures.has(notice.failureKey)) return true
  const conversation = notice.conversationId ? snapshot.conversations[notice.conversationId] : undefined
  if (conversation && (conversation.archivedAt != null || isHelper(conversation) || isSettledConversation(conversation, snapshot))) {
    return true
  }
  if (notice.failureKind === 'crash') {
    if (!conversation) return true
    return crashFailureKey(conversation) !== notice.failureKey
  }
  if (notice.failureKind === 'turn') {
    return Boolean(conversation && turnFailureRecovered(conversation))
  }
  // Squad member failures are announced on the leader conversation while the leader may keep running;
  // keep the toast visible until that failure key is dismissed or the leader/task settles.
  return false
}

export function selectDesktopPetPendingRequests(pendingQueue: readonly PopupEntry[], viewing: ReadonlySet<string>) {
  const backgroundPendingQueue = pendingQueue.filter((entry) => !viewing.has(entry.conversationId))
  return {
    backgroundPendingQueue,
    target: backgroundPendingQueue.length === 0 ? pendingQueue[0]?.target ?? null : null
  }
}

// Once main has delivered geometry, geometry.miniEdge (including explicit null for normal mode)
// is authoritative over a possibly stale preference value while the main window is closed.
export function resolveEffectiveMiniEdge(
  geometry: Pick<DesktopPetGeometry, 'miniEdge'> | null,
  preferredMiniEdge: PetEdge | null
): PetEdge | null {
  return geometry ? geometry.miniEdge : preferredMiniEdge
}

export type InAppOverlayBounds = {
  left: number
  top?: number
  bottom?: number
  maxHeight: number
}

export function computeInAppOverlayBounds(
  spot: { x: number; y: number },
  petSize: number,
  estWidth: number,
  targetHeight: number,
  viewport: { width: number; height: number }
): InAppOverlayBounds {
  const margin = 12
  const vw = Math.max(120, viewport.width)
  const vh = Math.max(160, viewport.height)
  const left = Math.max(margin, Math.min(vw - estWidth - margin, spot.x - estWidth / 2))
  const aboveEdge = spot.y - petSize - margin
  const aboveSpace = Math.max(0, aboveEdge - margin)
  const belowTop = Math.max(margin, spot.y + margin)
  const belowSpace = Math.max(0, vh - belowTop - margin)
  if (aboveSpace >= targetHeight || aboveSpace >= belowSpace) {
    const maxHeight = Math.max(96, Math.min(targetHeight, aboveSpace))
    const bottom = Math.max(margin, Math.min(vh - maxHeight - margin, vh - aboveEdge))
    return { left, bottom, maxHeight }
  }
  const maxHeight = Math.max(96, Math.min(targetHeight, belowSpace))
  const top = Math.max(margin, Math.min(vh - maxHeight - margin, belowTop))
  return { left, top, maxHeight }
}

export function deriveCompanionState(
  snapshot: CompanionSnapshot,
  dismissedRequests: ReadonlySet<string> = EMPTY_SET,
  dismissedFailures: ReadonlySet<string> = EMPTY_SET
): CompanionSummary {
  const items = actionableItems(snapshot)
  const conversations = Object.values(snapshot.conversations).filter(isCompanionConversation)
  const runs = Object.values(snapshot.squadRuns ?? {})
  const settledTaskConversations = new Set<string>()
  for (const task of Object.values(snapshot.tasks)) {
    if (isClosedTask(task) && task.conversationId) settledTaskConversations.add(task.conversationId)
  }
  const resolveContext = (c: Conversation) => {
    const run = (c.squadRunId ? snapshot.squadRuns?.[c.squadRunId] : undefined) ?? runs.find((r) => r.leaderConversationId === c.id)
    const task = (c.taskId ? snapshot.tasks[c.taskId] : undefined) ?? (run ? snapshot.tasks[run.taskId] : undefined) ?? Object.values(snapshot.tasks).find((t) => t.conversationId === c.id)
    const settled = settledTaskConversations.has(c.id) || isClosedTask(task)
    return { run, task, settled }
  }
  const failedConversation = conversations.find((c) => {
    if (c.id !== snapshot.workFailure?.conversationId || c.parentConversationId) return false
    const { settled } = resolveContext(c)
    return !settled && !turnFailureRecovered(c) &&
      !(snapshot.workFailure?.kind === 'member' && working(c))
  })
  const awaitingTasks = new Set(Object.values(snapshot.tasks).filter((task) => task.awaitingInput && !isClosedTask(task)).map((task) => task.id))
  const leaderPresentByRun = new Set(
    runs.filter((r) => conversations.some((c) => c.id === r.leaderConversationId)).map((r) => r.id)
  )
  const enriched = conversations.map((c) => {
    const { run, task, settled } = resolveContext(c)
    const isSubagent = Boolean(c.parentConversationId)
    const isSquadMember = Boolean(c.squadRunId && run?.leaderConversationId !== c.id)
    const label = named(c, snapshot.tasks, snapshot.squadRuns)
    const target: ActionableTarget = task ? { kind: 'task', id: task.id } : label.target.kind === 'task' ? label.target : { kind: 'conversation', id: c.id }
    const request = c.chat?.request
    const isWaiting = !settled && waiting(c)
    const isAsking = !settled && conversationAsking(c)
    const unread = !settled && !isSubagent && !isSquadMember && Boolean(snapshot.unseen[c.id])
    const crashKey = !settled && !isSubagent && !c.squadRunId && !task?.squadId ? crashFailureKey(c) : null
    const liveFailureKey = !settled && c === failedConversation ? workFailureKey(snapshot.workFailure, c.id) : null
    const failureKeys = [crashKey, liveFailureKey].filter((key): key is string => key !== null)
    const crashed = failureKeys.some((key) => !dismissedFailures.has(key))
    const isLeaderOfRunningSquad = Boolean(run && run.state === 'running' && run.leaderConversationId === c.id)
    const active = !settled && (working(c) || (c.delegation?.open ?? 0) > 0 || isLeaderOfRunningSquad)
    let state: CompanionActivityState = 'idle'
    let toolName: string | null = null
    let activityText: string | null = null
    if (isWaiting && request?.kind === 'approval') state = 'awaiting_approval'
    else if (isWaiting || isAsking || (!settled && !isSquadMember && task && awaitingTasks.has(task.id))) state = 'awaiting_input'
    else if (crashed) state = 'failed'
    else if (active) {
      if (working(c) && c.chat?.doing?.tool) {
        state = 'tool_running'; toolName = toolLabel(c.chat.doing.tool); activityText = c.chat.doing.title || toolName
      } else {
        state = isLeaderOfRunningSquad || (c.delegation?.open ?? 0) > 0 ? 'collaborating' : 'thinking'
        activityText = c.chat?.doing?.title ?? null
      }
    } else if (unread || (!settled && !isSquadMember && task?.status === 'review')) state = 'completed'
    const path = c.projectPaths[0] ?? task?.repos[0]?.path ?? null
    const rawTitle = isSquadMember && task ? `${task.title} · ${c.title}` : (task?.title ?? label.title)
    const entry: CompanionSessionEntry = {
      conversationId: c.id, title: plainTeamMentions(rawTitle), target, agent: c.agent,
      agentName: (c.profile ? snapshot.agentProfiles?.[c.profile.id]?.name ?? c.profile.name : null) ?? agentLabel(c.agent), profileId: c.profile?.id ?? null,
      projectPath: path, projectName: path ? projectName(path) : null, isTask: Boolean(task), isSquad: Boolean(run || task?.squadId),
      squadName: run?.squad.name ?? null, state, activityText, toolName,
      pendingCount: request && (isWaiting || isAsking) ? request.open : 0,
      updatedAt: c.updatedAt, unread,
      ...(state === 'failed' ? { failureKeys } : {})
    }
    return { c, run, task, settled, isSubagent, isSquadMember, active, entry }
  })

  // Fold redundant squad member rows when the leader represents the run, while keeping members that need user attention.
  const hudCandidates = enriched.filter(({ run, settled, isSquadMember, entry }) => {
    if (settled) return false
    if (isSquadMember && run && leaderPresentByRun.has(run.id)) {
      return entry.state === 'awaiting_approval' || entry.state === 'awaiting_input' || entry.state === 'failed'
    }
    return true
  })
  const sessions = hudCandidates.filter(({ entry }) => entry.state !== 'idle').map(({ entry }) => entry)
  if (sessions.length < 8) {
    sessions.push(
      ...enriched
        .filter(({ entry, isSubagent, isSquadMember }) => entry.state === 'idle' && !isSubagent && !isSquadMember)
        .map(({ entry }) => entry)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, Math.min(4, 8 - sessions.length))
    )
  }
  sessions.sort((a, b) => priority[a.state] - priority[b.state] || b.updatedAt - a.updatedAt)

  const running = enriched.filter(({ c, settled }) => !settled && working(c))
  const approval = enriched.some(({ entry }) => entry.state === 'awaiting_approval')
  const question = enriched.some(({ c, settled }) => !settled && (waiting(c) || conversationAsking(c)))
  const failedCount = enriched.filter(({ entry }) => entry.state === 'failed').length
  const failure = failedCount > 0
  const activeRuns = runs.filter((r) => r.state === 'running' && !isClosedTask(snapshot.tasks[r.taskId]))
  const collaboration = running.length >= 2 || activeRuns.length > 0 || enriched.some(({ c, settled }) => !settled && (c.delegation?.open ?? 0) > 0)
  const doingTool = running.find(({ c }) => c.chat?.doing?.tool)?.c.chat?.doing?.tool
  const tool = doingTool ? toolLabel(doingTool) : null
  const awaitingTask = awaitingTasks.size > 0
  const completed = enriched.some(({ entry }) => entry.unread) || items.some((i) => i.reasons.includes('review'))
  const state: CompanionActivityState = approval ? 'awaiting_approval' : question ? 'awaiting_input'
    : collaboration ? 'collaborating' : tool ? 'tool_running' : running.length ? 'thinking' : failure ? 'failed' : awaitingTask ? 'awaiting_input' : completed ? 'completed' : 'idle'
  const activeCount = enriched.filter(({ active }) => active).length
  const waitingTargets = new Set(enriched.filter(({ entry }) => entry.state === 'awaiting_approval' || entry.state === 'awaiting_input').map(({ entry }) => `${entry.target.kind}:${entry.target.id}`))
  for (const taskId of awaitingTasks) waitingTargets.add(`task:${taskId}`)
  return { state, mood: companionMood(state), attention: petMood(snapshot, dismissedFailures).attention,
    activeCount, waitingCount: waitingTargets.size, failedCount,
    unreadCount: enriched.filter(({ entry }) => entry.unread).length, collaboratingCount: collaboration ? activeCount : 0,
    activeTool: tool, sessions, pendingQueue: popupQueue(snapshot, dismissedRequests) }
}
