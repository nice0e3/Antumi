import { refreshActiveAgentProxy, buildActiveAgentChildEnv } from '../../agent-proxy'
import { execFile } from 'node:child_process'
import { access, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { gte, valid } from 'semver'
import { z } from 'zod'
import type { AgentCliInstallation, ChatCatalog } from '@antumi/protocol'
import { launchFile, runLoginShell } from '@antumi/protocol/node'
import { findOnPath } from '../../environment-check'
import { probeChatCatalog } from '../../chat-catalog'
import { Rejection } from '../../rejection'
import { checkCliVersion } from '../cli-version-check'
import { parseJson } from '../../usage-source'
import type { AgentDetection } from '../agent-adapter'
import { AcpDriver } from '../acp/acp-driver'
import { privateDir } from '../../stage-launch'
import { copyHistorySettings, prepareIsolatedHistoryHome, seedHistorySetting } from '../isolated-history'
import { geminiDialect } from './gemini-dialect'

const execute = promisify(execFile)
const Settings = z.looseObject({ security: z.looseObject({ auth: z.looseObject({ selectedType: z.string().optional() }).optional() }).optional() })
const PRINT_API_KEY = "printf '\\0'; /usr/bin/printenv GEMINI_API_KEY; printf '\\0'"

export function geminiHome(env = process.env, home = os.homedir()): string {
  return path.join(env.GEMINI_CLI_HOME || home, '.gemini')
}

export async function geminiAuthType(env = process.env, home = os.homedir()): Promise<string | null> {
  const settings = Settings.safeParse(parseJson(await readFile(path.join(geminiHome(env, home), 'settings.json'), 'utf8').catch(() => null))).data
  return settings?.security?.auth?.selectedType ?? null
}

export async function geminiAuthEnv(platform = process.platform, env = process.env): Promise<Record<string, string> | null> {
  const auth = await geminiAuthType(env)
  if (auth === 'oauth-personal') return access(path.join(geminiHome(env), 'oauth_creds.json')).then(() => ({}), () => null)
  // Vertex can use ADC outside the CLI folder; only the SDK can validate those credentials.
  if (auth === 'vertex-ai') return {}

  let key = env.GEMINI_API_KEY
  // Finder launches without the exports in ~/.zshrc. Keep the result scoped to Gemini.
  if (!key?.trim() && auth === 'gemini-api-key' && platform === 'darwin') {
    const output = await runLoginShell(process.env.SHELL || '/bin/zsh', ['-i', '-l', '-c', PRINT_API_KEY], os.homedir())
    const fields = output.split('\0', 3)
    key = fields.length === 3 ? fields[1]?.replace(/\n$/, '') : undefined
  }
  if (key?.trim()) return { GEMINI_API_KEY: key }
  const googleKey = env.GOOGLE_API_KEY
  return googleKey?.trim() ? { GOOGLE_API_KEY: googleKey } : null
}

export async function geminiSignedIn(): Promise<boolean> {
  return await geminiAuthEnv() !== null
}

export function geminiCompatible(version: string | null): boolean {
  return version !== null && valid(version) !== null && gte(version, '0.66.0')
}

async function geminiVersion(command: string): Promise<string | null> {
  try {
    await refreshActiveAgentProxy()
    const launch = launchFile(command, ['--version'], buildActiveAgentChildEnv('gemini'))
    const result = await execute(launch.file, launch.args, { env: launch.env, timeout: 10_000, maxBuffer: 1024 * 1024, windowsHide: true })
    return /\b\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?/.exec(result.stdout)?.[0] ?? null
  } catch {
    // An unsupported Windows shim can be shown as installed, but is never run through a shell.
    return null
  }
}

export async function detectGemini(pathEnv: string, platform: NodeJS.Platform): Promise<AgentDetection> {
  const command = await findOnPath('gemini', pathEnv, platform)
  if (!command) return { status: 'missing', version: null, path: null, signedIn: null }
  const version = await geminiVersion(command)
  return { status: geminiCompatible(version) ? 'ok' : 'unknown', version, path: command, signedIn: await geminiAuthEnv(platform) !== null,
    ...(!geminiCompatible(version) ? { problem: version === null ? 'probe-failed' as const : 'incompatible-version' as const } : {}) }
}

export async function requireGemini(): Promise<string> {
  const command = await findOnPath('gemini', process.env.PATH ?? '', process.platform)
  if (!command) throw new Rejection('gemini-cli-missing', '未找到 Gemini CLI，请安装后重新检测')
  const version = await geminiVersion(command)
  checkCliVersion(command, version, geminiCompatible(version), new Rejection('gemini-upgrade-required', '请升级到 Gemini CLI 0.66.0 以上版本'))
  return command
}

export async function geminiSessionEnv(sessionsRoot: string, isolatedHistory = false): Promise<Record<string, string> | null> {
  if (!isolatedHistory) return geminiAuthEnv()
  const home = await prepareIsolatedHistoryHome(sessionsRoot, 'gemini')
  const config = path.join(home, '.gemini')
  await privateDir(config)
  const source = geminiHome()
  await copyHistorySettings(source, config, ['GEMINI.md', 'AGENTS.md'])
  await seedHistorySetting(path.join(source, 'settings.json'), path.join(config, 'settings.json'))
  const auth = await geminiAuthEnv(process.platform, { ...process.env, GEMINI_CLI_HOME: home })
  return auth ? { ...auth, GEMINI_CLI_HOME: home } : null
}

export async function geminiCatalog(cwd: string, _account?: unknown, isolatedHistory = false): Promise<ChatCatalog | null> {
  const env = await geminiSessionEnv(cwd, isolatedHistory)
  if (!env) return null
  return probeChatCatalog(new AcpDriver(geminiDialect, 'catalog', { cwd, extraDirs: [], resume: null }), { command: await requireGemini(), args: ['--acp', '--skip-trust'], env }, cwd, undefined, 'gemini')
}

export function geminiInstallation(platform: NodeJS.Platform): AgentCliInstallation {
  return { agent: 'gemini', shell: platform === 'win32' ? 'powershell' : 'bash', command: 'npm install -g @google/gemini-cli@latest' }
}
