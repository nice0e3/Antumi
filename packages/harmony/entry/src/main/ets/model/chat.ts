import type { AgentCommand } from './mentions'
import { flagOf, numberOf, numberOrNull, recordOrNull, recordsOf, textOf, textOrNull, textsOf } from '../link/json'
import type { JsonRecord, JsonValue } from '../link/json'
import { say } from './words'
import { parseCachedFileReferences, parseFileReferences } from './uploaded-files'
import { serviceTiersOf } from './service-tier'
import type { ServiceTier } from './service-tier'
import type { FileReference } from './uploaded-files'

// Core's chat items (packages/protocol/src/chat.ts) as the phone holds them: one flat shape, each
// kind filling its own part, read leniently. An item of a kind this app does not know, or one it
// cannot read, becomes a notice to look on the computer, as the Android app does.

export interface ChatImage {
  id: string
  width: number
  height: number
}

export interface ChatDiff {
  path: string
  change: string
  patch: string
}

export interface ToolCall {
  name: string
  title: string
  description: string | null
  input: string | null
  output: string | null
  // running, done, failed, denied or interrupted
  status: string
  // A command's own result, apart from status: completed or failed, and its exit code.
  execution: string | null
  exitCode: number | null
  background: boolean
  // How long a background command may run before its agent stops it, where the agent set that.
  backgroundLimitMs: number | null
  // While it runs in the background, the chat can stop it on its own (conversations.stopBackground).
  stoppable: boolean
  stopReason: string | null
  diffs: ChatDiff[]
  images: ChatImage[]
  displayName: string | null
  displayServer: string | null
}

export interface ApprovalChoice {
  id: string
  label: string | null
  decision: string
}

export interface Approval {
  requestId: string
  tool: string
  title: string
  detail: string | null
  reason: string | null
  decisions: string[]
  choices: ApprovalChoice[]
  // allowed, allowedForSession, denied or cancelled; null while open.
  resolution: string | null
  runModes: string[]
  // The tool call it asks about, whose input holds the whole command where the title has only its
  // first line; null from an older core.
  toolItemId: string | null
}

export interface QuestionOption {
  id: string | null
  label: string
  description: string | null
}

export interface QuestionEntry {
  id: string
  header: string
  question: string
  multiSelect: boolean
  freeTextField: string | null
  options: QuestionOption[]
}

export interface Question {
  requestId: string
  questions: QuestionEntry[]
  resolution: string | null
  async: boolean
}

export interface TurnEnd {
  // completed, interrupted or failed
  state: string
  error: string | null
  durationMs: number | null
  input: number | null
  output: number | null
  total: number | null
  resumed: boolean
  resumedBy: string | null
}

export interface Notice {
  level: string
  // Core offers to try the turn again; stop: it still runs, silent, and goes first.
  retry: boolean
  retryStops: boolean
}

export interface UsageLimit {
  status: string
  rateLimited?: boolean
  resetsAt: number | null
  autoContinue: boolean
  continueAt: number | null
  continuedAt: number | null
}

export interface Todo {
  content: string
  // pending, in_progress or completed
  status: string
  // How the agent words the step while it is at it; null where it says nothing more.
  activeForm: string | null
}

export interface ChatModel {
  id: string
  label: string
  description: string | null
  // The reasoning efforts it takes; none when it takes none.
  efforts: string[]
  // Codex's speed tiers; null where it lists none.
  serviceTiers: ServiceTier[] | null
}

export interface Queued {
  ref: string
  text: string
  held: boolean
  images: number
}

export interface StageState {
  permissionMode: string | null
  permissionModes: string[]
  model: string | null
  models: ChatModel[]
  effort: string | null
  // The speed tier it runs at ('default' is Standard); null where its model lists none or an older core.
  serviceTier: string | null
  contextUsed: number | null
  contextWindow: number | null
  activity: string | null
  queue: Queued[]
  steerable: boolean
  // The agent's own checklist as the stage last reported it, for the dock while a turn runs.
  todos: Todo[]
  // What a / in the input offers of the agent's own; older cores send none.
  commands: AgentCommand[]
}

