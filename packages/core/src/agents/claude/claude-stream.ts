import { ClaudeTokenUsage, claudeMetering, withoutCost } from '../../model-metering'
import type { ChatModelRequest, FileRewind, ModelMetering } from '@antumi/protocol'
import { createRequestDraft, finalizeRequestDraft, recordOutput, recordToolOutput, recordVisibleText, visibleOutputTokens, type RequestDraft } from '../../turn-requests'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { addedPatch, browserToolKind, ChatPermissionMode, CONTEXT_COMPACTED, editPatch, offersServiceTier, RESERVED_MCP_SERVER_NAME, takeImageMarkers, toolImagePath, type ChatCommand, type ChatDiff, type ChatImage, type ChatModel, type ChatOption, type ChatTurnActivity, type ChatTurnState } from '@antumi/protocol'
import { offeredCommand } from '../../agent-commands'
import { claudeBashRules, claudeChoices, claudeGrants } from '../../approval-choices'
import { describeBrowserTool, showBrowserInput } from '../../browser-tools'
import { keepImageBlocks, markKeptImages, stripImageBytes } from '../../image-frames'
import { AntumiRequests } from '../../antumi-requests'
import { messageText, type ChatAnswer, type ChatDriver, type ChatImageFile, type ChatOutgoing, type ChatRecord, type ChatStageOptions, type StageMessage } from '../../chat-driver'
import { ChatItems, clip, type UsageLimitHit } from '../../chat-items'
import { ChatQueue } from '../../chat-queue'
import { StageState } from '../../chat-stage-state'
import { CLAUDE_TASK_TOOLS, ClaudeTasks } from './claude-tasks'
import { CLAUDE_1M_CONTEXT, parseClaudeModelId } from '../../provider-request'
import { Rejection } from '../../rejection'
import { loggedRefusal, rateLimitReport, refusalResetsAt, usageLimitText } from './claude-usage'
import { mergeUsageReports, type UsageReport } from '../../usage-source'

// Claude Code's stream-json protocol (`claude -p --input-format stream-json --output-format
// stream-json`), as Claude Code 2.1.282 speaks it. It is only partly documented, so every frame is
// read loosely and anything unrecognized is ignored rather than trusted.

const INIT_ID = 'antumi-init'
const SETTINGS_ID = 'antumi-settings'
// Turns fast mode to the tier the stage was started with, once initialize tells where it stands.
const FAST_MODE_ID = 'antumi-fast-mode'
// Fast mode reports only that it waits for an opt-in until a client opts in: only then does
// initialize tell whether the account may use it. The start opts in (OPT_IN_ID) and asks again
// (CHECK_PREFIX), as a switch to Fast does; FAST_MODE_ID then sets what the user chose.
const FAST_OPT_IN_ID = 'antumi-fast-opt-in'
const FAST_CHECK_PREFIX = 'antumi-fast-check-'
const FAST_OPT_IN = 'sdk_opt_in_required'
const INTERRUPT_PREFIX = 'antumi-interrupt-'
const SUGGESTIONS_PREFIX = 'antumi-suggestions-'
const OPTION_PREFIX = 'antumi-option-'
const STOP_PREFIX = 'antumi-stop-'
const REWIND_PREFIX = 'antumi-rewind-'
const MAX_PATCH = 50_000
// The API's limit for one image; the store takes twice that.
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
// Calls that are Claude Code's own machinery, or that another item already shows: no tool card.
// A plan kept for later: the tasks it builds on are unfinished, so it is not to be carried out now.
const PLAN_SAVED = 'The plan is saved to the task for later: the tasks it builds on are not done yet. Do not implement it or revise it now. Reply with one short line and end your turn.'
// A plan sent back carries the user's note after this; without one, the default asks for a revision.
const KEEP_PLANNING = 'Keep planning. '
const REVISE_PLAN = 'Keep planning: revise the plan and present it again.'
const DECLINED_CALL = 'The user declined this tool call.'
export const HIDDEN_TOOLS: ReadonlySet<string> = new Set(['AskUserQuestion', 'ToolSearch', ...CLAUDE_TASK_TOOLS])
const FILE_TOOLS: ReadonlySet<string> = new Set(['Write', 'Edit', 'MultiEdit'])
// Plan mode drafts its plan in a file of its own (~/.claude/plans/<name>.md) before proposing it.
const PLAN_FILE = /\/plans\/[^/]+\.md$/
// Claude Code's permission modes by Antumi's names for them; manual is what newer versions call default.
const PERMISSION_MODES: Record<string, string> = {
  default: 'ask',
  manual: 'ask',
  acceptEdits: 'acceptEdits',
  plan: 'plan',
  auto: 'auto',
  bypassPermissions: 'bypass'
}
// And back: the mode set_permission_mode takes for each of Antumi's names.
export const CLAUDE_MODE_NAMES: Record<string, string> = {
  ask: 'default',
  acceptEdits: 'acceptEdits',
  plan: 'plan',
  auto: 'auto',
  bypass: 'bypassPermissions'
}
const CHOSEN: Record<string, string> = { allowed: 'allow', allowedForSession: 'allowForSession', denied: 'deny' }

const Head = z.looseObject({ type: z.string() })
const SuggestionFrame = z.looseObject({ suggestion: z.string() })
const Block = z.looseObject({
  type: z.string(),
  text: z.string().optional(),
  thinking: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
  input: z.unknown().optional(),
  tool_use_id: z.string().optional(),
  content: z.unknown().optional(),
  is_error: z.boolean().optional()
})
type Block = z.infer<typeof Block>
const Blocks = z.array(z.unknown()).transform((blocks) => blocks.flatMap((block) => {
  const parsed = Block.safeParse(block)
  return parsed.success ? [parsed.data] : []
}))
const Subagent = z.string().nullish()
const SystemFrame = z.looseObject({
  subtype: z.string().optional(),
  session_id: z.string().optional(),
  model: z.string().optional(),
  permissionMode: z.string().optional(),
  // task_summary: what the agent is doing right now, null once it stops.
  detail: z.string().nullish(),
  // compact_boundary: how much of the context the summary left filled.
  compact_metadata: z.looseObject({ post_tokens: z.number().optional() }).optional().catch(undefined),
  skills: z.array(z.string()).optional().catch(undefined),
  fast_mode_state: z.string().optional(),
  fast_mode_disabled_reason: z.string().optional(),
  // init: the MCP servers and how starting each went; dynamic ones came in --mcp-config, from Antumi.
  mcp_servers: z.array(z.looseObject({ name: z.string(), status: z.string().optional(), source: z.string().optional() }).catch({ name: '' })).optional().catch(undefined)
})

// The servers Antumi handed Claude that did not start, Antumi's own aside: the user's.
function unreachableMcp(servers: z.infer<typeof SystemFrame>['mcp_servers']) {
  return (servers ?? []).filter((server) => server.status === 'failed' && server.source === 'dynamic' && server.name && server.name !== RESERVED_MCP_SERVER_NAME)
}
// What the CLI says of work it keeps in the background: a task started (a command run with
// run_in_background is local_bash, a subagent local_agent), and one done, with how it ended.
const TaskFrame = z.looseObject({
  subtype: z.string(),
  task_id: z.string(),
  tool_use_id: z.string().optional(),
  task_type: z.string().optional(),
  is_backgrounded: z.boolean().optional(),
  status: z.string().optional(),
  summary: z.string().optional()
})
type BackgroundKind = 'subagent' | 'command'
// How the CLI words a background command it stopped for running past its time limit (2.1.288); a
// stop by the agent, or by the session ending, gives only the command.
const TIME_LIMIT = /reaching its background time limit/
const ModelRow = z.looseObject({
  value: z.string(),
  resolvedModel: z.string().nullish(),
  defaultValue: z.string().nullish(),
  displayName: z.string().nullish(),
  description: z.string().nullish(),
  supportedEffortLevels: z.array(z.string()).catch([]).optional(),
  supportsAutoMode: z.boolean().optional(),
  supportsFastMode: z.boolean().optional()
})
type ModelRow = z.infer<typeof ModelRow>
const CommandRow = z.looseObject({ name: z.string().min(1), description: z.string().nullish(), argumentHint: z.string().nullish() })
const InitResponse = z.looseObject({
  current_permission_mode: z.string().optional(),
  models: z.array(z.unknown()).catch([]).optional(),
  commands: z.array(z.unknown()).catch([]).optional(),
  // 'on' | 'cooldown' | 'off', and why it is off: FAST_OPT_IN until a client opts in.
  fast_mode_state: z.string().optional(),
  fast_mode_disabled_reason: z.string().optional()
})
// How fast mode stands, as initialize, a turn's system/init and its result report it.
const FastReport = z.looseObject({ fast_mode_state: z.string().optional(), fast_mode_disabled_reason: z.string().optional() })
// The CLI's word that its commands changed, as skills and plugins load.
const CommandsChanged = z.looseObject({ subtype: z.literal('commands_changed'), commands: z.array(z.unknown()).catch([]) })
const SettingsResponse = z.looseObject({ effective: z.looseObject({ effortLevel: z.string().nullish() }).optional() })
const Usage = ClaudeTokenUsage
// Fast mode as a speed tier beside the implicit Standard ('default'), on a model that has it;
// worded in English as Codex words its own tiers.
const FAST_TIER = { id: 'fast', name: 'Fast', description: 'Faster output at a higher usage cost' }

