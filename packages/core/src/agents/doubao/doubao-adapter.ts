import type { AgentAdapter } from '../agent-adapter'
import type { AcpDialect } from '../acp/acp-dialect'
import type { AgentCommand } from '../../agent-command'
import { probeChatCatalog } from '../../chat-catalog'
import { AcpDriver } from '../acp/acp-driver'

// Doubao CLI (@bytedance/doubao-cli) speaks ACP on `doubao acp serve`. Tool approval is its
// _permissions config option, apart from its session modes; the model and its reasoning effort are
// config options, and a model switch answers with the new model's efforts. It loads sessions but
// does not resume them. Signed out it answers auth_required, or, when it cannot register the device,
// exits before its handshake with an auth_unavailable line.
export const doubaoDialect: AcpDialect = {
  name: '豆包',
  idPrefix: 'doubao',
  permissionConfigId: '_permissions',
  modes: { ask: 'ask_always', auto: 'ask_risky', bypass: 'always_allow' },
  signIn: { hint: '在终端运行 doubao login ', signedOut: /^auth_unavailable:/m },
  // Given MCP servers in session/new, a Windows user's session failed to open ("MCP server startup
  // failed", cause unknown), so it gets none until that is seen working: its own tools still run.
  ownMcpOnCommand: true,
  startNote: ({ extraDirs }) => extraDirs.length ? `此会话还包含以下项目，请按绝对路径访问：\n${extraDirs.join('\n')}` : null
}

// Its npm launcher checks for updates only on a terminal; the native binary is told not to either.
export function doubaoCommand(): AgentCommand {
  return { command: 'doubao', args: ['acp', 'serve'], env: { DOUBAO_CLI_NO_UPDATE_CHECK: '1' } }
}

// The platforms its package ships a native binary for.
const SUPPORTED = new Set(['win32-x64', 'darwin-arm64', 'linux-x64'])

export function doubaoSupported(platform: NodeJS.Platform, arch: string = process.arch): boolean {
  return SUPPORTED.has(`${platform}-${arch}`)
}

export const doubao: AgentAdapter = {
  kind: 'doubao',
  createDriver: (stageId, options) => new AcpDriver(doubaoDialect, stageId, {
    ...options, preferred: { ...options.preferred, permissionMode: options.preferred?.permissionMode ?? 'ask' }
  }),
  // npm's doubao.cmd on Windows is read for the node script it runs, as any npm shim is.
  command: () => doubaoCommand(),
  catalog: (cwd) => probeChatCatalog(new AcpDriver(doubaoDialect, 'catalog', { cwd, extraDirs: [], resume: null }, true), doubaoCommand(), cwd, undefined, 'doubao'),
  permissionModes: Object.keys(doubaoDialect.modes),
  fallbackMode: 'ask',
  session: { preassignedId: false, folderBound: true, nativeFork: 'none' },
  // It starts its native runtime before it answers.
  startTimeoutMs: 60_000,
  // Outside Allow all it asks before any tool runs that is not its own command or file edit, so
  // before Antumi's MCP tools too.
  mcpApproval: 'agent',
  optionsFromState: true,
  maintenance: { packageName: '@bytedance/doubao-cli' },
  installation: (platform) => doubaoSupported(platform) ? { agent: 'doubao', shell: platform === 'win32' ? 'powershell' : 'bash', command: 'npm install -g @bytedance/doubao-cli' } : null,
  installWithoutApplication: true,
  discovery: { commands: ['doubao'], applications: {} }
}
