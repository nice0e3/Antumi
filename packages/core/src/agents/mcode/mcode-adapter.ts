import os from 'node:os'
import path from 'node:path'
import type { AgentAdapter } from '../agent-adapter'
import type { AcpDialect } from '../acp/acp-dialect'
import { copyHistorySettings, prepareIsolatedHistoryHome, shareHistoryDirectory } from '../isolated-history'
import { probeChatCatalog } from '../../chat-catalog'
import { AcpDriver } from '../acp/acp-driver'

const dialect: AcpDialect = {
  name: 'MiniMax Code',
  idPrefix: 'mcode',
  permissionConfigId: 'permissionMode',
  modes: { ask: 'default', auto: 'auto', bypass: 'bypassPermissions' },
  preferResume: true,
  formQuestions: true,
  startNote: ({ extraDirs }) => extraDirs.length ? `此会话还包含以下项目，请按绝对路径访问：\n${extraDirs.join('\n')}` : null
}

async function prepareMiniMaxHistory(sessionsRoot: string): Promise<Record<string, string>> {
  const home = await prepareIsolatedHistoryHome(sessionsRoot, 'mcode')
  const source = process.env.MINIMAX_DATA_DIR?.trim() || process.env.MAVIS_DATA_DIR?.trim() || path.join(os.homedir(), '.minimax')
  await copyHistorySettings(source, home, ['config.yaml', 'AGENTS.md'])
  await shareHistoryDirectory(path.join(source, 'auth'), path.join(home, 'auth'))
  return { MINIMAX_DATA_DIR: home }
}

export const mcode: AgentAdapter = {
  kind: 'mcode',
  nativeRuleFiles: () => [
    { path: path.join(os.homedir(), '.mcode', 'AGENTS.md'), kind: 'AGENTS.md' },
    { path: path.join(os.homedir(), '.mcode', 'rules'), kind: 'rules' }
  ],
  createDriver: (stageId, options) => new AcpDriver(dialect, stageId, {
    ...options, preferred: { ...options.preferred, permissionMode: options.preferred?.permissionMode ?? 'ask' }
  }),
  command: () => ({ command: 'mcode', args: ['acp'] }),
  catalog: async (cwd, _account, isolatedHistory) => {
    const env = isolatedHistory ? await prepareMiniMaxHistory(cwd) : undefined
    return probeChatCatalog(new AcpDriver(dialect, 'catalog', { cwd, extraDirs: [], resume: null }), { command: 'mcode', args: ['acp'], env }, cwd, undefined, 'mcode')
  },
  permissionModes: Object.keys(dialect.modes),
  fallbackMode: 'ask',
  session: { preassignedId: false, folderBound: true, nativeFork: 'none' },
  mcpApproval: 'antumi',
  optionsFromState: true,
  maintenance: { packageName: '@minimax-ai/code' },
  installation: (platform) => ({ agent: 'mcode', shell: platform === 'win32' ? 'powershell' : 'bash', command: 'npm install -g @minimax-ai/code' }),
  installWithoutApplication: true,
  launch: {
    mcp: (server) => server,
    prepare: async (stage, _mcp, launch) => launch.isolatedHistory ? { env: await prepareMiniMaxHistory(stage.sessionsRoot) } : {},
    ready: async () => {}
  },
  discovery: { commands: ['mcode'], applications: {} }
}
