import type { AccountCheckin, AgentAuthentication, AgentCliInstallation, AgentKind, ChatCatalog, ChatModel, ChatModelRequest, ChatPermissionMode, EnvironmentCheck, FileRewind, KnowledgeBase } from '@antumi/protocol'
import type { AccountAuthCommand, AgentCommand, AgentMcpServer, McpServer } from '../agent-command'
import type { ChatDriver, ChatPreferences, ChatStageOptions } from '../chat-driver'
import type { ResetCreditUse, UsageSource } from '../usage-source'
import type { QuickAnswer } from '../model-metering'
import type { ProviderLaunch, ProviderModelsLaunch } from '../provider-launch'
import type { TranscriptSource } from '../agent-transcripts'
import type { Rejection } from '../rejection'
import type { BrowserSignInFlow } from './browser-sign-in'

// What a chat stage's agent starts with, which its adapter turns into its own command line. The
// stream carries every message, the handoff prompt included: none goes in argv.
export type AgentLaunch = {
  // The runtime backend selected for this stage.
  backend?: string | null
  instructions?: string
  providerSessionId: string | null
  resume: boolean
  handoffPath: string | null
  // The folder it works in, where it starts; unset where the caller has none to give.
  cwd?: string
  extraProjects: readonly string[]
  preferred?: ChatPreferences
  allowBypass?: boolean
  // Plans only, read-only in these folders: plan mode, their files never editable, no bypass.
  planOnly?: { dirs: readonly string[] }
  // Works read-only in these folders, in the mode it was given: their files never editable, no bypass.
  readOnly?: { dirs: readonly string[] }
  // Files the agent may read without asking, such as a task's images.
  readable?: readonly string[]
  // Folders it may read but never edit, whatever its mode: a task's reference projects. Not
  // working folders, as a read-only vault is not.
  references?: readonly string[]
  // Resume only through this message (its uuid), as a new session: a fork of the one resumed.
  forkAt?: string | null
  // Antumi's own tools for the agent (showing a file it wrote); none for an older setup.
  mcp?: McpServer
  // The user's MCP servers picked for this agent, beside Antumi's: never named antumi.
  userMcp?: readonly AgentMcpServer[]
  // Whether it may drive the user's own browser, for an agent that can; unset leaves its own default.
  userBrowser?: boolean
  // Claude Code's custom compaction window for conversations using the local configuration.
  claudeAutoCompactWindow?: number
  // Whether Antumi's tools for the user's to-dos come along, and the note on when to use them; unset is on.
  todos?: boolean
  // Whether Antumi's own step-progress tool is offered where the agent's headless CLI lacks one; unset is on.
  stepProgress?: boolean
  // The user's Obsidian vault: its own folder, never a project, so never fenced or given a
  // worktree. write is already false where the stage may not edit.
  knowledgeBase?: KnowledgeBase
  // A folder of Agent Skills built for this start (the skills library): its adapter hands it over
  // the way its CLI takes one, and one that cannot ignores it. Not a project: never fenced.
  skills?: { dir: string }
  // A model provider to run on in place of the agent's own account; preferred.model, if any, is
  // one of providerModels'.
  provider?: ProviderLaunch
  // The account to run on, other than the user's own: the variables pointing it at its folder.
  account?: { id: string; env: Record<string, string> }
  // Locked down (its descriptor's capabilities.lockdown): it starts with these tools of Antumi's MCP
  // server and nothing else, instructions as its whole system prompt, and takes nothing above that
  // would widen it (folders, readable files, the user's MCP, skills, a vault, bypass). Only an
  // agent whose descriptor says it can is ever handed one.
  lockdown?: { tools: readonly string[] }
  // Without the memory its CLI keeps by itself (Claude Code's auto memory, Codex's memories): what
  // the user's own conversations left there is theirs, and a stage running as an agent neither
  // reads nor adds to it. Project files (CLAUDE.md, AGENTS.md) still load. An adapter whose CLI
  // has no switch for it ignores this.
  nativeMemory?: 'off'
  isolatedHistory?: boolean
}

