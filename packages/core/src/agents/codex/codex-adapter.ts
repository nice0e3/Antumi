import os from 'node:os'
import path from 'node:path'
import { probeChatCatalog } from '../../chat-catalog'
import { parseCodexQuick } from '../../model-metering'
import { codexWarmupArgs } from './codex-warmup'
import type { AgentAdapter } from '../agent-adapter'
import { CODEX_MODES, CodexAppServer } from './codex-app-server'
import { codexAccounts, codexDefaultHome } from './codex-account'
import { codexCommand } from './codex-command'
import { codexExecutable, detectCodex, findCodexCli } from './codex-cli'
import { prepareCodexLockdown } from './codex-lockdown'
import { prepareCodexHistory } from './codex-history'
import { prepareCodexProviderCatalog } from './codex-model-catalog'
import { codexProviderModels } from './codex-provider'
import { codexThreadEnv } from './codex-threads'
import { codexTranscripts } from './codex-transcripts'
import { codexAuthentication, hasCodexCredentials, readCodexUsage, useCodexResetCredit } from './codex-usage'

export const codex: AgentAdapter = {
  warmup: {
    // A desktop-only CLI is not on the daemon's PATH, and its folder moves with every update.
    probe: async () => {
      const env = codexThreadEnv()
      return { command: await codexExecutable(), args: ['mcp', 'list', '--json'], stdin: null, output: 'stdout', ...(env ? { env: { ...env } } : {}) }
    },
    args: codexWarmupArgs
  },
  usageTranscripts: { format: 'codex', home: (home) => home ?? codexDefaultHome() },
  kind: 'codex',
  maintenance: { packageName: '@openai/codex', brew: { name: 'codex', cask: true }, native: { roots: { darwin: ['.local/share/codex', '.codex/packages/standalone'], linux: ['.local/share/codex', '.codex/packages/standalone'], win32: ['AppData/Local/OpenAI/Codex'] }, args: ['update'], latestUrl: 'https://api.github.com/repos/openai/codex/releases/latest', tagPrefix: 'rust-v' } },
  createDriver: (stageId, options) => new CodexAppServer(stageId, options),
  tiersOnEveryModel: true,
  discoversCommands: true,
  command: codexCommand,
  // The CLI the check found, as a launch names it (prepare): a desktop-only one is on no PATH.
  catalog: async (cwd, account) => probeChatCatalog(
    new CodexAppServer('catalog', { cwd, extraDirs: [], resume: null }),
    { ...codexCommand({ providerSessionId: null, resume: false, handoffPath: null, extraProjects: [], ...(account?.env ? { account: { id: account.id, env: account.env } } : {}) }), command: await codexExecutable() },
    cwd, undefined, 'codex'
  ),
  launch: {
    mcp: (server) => server,
    prepare: async (stage, _mcp, launch) => {
      // A locked-down run checks the CLI's version before it starts, so both must be the same file;
      // elsewhere only a desktop CLI, which no daemon PATH holds, has to be named in full.
      const cli = process.platform === 'win32' || launch.lockdown ? await findCodexCli(process.env.PATH ?? '', process.platform) : null
      const prepared: { env?: Record<string, string>; args?: readonly string[] } = launch.lockdown
        ? await prepareCodexLockdown(stage, launch, { command: cli?.path })
        : await prepareCodexHistory(stage, launch)
      const catalog = launch.provider ? await prepareCodexProviderCatalog(stage, launch.provider, { command: cli?.path ?? await codexExecutable() }) : {}
      const withCatalog = catalog.args ? { ...prepared, args: [...(prepared.args ?? []), ...catalog.args] } : prepared
      return cli && (cli.desktop || launch.lockdown) ? { ...withCatalog, command: cli.path } : withCatalog
    },
    ready: async () => {}
  },
  providerModels: codexProviderModels,
  permissionModes: Object.keys(CODEX_MODES),
  // A thread is Codex's own, wherever the conversation's folder moved. A resumed thread keeps its
  // first developer instructions: neither -c developer_instructions, thread/resume's
  // developerInstructions nor a turn's collaborationMode settings replace them (codex-cli 0.173).
  session: { preassignedId: false, folderBound: false, nativeFork: 'any', renewForInstructions: true },
  // Codex asks only before a tool it reads as acting on the outside world, which Antumi's own are
  // not marked as, so Antumi asks in the chat.
  mcpApproval: 'antumi',
  detect: detectCodex,
  signedIn: hasCodexCredentials,
  // The ChatGPT app runs Codex from a CLI inside its bundle, which puts no codex on the PATH.
  discovery: { commands: ['codex'], applications: { darwin: ['ChatGPT.app', 'Codex.app'] } },
  installation: (platform) => ({ agent: 'codex', shell: platform === 'win32' ? 'powershell' : 'bash', command: 'npm install -g @openai/codex' }),
  authentication: codexAuthentication,
  usage: readCodexUsage,
  useResetCredit: useCodexResetCredit,
  accounts: codexAccounts,
  // Its own skills under its home (.system holds the ones it ships), the Agent Skills folder, and an
  // administrator's (capability_locations.rs in Codex).
  globalSkillDirs: (env) => [path.join(codexDefaultHome(env), 'skills'), path.join(os.homedir(), '.agents', 'skills'), '/etc/codex/skills'],
  // Not its rules folder: those say which commands run unasked, not how to write code.
  nativeRuleFiles: (env) => [
    { path: path.join(codexDefaultHome(env), 'AGENTS.md'), kind: 'AGENTS.md' },
    { path: path.join(codexDefaultHome(env), 'AGENTS.override.md'), kind: 'AGENTS.override.md' }
  ],
  transcripts: codexTranscripts(),
  // At low effort, read-only, and not kept in its history. Its progress goes to stdout too, so the
  // answer comes from a file.
  quick: {
    parse: parseCodexQuick,
    command: async (prompt, model, outputFile) => {
      const env = codexThreadEnv()
      return {
        command: await codexExecutable(),
        args: ['exec', '--json', ...(model ? ['-m', model] : []), '-c', 'model_reasoning_effort="low"', '-s', 'read-only', '--skip-git-repo-check', '--ephemeral', '-o', outputFile, '--', '-'],
        stdin: prompt,
        output: 'file',
        ...(env ? { env: { ...env } } : {})
      }
    }
  }
}
