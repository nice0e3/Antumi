import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import type { ChatModel } from '@antumi/protocol'
import type { ChatStageOptions } from '../../chat-driver'
import type { AgentCommand } from '../../agent-command'
import type { AgentLaunch, AgentStage } from '../agent-adapter'
import { geminiRelayCommand } from '../../gemini-relay-command'
import { PROVIDER_KEY_ENV, PROVIDER_MARK_ENV, providerChatModels, type ProviderLaunch } from '../../provider-launch'
import { geminiApiBase } from '../../provider-request'
import { Rejection } from '../../rejection'
import { AGY_CLI_APP_DATA_DIR, ANTIGRAVITY_STRIPPED_ENV } from './antigravity-backend'
import { GEMINI_RELAY_ENV } from './gemini-relay'

// Gateways may prefix Gemini model IDs with a route segment; agy selects models by their native ID.
function antigravityModelId(id: string): string {
  return id.slice(id.lastIndexOf('/') + 1)
}

export function antigravityProviderModels(provider: Pick<ProviderLaunch, 'models' | 'defaultModel'>): ChatModel[] {
  const defaultId = antigravityModelId(provider.defaultModel)
  const models = new Map<string, { row: ChatModel; label: string | null }>()
  for (const [index, row] of providerChatModels(provider, model => antigravityModelId(model.id)).entries()) {
    const existing = models.get(row.id)
    const label = existing?.label ?? provider.models[index]?.label ?? null
    const merged: ChatModel = {
      ...(existing?.row ?? row),
      label: label ?? existing?.row.label ?? row.label,
      efforts: existing?.row.efforts.length ? existing.row.efforts : row.efforts,
      isDefault: existing?.row.isDefault || row.isDefault || row.id === defaultId
    }
    models.set(row.id, { row: merged, label })
  }
  return [...models.values()].map(({ row }) => row)
}

export function matchAntigravityProviderModel(model: string, offered: readonly ChatModel[]): ChatModel | undefined {
  const exact = offered.find(each => each.id === model)
  if (exact) return exact
  const native = antigravityModelId(model)
  return native !== model ? offered.find(each => each.id === native) : undefined
}

export function antigravityProviderOptions(options: ChatStageOptions): ChatStageOptions {
  const model = options.preferred?.model ?? options.providerModels?.find(each => each.isDefault)?.id
  return { ...options, preferred: { ...options.preferred, ...(model ? { model } : {}) } }
}

function requireProvider(launch: AgentLaunch): ProviderLaunch {
  const provider = launch.provider
  if (!provider || provider.endpoint.wire !== 'gemini') throw new Rejection('model-provider-agent-unsupported', '本机 agy 需要 Gemini API 服务商')
  return provider
}

function bypass(launch: AgentLaunch): boolean {
  return Boolean(launch.allowBypass && !launch.planOnly && !launch.readOnly && !launch.lockdown && launch.preferred?.permissionMode === 'bypass')
}

export function antigravityProviderCommand(launch: AgentLaunch): AgentCommand {
  const provider = requireProvider(launch)
  const relay = geminiRelayCommand()
  const env: Record<string, string> = {
    ...relay.env,
    [PROVIDER_MARK_ENV]: provider.providerId,
    [PROVIDER_KEY_ENV]: provider.apiKey,
    [GEMINI_RELAY_ENV.upstreamUrl]: geminiApiBase(provider.endpoint.baseUrl),
    [GEMINI_RELAY_ENV.auth]: provider.endpoint.gemini?.auth ?? 'api_key',
    [GEMINI_RELAY_ENV.proxy]: provider.endpoint.gemini?.proxy ?? 'follow',
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true'
  }
  const modelPaths = new Map<string, string>()
  for (const { id } of provider.models) {
    const native = antigravityModelId(id)
    if (!modelPaths.has(native) || id === provider.defaultModel) modelPaths.set(native, id)
  }
  env[GEMINI_RELAY_ENV.modelPaths] = JSON.stringify(Object.fromEntries(modelPaths))
  if (Object.keys(provider.headers).length) env[GEMINI_RELAY_ENV.headers] = JSON.stringify(provider.headers)
  return { command: relay.command, args: relay.args, env, unsetEnv: [...ANTIGRAVITY_STRIPPED_ENV] }
}

type Prepare = { stage: AgentStage; launch: AgentLaunch; requireCli(): Promise<{ path: string; supportsBypass: boolean }> }

export function antigravityProviderHome(sessionsRoot: string, conversationId: string, route: { providerId: string; baseUrl: string }): string {
  const key = createHash('sha256').update(JSON.stringify([route.providerId, route.baseUrl])).digest('hex')
  return path.join(sessionsRoot, conversationId, 'antigravity-provider', key)
}

export async function prepareAntigravityProvider({ stage, launch, requireCli }: Prepare) {
  const provider = requireProvider(launch)
  const cli = await requireCli()
  if (bypass(launch) && !cli.supportsBypass) throw new Rejection('chat-option-invalid', '当前 agy 不支持全部放行，请升级 agy 或切换权限模式')
  const home = antigravityProviderHome(stage.sessionsRoot, stage.conversationId, { providerId: provider.providerId, baseUrl: provider.endpoint.baseUrl })
  await mkdir(home, { recursive: true, mode: 0o700 })
  return {
    args: ['--agy', cli.path, '--', 'acp', '--stdio', '--gemini-dir', home, '--app-data-dir', AGY_CLI_APP_DATA_DIR, ...(bypass(launch) ? ['--dangerously-skip-permissions'] : [])],
    env: { GEMINI_HOME: home }
  }
}