// How an agent signs in to more than one account (its descriptor's capabilities.accounts): each in
// a folder of its own, which its process is pointed at. home: that folder; undefined, the user's.
// A browser sign-in as an account keeps it: the tokens, when each ends (ms), and who it is.
export type AccountSession = { access: string; refresh: string; expires: number; refreshExpiresAt: number; domain: string; uid: string; enterpriseId: string; name: string | null }

// What reads an account's credits: the service its edition lives on, the token and the user id. `client`: the headers of the client
// a browser sign-in was made as, sent with its calls; none with a token the user gave.
export type CreditsAuth = { origin: string; token: string; userId: string; client?: Record<string, string> }

// Null fields are unknown to the service or absent from its response. blocked: an open day this computer cannot claim, for a
// service that checks the device a claim comes from (AccountCheckin.blocked).
export type CheckinBlock = NonNullable<AccountCheckin['blocked']>
export type CheckinReading = { active: boolean | null; checkedIn: boolean | null; streakDays: number | null; blocked?: CheckinBlock }

// Claiming today: `already-claimed`, the refusals and a device that cannot claim it are answers, not failures.
export type CheckinClaim =
  | { claimed: true; credit: number | null; streakDays: number | null }
  | { claimed: false; reason: 'already-claimed' | 'not-eligible' | 'event-ended' | CheckinBlock }

export type AccountSupport = {
  // false for an agent with no account of the user's own (WorkBuddy): nothing starts on it, since its CLI would run on another
  // product's sign-in (CodeBuddy's). Its first account that signs in becomes the one it runs as.
  own?: false
  // For an agent whose descriptor has accountCredits: the service of an edition.
  credits?: {
    origin(edition: string | null | undefined): string | null
  }
  // For an agent whose descriptor has accountBrowserSignIn: the sign-in in the browser of each of those editions (browser-sign-in.ts).
  browserSignIn?: BrowserSignInFlow
  // The timezone defines which day the service counts as today. retryAfter: how long the daily claim waits after this failure,
  // where the service wants longer than the usual ten minutes.
  checkin?: {
    timezone: string
    status(auth: CreditsAuth): Promise<CheckinReading | null>
    claim(auth: CreditsAuth): Promise<CheckinClaim>
    retryAfter?(error: unknown): number | undefined
  }
  // For an agent whose descriptor has accountCheckin: what reads and claims the check-in of the account signed in in `home` (the
  // user's own where undefined), from that sign-in, read and never written. Null where it is not signed in, 'unsupported' where
  // its sign-in is at a site with no check-in, 'unsupported-sign-in' where its kind of sign-in has none to read.
  checkinAuth?(home: string | undefined): Promise<CreditsAuth | 'unsupported' | 'unsupported-sign-in' | null>
  env(home: string): Record<string, string>
  // Readies the folder for a start, sharing with the user's own what is not tied to the sign-in.
  prepare(home: string, account?: { edition: string | null; sessions: () => readonly string[] }): Promise<void>
  identity(home: string | undefined): Promise<{ email: string | null }>
  // One snapshot for a sign-in whose own file keeps an id that outlives a rename.
  // The id stays in core memory. A null sign-in means the check could not tell.
  // site: for an agent with several (accountSites), the one the sign-in is at, where its file says; shown for an account with no
  // site saved, never used to sign it in or read it.
  checkIdentity?(home: string | undefined, options?: { fresh?: boolean; initial?: boolean }): Promise<{ email: string | null; identity: string | null; signedIn: boolean | null; site?: string | null }>
  // Its CLI's arguments to sign in, and out, in the folder its env names.
  login: readonly string[]
  logout: readonly string[]
  // Refuse an unsupported login before creating an account folder or opening a browser.
  loginFlags?(): Promise<string[]>
  // Where the agent has several sites to sign in at (its descriptor's accountSites): the variables
  // that sign in at that one, beside env(home), and those to clear first so one site never inherits
  // another's. For sign-in only.
  site?(site: string): { env: Record<string, string>; unsetEnv: string[] }
  // Managed runtimes may authenticate over their protocol instead of a CLI subcommand.
  authCommand?(action: 'login' | 'logout', home?: string): Promise<AccountAuthCommand>
  // Synchronizes credentials after a login terminal exits successfully.
  afterLogin?(home: string | undefined, backend?: string): Promise<void>
  // Preserves account data before its private folder is deleted.
  beforeRemove?(home: string): Promise<void>
  // Its sign-in is an interactive session that asks to trust the folder it starts in, warning of
  // the home folder: it starts in an empty folder of Antumi's instead.
  signInFolder?: boolean
  // For an agent whose descriptor has accountKeys: the variables that run it on an API key of
  // that edition, beside env(home).
  keys?(apiKey: string, edition: string): Record<string, string>
  // For an agent whose service has a sign-in in the browser (descriptor accountBrowserSignIn): the variables that run it on that login's
  // access token for the edition, with the headers of the client the service signed it in as.
  loginToken?(accessToken: string, edition: string, headers: Record<string, string>): Record<string, string>
}

