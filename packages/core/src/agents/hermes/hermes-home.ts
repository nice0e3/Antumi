import { chmod, copyFile, cp, lstat, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { PROVIDER_KEY_ENV, PROVIDER_MARK_ENV, type ProviderLaunch } from '../../provider-launch'
import { Rejection } from '../../rejection'
import { privateDir } from '../../stage-launch'
import type { AgentStage } from '../agent-adapter'
import { stopPrivateGateway } from './hermes-gateway'
import { HERMES_CREDENTIAL_ENV, isHermesCredentialName, hermesProviderConfig } from './hermes-provider'

// Hermes 0.23's `acp` is a viewer over a gateway that owns the agent, and the gateway reads the
// profile's own home. A home private to this conversation gives it a gateway of its own, which
// inherits the provider Antumi starts it with; the user's home and gateway stay untouched.
const HOME = 'hermes-home'

// A gateway that would not come down outlives the rotation that asked, still serving on the key it started on.
// The mark it leaves in the home outlives the core restart too, so the next start on a new key waits for it
// instead of attaching to it.
const STALE_GATEWAY = '.antumi-gateway-stale'

export const hermesPrivateHome = (stage: Pick<AgentStage, 'sessionsRoot' | 'conversationId'>): string =>
  path.join(stage.sessionsRoot, stage.conversationId, HOME)

const staleGatewayFile = (home: string): string => path.join(home, STALE_GATEWAY)

// A mark this core wrote is remembered on its own: an IO failure on the file must not read as no gateway waiting.
const staleInCore = new Set<string>()

// Writing the mark or dropping it is not a stop's outcome: a gateway left up is still on the old key whatever
// the file says, so an IO failure here is logged and changes nothing a caller reads.
const logStaleGatewayFailure = (action: string, error: unknown): void => {
  console.error(`[antumi-core] ${action} the Hermes gateway mark failed:`, error instanceof Error ? error.message : error)
}

// Three states, not two: a mark is only absent once the home says so, and a home this cannot read says nothing.
export type StaleGateway = 'absent' | 'present' | 'unknown'

const isMissing = (error: unknown): boolean => error instanceof Error && 'code' in error && error.code === 'ENOENT'

export async function gatewayStaleState(home: string): Promise<StaleGateway> {
  if (staleInCore.has(home)) return 'present'
  try {
    await stat(staleGatewayFile(home))
    return 'present'
  } catch (error) {
    // Only a missing file proves no mark; any other failure is a state this cannot read, and a start
    // may not treat it as absent.
    return isMissing(error) ? 'absent' : 'unknown'
  }
}

export async function hasStaleGateway(home: string): Promise<boolean> {
  return (await gatewayStaleState(home)) !== 'absent'
}

export async function markGatewayStale(home: string): Promise<void> {
  staleInCore.add(home)
  await writeFile(staleGatewayFile(home), new Date().toISOString(), { mode: 0o600 })
    .catch((error: unknown) => logStaleGatewayFailure('marking the gateway stale', error))
}

export async function clearGatewayStale(home: string): Promise<void> {
  staleInCore.delete(home)
  await rm(staleGatewayFile(home), { force: true })
    .catch((error: unknown) => logStaleGatewayFailure('clearing the gateway mark', error))
}

// The user's files the private home carries: what the gateway reads at start, and the identity
// (SOUL, memories) and skills/plugins that make it run as the user's Hermes.
const FILES = [
  ['config.yaml', 0o600],
  ['.env', 0o600],
  ['SOUL.md', 0o600],
  ['AGENTS.md', 0o600],
  ['auth.json', 0o600]
] as const
// The runtimes Hermes installs under its root, and the skills, plugins and hooks the user keeps: a
// private home that copied those would reinstall gigabytes (Python environments, browser, Node) per
// conversation, and the user keeps one copy of them.
const SHARED = ['installs', 'bin', 'tools', 'node', 'bootstrap-cache', 'plugin-update-checks', 'skills', 'plugins', 'hooks', 'optional-mcps'] as const
// The memory is the session's own, so it is carried in and written here: a memory a conversation
// wrote would otherwise land in the user's home and turn up in their next conversation.
const OWNED = ['memories'] as const
// Model catalogs and the skill snapshot: without them Hermes fetches models.dev on every
// conversation's first handshake, which takes about a minute on a cold network.
const LINKS = [
  'models_dev_cache.json', 'models_dev_cache.etag', 'provider_models_cache.json',
  'provider_models_cache.json.lock', 'models.json', '.skills_prompt_snapshot.json'
] as const

// Hermes loads the home's .env over the process environment, so the names Antumi sets at launch
// (and the flags that would move the process out of its home) must be left out of the copy.
const INJECTED = new Set<string>([
  PROVIDER_MARK_ENV, PROVIDER_KEY_ENV,
  ...HERMES_CREDENTIAL_ENV,
  'ANTHROPIC_AUTH_TOKEN',
  'OPENAI_BASE_URL', 'ANTHROPIC_BASE_URL',
  'OPENCODE_GO_BASE_URL', 'OPENCODE_ZEN_BASE_URL',
  'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'GEMINI_BASE_URL',
  'HERMES_INFERENCE_PROVIDER', 'HERMES_INFERENCE_MODEL', 'HERMES_MODEL',
  'HERMES_HOME', 'HERMES_PROFILE', 'HERMES_CONFIG', 'HERMES_ENV'
])

// A second gateway on the same bot token fights the user's own; the private home runs none.
const CHANNELS = new Set([
  'telegram', 'discord', 'slack', 'whatsapp', 'whatsapp_cloud', 'weixin', 'wechat',
  'matrix', 'mattermost', 'homeassistant', 'api_server', 'signal', 'line', 'messenger',
  'teams', 'qqbot', 'platforms', 'gateway'
])
const CHANNEL_ENV = /^(TELEGRAM|DISCORD|SLACK|WEIXIN|WECHAT|MATRIX|MATTERMOST|HOMEASSISTANT|API_SERVER|WHATSAPP|SIGNAL|LINE|MESSENGER|TEAMS|QQ|GATEWAY|RELAY)_/

const withoutInjected = (text: string): string => text.split(/\r?\n/).filter((line) => {
  const name = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1]
  return name === undefined || (!INJECTED.has(name) && !isHermesCredentialName(name) && !CHANNEL_ENV.test(name))
}).join('\n')

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

