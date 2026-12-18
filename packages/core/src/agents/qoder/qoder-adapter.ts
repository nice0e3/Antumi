import path from 'node:path'
import { RESERVED_MCP_SERVER_NAME } from '@antumi/protocol'
import { launchDir, privateDir, writePrivateFile } from '../../stage-launch'
import type { AgentAdapter, AgentLaunch, AgentStage } from '../agent-adapter'
import { AcpDriver } from '../acp/acp-driver'
import { createQoderAccounts } from './qoder-account'
import { detectQoderCli, qoderCatalog, qoderDefaultHome, qoderInstallation, qoderSignedIn, requireQoderCli } from './qoder-cli'
import { createQoderDialect } from './qoder-dialect'
import { QODER_VARIANTS, type QoderVariant } from './qoder-variant'
import { prepareQoderHistory } from './qoder-history'

// Its auto memory off (AgentLaunch.nativeMemory). Over ACP it runs as interactive, where its memory
// follows these two settings, else a remote switch; --settings takes a file and outranks the
// user's own (1.1.106). The file lives in the stage's private folder, gone with the process.
const NO_AUTO_MEMORY = JSON.stringify({ autoMemoryEnabled: false, autoMemoryUserScopeEnabled: false })

export async function qoderMemoryArgs(stage: AgentStage, launch: Pick<AgentLaunch, 'nativeMemory'>): Promise<string[]> {
  if (launch.nativeMemory !== 'off') return []
  const dir = launchDir(stage)
  await privateDir(dir)
  const file = path.join(dir, 'qoder-settings.json')
  await writePrivateFile(file, NO_AUTO_MEMORY)
  return ['--settings', file]
}

export function createQoderAdapter(variant: QoderVariant): AgentAdapter {
  const dialect = createQoderDialect(variant)
  const nativeRoot = `${variant.defaultHomeDirName}/bin/${variant.binaryName}`
  return {
    kind: variant.kind,
    globalSkillDirs: (env) => [path.join(qoderDefaultHome(variant, env), 'skills')],
    nativeRuleFiles: (env) => {
      const home = qoderDefaultHome(variant, env)
      return [
        { path: path.join(home, 'AGENTS.md'), kind: 'AGENTS.md' },
        { path: path.join(home, 'QODER.md'), kind: 'QODER.md' },
        { path: path.join(home, 'rules'), kind: 'rules' }
      ]
    },
    maintenance: {
      packageName: variant.packageName,
      native: {
        roots: { darwin: [nativeRoot], linux: [nativeRoot], win32: [nativeRoot] },
        args: ['update']
      }
    },
    createDriver: (stageId, options) => {
      const servers = [
        ...(options.mcp ? [RESERVED_MCP_SERVER_NAME] : []),
        ...(options.userMcp ?? []).map((server) => server.name)
      ]
      return new AcpDriver(servers.length ? createQoderDialect(variant, servers) : dialect, stageId, options)
    },
    // Extra projects go in session/new via additionalDirectories; skills use --plugin-dir.
    command: (launch) => ({
      command: variant.cli,
      args: ['--acp', ...(launch.skills ? ['--plugin-dir', launch.skills.dir] : [])],
      ...(launch.account ? { env: launch.account.env } : {})
    }),
    permissionModes: Object.keys(dialect.modes),
    fallbackMode: 'ask',
    // Native session/resume is verified; native fork keeps handoff isolation until MCP scope on fork is verified.
    session: { preassignedId: false, folderBound: true, nativeFork: 'none' },
    startTimeoutMs: 60_000,
    // Auto and Bypass approve MCP calls themselves; Antumi keeps its terminal approval policy.
    mcpApproval: 'antumi',
    catalog: (cwd, account, isolatedHistory) => qoderCatalog(variant, cwd, account, isolatedHistory),
    detect: (pathEnv, platform) => detectQoderCli(variant, pathEnv, platform),
    detectChecksDefaultSignIn: true,
    signedIn: (home) => qoderSignedIn(variant, home),
    accounts: createQoderAccounts(variant),
    installation: (platform) => qoderInstallation(variant, platform),
    installWithoutApplication: true,
    launch: {
      mcp: (server) => server,
      prepare: async (stage, _mcp, launch) => ({
        command: await requireQoderCli(variant),
        args: await qoderMemoryArgs(stage, launch),
        ...(launch.isolatedHistory ? { env: await prepareQoderHistory(variant, stage.sessionsRoot, launch.account) } : {})
      }),
      ready: async () => {}
    },
    turns: { serialized: true, stopAfterCancel: { cancelGraceMs: 3000, termGraceMs: 2000 }, retryByRestart: true, denialAsMessage: true },
    optionsFromState: true,
    discovery: { commands: [variant.binaryName], applications: {} }
  }
}

export const qoder = createQoderAdapter(QODER_VARIANTS.qoder)
export const qodercn = createQoderAdapter(QODER_VARIANTS.qodercn)