const StreamFrame = z.looseObject({
  parent_tool_use_id: Subagent,
  ttft_ms: z.number().nonnegative().optional().catch(undefined),
  event: z.looseObject({
    type: z.string(),
    index: z.number().optional(),
    message: z.looseObject({ id: z.string() }).optional(),
    content_block: Block.optional(),
    // message_delta's delta (stop_reason) has no type; its usage holds the request's final counts.
    delta: z.looseObject({ type: z.string().optional(), text: z.string().optional(), thinking: z.string().optional() }).optional(),
    usage: Usage.optional().catch(undefined)
  })
})
// Claude Code's own names for the MCP tools a message calls, by call id: "Get issue" from "Atlassian".
const ToolUseMeta = z.array(z.looseObject({
  id: z.string(),
  display_name: z.string().optional(),
  server_display_name: z.string().optional()
})).catch([])
const AssistantFrame = z.looseObject({
  parent_tool_use_id: Subagent,
  message: z.looseObject({ id: z.string(), model: z.string().optional(), content: Blocks.catch([]), usage: Usage.optional().catch(undefined) }),
  tool_use_meta: ToolUseMeta.optional()
})
const UserFrame = z.looseObject({
  parent_tool_use_id: Subagent,
  isReplay: z.boolean().optional(),
  message: z.looseObject({ content: z.union([z.string(), Blocks]).catch('') }),
  tool_use_result: z.unknown().optional()
})
// What the CLI adds to an Agent call's result: at once, that the subagent runs in the background
// (async_launched); when it reports back, its report and what it took to write it.
const SubagentResult = z.looseObject({
  status: z.string().optional(),
  isAsync: z.boolean().optional(),
  content: Blocks.optional().catch(undefined),
  totalToolUseCount: z.number().optional(),
  totalTokens: z.number().optional(),
  totalDurationMs: z.number().optional()
})
const SUBAGENT_TOOLS: ReadonlySet<string> = new Set(['Agent', 'Task'])
// The hand-back's report is framed and indented by the CLI; the report itself is what shows.
export const HAND_BACK = /^\[Subagent hand-back\][\s\S]*?The report follows:\n/
const ResultFrame = z.looseObject({
  subtype: z.string().optional(),
  is_error: z.boolean().optional(),
  result: z.string().nullish(),
  terminal_reason: z.string().nullish(),
  errors: z.array(z.string()).nullish().catch(null),
  duration_ms: z.number().nullish(),
  // How many model requests the turn made; none for a turn the CLI started and found nothing in.
  num_turns: z.number().nullish(),
  // What the whole turn sent and received, cached input included.
  usage: Usage.optional().catch(undefined),
  // How many subagents have finished so far, over the whole session: the CLI does not always hand
  // a background subagent's report back as a frame, so this count is what says one is done.
  subagent_stats: z.looseObject({ completed: z.number().optional() }).optional().catch(undefined),
  // Every model the turn used, the main one and any the CLI ran for itself.
  modelUsage: z.record(z.string(), z.looseObject({ contextWindow: z.number().optional() })).optional().catch(undefined)
})
const Input = z.record(z.string(), z.unknown()).catch({})
const ControlRequest = z.looseObject({
  request_id: z.string(),
  request: z.looseObject({
    subtype: z.string(),
    tool_name: z.string().optional(),
    input: Input.optional(),
    tool_use_id: z.string().optional(),
    description: z.string().optional(),
    // Set when the call is inside a subagent: the subagent's id, which for the Agent tool is its
    // task id. Absent for the main thread.
    agent_id: z.string().optional(),
    // Why Claude asks: the rule or check the call ran into.
    decision_reason: z.string().nullish().catch(null),
    permission_suggestions: z.array(z.unknown()).catch([]).optional()
  })
})
const ControlResponse = z.looseObject({
  response: z.looseObject({
    subtype: z.string(),
    request_id: z.string(),
    error: z.string().optional(),
    response: z.unknown().optional()
  })
})
const ControlCancel = z.looseObject({ request_id: z.string() })
const Answered = z.looseObject({
  behavior: z.string(),
  // A denial that also stops the turn.
  interrupt: z.boolean().optional(),
  message: z.string().optional(),
  updatedInput: Input.optional(),
  updatedPermissions: z.array(z.unknown()).optional()
})
const OutgoingUser = z.looseObject({ message: z.looseObject({ content: z.string() }), uuid: z.string().optional() })
const FilesRewound = z.looseObject({ canRewind: z.boolean(), filesChanged: z.array(z.string()).optional(), insertions: z.number().optional(), deletions: z.number().optional(), error: z.string().optional() })
const Questions = z.array(z.looseObject({
  question: z.string(),
  header: z.string().optional(),
  multiSelect: z.boolean().optional(),
  options: z.array(z.looseObject({ label: z.string(), description: z.string().optional() })).catch([])
})).catch([])
const Hunk = z.looseObject({
  oldStart: z.number(),
  oldLines: z.number(),
  newStart: z.number(),
  newLines: z.number(),
  lines: z.array(z.string())
})
const EditResult = z.looseObject({ type: z.string().optional(), structuredPatch: z.array(Hunk).catch([]).optional() })

type Pending = {
  kind: 'approval' | 'question'
  tool: string
  itemId: string
  toolItemId: string | null
  input: Record<string, unknown>
  suggestions: unknown[]
  // The subagent the call runs in, when it runs in one; null on the main thread.
  agentId: string | null
}

function modelRows(value: unknown): ModelRow[] {
  return (Array.isArray(value) ? value : []).flatMap((row) => {
    const parsed = ModelRow.safeParse(row)
    return parsed.success ? [parsed.data] : []
  })
}

// A provider's models as catalog rows. The API names a model without the [1m] the CLI is told it
// by, so that is what a turn reports; the provider's default stands for the CLI's own.
function providerRows(models: readonly ChatModel[]): ModelRow[] {
  const rows = models.map((model) => ({ value: model.id, resolvedModel: parseClaudeModelId(model.id).id, displayName: model.label, description: model.description, supportedEffortLevels: [...model.efforts], supportsAutoMode: false }))
  const fallback = models.find((model) => model.isDefault) ?? models[0]
  return fallback ? [...rows, { value: 'default', resolvedModel: parseClaudeModelId(fallback.id).id, defaultValue: fallback.id }] : rows
}

// Names with a leading __ are the CLI's own plumbing, not for a person to type.
function commandRows(value: unknown, skillNames?: ReadonlySet<string>): ChatCommand[] {
  return (Array.isArray(value) ? value : []).flatMap((row) => {
    const parsed = CommandRow.safeParse(row)
    if (!parsed.success || parsed.data.name.startsWith('__')) return []
    const command = offeredCommand(parsed.data.name, parsed.data.description, parsed.data.argumentHint)
    return [skillNames?.has(command.name) ? { ...command, kind: 'skill' } : command]
  })
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function firstLine(value: string, max = 200): string {
  const [line = ''] = value.split('\n')
  const more = line.length > max || value.includes('\n')
  return more ? `${line.slice(0, max)}…` : line
}

// One line saying what a call does, for the tool card and the approval asking about it.
export function describeClaudeTool(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case 'Bash':
    case 'Monitor':
      return firstLine(str(input.command) ?? '')
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
      return str(input.file_path) ?? ''
    case 'NotebookEdit':
      return str(input.notebook_path) ?? ''
    case 'Glob':
    case 'Grep':
      return [str(input.pattern), str(input.path)].filter(Boolean).join(' · ')
    case 'WebFetch':
      return str(input.url) ?? ''
    case 'WebSearch':
      return str(input.query) ?? ''
    case 'Task':
    case 'Agent':
      return str(input.description) ?? ''
    case 'TodoWrite':
      return Array.isArray(input.todos) ? `${input.todos.length} 项` : ''
    case 'ExitPlanMode':
      return '计划'
    default: {
      const browser = browserToolKind(name)
      if (browser) return describeBrowserTool(browser, input)
      const first = Object.values(input).find((value) => typeof value === 'string')
      return typeof first === 'string' ? firstLine(first) : ''
    }
  }
}

// Calls that run a shell command: Bash, and Monitor, which watches one in the background and hands
// the agent each line it prints.
export const COMMAND_TOOLS: ReadonlySet<string> = new Set(['Bash', 'Monitor'])

// How long a background command may run before the CLI stops it, where the agent set a limit: a
// Bash call sent to the background, by its timeout; a Monitor, always in the background, by its own.
function backgroundLimit(name: string, input: Record<string, unknown>): { backgroundLimitMs?: number } {
  const limit = name === 'Bash' && input.run_in_background === true ? input.timeout : name === 'Monitor' ? input.timeout_ms : undefined
  return typeof limit === 'number' && limit > 0 ? { backgroundLimitMs: Math.round(limit) } : {}
}

// The input worth showing beside the title; file tools show a diff instead.
export function inputText(name: string, input: Record<string, unknown>): string | null {
  if (COMMAND_TOOLS.has(name)) return str(input.command)
  if (name === 'ExitPlanMode') return str(input.plan)
  if (['Read', 'Write', 'Edit', 'MultiEdit', 'Glob', 'Grep', 'WebFetch', 'WebSearch'].includes(name)) return null
  const browser = browserToolKind(name)
  if (browser && !showBrowserInput(browser)) return null
  return Object.keys(input).length ? clip(JSON.stringify(input, null, 2), 4000) : null
}

export function inputDiffs(name: string, input: Record<string, unknown>): ChatDiff[] {
  const path = str(input.file_path)
  if (!path) return []
  if (name === 'Write') {
    return [{ path, change: 'add', patch: clip(addedPatch(String(input.content ?? '')), MAX_PATCH) }]
  }
  if (name === 'Edit') {
    return [{ path, change: 'update', patch: clip(editPatch(String(input.old_string ?? ''), String(input.new_string ?? '')), MAX_PATCH) }]
  }
  if (name === 'MultiEdit' && Array.isArray(input.edits)) {
    const patch = input.edits
      .map((edit) => Input.parse(edit))
      .map((edit) => editPatch(String(edit.old_string ?? ''), String(edit.new_string ?? '')))
      .join('\n')
    return [{ path, change: 'update', patch: clip(patch, MAX_PATCH) }]
  }
  return []
}

// The hunks Claude Code applied, when the tool result carries them: better than the input's guess.
export function resultDiffs(previous: ChatDiff[], raw: unknown): ChatDiff[] {
  const parsed = EditResult.safeParse(raw)
  const hunks = parsed.success ? (parsed.data.structuredPatch ?? []) : []
  const [first] = previous
  if (!first || hunks.length === 0) return previous
  const patch = hunks.map((hunk) => `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@\n${hunk.lines.join('\n')}`).join('\n')
  const change = parsed.data?.type === 'create' ? 'add' : 'update'
  return [{ path: first.path, change, patch: clip(patch, MAX_PATCH) }]
}

// A result's text, and the images it names (see imageMarker) or that were just kept from its bytes.
// An image block neither names (a Read of a picture, which the chat shows from its file) shows as a
// placeholder, since its bytes are not kept.
export function toolResult(content: unknown, kept: readonly ChatImage[] = []): { text: string; images: ChatImage[] } {
  if (typeof content === 'string') return takeImageMarkers(content)
  if (!Array.isArray(content)) return { text: '', images: [] }
  const blocks = content.map((block) => Block.safeParse(block)).flatMap((parsed) => (parsed.success ? [parsed.data] : []))
  const taken = takeImageMarkers(blocks.map((block) => (block.type === 'image' ? '' : (block.text ?? ''))).filter(Boolean).join('\n'))
  const images = [...taken.images, ...kept]
  const pictures = blocks.filter((block) => block.type === 'image').length
  const unnamed = Math.max(0, pictures - images.length)
  const text = [taken.text, ...Array.from({ length: unnamed }, () => '[图片]')].filter(Boolean).join('\n')
  return { text, images }
}

function resultText(content: unknown): string {
  return toolResult(content).text
}