// Hermes gives its config's provider priority over the environment, so on an Antumi provider the
// copy names that provider, its default model and (for a plain OpenAI Chat endpoint) the wire it
// speaks; the key and address stay in the environment.
const hermesConfig = (text: string, provider?: ProviderLaunch): string => {
  let config: unknown
  try {
    // Hermes reads this file under ruamel's YAML 1.1 rules, where a `<<` merge key brings the user's
    // `providers` and `custom_providers` into the top level. Parsed under the default 1.2 rules the
    // merge key would stay in the copy as it is, and the entries this deletes would come back.
    config = parseYaml(text, { version: '1.1' })
  } catch {
    return text
  }
  if (config === null && provider) config = {}
  if (!isRecord(config)) return text
  const kept = Object.fromEntries(Object.entries(config).filter(([key]) => !CHANNELS.has(key)))
  if (!provider) return stringifyYaml(kept)
  // External secret sources (1Password, Bitwarden, …) would inject other providers' keys over the one
  // Antumi starts this home with.
  delete kept.secrets
  // Hermes reads a built-in provider name through a same-named `providers:` entry, and that entry's own
  // `base_url` outranks the environment: the user's address would win over the one Antumi names.
  delete kept.providers
  delete kept.custom_providers
  const { provider: id, model: defaultModel, apiMode } = hermesProviderConfig(provider)
  const model = isRecord(kept.model) ? kept.model : typeof kept.model === 'string' ? { default: kept.model } : {}
  // The user's own endpoint and key would outrank the provider Antumi starts it with.
  delete model.base_url
  delete model.api_key
  delete model.api_mode
  model.provider = id
  model.default = defaultModel
  if (apiMode) model.api_mode = apiMode
  return stringifyYaml({ ...kept, model })
}

