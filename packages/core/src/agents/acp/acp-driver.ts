import { z } from 'zod'
import { addedPatch, CHAT_PERMISSION_MODES, ChatPermissionMode, CONTEXT_COMPACTED, editPatch, RESERVED_MCP_SERVER_NAME, takeImageMarkers, type ChatModelRequest, type ChatReference, type ChatQueued, type ChatImage, type ChatItem, type ChatModel, type ChatOption, type ChatTurnActivity, type ChatTurnState } from '@antumi/protocol'
import { ChatItems, clip } from '../../chat-items'
import { StageState } from '../../chat-stage-state'
import { ChatQueue } from '../../chat-queue'
import { AntumiRequests } from '../../antumi-requests'
import { markKeptImages, keepImageBlocks, stripImageBytes } from '../../image-frames'
import { isLiteralSlashPrompt, messageText, steerRefusedText, type ChatAnswer, type ChatDriver, type ChatImageFile, type ChatOutgoing, type ChatRecord, type ChatStageOptions, type StageMessage, type TurnSignal } from '../../chat-driver'
import { Rejection } from '../../rejection'
import { referencePathIn } from '../../reference-paths'
import { startNote } from '../../agent-prompt'
import { withoutCost } from '../../model-metering'
import semver from 'semver'
import { ACP_LITERAL_PROMPT, commandStartMode, type AcpDialect, type AcpSteer, type AcpTodos } from './acp-dialect'
import { PLAN_RUN, PLAN_SAVED, planContinue } from '../../plan-replies'
import { createRequestDraft, finalizeRequestDraft, recordOutput, recordVisibleText, separateOutputTokens, visibleOutputTokens, type RequestDraft } from '../../turn-requests'
import { AcpConfig, AcpConfigs, AcpOptionValue, valuesOf } from './acp-schema'

// ACP lists a server's env as name and value pairs.
const acpEnv = (env: Record<string, string> = {}) => Object.entries(env).map(([name, value]) => ({ name, value }))

const Id = z.union([z.string(), z.number()])
const ConfigChange = z.looseObject({ configId: z.string().optional(), value: z.string().optional(), modeId: z.string().optional(), modelId: z.string().optional() })
const Frame = z.looseObject({ jsonrpc: z.literal('2.0').optional(), id: Id.optional(), method: z.string().optional(), params: z.unknown().optional(), result: z.unknown().optional(), error: z.looseObject({ code: z.number(), message: z.string(), data: z.unknown().optional() }).optional() })
type Frame = z.infer<typeof Frame>
const Configs = z.looseObject({ configOptions: AcpConfigs.optional() })
const Opened = Configs.extend({
  sessionId: z.string().optional(),
  modes: z.looseObject({ currentModeId: z.string(), availableModes: z.array(z.looseObject({ id: z.string(), name: z.string(), description: z.string().nullish() })) }).optional(),
  models: z.looseObject({ currentModelId: z.string(), availableModels: z.array(z.looseObject({ modelId: z.string(), name: z.string(), description: z.string().nullish(), contextWindow: z.number().nullish(), costRate: z.string().nullish(), _meta: z.unknown().optional() })) }).optional()
})
const Initialized = z.looseObject({
  protocolVersion: z.union([z.literal(1), z.literal('1')]),
  agentCapabilities: z.looseObject({ loadSession: z.boolean().optional(), promptCapabilities: z.looseObject({ image: z.boolean().optional() }).optional(), sessionCapabilities: z.looseObject({ resume: z.looseObject({}).optional(), additionalDirectories: z.union([z.boolean(), z.looseObject({})]).optional(), fork: z.unknown().optional() }).optional() }).optional(),
  authMethods: z.array(z.looseObject({ id: z.string() })).optional(),
  agentInfo: z.looseObject({ version: z.string().optional() }).optional(),
  _meta: z.looseObject({ steering: z.looseObject({ supported: z.boolean().optional() }).optional() }).nullish()
})
const Content = z.looseObject({ type: z.string(), text: z.string().optional(), data: z.string().optional() })
const Update = z.looseObject({
  sessionUpdate: z.string(), content: z.unknown().optional(), toolCallId: z.string().optional(), name: z.string().optional(), title: z.string().optional(), kind: z.string().optional(),
  messageId: z.string().optional(), status: z.string().optional(), rawInput: z.unknown().optional(), rawOutput: z.unknown().optional(), locations: z.array(z.looseObject({ path: z.string(), line: z.number().optional() })).optional(),
  entries: z.array(z.looseObject({ content: z.string(), status: z.string() })).optional(), currentModeId: z.string().optional(), configOptions: AcpConfigs.optional(),
  availableCommands: z.array(z.looseObject({ name: z.string(), description: z.string(), kind: z.string().optional(), input: z.looseObject({ hint: z.string().optional() }).nullish() })).optional()
})
const Permission = z.looseObject({ toolCall: Update.omit({ sessionUpdate: true }), options: z.array(z.looseObject({ optionId: z.string(), name: z.string(), kind: z.enum(['allow_once', 'allow_always', 'reject_once', 'reject_always']) })).min(1) })
const Questions = z.looseObject({ title: z.string().optional(), toolCallId: z.string(), questions: z.array(z.looseObject({ id: z.string(), prompt: z.string(), allowMultiple: z.boolean().optional(), options: z.array(z.looseObject({ id: z.string(), label: z.string() })).catch([]) })).min(1) })
const Plan = z.looseObject({ toolCallId: z.string(), plan: z.string(), name: z.string().optional(), overview: z.string().optional() })
// A question asked as a form (ACP's elicitation/create, form mode).
const FormChoice = z.looseObject({ const: z.string(), title: z.string().optional() })
const FormField = z.looseObject({ type: z.string().optional(), title: z.string().optional(), description: z.string().optional(), oneOf: z.array(FormChoice).optional(), enum: z.array(z.string()).optional(), items: z.looseObject({ anyOf: z.array(FormChoice).optional(), oneOf: z.array(FormChoice).optional() }).optional() })
const FormQuestion = z.looseObject({ mode: z.literal('form'), message: z.string(), requestedSchema: z.looseObject({ properties: z.record(z.string(), FormField) }) })

function formFields(properties: z.infer<typeof FormQuestion>['requestedSchema']['properties'], otherSuffix: string | undefined) {
  const entries = Object.entries(properties)
  return entries.flatMap(([field, schema]) => {
    const many = schema.items?.anyOf ?? schema.items?.oneOf
    const choices = schema.oneOf ?? many ?? schema.enum?.map((value) => ({ const: value, title: value }))
    if (choices?.length) {
      const prefix = otherSuffix ? field + otherSuffix : null
      // OMP's HTML forms append underscores when a field already uses the usual name.
      const other = prefix ? entries.find(([key, candidate]) => {
        if (!key.startsWith(prefix) || !/^_*$/.test(key.slice(prefix.length))) return false
        if (candidate.type !== 'string' || candidate.enum || candidate.oneOf || candidate.items) return false
        if (key === prefix && candidate.title === 'Other (type your own)') return true
        return Boolean(schema.title && candidate.title?.startsWith(schema.title + ' — ')
          && (candidate.description === 'Your own answer instead' || candidate.description === 'Another answer, added to those checked'))
      }) : undefined
      const freeTextField = other?.[0] ?? (false as const)
      return [{ field, schema, choices, many: many !== undefined, freeTextField }]
    }
    if (schema.type === 'string' && otherSuffix && field.endsWith(otherSuffix) && !Object.hasOwn(properties, field.slice(0, -otherSuffix.length))) {
      return [{ field, schema, choices: [], many: false, freeTextField: field }]
    }
    return []
  })
}
const Prompt = z.looseObject({ sessionId: z.string(), prompt: z.array(Content) })
const SteerParams = z.looseObject({ _meta: z.object({ [ACP_LITERAL_PROMPT]: z.boolean().optional() }).nullish() })
// What a turn used, where the agent says (ACP's PromptResponse.usage): input apart from what the
// cache served, so Antumi adds it back, and reasoning apart from the reply.
const TurnTokens = z.looseObject({
  inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative(),
  thoughtTokens: z.number().int().nonnegative().nullish(), cachedReadTokens: z.number().int().nonnegative().nullish(), cachedWriteTokens: z.number().int().nonnegative().nullish()
})
type AccumulatedTokens = { inputTokens: number; outputTokens: number; thoughtTokens: number | null; cachedReadTokens: number | null; cachedWriteTokens: number | null }

function mergeTurnTokens(previous: AccumulatedTokens | undefined, tokens: z.infer<typeof TurnTokens> | undefined): AccumulatedTokens | undefined {
  if (!tokens) return previous
  const optional = (a: number | null | undefined, b: number | null | undefined) => a == null && b == null ? null : (a ?? 0) + (b ?? 0)
  return {
    inputTokens: (previous?.inputTokens ?? 0) + tokens.inputTokens,
    outputTokens: (previous?.outputTokens ?? 0) + tokens.outputTokens,
    thoughtTokens: optional(previous?.thoughtTokens, tokens.thoughtTokens),
    cachedReadTokens: optional(previous?.cachedReadTokens, tokens.cachedReadTokens),
    cachedWriteTokens: optional(previous?.cachedWriteTokens, tokens.cachedWriteTokens)
  }
}

// The session's cost so far, in a usage_update: a running total, so a turn's is the difference.
const SessionCost = z.looseObject({ cost: z.looseObject({ amount: z.number().nonnegative(), currency: z.string() }).nullish() })
const keyOf = (id: string | number) => `${typeof id}:${id}`
// OpenCode's word of compacting the session, on a session_info_update.
const Compaction = z.looseObject({ _meta: z.looseObject({ 'opencode/compaction': z.looseObject({ status: z.string(), messageId: z.string().optional(), error: z.looseObject({ type: z.string().optional(), message: z.string().optional() }).nullish() }) }) })
type Compaction = z.infer<typeof Compaction>['_meta']['opencode/compaction']
// A compaction the user stopped, not one that went wrong.
const COMPACTION_CANCELLED: ReadonlySet<string> = new Set(['aborted', 'compaction.interrupted'])
const COMPACTING = '正在压缩上下文'
const AUTH_REQUIRED = -32000

// The files a request would write, as ACP names them: its diffs, its locations, its input's path.
// Only an edit, a delete or a move writes; a command's own effects cannot be told from it.
function writtenPaths(tool: z.infer<typeof Permission>['toolCall'], normalize?: (filePath: string) => string): string[] {
  const diffs = z.array(z.looseObject({ type: z.string(), path: z.string().optional() })).safeParse(tool.content).data?.flatMap((entry) => (entry.type === 'diff' && entry.path ? [entry.path] : [])) ?? []
  if (!['edit', 'delete', 'move'].includes(String(tool.kind)) && diffs.length === 0) return []
  const input = z.looseObject({ Path: z.string().optional(), path: z.string().optional(), AbsolutePath: z.string().optional(), absolute_path: z.string().optional(), filePath: z.string().optional(), file_path: z.string().optional(), TargetFile: z.string().optional(), targetFile: z.string().optional(), target_file: z.string().optional() }).safeParse(tool.rawInput).data
  const paths = [...diffs, ...(tool.locations ?? []).map((location) => location.path), ...[input?.Path, input?.path, input?.AbsolutePath, input?.absolute_path, input?.filePath, input?.file_path, input?.TargetFile, input?.targetFile, input?.target_file].filter((each) => each !== undefined)]
  return normalize ? paths.map(normalize) : paths
}
// A notification has no id to clear it by once sent, so it goes under this key.
const READ_ONLY_CANCEL = 'read-only-cancel'
const METHOD_NOT_FOUND = -32601
// The steering extension an agent offers in initialize (_meta.steering.supported). Antumi asks it
// never to start a turn of its own: a message that came after the turn is refused instead.
const STEERING: AcpSteer = {
  method: '_session/steering',
  key: 'prompt',
  meta: { steering: { idleBehavior: 'promptRequired' } },
  outcome: (answer) => {
    const outcome = z.looseObject({ outcome: z.string() }).safeParse(answer).data?.outcome
    return outcome === 'injected' || outcome === 'startedNewTurn' ? null : outcome === 'promptRequired' ? '这一轮刚好结束了' : `未知结果 ${outcome ?? ''}`.trim()
  }
}
// The requests that open the session a stage works in.
const RESTORING: ReadonlySet<string> = new Set(['session/load', 'session/resume'])
const OPENING: ReadonlySet<string> = new Set(['session/new', ...RESTORING, 'session/fork'])
const rpc = (id: string | number, method: string, params: unknown) => ({ jsonrpc: '2.0', id, method, params })
const result = (id: string | number, body: unknown) => ({ jsonrpc: '2.0', id, result: body })
// A subagent the agent forwards (an extension, AcpDialect.subagentCall): announced on its parent's
// session with the Task call it runs for, and ended there; a subagent's own subagents name no call.
const SubagentSpawned = z.looseObject({ subagentSessionId: z.string() })
const SubagentState = z.looseObject({ subagentSessionId: z.string(), state: z.string() })
// calls: those already counted, as an agent may announce a call more than once.
type Subagent = { card: string; text: string; said: string; calls: Set<string> }
const PermissionOutcome = z.looseObject({ outcome: z.looseObject({ outcome: z.string(), optionId: z.string().optional() }) })
type FormApproval = NonNullable<ReturnType<NonNullable<AcpDialect['formApproval']>>>
type Pending = { rawId: string | number; itemId: string; kind: 'permission' | 'permissionQuestion' | 'question' | 'formQuestion' | 'formApproval' | 'plan'; options?: z.infer<typeof Permission>['options']; planRunMode?: ChatPermissionMode; form?: FormApproval }
const FORM = 'elicitation/create'
type Request = { method: string; params: unknown }
// A user message as the agent's session holds it: its text, and the agent's own messages just before
// and after it, by the ids its chunks carry (null: none seen in this stage).
export type AcpPlacement = { text: string; after: string | null; reply: string | null }
type Steering = Omit<ChatQueued, 'held'> & { turnRef: string | null; strict: boolean; steerBy: AcpSteer }
type ThoughtLevel = { id: string; name: string; values: AcpOptionValue[] }

// Speaks the Agent Client Protocol for any agent, asking its dialect for what the agent adds.
// Every transition comes from a log record, including outbound frames. Reattaching to a live
// daemon process therefore restores pending requests without repeating the handshake.