export class ClaudeStream implements ChatDriver {
  readonly items: ChatItems
  private readonly antumi: AntumiRequests
  private initSent = false
  private initialized = false
  private modelsListed = false
  private initError: string | null = null
  private exited = false
  private sessionId: string | null
  // resumed: the turn began on its own, when background work reported, not from a message.
  // uuid: Claude's id for the turn's latest message, where a fork of the session can stop.
  private turn: { ref: string; assistant: string | null; resumed?: boolean; resumedBy?: BackgroundKind; uuid?: string } | null = null
  private turnsSeen = 0
  private resumes = 0
  // The CLI's background tasks still out, by task id: the call that started each, and its kind.
  private readonly backgroundTasks = new Map<string, { toolUseId: string | null; kind: BackgroundKind }>()
  // Background tasks the user asked to stop, by the request that asked: one that then reports
  // stopped was stopped by them.
  private readonly stopsAsked = new Map<string, string>()
  private stops = 0
  // The checkpoint each message named as it went out, by its ref, and the answers to rewind_files.
  private readonly checkpoints = new Map<string, string>()
  private readonly fileRewinds = new Map<string, FileRewind>()
  private rewinds = 0
  // What reported back, in order, each opening a turn of the CLI's own.
  private reported: BackgroundKind[] = []
  // Output tokens of the running turn's messages so far, for the working line.
  private turnOutput = 0
  private readonly modelRequests = new Map<string, { model: string | null; input: number }>()
  private turnMetering: ModelMetering | undefined
  // Subagents settled as finished, whether by their own report or by the CLI's count, and the last
  // thing each said while it worked (its frames come with parent_tool_use_id), which stands as its
  // report when no hand-back frame does.
  private agentsCompleted = 0
  private readonly subagentText = new Map<string, string>()
  private readonly pending = new Map<string, Pending>()
  // Control requests Antumi does not handle, still owed an error reply.
  private readonly unanswered = new Set<string>()
  private readonly denied = new Set<string>()
  // Calls with no tool card of their own (see HIDDEN_TOOLS), and plan mode's drafts of its plan,
  // which the plan it proposes shows in full.
  private readonly hiddenCalls = new Set<string>()
  private readonly planDrafts = new Set<string>()
  // Images a tool result carried in its bytes and the store took, by tool_use_id, until the log
  // names them instead (withKeptImages).
  private readonly keptImages = new Map<string, ChatImage[]>()
  // The user asked the running turn to stop: calls that fail from here on were cut short.
  private stopping = false
  // Blocks of each API message seen as complete frames, and the streamed text items they finish.
  private readonly blockCounts = new Map<string, number>()
  private readonly streaming = new Map<string, string[]>()
  private streamMessage: string | null = null
  private lastApiRetryAt: number | null = null
  private readonly requestDrafts = new Map<string, RequestDraft>()
  private sawStreamEvents = false
  private turnRequests: Array<{ turn: string; requests: ChatModelRequest[] }> = []
  private interrupts = 0
  private results = 0
  private messages: StageMessage[] = []
  // The usage limit Claude Code last refused a request on, until a turn ends.
  private refused: { resetsAt: number | null } | null = null
  // Rate limits reported since the host last took them.
  private usage: UsageReport | null = null
  private readonly state: StageState
  private readonly queue = new ChatQueue()
  private readonly tasks = new ClaudeTasks()
  private settingsSent = false
  // What the stage runs: the CLI's model catalog, the model it reports, and its context window.
  private catalog: ModelRow[] = []
  private commands: ChatCommand[] = []
  private skillNames = new Set<string>()
  private reportedModel: string | null = null
  private contextWindow: number | null = null
  private permissionMode: string | null = null
  private effort: string | null = null
  // Fast mode as last reported or switched; null before initialize answers.
  private serviceTier: 'default' | 'fast' | null = null
  // Why the account cannot use fast mode, as last reported; null where nothing said it cannot.
  // Any reason but the missing opt-in hides the tier, one the CLI adds later included.
  private fastBlocked: string | null = null
  // The start's opt-in to learn that, owed, sent or answered.
  private fastCheck: 'owed' | 'sent' | 'done' | null = null
  private fastChecks = 0
  // What the start then sets fast mode to, where that differs from how it stands; null for nothing.
  private fastModeOwed: boolean | null = null
  private fastModeSent = false
  // Option switches sent and not yet answered, by request id.
  private readonly optionRequests = new Map<string, { subtype: string; value: string }>()
  private optionsSent = 0
  private suggestionPauses = 0
  private suggested: string | null = null

  constructor(stageId: string, private readonly options: ChatStageOptions) {
    this.items = new ChatItems(stageId)
    this.antumi = new AntumiRequests(this.items)
    this.state = new StageState(this.items)
    this.sessionId = options.resume
    if (options.providerModels) this.catalog = providerRows(options.providerModels)
  }

  apply(record: ChatRecord): void {
    if (record.dir === 'out' && record.ref) this.items.beginDelivery(record.ref)
    if (record.dir === 'receipt' || record.dir === 'undelivered') this.items.rememberDelivery(record.ref, record.dir === 'receipt' ? 'submitted' : 'undelivered', record.at)
    if (record.dir === 'out' && record.ref && record.references) this.items.rememberReferences(record.ref, record.references)
    switch (record.dir) {
      case 'in':
        this.receive(record.frame, record.at)
        break
      case 'out':
        this.sent(record.frame, record.at, record.ref, record.images ?? [])
        break
      case 'note':
        this.items.notice(record.level, record.text, record.at, {
          ...(record.id !== undefined ? { id: record.id } : {}),
          ...(record.action !== undefined ? { action: record.action } : {})
        })
        break
      case 'queue':
        this.queue.apply(record)
        break
      case 'option':
        // Claude Code takes options through its own control requests, which the log also holds.
        break
      case 'exit':
        this.ended(record.code, record.stderr, record.at)
        break
      case 'requests':
        this.items.attachRequests(record.turn, record.requests, record.at)
        break
      case 'item':
        this.items.restore(record.item)
        break
      case 'ask':
      case 'answer':
        this.antumi.apply(record)
    }
    this.refreshOptions()
    this.state.publish(record.at)
  }

  due(): unknown[] {
    if (this.exited) return []
    const frames: unknown[] = []
    if (!this.initSent) {
      // Asked for here rather than with --prompt-suggestions: a CLI that predates it ignores the
      // field, where it would refuse the flag and the stage would not start.
      const suggestions = this.options.promptSuggestions ? { promptSuggestions: true } : {}
      // The chat stops each background task on its own (stopBackground), so stopping the turn
      // leaves the subagents it sent off at work, as the CLI does for a client that says so.
      frames.push({ type: 'control_request', request_id: INIT_ID, request: { subtype: 'initialize', perTaskStopAffordance: true, ...suggestions } })
    }
    for (const requestId of this.unanswered) {
      frames.push({ type: 'control_response', response: { subtype: 'error', request_id: requestId, error: 'Antumi does not handle this request' } })
    }
    // The effort is the one setting nothing else reports.
    if (this.initialized && !this.settingsSent) {
      frames.push({ type: 'control_request', request_id: SETTINGS_ID, request: { subtype: 'get_settings' } })
    }
    if (this.fastCheck === 'owed') frames.push(...this.fastModeCheck(FAST_OPT_IN_ID))
    if (this.fastModeOwed !== null && !this.fastModeSent) {
      frames.push({ type: 'control_request', request_id: FAST_MODE_ID, request: { subtype: 'apply_flag_settings', settings: { fastMode: this.fastModeOwed } } })
    }
    return frames
  }

  // A message waits for the start to leave fast mode as chosen: opted in to check, a turn would run fast.
  ready(): boolean {
    return this.initialized && !this.exited && (this.fastCheck === null || this.fastCheck === 'done') && (this.fastModeOwed === null || this.fastModeSent)
  }

  // Opting in, then asking initialize how fast mode stands for the account.
  private fastModeCheck(optInId: string): unknown[] {
    return [
      { type: 'control_request', request_id: optInId, request: { subtype: 'apply_flag_settings', settings: { fastMode: true } } },
      { type: 'control_request', request_id: `${FAST_CHECK_PREFIX}${this.fastChecks + 1}`, request: { subtype: 'initialize' } }
    ]
  }

  catalogComplete(): boolean {
    return this.initialized && this.modelsListed
  }

  failure(): string | null {
    if (this.initError) return this.initError
    return this.exited && !this.initialized ? 'exited' : null
  }

  // Between turns, subagents the agent left working in the background keep it busy: the CLI will
  // start a turn of its own when they report.
  activeTurnRef(): string | null { return this.turn?.ref ?? null }

  activity(): ChatTurnActivity {
    // A request the user has to answer holds the chat wherever it comes from: a subagent's work
    // started in the background keeps asking after the turn that sent it has ended.
    if (this.antumi.pending > 0 || this.pending.size > 0) return 'awaiting'
    if (!this.turn) return this.backgroundAgents() + this.backgroundCommands() > 0 ? 'running' : 'idle'
    return 'running'
  }

  // Background work, or a background subagent's request, with no turn of the main thread under
  // way: a new message starts a turn rather than waiting behind them.
  betweenTurns(): boolean {
    return !this.turn && this.activity() !== 'idle'
  }

  private backgroundAgents(): number {
    return this.items.list().filter((item) => item.kind === 'tool' && SUBAGENT_TOOLS.has(item.name) && item.status === 'running').length
  }

  private backgroundCommands(): number {
    return this.items.list().filter((item) => item.kind === 'tool' && item.background && !SUBAGENT_TOOLS.has(item.name) && item.status === 'running').length
  }

  providerSessionId(): string | null {
    return this.sessionId
  }

  // The API takes an image's bytes in the message, before the text it asks about; the log keeps
  // the text alone, since the record names the images.
  send(text: string, images: readonly ChatImageFile[] = []): ChatOutgoing {
    if (!this.ready()) throw new Rejection('chat-starting', 'the agent is still starting')
    if (this.turn) throw new Rejection('chat-busy', 'the agent is still working on the last message')
    return this.userMessage(text, images)
  }

  // The CLI takes a user message while a turn runs and works it in after the step under way.
  // Between turns, while subagents work in the background, the message starts a turn as usual.
  steer(text: string, images: readonly ChatImageFile[] = []): ChatOutgoing {
    if (!this.ready()) throw new Rejection('chat-starting', 'the agent is still starting')
    return this.userMessage(text, images)
  }

  canSteer(): boolean {
    return true
  }

  // Each message goes with an id of its own, which names the checkpoint Claude takes of the files
  // as it goes; never a ref, which a retry sends again and Claude would drop as a repeat.
  private userMessage(text: string, images: readonly ChatImageFile[]): ChatOutgoing {
    const logged = { type: 'user', message: { role: 'user', content: text }, uuid: randomUUID() }
    if (images.length === 0) return { wire: logged, logged }
    const blocks = images.map((image) => {
      const bytes = image.read()
      if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Rejection('chat-image-too-large', `Claude takes an image up to ${MAX_IMAGE_BYTES} bytes`)
      return { type: 'image', source: { type: 'base64', media_type: image.mime, data: Buffer.from(bytes).toString('base64') } }
    })
    const content = text ? [...blocks, { type: 'text', text }] : blocks
    return { wire: { type: 'user', message: { role: 'user', content }, uuid: logged.uuid }, logged }
  }

  checkpointOf(ref: string): string | null { return this.checkpoints.get(ref) ?? null }

  rewindFiles(checkpoint: string, dryRun: boolean): unknown {
    return { type: 'control_request', request_id: `${REWIND_PREFIX}${this.rewinds + 1}`, request: { subtype: 'rewind_files', user_message_id: checkpoint, ...(dryRun ? { dry_run: true } : {}) } }
  }

  fileRewind(frame: unknown): FileRewind | 'pending' {
    const id = ControlRequest.safeParse(frame).data?.request_id
    return (id === undefined ? undefined : this.fileRewinds.get(id)) ?? 'pending'
  }

  respond(requestId: string, answer: ChatAnswer): unknown[] {
    const pending = this.pending.get(requestId)
    if (!pending) throw new Rejection('chat-request-gone', 'this request is no longer waiting for an answer')
    return [this.reply(requestId, this.answerBody(pending, this.chosen(pending, answer)))]
  }

