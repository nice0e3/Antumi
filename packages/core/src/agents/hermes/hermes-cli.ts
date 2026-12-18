import os from 'node:os'
import path from 'node:path'
import { copyHistorySettings, prepareIsolatedHistoryHome } from '../isolated-history'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { ChatCatalog } from '@antumi/protocol'
import { launchFile } from '@antumi/protocol/node'
import { buildActiveAgentChildEnv, refreshActiveAgentProxy } from '../../agent-proxy'
import { findOnPath, parseVersion } from '../../environment-check'
import { probeChatCatalog } from '../../chat-catalog'
import { Rejection } from '../../rejection'
import { checkCliVersion } from '../cli-version-check'
import type { AgentDetection } from '../agent-adapter'
import { AcpDriver } from '../acp/acp-driver'
import { hermesDialect } from './hermes-dialect'

const execute = promisify(execFile)

// `hermes acp` as Antumi speaks it: 0.23 on, tested with 0.23.5.
export function hermesCompatible(version: string | null): boolean {
  if (!version) return false
  const [major = 0, minor = 0] = version.split('.').map(Number)
  return major > 0 || (major === 0 && minor >= 23)
}

async function hermesVersion(command: string): Promise<string | null> {
  await refreshActiveAgentProxy()
  const launch = launchFile(command, ['--version'], buildActiveAgentChildEnv('hermes'))
  const result = await execute(launch.file, launch.args, { env: launch.env, timeout: 15_000, maxBuffer: 1024 * 1024, windowsHide: true }).catch(() => null)
  return parseVersion(result?.stdout ?? '')
}

export async function detectHermes(pathEnv: string, platform: NodeJS.Platform): Promise<AgentDetection> {
  const path = await findOnPath('hermes', pathEnv, platform)
  if (!path) return { status: 'missing', version: null, path: null, signedIn: null }
  const version = await hermesVersion(path)
  return {
    status: hermesCompatible(version) ? 'ok' : 'unknown', version, path, signedIn: null,
    ...(!hermesCompatible(version) ? { problem: version === null ? 'probe-failed' as const : 'incompatible-version' as const } : {})
  }
}

export async function requireHermes(): Promise<string> {
  const command = await findOnPath('hermes', process.env.PATH ?? '', process.platform)
  if (!command) throw new Rejection('hermes-cli-missing', '未找到 Hermes Agent，请安装后重新检测')
  const version = await hermesVersion(command)
  checkCliVersion(command, version, hermesCompatible(version), new Rejection('hermes-upgrade-required', '请升级到 0.23 以上版本的 Hermes Agent（自带 hermes acp）'))
  return command
}

export function hermesHome(env = process.env, home = os.homedir()): string {
  return env.HERMES_HOME || (process.platform === 'win32'
    ? path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'hermes')
    : path.join(home, '.hermes'))
}

export async function prepareHermesHistory(sessionsRoot: string): Promise<Record<string, string>> {
  const home = await prepareIsolatedHistoryHome(sessionsRoot, 'hermes')
  await copyHistorySettings(hermesHome(), home, ['.env', 'config.yaml', 'SOUL.md', 'AGENTS.md'])
  return { HERMES_HOME: home }
}

// Session creation lists configured models and modes without sending anything to the model.
export async function hermesCatalog(cwd: string, _account?: unknown, isolatedHistory = false): Promise<ChatCatalog | null> {
  const command = await requireHermes()
  const env = isolatedHistory ? await prepareHermesHistory(cwd) : undefined
  return probeChatCatalog(new AcpDriver(hermesDialect, 'catalog', { cwd, extraDirs: [], resume: null }), { command, args: ['acp'], env }, cwd, undefined, 'hermes')
}
