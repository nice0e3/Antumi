import { refreshActiveAgentProxy, buildActiveAgentChildEnv } from '../../agent-proxy'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { AgentCliInstallation, ChatCatalog } from '@antumi/protocol'
import { launchFile } from '@antumi/protocol/node'
import { probeChatCatalog } from '../../chat-catalog'
import { findOnPath, parseVersion } from '../../environment-check'
import { Rejection } from '../../rejection'
import { checkCliVersion } from '../cli-version-check'
import type { AgentDetection } from '../agent-adapter'
import { AcpDriver } from '../acp/acp-driver'
import { prepareIsolatedHistoryHome } from '../isolated-history'
import { opencodeHistoryEnv } from './opencode-history'
import { opencodeDialect } from './opencode-dialect'

const execute = promisify(execFile)

const CATALOG_TIMEOUT_MS = 60_000

async function output(command: string, args: string[], cwd?: string, timeout = 10_000, maxBuffer = 1024 * 1024, env: Record<string, string> = {}): Promise<string> {
  await refreshActiveAgentProxy()
  const launch = launchFile(command, args, buildActiveAgentChildEnv('opencode', { OPENCODE_DISABLE_AUTOUPDATE: '1', ...env }))
  const pending = execute(launch.file, launch.args, { cwd, env: launch.env, timeout, maxBuffer, windowsHide: true })
  pending.child.stdin?.end()
  const result = await pending
  return result.stdout
}

// Antumi speaks to OpenCode 2: its config (agents, permissions, skills) and its ACP differ from 1's.
export function opencodeCompatible(version: string | null): boolean {
  const major = version ? Number(version.split('.')[0]) : NaN
  return major >= 2
}

async function opencodeVersion(command: string): Promise<string | null> {
  return parseVersion(await output(command, ['--version']).catch(() => ''))
}

// It signs in to no account of its own: any provider it has a key for will do, so whether it
// can answer shows only once a model is chosen.
export async function detectOpenCode(pathEnv: string, platform: NodeJS.Platform): Promise<AgentDetection> {
  const path = await findOnPath('opencode', pathEnv, platform)
  if (!path) return { status: 'missing', version: null, path: null, signedIn: null }
  const version = await opencodeVersion(path)
  const compatible = opencodeCompatible(version)
  return {
    status: compatible ? 'ok' : 'unknown', version, path, signedIn: null,
    ...(!compatible ? { problem: version === null ? 'probe-failed' as const : 'incompatible-version' as const } : {})
  }
}

export async function requireOpenCode(): Promise<string> {
  const command = await findOnPath('opencode', process.env.PATH ?? '', process.platform)
  if (!command) throw new Rejection('opencode-cli-missing', '未找到 OpenCode，请安装后重新检测')
  const version = await opencodeVersion(command)
  checkCliVersion(command, version, opencodeCompatible(version), new Rejection('opencode-upgrade-required', '请升级 OpenCode，Antumi 需要 2.0 以上版本'))
  return command
}

const ModelList = z.looseObject({
  data: z.array(z.looseObject({ providerID: z.string(), id: z.string(), name: z.string(), enabled: z.boolean().catch(false), variants: z.array(z.looseObject({ id: z.string() })).catch([]) }))
})

// Its models as its ACP session names them: provider/model, labelled provider/name, with the
// effort levels a model has and the default its session adds to them. Only the enabled ones, as
// a session offers: `opencode models` would list every model of every provider it knows.
export function parseOpenCodeModels(printed: string): ChatCatalog | null {
  let json: unknown
  try { json = JSON.parse(printed) } catch { return null }
  const enabled = (ModelList.safeParse(json).data?.data ?? []).filter((model) => model.enabled)
  if (!enabled.length) return null
  return {
    models: enabled.map((model) => {
      const variants = model.variants.map((variant) => variant.id)
      return { id: `${model.providerID}/${model.id}`, label: `${model.providerID}/${model.name}`, description: null, efforts: variants.length ? [...new Set([...variants, 'default'])] : [], isDefault: false }
    })
  }
}

export async function opencodeCatalog(cwd: string, _account?: unknown, isolatedHistory = false): Promise<ChatCatalog | null> {
  const command = await requireOpenCode()
  const env = opencodeHistoryEnv(isolatedHistory ? await prepareIsolatedHistoryHome(cwd, 'opencode') : undefined)
  // Use a private server so discovery does not start a shared service.
  const printed = await output(command, ['api', '--standalone', 'GET', '/api/model', '--param', `location[directory]=${cwd}`], cwd, 30_000, undefined, env).catch(() => '')
  const catalog = parseOpenCodeModels(printed)
  // The standalone snapshot can arrive before every provider finishes loading, so mark it live
  // without claiming completeness.
  if (catalog) return { ...catalog, source: 'probe', complete: false, observedAt: Date.now() }
  // The standalone snapshot can arrive before providers finish loading. ACP waits for them,
  // and an in-memory database keeps a shared probe out of the user's history. The isolated
  // probe uses its own database so it can still see credentials saved there.
  return probeChatCatalog(
    new AcpDriver(opencodeDialect, 'catalog', { cwd, extraDirs: [], resume: null }, true),
    { command, args: ['acp'], env: { OPENCODE_DISABLE_AUTOUPDATE: '1', ...(isolatedHistory ? env : { OPENCODE_DB: ':memory:' }) } },
    cwd, CATALOG_TIMEOUT_MS, 'opencode'
  )
}

const ApiError = z.looseObject({ message: z.string() })

// A request to its HTTP API through a private server (--standalone), in the folder a session ran in:
// it finds the session where the agent keeps it, as the environment the agent starts with says. Its
// query goes in the path, as --param fills only an operation's own parameters. The answer's JSON, or
// null where it printed none; a refusal throws with its message.
export async function opencodeApi(method: 'GET' | 'POST' | 'DELETE', path: string, cwd: string, body?: unknown, env?: Record<string, string>): Promise<unknown> {
  const args = ['api', '--standalone', method, path, ...(body === undefined ? [] : ['--data', JSON.stringify(body)])]
  const printed = await output(await requireOpenCode(), args, cwd, 60_000, 64 * 1024 * 1024, env).catch((error: unknown) => {
    const stdout = error instanceof Error && 'stdout' in error && typeof error.stdout === 'string' ? error.stdout : ''
    let refused: string | undefined
    try { refused = ApiError.safeParse(JSON.parse(stdout)).data?.message } catch { refused = undefined }
    throw new Error(refused ?? (error instanceof Error ? error.message : String(error)))
  })
  return printed.trim() ? JSON.parse(printed) : null
}

// Commands published by OpenCode, selected for the core host rather than the client OS.
export function opencodeInstallation(platform: NodeJS.Platform): AgentCliInstallation | null {
  if (platform === 'win32') return { agent: 'opencode', shell: 'powershell', command: 'npm install -g @opencode/cli@latest' }
  if (platform === 'darwin' || platform === 'linux') return { agent: 'opencode', shell: 'bash', command: 'curl -fsSL https://opencode.ai/v2/install | bash' }
  return null
}