  // An answer by one of the approval's choices is the decision that choice amounts to.
  private chosen(pending: Pending, answer: ChatAnswer): ChatAnswer {
    if (!answer.choice) return answer
    const item = this.items.get(pending.itemId)
    const choice = item?.kind === 'approval' ? item.choices?.find((each) => each.id === answer.choice) : undefined
    if (!choice) throw new Rejection('chat-option-invalid', `this request offers no choice ${answer.choice}`)
    return { ...answer, decision: choice.decision }
  }

  // A request a subagent waits on while its work runs in the background: stopping the turn leaves
  // it the user's to answer, as the CLI is told not to stop background work with the turn.
  private backgroundAsk(pending: Pending): boolean {
    return pending.agentId !== null && this.backgroundTasks.get(pending.agentId)?.kind === 'subagent'
  }

  interrupt(): unknown[] {
    if (!this.turn) throw new Rejection('chat-idle', 'no turn is running')
    // A denial with interrupt set ends the turn at the tool the agent is waiting on.
    const denials = [...this.pending].filter(([, pending]) => !this.backgroundAsk(pending)).map(([requestId]) =>
      this.reply(requestId, { behavior: 'deny', message: 'The user interrupted the turn.', interrupt: true })
    )
    const request = { type: 'control_request', request_id: `${INTERRUPT_PREFIX}${this.interrupts + 1}`, request: { subtype: 'interrupt' } }
    return [...denials, request]
  }

  stopBackground(itemId: string): unknown[] {
    if (!this.ready()) throw new Rejection('chat-starting', 'the agent is still starting')
    const tool = this.items.get(itemId)
    const task = [...this.backgroundTasks].find(([, each]) => each.toolUseId !== null && `t:${each.toolUseId}` === itemId)
    if (!task || tool?.kind !== 'tool' || tool.status !== 'running') throw new Rejection('chat-not-stoppable', 'that work is not running in the background')
    return [{ type: 'control_request', request_id: `${STOP_PREFIX}${this.stops + 1}`, request: { subtype: 'stop_task', task_id: task[0] } }]
  }

  queuedToSend() {
    return this.ready() && !this.turn ? this.queue.next() : null
  }

  setOption(option: ChatOption, value: string): unknown[] {
    if (!this.ready()) throw new Rejection('chat-starting', 'the agent is still starting')
    const state = this.state.current
    const request = (body: Record<string, unknown>, nth = 1) => ({ type: 'control_request', request_id: `${OPTION_PREFIX}${this.optionsSent + nth}`, request: body })
    if (option === 'permissionMode') {
      // A mode switch mid-turn is fine: it governs the calls still to come.
      const mode = CLAUDE_MODE_NAMES[value]
      if (!mode || !state.permissionModes.includes(value)) throw new Rejection('chat-option-invalid', `this stage offers no permission mode ${value}`)
      return [request({ subtype: 'set_permission_mode', mode })]
    }
    if (this.turn) throw new Rejection('chat-busy', 'the model and effort change between turns')
    if (option === 'model') {
      const next = state.models.find((model) => model.id === value)
      if (!next) throw new Rejection('chat-option-invalid', `Claude Code lists no model ${value}`)
      // Fast mode outlasts a model switch in the CLI; one to a model without it turns it off, as
      // the picker then shows, so switching back runs at Standard too.
      const fastOff = this.serviceTier === 'fast' && !offersServiceTier(next, 'fast')
      return [request({ subtype: 'set_model', model: value }), ...(fastOff ? [request({ subtype: 'apply_flag_settings', settings: { fastMode: false } }, 2)] : [])]
    }
    const model = state.models.find((each) => each.id === state.model)
    if (option === 'serviceTier') {
      if (!offersServiceTier(model, value)) throw new Rejection('chat-option-invalid', `the model offers no speed tier ${value}`)
      // Turning it on is also when the account says whether it may: a tier it may not use goes.
      if (value === 'fast') return this.fastModeCheck(request({}).request_id)
      return [request({ subtype: 'apply_flag_settings', settings: { fastMode: false } })]
    }
    if (!model?.efforts.includes(value)) throw new Rejection('chat-option-invalid', `the model takes no effort ${value}`)
    return [request({ subtype: 'apply_flag_settings', settings: { effortLevel: value } })]
  }

  logged(frame: unknown): unknown | null {
    const head = Head.safeParse(frame)
    if (!head.success) return null
    switch (head.data.type) {
      case 'stream_event':
      case 'keep_alive':
        return null
      case 'rate_limit_event':
        return loggedRefusal(frame)
      case 'system': {
        const system = SystemFrame.safeParse(frame)
        if (!system.success) return null
        const { subtype, session_id, model, permissionMode, mcp_servers } = system.data
        if (subtype === 'init') {
          const unreachable = unreachableMcp(mcp_servers)
          const { fast_mode_state, fast_mode_disabled_reason } = system.data
          return { type: 'system', subtype, session_id, model, permissionMode, fast_mode_state, fast_mode_disabled_reason, ...(system.data.skills ? { skills: system.data.skills } : {}), ...(unreachable.length ? { mcp_servers: unreachable } : {}) }
        }
        if (subtype === 'task_started' || subtype === 'task_notification') {
          const task = TaskFrame.safeParse(frame)
          if (!task.success) return null
          const { task_id, tool_use_id, task_type, is_backgrounded, status, summary } = task.data
          return { type: 'system', subtype, task_id, tool_use_id, task_type, is_backgrounded, status, summary }
        }
        // A status frame names the permission mode only when it changed.
        if (subtype === 'status' && permissionMode) return { type: 'system', subtype, permissionMode }
        const changed = CommandsChanged.safeParse(frame)
        if (changed.success) return { type: 'system', subtype: changed.data.subtype, commands: commandRows(changed.data.commands) }
        if (subtype !== 'compact_boundary') return null
        const left = system.data.compact_metadata?.post_tokens
        return { type: 'system', subtype, ...(left === undefined ? {} : { compact_metadata: { post_tokens: left } }) }
      }
      case 'user': {
        const user = UserFrame.safeParse(frame)
        return user.success && user.data.isReplay ? null : stripImageBytes(this.withKeptImages(frame))
      }
      case 'assistant': {
        // Signatures are opaque and large; the thinking text, when there is any, is what shows.
        const assistant = AssistantFrame.safeParse(frame)
        if (!assistant.success) return frame
        const content = assistant.data.message.content.map((block) =>
          block.type === 'thinking' ? { type: 'thinking', thinking: block.thinking ?? '' } : block
        )
        return { ...assistant.data, type: 'assistant', message: { ...assistant.data.message, content } }
      }
      case 'control_response': {
        // Only the answers to Antumi's own requests matter; the CLI also echoes Antumi's answers back.
        const response = ControlResponse.safeParse(frame)
        if (!response.success || !this.ownRequest(response.data.response.request_id)) return null
        const { subtype, request_id, error } = response.data.response
        return { type: 'control_response', response: { subtype, request_id, ...(error ? { error } : {}), ...this.keptAnswer(response.data.response) } }
      }
      default:
        return frame
    }
  }

  takeTurnRequests(): Array<{ turn: string; requests: ChatModelRequest[] }> {
    const taken = this.turnRequests
    this.turnRequests = []
    return taken
  }

  takeMessages(): StageMessage[] {
    const messages = this.messages
    this.messages = []
    return messages
  }

  takeUsage(): UsageReport | null {
    const usage = this.usage
    this.usage = null
    return usage
  }

  private ownRequest(requestId: string): boolean {
    return requestId === INIT_ID || requestId === SETTINGS_ID || requestId === FAST_MODE_ID || requestId === FAST_OPT_IN_ID || [FAST_CHECK_PREFIX, INTERRUPT_PREFIX, OPTION_PREFIX, SUGGESTIONS_PREFIX, STOP_PREFIX, REWIND_PREFIX].some((prefix) => requestId.startsWith(prefix))
  }

  suggestion(): string | null {
    return this.suggested
  }

  // Claude Code's switch for a client whose composer is out of sight; it answers success or, a CLI
  // without it, an error, and either way there is nothing more to do.
  pauseSuggestions(paused: boolean): unknown[] {
    if (!this.ready() || !this.options.promptSuggestions) return []
    return [{ type: 'control_request', request_id: `${SUGGESTIONS_PREFIX}${this.suggestionPauses + 1}`, request: { subtype: 'set_prompt_suggestions_paused', paused } }]
  }

  // What of an answer to Antumi's request to keep: the models, mode and commands initialize reports
  // (it also carries the account and more, none of which belongs in a log), and the effort.
  private keptAnswer(response: { request_id: string; response?: unknown }): { response?: unknown } {
    if (response.request_id === INIT_ID) {
      const init = InitResponse.safeParse(response.response)
      if (!init.success) return {}
      const models = modelRows(init.data.models).map(({ value, resolvedModel, displayName, description, supportedEffortLevels, supportsAutoMode, supportsFastMode }) =>
        ({ value, resolvedModel, displayName, description, supportedEffortLevels, supportsAutoMode, supportsFastMode }))
      const { fast_mode_state, fast_mode_disabled_reason } = init.data
      return { response: { current_permission_mode: init.data.current_permission_mode, models, commands: commandRows(init.data.commands), fast_mode_state, fast_mode_disabled_reason } }
    }
    if (response.request_id.startsWith(FAST_CHECK_PREFIX)) {
      const report = FastReport.safeParse(response.response)
      return report.success ? { response: { fast_mode_state: report.data.fast_mode_state, fast_mode_disabled_reason: report.data.fast_mode_disabled_reason } } : {}
    }
    if (response.request_id === SETTINGS_ID) {
      const settings = SettingsResponse.safeParse(response.response)
      return settings.success ? { response: { effective: { effortLevel: settings.data.effective?.effortLevel ?? null } } } : {}
    }
    // An option switch answers with the mode it set, or nothing.
    return (response.request_id.startsWith(OPTION_PREFIX) || response.request_id === FAST_MODE_ID || response.request_id === FAST_OPT_IN_ID) && response.response !== undefined ? { response: response.response } : {}
  }

  // The options the stage offers follow from the catalog, the model and the mode reported.
  private refreshOptions(): void {
    const defaultRow = this.catalog.find((each) => each.value === 'default')
    const models: ChatModel[] = this.catalog.filter((row) => row.value !== 'default').map((row) => ({
      id: row.value,
      label: row.displayName ?? row.value,
      description: row.description ?? null,
      efforts: row.supportedEffortLevels ?? [],
      isDefault: defaultRow?.defaultValue != null
        ? row.value === defaultRow.defaultValue
        : row.resolvedModel != null && row.resolvedModel === defaultRow?.resolvedModel,
      ...(row.supportsAutoMode ? { autoMode: true } : {}),
      ...(this.fastFor(row) ? { serviceTiers: [FAST_TIER] } : {})
    }))
    const current = this.currentModel()
    // A listed model run with a 1M context shows beside it, so the picker names what runs.
    if (current && !models.some((model) => model.id === current.value)) {
      const listed = models.findIndex((model) => `${model.id}[1m]` === current.value)
      models.splice(listed + 1, 0, { id: current.value, label: current.displayName ?? current.value, description: current.description ?? null,
        efforts: current.supportedEffortLevels ?? [], isDefault: false, ...(current.supportsAutoMode ? { autoMode: true } : {}),
        ...(this.fastFor(current) ? { serviceTiers: [FAST_TIER] } : {}), unlisted: true })
    }
    this.state.set({
      queued: this.queue.first,
      queue: this.queue.view,
      steerable: true,
      commands: this.commands,
      models,
      model: current?.value ?? this.reportedModel,
      billingModel: current?.resolvedModel ?? this.reportedModel,
      effort: this.effort,
      serviceTier: this.fastFor(current) ? this.serviceTier ?? 'default' : null,
      permissionMode: this.permissionMode,
      permissionModes: this.offeredModes()
    })
  }

