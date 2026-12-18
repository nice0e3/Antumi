import os from 'node:os'
import path from 'node:path'
import { RESERVED_MCP_SERVER_NAME } from '@antumi/protocol'
import type { AgentAdapter } from '../agent-adapter'
import { AcpDriver } from '../acp/acp-driver'
import { detectKiroCli, kiroCatalog, kiroHome, kiroInstallation, kiroSignedIn, prepareKiroHistory, requireKiroCli } from './kiro-cli'
import { createKiroDialect, kiroDialect } from './kiro-dialect'
import { kiroTranscripts } from './kiro-transcripts'

export const kiro: AgentAdapter = {
  kind: 'kiro',
  globalSkillDirs: (env) => [
    path.join(kiroHome(env), 'skills'),
    path.join(os.homedir(), '.agents', 'skills')
  ],
  nativeRuleFiles: (env) => [{ path: path.join(kiroHome(env), 'steering'), kind: 'steering' }],
  maintenance: {
    brew: { name: 'kiro-cli', cask: true },
    native: {
      roots: {
        darwin: ['.local/bin'],
        linux: ['.local/bin'],
        win32: ['AppData/Local/Kiro-Cli', '.local/bin']
      },
      args: ['update']
    }
  },
  // Kiro V3 opens new sessions with autopilot=on by default. Always pass a default permissionMode
  // of 'ask' so Antumi switches autopilot to 'off' (Supervised) unless the user chose acceptEdits.
  createDriver: (stageId, options) => {
    const servers = [
      ...(options.mcp ? [RESERVED_MCP_SERVER_NAME] : []),
      ...(options.userMcp ?? []).map((server) => server.name)
    ]
    return new AcpDriver(
      servers.length ? createKiroDialect(servers) : kiroDialect,
      stageId,
      { ...options, preferred: { ...options.preferred, permissionMode: options.preferred?.permissionMode ?? 'ask' } }
    )
  },
  command: () => ({ command: 'kiro-cli', args: ['acp', '--agent-engine=v3'] }),
  permissionModes: Object.keys(kiroDialect.modes),
  fallbackMode: 'ask',
  // Native session/load is verified with strict requireExisting; native fork keeps handoff
  // isolation until MCP scope on fork is verified.
  session: { preassignedId: false, folderBound: true, nativeFork: 'none' },
  startTimeoutMs: 60_000,
  mcpApproval: 'antumi',
  transcripts: kiroTranscripts(),
  catalog: kiroCatalog,
  detect: (pathEnv, platform) => detectKiroCli(pathEnv, platform),
  detectChecksDefaultSignIn: true,
  signedIn: () => kiroSignedIn(),
  installation: (platform) => kiroInstallation(platform),
  installWithoutApplication: true,
  launch: {
    mcp: (server) => server,
    prepare: async (stage, _mcp, launch) => {
      const command = await requireKiroCli()
      return { command, ...(launch.isolatedHistory ? { env: { KIRO_HOME: await prepareKiroHistory(stage.sessionsRoot) } } : {}) }
    },
    ready: async () => {}
  },
  turns: { serialized: true, stopAfterCancel: { cancelGraceMs: 3000, termGraceMs: 2000 }, retryByRestart: true, denialAsMessage: true },
  optionsFromState: true,
  discovery: { commands: ['kiro-cli'], applications: { darwin: ['Kiro.app'] } }
}
