import { flagOf, numberOf, numberOrNull, recordOrNull, textOf, textOrNull, textsOf } from '../link/json'
import type { JsonValue } from '../link/json'
import { say } from './words'

// The fields of core's Conversation (packages/protocol/src/conversation.ts) the phone shows, read
// leniently: a field a newer core changes falls back rather than dropping the conversation.

export interface ConversationRequest {
  requestId: string
  // 'approval' or 'question'
  kind: string
  tool: string | null
  title: string
  decisions: string[]
  async: boolean
}

export interface Conversation {
  id: string
  title: string
  agent: string
  projectPaths: string[]
  sessionId: string | null
  updatedAt: number
  // chat.turn: 'idle', 'running' or 'awaiting'; null without a chat.
  turn: string | null
  betweenTurns: boolean
  doing: string | null
  request: ConversationRequest | null
  lastExitCode: number | null
  archived: boolean
  helper: boolean
  parentId: string | null
  delegationOpen: number
  contextUsed: number | null
  contextWindow: number | null
  // The provider its agent runs on; null on the agent's own account.
  modelProvider: string | null
  // Set where the user has no say over the agent's route: a profile, a helper, a squad's or a
  // delegated member, a group chat's, one still starting, an archived one.
  managed: boolean
  starting: boolean
  // The chosen provider differs from what its stage runs; options then come from the provider.
  providerChangePending: boolean
  // A task's chat goes to another agent with its task, not here.
  taskId: string | null
  // The mode the next stage starts with, as chosen or as the last stage left it.
  permissionMode: string | null
  // The model and effort picked for the next start while no agent runs; null where none was.
  nextModel: string | null
  nextEffort: string | null
  // The speed tier chosen for it ('default' is Standard); null for Codex's own default.
  nextServiceTier: string | null
  // When the turn under way began, for the list's timer; null when the core does not say.
  turnStartedAt: number | null
  // How the last turn this core saw ended ('completed', 'failed', …); null for none seen.
  lastTurnState: string | null
  // The saved agent it runs as (its copy of the profile's id); null for an agent called as it is.
  profileId: string | null
  // Reading its projects rather than developing in them, and reading only folders of reference:
  // what decides whether it can still be its saved agent's home (model/agents.ts, isHome).
  workspaceReadOnly: boolean
  referencesOnly: boolean
  // A team run's member; the run, not the user, settles its options (model/conversation-options.ts).
  squadRunId: string | null
  // Read-only because its brief says so rather than fenced: its mode stays the user's.
  readOnlyByInstruction: boolean
  // A group chat's member, which the user answers only while it waits on them.
  discussionId: string | null
  // A chat platform conversation the agent answers locked down: it lives on the platform alone.
  locked: boolean
  // The repository the computer lists it under, spelled the one way for a task's chat and others.
  projectGroupPath: string | null
  // The routine whose run made it, reached from the routine rather than the list.
  routineId: string | null
}

function requestOf(value: JsonValue | undefined): ConversationRequest | null {
  const request = recordOrNull(value)
  if (request === null) return null
  const requestId = textOrNull(request['requestId'])
  if (requestId === null) return null
  return {
    requestId: requestId,
    kind: request['kind'] === 'approval' ? 'approval' : 'question',
    tool: textOrNull(request['tool']),
    title: textOf(request['title'], ''),
    decisions: textsOf(request['decisions']),
    async: flagOf(request['async'])
  }
}

