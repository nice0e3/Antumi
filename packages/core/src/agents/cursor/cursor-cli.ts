import { refreshActiveAgentProxy, buildActiveAgentChildEnv } from '../../agent-proxy'
import { execFile } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { AgentCliInstallation, ChatCatalog } from '@antumi/protocol'
import { launchFile, nodeLaunchHost } from '@antumi/protocol/node'
import { Rejection } from '../../rejection'
import { CursorAcp } from './cursor-acp'
import { probeChatCatalog } from '../../chat-catalog'
import type { AgentDetection } from '../agent-adapter'

const execute = promisify(execFile)
const cache = new Map<string, Promise<{ version: string; compatible: boolean }>>()
const clean = (text: string) => text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
const GROK_VERSION = /\bgrok\b/i
const GROK_HELP = /^\s*(?:usage:\s*grok\b|grok(?:\s+(?:build|cli|agent))?\b)/im
const CURSOR_CALENDAR_VERSION = /^\d{4}\.\d{2}\.\d{2}(?:\b|[-+._])/
const CURSOR_VERSION = /\bcursor\b/i
const CURSOR_HELP = /Cursor Agent|Cursor CLI/i

async function output(command: string, args: string[], platform = process.platform): Promise<string> {
  await refreshActiveAgentProxy()
  const launch = launchFile(command, args, buildActiveAgentChildEnv('cursor'), { ...nodeLaunchHost, platform })
  const result = await execute(launch.file, launch.args, { env: launch.env, timeout: 10_000, maxBuffer: 128 * 1024, windowsHide: true })
  return clean(result.stdout)
}

async function combinedOutput(command: string, args: string[], platform = process.platform): Promise<string> {
  await refreshActiveAgentProxy()
  const launch = launchFile(command, args, buildActiveAgentChildEnv('cursor'), { ...nodeLaunchHost, platform })
  const result = await execute(launch.file, launch.args, { env: launch.env, timeout: 10_000, maxBuffer: 128 * 1024, windowsHide: true })
  const stdout = clean(result.stdout)
  const stderr = clean(result.stderr)
  return stdout.trim() ? stdout : stderr
}

const FailedOutput = z.looseObject({ stdout: z.string().optional(), stderr: z.string().optional() })

async function probe(command: string, args: string[], platform: NodeJS.Platform): Promise<{ ok: boolean; stdout: string; stderr: string } | null> {
  try {
    await refreshActiveAgentProxy()
    const launch = launchFile(command, args, buildActiveAgentChildEnv('cursor'), { ...nodeLaunchHost, platform })
    const result = await execute(launch.file, launch.args, { env: launch.env, timeout: 10_000, maxBuffer: 128 * 1024, windowsHide: true })
    return { ok: true, stdout: clean(result.stdout), stderr: clean(result.stderr) }
  } catch (error) {
    const failed = FailedOutput.safeParse(error).data
    const stdout = failed?.stdout ? clean(failed.stdout) : ''
    const stderr = failed?.stderr ? clean(failed.stderr) : ''
    return stdout.trim() || stderr.trim() ? { ok: false, stdout, stderr } : null
  }
}

type CandidateIdentity = { kind: 'cursor'; version?: string } | { kind: 'other' } | { kind: 'unknown' }

