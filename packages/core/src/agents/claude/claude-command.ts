import { agentDescriptor, RESERVED_MCP_SERVER_NAME } from '@antumi/protocol'
import { antumiReadTools, type AgentCommand } from '../../agent-command'
import { startNote } from '../../agent-prompt'
import type { AgentLaunch } from '../agent-adapter'
import { CLAUDE_STREAM_TIMEOUT_MS } from '../../stream-idle-timeout'
import { claudeLaunchModelId, claudeModelId, claudeProviderEnv } from './claude-provider'
import { CLAUDE_MODE_NAMES } from './claude-stream'

// Claude splits these lists on commas, so a path with one in it is left out rather than garbled.
const usable = (paths: readonly string[]) => paths.filter((file) => !file.includes(','))

// An absolute path as Claude's permission rules match it, or null. Claude normalises a Windows path
// to POSIX form first (C:\Users becomes /c/Users); a network path it never pre-approves anyway.
export function claudeRulePath(file: string): string | null {
  if (file.startsWith('/')) return file
  const drive = /^([A-Za-z]):[\\/]/.exec(file)
  return drive ? `/${drive[1]?.toLowerCase()}/${file.slice(3).replaceAll('\\', '/')}` : null
}

// `//` starts an absolute path in Claude's permission rules.
const rulePaths = (paths: readonly string[]) => usable(paths).flatMap((each) => claudeRulePath(each) ?? [])

// Claude may read exactly these files without asking; nothing else in the attachment folder.
export function claudeReadRules(files: readonly string[]): string[] {
  return rulePaths(files).map((file) => `Read(/${file})`)
}

// Claude may edit nothing under these folders, whatever mode it is switched to. Its plan drafts go
// to ~/.claude/plans instead, so plan mode still works; an Edit rule covers every editing tool.
export function claudeEditDenials(dirs: readonly string[]): string[] {
  return rulePaths(dirs).map((dir) => `Edit(/${dir.replace(/\/$/, '')}/**)`)
}

// Read-only git lets the agent look at a dependency's branch without a prompt.
export const GIT_READ_TOOLS = ['Bash(git log:*)', 'Bash(git diff:*)', 'Bash(git show:*)']
// A read-only worker reads wherever it needs to without asking, as Codex's read-only sandbox does: in
// its own folders its edits are denied, elsewhere they still ask, and so do commands that may write.
export const READ_ANYWHERE_TOOLS = ['Read', 'Glob', 'Grep']

// Auto memory off (AgentLaunch.nativeMemory), as flag settings, which neither the user's nor a
// project's settings.json outranks. Both keys, and the variable here rather than in the process
// environment: an `env` block in either file overrides the process's, and a 0 there turns memory
// back on over autoMemoryEnabled alone (checked on 2.1.310). The only --settings on the command
// line: a second one replaces the first.
const NO_AUTO_MEMORY: readonly string[] = ['--settings', JSON.stringify({ autoMemoryEnabled: false, env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } })]

// A slow custom gateway can take longer than Claude Code's five-minute default before its first
// byte. Without this, the CLI retries internally for an hour or more and ends the whole turn as
// an api_error. Keep the timeouts on Antumi's Claude processes only: users' Claude config and the
// other agents' defaults stay untouched.
const CLAUDE_STREAM_TIMEOUT_FLOOR_MS = CLAUDE_STREAM_TIMEOUT_MS
// A one-million-token window lets a chat grow for hours before Claude compacts it. Large prompts
// are exactly what makes a custom gateway slow to answer, so give providers a smaller default.
const LONG_CONTEXT_AUTO_COMPACT_WINDOW = 200_000