// A call's input as its card shows it, as Claude's and Codex's are: a command as the command it
// runs, not the JSON around it; a call whose input is only the file its title names, as nothing.
function shownInput(name: string, input: unknown): string | null {
  const fields = z.looseObject({ command: z.string().optional(), path: z.string().optional() }).safeParse(input).data
  if (name === 'commandExecution' && fields?.command) return clip(fields.command)
  if (fields?.path && Object.keys(fields).length === 1) return null
  return clip(JSON.stringify(input))
}
export class AcpDriver implements ChatDriver {
  readonly items: ChatItems
  private readonly state: StageState
  private readonly antumi: AntumiRequests
  private readonly queue = new ChatQueue()
  private readonly requests = new Map<string, Request>()
  private readonly optionErrors = new Map<string, string>()
  private readonly pending = new Map<string, Pending>()
  private readonly owed = new Map<string, unknown>()
  private readonly initial = new Map<string, unknown>()
  private initialChoices: Array<{ option: ChatOption; value: string }> = []
  private deferredChoices: Array<{ option: ChatOption; value: string }> = []
  private readonly kept = new Map<string, unknown>()
  // Kept whole for plan reviews; the displayed unified diff may have been clipped.
  private readonly fileContents = new Map<string, string>()
  private readonly proposedContents = new Map<string, Array<{ path: string; text: string }>>()
  private readonly toolWrites = new Map<string, string[]>()
  private readonly todos: AcpTodos | undefined
  private initialized = false
  private authenticated = false
  private initSent = false
  private authSent = false
  private sessionSent = false
  private modelsSent = false
  private modelsRead = false
  private models: ChatModel[] = []
  private defaultModel: string | null = null
  private probeModels: string[] = []
  private probes = 0
  // Reasoning is per model and often absent from the session snapshot. The catalog names the option.
  private readonly thoughts = new Map<string, ThoughtLevel>()
  private setup = false
  private auth = false
  private load = false
  private canLoad = false
  private loadFallback = false
  private resumeMethod = 'session/load'
  private images = false
  private directories = false
  private forks = false
  // How it takes a message into the running turn, once initialize said it does; null: it takes none.
  private steerBy: AcpSteer | null = null
  private steers = 0
  private readonly steering = new Map<string, Steering>()
  // Each prompt's user message as the agent named it in its answer, by ref; the rewinds asked for
  // and their answers (null: done).
  private readonly userMessages = new Map<string, string>()
  private readonly rewinds = new Map<string, string | null | 'pending'>()
  // Where each user message went among the agent's own messages, by ref, for an agent whose session
  // is taken back from outside (AgentAdapter.session.rewind.outside); the agent's latest message.
  private readonly placements = new Map<string, AcpPlacement>()
  private lastReply: string | null = null
  private session: string | null = null
  private exited = false
  private startError: string | null = null
  // The session to resume is not there to load: Cursor keeps one only once a turn has got somewhere.
  private lost = false
  private config: AcpConfig[] = []
  private fullAccessSelected = false
  private modern = new Set<string>()
  private serial = 0
  private turns = 0
  // The start note went with a prompt: told from the logged prompt, which leaves the note out.
  private noted = false
  private stopping = false
  private turn: {
    id: string
    ref: string
    began: number
    text: string
    block: string | null
    blocks: number
    requests: RequestDraft[]
    currentRequest: RequestDraft | null
    activeTools: Set<string>
    settledTools: Set<string>
    segmentStartIndex: number
    usage?: AccumulatedTokens
    interrupted?: boolean
    error?: string | null
    runtimeError?: { summary: string; detail: string } | null
    runtimeErrorRetryTools?: Set<string>
    runtimeErrorHadOutput?: boolean
    separateText?: boolean
    plan?: boolean
  } | null = null
  private lastTurnState: ChatTurnState | null = null
  private turnRequests: Array<{ turn: string; requests: ChatModelRequest[] }> = []
  private messages: StageMessage[] = []
  private execution: { text: string; images: ChatImage[]; ref: string; references?: ChatReference[] } | null = null
  private subagents = new Map<string, Subagent>()
  // Subagents running inside the session (AcpDialect.subagentOf), by their Task call, and the
  // titles of their calls, which their permission requests leave out.
  private readonly inlineSubagents = new Map<string, Subagent>()
  private readonly subagentCalls = new Map<string, { name: string; title: string }>()
  // The session's cost in dollars as last reported; null until a report, but 0 for a session this
  // stage opened new. turnCost is what it stood at as the running turn began.
  private sessionCost: number | null = null
  private turnCost: number | null = null
  private turnCostReported = false
  // The mode Antumi's extension holds (AcpDialect.modeCommand); null until the session opens.
  private held: ChatPermissionMode | null = null
  // Mode commands sent and not yet answered, and the reply plan each carries out, if any.
  private readonly modeChanges = new Map<string, { mode: ChatPermissionMode; plan: string | null }>()
  // Plans offered from a reply (AcpDialect.replyPlan) and waiting, by request id, until answered.
  private readonly plans = new Map<string, string>()

  constructor(private readonly dialect: AcpDialect, private readonly stageId: string, private readonly options: ChatStageOptions, private readonly catalogOnly = false) {
    this.todos = dialect.createTodos?.()
    this.items = new ChatItems(stageId)
    this.state = new StageState(this.items)
    this.antumi = new AntumiRequests(this.items)
    // Without a model listing of its own, the session config is all there is to read.
    this.modelsRead = !dialect.models
  }

  private get name(): string { return this.dialect.name }
  private id(name: string): string { return `${this.dialect.idPrefix}-${name}` }
  private antumiMode(mode: string): ChatPermissionMode | null {
    return CHAT_PERMISSION_MODES.find((antumi) => this.dialect.modes[antumi] === mode || this.dialect.legacyModes?.[antumi] === mode) ?? null
  }
  private nativeMode(mode: string): string {
    const known = ChatPermissionMode.safeParse(mode)
    if (!known.success) return mode
    const native = this.dialect.modes[known.data] ?? mode
    const legacy = this.dialect.legacyModes?.[known.data]
    if (!legacy) return native
    const config = this.config.find((entry) => entry.category === 'mode')
    const offered = config ? valuesOf(config) : []
    return !offered.some((entry) => entry.value === native) && offered.some((entry) => entry.value === legacy) ? legacy : native
  }
  private hasMode(mode: string): boolean {
    const known = ChatPermissionMode.safeParse(mode)
    return known.success && this.dialect.modes[known.data] !== undefined
  }
  private canUseFullAccess(): boolean {
    const { planOnly, readOnly, lockdown, references, knowledgeBase } = this.options
    return !planOnly && !readOnly && !lockdown && !references?.length && knowledgeBase?.write !== false
  }
  private readOnlyPermissionMode(): ChatPermissionMode {
    return this.dialect.readOnlyMode ?? 'readOnly'
  }
  private allowProcessBypass(): boolean {
    return Boolean(this.dialect.processBypass && this.options.allowBypass && !this.options.planOnly && !this.options.readOnly && !this.options.lockdown)
  }
  private inProcessBypass(): boolean {
    return this.allowProcessBypass() && this.options.preferred?.permissionMode === 'bypass'
  }
  private allowProcessAuto(): boolean {
    return Boolean(this.dialect.processAuto && !this.options.planOnly && !this.options.readOnly && !this.options.lockdown)
  }
  private inProcessAuto(): boolean {
    return this.allowProcessAuto() && this.options.preferred?.permissionMode === 'auto'
  }
  private toolName(update: Pick<z.infer<typeof Update>, 'kind' | 'rawInput' | 'name' | 'title' | 'toolCallId'>, old: string | undefined): string {
    return this.dialect.toolName?.(update.rawInput, update.name, update.title, update.toolCallId, { previous: old, kind: update.kind }) ?? (update.kind === 'execute' ? 'commandExecution' : update.kind === 'edit' ? 'fileChange' : old ?? update.kind ?? 'tool')
  }
  // The agent's own requests Antumi answers by asking the user.
  private asked(method: string | undefined): boolean {
    const requests = this.dialect.requests
    return method === 'session/request_permission' || (method !== undefined && (method === requests?.question || method === requests?.plan?.method)) || (method === FORM && (this.dialect.formQuestions === true || this.dialect.formApproval !== undefined))
  }
  // The mode a prompt switches to, where it is the extension's command (AcpDialect.modeCommand).
  private commandMode(text: string): ChatPermissionMode | null {
    const command = this.dialect.modeCommand
    if (!command) return null
    return CHAT_PERMISSION_MODES.find((mode) => { const own = this.dialect.modes[mode]; return own !== undefined && command(own) === text.trim() }) ?? null
  }
  // The modes the extension may be switched to in this stage.
  private commandModes(): ChatPermissionMode[] {
    if (this.options.planOnly) return ['plan']
    if (this.options.readOnly) return [this.readOnlyPermissionMode()]
    return CHAT_PERMISSION_MODES.filter((mode) => this.dialect.modes[mode] !== undefined && (mode !== 'bypass' || Boolean(this.options.allowBypass)))
  }
  private modePrompt(id: string, mode: ChatPermissionMode): unknown {
    return rpc(id, 'session/prompt', { sessionId: this.session, prompt: [{ type: 'text', text: this.dialect.modeCommand?.(this.dialect.modes[mode] ?? mode) ?? '' }] })
  }

  apply(record: ChatRecord): void {
    if (record.dir === 'out' && record.ref) this.items.beginDelivery(record.ref)
    if (record.dir === 'receipt' || record.dir === 'undelivered') this.items.rememberDelivery(record.ref, record.dir === 'receipt' ? 'submitted' : 'undelivered', record.at)
    if (record.dir === 'out' && record.ref && record.references) this.items.rememberReferences(record.ref, record.references)
    if (record.dir === 'in' || record.dir === 'out') {
      const parsed = Frame.safeParse(record.frame)
      if (parsed.success) {
        if (record.dir === 'in') this.receive(parsed.data, record.at)
        else this.sent(parsed.data, record)
      }
    } else if (record.dir === 'queue') {
      if (record.text === null && record.ref === this.execution?.ref) this.execution = null
      this.queue.apply(record)
    } else if (record.dir === 'note') this.items.notice(record.level, record.text, record.at, {
      ...(record.id !== undefined ? { id: record.id } : {}),
      ...(record.action !== undefined ? { action: record.action } : {})
    })
    else if (record.dir === 'ask' || record.dir === 'answer') {
      if (record.dir === 'ask') {
        const req = this.ensureTurnRequest()
        if (req) req.hadToolCall = true
      }
      this.antumi.apply(record)
      if (record.dir === 'answer' && this.turn && !this.antumi.pending && this.pending.size === 0 && this.turn.activeTools.size === 0) {
        this.closeTurnRequest()
      }
    }
    else if (record.dir === 'item') this.items.restore(record.item)
    else if (record.dir === 'requests') this.items.attachRequests(record.turn, record.requests, record.at)
    else if (record.dir === 'exit') {
      this.exited = true
      this.antumi.cancelAll(record.at)
      this.cancelPending(record.at)
      for (const id of [...this.steering.keys()]) this.steered(id, `${this.name} 进程已退出`, record.at)
      for (const requestId of [...this.plans.keys()]) this.resolvePlan(requestId, 'cancelled', null, record.at)
      this.finish(this.stopping || this.turn?.interrupted ? 'interrupted' : 'failed', this.startError ?? (record.stderr.trim() || `${this.name} 进程已退出`), record.at, this.turnMetering(null))
    }
    this.state.set({ queued: this.queue.first, queue: this.queue.view, steerable: this.canSteer() })
    this.state.publish(record.at)
  }

