import { refreshActiveAgentProxy, buildActiveAgentChildEnv } from '../../agent-proxy'
import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { promisify } from 'node:util'
import type { AgentCliInstallation, ChatCatalog } from '@antumi/protocol'
import { launchFile } from '@antumi/protocol/node'
import { findOnPath, parseVersion } from '../../environment-check'
import { probeChatCatalog } from '../../chat-catalog'
import { Rejection } from '../../rejection'
import { checkCliVersion } from '../cli-version-check'
import type { AgentDetection, AgentLaunch, QuickCommand } from '../agent-adapter'
import { AcpDriver } from '../acp/acp-driver'
import { traeDialect } from './trae-dialect'
import { TRAE_SECRET_STORAGE, traeStorageArgs } from './trae-account'

const execute = promisify(execFile)

// TRAE CLI 2.0, whose ACP server Antumi was verified against at 0.217.0; 1.0 speaks none.
export function traeCompatible(version: string | null): boolean {
  if (!version) return false
  const [major = 0, minor = 0] = version.split('.').map(Number)
  return major > 0 || minor >= 217
}

async function versionOutput(command: string): Promise<string> {
  await refreshActiveAgentProxy()
  const launch = launchFile(command, ['--version'], buildActiveAgentChildEnv('trae'))
  const result = await execute(launch.file, launch.args, { env: launch.env, timeout: 10_000, maxBuffer: 1024 * 1024, windowsHide: true }).catch(() => null)
  return result?.stdout ?? ''
}

function checkEncryptedStorage(output: string, version: string | null): void {
  if (version === '0.221.0' && process.platform === 'win32' && process.arch === 'x64' && /^installation: public\s*$/m.test(output)) {
    throw new Rejection('trae-login-unavailable', 'Windows 版 TRAE CLI 0.221.0 无法读写加密登录。可在 PowerShell 运行 traecli update --version 0.219.0 安装兼容版本后重试。自动更新可能再次升级 CLI。')
  }
}

export async function checkTraeLogin(): Promise<string[]> {
  if (process.platform !== 'win32' || process.arch !== 'x64') return []
  const command = await findOnPath('traecli', process.env.PATH ?? '', process.platform)
  if (!command) return []
  const output = await versionOutput(command)
  const version = parseVersion(output)
  checkEncryptedStorage(output, version)
  return version === '0.219.0' && /^installation: public\s*$/m.test(output) ? [...TRAE_SECRET_STORAGE] : []
}

// `traecli login status` says so and exits 0 once signed in, and exits non-zero while not.
async function traeSignedIn(command: string, output: string, version: string | null): Promise<boolean | null> {
  const storage = await traeStorageArgs()
  if (storage.length) checkEncryptedStorage(output, version)
  const launch = launchFile(command, [...storage, 'login', 'status'], buildActiveAgentChildEnv('trae'))
  const run = await execute(launch.file, launch.args, { env: launch.env, timeout: 10_000, maxBuffer: 1024 * 1024, windowsHide: true }).then(() => true, (error: unknown) => {
    const code = (error as { code?: unknown } | null)?.code
    return typeof code === 'number' ? false : null
  })
  return run
}

export async function detectTrae(pathEnv: string, platform: NodeJS.Platform): Promise<AgentDetection> {
  const path = await findOnPath('traecli', pathEnv, platform)
  if (!path) return { status: 'missing', version: null, path: null, signedIn: null }
  const output = await versionOutput(path)
  const version = parseVersion(output)
  const compatible = traeCompatible(version)
  return {
    status: compatible ? 'ok' : 'unknown', version, path, signedIn: compatible ? await traeSignedIn(path, output, version).catch(() => null) : null,
    ...(!compatible ? { problem: version === null ? 'probe-failed' as const : 'incompatible-version' as const } : {})
  }
}