const exists = async (file: string): Promise<boolean> => stat(file).then(() => true, () => false)

// A gateway may read while the next stage refreshes its config; never let it see half a file.
async function replacePrivateFile(file: string, text: string, mode: number): Promise<void> {
  const temp = `${file}.${process.pid}.tmp`
  await writeFile(temp, text, { mode })
  await chmod(temp, mode)
  await rename(temp, file)
}

// What the user keeps is theirs alone; what a conversation writes is its own. The modes match the
// ones their own files carry, so a carried-in memory is no more readable than the original.
async function privateTree(dir: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const child = path.join(dir, entry.name)
    // chmod would follow a link and change the user's own file instead.
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      await privateTree(child)
      await chmod(child, 0o700)
      continue
    }
    await chmod(child, 0o600)
  }
}

// The conversation's private home, made from the user's the first time and refreshed from their
// config and secrets each start: Hermes persists model changes into the copy, never their file.
export async function prepareHermesHome(stage: AgentStage, userHome = path.join(os.homedir(), '.hermes'), provider?: ProviderLaunch): Promise<{ home: string }> {
  const home = hermesPrivateHome(stage)
  // A key rotation may have left a gateway serving the old key in this home, or the mark cannot be read: a start
  // on the new key waits until it is proved gone.
  const stale = provider ? await gatewayStaleState(home) : 'absent'
  if (stale !== 'absent') {
    if (stale === 'unknown') throw new Rejection('provider-route-busy', '无法确认上一个服务商的网关是否已退出，请稍后再试')
    if ((await stopPrivateGateway(home)) === 'kept') {
      throw new Rejection('provider-route-busy', '上一个服务商的网关还没退出，请稍后再试')
    }
    await clearGatewayStale(home)
  }
  await privateDir(home)
  for (const [name, mode] of FILES) {
    // Hermes resolves the auth store before the environment, so the user's pooled keys must not
    // travel into a home that runs on Antumi's provider; a copy an older build left is removed too.
    if (name === 'auth.json' && provider) {
      await rm(path.join(home, name), { force: true })
      continue
    }
    const text = await readFile(path.join(userHome, name), 'utf8').catch(() => null)
    // A user who never configured Hermes has no config; the conversation still gets one naming
    // the provider Antumi runs it on.
    if (text === null && !(name === 'config.yaml' && provider)) continue
    const body = name === '.env' ? withoutInjected(text ?? '') : name === 'config.yaml' ? hermesConfig(text ?? '', provider) : text ?? ''
    await replacePrivateFile(path.join(home, name), body, mode)
  }
  for (const name of SHARED) {
    const from = path.join(userHome, name)
    if (!(await exists(from))) continue
    await symlink(from, path.join(home, name), process.platform === 'win32' ? 'junction' : 'dir').catch((error: unknown) => {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error
    })
  }
  for (const name of OWNED) {
    const from = path.join(userHome, name)
    if (!(await exists(from))) continue
    const to = path.join(home, name)
    const previous = await lstat(to).catch(() => null)
    // Once carried in, the memory belongs to the conversation: a later start must not replace what
    // it wrote with the user's copy.
    if (previous?.isDirectory()) continue
    // An older build linked the user's memory here; writing through it would land in their home.
    if (previous) await rm(to, { recursive: true, force: true })
    // Follow links in the source too, so the copy is the conversation's own directory.
    await cp(from, to, { recursive: true, dereference: true })
    await chmod(to, 0o700)
    await privateTree(to)
  }
  for (const name of LINKS) {
    const from = path.join(userHome, name)
    if (!(await exists(from))) continue
    // Windows may refuse a file symlink without developer mode; a copy keeps the cache usable.
    await symlink(from, path.join(home, name), process.platform === 'win32' ? 'file' : undefined).catch(async (error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return
      await copyFile(from, path.join(home, name))
    })
  }
  return { home }
}