export interface ChatItem {
  id: string
  stageId: string
  revision: number
  at: number
  // user, assistant, reasoning, tool, approval, question, turn, notice, usageLimit, todos or state
  kind: string
  // A message's, a notice's or a usage limit's words.
  text: string
  streaming: boolean
  images: ChatImage[]
  // A user message's: submitted or undelivered, as core last knew; null for one it holds no word of.
  delivery: string | null
  tool: ToolCall | null
  approval: Approval | null
  question: Question | null
  turn: TurnEnd | null
  notice: Notice | null
  usageLimit: UsageLimit | null
  todos: Todo[]
  state: StageState | null
  // A user message's file references: the files picked on the phone that it carries.
  references: FileReference[]
}


function blank(id: string, stageId: string, revision: number, at: number, kind: string): ChatItem {
  return {
    id: id, stageId: stageId, revision: revision, at: at, kind: kind, text: '', streaming: false, images: [], delivery: null,
    tool: null, approval: null, question: null, turn: null, notice: null, usageLimit: null, todos: [], state: null, references: []
  }
}

function imagesOf(value: JsonValue | undefined): ChatImage[] {
  const out: ChatImage[] = []
  for (const image of recordsOf(value)) {
    const id = textOrNull(image['id'])
    if (id !== null) out.push({ id: id, width: numberOf(image['width'], 1), height: numberOf(image['height'], 1) })
  }
  return out
}

function todosOf(value: JsonValue | undefined): Todo[] {
  const out: Todo[] = []
  for (const todo of recordsOf(value)) {
    const status = textOf(todo['status'], 'pending')
    out.push({ content: textOf(todo['content'], ''), status: status === 'in_progress' || status === 'completed' ? status : 'pending', activeForm: textOrNull(todo['activeForm']) })
  }
  return out
}

const TOOL_STATUSES = ['running', 'done', 'failed', 'denied', 'interrupted']
const CHAT_KINDS = ['user', 'assistant', 'reasoning', 'tool', 'approval', 'question', 'turn', 'notice', 'usageLimit', 'todos', 'state']

function diffsOf(value: JsonValue | undefined): ChatDiff[] {
  const out: ChatDiff[] = []
  for (const diff of recordsOf(value)) {
    out.push({ path: textOf(diff['path'], ''), change: textOf(diff['change'], 'update'), patch: textOf(diff['patch'], '') })
  }
  return out
}

function toolOf(record: JsonRecord): ToolCall {
  const execution = recordOrNull(record['execution'])
  const display = recordOrNull(record['display'])
  const status = textOf(record['status'], 'done')
  return {
    name: textOf(record['name'], ''),
    title: textOf(record['title'], ''),
    description: textOrNull(record['description']),
    input: textOrNull(record['input']),
    output: textOrNull(record['output']),
    status: TOOL_STATUSES.indexOf(status) >= 0 ? status : 'done',
    execution: execution === null ? null : textOrNull(execution['status']),
    exitCode: execution === null ? null : numberOrNull(execution['exitCode']),
    background: flagOf(record['background']),
    backgroundLimitMs: numberOrNull(record['backgroundLimitMs']),
    stoppable: flagOf(record['stoppable']),
    stopReason: textOrNull(record['stopReason']),
    diffs: diffsOf(record['diffs']),
    images: imagesOf(record['images']),
    displayName: display === null ? null : textOrNull(display['name']),
    displayServer: display === null ? null : textOrNull(display['server'])
  }
}

function cachedToolOf(record: JsonRecord): ToolCall {
  const status = textOf(record['status'], 'done')
  const execution = record['execution']
  return {
    name: textOf(record['name'], ''),
    title: textOf(record['title'], ''),
    description: textOrNull(record['description']),
    input: textOrNull(record['input']),
    output: textOrNull(record['output']),
    status: TOOL_STATUSES.indexOf(status) >= 0 ? status : 'done',
    execution: execution === 'completed' || execution === 'failed' ? execution : null,
    exitCode: numberOrNull(record['exitCode']),
    background: flagOf(record['background']),
    backgroundLimitMs: numberOrNull(record['backgroundLimitMs']),
    stoppable: flagOf(record['stoppable']),
    stopReason: textOrNull(record['stopReason']),
    diffs: diffsOf(record['diffs']),
    images: imagesOf(record['images']),
    displayName: textOrNull(record['displayName']),
    displayServer: textOrNull(record['displayServer'])
  }
}