export async function requireTrae(home?: string) {
  const command = await findOnPath('traecli', process.env.PATH ?? '', process.platform)
  if (!command) throw new Rejection('trae-cli-missing', '未找到 TRAE CLI，请安装后重新检测')
  const output = await versionOutput(command)
  const version = parseVersion(output)
  checkCliVersion(command, version, traeCompatible(version), new Rejection('trae-upgrade-required', '请升级到 TRAE CLI 2.0（0.217.0 以上）'))
  const leadingArgs = await traeStorageArgs(home)
  if (leadingArgs.length) checkEncryptedStorage(output, version)
  return { command, leadingArgs }
}

export const TRAE_ACP_ARGS: readonly string[] = ['acp', 'serve']

// Its memories off (AgentLaunch.nativeMemory), over its traecli.toml, as Codex's are: the switches
// share Codex's names. 0.217.0 puts its memory summary in the request it sends the model unless
// use_memories is off; generate_memories keeps it from writing a run of this one down.
const NO_TRAE_MEMORIES: readonly string[] = ['-c', 'features.memories=false', '-c', 'memories.generate_memories=false', '-c', 'memories.use_memories=false']

// A project it has not been told to trust (its own prompt, which ACP never shows) runs every
// command read-only, so even Workspace Edit could write nothing. The folder it starts in is trusted
// for this process alone, given as a table on its command line: set this way, TRAE writes no trust
// of its own into the user's traecli.toml, which setting sandbox_mode for an untrusted folder does.
// It matches the folder's real path, not a symlink's. Extra projects need none: it reaches them as
// added folders. The session's mode still decides what asks first.
export function traeTrustArgs(cwd: string | undefined): string[] {
  if (!cwd) return []
  const folder = canonicalFolder(cwd)
  return ['-c', `projects={${JSON.stringify(folder)}={trust_level="trusted"}}`]
}

function canonicalFolder(folder: string): string {
  try {
    return realpathSync(folder)
  } catch {
    return folder
  }
}

export function traeAcpArgs(launch: Pick<AgentLaunch, 'nativeMemory' | 'cwd'>): string[] {
  return [...(launch.nativeMemory === 'off' ? NO_TRAE_MEMORIES : []), ...traeTrustArgs(launch.cwd), ...TRAE_ACP_ARGS]
}

// A one-off request: read-only, kept nowhere, its own memories off, low effort; the prompt on stdin
// and the last message in a file, as Codex's exec, whose flags it takes.
export async function traeQuickCommand(prompt: string, model: string | null, outputFile: string, accountEnv?: Record<string, string> | null): Promise<QuickCommand> {
  const storage = await traeStorageArgs(accountEnv?.TRAE_HOME)
  return {
    command: 'traecli',
    args: [...storage, 'exec', '--json', ...(model ? ['-m', model] : []), ...NO_TRAE_MEMORIES, '-c', 'model_reasoning_effort="low"', '-s', 'read-only', '--skip-git-repo-check', '--ephemeral', '-o', outputFile, '--', '-'],
    stdin: prompt,
    output: 'file'
  }
}

// Session creation lists its models without sending anything to the model.
export async function traeCatalog(cwd: string, account?: { env?: Record<string, string> }): Promise<ChatCatalog | null> {
  const { command, leadingArgs } = await requireTrae(account?.env?.TRAE_HOME)
  return probeChatCatalog(new AcpDriver(traeDialect, 'catalog', { cwd, extraDirs: [], resume: null }), { command, args: [...leadingArgs, ...traeTrustArgs(cwd), ...TRAE_ACP_ARGS], env: account?.env }, cwd, undefined, 'trae')
}

// Its official installer: into ~/.local/bin on macOS and Linux, asking before it adds that to the
// shell's PATH; into %LOCALAPPDATA%/Programs/TraeCLI/bin on Windows, by its own PowerShell script
// (it publishes Windows builds, x86_64 and arm64). Both leave automatic updates on, which
// `traecli update` and Antumi's own update need.
export function traeInstallation(platform: NodeJS.Platform): AgentCliInstallation {
  if (platform === 'win32') return { agent: 'trae', shell: 'powershell', command: 'irm https://trae.cn/trae-cli/install_v2.ps1 | iex' }
  return { agent: 'trae', shell: 'bash', command: 'sh -c "$(curl -fsSL https://trae.cn/trae-cli/install_v2.sh)"' }
}