async function cursorCandidateIdentity(file: string, namedCursorAgent: boolean, platform: NodeJS.Platform): Promise<CandidateIdentity> {
  const versionProbe = await probe(file, ['--version'], platform)
  const versionOut = versionProbe ? `${versionProbe.stdout}\n${versionProbe.stderr}`.trim() : null
  const version = versionProbe ? (versionProbe.stdout.trim() || versionProbe.stderr.trim()) : null
  if (versionOut && GROK_VERSION.test(versionOut)) return { kind: 'other' }
  if (versionProbe?.ok && namedCursorAgent && version && (CURSOR_CALENDAR_VERSION.test(version) || CURSOR_VERSION.test(version))) {
    return { kind: 'cursor', version }
  }
  const helpProbe = await probe(file, ['--help'], platform)
  const helpOut = helpProbe ? `${helpProbe.stdout}\n${helpProbe.stderr}` : null
  if (helpOut && GROK_HELP.test(helpOut)) return { kind: 'other' }
  if (helpProbe?.ok && helpOut && CURSOR_HELP.test(helpOut)) {
    return { kind: 'cursor', ...(versionProbe?.ok && version ? { version } : {}) }
  }
  if (versionProbe?.ok || helpProbe?.ok) return { kind: 'other' }
  return { kind: 'unknown' }
}

// Both `cursor-agent` and `agent` can belong to unrelated launchers (such as Grok), so verify
// identity before accepting a candidate and keep searching PATH for a real Cursor CLI.
export async function findCursorCli(pathEnv = process.env.PATH ?? '', platform = process.platform): Promise<string | null> {
  const command = await searchCursorCli(pathEnv, platform)
  if (command) located.set(`${platform}:${pathEnv}`, { command, at: Date.now() })
  return command
}

async function searchCursorCli(pathEnv: string, platform: NodeJS.Platform): Promise<string | null> {
  // Bare .ps1 scripts cannot be started via launchFile; Windows installers pair them with a .cmd.
  const extensions = platform === 'win32' ? ['.exe', '.cmd', '.bat'] : ['']
  const sep = platform === 'win32' ? ';' : ':'
  const directories = pathEnv.split(sep).map((dir) => (platform === 'win32' ? dir.trim().replace(/^"(.*)"$/, '$1') : dir)).filter(Boolean)
  const seen = new Set<string>()
  let incompatible: string | null = null
  let unverified: string | null = null
  for (const name of ['cursor-agent', 'agent']) {
    for (const directory of directories) {
      for (const extension of extensions) {
        const file = join(directory, `${name}${extension}`)
        let info
        try {
          info = await stat(file)
        } catch { continue }
        if (!info.isFile() || (platform !== 'win32' && !(info.mode & 0o111))) continue
        const real = await realpath(file).catch(() => file)
        const key = platform === 'win32' ? real.toLowerCase() : real
        if (seen.has(key)) continue
        seen.add(key)
        const namedCursorAgent = name === 'cursor-agent' || basename(real).toLowerCase().startsWith('cursor-agent')
        const identity = await cursorCandidateIdentity(file, namedCursorAgent, platform)
        if (identity.kind === 'other') continue
        if (identity.kind === 'unknown') {
          if (namedCursorAgent) unverified ??= file
          continue
        }
        const details = await readCursorCliInfo(file, identity.version, platform).catch(() => null)
        if (details?.compatible) return file
        incompatible ??= file
      }
    }
  }
  return incompatible ?? unverified
}

async function readCursorCliInfo(command: string, initialVersion?: string, platform = process.platform): Promise<{ version: string; compatible: boolean }> {
  const info = await stat(command)
  const key = `${platform}:${command}:${info.mtimeMs}:${info.size}`
  const existing = cache.get(key)
  if (existing) {
    if (initialVersion === undefined) return existing
    const cached = await existing.catch(() => null)
    if (cached && cached.version === initialVersion.trim()) return cached
    cache.delete(key)
  }
  const reading = (async () => {
    const version = (initialVersion ?? await combinedOutput(command, ['--version'], platform)).trim()
    // Older CLIs interpret an unknown subcommand as a prompt; identify the ACP-era release first.
    const date = /^(\d{4}\.\d{2}\.\d{2})/.exec(version)?.[1]
    if (!date || date < '2026.10.01') return { version, compatible: false }
    const help = await combinedOutput(command, ['acp', '--help'], platform)
    return { version, compatible: /\bacp\b/i.test(help) }
  })()
  cache.set(key, reading)
  void reading.catch(() => cache.delete(key))
  return reading
}