export type AgentDetection = Omit<EnvironmentCheck, 'tool'>

// A one-off request: the prompt on stdin or in argv, and the answer on stdout or in a file.
export type QuickCommand = { command: string; args: string[]; stdin: string | null; output: 'stdout' | 'file'; env?: Record<string, string>; unsetEnv?: readonly string[] }

// How long an agent is given to obey a cancel, then a TERM, before it is stopped harder.
export type CancelGrace = { cancelGraceMs: number; termGraceMs: number }

// The agent's session as it is taken back outside its process: its id, and the folder it ran in.
export type RewindSession = { providerSessionId: string; cwd: string; historyHome?: string }

// Takes a session back without its process (AgentAdapter.session.rewind.outside). find turns what the
// driver's rewindTarget named into the agent's own message, or throws a Rejection saying why it cannot;
// preview says what putting the files back would change, changing nothing; rewind takes the session
// back to just before the message, its files too where asked, and says what of them it put back.
export type SessionRewind = {
  find(at: RewindSession, target: unknown): Promise<string>
  preview(at: RewindSession, messageId: string): Promise<FileRewind>
  rewind(at: RewindSession, messageId: string, files: boolean): Promise<FileRewind>
}

// The stage an adapter's launch steps act for.
export type AgentStage = { sessionsRoot: string; conversationId: string; stageId: string; planOnly: boolean }
// leadingArgs go before the command's own (the script a runtime runs), args after them.
type PreparedLaunch = { command?: string; leadingArgs?: readonly string[]; args?: readonly string[]; env?: Record<string, string>; unsetEnv?: readonly string[] }

// Context passed when enriching a finished turn's request metrics from agent-local storage.
export type TurnRequestContext = {
  sessionsRoot: string
  conversationId: string
  backend?: string | null
  accountHome?: string
  route?: { providerId: string; baseUrl: string } | null
  providerSessionId: string
  turnStartedAt: number | null
  turnEndedAt: number
  requests: readonly ChatModelRequest[]
}