function approvalOf(record: JsonRecord): Approval | null {
  const requestId = textOrNull(record['requestId'])
  if (requestId === null) return null
  const choices: ApprovalChoice[] = []
  for (const choice of recordsOf(record['choices'])) {
    const id = textOrNull(choice['id'])
    if (id !== null) choices.push({ id: id, label: textOrNull(choice['label']), decision: decisionOf(choice['decision']) })
  }
  const decisions: string[] = []
  for (const decision of textsOf(record['decisions'])) decisions.push(decisionOf(decision))
  const resolution = record['resolution']
  return {
    requestId: requestId,
    tool: textOf(record['tool'], ''),
    title: textOf(record['title'], ''),
    detail: textOrNull(record['detail']),
    reason: textOrNull(record['reason']),
    decisions: decisions,
    choices: choices,
    resolution: resolution === null || resolution === undefined ? null : textOf(resolution, 'cancelled'),
    runModes: textsOf(record['runModes']),
    toolItemId: textOrNull(record['toolItemId'])
  }
}

function decisionOf(value: JsonValue | undefined): string {
  return value === 'allow' || value === 'allowForSession' ? value : 'deny'
}

function questionOf(record: JsonRecord): Question | null {
  const requestId = textOrNull(record['requestId'])
  if (requestId === null) return null
  const questions: QuestionEntry[] = []
  for (const entry of recordsOf(record['questions'])) {
    const options: QuestionOption[] = []
    for (const option of recordsOf(entry['options'])) {
      options.push({ id: textOrNull(option['id']), label: textOf(option['label'], ''), description: textOrNull(option['description']) })
    }
    questions.push({
      id: textOf(entry['id'], ''),
      header: textOf(entry['header'], ''),
      question: textOf(entry['question'], ''),
      multiSelect: flagOf(entry['multiSelect']),
      freeTextField: textOrNull(entry['freeTextField']),
      options: options
    })
  }
  const resolution = record['resolution']
  return {
    requestId: requestId,
    questions: questions,
    resolution: resolution === null || resolution === undefined ? null : textOf(resolution, 'cancelled'),
    async: flagOf(record['async'])
  }
}

function turnOf(record: JsonRecord): TurnEnd {
  const state = textOf(record['state'], 'completed')
  const usage = recordOrNull(record['usage'])
  return {
    state: state === 'interrupted' || state === 'failed' ? state : 'completed',
    error: textOrNull(record['error']),
    durationMs: numberOrNull(record['durationMs']),
    input: usage === null ? null : numberOrNull(usage['input']),
    output: usage === null ? null : numberOrNull(usage['output']),
    total: usage === null ? null : numberOrNull(usage['total']),
    resumed: flagOf(record['resumed']),
    resumedBy: textOrNull(record['resumedBy'])
  }
}

function cachedTurnOf(record: JsonRecord): TurnEnd {
  const state = textOf(record['state'], 'completed')
  return {
    state: state === 'interrupted' || state === 'failed' ? state : 'completed',
    error: textOrNull(record['error']),
    durationMs: numberOrNull(record['durationMs']),
    input: numberOrNull(record['input']),
    output: numberOrNull(record['output']),
    total: numberOrNull(record['total']),
    resumed: flagOf(record['resumed']),
    resumedBy: textOrNull(record['resumedBy'])
  }
}

function modelsOf(value: JsonValue | undefined): ChatModel[] {
  const out: ChatModel[] = []
  for (const model of recordsOf(value)) {
    const id = textOrNull(model['id'])
    if (id !== null) out.push({ id: id, label: textOf(model['label'], id), description: textOrNull(model['description']), efforts: textsOf(model['efforts']), serviceTiers: serviceTiersOf(model['serviceTiers']) })
  }
  return out
}

export function commandsOf(value: JsonValue | undefined): AgentCommand[] {
  const out: AgentCommand[] = []
  for (const command of recordsOf(value)) {
    const name = textOrNull(command['name'])
    if (name === null) continue
    out.push({ name: name, description: textOf(command['description'], ''), argumentHint: textOrNull(command['argumentHint']), skill: command['kind'] === 'skill', inline: flagOf(command['inline']) })
  }
  return out
}