  private fastFor(row: ModelRow | undefined): boolean {
    return Boolean(row?.supportsFastMode) && this.fastBlocked === null
  }

  // Off without the opt-in says nothing of the account; any other report is its word on it.
  private fastReported(report: z.infer<typeof FastReport>): void {
    const { fast_mode_state: state, fast_mode_disabled_reason: reason } = report
    if (state === undefined) return
    this.serviceTier = state === 'on' || state === 'cooldown' ? 'fast' : 'default'
    if (reason !== FAST_OPT_IN) this.fastBlocked = reason ?? null
  }

  // Once the start knows how fast mode stands: the tier it was started with where the model and
  // account allow it, else Standard, set where that differs. Only a check that opted in, or a tier
  // the start was given, changes anything.
  private settleFastMode(checked: boolean): void {
    const tier = this.options.preferred?.serviceTier
    if (!checked && tier !== 'fast' && tier !== 'default') return
    const fast = tier === 'fast' && this.fastFor(this.currentModel())
    // After opting in to check, Standard is set outright: the opt-in alone runs fast once allowed.
    this.fastModeOwed = (checked && !fast) || fast !== (this.serviceTier === 'fast') ? fast : null
  }

  // The permission modes this stage offers, by Antumi's names: auto where the model has it, bypass
  // where the stage was started to allow it, and only planning in a stage that may only plan.
  private offeredModes(): string[] {
    if (this.options.planOnly) return ['plan']
    // A read-only worker keeps the mode it was given: planning would have it propose, not work.
    if (this.options.readOnly) return [this.options.preferred?.permissionMode ?? 'ask']
    return ['ask', 'acceptEdits', 'plan', ...(this.currentModel()?.supportsAutoMode ? ['auto'] : []), ...(this.options.allowBypass ? ['bypass'] : [])]
  }

  // The catalog row for the model the CLI says it runs, by alias or by the id an alias resolves to.
  // It says so only once a turn starts; until then, the model it was started with or its default.
  // A listed model with a 1M context (`opus[1m]`, which the CLI reports as `<its id>[1m]`) is that
  // row under the alias that keeps the window, so a restart on it keeps the window too.
  private currentModel(): ModelRow | undefined {
    const defaultRow = this.catalog.find((row) => row.value === 'default')
    const reported = this.reportedModel ?? this.options.preferred?.model ?? defaultRow?.defaultValue ?? defaultRow?.resolvedModel
    if (!reported) return undefined
    const rows = this.catalog.filter((row) => row.value !== 'default')
    const listed = (name: string) => rows.find((row) => row.value === name) ?? rows.find((row) => row.resolvedModel === name)
    const found = listed(reported)
    if (found) return found
    const parsed = parseClaudeModelId(reported)
    if (parsed.oneMillion) {
      const sameOneMillion = rows.find((row) => {
        const model = parseClaudeModelId(row.value)
        return model.oneMillion && (model.id === parsed.id || row.resolvedModel === parsed.id)
      })
      if (sameOneMillion) return sameOneMillion
    }
    const base = parsed.oneMillion ? listed(parsed.id) : undefined
    if (!base || parseClaudeModelId(base.value).oneMillion) return base
    return { ...base, value: `${base.value}[1m]`, displayName: `${base.displayName ?? base.value} (1M)` }
  }

  private reply(requestId: string, response: unknown): unknown {
    return { type: 'control_response', response: { subtype: 'success', request_id: requestId, response } }
  }

  private answerBody(pending: Pending, answer: ChatAnswer): unknown {
    if (pending.kind === 'question') {
      if (answer.decision === 'deny' || !answer.answers) {
        return { behavior: 'deny', message: answer.message || 'The user declined to answer.' }
      }
      const answers = Object.fromEntries(Object.entries(answer.answers).map(([question, labels]) => [question, labels.join(', ')]))
      return { behavior: 'allow', updatedInput: { ...pending.input, answers } }
    }
    if (pending.tool === 'ExitPlanMode') {
      if (answer.saved) return { behavior: 'deny', message: PLAN_SAVED }
      if (answer.decision === 'deny') {
        return { behavior: 'deny', message: answer.message ? `${KEEP_PLANNING}${answer.message}` : REVISE_PLAN }
      }
      // Its checkout stays read-only however the plan is answered.
      if (this.options.planOnly || this.options.readOnly) throw new Rejection('plan-only', 'this stage may only plan')
      // Carried out in the mode asked for, one the stage offers; without one, as the decision says.
      if (answer.mode && (answer.mode === 'plan' || !this.offeredModes().includes(answer.mode))) {
        throw new Rejection('chat-option-invalid', `this stage offers no permission mode ${answer.mode} to carry out a plan in`)
      }
      const mode = answer.mode ? CLAUDE_MODE_NAMES[answer.mode] : answer.decision === 'allowForSession' ? 'acceptEdits' : 'default'
      if (!mode) throw new Rejection('chat-option-invalid', `Claude has no permission mode ${answer.mode}`)
      return { behavior: 'allow', updatedInput: pending.input, updatedPermissions: [{ type: 'setMode', mode, destination: 'session' }] }
    }
    switch (answer.decision) {
      case 'allow':
        return { behavior: 'allow', updatedInput: pending.input }
      case 'allowForSession':
        return pending.suggestions.length
          ? { behavior: 'allow', updatedInput: pending.input, updatedPermissions: pending.suggestions }
          : { behavior: 'allow', updatedInput: pending.input }
      case 'deny':
        return { behavior: 'deny', message: answer.message || DECLINED_CALL }
    }
  }

  private receive(frame: unknown, at: number): void {
    const head = Head.safeParse(frame)
    if (!head.success) return
    switch (head.data.type) {
      case 'system':
        return this.system(frame, at)
      case 'stream_event':
        return this.stream(frame, at)
      case 'assistant':
        return this.assistant(frame, at)
      case 'user':
        return this.toolResults(frame, at)
      case 'result':
        return this.result(frame, at)
      case 'control_request':
        return this.controlRequest(frame, at)
      case 'control_response':
        return this.controlResponse(frame, at)
      case 'prompt_suggestion': {
        // Sent after the turn's result; a turn already under way has made it stale.
        const parsed = SuggestionFrame.safeParse(frame)
        if (parsed.success && !this.turn) this.suggested = parsed.data.suggestion.trim() || null
        return
      }
      case 'control_cancel_request': {
        const cancel = ControlCancel.safeParse(frame)
        if (cancel.success) this.resolve(cancel.data.request_id, 'cancelled', null, at)
        return
      }
      case 'rate_limit_event': {
        const report = rateLimitReport(frame, at)
        if (report) this.usage = mergeUsageReports(this.usage, report)
        const refusal = refusalResetsAt(frame)
        if (refusal) this.refused = refusal
      }
    }
  }

  private system(frame: unknown, at: number): void {
    const system = SystemFrame.safeParse(frame)
    if (!system.success) return
    const { subtype, session_id, model, permissionMode, detail, compact_metadata, mcp_servers } = system.data
    if (subtype === 'init' && system.data.skills) {
      this.skillNames = new Set(system.data.skills)
      this.commands = commandRows(this.commands, this.skillNames)
    }
    if (subtype === 'init' && session_id) this.sessionId = session_id
    if (subtype === 'init') this.fastReported(system.data)
    if (subtype === 'init') unreachableMcp(mcp_servers).forEach((server) => this.items.mcpUnreachable(server.name, at))
    if (subtype === 'init' && model) {
      // A provider can report the same API id for both context windows.
      const selected = this.reportedModel ?? this.options.preferred?.model ?? this.catalog.find((row) => row.value === 'default')?.defaultValue
      const selectedId = selected && this.options.providerModels ? parseClaudeModelId(selected) : null
      this.reportedModel = selectedId?.oneMillion && selectedId.id === model ? model + '[1m]' : model
    }
    // After the first turn, an init with no message before it is the CLI starting a turn of its
    // own: a subagent left working in the background has reported back.
    if (subtype === 'init' && !this.turn && this.turnsSeen > 0) {
      this.suggested = null
      const by = this.reported.shift()
      this.turn = { ref: `resume-${++this.resumes}`, assistant: null, resumed: true, ...(by ? { resumedBy: by } : {}) }
      this.turnOutput = 0
      this.lastApiRetryAt = null
      this.requestDrafts.clear()
      this.sawStreamEvents = false
      this.state.set({ activity: null, turnUsage: null })
    }
    if (subtype === 'api_retry') this.lastApiRetryAt = at
    if ((subtype === 'init' || subtype === 'status') && permissionMode) this.permissionMode = PERMISSION_MODES[permissionMode] ?? permissionMode
    if (subtype === 'task_summary') this.state.set({ activity: detail ?? null })
    if (subtype === 'task_started' || subtype === 'task_notification') this.backgroundTask(frame, at)
    if (subtype === 'compact_boundary') {
      this.items.notice('info', CONTEXT_COMPACTED, at)
      // The last request's fill is gone with what was compacted. An older CLI says nothing of
      // what is left, so the ring waits for the next request rather than show the old figure.
      const left = compact_metadata?.post_tokens
      this.state.set({ context: left === undefined ? null : { used: left, window: this.contextWindow ?? this.guessedWindow() } })
    }
    const changed = CommandsChanged.safeParse(frame)
    if (changed.success) this.commands = commandRows(changed.data.commands, this.skillNames)
  }

