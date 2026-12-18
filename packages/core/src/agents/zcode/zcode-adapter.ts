import os from 'node:os'
import path from 'node:path'
import type { AgentAdapter } from '../agent-adapter'
import { ZCodeAppServer } from './zcode-app-server'
import { detectZCode, findZCode, zcodeCatalog, zcodeInstallation, zcodeProviderCatalog, zcodeSignedIn } from './zcode-cli'
import { zcodeCommand } from './zcode-command'
import { ZCODE_MODES } from './zcode-modes'
import { zcodeTranscripts } from './zcode-transcripts'
import { readZCodeUsage } from './zcode-usage'
import { zcodeProviderLaunch, zcodeProviderModels } from './zcode-provider'

export const zcode: AgentAdapter = {
  kind: 'zcode',
  // Its own, winning a name, then the Agent Skills folder (adapters/src/skills/roots.ts in ZCode).
  globalSkillDirs: () => [path.join(os.homedir(), '.zcode', 'skills'), path.join(os.homedir(), '.agents', 'skills')],
  nativeRuleFiles: () => [
    { path: path.join(os.homedir(), '.zcode', 'AGENTS.md'), kind: 'AGENTS.md' },
    { path: path.join(os.homedir(), '.zcode', 'CLAUDE.md'), kind: 'CLAUDE.md' },
    { path: path.join(os.homedir(), '.zcode', 'rules'), kind: 'rules' }
  ],
  maintenance: { packageName: 'zcode-app-cli' },
  createDriver: (stageId, options) => new ZCodeAppServer(stageId, options),
  command: zcodeCommand,
  permissionModes: Object.keys(ZCODE_MODES),
  // Antumi names the mode of every session it makes or resumes, so a stage always runs in one of these.
  fallbackMode: 'ask',
  // A session belongs to its workspace folder. Its fork (forkAssistant) is its desktop's, at a row
  // Antumi has no name for: a fork starts from a handoff.
  // editUserQuery: only the latest message, its turn's files put back with workspaceMode rewind.
  session: { preassignedId: false, folderBound: true, nativeFork: 'none', rewind: { messages: 'latest', files: true } },
  // A first start migrates its session database and starts its own plugins' MCP servers.
  startTimeoutMs: 60_000,
  // It asks before any MCP tool runs, Antumi's among them; the driver lets the read-only ones through.
  mcpApproval: 'agent',
  catalog: zcodeCatalog,
  // The desktop app puts no zcode on PATH; its own runtime is found inside it.
  detect: detectZCode,
  transcripts: zcodeTranscripts(),
  signedIn: (home) => zcodeSignedIn(home),
  // The GLM Coding Plan's quota, where ZCode runs on a plan key.
  usage: (home) => readZCodeUsage(home),
  installation: zcodeInstallation,
  discovery: { commands: ['zcode'], applications: { darwin: ['ZCode.app'] } },
  providerModels: zcodeProviderModels,
  // On a provider it runs each model at its own levels for it, not the provider's efforts.
  providerCatalog: zcodeProviderCatalog,
  // Run by whatever findZCode found and, on a model provider, with its own data folder holding that
  // provider's file (zcode-provider.ts).
  launch: {
    mcp: (server) => server,
    prepare: async (stage, _mcp, launch) => {
      // Found nowhere, the plain zcode is left to fail to start as it always did.
      const runtime = await findZCode(process.env.PATH ?? '', process.platform)
      const provider = launch.provider ? await zcodeProviderLaunch(stage, launch.provider) : null
      return { ...(runtime ? { command: runtime.command, leadingArgs: runtime.leadingArgs } : {}), env: { ...runtime?.env, ...provider?.env } }
    },
    ready: async () => {}
  }
}