function stateOf(record: JsonRecord): StageState {
  const queue: Queued[] = []
  for (const entry of recordsOf(record['queue'])) {
    queue.push({ ref: textOf(entry['ref'], ''), text: textOf(entry['text'], ''), held: flagOf(entry['held']), images: imagesOf(entry['images']).length })
  }
  const context = recordOrNull(record['context'])
  return {
    permissionMode: textOrNull(record['permissionMode']),
    permissionModes: textsOf(record['permissionModes']),
    model: textOrNull(record['model']),
    models: modelsOf(record['models']),
    effort: textOrNull(record['effort']),
    serviceTier: textOrNull(record['serviceTier']),
    contextUsed: context === null ? null : numberOrNull(context['used']),
    contextWindow: context === null ? null : numberOrNull(context['window']),
    activity: textOrNull(record['activity']),
    queue: queue,
    steerable: flagOf(record['steerable']),
    todos: todosOf(record['todos']),
    commands: commandsOf(record['commands'])
  }
}

function cachedStateOf(record: JsonRecord): StageState {
  const queue: Queued[] = []
  for (const entry of recordsOf(record['queue'])) {
    queue.push({ ref: textOf(entry['ref'], ''), text: textOf(entry['text'], ''), held: flagOf(entry['held']), images: numberOf(entry['images'], 0) })
  }
  const commands: AgentCommand[] = []
  for (const command of recordsOf(record['commands'])) {
    const name = textOrNull(command['name'])
    if (name === null) continue
    commands.push({ name: name, description: textOf(command['description'], ''), argumentHint: textOrNull(command['argumentHint']), skill: flagOf(command['skill']), inline: flagOf(command['inline']) })
  }
  return {
    permissionMode: textOrNull(record['permissionMode']),
    permissionModes: textsOf(record['permissionModes']),
    model: textOrNull(record['model']),
    models: modelsOf(record['models']),
    effort: textOrNull(record['effort']),
    serviceTier: textOrNull(record['serviceTier']),
    contextUsed: numberOrNull(record['contextUsed']),
    contextWindow: numberOrNull(record['contextWindow']),
    activity: textOrNull(record['activity']),
    queue: queue,
    steerable: flagOf(record['steerable']),
    todos: todosOf(record['todos']),
    commands: commands
  }
}

// null for what has no id or stage: it cannot be placed or replaced, and is dropped.
export function parseChatItem(value: JsonValue | undefined): ChatItem | null {
  const record = recordOrNull(value)
  if (record === null) return null
  const id = textOrNull(record['id'])
  const stageId = textOrNull(record['stageId'])
  if (id === null || stageId === null) return null
  const revision = numberOf(record['revision'], 0)
  const at = numberOf(record['at'], 0)
  const kind = textOf(record['kind'], '')
  const item = blank(id, stageId, revision, at, kind)
  if (kind === 'user') {
    item.text = textOf(record['text'], '')
    item.images = imagesOf(record['images'])
    item.delivery = textOrNull(record['delivery'])
    item.references = parseFileReferences(record['references'])
  } else if (kind === 'assistant' || kind === 'reasoning') {
    item.text = textOf(record['text'], '')
    item.streaming = flagOf(record['streaming'])
  } else if (kind === 'tool') {
    item.tool = toolOf(record)
  } else if (kind === 'approval') {
    item.approval = approvalOf(record)
  } else if (kind === 'question') {
    item.question = questionOf(record)
  } else if (kind === 'turn') {
    item.turn = turnOf(record)
  } else if (kind === 'notice') {
    const level = textOf(record['level'], 'info')
    const action = recordOrNull(record['action'])
    item.text = textOf(record['text'], '')
    item.notice = {
      level: level === 'warning' || level === 'error' ? level : 'info',
      retry: action !== null && action['kind'] === 'retryTurn',
      retryStops: action !== null && flagOf(action['stop'])
    }
  } else if (kind === 'usageLimit') {
    const status = textOf(record['status'], 'cancelled')
    item.text = textOf(record['message'], '')
    item.usageLimit = {
      status: status === 'waiting' || status === 'retrying' || status === 'continued' ? status : 'cancelled',
      rateLimited: flagOf(record['rateLimited']),
      resetsAt: numberOrNull(record['resetsAt']),
      autoContinue: flagOf(record['autoContinue']),
      continueAt: numberOrNull(record['continueAt']),
      continuedAt: numberOrNull(record['continuedAt'])
    }
  } else if (kind === 'todos') {
    item.todos = todosOf(record['todos'])
  } else if (kind === 'state') {
    item.state = stateOf(record)
  }
  const unreadable = (kind === 'approval' && item.approval === null) || (kind === 'question' && item.question === null)
  const known = CHAT_KINDS.indexOf(kind) >= 0
  if (!known || unreadable) {
    const placeholder = blank(id, stageId, revision, at, 'notice')
    placeholder.text = say('unsupported_item')
    placeholder.notice = { level: 'info', retry: false, retryStops: false }
    return placeholder
  }
  return item
}