export function cursorCliInfo(command: string): Promise<{ version: string; compatible: boolean }> {
  return readCursorCliInfo(command)
}

// The environment check asks every five minutes (see EnvironmentService), so a launch takes its
// last answers instead of running each candidate and `about` again: a second each, up to the whole
// timeout when the CLI starts cold. Only a missing, stale or signed-out answer is asked again, as
// the user may just have signed in.
const FRESH_MS = 10 * 60_000
const signIns = new Map<string, { signedIn: boolean; at: number }>()
const located = new Map<string, { command: string; at: number }>()

export async function requireCursorCli(): Promise<string> {
  const pathEnv = process.env.PATH ?? ''
  const last = located.get(`${process.platform}:${pathEnv}`)
  const command = last && Date.now() - last.at < FRESH_MS && await stat(last.command).then(() => true, () => false) ? last.command : await findCursorCli(pathEnv)
  const compatible = await requireCompatibleCursorCli(command)
  const seen = signIns.get(compatible)
  const known = seen && Date.now() - seen.at < FRESH_MS ? seen.signedIn : null
  if (known !== true && await cursorSignedIn(compatible) === false) throw new Rejection('cursor-signed-out', '请在终端运行 agent login，登录 Cursor 后重试')
  return compatible
}

async function requireCompatibleCursorCli(command: string | null): Promise<string> {
  if (!command) throw new Rejection('cursor-cli-missing', '未找到 Cursor CLI，请安装后重新检测')
  if (!(await cursorCliInfo(command)).compatible) throw new Rejection('cursor-upgrade-required', '请升级 Cursor CLI，Antumi 需要支持 ACP 的版本')
  return command
}

export async function cursorLoginCommand(): Promise<{ command: string; args: string[] }> {
  const command = await requireCompatibleCursorCli(await findCursorCli())
  return { command, args: ['login'] }
}

export async function cursorSignedIn(command: string, platform = process.platform): Promise<boolean | null> {
  try {
    const text = await output(command, ['about', '--format', 'json'], platform)
    const start = text.indexOf('{')
    const account = z.looseObject({ userEmail: z.string().nullable() }).safeParse(JSON.parse(text.slice(start)))
    if (!account.success) return null
    const signedIn = Boolean(account.data.userEmail)
    signIns.set(command, { signedIn, at: Date.now() })
    return signedIn
  } catch { return null }
}

export async function cursorCatalog(cwd: string): Promise<ChatCatalog | null> {
  const command = await requireCursorCli()
  return probeChatCatalog(new CursorAcp('catalog', { cwd, extraDirs: [], resume: null }, true), { command, args: ['acp'] }, cwd, undefined, 'cursor')
}

// Commands published by Cursor, selected for the core host rather than the client OS.
export function cursorInstallation(platform: NodeJS.Platform): AgentCliInstallation | null {
  if (platform === 'win32') return { agent: 'cursor', shell: 'powershell', command: "irm 'https://cursor.com/install?win32=true' | iex" }
  if (platform === 'darwin' || platform === 'linux') return { agent: 'cursor', shell: 'bash', command: 'curl https://cursor.com/install -fsS | bash' }
  return null
}

// Found under either of its names, and ready only once its release speaks ACP.
export async function detectCursorCli(pathEnv: string, platform: NodeJS.Platform): Promise<AgentDetection> {
  const command = await findCursorCli(pathEnv, platform)
  if (!command) return { status: 'missing', version: null, path: null, signedIn: null }
  const info = await readCursorCliInfo(command, undefined, platform).catch(() => null)
  return {
    status: info?.compatible ? 'ok' : 'unknown', version: info?.version ?? null, path: command, signedIn: await cursorSignedIn(command, platform),
    ...(!info?.compatible ? { problem: info ? 'incompatible-version' as const : 'probe-failed' as const } : {})
  }
}