// Everything core knows of one agent beyond its descriptor: how to start it, speak to it, find it
// and read its limits. Core asks the adapter rather than the agent's name, so an agent is added by
// writing one and registering it (agents/index.ts).
export interface AgentAdapter {
  readonly maintenance?: {
    // The adapter detects its app-managed runtime and already knows its pinned version.
    managedRuntime?: boolean
    packageName?: string
    packageArgs?: readonly string[]
    // The newest release Antumi was checked with, for a CLI whose releases have broken it before:
    // a newer one is still offered, with a way back.
    checkedVersion?: string
    brew?: {
      name: string
      cask: boolean
      // Its maker's own tap, whose formulae formulae.brew.sh does not list: its names, today's first
      // (a renamed tap keeps the old one in kegs installed before), the formulae of it that install
      // this CLI besides name, where their latest release is read, and the formula that took over
      // from one that goes no further.
      tap?: { names: readonly string[]; formulae: readonly string[]; latestUrl: string; replaced?: Readonly<Record<string, string>> }
    }
    native?: {
      roots: Partial<Record<NodeJS.Platform, readonly string[]>>
      args: readonly string[]
      // Extra flags appended when the installed version needs them (e.g. a major-version jump),
      // kept only when `<subcommand> --help` advertises them.
      extraArgs?: (version: string | null) => readonly string[]
      latestUrl?: string
      tagPrefix?: string
    }
  }
  readonly kind: AgentKind
  // Resolves the active backend for a new stage.
  resolveBackend?(onProvider?: boolean): Promise<string | null>
  // The user's choice among its descriptor's backends, or auto (backendChoice), at core's start and
  // whenever it changes.
  chooseBackend?(choice: string): void
  createDriver(stageId: string, options: ChatStageOptions): ChatDriver
  command(launch: AgentLaunch): AgentCommand
  // Antumi's modes it can start in; a start asking another is refused before anything runs.
  readonly permissionModes: readonly string[]
  // Backend-specific modes; without this hook, permissionModes applies.
  permissionModesFor?(backend?: string | null, onProvider?: boolean): readonly string[]
  // Permission modes that require restarting the process (with session resume) to enter or leave.
  restartForModes?(backend?: string | null): readonly ChatPermissionMode[]
  // True when each account keeps isolated provider session storage so another account cannot resume its sessionId.
  accountScopedSessions?(backend?: string | null): boolean
  // The mode a stage starts in when the chosen one is not among its modes; without one, the CLI's
  // own default stands.
  readonly fallbackMode?: ChatPermissionMode
  readonly session: {
    // False where a provider's history cannot be loaded reliably: continue through a handoff.
    nativeResume?: boolean
    // A session it resumes keeps the instructions it began with, takes none newer, and its model
    // refuses a note in the message saying otherwise: an agent whose name or instructions changed
    // goes on in a new session from a handoff, with the instructions it is started with.
    renewForInstructions?: boolean
    // Antumi names the session before launch, so one that died before its first prompt left an id
    // the agent never saved: only a session that recorded messages is resumed.
    preassignedId: boolean
    // Its sessions belong to the folder they ran in: moved elsewhere, it starts afresh from a handoff.
    folderBound: boolean
    // How it takes its own session over in a fork: at any turn (a fork point), only whole (so only
    // from the latest turn), or not at all. Where it cannot, the fork starts from a handoff.
    nativeFork: 'any' | 'latest' | 'none'
    // Takes its own session back to just before one of the user's messages and goes on in it (the
    // driver's rewindTo): any of them, or only the latest; files: putting back what it changed too.
    // Without it, an edit in place forks the session where nativeFork is 'any'. outside: it is taken
    // back from outside its process, while that is stopped, rather than by the driver's rewindTo.
    rewind?: { messages: 'any' | 'latest'; files: boolean; outside?: SessionRewind }
  }
  // How long its handshake may take, where the host's own wait is too short.
  readonly startTimeoutMs?: number
  // Who asks before Antumi's MCP tools run a terminal command: the agent itself, or Antumi in the chat.
  readonly mcpApproval: 'agent' | 'antumi'
  // What its model calls one of Antumi's MCP tools, where that differs from the tool's own name so
  // much that the own name in an instruction gets called as is (OpenCode's antumi_antumi_agent_list).
  mcpToolName?(tool: string): string
  // A model provider's models under the ids it takes them by, for an agent that can run on one
  // (its descriptor's capabilities.modelProviders); its command then takes AgentLaunch.provider.
  providerModels?(provider: ProviderModelsLaunch): ChatModel[]
  // For an agent that sets each model's reasoning levels itself on a model provider (ZCode's own
  // per-model levels), not as the provider lists them: the levels it reports for a provider's model
  // are the ones offered, and this reads them without a chat. Anything it writes goes in the
  // stage's private folder (stage-launch.ts), which core removes once it returns.
  providerCatalog?(stage: AgentStage, provider: ProviderLaunch, cwd: string): Promise<ChatCatalog | null>
  // Resolves an equivalent model id (such as an earlier [1M] spelling) to one of providerModels'.
  matchProviderModel?(model: string, offered: readonly ChatModel[]): ChatModel | undefined
  // The sessions it kept of its runs outside Antumi, which an imported conversation resumes.
  readonly transcripts?: TranscriptSource
  readonly usageTranscripts?: { format: 'claude' | 'codex'; home(home?: string): string }
  // The probe runs where the daemon's PATH may not hold its CLI, so it is built when the warmup
  // starts rather than declared as one name.
  readonly warmup?: { probe(): QuickCommand | Promise<QuickCommand>; args(printed: string): string[] }
  // Its models without a chat to read them from; without it, a probe of its chat protocol.
  catalog?(cwd: string, account?: { id: string; home?: string; env?: Record<string, string> }, isolatedHistory?: boolean): Promise<ChatCatalog | null>
  // User-level config files whose changes can alter this agent's native model list (stat-only).
  catalogConfigFiles?(env: NodeJS.ProcessEnv): readonly string[]
  // Its chat protocol lists commands and skills before any session or thread is opened, so a chat
  // not yet started can offer them; one that opens a session to list them would leave one behind.
  readonly discoversCommands?: boolean
  // How the environment check finds it; without it, its kind on PATH, asked for --version.
  detect?(pathEnv: string, platform: NodeJS.Platform): Promise<AgentDetection>
  // Opt-in when detect() and signedIn(undefined) read the exact same default-account sign-in state,
  // so environment checks can reuse detect()'s non-null answer instead of probing twice. Leave unset
  // if detect() and signedIn() read different sources (such as TRAE) or for new unverified adapters.
  readonly detectChecksDefaultSignIn?: true
  // null: it could not tell.
  signedIn?(home?: string): Promise<boolean | null>
  // The CLI's native authentication, where its origin can be identified without exposing keys.
  authentication?(home?: string): Promise<AgentAuthentication>
  readonly usage?: UsageSource
  readonly accounts?: AccountSupport
  nativeAccountLogin?(): Promise<AccountAuthCommand>
  // The folders of the user's own Agent Skills it loads by itself, wherever it runs: shown beside
  // Antumi's library, never changed.
  globalSkillDirs?(env: NodeJS.ProcessEnv): string[]
  // The user-level rule files or folders this CLI reads by itself across projects: shown read-only
  // beside Antumi's coding rules, never modified.
  nativeRuleFiles?(env: NodeJS.ProcessEnv): readonly { path: string; kind: string }[]
  // Spends one of the usage resets its reading reports, without the agent's own app.
  readonly useResetCredit?: ResetCreditUse
  // The command that installs its CLI, offered when its application is found without the CLI.
  installation?(platform: NodeJS.Platform): AgentCliInstallation | null
  // Its installation is offered whenever it is missing, not only beside its application: Antumi
  // downloads what it runs itself, which no application of its maker's provides.
  readonly installWithoutApplication?: boolean
  // What discovery looks for besides its CLI: other executable names, and application bundles.
  readonly discovery?: { commands: readonly string[]; applications: Partial<Record<NodeJS.Platform, readonly string[]>> }
  // Steps around starting its process, for an agent its command line alone does not set up.
  readonly launch?: {
    // Antumi's MCP server as this agent is to start it.
    mcp(server: McpServer, stage: AgentStage): McpServer
    // Before the process starts, given the server it gets and the launch its command came from:
    // the executable to run in place of the command's, once that is known to be able to run,
    // arguments naming files the step wrote, and variables pointing at them. A file that must not
    // outlive the process goes in the stage's own private folder (stage-launch.ts), which core
    // removes once the process is gone.
    prepare(stage: AgentStage, mcp: McpServer | undefined, launch: AgentLaunch): Promise<PreparedLaunch>
    // After its handshake, before its first message.
    ready(stage: AgentStage, signal?: AbortSignal): Promise<void>
    // Stops what the launch started beside the agent's own process, before the conversation's private
    // files go ('delete'), when the credentials it ran on change ('credentials'), or when a start runs on
    // another route ('route') — moving the conversation to another provider, a handoff, or a task reroute.
    // false: what it started is still running, so its private home must be kept.
    cleanup?(stage: AgentStage, reason: 'delete' | 'credentials' | 'route'): Promise<boolean>
    // Marks the private home this stage ran in as holding a gateway whose stop could not be confirmed,
    // so a later start on a provider waits for it. The process is left alone: stopping the gateway
    // under a live process would only bring it back on the old key.
    markStale?(stage: AgentStage): Promise<void>
    // One more attempt after a readiness failure and confirmed exit, before any prompt was sent.
    recovery?: {
      reason: string
      notice: string
      prepare(stage: AgentStage, launch: AgentLaunch, failure: Rejection): Promise<PreparedLaunch>
    }
  }
  // How its turns are handled beyond what its driver does.
  readonly turns?: {
    // Sends and retries wait for one another: its process cannot take them interleaved.
    serialized?: boolean
    // It may not obey a cancel: after one, its process is stopped, by TERM and then by force,
    // each after its grace.
    stopAfterCancel?: CancelGrace
    // A prompt with no event for this long is stopped, with a notice offering to retry it. Its
    // driver tells which frames start and belong to a turn (ChatDriver.turnSignal).
    firstFrameTimeoutMs?: number
    // Before that, after this long, the user is told and may stop it and retry at once.
    firstFrameNoticeMs?: number
    // A failed or stalled turn can be sent again from a fresh process.
    retryByRestart?: boolean
    // A turn with no event at all for this long is interrupted by Antumi, even if its CLI keeps
    // retrying the model request internally. Unset leaves its own retry policy alone.
    noProgressTimeoutMs?: number
    // The message that goes with a denial reaches it only as a message of its own.
    denialAsMessage?: boolean
  }
  // Its model and effort are remembered as its state reports them after a switch, not as asked.
  readonly optionsFromState?: boolean
  // Its model list gives every model's speed tiers, if only none, so a list kept from a stage with
  // no tiers at all predates them and is asked again. Unset, a model may list none (Claude Code's
  // fast mode, which only some models have).
  readonly tiersOnEveryModel?: boolean
  // A one-off request with no tools and nothing kept, for a small job such as translating a reply
  // (on its descriptor's quickModels): the command, `outputFile` where its answer goes to a file.
  readonly quick?: {
    command(prompt: string, model: string | null, outputFile: string, accountEnv?: Record<string, string> | null): QuickCommand | Promise<QuickCommand>
    parse(printed: string, model: string | null): QuickAnswer
  }
  // Enriches a finished turn's request metrics asynchronously from agent-local session storage
  // when the wire protocol lacks per-request breakdowns. Returning null keeps the driver's own metrics.
  turnRequests?(context: TurnRequestContext): Promise<ChatModelRequest[] | null> | ChatModelRequest[] | null
  // For an agent with no quick command: a one-off request may run as one turn over its chat driver
  // (driver-quick.ts). Declared only where the session that turn leaves in the agent's own history
  // can be removed after (cleanup), so it never shows among the user's conversations. models: its
  // cheap models, as quickModels; such a request runs on one of them or the user's pick, never on
  // the agent's default.
  readonly driverQuick?: {
    readonly models: readonly RegExp[]
    cleanup(sessionId: string, options: { backend?: string | null; home?: string }): Promise<void>
  }
}
