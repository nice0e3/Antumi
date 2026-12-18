import { refreshActiveAgentProxy, buildActiveAgentChildEnv } from '../../agent-proxy'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import semver from 'semver'
import type { AgentCliInstallation, ChatCatalog } from '@antumi/protocol'
import { launchFile } from '@antumi/protocol/node'
import { probeChatCatalog } from '../../chat-catalog'
import { findOnPath, parseVersion } from '../../environment-check'
import { Rejection } from '../../rejection'
import { checkCliVersion } from '../cli-version-check'
import type { AgentDetection } from '../agent-adapter'
import { PI_ENV } from './pi-command'
import { PiRpc } from './pi-rpc'

const execute = promisify(execFile)

// Antumi's extension adds its MCP servers with registerMcpServer, which Pi has from 0.99.
export const PI_MIN_VERSION = '0.99.0'

export function piCompatible(version: string | null, minimum = PI_MIN_VERSION): boolean {
  return version !== null && semver.valid(version) !== null && semver.gte(version, minimum)
}

async function piVersion(command: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  await refreshActiveAgentProxy()
  const launch = launchFile(command, ['--version'], buildActiveAgentChildEnv('pi', { ...PI_ENV, PI_OFFLINE: '1' }, [], env))
  const result = await execute(launch.file, launch.args, { env: launch.env, timeout: 10_000, maxBuffer: 1024 * 1024, windowsHide: true }).catch(() => null)
  return result ? parseVersion(`${result.stdout}\n${result.stderr}`) : null
}

// It signs in to no account of its own: any provider it has a key for will do, which shows only
// once it lists its models.
export async function detectPi(pathEnv: string, platform: NodeJS.Platform): Promise<AgentDetection> {
  const path = await findOnPath('pi', pathEnv, platform)
  if (!path) return { status: 'missing', version: null, path: null, signedIn: null }
  const version = await piVersion(path)
  const compatible = piCompatible(version)
  return {
    status: compatible ? 'ok' : 'unknown', version, path, signedIn: null,
    ...(!compatible ? { problem: version === null ? 'probe-failed' as const : 'incompatible-version' as const } : {})
  }
}

export async function requirePi(options: { env?: NodeJS.ProcessEnv; minVersion?: string } = {}): Promise<string> {
  const command = await findOnPath('pi', process.env.PATH ?? '', process.platform)
  if (!command) throw new Rejection('pi-cli-missing', '未找到 Pi，请安装后重新检测')
  const version = await piVersion(command, options.env)
  const minimum = options.minVersion ?? PI_MIN_VERSION
  checkCliVersion(command, version, piCompatible(version, minimum), new Rejection('pi-upgrade-required', `请升级 Pi，Antumi 需要 ${minimum} 以上版本`), options.env)
  return command
}

// Its models as a session lists them, from a process that keeps no session file.
export async function piCatalog(cwd: string): Promise<ChatCatalog | null> {
  const command = await requirePi()
  return probeChatCatalog(new PiRpc('catalog', { cwd, extraDirs: [], resume: null }, true), { command, args: ['--mode', 'rpc', '--no-session'], env: PI_ENV }, cwd, undefined, 'pi')
}

export function piInstallation(platform: NodeJS.Platform): AgentCliInstallation | null {
  return { agent: 'pi', shell: platform === 'win32' ? 'powershell' : 'bash', command: 'npm install -g @earendil-works/pi-coding-agent' }
}
