import { refreshActiveAgentProxy, buildActiveAgentChildEnv } from '../../agent-proxy'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import semver from 'semver'
import type { AgentCliInstallation, ChatCatalog } from '@antumi/protocol'
import { launchFile } from '@antumi/protocol/node'
import { probeChatCatalog } from '../../chat-catalog'
import { findOnPath, parseVersion } from '../../environment-check'
import { Rejection } from '../../rejection'
import { checkCliVersion } from '../cli-version-check'
import type { AgentDetection } from '../agent-adapter'
import { AcpDriver } from '../acp/acp-driver'
import { OMP_ENV } from './omp-command'
import { ompDialect } from './omp-dialect'
import { ompAgentDir } from './omp-mcp'

const OMP_CATALOG_CONFIG_FILES = ['config.yml', 'config.yaml', 'models.yml', 'models.yaml', 'models.json'] as const

// User-level model config files omp reads for its native catalogs; stat-only so cached catalogs
// notice local edits without parsing omp's files. Credential stores such as agent.db are left out:
// omp rewrites them on every probe, which would keep the cache stale. A later `/login` is picked
// up by the menu's manual refresh.
export function ompCatalogConfigFiles(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): readonly string[] {
  const dir = ompAgentDir(env, home)
  return dir ? OMP_CATALOG_CONFIG_FILES.map((name) => path.join(dir, name)) : []
}

const execute = promisify(execFile)

// The release from which a server that fails to connect no longer fails session/new (Orca's
// omp-mcp-servers.ts): Antumi sends the user's own servers, any of which may be down. It also has
// ACP (17.0.5) and loads a --plugin-dir's skills (18.1.9).
export const OMP_MIN_VERSION = '18.12.6'

export function ompCompatible(version: string | null): boolean {
  return version !== null && semver.valid(version) !== null && semver.gte(version, OMP_MIN_VERSION)
}

// It prints omp/<version>.
async function ompVersion(command: string): Promise<string | null> {
  await refreshActiveAgentProxy()
  const launch = launchFile(command, ['--version'], buildActiveAgentChildEnv('omp', OMP_ENV))
  const result = await execute(launch.file, launch.args, { env: launch.env, timeout: 10_000, maxBuffer: 1024 * 1024, windowsHide: true }).catch(() => null)
  return result ? parseVersion(`${result.stdout}\n${result.stderr}`) : null
}

// It signs in to no account of its own: any provider it has a key for will do, which shows only
// once it lists its models.
export async function detectOmp(pathEnv: string, platform: NodeJS.Platform): Promise<AgentDetection> {
  const found = await findOnPath('omp', pathEnv, platform)
  if (!found) return { status: 'missing', version: null, path: null, signedIn: null }
  const version = await ompVersion(found)
  const compatible = ompCompatible(version)
  return {
    status: compatible ? 'ok' : 'unknown', version, path: found, signedIn: null,
    ...(!compatible ? { problem: version === null ? 'probe-failed' as const : 'incompatible-version' as const } : {})
  }
}

export async function requireOmp(): Promise<string> {
  const command = await findOnPath('omp', process.env.PATH ?? '', process.platform)
  if (!command) throw new Rejection('omp-cli-missing', '未找到 omp，请安装后重新检测')
  const version = await ompVersion(command)
  checkCliVersion(command, version, ompCompatible(version), new Rejection('omp-upgrade-required', `请升级 omp，Antumi 需要 ${OMP_MIN_VERSION} 以上版本`))
  return command
}

// Its models as a session lists them. omp keeps every session it opens and cannot delete one, so
// the probe's goes in a folder of its own, removed after.
export async function ompCatalog(cwd: string): Promise<ChatCatalog | null> {
  const command = await requireOmp()
  const sessions = await mkdtemp(path.join(os.tmpdir(), 'antumi-omp-catalog-'))
  try {
    return await probeChatCatalog(new AcpDriver(ompDialect, 'catalog', { cwd, extraDirs: [], resume: null }, true), { command, args: ['acp', '--session-dir', sessions], env: OMP_ENV }, cwd, undefined, 'omp')
  } finally {
    await rm(sessions, { recursive: true, force: true })
  }
}

// Its own installers (omp.sh).
export function ompInstallation(platform: NodeJS.Platform): AgentCliInstallation {
  return platform === 'win32'
    ? { agent: 'omp', shell: 'powershell', command: 'irm https://omp.sh/install.ps1 | iex' }
    : { agent: 'omp', shell: 'bash', command: 'curl -fsSL https://omp.sh/install | sh' }
}