// Re-reads a ChatItem saved to the offline cache: missing fields from an older build fall back to
// defaults, and an unknown kind or a missing kind-specific record is dropped.
export function parseCachedChatItem(value: JsonValue | undefined): ChatItem | null {
  const record = recordOrNull(value)
  if (record === null) return null
  const id = textOrNull(record['id'])
  const stageId = textOrNull(record['stageId'])
  const kind = textOf(record['kind'], '')
  if (id === null || id.length === 0 || stageId === null || stageId.length === 0 || CHAT_KINDS.indexOf(kind) < 0) return null
  const item = blank(id, stageId, numberOf(record['revision'], 0), numberOf(record['at'], 0), kind)
  if (kind === 'user') {
    item.text = textOf(record['text'], '')
    item.images = imagesOf(record['images'])
    item.delivery = textOrNull(record['delivery'])
    item.references = parseCachedFileReferences(record['references'])
  } else if (kind === 'assistant' || kind === 'reasoning') {
    item.text = textOf(record['text'], '')
    item.streaming = flagOf(record['streaming'])
  } else if (kind === 'tool') {
    const tool = recordOrNull(record['tool'])
    if (tool === null) return null
    item.tool = cachedToolOf(tool)
  } else if (kind === 'approval') {
    const approval = recordOrNull(record['approval'])
    item.approval = approval === null ? null : approvalOf(approval)
    if (item.approval === null) return null
  } else if (kind === 'question') {
    const question = recordOrNull(record['question'])
    item.question = question === null ? null : questionOf(question)
    if (item.question === null) return null
  } else if (kind === 'turn') {
    const turn = recordOrNull(record['turn'])
    if (turn === null) return null
    item.turn = cachedTurnOf(turn)
  } else if (kind === 'notice') {
    const notice = recordOrNull(record['notice'])
    if (notice === null) return null
    const level = textOf(notice['level'], 'info')
    item.text = textOf(record['text'], '')
    item.notice = {
      level: level === 'warning' || level === 'error' ? level : 'info',
      retry: flagOf(notice['retry']),
      retryStops: flagOf(notice['retryStops'])
    }
  } else if (kind === 'usageLimit') {
    const limit = recordOrNull(record['usageLimit'])
    if (limit === null) return null
    const status = textOf(limit['status'], 'cancelled')
    item.text = textOf(record['text'], '')
    item.usageLimit = {
      status: status === 'waiting' || status === 'retrying' || status === 'continued' ? status : 'cancelled',
      rateLimited: flagOf(limit['rateLimited']),
      resetsAt: numberOrNull(limit['resetsAt']),
      autoContinue: flagOf(limit['autoContinue']),
      continueAt: numberOrNull(limit['continueAt']),
      continuedAt: numberOrNull(limit['continuedAt'])
    }
  } else if (kind === 'todos') {
    item.todos = todosOf(record['todos'])
  } else if (kind === 'state') {
    const state = recordOrNull(record['state'])
    if (state === null) return null
    item.state = cachedStateOf(state)
  }
  return item
}

export function parseChatItems(value: JsonValue | undefined): ChatItem[] {
  const out: ChatItem[] = []
  if (!Array.isArray(value)) return out
  for (const raw of value) {
    const item = parseChatItem(raw)
    if (item !== null) out.push(item)
  }
  return out
}