function positiveNumber(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

// Never lower an explicitly configured value or one inherited from the daemon environment. Both
// timeouts move together: Claude Code wants API_TIMEOUT_MS to be at least the stream idle limit.
function withClaudeTimeouts(env: Record<string, string>): Record<string, string> {
  const inherited = process.env
  const idle = Math.max(
    positiveNumber(env.CLAUDE_STREAM_IDLE_TIMEOUT_MS) ?? 0,
    positiveNumber(inherited.CLAUDE_STREAM_IDLE_TIMEOUT_MS) ?? 0,
    CLAUDE_STREAM_TIMEOUT_FLOOR_MS
  )
  const api = Math.max(
    positiveNumber(env.API_TIMEOUT_MS) ?? 0,
    positiveNumber(inherited.API_TIMEOUT_MS) ?? 0,
    idle
  )
  return { ...env, CLAUDE_STREAM_IDLE_TIMEOUT_MS: String(idle), API_TIMEOUT_MS: String(api) }
}

function autoCompactWindow(launch: AgentLaunch, env: Record<string, string>): string | undefined {
  const configured = positiveNumber(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW)
  if (configured !== null) return String(configured)
  const preferred = positiveNumber(launch.claudeAutoCompactWindow === null || launch.claudeAutoCompactWindow === undefined ? undefined : String(launch.claudeAutoCompactWindow))
  if (preferred !== null) return String(preferred)
  // A provider with only smaller, known windows already has the CLI's own compaction near its
  // real limit. Custom one-million-token providers and local/account Claude configurations are
  // where a long task can otherwise grow past what the backing gateway really accepts.
  const smallProvider = Boolean(launch.provider && launch.provider.models.length > 0
    && launch.provider.models.every((model) => model.contextWindow !== null && model.contextWindow < 1_000_000))
  return smallProvider ? undefined : String(LONG_CONTEXT_AUTO_COMPACT_WINDOW)
}

// Locked down: no tool of Claude's own (--tools ""), no settings, MCP, skills or plugins of the
// user's, only Antumi's server and the tools named on it. --restricted keeps the file tools out
// should a later CLI add one, and refuses bypass. Nothing of the launch that names a folder or a
// file is passed on. --restricted alone already starts without auto memory; --setting-sources ""
// does not, so the switch is passed all the same.
function lockedCommand(launch: AgentLaunch, lockdown: NonNullable<AgentLaunch['lockdown']>): AgentCommand {
  const { providerSessionId, resume, preferred = {}, mcp, provider } = launch
  const providerDefault = provider?.models.find((model) => model.id === provider.defaultModel)
  const model = provider && preferred.model
    ? claudeLaunchModelId(preferred.model)
    : preferred.model ?? (providerDefault ? claudeModelId(providerDefault) : undefined)
  const env = withClaudeTimeouts(provider ? claudeProviderEnv(provider) : launch.account?.env ?? {})
  const servers = mcp ? { [RESERVED_MCP_SERVER_NAME]: { type: 'stdio', command: mcp.command, args: mcp.args, ...(mcp.env ? { env: mcp.env } : {}) } } : {}
  return { command: 'claude', ...(env ? { env } : {}), args: [
    '-p', '--verbose', '--output-format', 'stream-json', '--input-format', 'stream-json',
    '--include-partial-messages', '--permission-prompt-tool', 'stdio',
    '--permission-mode', 'default',
    '--restricted', '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--no-chrome',
    ...(launch.nativeMemory === 'off' ? NO_AUTO_MEMORY : []),
    ...(model ? ['--model', model] : []),
    ...(preferred.effort ? ['--effort', preferred.effort] : []),
    ...(resume && providerSessionId ? ['--resume', providerSessionId] : providerSessionId ? ['--session-id', providerSessionId] : []),
    ...(launch.instructions ? ['--system-prompt', launch.instructions] : []),
    '--allowedTools', lockdown.tools.map((tool) => `mcp__${RESERVED_MCP_SERVER_NAME}__${tool}`).join(','),
    '--mcp-config', JSON.stringify({ mcpServers: servers })
  ] }
}

// Claude Code in print mode, speaking stream-json both ways.
export function claudeCommand(launch: AgentLaunch): AgentCommand {
  if (launch.lockdown) return lockedCommand(launch, launch.lockdown)
  const { providerSessionId, resume, handoffPath, extraProjects, preferred = {}, planOnly, readOnly, readable = [], references = [], mcp, userMcp = [], forkAt, userBrowser, knowledgeBase, skills, todos = true, stepProgress = true, provider } = launch
  const hasStepProgress = Boolean(mcp) && Boolean(agentDescriptor('claude').mcpStepChecklist) && stepProgress
  // Folders it may read but never edit: a plan-only stage's, or a read-only worker's.
  const fenced = planOnly ?? readOnly
  const allowBypass = (launch.allowBypass ?? false) && !fenced
  // A remembered bypass needs the user's say-so for this start too. Asking is passed too, so a
  // default mode in Claude Code's own settings cannot override it, as default: older versions
  // reject manual, newer ones take both.
  const chosen = preferred.permissionMode && (preferred.permissionMode !== 'bypass' || allowBypass) ? preferred.permissionMode : undefined
  const allowed = planOnly ? 'plan' : chosen
  const wanted = allowed ? CLAUDE_MODE_NAMES[allowed] : undefined
  const reads = [
    ...(handoffPath ? claudeReadRules([handoffPath]) : []),
    ...claudeReadRules(readable),
    // Planning around what dependencies left on their branches means reading git history.
    ...(fenced ? GIT_READ_TOOLS : []),
    ...(readOnly ? READ_ANYWHERE_TOOLS : []),
    // The vault it may not write is readable without asking, and without being a working
    // folder: as one, Claude would load the vault's own skills too.
    ...(knowledgeBase && !knowledgeBase.write ? claudeReadRules([`${knowledgeBase.path}/**`]) : []),
    // Reference projects likewise: read without asking, never a working folder.
    ...claudeReadRules(references.map((dir) => `${dir}/**`)),
    // Antumi's tools that only read ask nothing. The rest Claude asks about, and core answers for
    // the user (antumiToolAnswer) but for a terminal command, a pull request and a skill install,
    // left to the mode the user set. (Codex asks nothing for Antumi's MCP tools, so for it the site
    // gate in core is the only check.)
    ...(mcp ? antumiReadTools(todos, hasStepProgress).map((tool) => `mcp__${RESERVED_MCP_SERVER_NAME}__${tool}`) : [])
  ]
  const denials = claudeEditDenials([...(fenced?.dirs ?? []), ...references])
  const note = startNote({ knowledgeBase, instructions: launch.instructions, stepProgress: hasStepProgress, todos: Boolean(mcp) && todos })
  const servers = {
    ...(mcp ? { [RESERVED_MCP_SERVER_NAME]: { type: 'stdio', command: mcp.command, args: mcp.args, ...(mcp.env ? { env: mcp.env } : {}) } } : {}),
    ...Object.fromEntries(userMcp.map((server) => [server.name, server.type === 'stdio' ? { type: 'stdio', command: server.command, args: server.args, ...(server.env ? { env: server.env } : {}) } : { type: 'http', url: server.url }]))
  }
  // On a provider its default is named outright: Claude Code's own would be one of Anthropic's.
  const providerDefault = provider?.models.find((model) => model.id === provider.defaultModel)
  const model = provider && preferred.model
    ? claudeLaunchModelId(preferred.model)
    : preferred.model ?? (providerDefault ? claudeModelId(providerDefault) : undefined)
  // A provider is reached with a key, not an account: it takes the place of one. Checkpoints of
  // the files it edits let an edited message put them back (rewind_files).
  const providerEnv = provider ? claudeProviderEnv(provider) : undefined
  const compaction = autoCompactWindow(launch, providerEnv ?? launch.account?.env ?? {})
  const env = withClaudeTimeouts({
    ...(providerEnv ?? launch.account?.env ?? {}),
    ...(compaction === undefined ? {} : { CLAUDE_CODE_AUTO_COMPACT_WINDOW: compaction }),
    CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: 'true'
  })
  return { command: 'claude', env, args: [
    '-p', '--verbose', '--output-format', 'stream-json', '--input-format', 'stream-json',
    '--include-partial-messages', '--permission-prompt-tool', 'stdio',
    // Makes bypass a mode the user can switch to, without starting in it.
    ...(allowBypass ? ['--allow-dangerously-skip-permissions'] : []),
    ...(wanted ? ['--permission-mode', wanted] : []),
    ...(launch.nativeMemory === 'off' ? NO_AUTO_MEMORY : []),
    ...(model ? ['--model', model] : []),
    ...(preferred.effort ? ['--effort', preferred.effort] : []),
    ...(resume && providerSessionId ? ['--resume', providerSessionId, ...(forkAt ? ['--resume-session-at', forkAt, '--fork-session'] : [])] : providerSessionId ? ['--session-id', providerSessionId] : []),
    ...extraProjects.flatMap((project) => ['--add-dir', project]),
    // A vault it may write is a working folder, edits in it going by the mode as a project's do.
    ...(knowledgeBase?.write ? ['--add-dir', knowledgeBase.path] : []),
    ...(note ? ['--append-system-prompt', note] : []),
    // Antumi's skills as a plugin: read, not a working folder.
    ...(skills ? ['--plugin-dir', skills.dir] : []),
    ...(denials.length ? ['--disallowedTools', denials.join(',')] : []),
    ...(reads.length ? ['--allowedTools', reads.join(',')] : []),
    // Beside the user's own MCP configuration, which Claude still loads: not --strict-mcp-config.
    ...(Object.keys(servers).length ? ['--mcp-config', JSON.stringify({ mcpServers: servers })] : []),
    // Claude in Chrome, either way, so Antumi's setting wins over Claude Code's own default.
    ...(userBrowser === undefined ? [] : [userBrowser ? '--chrome' : '--no-chrome'])
  ] }
}
