import { CHAT_PERMISSION_MODES, type ChatContextUse, type ChatPermissionMode, type ChatTodo } from '@antumi/protocol'
import type { AcpModel } from './acp-schema'
import type { ChatStageOptions } from '../../chat-driver'
import type { UsageLimitHit } from '../../chat-items'
import type { AgentMcpServer } from '../../agent-command'

export const ACP_LITERAL_PROMPT = 'antumi/literalPrompt'

export interface AcpTodos {
  readonly method?: string
  tool(update: unknown): ChatTodo[] | null
  update(params: unknown): ChatTodo[] | null
}

// A request that puts a message into the running turn. key: the params field the message's content
// blocks go in. outcome: null once the agent took it, or why it did not.
export interface AcpSteer {
  readonly method: string
  readonly key: string
  // ack (default) keeps the original prompt owning the turn; takeover hands it to this request.
  readonly mode?: 'ack' | 'takeover'
  readonly meta?: Record<string, unknown>
  outcome(result: unknown): string | null
}

// What one agent adds to ACP, or names its own way. AcpDriver speaks the standard protocol and
// asks its dialect for the rest, so an agent that speaks ACP is a dialect, not a driver.
export interface AcpDialect {
  // How the user knows the agent, in what Antumi says of it.
  readonly name: string
  // Starts the id of every request Antumi sends. Logs keep the ids and replay matches on them, so
  // an agent's prefix never changes.
  readonly idPrefix: string
  // The input hint the agent uses for skills it can read as $name in plain text.
  readonly inlineSkillHint?: string
  // Prefer resume when advertised, avoiding the full replay of session/load.
  readonly preferResume?: boolean
  // Extra _meta sent on session/load and session/resume (e.g. Kiro V3's strict existing-session check).
  readonly loadMeta?: Record<string, unknown>
  // On session/load, the model catalog arrives in a follow-up config_option_update rather than the
  // load response itself; hold saved model/effort preferences (and readiness) until it arrives.
  readonly asyncLoadModels?: boolean
  // Send additionalDirectories on session open even when initialize omits the capability flag.
  readonly additionalDirectories?: boolean
  // Context usage reported on session_info_update where an agent does not emit standard usage_update.
  contextUsage?(update: unknown): ChatContextUse | null
  // Backend-specific restore failures that require a handoff.
  isSessionLostError?(message: string): boolean
  // A failed turn's error that says the account's usage limit stopped it, as the agent words it:
  // the turn then ends as a usage limit (core can wait for the reset or move to another account),
  // not as a plain failure. resetsAt: epoch ms, or null where the agent does not say.
  usageLimit?(message: string): Omit<UsageLimitHit, 'message'> | null
  // The session mode the agent offers for each of Antumi's permission modes it has.
  readonly modes: Partial<Record<ChatPermissionMode, string>>
  readonly legacyModes?: Partial<Record<ChatPermissionMode, string>>
  // Its modes are the session's standard ones, switched with session/set_mode; a configOptions entry
  // of the mode category only mirrors them under values of its own (Hermes' edit-approval policy).
  readonly sessionModes?: boolean
  // A separate config option controls tool approval; session modes only select an interaction style.
  readonly permissionConfigId?: string
  // When an agent has no native readOnly mode, lock read-only stages to this mode (typically
  // 'ask') and automatically deny file-write permission requests in Antumi instead.
  readonly readOnlyMode?: ChatPermissionMode
  // Additional read-only permission guard beyond AcpDriver's standard file-write check: returns
  // a denial detail (and optional title) when a read-only stage must automatically refuse a
  // permission request (for example Kiro V3's host-resolved _meta.kiro.consent fs_write / shell
  // requests or non-read-only execute commands).
  readOnlyRefusal?(params: unknown, context: { name: string; kind?: string; command: string | null }): { detail: string; title?: string } | null
  // Bypass is controlled by a process launch flag rather than session/set_config_option, so
  // entering or leaving bypass requires restarting the process (and resuming the session).
  readonly processBypass?: boolean
  // Auto (for example Cursor CLI --auto-review) is likewise a process launch flag, not a session
  // mode: entering or leaving it requires restarting the process.
  readonly processAuto?: boolean
  // Its session offers none of Antumi's modes: an extension of Antumi's loaded into it holds them
  // all (the values of modes are what it calls them), refusing what the mode forbids, and switches
  // on this command, which it answers without the model. The process starts in commandStartMode's.
  modeCommand?(mode: string): string
  // Plans as Pi's are (with modeCommand): a turn in plan mode, its messages led by this note, ends
  // with the reply offered as the plan; approved, the mode it runs in is switched to, then it runs.
  readonly replyPlan?: { note: string }
  // A form (elicitation/create) that asks to allow a tool call rather than a question: the approval
  // it shows, and the value its one field (field) takes for each answer.
  formApproval?(params: unknown): { tool: string; title: string; detail: string | null; field: string; allow: string; allowForSession?: string; deny: string } | null
  // Its question forms say nothing of their own ("Fill in the form"): each field's title is its question.
  readonly formFieldTitles?: boolean
  // Its question forms carry a generic message ("Answer Questions") and put each question in the field's
  // description, with its title as the short header.
  readonly formFieldDescriptions?: boolean
  // The suffix of a form field that takes a question's custom answer.
  readonly formOtherSuffix?: string
  // The words for a failed prompt, from the detail its error carries (data.message or data.details)
  // and the error itself.
  promptError?(detail: string | null, error: { message: string; data?: unknown }): string
  // Its adapter puts the start note in its system prompt at launch, so none goes ahead of a message.
  readonly noteAtLaunch?: boolean
  // MCP servers its own configuration names, which its ACP leaves to the client to send: read as
  // the session opens, beside the user's picked in Antumi (which win a shared name).
  ownMcpServers?(cwd: string): readonly AgentMcpServer[]
  // A mode notification carried as an agent text chunk instead of current_mode_update.
  modeUpdate?(text: string): string | null
  // Some providers include cache reads in inputTokens rather than reporting them separately.
  readonly inputIncludesCache?: boolean
  // Some providers include thought tokens in outputTokens rather than reporting them separately.
  readonly outputIncludesThought?: boolean
  // Extensions Antumi asks for in initialize (clientCapabilities._meta).
  readonly clientMeta?: Record<string, unknown>
  // A runtime extension that must be present before a session is opened.
  initializeError?(result: unknown): string | null
  startNote?(options: ChatStageOptions): string | null
  // The bridge can leave slash syntax in an ordinary prompt unexpanded.
  readonly literalSlashPrompt?: boolean
  // Antumi's own MCP server reaches the agent on its command rather than in session/new: the agent
  // offers a server's tools as Antumi needs them only where its own config says so.
  readonly ownMcpOnCommand?: boolean
  // The auth method Antumi starts the agent with; an agent naming others is signed in elsewhere.
  readonly authMethod?: string
  // How to sign in, said when it answers auth_required, or exits with output `signedOut` matches
  // (one that will not start at all while signed out).
  readonly signIn?: { hint: string; signedOut?: RegExp }
  // A model's cost, window and reasoning levels where its agent puts them in the model's own _meta
  // (WorkBuddy's credits and effortOptions), rather than as standard fields: null/undefined where _meta says nothing.
  modelMeta?(meta: unknown): { costRate: string | null; contextWindow: number | null; efforts?: string[] }
  // A request listing models with their reasoning levels, which the session config may leave out.
  readonly models?: { method: string; parse(result: unknown): AcpModel[] | null }
  // A selectable effort sent as an empty string on the agent's wire needs a nonempty client value.
  readonly emptyEffort?: string
  // The tool a call runs, where its input or the name it gives (an extension) says more than its
  // kind: null leaves it to the kind.
  toolName?(rawInput: unknown, name: string | undefined, title?: string, toolCallId?: string, context?: { previous?: string; kind?: string }): string | null
  // The input worth showing, where the agent wraps a call's arguments. context.name is the wire name.
  toolInput?(rawInput: unknown, context: { name?: string; kind?: string; title?: string; locations?: { path: string; line?: number }[] }): unknown
  // Title, description and output use the resolved Antumi name; rawName is the wire name.
  toolTitle?(rawInput: unknown, context: { name: string; rawName?: string; kind?: string; title?: string; previousTitle?: string; locations?: { path: string; line?: number }[] }): string | null
  toolDescription?(rawInput: unknown, context: { name: string; rawName?: string; kind?: string; title?: string }): string | null
  normalizePath?(filePath: string): string
  // What a finished call printed and how it exited, where the agent reports them in rawOutput
  // fields of its own rather than as content; undefined leaves the output to the content.
  toolOutput?(rawOutput: unknown, context?: { name: string }): { text: string; exitCode: number | null } | undefined
  // A checklist carried by tools and an extension rather than ACP's standard plan update.
  createTodos?(): AcpTodos
  // Some agents carry questions and plan reviews over the standard permission request.
  permissionPrompt?(request: unknown): { kind: 'question'; text: string } | { kind: 'plan'; text: string; runMode: ChatPermissionMode } | { kind: 'plan'; path: string; runMode: ChatPermissionMode } | null
  // Approving such a plan review puts the agent back in the mode it planned from, unannounced:
  // the approval switches it to the plan's run mode as well, so the chat shows the mode it runs in.
  readonly planApprovalSetsMode?: boolean
  // The Task call a subagent announced on its parent's session runs for; without it, subagents
  // are left out of the chat.
  subagentCall?(update: unknown): string | null
  // The Task call an update belongs to, for an agent that runs its subagents inside the parent's
  // own session and marks their words and calls; null for the parent's own.
  subagentOf?(update: unknown): string | null
  // Requests of its own: a question asked in passing, a plan to approve (accepted, it runs on in
  // the mode named), and requests Antumi just acknowledges.
  readonly requests?: { question?: string; plan?: { method: string; approvalTool?: string; runMode: ChatPermissionMode; runModeLabel: string; prompt: string }; acknowledged?: readonly string[] }
  // Asks its questions as ACP form elicitation (elicitation/create), one choice per field: Antumi
  // says it takes forms in initialize, and answers with the labels picked.
  readonly formQuestions?: boolean
  // The longest line its ACP reads: a longer one is dropped unanswered and stalls the process, so a
  // prompt that long (its images, mostly) is refused before it goes.
  readonly maxLineBytes?: number
  // Its own request for a message into the running turn, where it has one rather than the steering
  // extension an agent offers in initialize (_meta.steering). since: the release that brought it,
  // checked where initialize names the agent's version; a release without it answers the request
  // as an unknown method, and the process takes none from then on.
  readonly steer?: AcpSteer & { since?: string }
  // Its own request that takes the session back to just before one of the user's messages, named by
  // the userMessageId its answer to that prompt carried (AgentAdapter.session.rewind); outcome: null
  // once done, or why not.
  readonly rewind?: { method: string; params(sessionId: string, userMessageId: string, files: boolean): Record<string, unknown>; outcome(result: unknown): string | null }
  // A transport error the agent wrote as the end of its reply: the reply without it, and what to say.
  providerError?(text: string): { rest: string; summary: string; detail: string } | null
  // A fatal runtime failure reported on a failed tool_call_update before the agent ends the turn
  // with end_turn (for example, Antigravity aborting with empty model output and a corrupted reply).
  toolRuntimeError?(rawOutput: unknown): { summary: string; detail: string } | null
  // Token usage of the final model request alone when a turn ran multiple model requests.
  lastRequestTokens?(result: unknown): { outputTokens: number; thoughtTokens: number | null } | null
}

// The mode a process of a dialect with modeCommand starts in: a fenced stage's own whatever was
// remembered, and bypass only where allowed. Asked by the adapter and the driver alike, which must agree.
export function commandStartMode(dialect: Pick<AcpDialect, 'modes' | 'readOnlyMode'>, launch: { preferred?: { permissionMode?: string }; planOnly?: unknown; readOnly?: unknown; allowBypass?: boolean }): ChatPermissionMode {
  const offered = CHAT_PERMISSION_MODES.filter((mode) => dialect.modes[mode] !== undefined)
  if (launch.planOnly) return 'plan'
  if (launch.readOnly) return dialect.readOnlyMode ?? 'readOnly'
  const wanted = offered.find((mode) => mode === launch.preferred?.permissionMode)
  return wanted && (wanted !== 'bypass' || launch.allowBypass) ? wanted : offered[0] ?? 'ask'
}
