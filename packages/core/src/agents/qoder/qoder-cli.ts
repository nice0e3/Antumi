import { execFile } from 'node:child_process'
import { access, constants, copyFile, lstat, mkdtemp, realpath, rm, stat, symlink, unlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { AgentCliInstallation, ChatCatalog } from '@antumi/protocol'
import { launchFile, nodeLaunchHost } from '@antumi/protocol/node'
import { buildActiveAgentChildEnv, refreshActiveAgentProxy } from '../../agent-proxy'
import { probeChatCatalog } from '../../chat-catalog'
import { Rejection } from '../../rejection'
import type { AgentDetection } from '../agent-adapter'
import { AcpDriver } from '../acp/acp-driver'
import { createQoderDialect } from './qoder-dialect'
import type { QoderVariant } from './qoder-variant'
import { prepareQoderHistory } from './qoder-history'

const execute = promisify(execFile)
const PROBE_TIMEOUT_MS = 10_000
const WINDOWS_EXTENSIONS = ['.exe', '.cmd', '.bat']

function parseQoderVersion(output: string): string | null {
  return /\d+\.\d+\.\d+/.exec(output)?.[0] ?? null
}

const QoderStatus = z.looseObject({
  logged_in: z.boolean(),
  version: z.string().optional(),
  email: z.string().nullish(),
  username: z.string().nullish()
})

export type QoderStatusInfo = z.infer<typeof QoderStatus>

// The user's own config directory for one edition: QODER_CONFIG_DIR (~/.qoder) for Global,
// QODERCN_CONFIG_DIR (~/.qoder-cn) for CN.
export function qoderDefaultHome(variant: QoderVariant, env: NodeJS.ProcessEnv = process.env): string {
  const configured = env[variant.configEnvVar]?.trim()
  return configured || path.join(os.homedir(), variant.defaultHomeDirName)
}

function defaultInstallCandidates(variant: QoderVariant, platform: NodeJS.Platform, home: string): string[] {
  const paths = platform === 'win32' ? path.win32 : path.posix
  if (platform === 'win32') {
    return [paths.join(home, variant.defaultHomeDirName, 'bin', variant.binaryName, `${variant.binaryName}.exe`)]
  }
  return [
    paths.join(home, variant.defaultHomeDirName, 'bin', variant.binaryName, variant.binaryName),
    paths.join(home, variant.defaultHomeDirName, 'entry', variant.cli),
    paths.join(home, '.local', 'bin', variant.binaryName),
    paths.join(home, '.local', 'bin', variant.cli)
  ]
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

async function runProbe(variant: QoderVariant, file: string, args: readonly string[], platform: NodeJS.Platform, extraEnv?: Record<string, string>): Promise<{ stdout: string; stderr: string } | null> {
  await refreshActiveAgentProxy()
  const env = buildActiveAgentChildEnv(variant.kind, extraEnv)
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
  return pending.catch(() => null)
}

export type QoderStatusOptions = {
  fresh?: boolean
  seedStartup?: boolean
  consumeStartup?: boolean
}

const inFlightStatus = new Map<string, { promise: Promise<QoderStatusInfo | null>; consumedByStartup: boolean }>()
// One-shot startup probe shared between initial account verification and the first environment
// detection pass; consumed once or invalidated on any fresh check, login, or logout.
const startupStatus = new Map<string, QoderStatusInfo>()
const statusGeneration = new Map<string, number>()

export function invalidateQoderStatus(variant: QoderVariant, home?: string): void {
  const prefix = `${variant.kind}\0`
  const homeSegment = `\0${home ?? ''}\0`
  for (const key of new Set([...inFlightStatus.keys(), ...startupStatus.keys(), ...statusGeneration.keys()])) {
    if (!key.startsWith(prefix)) continue
    if (home !== undefined && !key.includes(homeSegment)) continue
    statusGeneration.set(key, (statusGeneration.get(key) ?? 0) + 1)
    startupStatus.delete(key)
    inFlightStatus.delete(key)
  }
}

export async function readQoderStatus(
  variant: QoderVariant,
  file: string,
  home?: string,
  platform: NodeJS.Platform = process.platform,
  options?: QoderStatusOptions
): Promise<QoderStatusInfo | null> {
  const key = `${variant.kind}\0${file}\0${home ?? ''}\0${platform}`
  if (options?.fresh) {
    statusGeneration.set(key, (statusGeneration.get(key) ?? 0) + 1)
    startupStatus.delete(key)
    inFlightStatus.delete(key)
  } else {
    if (options?.consumeStartup) {
      const seeded = startupStatus.get(key)
      if (seeded) {
        startupStatus.delete(key)
        return seeded
      }
    }
    const running = inFlightStatus.get(key)
    if (running) {
      if (options?.consumeStartup) running.consumedByStartup = true
      return running.promise
    }
  }
  const generation = statusGeneration.get(key) ?? 0
  const extraEnv = home ? { [variant.configEnvVar]: home } : undefined
  const entry = { promise: Promise.resolve<QoderStatusInfo | null>(null), consumedByStartup: false }
  const probe = (async () => {
    const result = await runProbe(variant, file, ['status', '-o', 'json'], platform, extraEnv)
    if (!result) return null
    const text = result.stdout.trim()
    const start = text.indexOf('{')
    if (start < 0) return null
    try {
      const parsed = QoderStatus.safeParse(JSON.parse(text.slice(start)))
      const data = parsed.success ? parsed.data : null
      if (data && options?.seedStartup && !entry.consumedByStartup && (statusGeneration.get(key) ?? 0) === generation) {
        startupStatus.set(key, data)
      }
      return data
    } catch {
      return null
    }
  })().finally(() => {
    if (inFlightStatus.get(key) === entry) inFlightStatus.delete(key)
  })
  entry.promise = probe
  if (!options?.fresh) inFlightStatus.set(key, entry)
  return probe
}

async function verifyDispatcherCli(variant: QoderVariant, file: string, platform: NodeJS.Platform): Promise<boolean> {
  // On POSIX, `qoder` / `qodercn` on PATH may belong to Qoder IDE rather than the CLI; `--help`
  // identifies the CLI without opening a GUI window or launching an interactive session.
  const help = await runProbe(variant, file, ['--help'], platform)
  if (!help) return false
  return variant.helpIdentity.test(`${help.stdout}\n${help.stderr}`)
}

async function collectCandidates(variant: QoderVariant, pathEnv: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): Promise<Array<{ file: string; needsIdentityCheck: boolean }>> {
  const paths = platform === 'win32' ? path.win32 : path.posix
  const sep = platform === 'win32' ? ';' : ':'
  const dirs = pathEnv.split(sep).map((dir) => (platform === 'win32' ? dir.trim().replace(/^"(.*)"$/, '$1') : dir)).filter(Boolean)
  const extensions = platform === 'win32' ? WINDOWS_EXTENSIONS : ['']
  const candidates: Array<{ file: string; needsIdentityCheck: boolean }> = []
  const seen = new Set<string>()

  const push = async (file: string, needsIdentityCheck: boolean) => {
    if (!(await isRunnableFile(file, platform))) return
    // On Windows the official installer places a PowerShell dispatcher `.cmd` in `~/.qoder/entry`
    // alongside the native `.exe` in `~/.qoder/bin/qodercli`. Skip shims that require cmd.exe so
    // Antumi launches the native binary (or a valid npm shim) directly via argv.
    if (!canLaunchWithoutShell(file, platform, env)) return
    const real = await realpath(file).catch(() => file)
    const key = platform === 'win32' ? real.toLowerCase() : real
    if (seen.has(key)) return
    seen.add(key)
    candidates.push({ file, needsIdentityCheck })
  }

  const override = env[variant.binEnvVar]?.trim()
  if (override) await push(override, false)

  // Prefer the dedicated CLI binary (`qodercli` / `qoderclicn`) over the entry dispatcher (`qoder` / `qodercn`).
  for (const name of [variant.binaryName, variant.cli]) {
    const needsIdentityCheck = name === variant.cli
    for (const dir of dirs) {
      for (const ext of extensions) {
        await push(paths.join(dir, `${name}${ext}`), needsIdentityCheck)
      }
    }
  }

  for (const fallback of defaultInstallCandidates(variant, platform, os.homedir())) {
    const base = paths.basename(fallback).toLowerCase()
    const needsIdentityCheck = base === variant.cli || base === `${variant.cli}.exe`
    await push(fallback, needsIdentityCheck)
  }

  return candidates
}

export async function findQoderCli(variant: QoderVariant, pathEnv = process.env.PATH ?? '', platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const candidates = await collectCandidates(variant, pathEnv, platform, env)
  for (const candidate of candidates) {
    if (!candidate.needsIdentityCheck) return candidate.file
    if (await verifyDispatcherCli(variant, candidate.file, platform)) return candidate.file
  }
  return null
}

export async function detectQoderCli(variant: QoderVariant, pathEnv: string, platform: NodeJS.Platform): Promise<AgentDetection> {
  const candidates = await collectCandidates(variant, pathEnv, platform, process.env)
  let unverified: string | null = null
  for (const candidate of candidates) {
    if (candidate.needsIdentityCheck && !(await verifyDispatcherCli(variant, candidate.file, platform))) continue
    const status = await readQoderStatus(variant, candidate.file, undefined, platform, { consumeStartup: true })
    if (status) {
      const version = parseQoderVersion(status.version ?? '') ?? parseQoderVersion((await runProbe(variant, candidate.file, ['--version'], platform))?.stdout ?? '')
      if (version) return { status: 'ok', version, path: candidate.file, signedIn: status.logged_in }
    }
    const versionOut = await runProbe(variant, candidate.file, ['--version'], platform)
    const version = parseQoderVersion(versionOut?.stdout ?? '')
    if (version) return { status: 'ok', version, path: candidate.file, signedIn: null }
    unverified ??= candidate.file
  }
  if (unverified) return { status: 'unknown', version: null, path: unverified, signedIn: null, problem: 'probe-failed' }
  return { status: 'missing', version: null, path: null, signedIn: null }
}

export async function requireQoderCli(variant: QoderVariant): Promise<string> {
  const command = await findQoderCli(variant, process.env.PATH ?? '', process.platform)
  if (!command) throw new Rejection(variant.missingReason, `未找到 ${variant.label}，请安装后重新检测`)
  return command
}

export async function qoderSignedIn(variant: QoderVariant, home?: string): Promise<boolean | null> {
  const command = await findQoderCli(variant, process.env.PATH ?? '', process.platform)
  if (!command) return null
  const status = await readQoderStatus(variant, command, home, process.platform)
  return status ? status.logged_in : null
}

// Qoder persists `session/set_config_option(model)` back into its config directory. To inspect
// each model's `reasoning_effort` without ever mutating the user's real settings (even on error
// or timeout), run the catalog probe against a disposable staging config directory that links
// `.auth` and copies `settings.json` / `state.json`.
export async function qoderCatalog(variant: QoderVariant, cwd: string, account?: { id: string; home?: string; env?: Record<string, string> }, isolatedHistory = false): Promise<ChatCatalog | null> {
  const command = await requireQoderCli(variant)
  const dialect = createQoderDialect(variant)
  const isolated = isolatedHistory ? (await prepareQoderHistory(variant, cwd, account))[variant.configEnvVar] : undefined
  const sourceHome = path.resolve(isolated || account?.home?.trim() || account?.env?.[variant.configEnvVar]?.trim() || qoderDefaultHome(variant))
  const staging = await mkdtemp(path.join(os.tmpdir(), `antumi-${variant.kind}-catalog-`))
  const authLink = path.join(staging, '.auth')
  try {
    const authSource = path.join(sourceHome, '.auth')
    const authInfo = await stat(authSource).catch(() => null)
    if (authInfo?.isDirectory()) {
      await symlink(authSource, authLink, process.platform === 'win32' ? 'junction' : 'dir')
    }
    for (const file of ['settings.json', 'state.json']) {
      await copyFile(path.join(sourceHome, file), path.join(staging, file)).catch(() => {})
    }
    return await probeChatCatalog(
      new AcpDriver(dialect, 'catalog', { cwd, extraDirs: [], resume: null }, true),
      { command, args: ['--acp'], env: { ...account?.env, [variant.configEnvVar]: staging } },
      cwd,
      undefined,
      variant.kind
    )
  } catch {
    return null
  } finally {
    // Always unlink the .auth link before deleting staging so credentials are never touched.
    if ((await lstat(authLink).catch(() => null))?.isSymbolicLink()) await unlink(authLink).catch(() => {})
    await rm(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {})
  }
}

export function qoderInstallation(variant: QoderVariant, platform: NodeJS.Platform): AgentCliInstallation {
  if (platform === 'win32') return { agent: variant.kind, shell: 'powershell', command: `irm ${variant.installHost}/install.ps1 | iex` }
  return { agent: variant.kind, shell: 'bash', command: `curl -fsSL ${variant.installHost}/install | bash` }
}