  private stream(frame: unknown, at: number): void {
    const parsed = StreamFrame.safeParse(frame)
    if (!parsed.success || parsed.data.parent_tool_use_id) return
    const { event } = parsed.data
    if (event.type === 'message_start') {
      const id = event.message?.id ?? null
      this.streamMessage = id
      if (id && this.turn) {
        this.sawStreamEvents = true
        if (!this.requestDrafts.has(id)) {
          const ttft = parsed.data.ttft_ms
          const candidate = ttft !== undefined && Number.isFinite(ttft) && ttft > 0 ? at - ttft : null
          const startedAt = candidate !== null && (this.lastApiRetryAt === null || candidate >= this.lastApiRetryAt) ? candidate : null
          this.requestDrafts.set(id, createRequestDraft(startedAt))
          this.lastApiRetryAt = null
        }
      }
      return
    }
    const message = this.streamMessage
    if (event.type === 'message_delta' && message) {
      const draft = this.requestDrafts.get(message)
      if (draft && event.usage) {
        draft.reportedOutputTokens = event.usage.output_tokens
        draft.outputTokens = visibleOutputTokens({
          totalOutput: event.usage.output_tokens,
          thinkingTokens: event.usage.output_tokens_details?.thinking_tokens,
          hadThinking: draft.hadThinking,
          hadToolCall: draft.hadToolCall
        })
      }
      return
    }
    if (event.type === 'message_stop') {
      this.streamMessage = null
      this.lastApiRetryAt = null
      return
    }
    // Only text streams into items. A tool card waits for its complete frame, which a replayed
    // log also has, so the approval asking about a call always lands right after it.
    if (!message || event.index === undefined) return
    const draft = this.requestDrafts.get(message)
    const id = `c:${message}:${event.index}`
    if (event.type === 'content_block_start') {
      if (event.content_block?.type === 'text') {
        const text = event.content_block.text ?? ''
        if (draft) {
          recordVisibleText(draft, text, at)
          recordOutput(draft, at)
        }
        this.items.put({ id, kind: 'assistant', text, streaming: true }, at)
        this.streaming.set(message, [...(this.streaming.get(message) ?? []), id])
      } else if (event.content_block?.type === 'thinking' || event.content_block?.type === 'redacted_thinking') {
        if (draft) {
          draft.hadThinking = true
          recordOutput(draft, at)
        }
      } else if (event.content_block?.type === 'tool_use' || event.content_block?.type === 'server_tool_use') {
        if (draft) {
          draft.hadToolCall = true
          recordToolOutput(draft, at)
        }
      }
    } else if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
      const text = event.delta.text ?? ''
      if (draft) {
        recordVisibleText(draft, text, at)
        recordOutput(draft, at)
      }
      this.items.append(id, text)
    } else if (event.type === 'content_block_delta' && event.delta?.type === 'thinking_delta') {
      if (draft) {
        draft.hadThinking = true
        recordOutput(draft, at)
      }
      if (event.delta.thinking) {
        if (!this.items.get(id)) this.items.put({ id, kind: 'reasoning', text: '', streaming: true }, at)
        this.items.append(id, event.delta.thinking)
      }
    } else if (event.type === 'content_block_delta' && event.delta?.type === 'signature_delta') {
      if (draft) draft.hadThinking = true
    } else if (event.type === 'content_block_delta' && event.delta?.type === 'input_json_delta') {
      if (draft) {
        draft.hadToolCall = true
        recordToolOutput(draft, at)
      }
    }
  }

  private assistant(frame: unknown, at: number): void {
    const parsed = AssistantFrame.safeParse(frame)
    if (!parsed.success) return
    if (parsed.data.parent_tool_use_id) {
      const text = parsed.data.message.content.flatMap((block) => (block.type === 'text' && block.text?.trim() ? [block.text.trim()] : [])).at(-1)
      if (text) this.subagentText.set(`t:${parsed.data.parent_tool_use_id}`, text)
      return
    }
    const { id: message, content, usage, model } = parsed.data.message
    const named = new Map((parsed.data.tool_use_meta ?? []).flatMap((meta) =>
      meta.display_name ? [[meta.id, { name: meta.display_name, server: meta.server_display_name ?? null }] as const] : []))
    const uuid = Reflect.get(parsed.data, 'uuid')
    if (this.turn && typeof uuid === 'string') this.turn.uuid = uuid
    // What the latest request sent is what the conversation now fills of the context.
    if (usage) {
      const used = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0)
      // Synthetic messages and providers without input counts do not empty the context.
      if (used > 0) {
        this.modelRequests.set(message, { model: model ?? this.currentModel()?.resolvedModel ?? this.reportedModel, input: used })
        this.state.setContext({ used, window: this.contextWindow ?? this.guessedWindow() })
      }
      this.turnOutput += usage.output_tokens ?? 0
      if (this.turn) this.state.set({ turnUsage: { input: used || this.state.current.turnUsage?.input || 0, output: this.turnOutput } })
    }
    const draft = this.requestDrafts.get(message)
    for (const block of content) {
      // Each complete frame carries one block, in the order the stream indexed them.
      const index = this.blockCounts.get(message) ?? 0
      this.blockCounts.set(message, index + 1)
      const id = `c:${message}:${index}`
      if (block.type === 'text') {
        this.finishText(message, id, block.text ?? '', at)
      } else if (block.type === 'thinking') {
        if (draft) draft.hadThinking = true
        const text = block.thinking ?? ''
        if (text.trim() || this.items.get(id)) this.items.put({ id, kind: 'reasoning', text, streaming: false }, at)
      } else if (block.type === 'redacted_thinking') {
        if (draft) draft.hadThinking = true
      } else if ((block.type === 'tool_use' || block.type === 'server_tool_use') && block.id) {
        if (draft) draft.hadToolCall = true
        this.toolUse(block, at, named.get(block.id) ?? null)
      }
    }
  }

  // Replaces the text item the stream built for this block, or starts one when nothing streamed.
  private finishText(message: string, id: string, text: string, at: number): void {
    const open = this.streaming.get(message) ?? []
    const target = this.items.get(id) ? id : (open[0] ?? id)
    this.streaming.set(message, open.filter((each) => each !== target))
    this.items.put({ id: target, kind: 'assistant', text, streaming: false }, at)
    if (this.turn && text.trim()) this.turn.assistant = text
  }

  private toolUse(block: Block, at: number, display: { name: string; server: string | null } | null = null): void {
    const id = `t:${block.id}`
    const name = block.name ?? 'tool'
    if (HIDDEN_TOOLS.has(name)) {
      this.hiddenCalls.add(id)
      if (CLAUDE_TASK_TOOLS.has(name) && block.id) this.tasks.call(name, block.id, block.input)
      if (name === 'TodoWrite') this.state.setTodos(this.tasks.list(), this.turn?.ref ?? null, at)
      return
    }
    const input = Input.parse(block.input ?? {})
    if (this.permissionMode === 'plan' && FILE_TOOLS.has(name) && PLAN_FILE.test(str(input.file_path) ?? '')) {
      this.planDrafts.add(id)
      return
    }
    const previous = this.items.get(id)
    const earlier = previous?.kind === 'tool' ? previous : null
    this.items.put({
      id,
      kind: 'tool',
      name,
      title: describeClaudeTool(name, input),
      description: COMMAND_TOOLS.has(name) ? (str(input.description)?.trim() || null) : null,
      input: inputText(name, input),
      ...backgroundLimit(name, input),
      status: earlier?.status ?? 'running',
      output: earlier?.output ?? null,
      diffs: inputDiffs(name, input),
      ...(earlier?.images?.length ? { images: earlier.images } : {}),
      ...((display ?? earlier?.display) ? { display: display ?? earlier?.display } : {})
    }, at)
  }

  // Stores the pictures a result carries in its bytes (an MCP screenshot), for the card to show. A
  // Read of an image file is shown from the file, so its bytes are not copied.
  private keepImages(toolUseId: string, tool: { name: string; title: string }, content: unknown): ChatImage[] {
    const keep = this.options.keepImage
    if (!keep || !Array.isArray(content) || toolImagePath(tool)) return []
    const kept = keepImageBlocks(content, keep)
    if (kept.length) this.keptImages.set(toolUseId, kept)
    return kept
  }

  // A user frame as the log keeps it: each picture the store took named by its marker instead.
  private withKeptImages(frame: unknown): unknown {
    if (this.keptImages.size === 0) return frame
    const user = UserFrame.safeParse(frame)
    if (!user.success || typeof user.data.message.content === 'string') return frame
    const content = user.data.message.content.map((block) => {
      const kept = block.type === 'tool_result' && block.tool_use_id ? this.keptImages.get(block.tool_use_id) : undefined
      if (!kept || !block.tool_use_id || !Array.isArray(block.content)) return block
      this.keptImages.delete(block.tool_use_id)
      return { ...block, content: markKeptImages(block.content, kept) }
    })
    return { ...user.data, message: { ...user.data.message, content } }
  }

  private toolResults(frame: unknown, at: number): void {
    const parsed = UserFrame.safeParse(frame)
    if (!parsed.success || parsed.data.isReplay || parsed.data.parent_tool_use_id) return
    const { content } = parsed.data.message
    if (typeof content === 'string') return
    for (const block of content) {
      if (block.type !== 'tool_result' || !block.tool_use_id) continue
      const id = `t:${block.tool_use_id}`
      if (this.planDrafts.has(id)) continue
      if (this.hiddenCalls.has(id)) {
        this.tasks.result(block.tool_use_id, parsed.data.tool_use_result, block.is_error === true)
        this.state.setTodos(this.tasks.list(), this.turn?.ref ?? null, at)
        continue
      }
      const previous = this.items.get(id)
      const tool = previous?.kind === 'tool'
        ? previous
        : { id, kind: 'tool' as const, name: 'tool', title: '', description: null, input: null, status: 'running' as const, output: null, diffs: [], metrics: null }
      // A subagent sent to the background answers at once that it runs, and again when it is done.
      const subagent = SUBAGENT_TOOLS.has(tool.name) ? SubagentResult.safeParse(parsed.data.tool_use_result) : null
      const launched = !block.is_error && subagent?.success && (subagent.data.status === 'async_launched' || subagent.data.isAsync === true)
      if (launched) {
        this.items.put({ ...tool, status: 'running', output: null, background: true }, at)
        continue
      }
      // A command sent to the background answers at once with where its output goes; it runs on
      // until its task reports (task_started came first and named this call).
      if (!block.is_error && this.inBackground(block.tool_use_id)) {
        this.items.put({ ...tool, status: 'running', background: true, output: clip(toolResult(block.content, undefined).text) || null }, at)
        continue
      }
      const status = !block.is_error ? 'done' : this.denied.has(id) ? 'denied' : this.stopping ? 'interrupted' : 'failed'
      const report = subagent?.success && subagent.data.content ? resultText(subagent.data.content) : null
      const result = toolResult(block.content, this.keepImages(block.tool_use_id, tool, block.content))
      const output = report ?? result.text.replace(HAND_BACK, '').replace(/^ {2}/gm, '')
      const images = result.images.length ? result.images : 'images' in tool ? tool.images : undefined
      const metrics = subagent?.success && subagent.data.status === 'completed'
        ? { tools: subagent.data.totalToolUseCount ?? 0, tokens: subagent.data.totalTokens ?? 0, durationMs: subagent.data.totalDurationMs ?? 0 }
        : (tool.metrics ?? null)
      // The CLI's count of finished subagents takes in this one; left uncounted, the next result
      // would settle another subagent, still running, in its place.
      if (SUBAGENT_TOOLS.has(tool.name) && tool.status === 'running' && status === 'done') this.agentsCompleted++
      this.items.put({
        id,
        kind: 'tool',
        name: tool.name,
        title: tool.title,
        description: tool.description ?? null,
        input: tool.input,
        status,
        ...(tool.name === 'Bash' && status === 'done' ? {
          execution: { status: 'completed' as const, exitCode: null }
        } : {}),
        output: output ? clip(output) : null,
        diffs: status === 'done' ? resultDiffs(tool.diffs, parsed.data.tool_use_result) : tool.diffs,
        ...(metrics ? { metrics } : {}),
        ...(images?.length ? { images } : {}),
        ...('display' in tool && tool.display ? { display: tool.display } : {})
      }, at)
    }
  }

  private inBackground(toolUseId: string): boolean {
    return [...this.backgroundTasks.values()].some((task) => task.toolUseId === toolUseId)
  }

  // A background task started marks its call as running in the background, whichever of this and
  // the call's own result comes first; one done settles its call and says what will open the turn
  // the CLI starts for it.
  private backgroundTask(frame: unknown, at: number): void {
    const task = TaskFrame.safeParse(frame)
    if (!task.success) return
    const { subtype, task_id, tool_use_id, task_type, is_backgrounded, status, summary } = task.data
    if (subtype === 'task_started') {
      if (!is_backgrounded) return
      this.backgroundTasks.set(task_id, { toolUseId: tool_use_id ?? null, kind: task_type === 'local_agent' ? 'subagent' : 'command' })
      const tool = tool_use_id ? this.items.get(`t:${tool_use_id}`) : undefined
      if (tool?.kind === 'tool' && tool.status !== 'failed' && tool.status !== 'denied') this.items.put({ ...tool, status: 'running', background: true, stoppable: true }, at)
      return
    }
    const known = this.backgroundTasks.get(task_id)
    if (!known) return
    this.backgroundTasks.delete(task_id)
    // Work that has ended asks nothing more.
    for (const [requestId, pending] of [...this.pending]) if (pending.agentId === task_id) this.resolve(requestId, 'cancelled', null, at)
    const asked = [...this.stopsAsked].filter(([, task]) => task === task_id).map(([requestId]) => requestId)
    asked.forEach((requestId) => this.stopsAsked.delete(requestId))
    const byUser = asked.length > 0 && status === 'stopped'
    this.reported.push(known.kind)
    const tool = this.items.get(`t:${tool_use_id ?? known.toolUseId ?? ''}`)
    if (tool?.kind !== 'tool' || tool.status !== 'running') return
    const settled = status === 'completed' ? 'done' : status === 'failed' ? 'failed' : 'interrupted'
    // Counted, as a hand-back is, so the CLI's count settles none other in its place.
    if (known.kind === 'subagent' && settled === 'done') this.agentsCompleted++
    // A subagent's report is its output; a command's says how it ended.
    const output = known.kind === 'command' && summary ? clip([tool.output, summary].filter(Boolean).join('\n')) : tool.output
    this.items.put({
      ...tool, status: settled, output,
      ...(known.kind === 'command' && (status === 'completed' || status === 'failed') ? {
        execution: { status, exitCode: null }
      } : {}),
      ...(known.kind === 'command' && status === 'stopped' && TIME_LIMIT.test(summary ?? '') ? { stopReason: 'timeLimit' as const } : {}),
      ...(byUser ? { stopReason: 'user' as const } : {})
    }, at)
  }

  private result(frame: unknown, at: number): void {
    const parsed = ResultFrame.safeParse(frame)
    if (!parsed.success) return
    const fast = FastReport.safeParse(frame)
    if (fast.success) this.fastReported(fast.data)
    const result = parsed.data
    const window = this.windowOf(result.modelUsage)
    if (window) {
      this.contextWindow = window
      const context = this.state.current.context
      if (context) this.state.setContext({ used: context.used, window })
    }
    const state: ChatTurnState = (result.terminal_reason ?? '').startsWith('aborted')
      ? 'interrupted'
      : result.is_error || (result.subtype && result.subtype !== 'success')
        ? 'failed'
        : 'completed'
    const error = state === 'failed' ? (str(result.result) ?? result.errors?.join('\n') ?? result.subtype ?? null) : null
    // A refusal alone is not enough: with extra usage on, the turn goes on past the limit.
    const said = state === 'failed' && error ? usageLimitText(error) : null
    const limit = state === 'failed' && (said || this.refused) ? { message: error, resetsAt: this.refused?.resetsAt ?? said?.resetsAt ?? null } : null
    this.settleAgents(result.subagent_stats?.completed ?? this.agentsCompleted, at)
    // Input counts what the model read, cached or not; the dock's context ring uses the same sum.
    const used = result.usage
    const usage = used
      ? { input: (used.input_tokens ?? 0) + (used.cache_creation_input_tokens ?? 0) + (used.cache_read_input_tokens ?? 0), output: used.output_tokens ?? 0 }
      : null
    // A subagent's report starts a turn the model answers, then the CLI starts another for the same
    // notification and ends it at once, the report already taken: no request, nothing said. That
    // one is left out, rather than shown as a turn of its own.
    const empty = state === 'completed' && this.turn?.resumed === true && !this.turn.assistant && result.num_turns === 0
    const metering = claudeMetering(frame, this.currentModel()?.resolvedModel ?? this.reportedModel, [...this.modelRequests.values()])
    this.turnMetering = metering && this.options.providerModels ? withoutCost(metering) : metering
    this.endTurn(state, error, result.duration_ms ?? null, at, usage, limit, empty)
  }

  // The window of the model the stage runs; a turn's usage also lists models the CLI ran for itself.
  private windowOf(usage: Record<string, { contextWindow?: number }> | undefined): number | null {
    if (!usage) return null
    const model = this.currentModel()
    const names = [this.reportedModel, model?.resolvedModel, model?.value].filter((name): name is string => Boolean(name))
    const match = names.map((name) => usage[name]?.contextWindow).find((window) => typeof window === 'number')
    return match ?? null
  }

  // Before the first turn reports it: a 1M model says so in its name.
  private guessedWindow(): number | null {
    const names = [this.reportedModel, this.currentModel()?.value].filter((name): name is string => Boolean(name))
    return names.some((name) => parseClaudeModelId(name).oneMillion) ? CLAUDE_1M_CONTEXT : null
  }

  // Background subagents the CLI counts as finished beyond those already settled by their own
  // report, oldest first, are done: their report is the hand-back's where one came, else the last
  // thing they said.
  private settleAgents(completed: number, at: number): void {
    let newly = completed - this.agentsCompleted
    this.agentsCompleted = Math.max(this.agentsCompleted, completed)
    for (const item of this.items.list()) {
      if (newly <= 0) break
      if (item.kind !== 'tool' || !SUBAGENT_TOOLS.has(item.name) || item.status !== 'running') continue
      this.items.put({ ...item, status: 'done', output: item.output ?? this.subagentText.get(item.id) ?? null }, at)
      newly--
    }
  }

  private endTurn(
    state: ChatTurnState,
    error: string | null,
    durationMs: number | null,
    at: number,
    usage: { input: number; output: number } | null = null,
    limit: UsageLimitHit | null = null,
    unseen = false
  ): void {
    this.finishStreaming(at)
    if (state !== 'completed') this.items.settleTools(state, at, true)
    this.stopping = false
    this.state.endTurn()
    this.queue.turnEnded(state)
    // What the turn waited on goes with it. A background subagent's request does not: its work is
    // still out, and the CLI waits for the answer after the turn. One the CLI drops is cancelled by
    // its own control_cancel_request, or when that subagent's work ends.
    for (const [requestId, pending] of [...this.pending]) if (!this.backgroundAsk(pending)) this.resolve(requestId, 'cancelled', null, at)
    const turn = this.turn
    const id = turn ? `turn:${turn.ref}` : `turn:result-${++this.results}`
    const liveRequests = !unseen && this.sawStreamEvents && this.requestDrafts.size > 0
      ? [...this.requestDrafts.values()].map(finalizeRequestDraft)
      : undefined
    if (!unseen) this.items.put({ id, kind: 'turn', state, error, durationMs, usage, ...(this.turnMetering ? { metering: this.turnMetering } : {}), ...(turn?.resumed ? { resumed: true, ...(turn.resumedBy ? { resumedBy: turn.resumedBy } : {}) } : {}), providerRef: turn?.uuid ?? null }, at)
    if (liveRequests) this.turnRequests.push({ turn: id, requests: liveRequests })
    if (limit) this.items.usageLimit(id, limit, at)
    this.refused = null
    this.modelRequests.clear()
    this.requestDrafts.clear()
    this.lastApiRetryAt = null
    this.sawStreamEvents = false
    this.streamMessage = null
    this.turnMetering = undefined
    if (turn?.assistant) {
      this.messages.push({ role: 'assistant', text: turn.assistant, eventKey: `chat:${turn.ref}:assistant`, complete: true })
    }
    this.turn = null
    this.state.set({ turnUsage: null })
    // Subagents and commands still out keep the stage busy; the working line says what it waits for.
    const agents = state === 'completed' ? this.backgroundAgents() : 0
    const commands = this.backgroundCommands()
    const waits = [agents > 0 ? `${agents} 个子 Agent 回来` : null, commands > 0 ? `${commands} 个后台命令结束` : null].filter(Boolean)
    if (waits.length > 0) this.state.set({ activity: `等 ${waits.join('、')}` })
  }

  private finishStreaming(at: number): void {
    for (const ids of this.streaming.values()) {
      for (const id of ids) {
        const item = this.items.get(id)
        if (item?.kind === 'assistant') this.items.put({ ...item, streaming: false }, at)
      }
    }
    this.streaming.clear()
  }

  private controlRequest(frame: unknown, at: number): void {
    const parsed = ControlRequest.safeParse(frame)
    if (!parsed.success) return
    const { request_id: requestId, request } = parsed.data
    if (request.subtype !== 'can_use_tool') {
      this.unanswered.add(requestId)
      return
    }
    const tool = request.tool_name ?? 'tool'
    const input = request.input ?? {}
    const toolItemId = request.tool_use_id ? `t:${request.tool_use_id}` : null
    const agentId = request.agent_id?.trim() || null
    if (tool === 'AskUserQuestion') {
      const itemId = `q:${requestId}`
      const questions = Questions.parse(input.questions).map((question) => ({
        id: question.question,
        header: question.header ?? '',
        question: question.question,
        options: question.options.map((option) => ({ label: option.label, description: option.description ?? null })),
        multiSelect: question.multiSelect ?? false
      }))
      this.items.put({ id: itemId, kind: 'question', requestId, questions, answers: null, resolution: null }, at)
      this.pending.set(requestId, { kind: 'question', tool, itemId, toolItemId, input, suggestions: [], agentId })
      return
    }
    // A command is remembered by Antumi's short rules, the same as Codex's are; other tools by
    // what Claude suggests, which already goes by the tool.
    const suggestions = tool === 'Bash' ? claudeBashRules(str(input.command) ?? '') : (request.permission_suggestions ?? [])
    const itemId = `a:${requestId}`
    // A plan to approve: carry it out asking each edit (allow) or taking edits as they come
    // (allowForSession), or keep planning (deny).
    const plan = tool === 'ExitPlanMode'
    // Claude's words when nothing in particular stopped the call say nothing the card does not.
    const reason = request.decision_reason?.trim().replace(/^This command requires approval\.?$/i, '')
    this.items.put({
      id: itemId,
      kind: 'approval',
      requestId,
      tool,
      title: describeClaudeTool(tool, input),
      detail: plan ? str(input.plan) : (str(request.description) ?? str(input.description)),
      toolItemId,
      decisions: plan || suggestions.length ? ['allow', 'allowForSession', 'deny'] : ['allow', 'deny'],
      ...(plan ? {} : { choices: claudeChoices(claudeGrants(suggestions, PERMISSION_MODES)), reason: reason || null }),
      resolution: null
    }, at)
    this.pending.set(requestId, { kind: 'approval', tool, itemId, toolItemId, input, suggestions, agentId })
  }

  private controlResponse(frame: unknown, at: number): void {
    const parsed = ControlResponse.safeParse(frame)
    if (!parsed.success) return
    const { request_id: requestId, subtype, error, response } = parsed.data.response
    const switched = this.optionRequests.get(requestId)
    if (switched) {
      this.optionRequests.delete(requestId)
      if (subtype !== 'success') {
        this.items.notice('warning', `没能切换：${error ?? '未知原因'}`, at)
      } else if (switched.subtype === 'set_model') {
        this.reportedModel = switched.value
      } else if (switched.subtype === 'fastMode') {
        this.serviceTier = switched.value === 'fast' ? 'fast' : 'default'
      } else if (switched.subtype === 'apply_flag_settings') {
        this.effort = switched.value
      } else {
        this.permissionMode = PERMISSION_MODES[switched.value] ?? switched.value
      }
      return
    }
    if (requestId.startsWith(STOP_PREFIX)) {
      if (subtype !== 'success' && this.stopsAsked.delete(requestId)) this.items.notice('warning', `没能停止后台任务：${error ?? '未知原因'}`, at)
      return
    }
    if (requestId.startsWith(REWIND_PREFIX)) {
      const rewound = FilesRewound.safeParse(response).data
      this.fileRewinds.set(requestId, subtype === 'success' && rewound
        ? { canRewind: rewound.canRewind, files: rewound.filesChanged ?? [], insertions: rewound.insertions ?? 0, deletions: rewound.deletions ?? 0, error: rewound.error ?? null }
        : { canRewind: false, files: [], insertions: 0, deletions: 0, error: error ?? rewound?.error ?? '未知原因' })
      return
    }
    if (requestId.startsWith(FAST_CHECK_PREFIX)) {
      const report = FastReport.safeParse(response)
      if (subtype === 'success' && report.success) {
        const blocked = this.fastBlocked
        this.fastReported(report.data)
        if (this.fastBlocked !== null && blocked === null && this.fastCheck !== 'sent') this.items.notice('warning', `快速模式用不了（${this.fastBlocked}），仍按 Standard 运行`, at)
      }
      if (this.fastCheck === 'sent') {
        this.fastCheck = 'done'
        this.settleFastMode(true)
      }
      return
    }
    if (requestId === SETTINGS_ID) {
      const settings = SettingsResponse.safeParse(response)
      // The settings leave out an --effort the stage was started with, which wins over them.
      if (subtype === 'success' && settings.success) this.effort = this.options.preferred?.effort ?? settings.data.effective?.effortLevel ?? null
      return
    }
    if (requestId !== INIT_ID) return
    if (subtype !== 'success') {
      this.initError = error ?? 'initialize failed'
      return
    }
    this.initialized = true
    const init = InitResponse.safeParse(response)
    if (!init.success) return
    this.modelsListed = Boolean(this.options.providerModels) || Array.isArray(init.data.models)
    this.catalog = this.options.providerModels ? providerRows(this.options.providerModels) : modelRows(init.data.models)
    this.commands = commandRows(init.data.commands, this.skillNames)
    const mode = init.data.current_permission_mode
    if (mode) this.permissionMode = PERMISSION_MODES[mode] ?? mode
    this.fastReported(init.data)
    // A provider's models never run fast; the CLI's own may, if the account allows.
    if (init.data.fast_mode_disabled_reason === FAST_OPT_IN && !this.options.providerModels && this.catalog.some((row) => row.supportsFastMode)) this.fastCheck = 'owed'
    else this.settleFastMode(false)
  }

  private sent(frame: unknown, at: number, ref: string | undefined, images: readonly ChatImage[]): void {
    const head = Head.safeParse(frame)
    if (!head.success) return
    if (head.data.type === 'user') {
      const user = OutgoingUser.safeParse(frame)
      if (!user.success || !ref) return
      const text = user.data.message.content
      if (user.data.uuid) this.checkpoints.set(ref, user.data.uuid)
      this.queue.sent(ref)
      this.suggested = null
      this.messages.push({ role: 'user', text: messageText(text, images), eventKey: `chat:${ref}:user`, complete: false })
      // Into a running turn, the message is the user steering it, and the turn stays the same one.
      if (this.turn) {
        this.items.put({ id: `u:${ref}`, kind: 'user', text, images: [...images], steer: true }, at)
        return
      }
      this.items.put({ id: `u:${ref}`, kind: 'user', text, images: [...images] }, at)
      this.turn = { ref, assistant: null }
      this.turnsSeen++
      this.turnOutput = 0
      this.lastApiRetryAt = null
      this.requestDrafts.clear()
      this.sawStreamEvents = false
      this.state.set({ turnUsage: null })
      return
    }
    if (head.data.type === 'control_request') {
      const request = ControlRequest.safeParse(frame)
      if (request.data?.request_id === INIT_ID) this.initSent = true
      if (request.data?.request_id === SETTINGS_ID) this.settingsSent = true
      if (request.data?.request_id === FAST_MODE_ID) this.fastModeSent = true
      if (request.data?.request_id === FAST_OPT_IN_ID) this.fastCheck = 'sent'
      if (request.data?.request_id.startsWith(FAST_CHECK_PREFIX)) this.fastChecks++
      if (request.data?.request_id.startsWith(OPTION_PREFIX) || request.data?.request_id === FAST_MODE_ID || request.data?.request_id === FAST_OPT_IN_ID) {
        if (request.data.request_id.startsWith(OPTION_PREFIX)) this.optionsSent++
        const body = z.looseObject({ subtype: z.string(), mode: z.string().optional(), model: z.string().optional(), settings: z.looseObject({ effortLevel: z.string().optional(), fastMode: z.boolean().optional() }).optional() }).safeParse(request.data.request)
        const fastMode = body.data?.settings?.fastMode
        if (body.success && fastMode !== undefined) {
          this.optionRequests.set(request.data.request_id, { subtype: 'fastMode', value: fastMode ? 'fast' : 'default' })
        } else if (body.success) {
          const value = body.data.mode ?? body.data.model ?? body.data.settings?.effortLevel ?? ''
          this.optionRequests.set(request.data.request_id, { subtype: body.data.subtype, value })
        }
      }
      if (request.data?.request_id.startsWith(SUGGESTIONS_PREFIX)) {
        this.suggestionPauses++
        if (z.looseObject({ paused: z.literal(true) }).safeParse(request.data.request).success) this.suggested = null
      }
      if (request.data?.request_id.startsWith(STOP_PREFIX)) {
        this.stops++
        const stop = z.looseObject({ task_id: z.string() }).safeParse(request.data.request)
        if (stop.success) this.stopsAsked.set(request.data.request_id, stop.data.task_id)
      }
      if (request.data?.request_id.startsWith(INTERRUPT_PREFIX)) {
        this.interrupts++
        if (this.turn) this.stopping = true
      }
      if (request.data?.request_id.startsWith(REWIND_PREFIX)) this.rewinds++
      return
    }
    if (head.data.type !== 'control_response') return
    const response = ControlResponse.safeParse(frame)
    if (!response.success) return
    const { request_id: requestId, subtype } = response.data.response
    if (subtype === 'error') {
      this.unanswered.delete(requestId)
      return
    }
    const answered = Answered.safeParse(response.data.response.response)
    if (!answered.success) return
    const pending = this.pending.get(requestId)
    if (pending?.kind === 'question') {
      const answers = answered.data.behavior === 'allow' ? answered.data.updatedInput?.answers : undefined
      const chosen = answers && typeof answers === 'object'
        ? Object.fromEntries(Object.entries(answers).map(([question, label]) => [question, [String(label)]]))
        : null
      this.resolve(requestId, chosen ? 'answered' : 'cancelled', chosen, at)
    } else if (answered.data.behavior === 'allow' && pending?.tool === 'ExitPlanMode') {
      const setsMode = z.array(z.looseObject({ mode: z.string().optional() })).catch([]).parse(answered.data.updatedPermissions ?? [])
      const named = setsMode.find((update) => update.mode)?.mode
      const mode = ChatPermissionMode.safeParse(named ? PERMISSION_MODES[named] ?? named : 'ask')
      if (mode.success) this.permissionMode = mode.data
      // Older clients read only the resolution: anything freer than asking reads as going ahead.
      this.resolve(requestId, mode.success && mode.data !== 'ask' ? 'allowedForSession' : 'allowed', null, at, mode.success ? mode.data : null)
    } else if (answered.data.behavior === 'allow') {
      this.resolve(requestId, answered.data.updatedPermissions?.length ? 'allowedForSession' : 'allowed', null, at)
    } else if (answered.data.interrupt) {
      // Denied only because the user stopped the turn: nothing was decided about the call itself.
      if (this.turn) this.stopping = true
      this.resolve(requestId, 'cancelled', null, at)
    } else {
      if (pending?.toolItemId) this.denied.add(pending.toolItemId)
      this.resolve(requestId, 'denied', null, at)
      // What the user wrote with the denial reaches the agent inside the answer; shown as their
      // message, as for the agents that take it as one.
      const note = pending ? denialNote(pending.tool, answered.data.message) : null
      if (note) this.items.put({ id: `deny:${requestId}`, kind: 'user', text: note, images: [] }, at)
    }
  }

  private resolve(
    requestId: string,
    resolution: 'allowed' | 'allowedForSession' | 'denied' | 'cancelled' | 'answered',
    answers: Record<string, string[]> | null,
    at: number,
    mode: ChatPermissionMode | null = null
  ): void {
    const pending = this.pending.get(requestId)
    if (!pending) return
    this.pending.delete(requestId)
    const item = this.items.get(pending.itemId)
    if (item?.kind === 'question') {
      this.items.put({ ...item, answers, resolution: resolution === 'answered' ? 'answered' : 'cancelled' }, at)
    } else if (item?.kind === 'approval') {
      const settled = resolution === 'answered' ? 'allowed' : resolution
      // Claude's choices are named for the decisions they amount to.
      const chosen = item.choices ? (CHOSEN[settled] ?? null) : undefined
      this.items.put({ ...item, resolution: settled, ...(mode ? { mode } : {}), ...(chosen !== undefined ? { chosen } : {}) }, at)
    }
  }

  private ended(code: number | null, stderr: string, at: number): void {
    if (this.exited) return
    this.suggested = null
    if (this.turn) this.endTurn('interrupted', 'Agent 已退出', null, at)
    // What it ran in the background goes with it.
    this.items.settleTools('interrupted', at)
    this.finishStreaming(at)
    for (const requestId of [...this.pending.keys()]) this.resolve(requestId, 'cancelled', null, at)
    this.antumi.cancelAll(at)
    this.exited = true
    const tail = stderr.trim().split('\n').slice(-20).join('\n')
    if (!this.initialized) {
      this.items.notice('error', `Claude Code 没能以聊天模式启动${tail ? `：\n${tail}` : ''}`, at)
    } else if (code !== null && code !== 0 && code < 128 && tail) {
      this.items.notice('warning', `Claude Code 异常退出（code ${code}）：\n${tail}`, at)
    }
  }
}

// The user's own words in a denial Antumi sent, apart from the wording it adds or uses without them.
export function denialNote(tool: string | undefined, message: string | undefined): string | null {
  if (!message) return null
  if (tool === 'ExitPlanMode') return message.startsWith(KEEP_PLANNING) ? message.slice(KEEP_PLANNING.length).trim() || null : null
  return message === DECLINED_CALL ? null : message
}
