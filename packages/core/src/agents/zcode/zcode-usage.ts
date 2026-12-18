import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { fetchUsageJson, parseJson, type UsageReading } from '../../usage-source'
import { GLM_QUOTA_HOSTS, glmQuotaUrl, parseGlmQuota } from '../../plan-usage/glm-plan-usage'
import { zcodeHome } from './zcode-cli'

// The GLM Coding Plan's quota, read with the plan key ZCode is set up with. A ZCode account sign-in
// (zcode login) keeps its token encrypted, which Antumi leaves alone: only a key the user set up is used.
// Coding-plan templates ZCode's provider file names instead of an address.
const TEMPLATES: Readonly<Record<string, string>> = { 'zai-api': 'https://api.z.ai', 'bigmodel-api': 'https://open.bigmodel.cn' }

const Rule = z.looseObject({
  providerId: z.string(),
  templateId: z.string().nullish(),
  enabled: z.boolean().optional(),
  config: z.looseObject({
    access: z.looseObject({ apiKey: z.string().optional() }).nullish(),
    api: z.looseObject({ baseUrl: z.string().optional() }).nullish()
  }).catch({})
})
const ProviderFile = z.looseObject({
  config: z.looseObject({
    providerConfigRules: z.looseObject({ providerRules: z.array(z.unknown()).catch([]) }).optional(),
    defaultModelSelection: z.looseObject({ providerId: z.string() }).nullish()
  }).optional()
})
// ZCode's older settings: model as provider/model, each provider's key and address under options.
const LegacyFile = z.looseObject({
  model: z.union([z.string(), z.looseObject({ main: z.string().optional() })]).optional(),
  provider: z.record(z.string(), z.looseObject({ options: z.looseObject({ apiKey: z.string().optional(), baseURL: z.string().optional() }).optional() })).optional()
})

export type ZCodePlanKey = { origin: string; apiKey: string }

function origin(address: string | undefined): string | null {
  if (!address) return null
  try {
    const url = new URL(address)
    return url.protocol === 'https:' && (url.port === '' || url.port === '443') ? GLM_QUOTA_HOSTS[url.hostname] ?? null : null
  } catch {
    return null
  }
}

const usable = (key: string | undefined): key is string => Boolean(key?.trim()) && !/[\r\n]/.test(key ?? '')

// The plan key of the provider ZCode runs on by default: a quota of another account the user also
// set up must not read as this one's.
export function zcodePlanKey(providers: unknown, legacy: unknown): ZCodePlanKey | null {
  const file = ProviderFile.safeParse(providers).data?.config
  const rules = (file?.providerConfigRules?.providerRules ?? []).flatMap((raw) => { const rule = Rule.safeParse(raw); return rule.success ? [rule.data] : [] })
  const chosen = file?.defaultModelSelection?.providerId
  if (rules.length && chosen) {
    const rule = rules.find((each) => each.providerId === chosen && each.enabled !== false)
    const key = rule?.config.access?.apiKey
    const host = rule ? origin(rule.config.api?.baseUrl ?? undefined) ?? (rule.templateId ? TEMPLATES[rule.templateId] ?? null : null) : null
    return host && usable(key) ? { origin: host, apiKey: key.trim() } : null
  }
  const old = LegacyFile.safeParse(legacy).data
  const model = typeof old?.model === 'string' ? old.model : old?.model?.main
  const provider = model?.includes('/') ? model.slice(0, model.indexOf('/')) : null
  const options = provider ? old?.provider?.[provider]?.options : undefined
  const host = origin(options?.baseURL)
  return host && usable(options?.apiKey) ? { origin: host, apiKey: options.apiKey.trim() } : null
}

export async function readZCodeUsage(home?: string, env: NodeJS.ProcessEnv = process.env): Promise<UsageReading> {
  const dir = zcodeHome(home)
  const read = (file: string) => readFile(file, 'utf8').then((text) => parseJson(text), () => null)
  const [providers, legacy] = await Promise.all([
    read(env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE?.trim() || path.join(dir, 'v2', 'provider_config.json')),
    read(path.join(dir, 'cli', 'config.json'))
  ])
  const key = zcodePlanKey(providers, legacy)
  if (!key) return { signedIn: false }
  const quota = await fetchUsageJson(glmQuotaUrl(key.origin), { Authorization: key.apiKey, 'Accept-Language': 'en-US,en' }, undefined, undefined, 'zcode')
  return { signedIn: true, ...parseGlmQuota(quota) }
}
