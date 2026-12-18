import { execFile } from 'node:child_process'
import { access, constants, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import semver from 'semver'
import { z } from 'zod'
import type { AgentCliInstallation, ChatCatalog } from '@antumi/protocol'
import { launchFile, nodeLaunchHost } from '@antumi/protocol/node'
import { buildActiveAgentChildEnv, refreshActiveAgentProxy } from '../../agent-proxy'
import { probeChatCatalog } from '../../chat-catalog'
import { Rejection } from '../../rejection'
import type { AgentDetection } from '../agent-adapter'
import { AcpDriver } from '../acp/acp-driver'
import { privateDir } from '../../stage-launch'
import { prepareIsolatedHistoryHome, seedHistorySetting } from '../isolated-history'
import { kiroDialect } from './kiro-dialect'

const execute = promisify(execFile)
const PROBE_TIMEOUT_MS = 10_000
const WINDOWS_EXTENSIONS = ['.exe', '.cmd', '.bat']
export const KIRO_MIN_VERSION = '3.0.0'

const SIGNED_OUT = /not logged in|no active session|unauthenticated|run [`'"]?kiro-cli login|login required|not signed in/i

const WhoamiJson = z.looseObject({
  accountType: z.string().nullish(),
  provider: z.string().nullish(),
  email: z.string().nullish(),
  username: z.string().nullish(),
  profile: z.string().nullish(),
  arn: z.string().nullish(),
  userId: z.string().nullish(),
  user_id: z.string().nullish(),
  authMethod: z.string().nullish(),
  authentication_method: z.string().nullish(),
  loggedIn: z.boolean().optional(),
  authenticated: z.boolean().optional()
})

type ProbeResult = { stdout: string; stderr: string; exitCode: number }

export function parseKiroVersion(output: string): string | null {
  return /\d+\.\d+\.\d+/.exec(output)?.[0] ?? null
}

// Kiro CLI V3 reads KIRO_HOME for sessions, settings, skills, and logs (~/.kiro by default).
export function kiroHome(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const configured = env.KIRO_HOME?.trim()
  return configured || path.join(home, '.kiro')
}

function defaultInstallCandidates(platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv): string[] {
  const paths = platform === 'win32' ? path.win32 : path.posix
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim()
    return [
      ...(localAppData ? [paths.join(localAppData, 'Kiro-Cli', 'kiro-cli.exe')] : []),
      paths.join(home, 'AppData', 'Local', 'Kiro-Cli', 'kiro-cli.exe'),
      paths.join(home, '.local', 'bin', 'kiro-cli.exe')
    ]
  }
  return [paths.join(home, '.local', 'bin', 'kiro-cli')]
}

async function isRunnableFile(file: string, platform: NodeJS.Platform): Promise<boolean> {
  const info = await stat(file).catch(() => null)
  if (!info?.isFile()) return false
  if (platform === 'win32') return true
  return access(file, constants.X_OK).then(() => true, () => false)
}

function canLaunchWithoutShell(file: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): boolean {
  try {
    launchFile(file, ['--version'], env, { ...nodeLaunchHost, platform })
    return true
  } catch {
    return false
  }
}

async function runProbe(file: string, args: readonly string[], platform: NodeJS.Platform, extraEnv?: Record<string, string>): Promise<ProbeResult | null> {
  await refreshActiveAgentProxy()
  const env = buildActiveAgentChildEnv('kiro', extraEnv)
  let launch
  try {
    launch = launchFile(file, args, env, { ...nodeLaunchHost, platform })
  } catch {
    return null
  }
  const pending = execute(launch.file, launch.args, {
    env: launch.env,
    timeout: PROBE_TIMEOUT_MS,
    maxBuffer: 1024 * 1024,
    windowsHide: true
  })
  // Read-only probes have no input. Some Windows launchers wait for EOF before exiting.
  pending.child.stdin?.end()
  try {
    const { stdout, stderr } = await pending
    return { stdout, stderr, exitCode: 0 }
  } catch (error) {
    if (error && typeof error === 'object') {
      const stdout = 'stdout' in error && typeof error.stdout === 'string' ? error.stdout : ''
      const stderr = 'stderr' in error && typeof error.stderr === 'string' ? error.stderr : ''
      const code = 'code' in error && typeof error.code === 'number' ? error.code : null
      if (code !== null && (stdout || stderr)) return { stdout, stderr, exitCode: code }
    }
    return null
  }
}

export function parseKiroWhoami(result: ProbeResult | null): boolean | null {
  if (!result) return null
  const combined = `${result.stdout}\n${result.stderr}`
  if (result.exitCode === 0) {
    const text = result.stdout.trim()
    const start = text.indexOf('{')
    if (start >= 0) {
      try {
        const parsed = WhoamiJson.safeParse(JSON.parse(text.slice(start)))
        if (parsed.success) {
          const data = parsed.data
          if (data.loggedIn === false || data.authenticated === false) return false
          if (data.loggedIn === true || data.authenticated === true) return true
          const identity = [
            data.accountType, data.provider, data.email, data.username,
            data.profile, data.arn, data.userId, data.user_id,
            data.authMethod, data.authentication_method
          ].some((value) => typeof value === 'string' && value.trim().length > 0)
          if (identity) return true
        }
      } catch {
        // Fall through to plain-text check below.
      }
    }
    if (SIGNED_OUT.test(combined)) return false
    return null
  }
  return SIGNED_OUT.test(combined) ? false : null
}

export async function collectKiroCandidates(pathEnv: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): Promise<string[]> {
  const paths = platform === 'win32' ? path.win32 : path.posix
  const sep = platform === 'win32' ? ';' : ':'
  const dirs = pathEnv.split(sep).map((dir) => (platform === 'win32' ? dir.trim().replace(/^"(.*)"$/, '$1') : dir)).filter(Boolean)
  const extensions = platform === 'win32' ? WINDOWS_EXTENSIONS : ['']
  const candidates: string[] = []
  const seen = new Set<string>()

  const push = async (file: string) => {
    if (!(await isRunnableFile(file, platform))) return
    if (!canLaunchWithoutShell(file, platform, env)) return
    const real = await realpath(file).catch(() => file)
    const key = platform === 'win32' ? real.toLowerCase() : real
    if (seen.has(key)) return
    seen.add(key)
    candidates.push(file)
  }

  const override = env.KIRO_CLI_BIN?.trim()
  if (override) await push(override)

  for (const dir of dirs) {
    for (const ext of extensions) {
      await push(paths.join(dir, `kiro-cli${ext}`))
    }
  }

  for (const fallback of defaultInstallCandidates(platform, os.homedir(), env)) {
    await push(fallback)
  }

  return candidates
}

type ProbeOutcome =
  | { kind: 'ok'; path: string; version: string }
  | { kind: 'outdated'; path: string; version: string }
  | { kind: 'unverified'; path: string }
  | { kind: 'missing' }

// Verify candidates in priority order so detection, sign-in checks, catalog probes, and launches
// always agree on the same runnable Kiro CLI >= 3.0.0 binary (skipping broken or < 3.0.0 shims).
async function resolveKiroCli(pathEnv: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): Promise<ProbeOutcome> {
  const candidates = await collectKiroCandidates(pathEnv, platform, env)
  let outdated: { path: string; version: string } | null = null
  let unverified: string | null = null
  for (const candidate of candidates) {
    const versionResult = await runProbe(candidate, ['--version'], platform)
    const version = versionResult?.exitCode === 0 ? parseKiroVersion(`${versionResult.stdout}\n${versionResult.stderr}`) : null
    if (!version) {
      unverified ??= candidate
      continue
    }
    if (semver.valid(version) && semver.lt(version, KIRO_MIN_VERSION)) {
      outdated ??= { path: candidate, version }
      continue
    }
    return { kind: 'ok', path: candidate, version }
  }
  if (outdated) return { kind: 'outdated', ...outdated }
  if (unverified) return { kind: 'unverified', path: unverified }
  return { kind: 'missing' }
}

export async function findKiroCli(pathEnv = process.env.PATH ?? '', platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const resolved = await resolveKiroCli(pathEnv, platform, env)
  return resolved.kind === 'ok' ? resolved.path : null
}

export async function detectKiroCli(pathEnv: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv = process.env): Promise<AgentDetection> {
  const resolved = await resolveKiroCli(pathEnv, platform, env)
  if (resolved.kind === 'ok') {
    const signedIn = parseKiroWhoami(await runProbe(resolved.path, ['whoami', '--format', 'json'], platform))
    return { status: 'ok', version: resolved.version, path: resolved.path, signedIn }
  }
  if (resolved.kind === 'outdated') {
    return { status: 'unknown', version: resolved.version, path: resolved.path, signedIn: null, problem: 'incompatible-version' }
  }
  if (resolved.kind === 'unverified') {
    return { status: 'unknown', version: null, path: resolved.path, signedIn: null, problem: 'probe-failed' }
  }
  return { status: 'missing', version: null, path: null, signedIn: null }
}

export async function requireKiroCli(): Promise<string> {
  const resolved = await resolveKiroCli(process.env.PATH ?? '', process.platform, process.env)
  if (resolved.kind === 'ok') return resolved.path
  if (resolved.kind === 'outdated') {
    throw new Rejection('kiro-outdated', `Kiro CLI ${resolved.version} 版本过旧，请升级到 ${KIRO_MIN_VERSION} 及以上版本`)
  }
  throw new Rejection('kiro-missing', '未找到 Kiro CLI，请安装后重新检测')
}

export async function kiroSignedIn(): Promise<boolean | null> {
  const command = await findKiroCli(process.env.PATH ?? '', process.platform, process.env)
  if (!command) return null
  return parseKiroWhoami(await runProbe(command, ['whoami', '--format', 'json'], process.platform))
}

export async function prepareKiroHistory(sessionsRoot: string): Promise<string> {
  const home = await prepareIsolatedHistoryHome(sessionsRoot, 'kiro')
  const settings = path.join(home, 'settings')
  await privateDir(settings)
  for (const name of ['cli.json', 'mcp.json']) {
    await seedHistorySetting(path.join(kiroHome(), 'settings', name), path.join(settings, name))
  }
  return home
}

// Kiro CLI V3 reads auth tokens from platform app data regardless of KIRO_HOME, while keeping
// session records, settings, and logs inside KIRO_HOME. Probing the shared catalog in a disposable
// KIRO_HOME directory avoids leaving empty probe sessions in ~/.kiro/sessions.
export async function kiroCatalog(cwd: string, _account?: unknown, isolatedHistory = false): Promise<ChatCatalog | null> {
  const command = await requireKiroCli()
  const staging = isolatedHistory ? await prepareKiroHistory(cwd) : await mkdtemp(path.join(os.tmpdir(), 'antumi-kiro-catalog-'))
  try {
    return await probeChatCatalog(
      new AcpDriver(kiroDialect, 'catalog', { cwd, extraDirs: [], resume: null }, true),
      { command, args: ['acp', '--agent-engine=v3'], env: { KIRO_HOME: staging } },
      cwd,
      undefined,
      'kiro'
    )
  } catch {
    return null
  } finally {
    if (!isolatedHistory) await rm(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {})
  }
}

export function kiroInstallation(platform: NodeJS.Platform): AgentCliInstallation {
  if (platform === 'win32') return { agent: 'kiro', shell: 'powershell', command: "irm 'https://cli.kiro.dev/install.ps1' | iex" }
  return { agent: 'kiro', shell: 'bash', command: 'curl -fsSL https://cli.kiro.dev/install | bash' }
}
