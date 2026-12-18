import type { ChatCommand, ChatPermissionMode } from '../chat'
import type { InstructionDelivery } from '../coding-rules'
import type { ModelPrice } from '../model-cost'
import type { ProviderWire } from '../model-provider'

export type AgentModeText = { label: string; description: string }

// What core and every client know of an agent without running it: plain data, so a client reads
// the agent's rules here rather than re-encoding them, and a new agent is one more descriptor.
export type AgentDescriptor = {
  label: string
  // Required in system.hello reads before sending this agent to a client with a closed enum.
  clientRead?: string
  translations?: { en: Partial<Pick<AgentDescriptor, 'label' | 'modes' | 'backendNames' | 'environment' | 'usageWhere' | 'nativePlanRun' | 'accountKeys' | 'accountSites' | 'accountCheckin'>> }
  // The command the user runs themselves, to sign in or refresh its credentials.
  cli: string
  // How Antumi delivers start-up instructions to this agent. Unset means 'first-message'
  // (prepended silently to the first non-command turn on the wire).
  instructionDelivery?: InstructionDelivery
  // Where native credentials come from; separate from Antumi-managed model providers.
  setup: 'account' | 'provider' | 'first-use'
  // Antumi's permission modes as this agent's users know them; a mode left out is one it lacks.
  modes: Partial<Record<ChatPermissionMode, AgentModeText>>
  // What a new conversation can start in, before the catalog adds auto and the settings bypass.
  // The first is the fallback when defaultStartMode is unavailable.
  startModes: readonly ChatPermissionMode[]
  // Per-backend start modes when an agent supports multiple backends with different native modes.
  // Its keys are the backends the user picks among in Settings → Agents, besides auto (agent-backend.ts).
  backendModes?: Readonly<Record<string, readonly ChatPermissionMode[]>>
  // How Settings → Agents names each of backendModes' backends.
  backendNames?: Readonly<Record<string, string>>
  // What it ran on before it had a choice: a stage that recorded none, and an install from then.
  legacyBackend?: string
  // A chat stage lists reasoning levels only for the model it runs, not the whole catalog, so a
  // stopped chat's next model and effort come from the catalog.
  partialStageCatalog?: boolean
  // Backend used whenever this agent runs on a model provider, overriding the active native runtime.
  providerBackend?: string
  // Modes available when running on a model provider, where they differ from backendModes/startModes.
  providerModes?: readonly ChatPermissionMode[]
  defaultStartMode: ChatPermissionMode
  // Its read-only mode: it reads the projects and answers in words, and changes nothing. A
  // conversation opened to look into an inbox issue starts in it. A group chat member's mode is
  // picked with it and starts here only where the agent has neither bypass nor a careful unattended
  // mode; members keep read-only by their prompt whatever the mode.
  discussionMode: ChatPermissionMode
  // Whether bypass can coexist with protected reference directories.
  bypassWithReferences?: false
  bypassMode?: ChatPermissionMode
  legacyPermissionModes?: Readonly<Partial<Record<ChatPermissionMode, ChatPermissionMode | null>>>
  runtimeAutoMode?: true
  modelIdLabel?: (id: string) => string
  // What it works in as a squad's leader or read-only member: its folders stay read-only whatever
  // the mode, so not a planning mode, in which it would propose a plan rather than do the work.
  readOnlyMode: ChatPermissionMode
  // What a careful run nobody watches works in (UnattendedMode 'acceptEdits'): the first of these
  // the stage offers, its own mode that lets ordinary work through and refuses the rest. Left out,
  // accepting edits.
  unattendedModes?: readonly ChatPermissionMode[]
  capabilities: {
    // An isolated native store is shared by this agent or scoped to its selected account.
    isolatedHistory?: 'agent' | 'account'
    // False when a stage required to keep its workspace read-only cannot start. Unset means supported.
    readOnly?: boolean
    // False when its plan mode cannot offer a plan for approval and handoff to a team.
    squadPlanning?: boolean
    // Runs with nobody there: schedules and routines.
    unattended: boolean
    // Its readings have metered windows an 'auto' routine can compare it by. Unset: a usage source
    // it has is for showing its account (a wallet, say), never for picking it by quota.
    usageRanking?: boolean
    // Can run with nothing asked and nothing sandboxed, where the user allows it.
    bypass: boolean
    // Offers auto where its catalog says the model takes it.
    autoMode: boolean
    // Reads `@path` in a message itself; without it the agent gets the path to read.
    pathMentions: boolean
    // Takes a mode, model or effort switch while a turn runs.
    optionsWhileBusy: boolean
    // Loads a folder of Agent Skills Antumi built for its start (the skills library).
    skills: boolean
    // Takes the user's MCP servers at its start, beside Antumi's (Settings → MCP).
    userMcp: boolean
    // False when the agent cannot take Antumi's own server either (delegation, to-dos, memory).
    antumiMcp?: false
    // The wires it can reach a third-party model provider over, the one it prefers first; none, and
    // it only runs on its own account.
    modelProviders: readonly ProviderWire[]
    // Signs in to more than one account, each in a config folder of its own (agent-account.ts).
    accounts: boolean
    // Takes a speed tier when a session opens, from those its model list offers for the account.
    serviceTiers?: true
    // Starts with only the named MCP tools able to act: no native machine access, none of the user's
    // settings, MCP servers, skills or plugins. What a stranger's question may run on (a chat
    // platform's, docs/CHANNELS.md). images: whether it still takes pictures then, as it does where
    // they reach the model in the message rather than through a file it reads. Unset, it cannot.
    lockdown?: { images: boolean }
    // A conversation another one manages (a delegation's member, a squad's) may take the user's
    // message into its running turn: the agent takes it there or says it did not, and one that came
    // too late is refused or runs at once, where whoever waits on the turn can see it. Unset: it
    // takes none into a turn, or may run one later with nothing said, after the work was handed back.
    managedSteer?: boolean
    // Streaming metrics a turn can report for its model requests. Unset: the protocol exposes none.
    turnMetrics?: { ttfb?: boolean; tps?: boolean }
    // The memory its CLI keeps by itself still comes along when it runs as a saved agent: it has no
    // switch Antumi can turn from outside (AgentLaunch.nativeMemory), or none that leaves its sign-in
    // and project files be. Unset: the CLI has no such memory, or Antumi turns it off.
    keepsOwnMemory?: true
  }
  // Sites its sign-in can be done at (TRAE's China and international ones), the first the default: an
  // account added with one of these ids signs in there. Without it, the agent has one site.
  accountSites?: readonly { id: string; label: string }[]
  // Accounts it signs in to with an API key instead of in a terminal, each for one edition of its
  // service (capabilities.accounts). only: the accounts added to the user's own are all of this
  // kind, as its sign-in is one for the whole machine.
  accountKeys?: { editions: readonly { id: string; label: string }[]; only: boolean; hint: string }
  // Reads each account's credits with a token the user gives it (WorkBuddy's), and may claim the day's check-in on the sites
  // that have one: the editions of accountKeys whose service has a check-in.
  accountCredits?: { checkinEditions: readonly string[] }
  // The editions of accountKeys whose accounts may also be signed in in the browser, as the service's own client does it; core renews
  // the sign-in. Older clients offer it only where accountCredits is set.
  accountBrowserSignIn?: { editions: readonly string[] }
  // Claims the day's check-in with each account's own sign-in (TRAE's: there is no token to give), where that sign-in is at one
  // of these sites (accountSites ids). enable: the switch, off by default, before which none of it is read; hint: what the switch
  // that claims it every day says of it; deviceMissing: what this computer needs before it can claim one (AccountCheckin.blocked);
  // signInUnsupported: what an account is told whose kind of sign-in has no check-in to read (AccountCheckin.unsupported).
  accountCheckin?: { sites: readonly string[]; enable: { label: string; hint: string }; hint: string; deviceMissing: string; signInUnsupported?: string }
  // What its conversations make with the account they run as, spending that account's credits: tools only its own conversations get.
  accountMedia?: readonly ('image' | 'video')[]
  // Needs Antumi's MCP step-progress tool because its headless protocol leaves out its own checklist tool.
  mcpStepChecklist?: true
  // Has plugin marketplaces of its own, browsed and installed from in Settings → Accounts.
  accountPlugins?: true
  // Its file tools reach only the primary project: it gets at the others, a task's reference
  // projects among them, through commands alone. Clients say so where it is given several.
  primaryOnlyFiles?: boolean
  // Commands this driver knows before a session advertises its commands and skills.
  builtInChatCommands?: readonly ChatCommand[]
  // The native reply embeds its desktop client renders.
  inlineVisualizations?: 'codex'
  // A plan it approves runs on in one of its own modes, named as the agent names them, rather than
  // in Antumi's run modes.
  nativePlanRun?: { hint: string }
  environment: {
    // Why Antumi needs it, and how it runs it.
    role: string
    install: string
    signIn: string
    // Can check the installed agent's native model catalog on demand instead of assuming a login.
    verifyNativeModels?: boolean
    // A CLI found, but too old to speak the protocol Antumi runs it with.
    outdated?: { status: string; hint: string }
    // Missing, for one whose runtime Antumi downloads itself: without it the row reads as a CLI to install.
    missing?: { status: string; hint: string }
  }
  // Where a usage reset can be used.
  usageWhere: string
  quotaAutomation?: { model: string; resetCredits: boolean }
  // Its product on limitreset.net, which gathers the resets its service announces for everyone.
  resetTracker?: string
  // The models it is cheapest on, for a small one-off job such as translating a reply: preferred
  // first, each matched against its catalog in the catalog's order (newest first). See quickModel.
  quickModels?: readonly RegExp[]
  // The files it keeps its memory across conversations in. Saving to them after its answer is
  // bookkeeping, so a finished turn folds that away rather than its answer.
  memoryFiles?: RegExp
  prices?: readonly ModelPrice[]
  // Folders under %LOCALAPPDATA% its Windows installer puts the CLI in, which PATH may lack.
  windowsPathDirs?: readonly string[]
  // How it reaches the network until the user picks in Settings → Agents → Proxy: a service in
  // mainland China goes direct rather than through a system proxy set to reach services abroad.
  // Unset, it follows the global proxy.
  proxyPolicy?: 'noProxy'
}