export function parseConversation(value: JsonValue | undefined): Conversation | null {
  const record = recordOrNull(value)
  if (record === null) return null
  const id = textOrNull(record['id'])
  const agent = textOrNull(record['agent'])
  if (id === null || agent === null) return null
  const chat = recordOrNull(record['chat'])
  const doing = chat === null ? null : recordOrNull(chat['doing'])
  const lastExit = recordOrNull(record['lastExit'])
  const delegation = recordOrNull(record['delegation'])
  const context = recordOrNull(record['context'])
  const chatOptions = recordOrNull(record['chatOptions'])
  const lastTurn = recordOrNull(record['lastTurn'])
  const turn = chat === null ? null : textOf(chat['turn'], 'idle')
  const profile = recordOrNull(record['profile'])
  const channel = recordOrNull(record['channel'])
  return {
    id: id,
    title: textOf(record['title'], ''),
    agent: agent,
    projectPaths: textsOf(record['projectPaths']),
    sessionId: textOrNull(record['sessionId']),
    updatedAt: numberOf(record['updatedAt'], 0),
    turn: turn === 'running' || turn === 'awaiting' ? turn : turn === null ? null : 'idle',
    betweenTurns: chat !== null && flagOf(chat['betweenTurns']),
    doing: doing === null ? null : textOrNull(doing['title']),
    request: chat === null ? null : requestOf(chat['request']),
    lastExitCode: lastExit === null ? null : numberOrNull(lastExit['code']),
    archived: numberOrNull(record['archivedAt']) !== null,
    helper: textOrNull(record['helperOf']) !== null,
    parentId: textOrNull(record['parentConversationId']),
    delegationOpen: delegation === null ? 0 : numberOf(delegation['open'], 0),
    contextUsed: context === null ? null : numberOrNull(context['used']),
    contextWindow: context === null ? null : numberOrNull(context['window']),
    modelProvider: textOrNull(record['modelProvider']),
    managed: profile !== null || textOrNull(record['helperOf']) !== null || textOrNull(record['squadRunId']) !== null ||
      textOrNull(record['parentConversationId']) !== null || textOrNull(record['discussionId']) !== null || numberOrNull(record['archivedAt']) !== null,
    starting: flagOf(record['starting']),
    providerChangePending: flagOf(record['providerChangePending']),
    taskId: textOrNull(record['taskId']),
    permissionMode: chatOptions === null ? null : textOrNull(chatOptions['permissionMode']),
    nextModel: chatOptions === null ? null : textOrNull(chatOptions['model']),
    nextEffort: chatOptions === null ? null : textOrNull(chatOptions['effort']),
    nextServiceTier: chatOptions === null ? null : textOrNull(chatOptions['serviceTier']),
    turnStartedAt: chat === null ? null : numberOrNull(chat['turnStartedAt']),
    lastTurnState: lastTurn === null ? null : textOrNull(lastTurn['state']),
    profileId: profile === null ? null : textOrNull(profile['id']),
    workspaceReadOnly: flagOf(record['workspaceReadOnly']),
    referencesOnly: textsOf(record['projectPaths']).length === 0 && textsOf(record['referencePaths']).length > 0,
    squadRunId: textOrNull(record['squadRunId']),
    readOnlyByInstruction: flagOf(record['readOnlyByInstruction']),
    discussionId: textOrNull(record['discussionId']),
    // As protocol's isLocked: a channel that is not opened.
    locked: channel !== null && channel['open'] !== true,
    projectGroupPath: textOrNull(record['projectGroupPath']),
    routineId: textOrNull(record['routineId'])
  }
}

// Re-reads a Conversation saved to the offline cache: missing fields from an older build fall back
// to defaults instead of leaving undefined holes.
export function parseCachedConversation(value: JsonValue | undefined): Conversation | null {
  const record = recordOrNull(value)
  if (record === null) return null
  const id = textOrNull(record['id'])
  const agent = textOrNull(record['agent'])
  if (id === null || id.length === 0 || agent === null || agent.length === 0) return null
  const turn = record['turn']
  return {
    id: id,
    title: textOf(record['title'], ''),
    agent: agent,
    projectPaths: textsOf(record['projectPaths']),
    sessionId: textOrNull(record['sessionId']),
    updatedAt: numberOf(record['updatedAt'], 0),
    turn: turn === 'idle' || turn === 'running' || turn === 'awaiting' ? turn : null,
    betweenTurns: flagOf(record['betweenTurns']),
    doing: textOrNull(record['doing']),
    request: requestOf(record['request']),
    lastExitCode: numberOrNull(record['lastExitCode']),
    archived: flagOf(record['archived']),
    helper: flagOf(record['helper']),
    parentId: textOrNull(record['parentId']),
    delegationOpen: numberOf(record['delegationOpen'], 0),
    contextUsed: numberOrNull(record['contextUsed']),
    contextWindow: numberOrNull(record['contextWindow']),
    modelProvider: textOrNull(record['modelProvider']),
    managed: flagOf(record['managed']),
    starting: flagOf(record['starting']),
    providerChangePending: flagOf(record['providerChangePending']),
    taskId: textOrNull(record['taskId']),
    permissionMode: textOrNull(record['permissionMode']),
    nextModel: textOrNull(record['nextModel']),
    nextEffort: textOrNull(record['nextEffort']),
    nextServiceTier: textOrNull(record['nextServiceTier']),
    turnStartedAt: numberOrNull(record['turnStartedAt']),
    lastTurnState: textOrNull(record['lastTurnState']),
    profileId: textOrNull(record['profileId']),
    workspaceReadOnly: flagOf(record['workspaceReadOnly']),
    referencesOnly: flagOf(record['referencesOnly']),
    squadRunId: textOrNull(record['squadRunId']),
    readOnlyByInstruction: flagOf(record['readOnlyByInstruction']),
    discussionId: textOrNull(record['discussionId']),
    locked: flagOf(record['locked']),
    projectGroupPath: textOrNull(record['projectGroupPath']),
    routineId: textOrNull(record['routineId'])
  }
}

