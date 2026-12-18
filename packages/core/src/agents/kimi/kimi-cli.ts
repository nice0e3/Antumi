import path from 'node:path'
import { copyHistorySettings, prepareIsolatedHistoryHome, shareHistoryDirectory } from '../isolated-history'
import { kimiHome } from './kimi-transcripts'
import { refreshActiveAgentProxy, buildActiveAgentChildEnv } from '../../agent-proxy'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { AgentCliInstallation, ChatCatalog } from '@antumi/protocol'
import { launchFile } from '@antumi/protocol/node'
import { findOnPath, parseVersion } from '../../environment-check'
import { probeChatCatalog } from '../../chat-catalog'
import { Rejection } from '../../rejection'
import { checkCliVersion } from '../cli-version-check'
import type { AgentDetection } from '../agent-adapter'
import { AcpDriver } from '../acp/acp-driver'
import { kimiDialect } from './kimi-dialect'

const execute = promisify(execFile)

// The Node.js ACP implementation, verified against the official 2.3.2 runtime.
export function kimiCompatible(version: string | null): boolean {
  if (!version) return false
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number)
  return major > 2 || (major === 2 && (minor > 3 || (minor === 3 && patch >= 2)))
}

async function kimiVersion(command: string): Promise<string | null> {
  await refreshActiveAgentProxy()
  const launch = launchFile(command, ['--version'], buildActiveAgentChildEnv('kimi'))
  const result = await execute(launch.file, launch.args, { env: launch.env, timeout: 10_000, maxBuffer: 1024 * 1024, windowsHide: true }).catch(() => null)
  return parseVersion(result?.stdout ?? '')
}

export async function detectKimi(pathEnv: string, platform: NodeJS.Platform): Promise<AgentDetection> {
  const path = await findOnPath('kimi', pathEnv, platform)
  if (!path) return { status: 'missing', version: null, path: null, signedIn: null }
  const version = await kimiVersion(path)
  return {
    status: kimiCompatible(version) ? 'ok' : 'unknown', version, path, signedIn: null,
    ...(!kimiCompatible(version) ? { problem: version === null ? 'probe-failed' as const : 'incompatible-version' as const } : {})
  }
}

export async function requireKimi(): Promise<string> {
  const command = await findOnPath('kimi', process.env.PATH ?? '', process.platform)
  if (!command) throw new Rejection('kimi-cli-missing', '未找到 Kimi Code，请安装后重新检测')
  const version = await kimiVersion(command)
  checkCliVersion(command, version, kimiCompatible(version), new Rejection('kimi-upgrade-required', '请升级到 Node.js 版 Kimi Code CLI 2.3.2 以上版本'))
  return command
}

export async function prepareKimiHistory(sessionsRoot: string): Promise<Record<string, string>> {
  const home = await prepareIsolatedHistoryHome(sessionsRoot, 'kimi')
  const source = kimiHome()
  await copyHistorySettings(source, home, ['config.toml', 'mcp.json', 'AGENTS.md'])
  // Share the directory so atomic OAuth refreshes stay visible on both sides.
  await shareHistoryDirectory(path.join(source, 'credentials'), path.join(home, 'credentials'))
  return { KIMI_CODE_HOME: home }
}

// Session creation lists configured models without sending anything to the model or signing in.
export async function kimiCatalog(cwd: string, _account?: unknown, isolatedHistory = false): Promise<ChatCatalog | null> {
  const env = isolatedHistory ? await prepareKimiHistory(cwd) : undefined
  return probeChatCatalog(new AcpDriver(kimiDialect, 'catalog', { cwd, extraDirs: [], resume: null }), { command: await requireKimi(), args: ['acp'], env }, cwd, undefined, 'kimi')
}

export function kimiInstallation(platform: NodeJS.Platform): AgentCliInstallation {
  return { agent: 'kimi', shell: platform === 'win32' ? 'powershell' : 'bash', command: 'npm install -g @moonshot-ai/kimi-code@latest' }
}
