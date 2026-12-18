import path from 'node:path'
import type { AgentAdapter } from '../agent-adapter'
import { AcpDriver } from '../acp/acp-driver'
import { codebuddyDialect } from './codebuddy-dialect'
import { codebuddyCatalog, codebuddyInstallation, detectCodebuddy, requireCodebuddy } from './codebuddy-cli'
import { codebuddyHome, codebuddyTranscripts } from './codebuddy-transcripts'
import { codebuddyAccounts, codebuddySignedIn } from './codebuddy-account'
import { prepareCodebuddyHistory } from './codebuddy-history'

// Its auto memory off (AgentLaunch.nativeMemory), as WorkBuddy's, which runs this command: the
// variable it reads before its settings, so the user's memory folder is neither put in the prompt
// nor written from a run as an agent; the second keeps its background extraction off (2.189.0).
const NO_AUTO_MEMORY: Readonly<Record<string, string>> = { CODEBUDDY_DISABLE_AUTO_MEMORY: '1', CODEBUDDY_MEMORY_EXTRACTION_DISABLED: '1' }
const withEnv = (env: Record<string, string>) => Object.keys(env).length ? { env } : {}

export const codebuddy: AgentAdapter = {
  kind: 'codebuddy',
  // Its user skills live in its config folder, which CODEBUDDY_CONFIG_DIR moves.
  globalSkillDirs: (env) => [path.join(codebuddyHome(env), 'skills')],
  nativeRuleFiles: (env) => [
    { path: path.join(codebuddyHome(env), 'CODEBUDDY.md'), kind: 'CODEBUDDY.md' },
    { path: path.join(codebuddyHome(env), 'rules'), kind: 'rules' }
  ],
  transcripts: codebuddyTranscripts(),
  maintenance: { packageName: '@tencent-ai/codebuddy-code' },
  createDriver: (stageId, options) => new AcpDriver(codebuddyDialect, stageId, options),
  // Its ACP takes no additional directories in session/new, so the other folders go on its command line.
  command: (launch) => ({
    command: 'codebuddy',
    args: [
      '--acp',
      ...[...new Set([...launch.extraProjects, ...(launch.references ?? []), ...(launch.knowledgeBase ? [launch.knowledgeBase.path] : [])])].flatMap((dir) => ['--add-dir', dir]),
      // Antumi's skills bundle, laid out as a Claude Code plugin, which the CLI loads from a folder.
      ...(launch.skills ? ['--plugin-dir', launch.skills.dir] : [])
    ],
    ...withEnv({ ...launch.account?.env, ...(launch.nativeMemory === 'off' ? NO_AUTO_MEMORY : {}) })
  }),
  permissionModes: Object.keys(codebuddyDialect.modes),
  fallbackMode: 'ask',
  // It offers no fork over ACP.
  // Its files come back only from its desktop sandbox's backups, which the CLI does not keep.
  session: { preassignedId: false, folderBound: true, nativeFork: 'none', rewind: { messages: 'any', files: false } },
  startTimeoutMs: 60_000,
  // Auto and Bypass approve MCP calls themselves; Antumi keeps its terminal approval policy.
  mcpApproval: 'antumi',
  catalog: codebuddyCatalog,
  detect: detectCodebuddy,
  detectChecksDefaultSignIn: true,
  // Only the user's own account signs in in a terminal: the others are API keys, which core reads.
  signedIn: async (home) => home === undefined ? codebuddySignedIn() : null,
  accounts: codebuddyAccounts,
  installation: codebuddyInstallation,
  installWithoutApplication: true,
  launch: {
    mcp: (server) => server,
    prepare: async (stage, _mcp, launch) => {
      const command = await requireCodebuddy()
      if (!launch.isolatedHistory) return { command }
      const source = launch.account?.env.CODEBUDDY_CONFIG_DIR ?? codebuddyHome()
      return { command, env: await prepareCodebuddyHistory(stage.sessionsRoot, 'codebuddy', source, launch.account?.id ?? 'default') }
    },
    ready: async () => {}
  },
  turns: { serialized: true, stopAfterCancel: { cancelGraceMs: 3000, termGraceMs: 2000 }, retryByRestart: true, denialAsMessage: true },
  optionsFromState: true,
  discovery: { commands: ['codebuddy', 'cbc'], applications: {} }
}