// As protocol's conversation-alerts.ts.
export function conversationWaiting(conversation: Conversation): boolean {
  return conversation.sessionId !== null && conversation.turn === 'awaiting'
}

export function conversationAsking(conversation: Conversation): boolean {
  return conversation.sessionId !== null && conversation.turn === 'idle' && conversation.request !== null && conversation.request.async
}

export function conversationWorking(conversation: Conversation): boolean {
  return conversation.delegationOpen > 0 || conversation.turn === 'running' || conversation.turn === 'awaiting'
}

export function conversationCrashed(conversation: Conversation): boolean {
  return conversation.sessionId === null && (conversation.lastExitCode ?? 0) !== 0
}

const AGENT_NAMES: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  pi: 'Pi',
  dsh: 'DeepSeek Harness',
  antigravity: 'Antigravity',
  zcode: 'ZCode',
  kimi: 'Kimi Code',
  gemini: 'Gemini CLI',
  codebuddy: 'CodeBuddy',
  codearts: 'CodeArts',
  trae: 'TRAE CLI',
  omp: 'omp',
  hermes: 'Hermes Agent',
  workbuddy: 'WorkBuddy',
  mcode: 'MiniMax Code',
  qoder: 'Qoder（国际版）',
  qodercn: 'Qoder CN（国内版）',
  kiro: 'Kiro CLI',
  openclaw: 'OpenClaw'
}

// An agent a newer core added shows by its id.
export function agentName(agent: string): string {
  return AGENT_NAMES[agent] ?? agent
}

export function folderName(path: string): string {
  const parts = path.split(/[\\/]/).filter((part: string) => part.length > 0)
  return parts.length > 0 ? parts[parts.length - 1] : path
}

export function where(conversation: Conversation): string {
  const project = conversation.projectPaths.length > 0 ? folderName(conversation.projectPaths[0]) : null
  return project === null ? agentName(conversation.agent) : `${agentName(conversation.agent)} · ${project}`
}

// A path the agent named, shown from the conversation's project; macOS reports /tmp and /var
// under /private.
export function relativePath(text: string, roots: string[]): string {
  let out = text
  for (const root of roots) {
    const trimmed = root.replace(/\/+$/, '')
    for (const prefix of [`/private${trimmed}/`, `${trimmed}/`]) out = out.split(prefix).join('')
  }
  return out
}

export function isCommandRequest(tool: string | null): boolean {
  return /bash|command|shell|terminal|exec/i.test(tool ?? '')
}

export function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60000)
  if (minutes < 1) return say('just_now')
  if (minutes < 60) return say('minutes_ago', minutes)
  if (minutes < 24 * 60) return say('hours_ago', Math.floor(minutes / 60))
  return say('days_ago', Math.floor(minutes / 1440))
}

// Whether a conversation's agent is the user's to change, as on the computer: saved agents, group
// chat members, helpers and squads keep theirs, and a task's chat goes on with its task.
export function handOffable(conversation: Conversation): boolean {
  return conversation.taskId === null && !conversation.managed
}
