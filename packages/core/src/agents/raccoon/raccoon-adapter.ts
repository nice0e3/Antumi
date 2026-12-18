import { RESERVED_MCP_SERVER_NAME } from '@antumi/protocol'
import type { AgentAdapter, AgentLaunch } from '../agent-adapter'
import type { AcpDialect } from '../acp/acp-dialect'
import { AcpDriver } from '../acp/acp-driver'
import { raccoonBridgeCommand } from '../../raccoon-bridge-command'
import { prepareRaccoonHome, raccoonCatalogModels, raccoonHome, raccoonSignedIn } from './raccoon-home'
import { RACCOON_MODES, raccoonChatCatalog } from './raccoon-models'
import { detectRaccoon, requireRaccoon } from './raccoon-runtime'

// box-agent as Antumi's bridge presents it (raccoon-bridge.ts): its modes, models and thinking levels
// as session config options, switched by reopening the session, which it resumes without replaying.
export const raccoonDialect: AcpDialect = {
  name: '小浣熊',
  idPrefix: 'raccoon',
  modes: RACCOON_MODES,
  preferResume: true,
  // The bridge hands them on as the session's allowed folders.
  additionalDirectories: true,
  // It reads MCP servers only from its config, which the bridge writes for each process.
  ownMcpOnCommand: true,
  startNote: ({ extraDirs }) => extraDirs.length ? `此会话还包含以下项目，请按绝对路径访问：\n${extraDirs.join('\n')}` : null
}

function nativeMode(mode: string | undefined, allowBypass: boolean | undefined): string | undefined {
  if (mode === 'ask' || mode === 'auto' || (mode === 'bypass' && allowBypass)) return RACCOON_MODES[mode]
  return undefined
}

// What the bridge starts box-agent with: where its home is, the session it opens first, and the MCP
// servers it gets, as box-agent's mcp.json names them.
export function raccoonBridgeEnv(launch: Pick<AgentLaunch, 'preferred' | 'allowBypass' | 'mcp' | 'userMcp'>, home = raccoonHome()): Record<string, string> {
  const mode = nativeMode(launch.preferred?.permissionMode, launch.allowBypass)
  const start = { ...(mode ? { mode } : {}), ...(launch.preferred?.model ? { model: launch.preferred.model } : {}), ...(launch.preferred?.effort ? { effort: launch.preferred.effort } : {}) }
  const servers = Object.fromEntries([
    ...(launch.mcp ? [[RESERVED_MCP_SERVER_NAME, { command: launch.mcp.command, args: launch.mcp.args, env: launch.mcp.env ?? {} }] as const] : []),
    ...(launch.userMcp ?? []).map((server) => [server.name, server.type === 'stdio'
      ? { command: server.command, args: server.args, env: server.env ?? {} }
      : { type: 'http', url: server.url, headers: server.headers ?? {} }] as const)
  ])
  return { BOX_AGENT_HOME: home, ANTUMI_RACCOON_START: JSON.stringify(start), ANTUMI_RACCOON_MCP: JSON.stringify({ mcpServers: servers }) }
}

export const raccoon: AgentAdapter = {
  kind: 'raccoon',
  createDriver: (stageId, options) => new AcpDriver(raccoonDialect, stageId, {
    ...options, preferred: { ...options.preferred, permissionMode: options.preferred?.permissionMode ?? 'ask' }
  }),
  // The launch adds the box-agent-acp it finds.
  command: (launch) => {
    const bridge = raccoonBridgeCommand()
    return { command: bridge.command, args: bridge.args, env: { ...bridge.env, ...raccoonBridgeEnv(launch) } }
  },
  permissionModes: Object.keys(raccoonDialect.modes),
  fallbackMode: 'ask',
  session: { preassignedId: false, folderBound: true, nativeFork: 'none' },
  // It loads its skills and MCP servers as it starts.
  startTimeoutMs: 60_000,
  // box-agent (1.0.8) runs MCP tools without asking, even in its default mode: Antumi asks before its
  // own terminal commands.
  mcpApproval: 'antumi',
  catalog: async () => {
    const { models, fresh } = await raccoonCatalogModels()
    return {
      ...raccoonChatCatalog(models),
      source: fresh ? 'probe' : 'cache',
      complete: fresh,
      ...(fresh ? { observedAt: Date.now() } : {})
    }
  },
  detect: detectRaccoon,
  detectChecksDefaultSignIn: true,
  signedIn: () => raccoonSignedIn(),
  launch: {
    mcp: (server) => server,
    prepare: async () => {
      const executable = await requireRaccoon()
      await prepareRaccoonHome()
      return { args: ['--box-agent', executable] }
    },
    ready: async () => {}
  },
  optionsFromState: true,
  discovery: { commands: ['box-agent-acp'], applications: { darwin: ['商汤小浣熊.app'] } }
}