  due(): unknown[] {
    if (this.exited) return []
    const frames = [...this.owed.values()]
    if (this.startError) return frames
    if (!this.initSent) return [...frames, rpc(this.id('init'), 'initialize', { protocolVersion: 1, clientInfo: { name: 'antumi', version: '1' }, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, ...(this.dialect.formQuestions || this.dialect.formApproval ? { elicitation: { form: {} } } : {}), ...(this.dialect.clientMeta ? { _meta: this.dialect.clientMeta } : {}) } })]
    if (!this.initialized) return frames
    if (this.auth && !this.authenticated) return this.authSent ? frames : [...frames, rpc(this.id('auth'), 'authenticate', { methodId: this.dialect.authMethod })]
    const listing = this.dialect.models
    const models = this.modelsSent || !listing ? [] : [rpc(this.id('models'), listing.method, {})]
    if (this.catalogOnly && listing) return this.modelsRead ? frames : [...frames, ...models]
    if (!this.sessionSent) {
      // A fork takes the session over whole: core asks for one only where that is the fork point.
      const forking = Boolean(this.options.resume && this.options.fork)
      if (forking && !this.forks) { this.startError = `此 ${this.name} CLI 不支持分叉会话，请升级`; return frames }
      if (this.options.resume && !forking && !this.load) { this.startError = `此 ${this.name} CLI 不支持恢复会话，请升级`; return frames }
      const mcp = this.options.mcp
      const userMcp = this.options.userMcp ?? []
      const own = this.catalogOnly || !this.dialect.ownMcpServers ? [] : this.dialect.ownMcpServers(this.options.cwd).filter((server) => server.name !== RESERVED_MCP_SERVER_NAME && !userMcp.some((picked) => picked.name === server.name))
      const openId = this.loadFallback ? this.id('session-load') : this.id('session')
      const method = forking ? 'session/fork' : this.options.resume ? this.resumeMethod : 'session/new'
      return [...frames, rpc(openId, method, {
        cwd: this.options.cwd,
        ...(this.options.resume ? { sessionId: this.options.resume } : {}),
        // Only where the agent says it takes them; one that does not is given them otherwise, as
        // Cursor is on its command line, and reads them by their paths either way.
        ...(!this.catalogOnly && this.roots().length && (this.directories || this.dialect.additionalDirectories) ? { additionalDirectories: this.roots() } : {}),
        ...(RESTORING.has(method) && this.dialect.loadMeta ? { _meta: this.dialect.loadMeta } : {}),
        mcpServers: this.catalogOnly ? [] : [
          ...(mcp && !this.dialect.ownMcpOnCommand ? [{ name: RESERVED_MCP_SERVER_NAME, command: mcp.command, args: mcp.args, env: acpEnv(mcp.env) }] : []),
          ...[...userMcp, ...own].map((server) => server.type === 'stdio'
            ? { name: server.name, command: server.command, args: server.args, env: acpEnv(server.env) }
            : { type: 'http', name: server.name, url: server.url, headers: acpEnv(server.headers) })
        ]
      })]
    }
    // Asked once the session is open, the catalog takes about a second; asked first, it also
    // waits out the CLI's own startup. The saved choices wait for it: it names reasoning levels.
    if (!this.setup) return frames
    if (!this.modelsRead) return [...frames, ...models]
    return [...frames, ...this.initial.values()].filter((frame) => {
      const id = Frame.safeParse(frame).data?.id
      return id === undefined || !this.requests.has(keyOf(id))
    })
  }

  turnSignal(frame: unknown, dir: 'in' | 'out'): TurnSignal | null {
    const parsed = Frame.safeParse(frame)
    if (!parsed.success) return null
    const { method, id } = parsed.data
    if (dir === 'out' && method === 'session/prompt' && id !== undefined && String(id).startsWith(this.id('steer-'))) return null
    if (dir === 'out' && method === 'session/prompt' && this.commandMode(Prompt.safeParse(parsed.data.params).data?.prompt.map((part) => part.text ?? '').join('') ?? '')) return null
    if (dir === 'out') return method === 'session/prompt' ? 'prompt' : method && RESTORING.has(method) ? 'session-load' : method === 'session/new' || method === 'session/fork' ? 'session-new' : method === 'session/cancel' ? 'cancel' : null
    // Updates, the agent's own requests, and the answer to the prompt itself.
    return method === 'session/update' || (method !== undefined && id !== undefined) || (id !== undefined && (String(id).startsWith(this.id('prompt-')) || String(id).startsWith(this.id('steer-')))) ? 'turn' : null
  }

  ready(): boolean { return this.session !== null && this.setup && this.modelsRead && this.initial.size === 0 && this.deferredChoices.length === 0 && !this.startError && !this.exited }
  catalogComplete(): boolean {
    return this.catalogOnly && (this.dialect.models ? this.modelsRead : this.ready() && this.probeModels.length === 0)
  }
  failure(): string | null { return this.startError ?? (this.exited && !this.session ? `${this.name} 进程已退出` : null) }
  explainFailure(stderr: string): string | null { return this.dialect.signIn?.signedOut?.test(stderr) ? this.signedOut() : null }
  private signedOut(): string { return `${this.name} 未登录，请先${this.dialect.signIn?.hint ?? '在终端里登录'}后重试` }
  sessionLost(): boolean { return this.lost }
  activeTurnRef(): string | null { return this.turn?.ref ?? null }

  activity(): ChatTurnActivity { return this.pending.size || this.antumi.pending || (!this.turn && this.plans.size) ? 'awaiting' : this.turn || this.changing() ? 'running' : 'idle' }
  waitingPlans(): string[] { return this.turn ? [] : [...this.plans.keys()] }
  providerSessionId(): string | null { return this.session }
  canSteer(): boolean { return Boolean(this.steerBy && this.session && this.turn && !this.stopping && !(this.steerBy.mode === 'takeover' && this.pending.size > 0)) }

  rewindTarget(ref: string): unknown { return this.dialect.rewind ? this.userMessages.get(ref) ?? null : this.placements.get(ref) ?? null }

  rewindTo(target: unknown, _text: string, files: boolean): { frame: unknown; sends: boolean } {
    const rewind = this.dialect.rewind
    if (!rewind || typeof target !== 'string') throw new Rejection('rewind-unsupported', `${this.name} 不能在原处回退这条消息`)
    if (!this.ready() || !this.session) throw new Rejection('chat-starting', `${this.name} 尚未就绪`)
    if (this.turn) throw new Rejection('chat-busy', `${this.name} 正在处理上一条消息`)
    return { frame: rpc(this.id(`rewind-${this.rewinds.size + 1}`), rewind.method, rewind.params(this.session, target, files)), sends: false }
  }

  rewound(frame: unknown): string | null | 'pending' {
    const id = Frame.safeParse(frame).data?.id
    const answer = id === undefined ? undefined : this.rewinds.get(keyOf(id))
    return answer === undefined ? 'pending' : answer
  }

  steer(text: string, images: readonly ChatImageFile[] = [], references?: readonly ChatReference[], literalSlashPrompt?: boolean): ChatOutgoing {
    if (!this.steerBy) throw new Rejection('chat-no-steer', `${this.name} ACP 不支持向正在执行的回合追加消息`)
    if (this.steerBy.mode === 'takeover' && this.turn && !this.stopping && this.pending.size > 0) throw new Rejection('chat-no-steer', '请先处理当前待确认请求，再插入消息')
    if (!this.canSteer()) throw new Rejection('chat-no-steer', '没有可以追加消息的回合')
    if (images.length && !this.images) throw new Rejection('chat-images-unsupported', `此 ${this.name} CLI 不支持图片输入`)
    const { method, key, meta } = this.steerBy
    const literal = this.literal(text, references, literalSlashPrompt)
    const metadata = literal ? { ...meta, [ACP_LITERAL_PROMPT]: true } : meta
    const id = this.id(`steer-${this.steers + 1}`)
    const params = (prompt: unknown[]) => ({ sessionId: this.session, [key]: prompt, ...(metadata ? { _meta: metadata } : {}) })
    const wire = rpc(id, method, params([{ type: 'text', text }, ...images.map((image) => ({ type: 'image', mimeType: image.mime, data: Buffer.from(image.read()).toString('base64') }))]))
    this.assertWireSize(wire)
    return { wire, logged: rpc(id, method, params([{ type: 'text', text }])) }
  }
  queuedToSend() { return this.ready() && !this.turn && !this.changing() ? this.execution ?? this.queue.next() : null }
  takeTurnRequests(): Array<{ turn: string; requests: ChatModelRequest[] }> { const taken = this.turnRequests; this.turnRequests = []; return taken }
  takeMessages(): StageMessage[] { const taken = this.messages; this.messages = []; return taken }

  supportsImageInput(): boolean { return this.images }

  send(text: string, images: readonly ChatImageFile[] = [], references?: readonly ChatReference[], literalSlashPrompt?: boolean): ChatOutgoing {
    if (!this.ready()) throw new Rejection('chat-starting', `${this.name} 尚未就绪`)
    if (this.turn) throw new Rejection('chat-busy', `${this.name} 正在处理上一条消息`)
    if (this.changing()) throw new Rejection('chat-option-changing', `请等待 ${this.name} 确认配置变更`)
    if (images.length && !this.images) throw new Rejection('chat-images-unsupported', `此 ${this.name} CLI 不支持图片输入`)
    const base = { sessionId: this.session, prompt: [{ type: 'text', text }] }
    const logged = rpc(this.id(`prompt-${this.turns + 1}`), 'session/prompt', base)
    const literal = this.literal(text, references, literalSlashPrompt)
    // ACP has no system prompt, so the start note goes ahead of the process's first prompt, and
    // only on the wire: the chat, its search and its handoffs show the message alone. A command
    // goes as it is, the note waiting for the next message that is none.
    const start = !this.dialect.noteAtLaunch && !this.noted && !this.command(text, literal) ? [startNote({ instructions: this.options.instructions, knowledgeBase: this.options.knowledgeBase, todos: Boolean(this.options.mcp) && this.options.todos !== false }), this.dialect.startNote?.(this.options)].filter(Boolean).join('\n\n') : null
    const note = `${start ? `${start}\n\n` : ''}${this.planNote(text, literal)}`
    const wire = rpc(this.id(`prompt-${this.turns + 1}`), 'session/prompt', {
      ...base,
      prompt: [{ type: 'text', text: `${note}${text}` }, ...images.map((image) => ({ type: 'image', mimeType: image.mime, data: Buffer.from(image.read()).toString('base64') }))],
      ...(literal ? { _meta: { [ACP_LITERAL_PROMPT]: true } } : {})
    })
    this.assertWireSize(wire)
    return { wire, logged }
  }

  // What leads a message in plan mode where the agent plans in its reply (AcpDialect.replyPlan).
  private planNote(text: string, literal = false): string {
    return this.dialect.replyPlan && this.held === 'plan' && !this.command(text, literal) ? `${this.dialect.replyPlan.note}\n\n` : ''
  }

  private literal(text: string, references: readonly ChatReference[] | undefined, literalSlashPrompt: boolean | undefined): boolean {
    return Boolean(this.dialect.literalSlashPrompt && (literalSlashPrompt ?? isLiteralSlashPrompt(text, references)))
  }

  // A message the agent may read as its own command (OpenCode's /compact): it reads one only where
  // the text starts with the slash.
  private command(text: string, literal: boolean): boolean {
    return !literal && text.trim().startsWith('/')
  }

  private assertWireSize(wire: unknown): void {
    const limit = this.dialect.maxLineBytes
    const size = limit ? Buffer.byteLength(JSON.stringify(wire)) + 1 : 0
    if (limit && size > limit) throw new Rejection('chat-prompt-too-large', `这条消息约 ${Math.ceil(size / 1024 / 1024)} MB，${this.name} 一次最多接收 ${Math.floor(limit / 1024 / 1024)} MB，请减少或缩小图片后再发`)
  }

  // The folders the session works in besides its own: the conversation's other projects, and the
  // user's vault where the stage may write it.
  private roots(): string[] {
    return [...this.options.extraDirs, ...(this.options.knowledgeBase?.write ? [this.options.knowledgeBase.path] : [])]
  }

  setOption(option: ChatOption, value: string): unknown[] {
    if (!this.ready()) throw new Rejection('chat-starting', `${this.name} 尚未就绪`)
    if (this.turn) throw new Rejection('chat-busy', '请在回合结束后切换模式或模型')
    if (this.changing()) throw new Rejection('chat-option-changing', `请等待 ${this.name} 确认上一项配置变更`)
    return [this.change(option, value, this.id(`config-${this.serial + 1}`))]
  }

  private changing(): boolean {
    return this.modeChanges.size > 0 || [...this.requests.values()].some((request) => ['session/set_config_option', 'session/set_mode', 'session/set_model'].includes(request.method))
  }

  optionResult(frame: unknown): { pending: boolean; error: string | null } {
    const id = Frame.safeParse(frame).data?.id
    return id === undefined ? { pending: false, error: null } : { pending: this.requests.has(keyOf(id)), error: this.optionErrors.get(keyOf(id)) ?? null }
  }

  // initial: setting up a start, where a process-flag mode may still need its session out of plan.
  private change(option: ChatOption, value: string, id: string, initial = false): unknown {
    if (option === 'permissionMode' && this.options.planOnly && value !== 'plan') throw new Rejection('plan-only', '此阶段只能规划')
    if (option === 'permissionMode' && !this.options.planOnly && this.options.readOnly && value !== this.readOnlyPermissionMode()) throw new Rejection('plan-only', '只读成员不能换模式')
    if (option === 'permissionMode' && value === 'fullAccess' && !this.canUseFullAccess()) throw new Rejection('chat-option-invalid', '当前会话有只读或访问限制，无法使用 Full Access')
    if (option === 'permissionMode' && this.dialect.modeCommand) {
      const mode = this.commandModes().find((offered) => offered === value)
      if (!mode) throw new Rejection('chat-option-invalid', `${this.name} 不支持 ${value}`)
      return this.modePrompt(id, mode)
    }
    if (!initial && option === 'permissionMode' && this.dialect.processBypass && (this.inProcessBypass() || value === 'bypass')) {
      throw new Rejection('chat-option-invalid', `${this.name} 切换全部放行模式需要重启会话进程`)
    }
    if (!initial && option === 'permissionMode' && this.dialect.processAuto && (this.inProcessAuto() || value === 'auto')) {
      throw new Rejection('chat-option-invalid', `${this.name} 切换自动审核模式需要重启会话进程`)
    }
    if (option === 'effort') return this.changeEffort(value, id)
    const category = option === 'permissionMode' ? 'mode' : 'model'
    const config = this.config.find((entry) => entry.category === category)
    const wanted = option === 'permissionMode' ? this.nativeMode(value) : value
    const offered = config && (category === 'model' ? this.offered(valuesOf(config)) : valuesOf(config))
    if (!config || !offered?.some((entry) => entry.value === wanted)) throw new Rejection('chat-option-invalid', `${this.name} 没有提供 ${option}: ${value}`)
    if (option === 'permissionMode' && !this.hasMode(value)) throw new Rejection('chat-option-invalid', `${this.name} 不支持 ${value}`)
    if (this.modern.has(category)) return rpc(id, 'session/set_config_option', { sessionId: this.session, configId: config.id, value: wanted })
    return rpc(id, category === 'mode' ? 'session/set_mode' : 'session/set_model', { sessionId: this.session, ...(category === 'mode' ? { modeId: wanted } : { modelId: wanted }) })
  }

  // The session lists a level only after one is set. Until then the catalog's id is what the CLI accepts.
  private changeEffort(value: string, id: string): unknown {
    const modelId = this.config.find((entry) => entry.category === 'model')?.currentValue
    const live = this.config.find((entry) => entry.category === 'thought_level')
    const catalog = modelId ? this.thoughts.get(modelId) : undefined
    const configId = live?.id ?? catalog?.id
    const allowed = live ? valuesOf(live) : catalog?.values ?? []
    const wanted = allowed.find((entry) => entry.value === value) ?? allowed.find((entry) => this.effortValue(entry.value) === value)
    if (!configId || !wanted) throw new Rejection('chat-option-invalid', `${this.name} 没有提供 effort: ${value}`)
    return rpc(id, 'session/set_config_option', { sessionId: this.session, configId, value: wanted.value })
  }

  private modelChange(request: Request): boolean {
    if (request.method === 'session/set_model') return true
    if (request.method !== 'session/set_config_option') return false
    const configId = z.looseObject({ configId: z.string().optional() }).safeParse(request.params).data?.configId
    return configId !== undefined && configId === this.config.find((entry) => entry.category === 'model')?.id
  }

  respond(requestId: string, answer: ChatAnswer): unknown[] {
    if (this.plans.has(requestId)) return this.respondPlan(requestId, answer)
    const pending = this.pending.get(requestId)
    if (!pending) throw new Rejection('chat-request-gone', '这个请求已结束')
    if (pending.kind === 'formApproval' && pending.form) {
      const { field, allow, allowForSession, deny } = pending.form
      const value = answer.decision === 'deny' ? deny : answer.decision === 'allowForSession' ? allowForSession ?? allow : allow
      return [result(pending.rawId, { action: 'accept', content: { [field]: value } })]
    }
    if (pending.kind === 'permissionQuestion') {
      if (answer.decision === 'deny') return [result(pending.rawId, { outcome: { outcome: 'cancelled' } })]
      const selected = answer.answers?.question
      const option = selected?.length === 1 ? pending.options?.find((option) => option.optionId === selected[0] && option.kind === 'allow_once') : undefined
      if (!option) throw new Rejection('chat-option-invalid', '请选择提供的一个回答')
      return [result(pending.rawId, { outcome: { outcome: 'selected', optionId: option.optionId } })]
    }
    if (pending.kind === 'permission') {
      if (pending.planRunMode) {
        if (answer.saved) return this.cancelFrames()
        if (answer.decision !== 'deny' && (this.options.planOnly || this.options.readOnly)) throw new Rejection('plan-only', '此阶段只能规划，请先保存计划')
        if (answer.decision !== 'deny' && answer.mode && answer.mode !== pending.planRunMode) throw new Rejection('chat-option-invalid', `${this.name} 的计划只能在 ${pending.planRunMode} 模式执行`)
      }
      // A bare decision, as the overview's quick buttons send, takes the agent's option of that kind.
      const bare = answer.decision === 'allow' || (pending.planRunMode && answer.decision === 'allowForSession') ? 'allow_once' : answer.decision === 'allowForSession' ? 'allow_always' : null
      const selected = pending.options?.find((option) => answer.choice ? option.optionId === answer.choice : option.kind === bare)
      if (answer.choice && !selected) throw new Rejection('chat-option-invalid', `${this.name} 未提供这个审批选项`)
      if (!selected && answer.decision !== 'deny') throw new Rejection('chat-option-invalid', `请选择 ${this.name} 提供的具体审批选项`)
      const answered = result(pending.rawId, { outcome: selected ? { outcome: 'selected', optionId: selected.optionId } : { outcome: 'cancelled' } })
      if (pending.planRunMode && selected?.kind.startsWith('allow') && this.dialect.planApprovalSetsMode) return [answered, this.change('permissionMode', pending.planRunMode, this.id(`plan-run-${encodeURIComponent(requestId)}`))]
      return [answered]
    }
    if (pending.kind === 'question') {
      const answers = Object.entries(answer.answers ?? {}).map(([questionId, selectedOptionIds]) => ({ questionId, selectedOptionIds }))
      return [result(pending.rawId, { outcome: answer.decision === 'deny' ? { outcome: 'cancelled' } : { outcome: 'answered', answers } })]
    }
    if (pending.kind === 'formQuestion') {
      if (answer.decision === 'deny') return [result(pending.rawId, { action: 'decline' })]
      const item = this.items.get(pending.itemId)
      const asked = item?.kind === 'question' ? item.questions : []
      const fields: Array<[string, string | string[]]> = []
      for (const question of asked) {
        const other = question.freeTextField
        const picked = other === question.id ? [] : answer.answers?.[question.id] ?? []
        const typed = other ? answer.answers?.[other] ?? [] : []
        if (picked.some((value) => !question.options.some((option) => option.id === value))) throw new Rejection('chat-option-invalid', '请选择提供的回答')
        if (other && typed.length) {
          const text = typed[0]?.trim()
          if (typed.length !== 1 || !text || (!question.multiSelect && picked.length)) throw new Rejection('chat-option-invalid', '请提交一个自填答案')
          fields.push([other, text])
        }
        if (question.multiSelect) fields.push([question.id, picked])
        else if (picked.length === 1 && picked[0] !== undefined) fields.push([question.id, picked[0]])
        else if (!typed.length) throw new Rejection('chat-option-invalid', '每个问题请选择一个回答')
      }
      return [result(pending.rawId, { action: 'accept', content: Object.fromEntries(fields) })]
    }
    if (answer.saved) return this.cancelFrames()
    if (answer.decision === 'deny') return [result(pending.rawId, { outcome: { outcome: 'rejected' } })]
    if (this.options.planOnly || this.options.readOnly) throw new Rejection('plan-only', '此阶段只能规划，请先保存计划')
    const plan = this.dialect.requests?.plan
    const runMode = plan?.runMode ?? 'ask'
    if (answer.mode && answer.mode !== runMode) throw new Rejection('chat-option-invalid', `${this.name} 的计划只能在 ${plan?.runModeLabel ?? runMode} 模式执行`)
    return [this.change('permissionMode', runMode, this.id(`plan-mode-${encodeURIComponent(requestId)}`))]
  }

  // A reply's plan (AcpDialect.replyPlan): keeping it for later, or sending it back, is one more
  // turn in plan mode; carrying it out switches to the mode picked for it, then runs it (execution).
  private respondPlan(requestId: string, answer: ChatAnswer): unknown[] {
    if (this.turn) throw new Rejection('chat-busy', `${this.name} 正在处理上一条消息`)
    const prompt = (text: string) => rpc(this.id(`prompt-${this.turns + 1}`), 'session/prompt', { sessionId: this.session, prompt: [{ type: 'text', text: `${this.planNote(text)}${text}` }] })
    if (answer.saved) return [prompt(PLAN_SAVED)]
    if (answer.decision === 'deny') return [prompt(planContinue(answer.message))]
    if (this.options.planOnly || this.options.readOnly) throw new Rejection('plan-only', '此阶段只能规划，请先保存计划')
    const wanted = answer.mode ?? (answer.decision === 'allowForSession' ? 'acceptEdits' : 'ask')
    const mode = this.commandModes().find((offered) => offered === wanted && offered !== 'plan')
    if (!mode) throw new Rejection('chat-option-invalid', `${this.name} 不能在 ${wanted} 模式执行计划`)
    return [this.modePrompt(this.id(`reply-plan-${encodeURIComponent(requestId)}`), mode)]
  }

  private offerPlan(ref: string, text: string, at: number): void {
    const requestId = `plan:${ref}`
    const itemId = `a:${requestId}`
    this.items.put({ id: itemId, kind: 'approval', requestId, tool: 'plan', title: '计划', detail: text, toolItemId: null, decisions: ['allow', 'allowForSession', 'deny'], resolution: null }, at)
    this.plans.set(requestId, itemId)
  }

  // A message answers the plans waiting by the mode it goes in: plan keeps planning, any other
  // carries them out.
  private answerPlans(at: number): void {
    const mode = this.held === 'plan' ? null : this.held
    for (const requestId of [...this.plans.keys()]) this.resolvePlan(requestId, mode === null ? 'denied' : mode === 'ask' ? 'allowed' : 'allowedForSession', mode, at)
  }

  private resolvePlan(requestId: string, resolution: 'allowed' | 'allowedForSession' | 'denied' | 'cancelled', mode: ChatPermissionMode | null, at: number): void {
    const itemId = this.plans.get(requestId)
    this.plans.delete(requestId)
    const item = itemId ? this.items.get(itemId) : undefined
    if (item?.kind === 'approval') this.items.put({ ...item, resolution, ...(mode ? { mode } : {}) }, at)
  }

  interrupt(): unknown[] {
    if (!this.turn) throw new Rejection('chat-idle', '没有正在执行的回合')
    return this.cancelFrames()
  }

  private cancelFrames(): unknown[] {
    return [...[...this.pending.values()].map((pending) => result(pending.rawId, pending.kind === 'formQuestion' || pending.kind === 'formApproval' ? { action: 'cancel' } : { outcome: { outcome: 'cancelled' } })), { jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.session } }]
  }

  logged(frame: unknown): unknown | null {
    const parsed = Frame.safeParse(frame)
    if (!parsed.success) return null
    const id = parsed.data.id
    // Of a subagent's session, only what its card shows: its words, its calls, its own subagents.
    const update = parsed.data.method === 'session/update' ? z.looseObject({ sessionId: z.string(), update: Update }).safeParse(parsed.data.params).data : undefined
    // Drop replayed turn history during session/load (before session setup completes) so logs and replays never duplicate messages or tools,
    // while keeping post-setup idle control chunks such as Gemini's [MODE_UPDATE].
    if (update && !this.setup && ['user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'session_info_update'].includes(update.update.sessionUpdate)) return null
    if (update && update.sessionId !== this.session && this.subagents.has(update.sessionId) && !['agent_message_chunk', 'tool_call', 'subagent_spawned'].includes(update.update.sessionUpdate)) return null
    const kept = id === undefined ? this.kept.get(JSON.stringify(frame)) : undefined
    this.kept.delete(JSON.stringify(frame))
    // ACP has no final full-text message: every delta is needed for recovery.
    return stripImageBytes(kept ?? frame)
  }

  private isSteerRequest(frame: Frame): boolean {
    if (!this.steerBy || frame.method !== this.steerBy.method || frame.id === undefined) return false
    return frame.method !== 'session/prompt' || String(frame.id).startsWith(this.id('steer-'))
  }

  private nextTakeover(): [string, Steering] | undefined {
    return this.turn ? [...this.steering].find(([, entry]) => entry.steerBy.mode === 'takeover' && entry.turnRef === this.turn?.ref) : undefined
  }

  private ensureTurnRequest(): RequestDraft | null {
    const turn = this.turn
    if (!turn) return null
    if (!turn.currentRequest) {
      turn.currentRequest = createRequestDraft(null)
    }
    return turn.currentRequest
  }

  private closeTurnRequest(): void {
    const turn = this.turn
    if (!turn) return
    if (turn.currentRequest) {
      turn.requests.push(turn.currentRequest)
      turn.currentRequest = null
    }
  }

  private attributeSegmentTokens(rawResult: unknown): void {
    const turn = this.turn
    if (!turn) return
    this.closeTurnRequest()
    const segment = turn.requests.slice(turn.segmentStartIndex)
    turn.segmentStartIndex = turn.requests.length
    const resolveOutput = (outputTokens: number | null | undefined, thoughtTokens: number | null | undefined, req: RequestDraft) =>
      this.dialect.outputIncludesThought
        ? visibleOutputTokens({ totalOutput: outputTokens, thinkingTokens: thoughtTokens, hadThinking: req.hadThinking, hadToolCall: req.hadToolCall })
        : separateOutputTokens({ replyOutput: outputTokens, thoughtTokens, hadThinking: req.hadThinking, hadToolCall: req.hadToolCall })
    // What the agent wrote in total, thinking included, as a turn's usage does: a dialect whose usage
    // counts thought tokens in its output already says so, one that keeps them apart has them added here.
    const written = (outputTokens: number | null | undefined, thoughtTokens: number | null | undefined) =>
      outputTokens == null ? undefined : outputTokens + (this.dialect.outputIncludesThought ? 0 : (thoughtTokens ?? 0))
    if (segment.length === 1) {
      const req = segment[0]
      const tokens = this.responseTokens(rawResult)
      if (req) {
        req.reportedOutputTokens = written(tokens?.outputTokens, tokens?.thoughtTokens)
        req.outputTokens = resolveOutput(tokens?.outputTokens, tokens?.thoughtTokens, req)
      }
    } else if (segment.length > 1) {
      const req = segment.at(-1)
      const last = this.dialect.lastRequestTokens?.(rawResult)
      if (req && last) {
        req.reportedOutputTokens = written(last.outputTokens, last.thoughtTokens)
        req.outputTokens = resolveOutput(last.outputTokens, last.thoughtTokens, req)
      }
    }
  }

  private finishPending(id: string): void {
    this.pending.delete(id)
    if (this.turn && this.pending.size === 0 && this.turn.activeTools.size === 0 && !this.antumi.pending) {
      this.closeTurnRequest()
    }
  }

  private recordTakeoverSegment(result: unknown): void {
    const stop = z.looseObject({ stopReason: z.string().optional() }).safeParse(result).data?.stopReason
    if (this.turn) {
      if (stop === 'cancelled') this.turn.interrupted = true
      if (stop === 'refusal') this.turn.error ??= `${this.name} 拒绝了请求`
      this.attributeSegmentTokens(result)
      this.turn.usage = mergeTurnTokens(this.turn.usage, this.responseTokens(result))
      this.turn.runtimeError = null
      this.turn.runtimeErrorHadOutput = false
      this.turn.runtimeErrorRetryTools?.clear()
    }
  }

  private sent(frame: Frame, { at, ref, images = [], strict = false, references, deliveryAttempt, literalSlashPrompt }: Extract<ChatRecord, { dir: 'out' }>): void {
    if (frame.method) {
      if (frame.id !== undefined) {
        this.requests.set(keyOf(frame.id), { method: frame.method, params: frame.params })
        this.serial++
      }
      if (frame.method === this.dialect.rewind?.method && frame.id !== undefined) this.rewinds.set(keyOf(frame.id), 'pending')
      if (this.isSteerRequest(frame) && this.steerBy && frame.id !== undefined) {
        this.steers++
        const params = SteerParams.safeParse(frame.params).data
        const blocks = z.array(Content).safeParse(params?.[this.steerBy.key]).data ?? []
        const text = blocks.map((part) => part.text ?? '').join('')
        this.steering.set(keyOf(frame.id), { text, images: [...images], ref: ref ?? this.id(`steer-${this.steers}`), turnRef: this.turn?.ref ?? null, strict, steerBy: this.steerBy, references, deliveryAttempt, literalSlashPrompt: params?._meta?.[ACP_LITERAL_PROMPT] })
        return
      }
      if (frame.method === 'initialize') this.initSent = true
      else if (frame.method === 'authenticate') this.authSent = true
      else if (frame.method === this.dialect.models?.method) this.modelsSent = true
      else if (OPENING.has(frame.method)) this.sessionSent = true
      else if (frame.method === 'session/cancel') { this.stopping = true; this.execution = null; this.owed.delete(READ_ONLY_CANCEL) }
      else if (['session/set_config_option', 'session/set_model'].includes(frame.method) && frame.id !== undefined && !String(frame.id).startsWith(this.id('initial-'))) this.clearDeferredInitial()
      else if (frame.method === 'session/prompt' && frame.id !== undefined) {
        const prompt = Prompt.safeParse(frame.params)
        if (!prompt.success) return
        const sentText = prompt.data.prompt.map((part) => part.text ?? '').join('')
        const mode = ref ? null : this.commandMode(sentText)
        if (mode) {
          const planRun = this.id('reply-plan-')
          this.modeChanges.set(keyOf(frame.id), { mode, plan: String(frame.id).startsWith(planRun) ? decodeURIComponent(String(frame.id).slice(planRun.length)) : null })
          return
        }
        this.clearDeferredInitial()
        // A reply plan's answer goes with the plan note on it, which the chat leaves out.
        const note = this.dialect.replyPlan ? `${this.dialect.replyPlan.note}\n\n` : null
        const text = note && sentText.startsWith(note) ? sentText.slice(note.length) : sentText
        if (!this.command(text, this.literal(text, references, literalSlashPrompt))) this.noted = true
        this.answerPlans(at)
        const eventRef = ref ?? `${this.dialect.idPrefix}:${++this.turns}`
        if (ref) this.turns++
        this.queue.sent(ref)
        if (ref === this.execution?.ref) this.execution = null
        this.stopping = false
        this.turn = {
          id: keyOf(frame.id),
          ref: eventRef,
          began: at,
          text: '',
          block: null,
          blocks: 0,
          requests: [],
          currentRequest: null,
          activeTools: new Set(),
          settledTools: new Set(),
          segmentStartIndex: 0,
          ...(this.dialect.replyPlan && this.held === 'plan' ? { plan: true } : {})
        }
        this.turnCost = this.sessionCost
        this.turnCostReported = false
        this.items.put({ id: `u:${eventRef}`, kind: 'user', text, images: [...images] }, at)
        this.messages.push({ role: 'user', text: messageText(text, images), eventKey: `chat:${eventRef}:user`, complete: false })
        this.place(eventRef, text)
      }
      return
    }
    if (frame.id === undefined) return
    const id = keyOf(frame.id)
    this.owed.delete(id)
    const pending = this.pending.get(id)
    if (!pending) return
    const outcome = PermissionOutcome.safeParse(frame.result).data?.outcome
    const item = this.items.get(pending.itemId)
    if (item?.kind === 'approval' && pending.form) {
      const { field, allow, allowForSession, deny } = pending.form
      const value = z.looseObject({ action: z.literal('accept'), content: z.record(z.string(), z.unknown()) }).safeParse(frame.result).data?.content[field]
      const resolution = value === allow ? 'allowed' : value !== undefined && value === allowForSession ? 'allowedForSession' : value === deny ? 'denied' : 'cancelled'
      this.items.put({ ...item, resolution, chosen: typeof value === 'string' ? value : null }, at)
    } else if (item?.kind === 'approval') {
      const choice = pending.options?.find((option) => option.optionId === outcome?.optionId)
      const resolution = outcome?.outcome === 'accepted' || choice?.kind === 'allow_once' ? 'allowed' : choice?.kind === 'allow_always' ? 'allowedForSession' : outcome?.outcome === 'cancelled' ? 'cancelled' : 'denied'
      this.items.put({ ...item, resolution, chosen: outcome?.optionId ?? null, ...(pending.planRunMode && resolution === 'allowed' ? { mode: pending.planRunMode } : outcome?.outcome === 'accepted' ? { mode: 'ask' as const } : {}) }, at)
      // CreatePlan acceptance creates an artifact and ends the planning turn. Execution needs
      // its own prompt; deriving it from the logged acceptance also survives a core restart.
      const plan = this.dialect.requests?.plan
      if (pending.kind === 'plan' && plan && outcome?.outcome === 'accepted') this.execution = { text: plan.prompt, images: [], ref: `${this.id('plan')}:${this.stageId}:${id}` }
    } else if (item?.kind === 'question') {
      if (pending.kind === 'formQuestion') {
        const accepted = z.looseObject({ action: z.literal('accept'), content: z.record(z.string(), z.union([z.string(), z.array(z.string())])) }).safeParse(frame.result).data
        this.items.put({ ...item, answers: accepted ? Object.fromEntries(Object.entries(accepted.content).map(([field, value]) => [field, Array.isArray(value) ? value : [value]])) : null, resolution: accepted ? 'answered' : 'cancelled' }, at)
        this.finishPending(id)
        return
      }
      if (pending.kind === 'permissionQuestion') {
        const selected = pending.options?.find((option) => option.optionId === outcome?.optionId && option.kind === 'allow_once')
        this.items.put({ ...item, answers: selected ? { question: [selected.optionId] } : null, resolution: selected ? 'answered' : 'cancelled' }, at)
        this.finishPending(id)
        return
      }
      const answered = z.looseObject({ outcome: z.looseObject({ answers: z.array(z.looseObject({ questionId: z.string(), selectedOptionIds: z.array(z.string()) })) }) }).safeParse(frame.result)
      const answers = answered.success ? Object.fromEntries(answered.data.outcome.answers.map((answer) => [answer.questionId, answer.selectedOptionIds])) : null
      this.items.put({ ...item, answers, resolution: answers ? 'answered' : 'cancelled' }, at)
    }
    this.finishPending(id)
  }

  // The agent's answer to a message sent into the turn: taken, it shows as the user's; refused, it
  // waits for the turn's end, saying why; one meant for that turn alone is dropped instead.
  private steered(id: string, error: string | null, at: number): void {
    const message = this.steering.get(id)
    if (!message) return
    this.steering.delete(id)
    if (error && message.strict) {
      this.items.notice('warning', steerRefusedText(message.text, error), at, { id: `steer-refused:${message.ref}` })
      return
    }
    if (error) {
      const held = !this.turn && this.lastTurnState !== null && this.lastTurnState !== 'completed'
      this.queue.add(message.text, message.ref, message.images, held, message.references, undefined, message.deliveryAttempt, message.literalSlashPrompt)
      this.items.notice('info', `没能插进正在进行的这一轮（${error}），已排到回合结束后发送`, at)
      return
    }
    const block = this.turn?.block ? this.items.get(this.turn.block) : null
    if (block?.kind === 'assistant' || block?.kind === 'reasoning') this.items.put({ ...block, streaming: false }, at)
    if (this.turn) {
      this.closeTurnRequest()
      this.turn.block = null
      if (this.turn.text && !this.turn.text.endsWith('\n')) this.turn.separateText = true
    }
    this.queue.sent(message.ref)
    this.items.put({ id: `u:${message.ref}`, kind: 'user', text: message.text, images: message.images, steer: true }, at)
    this.messages.push({ role: 'user', text: messageText(message.text, message.images), eventKey: `chat:${message.ref}:user`, complete: false })
    this.place(message.ref, message.text)
  }

  // A message sent again under its ref (a retry) keeps where it first went: taking it back from
  // there takes the attempts after it too.
  private place(ref: string, text: string): void {
    if (!this.placements.has(ref)) this.placements.set(ref, { text, after: this.lastReply, reply: null })
  }

  // A thought's id names its message and the part (msg_…:reasoning:0).
  private replied(messageId: string): void {
    const id = messageId.split(':', 1)[0] ?? messageId
    this.lastReply = id
    // A message taken into the running turn may land while the reply it interrupts is still going.
    for (const placement of this.placements.values()) if (placement.reply === null && placement.after !== id) placement.reply = id
  }

  private receive(frame: Frame, at: number): void {
    if (this.todos?.method && frame.method === this.todos.method) {
      const scope = z.looseObject({ sessionId: z.string().optional() }).safeParse(frame.params).data?.sessionId
      if (this.turn && (!scope || scope === this.session)) {
        const todos = this.todos.update(frame.params)
        if (todos) this.state.setTodos(todos, this.turn.ref, at)
      }
      if (frame.id !== undefined) this.owed.set(keyOf(frame.id), result(frame.id, {}))
      return
    }
    if (frame.method && frame.id !== undefined) { this.reverse(frame, at); return }
    if (frame.method === 'session/update') {
      const update = z.looseObject({ sessionId: z.string(), update: Update }).safeParse(frame.params)
      if (!update.success) return
      if (this.session && update.data.sessionId !== this.session) {
        const subagent = this.subagents.get(update.data.sessionId)
        if (subagent && this.turn) this.subagentUpdate(subagent, update.data.update, at)
        return
      }
      this.update(update.data.update, frame, at)
      return
    }
    if (frame.id === undefined) return
    const id = keyOf(frame.id)
    const request = this.requests.get(id)
    if (!request) return
    this.requests.delete(id)
    this.initial.delete(id)
    if (request.method === this.dialect.rewind?.method) {
      this.rewinds.set(id, frame.error ? frame.error.message : this.dialect.rewind.outcome(frame.result))
      return
    }
    const entry = this.steering.get(id)
    if (entry) {
      if (frame.error?.code === METHOD_NOT_FOUND) this.steerBy = null
      if (frame.error) {
        this.steered(id, frame.error.code === METHOD_NOT_FOUND ? `这个版本的 ${this.name} 不支持插话` : frame.error.message, at)
        return
      }
      if (entry.steerBy.mode === 'takeover' && this.turn && entry.turnRef === this.turn.ref) this.recordTakeoverSegment(frame.result)
      this.steered(id, entry.steerBy.outcome(frame.result), at)
      return
    }
    const change = this.modeChanges.get(id)
    if (change) {
      this.modeChanges.delete(id)
      if (frame.error) {
        this.optionErrors.set(id, frame.error.message)
        if (change.plan) this.items.notice('error', `${this.name} 没能切换到执行计划的模式：${frame.error.message}`, at)
      } else {
        this.held = change.mode
        if (change.plan) {
          this.resolvePlan(change.plan, change.mode === 'ask' ? 'allowed' : 'allowedForSession', change.mode, at)
          this.execution = { text: PLAN_RUN, images: [], ref: `${this.id('plan')}:${this.stageId}:${change.plan}` }
        }
      }
      this.publishConfig()
      return
    }
    const probing = String(frame.id).startsWith(this.id('probe-'))
    if (request.method === this.dialect.models?.method) {
      this.modelsRead = true
      const listed = frame.error ? null : this.dialect.models.parse(frame.result)
      if (listed) this.readModels(listed)
      if (this.catalogOnly) {
        if (frame.error) this.startError = errorDetail(frame.error.data) ?? frame.error.message
        else if (!listed) this.startError = `${this.name} 返回了无效的模型列表`
        this.state.set({ models: this.models })
      }
      else if (this.setup) {
        this.nextInitial(at)
        this.publishConfig()
      }
      return
    }
    if (frame.error) {
      if (probing) {
        this.nextProbe()
        if (!this.probeModels.length && !this.initial.size) this.publishConfig()
        return
      }
      if (['session/set_config_option', 'session/set_mode', 'session/set_model'].includes(request.method)) this.optionErrors.set(id, frame.error.message)
      if (request.method === 'session/prompt') {
        if (this.turn?.id === id) {
          const next = this.nextTakeover()
          if (next) {
            this.closeTurnRequest()
            this.turn.segmentStartIndex = this.turn.requests.length
            this.turn.error ??= frame.error.message
            this.turn.id = next[0]
            this.steered(next[0], null, at)
            return
          }
          const detail = errorDetail(frame.error.data)
          const said = this.dialect.promptError ? this.dialect.promptError(detail, frame.error) : detail && detail !== frame.error.message ? `${frame.error.message}：${detail}` : frame.error.message
          this.finish(this.stopping || this.turn.interrupted ? 'interrupted' : 'failed', said, at, this.turnMetering(null))
        }
      }
      else if (!this.setup || String(frame.id).startsWith(this.id('initial-')) || OPENING.has(request.method)) {
        const detail = errorDetail(frame.error.data)
        const errorText = detail ?? frame.error.message
        // When session/resume fails with a loadable error on a valid session ID, fall back once to session/load.
        if (request.method === 'session/resume' && this.canLoad && !this.loadFallback && /session\/load|failed to read session/i.test(errorText)) {
          this.loadFallback = true
          this.resumeMethod = 'session/load'
          this.sessionSent = false
          return
        }
        this.lost = RESTORING.has(request.method) && (/not found|not resumable|unknown sessionid/i.test(errorText) || Boolean(this.dialect.isSessionLostError?.(errorText)))
        // ACP's auth_required on opening a session: signed out, which a retry alone will not change.
        this.startError = !this.lost && frame.error.code === AUTH_REQUIRED && OPENING.has(request.method) ? this.signedOut() :`${request.method}: ${errorText}`
      }
      else this.items.notice('error', frame.error.message, at)
      return
    }
    if (request.method === 'initialize') {
      const init = Initialized.safeParse(frame.result)
      if (!init.success) { this.startError = `${this.name} ACP 协议版本不兼容，请升级 CLI`; return }
      const extensionError = this.dialect.initializeError?.(frame.result)
      if (extensionError) { this.startError = extensionError; return }
      this.initialized = true
      const resume = Boolean(init.data.agentCapabilities?.sessionCapabilities?.resume)
      this.canLoad = init.data.agentCapabilities?.loadSession ?? false
      this.load = resume || this.canLoad
      this.resumeMethod = this.dialect.preferResume && resume ? 'session/resume' : this.canLoad ? 'session/load' : 'session/resume'
      this.images = init.data.agentCapabilities?.promptCapabilities?.image ?? false
      // Early agents said true; the protocol now names the capability with an object.
      this.directories = Boolean(init.data.agentCapabilities?.sessionCapabilities?.additionalDirectories)
      this.forks = Boolean(init.data.agentCapabilities?.sessionCapabilities?.fork)
      const own = this.dialect.steer
      const version = init.data.agentInfo?.version
      const ownOk = own && (!own.since || !version || !semver.valid(version) || semver.gte(version, own.since))
      this.steerBy = ownOk ? own : init.data._meta?.steering?.supported ? STEERING : null
      const auth = init.data.authMethods ?? []
      const wanted = this.dialect.authMethod
      this.auth = wanted !== undefined && auth.some((method) => method.id === wanted)
      if (wanted && auth.length && !this.auth) this.startError = `${this.name} 没有提供 ${wanted} 认证方式，请在终端登录后重试`
    } else if (request.method === 'authenticate') this.authenticated = true
    else if (OPENING.has(request.method)) {
      const opened = Opened.safeParse(frame.result ?? {})
      if (!opened.success) { this.startError = `${this.name} 返回了无效的会话信息`; return }
      // A loaded session goes on under its id; a new or forked one is named in the answer.
      this.session = opened.data.sessionId ?? (RESTORING.has(request.method) ? this.options.resume : null)
      if (request.method === 'session/new') this.sessionCost = 0
      if (!this.session) { this.startError = `${this.name} 没有返回会话 ID`; return }
      if (this.catalogOnly) {
        const modelConfig = opened.data.configOptions?.find((entry) => entry.category === 'model')
        this.probeModels = modelConfig ? [...new Set(this.offered(valuesOf(modelConfig)).map((entry) => entry.value))].filter((value) => value !== modelConfig.currentValue) : []
        this.catalog(opened.data)
        this.setup = true
        this.nextProbe()
        if (!this.probeModels.length && !this.initial.size) this.publishConfig()
        return
      }
      // The extension holding the modes was started in its mode (commandStartMode): none to set.
      if (this.dialect.modeCommand) this.held = commandStartMode(this.dialect, this.options)
      this.fullAccessSelected = this.options.preferred?.permissionMode === 'fullAccess' && this.canUseFullAccess()
      this.catalog(opened.data, false, at)
      this.setup = true
      const preferred = { ...this.options.preferred, ...(this.options.planOnly ? { permissionMode: 'plan' } : this.options.readOnly ? { permissionMode: this.readOnlyPermissionMode() } : {}) }
      if (!preferred.permissionMode && this.current('permissionMode') === this.dialect.modes.fullAccess && this.dialect.modes.fullAccess) preferred.permissionMode = 'ask'
      this.initialChoices = (this.dialect.modeCommand ? ['model', 'effort'] as const : ['permissionMode', 'model', 'effort'] as const).flatMap((option) => preferred[option] ? [{ option, value: preferred[option] }] : [])
      this.deferredChoices = []
      // A log from before the catalog came second has it already.
      if (this.modelsRead) this.nextInitial(at)
    } else if (request.method === 'session/prompt') {
      if (!this.turn || this.turn.id !== id) return
      const answered = z.looseObject({ stopReason: z.string().optional(), userMessageId: z.string().optional() }).safeParse(frame.result).data
      const stop = answered?.stopReason
      if (answered?.userMessageId && this.turn) this.userMessages.set(this.turn.ref, answered.userMessageId)
      const next = this.nextTakeover()
      if (next) {
        this.recordTakeoverSegment(frame.result)
        this.turn.id = next[0]
        this.steered(next[0], null, at)
        return
      }
      // Some CLI releases report provider failures as a text chunk followed by end_turn, after any
      // reply they already wrote, or via a harness-level failed tool_call_update before end_turn.
      // When a tool runtime failure is still followed by an assistant reply, keep the turn
      // completed so delegations/automations are not falsely aborted, and attach a retry warning.
      const provider = this.peelProviderError(at)
      const runtimeError = this.turn.runtimeError ?? null
      const failure = provider ?? (runtimeError && !this.turn.runtimeErrorHadOutput ? runtimeError : null)
      const notice = provider ?? runtimeError
      const ref = this.turn?.ref ?? null
      const error = stop === 'refusal' ? `${this.name} 拒绝了请求` : failure?.summary ?? this.turn.error ?? null
      this.finish(this.stopping || this.turn.interrupted || stop === 'cancelled' ? 'interrupted' : error ? 'failed' : 'completed', error, at, this.turnMetering(frame.result), frame.result)
      if (notice && ref) {
        this.items.notice('warning', notice.detail, at, {
          id: `${this.id('provider')}:${ref}`,
          action: { kind: 'retryTurn', userItemId: `u:${ref}` }
        })
      }
    } else {
      const mode = this.config.find((entry) => entry.category === 'mode')
      const config = ConfigChange.safeParse(request.params).data
      if (this.dialect.modes.fullAccess && (request.method === 'session/set_mode' ||
        (request.method === 'session/set_config_option' && mode && config?.configId === mode.id))) {
        this.fullAccessSelected = (config?.modeId ?? config?.value) === this.dialect.modes.fullAccess && this.canUseFullAccess()
      }
      const parsed = Configs.safeParse(frame.result)
      if (parsed.data?.configOptions) this.catalog(parsed.data, this.modelChange(request), at)
      else this.acknowledgeConfig(request)
      const planMode = this.id('plan-mode-')
      if (String(frame.id).startsWith(planMode)) {
        const planId = decodeURIComponent(String(frame.id).slice(planMode.length))
        const pending = this.pending.get(planId)
        if (pending?.kind === 'plan' && this.state.current.permissionMode === (this.dialect.requests?.plan?.runMode ?? 'ask')) this.owed.set(planId, result(pending.rawId, { outcome: { outcome: 'accepted' } }))
      }
      if (probing) this.nextProbe()
      if (String(frame.id).startsWith(this.id('initial-'))) this.nextInitial(at)
    }
  }

  private nextProbe(): void {
    const modelConfig = this.config.find((entry) => entry.category === 'model')
    if (!modelConfig || !this.modern.has('model') || !this.session) { this.probeModels = []; return }
    const next = this.probeModels.shift()
    if (!next) return
    const requestId = this.id(`probe-${++this.probes}`)
    this.initial.set(keyOf(requestId), rpc(requestId, 'session/set_config_option', { sessionId: this.session, configId: modelConfig.id, value: next }))
  }

  // Clear deferred choices and any unsent initial requests derived from them (e.g., when replaying
  // an older log where a prompt or manual config change was already sent before model setup).
  // Only asyncLoadModels dialects defer them; the rest keep their initial choices as before.
  private clearDeferredInitial(): void {
    if (!this.dialect.asyncLoadModels) return
    this.deferredChoices = []
    this.initialChoices = this.initialChoices.filter((choice) => choice.option !== 'model' && choice.option !== 'effort')
    for (const option of ['model', 'effort'] as const) {
      const id = keyOf(this.id(`initial-${option}`))
      if (!this.requests.has(id)) this.initial.delete(id)
    }
  }

  private nextInitial(at: number): void {
    if (this.deferredChoices.length && this.config.some((entry) => entry.category === 'model')) {
      this.initialChoices.push(...this.deferredChoices.splice(0))
    }
    while (this.initialChoices.length) {
      const choice = this.initialChoices.shift()
      if (!choice) return
      const { option } = choice
      let { value } = choice
      // Process-level modes are enabled by a CLI flag, not session/set_config_option. A resumed
      // session keeps its mode, so one left planning or read-only goes back to ask to act.
      if (option === 'permissionMode' && ((value === 'bypass' && this.inProcessBypass()) || (value === 'auto' && this.inProcessAuto()))) {
        const current = this.antumiMode(this.current('permissionMode') ?? '')
        if (current !== 'plan' && current !== this.readOnlyPermissionMode()) continue
        value = 'ask'
      }
      // Dialects with asyncLoadModels publish their model catalog in a follow-up config_option_update
      // right after session/load; wait for it instead of dropping saved model/effort choices.
      if (this.dialect.asyncLoadModels && this.options.resume && (option === 'model' || option === 'effort') && !this.options.providerModels && !this.config.some((entry) => entry.category === 'model')) {
        this.deferredChoices.push(choice, ...this.initialChoices.splice(0))
        break
      }
      // A resumed session keeps what it last ran with; setting it again costs a round trip.
      if ((option !== 'permissionMode' || this.hasMode(value)) && this.current(option) === (option === 'permissionMode' ? this.nativeMode(value) : value)) continue
      try {
        const requestId = this.id(`initial-${option}`)
        this.initial.set(keyOf(requestId), this.change(option, value, requestId, true))
        return
      } catch (error) {
        // On a provider, any other model would be the agent's own account's.
        if (option === 'permissionMode' || (option === 'model' && this.options.providerModels)) this.startError = error instanceof Error ? error.message : `${this.name} 不支持所选${option === 'model' ? '模型' : '模式'}`
        else this.items.notice('warning', `${this.name} 未采用保存的 ${option}: ${value}`, at)
      }
    }
    this.enforceLockedMode()
  }

  private current(option: ChatOption): string | null {
    const category = option === 'permissionMode' ? 'mode' : option === 'model' ? 'model' : 'thought_level'
    const value = this.config.find((entry) => entry.category === category)?.currentValue ?? null
    return option === 'effort' && value !== null ? this.effortValue(value) : value
  }

  private effortValue(value: string): string {
    return value === '' ? this.dialect.emptyEffort ?? value : value
  }

  private readModels(models: { value: string; name: string; contextWindow?: number | null; costRate?: string | null; configOptions: AcpConfig[] }[]): void {
    this.thoughts.clear()
    this.models = models.map((model) => {
      const thought = model.configOptions.find((config) => config.category === 'thought_level')
      const values = thought ? valuesOf(thought) : []
      if (thought && values.length) this.thoughts.set(model.value, { id: thought.id, name: thought.name, values })
      return { id: model.value, label: model.name, description: null, efforts: values.map((entry) => this.effortValue(entry.value)), isDefault: false, ...(model.contextWindow != null ? { contextWindow: model.contextWindow } : {}), ...(model.costRate != null ? { costRate: model.costRate } : {}) }
    })
  }

  // The model option of the session config with the cost, window and reasoning levels its dialect
  // reads from each model's own _meta and/or the models list beside it, merging per field and
  // keeping prior metadata across config-only updates that omit the models list.
  private withModelMeta(config: AcpConfig[], listed: z.infer<typeof Opened>['models']): AcpConfig[] {
    const read = this.dialect.modelMeta
    if (!read) return config
    const Grouped = z.looseObject({ group: z.string(), options: z.array(AcpOptionValue) })
    const previous = this.config.find((entry) => entry.category === 'model')
    const prior = previous ? new Map(valuesOf(previous).map((entry) => [entry.value, entry])) : null
    const apply = (entry: AcpOptionValue): AcpOptionValue => {
      const fromEntry = entry._meta !== undefined ? read(entry._meta) : null
      const listedMeta = listed?.availableModels.find((model) => model.modelId === entry.value)?._meta
      const fromListed = listedMeta !== undefined ? read(listedMeta) : null
      const kept = prior?.get(entry.value)
      const contextWindow = entry.contextWindow ?? fromEntry?.contextWindow ?? fromListed?.contextWindow ?? kept?.contextWindow
      const costRate = entry.costRate ?? fromEntry?.costRate ?? fromListed?.costRate ?? kept?.costRate
      const efforts = entry.efforts ?? fromEntry?.efforts ?? fromListed?.efforts ?? kept?.efforts
      return {
        ...entry,
        ...(contextWindow != null ? { contextWindow } : {}),
        ...(costRate != null ? { costRate } : {}),
        ...(efforts !== undefined ? { efforts } : {})
      }
    }
    return config.map((option) => option.category !== 'model' ? option : {
      ...option,
      options: option.options.map((entry) => {
        const single = AcpOptionValue.safeParse(entry)
        if (single.success) return apply(single.data)
        const grouped = Grouped.safeParse(entry)
        return grouped.success ? { ...grouped.data, options: grouped.data.options.map(apply) } : entry
      })
    })
  }

  // A model switch answers with the whole config. A level the new model lacks is left out, and the
  // previous model's level must not stay selected. A one-option update is not that answer.
  private catalog(opened: z.infer<typeof Opened>, dropThought = false, at = 0): void {
    const permissionId = this.dialect.permissionConfigId
    // When a dialect designates permissionConfigId as tool approval, strip competing category='mode'
    // workflow selectors (matching opened.modes below) so mode lookups always target permissionId.
    const options = (opened.configOptions ?? []).filter((entry) => !(this.dialect.sessionModes && entry.category === 'mode') && !(permissionId && entry.category === 'mode' && entry.id !== permissionId))
    const config = this.withModelMeta(permissionId ? options.map((entry) => entry.id === permissionId ? { ...entry, category: 'mode' } : entry) : options, opened.models)
    if ((dropThought || (!this.dialect.models && config.some((entry) => entry.category === 'model'))) && !config.some((entry) => entry.category === 'thought_level')) {
      this.config = this.config.filter((entry) => entry.category !== 'thought_level')
    }
    this.modern = new Set([...this.modern, ...config.flatMap((entry) => entry.category ? [entry.category] : [])])
    const modes = permissionId ? undefined : opened.modes
    const models = opened.models
    const legacy: AcpConfig[] = [
      ...(modes ? [{ id: 'mode', name: 'Mode', category: 'mode', currentValue: modes.currentModeId, options: modes.availableModes.map((mode) => ({ value: mode.id, name: mode.name, description: mode.description })) }] : []),
      ...(models ? [{ id: 'model', name: 'Model', category: 'model', currentValue: models.currentModelId, options: models.availableModels.map((model) => {
        const own = this.dialect.modelMeta?.(model._meta)
        const contextWindow = model.contextWindow ?? own?.contextWindow
        const costRate = model.costRate ?? own?.costRate
        const efforts = own?.efforts
        return { value: model.modelId, name: model.name, description: model.description, ...(contextWindow != null ? { contextWindow } : {}), ...(costRate != null ? { costRate } : {}), ...(efforts !== undefined ? { efforts } : {}) }
      }) }] : [])
    ]
    const next = [...config, ...legacy.filter((entry) => !config.some((one) => one.category === entry.category))]
    this.config = [...this.config.filter((entry) => !next.some((one) => one.id === entry.id || one.category === entry.category)), ...next]
    const model = this.config.find((entry) => entry.category === 'model')
    if (model && this.defaultModel === null) this.defaultModel = model.currentValue
    if (!this.dialect.models && model) {
      const effort = this.config.find((entry) => entry.category === 'thought_level')
      const values = effort ? valuesOf(effort) : []
      if (effort && values.length) this.thoughts.set(model.currentValue, { id: effort.id, name: effort.name, values })
      else if (dropThought || config.some((entry) => entry.category === 'model')) this.thoughts.delete(model.currentValue)
    }
    this.publishConfig()
    if (this.setup && this.deferredChoices.length && !this.turn && !this.changing() && this.config.some((entry) => entry.category === 'model')) {
      this.nextInitial(at)
    }
  }

  // An ack that only echoes the request still has to show the level just chosen.
  private acknowledgeConfig(request: Request): void {
    const value = ConfigChange.safeParse(request.params).data
    const category = request.method === 'session/set_mode' ? 'mode' : request.method === 'session/set_model' ? 'model' : null
    const nextValue = value?.value ?? value?.modeId ?? value?.modelId
    const dropping = this.modelChange(request)
    let config = this.config.map((entry) => entry.id === value?.configId || (category && entry.category === category) ? { ...entry, currentValue: nextValue ?? entry.currentValue } : entry)
    if (dropping) config = config.filter((entry) => entry.category !== 'thought_level')
    const configId = value?.configId
    if (configId && nextValue !== undefined && !config.some((entry) => entry.id === configId)) {
      const thought = this.thoughts.get(config.find((entry) => entry.category === 'model')?.currentValue ?? '')
      if (thought?.id === configId) {
        config = [...config, { id: thought.id, name: thought.name, category: 'thought_level', currentValue: nextValue, options: thought.values }]
        this.modern.add('thought_level')
      }
    }
    this.config = config
    if (dropping && !this.dialect.models && nextValue) this.thoughts.delete(nextValue)
    this.publishConfig()
  }

  private publishConfig(): void {
    if (this.catalogOnly && (this.probeModels.length > 0 || this.initial.size > 0)) return
    const mode = this.config.find((entry) => entry.category === 'mode')
    const model = this.config.find((entry) => entry.category === 'model')
    const effort = this.config.find((entry) => entry.category === 'thought_level')
    const readOnlyMode = this.readOnlyPermissionMode()
    const mappedModes = mode ? valuesOf(mode).flatMap((entry) => {
      const mapped = this.antumiMode(entry.value)
      if (!mapped || (this.options.planOnly && mapped !== 'plan') || (!this.options.planOnly && this.options.readOnly && mapped !== readOnlyMode)) return []
      return mapped === 'fullAccess' && !this.canUseFullAccess() ? [] : [mapped]
    }) : []
    const withAuto = this.allowProcessAuto() && !mappedModes.includes('auto') ? [...mappedModes, 'auto'] : mappedModes
    const permissionModes = this.allowProcessBypass() && !withAuto.includes('bypass') ? [...withAuto, 'bypass'] : withAuto
    const commanded = Boolean(this.dialect.modeCommand)
    const currentMode = mode ? this.antumiMode(mode.currentValue) : null
    this.state.set({
      permissionMode: commanded ? this.held : this.inProcessBypass() ? 'bypass' : this.inProcessAuto() ? 'auto'
        : currentMode === 'fullAccess' && !this.fullAccessSelected ? null : currentMode,
      permissionModes: commanded ? this.commandModes() : permissionModes,
      model: model?.currentValue ?? null,
      models: model ? this.offered(valuesOf(model)).map((entry) => {
        const live = entry.value === model.currentValue ? effort : undefined
        const levels = entry.value === model.currentValue ? (live ? valuesOf(live) : []) : this.thoughts.get(entry.value)?.values
        // Use the same live choices as changeEffort when the catalog can still list an empty default.
        const listed = live && this.dialect.emptyEffort ? undefined : this.models.find((one) => one.id === entry.value)?.efforts
        const efforts = listed ?? levels?.map((level) => this.effortValue(level.value)) ?? entry.efforts?.map((level) => this.effortValue(level)) ?? []
        return { id: entry.value, label: entry.name, description: entry.description ?? null, ...(entry.contextWindow != null ? { contextWindow: entry.contextWindow } : {}), ...(entry.costRate != null ? { costRate: entry.costRate } : {}), efforts, isDefault: entry.value === (this.catalogOnly ? (this.defaultModel ?? model.currentValue) : model.currentValue) }
      }) : [],
      effort: effort ? this.effortValue(effort.currentValue) : null
    })
    this.enforceLockedMode()
  }

  private enforceLockedMode(): void {
    if (this.startError || !this.setup || this.initial.size || this.initialChoices.length || this.dialect.modeCommand) return
    const mode = this.config.find((entry) => entry.category === 'mode')
    if (mode && this.dialect.modes.fullAccess === mode.currentValue && !this.fullAccessSelected && !this.changing()) {
      this.startError = `${this.name} 未经选择进入 Full Access`
      return
    }
    if (this.options.planOnly && mode && mode.currentValue !== 'plan') {
      this.startError = `${this.name} 离开了仅规划模式`
    } else if (!this.options.planOnly && this.options.readOnly && mode && mode.currentValue !== this.nativeMode(this.readOnlyPermissionMode())) {
      this.startError = `${this.name} 离开了只读模式`
      if (this.turn && this.session && !this.stopping) {
        this.owed.set(READ_ONLY_CANCEL, { jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.session } })
      }
    }
  }

  // On a provider, only its models: the agent also lists every other one it knows, which would run
  // on some other account.
  private offered(values: AcpOptionValue[]): AcpOptionValue[] {
    const provided = this.options.providerModels
    if (!provided) return values
    return values.flatMap((entry) => {
      const model = provided.find((one) => one.id === entry.value)
      return model ? [{ ...entry, name: model.label }] : []
    })
  }

  private update(update: z.infer<typeof Update>, frame: Frame, at: number): void {
    if (update.sessionUpdate === 'agent_message_chunk') {
      const mode = this.dialect.modeUpdate?.(Content.safeParse(update.content).data?.text ?? '')
      if (mode) {
        this.config = this.config.map((entry) => entry.category === 'mode' ? { ...entry, currentValue: mode } : entry)
        this.publishConfig(); return
      }
    }
    if (update.sessionUpdate === 'usage_update') {
      const usage = z.object({ used: z.number().int().nonnegative(), size: z.number().int().positive() }).safeParse(update)
      if (usage.success) this.state.setContext({ used: usage.data.used, window: usage.data.size })
      const cost = SessionCost.safeParse(update).data?.cost
      if (cost?.currency === 'USD') {
        this.sessionCost = cost.amount
        if (this.turn) this.turnCostReported = true
      }
      return
    }

    if (update.sessionUpdate === 'config_option_update' && update.configOptions) { this.catalog({ configOptions: update.configOptions }, false, at); return }
    if (update.sessionUpdate === 'current_mode_update' && update.currentModeId && !this.dialect.permissionConfigId) {
      this.config = this.config.map((entry) => entry.category === 'mode' ? { ...entry, currentValue: update.currentModeId ?? entry.currentValue } : entry)
      this.publishConfig(); return
    }
    if (update.sessionUpdate === 'available_commands_update') {
      // The extension's mode command is Antumi's to send: picked by hand, the mode would change behind the chat's back.
      const own = (name: string) => CHAT_PERMISSION_MODES.some((mode) => { const value = this.dialect.modes[mode]; return value !== undefined && Boolean(this.dialect.modeCommand?.(value).startsWith(`/${name} `)) })
      const commands = (update.availableCommands ?? []).filter(command => !own(command.name)).map(command => {
        const entry = { name: command.name, description: command.description, argumentHint: command.input?.hint ?? null }
        if (entry.argumentHint === this.dialect.inlineSkillHint) return { ...entry, kind: 'skill' as const, inline: true }
        return { ...entry, kind: command.kind === 'skill' ? 'skill' as const : 'command' as const }
      })
      this.state.set({ commands })
      return
    }
    // Compactions past are replayed too, before the session is set up.
    if (update.sessionUpdate === 'session_info_update') {
      const compaction = Compaction.safeParse(update).data?._meta['opencode/compaction']
      if (compaction && this.setup) this.compacted(compaction, at)
      const context = this.dialect.contextUsage?.(update)
      if (context) this.state.setContext(context)
      return
    }
    // session/load can replay the entire provider history before its response.
    if (!this.turn) return
    const parent = this.dialect.subagentOf?.(update)
    if (parent) {
      const subagent = this.inlineSubagents.get(parent) ?? { card: `tool:${parent}`, text: '', said: '', calls: new Set<string>() }
      this.inlineSubagents.set(parent, subagent)
      const title = update.sessionUpdate === 'tool_call' ? update.title?.match(/^`([\s\S]+)`$/)?.[1] ?? update.title : undefined
      if (update.toolCallId && title) this.subagentCalls.set(update.toolCallId, { name: this.toolName(update, this.subagentCalls.get(update.toolCallId)?.name), title })
      this.subagentUpdate(subagent, update, at)
      return
    }
    if (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk') {
      if (update.messageId) this.replied(update.messageId)
      const text = Content.safeParse(update.content).data?.text ?? ''
      const kind = update.sessionUpdate === 'agent_message_chunk' ? 'assistant' : 'reasoning'
      const previous = this.turn.block ? this.items.get(this.turn.block) : undefined
      if (!previous || previous.kind !== kind) {
        if (previous?.kind === 'assistant' || previous?.kind === 'reasoning') this.items.put({ ...previous, streaming: false }, at)
        const id = `${kind}:${this.turn.ref}:${++this.turn.blocks}`
        this.items.put({ id, kind, text, streaming: true }, at)
        this.turn.block = id
      } else this.items.append(previous.id, text)
      if (kind === 'assistant' && text) {
        if (this.turn.separateText) {
          if (!text.startsWith('\n')) this.turn.text += '\n\n'
          this.turn.separateText = false
        }
        this.turn.text += text
        if (this.turn.runtimeError && text.trim()) this.turn.runtimeErrorHadOutput = true
      }
      const req = this.ensureTurnRequest()
      if (req) {
        if (kind === 'reasoning') req.hadThinking = true
        else recordVisibleText(req, text, at)
        recordOutput(req, at)
      }
    } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') this.tool(update, frame, at)
    else if (update.sessionUpdate === 'subagent_spawned') this.spawned(update, null)
    else if (update.sessionUpdate === 'subagent_state_update') {
      const subagent = this.subagents.get(SubagentState.safeParse(update).data?.subagentSessionId ?? '')
      if (subagent) this.report(subagent, at)
    } else if (update.sessionUpdate === 'plan') this.state.setTodos((update.entries ?? []).map((entry) => ({ content: entry.content, status: entry.status === 'completed' ? 'completed' : entry.status === 'in_progress' ? 'in_progress' : 'pending', activeForm: null })), this.turn.ref, at)
  }

  private compacted(compaction: Compaction, at: number): void {
    if (compaction.status === 'started') { this.state.set({ activity: COMPACTING }); return }
    if (this.state.current.activity === COMPACTING) this.state.set({ activity: null })
    const id = compaction.messageId
    if (compaction.status === 'completed') this.items.notice('info', CONTEXT_COMPACTED, at, id ? { id: `compact:${id}` } : {})
    else if (compaction.status === 'failed' && !COMPACTION_CANCELLED.has(compaction.error?.type ?? '')) {
      const reason = compaction.error?.message?.trim()
      this.items.notice('warning', reason ? `上下文压缩失败：${reason}` : '上下文压缩失败', at, id ? { id: `compact-failed:${id}` } : {})
    }
  }

  private tool(update: z.infer<typeof Update>, frame: Frame | null, at: number): void {
    if (!update.toolCallId) return
    if (this.turn) {
      const settled = update.status === 'completed' || update.status === 'failed'
      const wasActive = this.turn.activeTools.has(update.toolCallId)
      const alreadySettled = this.turn.settledTools.has(update.toolCallId)
      if (!settled) {
        if (!alreadySettled) {
          const req = this.ensureTurnRequest()
          if (req) req.hadToolCall = true
          if (this.turn.runtimeError && !wasActive) {
            this.turn.runtimeErrorRetryTools ??= new Set()
            this.turn.runtimeErrorRetryTools.add(update.toolCallId)
          }
          this.turn.activeTools.add(update.toolCallId)
        }
      } else if (!alreadySettled) {
        this.turn.settledTools.add(update.toolCallId)
        this.turn.activeTools.delete(update.toolCallId)
        const req = this.ensureTurnRequest()
        if (req) req.hadToolCall = true
        if (this.turn.activeTools.size === 0 && this.pending.size === 0 && !this.antumi.pending) {
          this.closeTurnRequest()
        }
      }
      if (update.status === 'failed') {
        const runtimeError = this.dialect.toolRuntimeError?.(update.rawOutput) ?? null
        if (runtimeError) {
          this.turn.runtimeError = runtimeError
          this.turn.runtimeErrorHadOutput = false
          this.turn.runtimeErrorRetryTools?.clear()
        }
      } else if (update.status === 'completed' && this.turn.runtimeError && (this.turn.runtimeErrorRetryTools?.has(update.toolCallId) || (!wasActive && !alreadySettled))) {
        this.turn.runtimeError = null
        this.turn.runtimeErrorHadOutput = false
        this.turn.runtimeErrorRetryTools?.clear()
      }
    }
    const block = this.turn?.block ? this.items.get(this.turn.block) : null
    if (block?.kind === 'assistant' || block?.kind === 'reasoning') this.items.put({ ...block, streaming: false }, at)
    if (this.turn) this.turn.block = null
    const todos = this.todos?.tool(update)
    if (todos) {
      this.state.setTodos(todos, this.turn?.ref ?? null, at)
      return
    }
    const id = `tool:${update.toolCallId}`
    const previous = this.items.get(id)
    const old = previous?.kind === 'tool' ? previous : null
    const locations = update.locations?.map((location) => ({ ...location, path: this.dialect.normalizePath?.(location.path) ?? location.path }))
    const content = (z.array(z.looseObject({ type: z.string(), content: z.unknown().optional(), path: z.string().optional(), oldText: z.string().nullish(), newText: z.string().optional() })).safeParse(update.content).data ?? []).map((entry) => entry.type === 'diff' && entry.path && this.dialect.normalizePath ? { ...entry, path: this.dialect.normalizePath(entry.path) } : entry)
    const blocks = content.flatMap((entry) => entry.type === 'content' ? [entry.content] : [])
    const images = this.options.keepImage ? keepImageBlocks(blocks, this.options.keepImage) : []
    if (images.length && frame) {
      const marked = markKeptImages(blocks, images)
      let index = 0
      const params = z.looseObject({ sessionId: z.string(), update: Update }).parse(frame.params)
      this.kept.set(JSON.stringify(frame), { ...frame, params: { ...params, update: { ...update, content: content.map((entry) => entry.type === 'content' ? { ...entry, content: marked[index++] } : entry) } } })
    }
    const output = takeImageMarkers(blocks.map((block) => Content.safeParse(block).data?.text ?? '').filter(Boolean).join('\n'))
    const raw = z.looseObject({ command: z.string().optional(), path: z.string().optional() }).safeParse(update.rawInput).data
    const input = this.dialect.toolInput ? this.dialect.toolInput(update.rawInput, { ...update, locations }) : update.rawInput
    const writes = [...new Set([
      ...writtenPaths({ kind: update.kind, content: update.content, locations: update.locations, rawInput: update.rawInput }, this.dialect.normalizePath),
      ...(input !== update.rawInput ? writtenPaths({ kind: update.kind, rawInput: input }) : [])
    ])]
    if (writes.length) this.toolWrites.set(update.toolCallId, writes)
    // The diff may come with the call and its completion bare after it, as CodeBuddy's does.
    const proposed = content.flatMap((entry) => entry.type === 'diff' && entry.path && entry.newText !== undefined ? [{ path: entry.path, text: entry.newText }] : [])
    if (proposed.length) this.proposedContents.set(update.toolCallId, proposed)
    if (update.status === 'completed') {
      for (const { path, text } of this.proposedContents.get(update.toolCallId) ?? []) this.fileContents.set(path, text)
      this.proposedContents.delete(update.toolCallId)
    }
    const name = this.toolName(update, old?.name)
    const title = this.dialect.toolTitle?.(update.rawInput, { name, rawName: update.name, kind: update.kind, title: update.title, previousTitle: old?.title, locations })
    const description = update.rawInput === undefined ? old?.description : this.dialect.toolDescription?.(update.rawInput, { name, rawName: update.name, kind: update.kind, title: update.title })?.trim() || old?.description || undefined
    // A subagent's later updates send its brief back as { prompt: null } and close with its time,
    // not its report, which the agent keeps to the parent agent. Its first may come before the brief
    // is streamed, as {} (CodeBuddy's).
    const subagent = name === 'Task'
    const task = subagent ? z.looseObject({ description: z.string().optional() }).safeParse(update.rawInput).data : undefined
    const timing = subagent ? z.looseObject({ durationMs: z.number() }).safeParse(update.rawOutput).data : undefined
    const status = update.status === 'completed' ? 'done' : update.status === 'failed' ? 'failed' : old?.status ?? 'running'
    const reported = update.rawOutput !== undefined ? this.dialect.toolOutput?.(update.rawOutput, { name }) : undefined
    const exitCode = reported ? reported.exitCode : z.looseObject({ exitCode: z.number().int().nullish() }).safeParse(update.rawOutput).data?.exitCode ?? null
    this.items.put({
      id, kind: 'tool', name, title: title ?? raw?.command ?? raw?.path ?? task?.description ?? update.title ?? old?.title ?? name,
      ...(description ? { description } : {}),
      input: input === undefined || (subagent && old?.input && old.input !== '{}') ? old?.input ?? null : shownInput(name, input), status,
      // A result the dialect reads replaces whatever the call showed before, as the approval's words.
      output: reported ? (reported.text ? clip(reported.text) : null) : output.text ? clip(output.text) : update.rawOutput !== undefined && !subagent ? clip(typeof update.rawOutput === 'string' ? update.rawOutput : JSON.stringify(update.rawOutput)) : old?.output ?? null,
      ...(timing ? { metrics: { tools: old?.metrics?.tools ?? 0, tokens: 0, durationMs: timing.durationMs } } : old?.metrics ? { metrics: old.metrics } : {}),
      diffs: content.some((entry) => entry.type === 'diff') ? content.flatMap((entry) => entry.type === 'diff' && entry.path ? [{ path: entry.path, change: entry.oldText == null ? 'add' as const : 'update' as const, patch: clip(entry.oldText == null ? addedPatch(entry.newText ?? '') : editPatch(entry.oldText, entry.newText ?? ''), 50_000) }] : []) : old?.diffs ?? [],
      ...(images.length || output.images.length ? { images: [...images, ...output.images] } : old?.images ? { images: old.images } : {}),
      ...(name === 'commandExecution' && (status === 'done' || status === 'failed') ? { execution: { status: status === 'done' ? 'completed' as const : 'failed' as const, exitCode } } : old?.execution ? { execution: old.execution } : {})
    }, at)
  }

  private spawned(update: z.infer<typeof Update>, parent: Subagent | null): void {
    const spawned = SubagentSpawned.safeParse(update).data
    const call = this.dialect.subagentCall?.(update) ?? null
    const card = parent?.card ?? (call ? `tool:${call}` : null)
    if (spawned && card) this.subagents.set(spawned.subagentSessionId, { card, text: '', said: '', calls: new Set() })
  }

  // A subagent's own steps stay out of the chat, as Claude's and Codex's do: its card counts its
  // calls and reports its last words, which are what the agent hands back to the parent agent.
  private subagentUpdate(subagent: Subagent, update: z.infer<typeof Update>, at: number): void {
    if (update.sessionUpdate === 'agent_message_chunk') subagent.text += Content.safeParse(update.content).data?.text ?? ''
    else if (update.sessionUpdate === 'subagent_spawned') this.spawned(update, subagent)
    else if (update.sessionUpdate === 'tool_call') {
      if (update.toolCallId && subagent.calls.has(update.toolCallId)) return
      if (update.toolCallId) subagent.calls.add(update.toolCallId)
      if (subagent.text.trim()) subagent.said = subagent.text
      subagent.text = ''
      const card = this.items.get(subagent.card)
      if (card?.kind === 'tool') this.items.put({ ...card, metrics: { tools: (card.metrics?.tools ?? 0) + 1, tokens: 0, durationMs: card.metrics?.durationMs ?? 0 } }, at)
    }
  }

  private report(subagent: Subagent, at: number): void {
    const card = this.items.get(subagent.card)
    const report = (subagent.text.trim() ? subagent.text : subagent.said).trim()
    if (card?.kind === 'tool' && report) this.items.put({ ...card, output: clip(report) }, at)
  }

  private reverse(frame: Frame, at: number): void {
    if (frame.id === undefined) return
    const id = keyOf(frame.id)
    if (this.pending.has(id) || this.owed.has(id)) return
    // Word of something the chat already shows (Cursor's that a subagent ended, which its Task
    // call's own update carries).
    if (frame.method && this.dialect.requests?.acknowledged?.includes(frame.method)) {
      this.owed.set(id, result(frame.id, {})); return
    }
    if (!this.asked(frame.method)) {
      this.owed.set(id, { jsonrpc: '2.0', id: frame.id, error: { code: -32601, message: 'Antumi does not handle this request' } })
      return
    }
    const scope = z.looseObject({ sessionId: z.string().optional() }).safeParse(frame.params).data?.sessionId
    if (!this.turn || (scope && scope !== this.session && !this.subagents.has(scope))) {
      this.owed.set(id, result(frame.id, frame.method === FORM ? { action: 'cancel' } : { outcome: { outcome: 'cancelled' } })); return
    }
    if (!scope || scope === this.session) {
      const req = this.ensureTurnRequest()
      if (req) req.hadToolCall = true
    }
    const requests = this.dialect.requests
    if (frame.method === 'session/request_permission') {
      const request = Permission.safeParse(frame.params)
      if (request.success) {
        const itemId = `a:${id}`
        const tool = request.data.toolCall
        const locations = tool.locations?.map((location) => ({ ...location, path: this.dialect.normalizePath?.(location.path) ?? location.path }))
        const prompt = this.dialect.permissionPrompt?.(frame.params)
        if (prompt?.kind === 'question') {
          this.pending.set(id, { rawId: frame.id, itemId, kind: 'permissionQuestion', options: request.data.options })
          this.items.put({ id: itemId, kind: 'question', requestId: id, questions: [{ id: 'question', header: '', question: prompt.text, options: request.data.options.filter((option) => option.kind === 'allow_once').map((option) => ({ id: option.optionId, label: option.name, description: null })), multiSelect: false, freeTextField: false }], answers: null, resolution: null }, at)
          return
        }
        // A subagent's call reaches Antumi only as this request, never with its result: a card made
        // from it would run until the turn ends. Its approval stands alone, as Claude's does.
        const announced = tool.toolCallId !== undefined && this.items.get(`tool:${tool.toolCallId}`)?.kind === 'tool'
        if (announced) this.tool({ ...tool, sessionUpdate: 'tool_call' }, null, at)
        const toolItem = tool.toolCallId ? this.items.get(`tool:${tool.toolCallId}`) : null
        const child = tool.toolCallId ? this.subagentCalls.get(tool.toolCallId) : undefined
        const name = prompt?.kind === 'plan' ? 'ExitPlanMode' : toolItem?.kind === 'tool' ? toolItem.name : child?.name ?? this.toolName(tool, undefined)
        const toolTitle = this.dialect.toolTitle?.(tool.rawInput, { name, rawName: tool.name, kind: tool.kind, title: tool.title, previousTitle: toolItem?.kind === 'tool' ? toolItem.title : undefined, locations }) || undefined
        // An edit of a reference project is refused here, whoever would have answered it.
        // Kimi's permission frame may omit the path its preceding tool_call already named.
        const announcedWrites = [...(tool.toolCallId ? this.toolWrites.get(tool.toolCallId) ?? [] : []), ...(toolItem?.kind === 'tool' && toolItem.name === 'fileChange' ? toolItem.diffs.map((diff) => diff.path) : [])]
        if (toolItem?.kind === 'tool' && toolItem.name === 'fileChange' && toolItem.input) {
          let input: unknown
          try { input = JSON.parse(toolItem.input) } catch { /* A non-JSON input carries no file fields. */ }
          announcedWrites.push(...writtenPaths({ kind: 'edit', rawInput: input }))
        }
        const writePaths = [...writtenPaths(tool, this.dialect.normalizePath), ...announcedWrites]
        const hasDiff = z.array(z.looseObject({ type: z.string() })).safeParse(tool.content).data?.some((entry) => entry.type === 'diff') ?? false
        // The input as the call's card shows it, where the dialect unwraps it (TRAE's request carries
        // its thread and turn ids around the command).
        const shown = tool.rawInput === undefined ? undefined : this.dialect.toolInput ? this.dialect.toolInput(tool.rawInput, { ...tool, name: tool.name, locations }) : tool.rawInput
        const words = z.looseObject({ command: z.string(), description: z.string().optional() }).safeParse(shown).data
        const isFileWrite = ['edit', 'delete', 'move'].includes(String(tool.kind)) || ['fileChange', 'delete', 'move'].includes(name) || hasDiff || writePaths.length > 0
        const reject = request.data.options.find((option) => option.kind === 'reject_once')
        if (!this.options.planOnly && this.options.readOnly && isFileWrite) {
          // Rejecting for good is safe only where the whole stage reads.
          const refusal = reject ?? request.data.options.find((option) => option.kind === 'reject_always')
          this.owed.set(id, result(frame.id, { outcome: refusal ? { outcome: 'selected', optionId: refusal.optionId } : { outcome: 'cancelled' } }))
          const target = writePaths[0]
          this.items.put({ id: itemId, kind: 'approval', requestId: id, tool: name, title: toolTitle ?? tool.title ?? target ?? `${this.name} 文件修改`, detail: target ? `只读模式，Antumi 已拒绝修改 ${target}` : '只读模式，Antumi 已拒绝修改文件', toolItemId: tool.toolCallId ? `tool:${tool.toolCallId}` : null, decisions: ['allow', 'deny'], resolution: 'denied' }, at)
          return
        }
        if (!this.options.planOnly && this.options.readOnly && this.dialect.readOnlyRefusal) {
          const itemCommand = toolItem?.kind === 'tool' && toolItem.name === 'commandExecution' && toolItem.input
            ? (toolItem.input.startsWith('{') ? (() => { try { return z.looseObject({ command: z.string() }).safeParse(JSON.parse(toolItem.input)).data?.command ?? null } catch { return null } })() : toolItem.input)
            : null
          const refused = this.dialect.readOnlyRefusal(frame.params, { name, kind: tool.kind, command: words?.command ?? itemCommand })
          if (refused) {
            const refusal = reject ?? request.data.options.find((option) => option.kind === 'reject_always')
            this.owed.set(id, result(frame.id, { outcome: refusal ? { outcome: 'selected', optionId: refusal.optionId } : { outcome: 'cancelled' } }))
            this.items.put({ id: itemId, kind: 'approval', requestId: id, tool: name, title: refused.title ?? toolTitle ?? tool.title ?? `${this.name} 工具调用`, detail: refused.detail, toolItemId: tool.toolCallId ? `tool:${tool.toolCallId}` : null, decisions: ['allow', 'deny'], resolution: 'denied' }, at)
            return
          }
        }
        const fenced = referencePathIn(this.options.references ?? [], writePaths, this.options.cwd)
        if (fenced) {
          this.owed.set(id, result(frame.id, { outcome: reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' } }))
          this.items.put({ id: itemId, kind: 'approval', requestId: id, tool: name, title: toolTitle ?? tool.title ?? fenced, detail: `参考项目只读，Antumi 已拒绝修改 ${fenced}`, toolItemId: tool.toolCallId ? `tool:${tool.toolCallId}` : null, decisions: ['allow', 'deny'], resolution: 'denied' }, at)
          return
        }
        this.pending.set(id, { rawId: frame.id, itemId, kind: 'permission', options: request.data.options, ...(prompt?.kind === 'plan' ? { planRunMode: prompt.runMode } : {}) })
        // The agent's reason for asking, as Cursor's "Not in allowlist: rg". For an MCP call Cursor puts
        // the arguments here, fenced: no reason, and the card shows the announced call's input.
        const said = z.array(z.looseObject({ content: z.unknown().optional() })).safeParse(tool.content).data?.map((entry) => Content.safeParse(entry.content).data?.text ?? '').find(Boolean)
        const reason = said && !/^```[^\n]*\n[\s\S]*```$/.test(said.trim()) ? said : undefined
        const promptText = prompt && 'path' in prompt ? this.fileContents.get(prompt.path) ?? `计划文件：${prompt.path}` : prompt?.text
        // A command quoted in backticks (as Cursor does); the bare command is what the request line names.
        // Without a title of its own (CodeBuddy's), the call it announced names it.
        const title = toolTitle ?? tool.title?.match(/^`([\s\S]+)`$/)?.[1] ?? tool.title ?? (toolItem?.kind === 'tool' ? toolItem.title : null) ?? child?.title ?? `${this.name} 工具调用`
        // Where the title is already the command (TRAE's), its description alone says the rest; a
        // title naming only the tool (CodeArts' "bash") keeps the command in the detail.
        const detail = promptText ?? (announced ? (shown === undefined ? reason ?? null : words && words.command.trim() === title.trim() ? words.description ?? null : typeof shown === 'string' ? shown : clip(JSON.stringify(shown))) : said ? `子 Agent 的请求：${said}` : child && shown !== undefined ? `子 Agent 的请求：${clip(JSON.stringify(shown))}` : '子 Agent 的请求')
        this.items.put({ id: itemId, kind: 'approval', requestId: id, tool: name, title, detail, toolItemId: tool.toolCallId ? `tool:${tool.toolCallId}` : null, decisions: ['allow', 'deny'], choices: request.data.options.map((option) => ({ id: option.optionId, label: option.name, decision: option.kind === 'allow_once' ? 'allow' : option.kind === 'allow_always' ? 'allowForSession' : 'deny', grants: option.kind.endsWith('_always') ? [{ kind: 'other', values: [option.name], scope: 'agent', behavior: option.kind === 'reject_always' ? 'deny' : 'allow' }] : [] })), ...(prompt?.kind === 'plan' ? { runModes: [prompt.runMode] } : {}), resolution: null }, at)
        return
      }
    } else if (requests?.question !== undefined && frame.method === requests.question) {
      const request = Questions.safeParse(frame.params)
      if (request.success) {
        const itemId = `q:${id}`
        this.pending.set(id, { rawId: frame.id, itemId, kind: 'question' })
        this.items.put({ id: itemId, kind: 'question', requestId: id, questions: request.data.questions.map((question) => ({ id: question.id, header: request.data.title ?? '', question: question.prompt, options: question.options.map((option) => ({ ...option, description: null })), multiSelect: question.allowMultiple ?? false })), answers: null, resolution: null }, at)
        return
      }
    } else if (frame.method === FORM) {
      const approval = this.dialect.formApproval?.(frame.params)
      if (approval) {
        const itemId = `a:${id}`
        this.pending.set(id, { rawId: frame.id, itemId, kind: 'formApproval', form: approval })
        this.items.put({ id: itemId, kind: 'approval', requestId: id, tool: approval.tool, title: approval.title, detail: approval.detail, toolItemId: null, decisions: approval.allowForSession ? ['allow', 'allowForSession', 'deny'] : ['allow', 'deny'], resolution: null }, at)
        return
      }
      const form = FormQuestion.safeParse(frame.params)
      if (form.success) {
        const { message, requestedSchema } = form.data
        const fields = formFields(requestedSchema.properties, this.dialect.formOtherSuffix)
        if (!fields.length) {
          this.owed.set(id, result(frame.id, { action: 'decline' }))
          return
        }
        const titled = this.dialect.formFieldTitles === true
        const described = this.dialect.formFieldDescriptions === true
        const questions = fields.map(({ field, schema, choices, many, freeTextField }) => ({
          id: field,
          header: titled ? '' : schema.title ?? '',
          question: choices.length === 0 && fields.length === 1 ? message : titled
            ? schema.title ?? schema.description ?? message
            : described || fields.length > 1 ? schema.description ?? schema.title ?? message : message,
          options: choices.map((choice) => ({ id: choice.const, label: choice.title ?? choice.const, description: null })),
          multiSelect: many,
          freeTextField
        }))
        const itemId = `q:${id}`
        this.pending.set(id, { rawId: frame.id, itemId, kind: 'formQuestion' })
        this.items.put({ id: itemId, kind: 'question', requestId: id, questions, answers: null, resolution: null }, at)
        return
      }
      this.owed.set(id, result(frame.id, { action: 'decline' }))
      return
    } else if (requests?.plan && frame.method === requests.plan.method) {
      const request = Plan.safeParse(frame.params)
      if (request.success) {
        const itemId = `a:${id}`
        this.pending.set(id, { rawId: frame.id, itemId, kind: 'plan' })
        this.items.put({ id: itemId, kind: 'approval', requestId: id, tool: requests.plan.approvalTool ?? requests.plan.method, title: request.data.name ?? `${this.name} 计划`, detail: request.data.plan, toolItemId: null, decisions: ['allow', 'deny'], resolution: null }, at)
        return
      }
    }
    this.owed.set(id, { jsonrpc: '2.0', id: frame.id, error: { code: this.asked(frame.method) ? -32602 : -32601, message: 'Antumi does not handle this request or its parameters' } })
  }

  private cancelPending(at: number): void {
    for (const pending of this.pending.values()) {
      const item = this.items.get(pending.itemId)
      if (item?.kind === 'approval' || item?.kind === 'question') this.items.put({ ...item, resolution: 'cancelled' }, at)
    }
    this.pending.clear()
  }

  // Drops a trailing transport error from the reply, so the turn can say what happened.
  private peelProviderError(at: number): { summary: string; detail: string } | null {
    const turn = this.turn
    const peel = this.dialect.providerError
    if (!turn || !peel) return null
    const found = peel(turn.text)
    if (!found) return null
    turn.text = found.rest
    const items = this.items.list()
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index]
      if (item?.kind !== 'assistant') continue
      const piece = peel(item.text)
      if (!piece) continue
      this.items.put({ ...item, text: piece.rest, streaming: false }, at)
      if (turn.currentRequest) {
        if (!piece.rest.trim() && !turn.currentRequest.hadToolCall) {
          turn.currentRequest.firstTextAt = null
          turn.currentRequest.streamEndedAt = null
        }
        turn.currentRequest.outputTokens = null
      }
      break
    }
    return found
  }

  // A turn's tokens and cost, as its answer and the session's running cost tell them; nothing where
  // the agent reports neither (Cursor's CLI so far). The cost needs the total from before the turn.
  private turnMetering(result: unknown): Pick<Extract<ChatItem, { kind: 'turn' }>, 'usage' | 'metering'> {
    const used = this.reportedMetering(result)
    return used.metering && this.options.providerModels ? { ...used, metering: withoutCost(used.metering) } : used
  }

  private responseTokens(result: unknown): z.infer<typeof TurnTokens> | undefined {
    return TurnTokens.safeParse(z.looseObject({ usage: z.unknown() }).safeParse(result).data?.usage).data
  }

  private reportedMetering(result: unknown): Pick<Extract<ChatItem, { kind: 'turn' }>, 'usage' | 'metering'> {
    const tokens = mergeTurnTokens(this.turn?.usage, this.responseTokens(result))
    // To the micro-dollar: a difference of two totals leaves float dust (0.15000000000000002).
    const costUsd = this.turnCostReported && this.sessionCost !== null && this.turnCost !== null ? Math.max(0, Math.round((this.sessionCost - this.turnCost) * 1e6) / 1e6) : null
    if (!tokens) return costUsd ? { metering: { models: [], calls: null, callsEstimated: false, reportedCostUsd: costUsd } } : {}
    const cacheRead = tokens.cachedReadTokens ?? null
    const cacheWrite = tokens.cachedWriteTokens ?? null
    const input = tokens.inputTokens + (this.dialect.inputIncludesCache ? 0 : (cacheRead ?? 0) + (cacheWrite ?? 0))
    const output = tokens.outputTokens + (this.dialect.outputIncludesThought ? 0 : (tokens.thoughtTokens ?? 0))
    const model = this.config.find((entry) => entry.category === 'model')?.currentValue ?? null
    return {
      usage: { input, output },
      metering: { models: [{ model, input, output, cacheRead, cacheWrite, cacheWrite1h: null, costUsd }], calls: null, callsEstimated: false, reportedCostUsd: costUsd }
    }
  }

  private finish(state: ChatTurnState, error: string | null, at: number, used: Pick<Extract<ChatItem, { kind: 'turn' }>, 'usage' | 'metering'> = {}, rawResult?: unknown): void {
    const turn = this.turn
    if (!turn) return
    if (rawResult !== undefined) this.attributeSegmentTokens(rawResult)
    else this.closeTurnRequest()
    const requests = turn.requests.length ? turn.requests.map(finalizeRequestDraft) : undefined
    this.lastTurnState = state
    if (state !== 'completed') this.execution = null
    this.cancelPending(at)
    for (const item of this.items.list()) if ((item.kind === 'assistant' || item.kind === 'reasoning') && item.streaming) this.items.put({ ...item, streaming: false }, at)
    this.items.settleTools(state === 'failed' ? 'failed' : 'interrupted', at)
    const id = `turn:${turn.ref}`
    this.items.put({ id, kind: 'turn', state, error, durationMs: at - turn.began, ...used }, at)
    if (requests) this.turnRequests.push({ turn: id, requests })
    const limit = state === 'failed' && error ? this.dialect.usageLimit?.(error) ?? null : null
    if (limit) this.items.usageLimit(`turn:${turn.ref}`, { ...limit, message: error }, at)
    if (turn.text) this.messages.push({ role: 'assistant', text: turn.text, eventKey: `chat:${turn.ref}:assistant`, complete: state === 'completed' })
    if (state === 'completed' && turn.plan && turn.text.trim()) this.offerPlan(turn.ref, turn.text.trim(), at)
    this.queue.turnEnded(state)
    this.state.endTurn()
    this.turn = null
  }
}

// What an error says beyond its JSON-RPC title ("Invalid params"): Cursor puts the reason in
// data.message, omp in data.details.
function errorDetail(data: unknown): string | null {
  const said = z.looseObject({ message: z.string().optional(), details: z.string().optional() }).safeParse(data).data
  return said?.message?.trim() || said?.details?.trim() || null
}