// How a client keeps a chat as pages and notifications come in (protocol's chat-merge.ts). Item
// ids are unique within their stage only.
export function chatItemKey(item: ChatItem): string {
  return `${item.stageId}/${item.id}`
}

// A known item is replaced where it stands, a new one goes last: core sends items in order.
export function mergeChatItems(current: ChatItem[], incoming: ChatItem[]): ChatItem[] {
  const next = current.slice()
  const index = new Map<string, number>()
  next.forEach((item: ChatItem, position: number) => index.set(chatItemKey(item), position))
  for (const item of incoming) {
    const position = index.get(chatItemKey(item))
    if (position === undefined) {
      index.set(chatItemKey(item), next.length)
      next.push(item)
    } else {
      next[position] = item
    }
  }
  return next
}

// A stage sent whole takes the place of the one held; null when the stage is not held.
export function replaceChatStage(current: ChatItem[], stageId: string, items: ChatItem[]): ChatItem[] | null {
  const first = current.findIndex((item: ChatItem) => item.stageId === stageId)
  if (first < 0) return null
  const rest = current.slice(first).filter((item: ChatItem) => item.stageId !== stageId)
  return current.slice(0, first).concat(items, rest)
}

// An older page goes in front; anything it shares with what is held keeps the newer copy.
export function prependChatItems(current: ChatItem[], older: ChatItem[]): ChatItem[] {
  const held = new Set<string>(current.map(chatItemKey))
  return older.filter((item: ChatItem) => !held.has(chatItemKey(item))).concat(current)
}

// Without a stage (an older core), the id alone decides.
export function appendChatText(items: ChatItem[], stageId: string | null, itemId: string, text: string): ChatItem[] {
  return items.map((item: ChatItem) => {
    if (item.id !== itemId || (stageId !== null && item.stageId !== stageId) || (item.kind !== 'assistant' && item.kind !== 'reasoning')) return item
    const grown = blank(item.id, item.stageId, item.revision, item.at, item.kind)
    grown.text = item.text + text
    grown.streaming = item.streaming
    return grown
  })
}

// The stage's own state item says which modes and models it offers now.
export function latestState(items: ChatItem[]): StageState | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const state = items[i].state
    if (items[i].kind === 'state' && state !== null) return state
  }
  return null
}

// What the options show, as the desktop's bar: a running agent's own; with none running, what
// the next start takes, picked since or as the last stage left it. A model picked since takes its
// own default effort unless one was picked for it too.
export interface ShownOptions {
  permissionMode: string | null
  model: string | null
  effort: string | null
  // As the effort: null where the model lists no tiers, else 'default' (Standard) unless chosen.
  serviceTier: string | null
}

export interface NextStart {
  running: boolean
  permissionMode: string | null
  model: string | null
  effort: string | null
  serviceTier: string | null
}

export function shownOptions(state: StageState, next: NextStart): ShownOptions {
  if (next.running) return { permissionMode: state.permissionMode, model: state.model, effort: state.effort, serviceTier: state.serviceTier }
  const model = next.model ?? state.model
  const changed = next.model !== null && next.model !== state.model
  const effort = next.effort ?? (changed ? null : state.effort)
  const serviceTier = next.serviceTier ?? (changed ? null : state.serviceTier)
  return { permissionMode: next.permissionMode ?? state.permissionMode, model: model, effort: effort, serviceTier: serviceTier }
}

// The call an approval asks about, where this chat holds it.
export function approvalTool(items: ChatItem[], item: ChatItem): ToolCall | null {
  const id = item.approval !== null ? item.approval.toolItemId : null
  if (id === null) return null
  const found = items.find((each: ChatItem) => each.tool !== null && each.id === id && each.stageId === item.stageId)
  return found !== undefined ? found.tool : null
}

// The request the chat waits on, newest first: an approval, or a question that holds the turn.
export function openRequest(items: ChatItem[]): ChatItem | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.approval !== null && item.approval.resolution === null) return item
    if (item.question !== null && item.question.resolution === null && !item.question.async) return item
  }
  return null
}
