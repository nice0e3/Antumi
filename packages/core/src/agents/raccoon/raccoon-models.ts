import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { ChatCatalog, ChatPermissionMode } from '@antumi/protocol'

// What Raccoon's model catalog (GET <api base>/model_catalog) says of a model, as box-agent and its
// desktop app read it: a thinking capability is passed on to box-agent unchanged, in the model
// profile it reads its unified thinking levels from (box_agent/llm/model_profiles.py).
export const RACCOON_API_BASE = 'https://xiaohuanxiong.com/api/web/llm/v2'

const Level = z.enum(['level_1', 'level_2', 'level_3', 'level_4', 'level_5'])
const Thinking = z.looseObject({
  managed: z.boolean().optional(),
  supported: z.boolean(),
  can_disable: z.boolean(),
  display_levels: z.array(z.looseObject({ value: Level, label: z.string() })),
  default_level: z.enum(['off', ...Level.options]).optional()
})
type Thinking = z.infer<typeof Thinking>

const CatalogModel = z.looseObject({
  model_name: z.string().min(1),
  name: z.string().optional(),
  description: z.string().nullish(),
  visible: z.boolean().optional(),
  params: z.looseObject({ context_window: z.number().int().positive().optional(), raccoon_thinking: z.unknown().optional() }).optional()
})
const CatalogResponse = z.looseObject({ data: z.looseObject({ categories: z.array(z.looseObject({ models: z.array(z.unknown()).catch([]) })) }) })

export const RaccoonModel = z.object({
  id: z.string(),
  name: z.string(),
  contextWindow: z.number().nullable(),
  thinking: Thinking.nullable()
})
export type RaccoonModel = z.infer<typeof RaccoonModel>

// Its thinking levels in the words Antumi shows efforts in.
const LEVELS = ['off', ...Level.options] as const
type RaccoonLevel = typeof LEVELS[number]
const EFFORT_OF: Record<RaccoonLevel, string> = { off: 'none', level_1: 'minimal', level_2: 'low', level_3: 'medium', level_4: 'high', level_5: 'max' }

function levelOf(effort: string): RaccoonLevel | null {
  return LEVELS.find((level) => EFFORT_OF[level] === effort) ?? null
}

// Only what box-agent itself takes for a unified level (normalize_raccoon_thinking): any other
// shape leaves the model without levels rather than sending one it refuses.
function usable(raw: unknown): Thinking | null {
  const thinking = Thinking.safeParse(raw).data
  if (!thinking || thinking.managed === false || !thinking.supported) return null
  const levels = thinking.display_levels.map((level) => level.value)
  const ordered = levels.every((level, at) => at === 0 || level > levels[at - 1]!)
  if (!levels.length || !ordered || levels[0] !== 'level_1' || (levels.length > 1 && levels.at(-1) !== 'level_5')) return null
  return thinking.default_level === (thinking.can_disable ? 'off' : 'level_1') ? thinking : null
}

export function parseRaccoonCatalog(response: unknown): RaccoonModel[] {
  const categories = CatalogResponse.safeParse(response).data?.data.categories ?? []
  const models = categories.flatMap((category) => category.models).flatMap((raw) => {
    const model = CatalogModel.safeParse(raw).data
    if (!model || model.visible === false) return []
    return [{
      id: model.model_name,
      name: model.description?.trim() || model.name?.trim() || model.model_name,
      contextWindow: model.params?.context_window ?? null,
      thinking: usable(model.params?.raccoon_thinking)
    }]
  })
  return models.filter((model, at) => models.findIndex((other) => other.id === model.id) === at)
}

export function modelEfforts(model: RaccoonModel): string[] {
  const thinking = model.thinking
  if (!thinking) return []
  return [...(thinking.can_disable ? ['off' as const] : []), ...thinking.display_levels.map((level) => level.value)].map((level) => EFFORT_OF[level])
}

function effortLabel(model: RaccoonModel, effort: string): string {
  const level = levelOf(effort)
  return model.thinking?.display_levels.find((each) => each.value === level)?.label ?? (level === 'off' ? '关闭' : effort)
}

function defaultEffort(model: RaccoonModel): string | null {
  const level = model.thinking?.default_level
  return level ? EFFORT_OF[level] : null
}

export function raccoonChatCatalog(models: readonly RaccoonModel[]): ChatCatalog {
  return { models: models.map((model, at) => ({ id: model.id, label: model.name, description: null, efforts: modelEfforts(model), isDefault: at === 0, ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}) })) }
}

// The one model profile Antumi keeps in its box-agent home: the hosted gateway, on the sign-in in
// auth.json, with each model's thinking capability. Its revision changes with what it holds.
export const RACCOON_PROFILE_ID = 'antumi'

export function raccoonProfile(models: readonly RaccoonModel[], authFile: string): { revision: string; registry: unknown } {
  const thinking = Object.fromEntries(models.flatMap((model) => model.thinking ? [[model.id, model.thinking]] : []))
  const body = { profileId: RACCOON_PROFILE_ID, provider: 'openai', apiBase: RACCOON_API_BASE, apiKey: 'box-agent-auth-json', authFile, defaultModel: models[0]?.id ?? '', raccoonThinkingModels: thinking }
  const revision = createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16)
  return { revision, registry: { version: 1, profiles: { [revision]: { ...body, profileRevision: revision } } } }
}

// Antumi's modes as box-agent's session permission_mode.
export const RACCOON_MODES = { ask: 'default', auto: 'unrestricted_filesystem', bypass: 'full_access' } as const satisfies Partial<Record<ChatPermissionMode, string>>
const MODE_NAMES: Record<string, string> = { default: '默认', unrestricted_filesystem: '不限文件', full_access: '完全访问' }

// What a session runs on, in box-agent's own values (permission_mode) and Antumi's effort words.
export type RaccoonChoice = { mode: string; model: string | null; effort: string | null }

// A choice box-agent can take: a mode it knows, a listed model, and a level that model has.
export function settleChoice(wanted: Partial<RaccoonChoice>, models: readonly RaccoonModel[]): RaccoonChoice {
  const mode = Object.values(RACCOON_MODES).find((each) => each === wanted.mode) ?? RACCOON_MODES.ask
  const model = models.find((each) => each.id === wanted.model) ?? models[0]
  if (!model) return { mode, model: null, effort: null }
  const efforts = modelEfforts(model)
  return { mode, model: model.id, effort: wanted.effort && efforts.includes(wanted.effort) ? wanted.effort : defaultEffort(model) }
}

// The _meta session/new and session/load take for a choice (box_agent/acp/__init__.py): the model
// as a binding to Antumi's profile, so its thinking level applies, and that level.
export function sessionMeta(choice: RaccoonChoice, models: readonly RaccoonModel[], revision: string | null): Record<string, unknown> {
  const model = models.find((each) => each.id === choice.model)
  const level = choice.effort ? levelOf(choice.effort) : null
  return {
    permission_mode: choice.mode,
    ...(model && revision ? {
      llm_binding: { source: 'profile', version: 2, profileId: RACCOON_PROFILE_ID, profileRevision: revision, routingMode: 'manual', model: model.id, ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}) },
      ...(model.thinking && level ? { raccoon_thinking_level: level } : {})
    } : {})
  }
}

// The session config box-agent does not send, built from the catalog: Antumi reads its modes, models
// and levels from it as from any ACP agent's.
export function configOptions(choice: RaccoonChoice, models: readonly RaccoonModel[]): unknown[] {
  const model = models.find((each) => each.id === choice.model)
  const efforts = model ? modelEfforts(model) : []
  return [
    { type: 'select', id: 'mode', name: 'Permissions', category: 'mode', currentValue: choice.mode, options: Object.values(RACCOON_MODES).map((value) => ({ value, name: MODE_NAMES[value] ?? value })) },
    ...(model ? [{ type: 'select', id: 'model', name: 'Model', category: 'model', currentValue: model.id, options: models.map((each) => ({ value: each.id, name: each.name, ...(each.contextWindow ? { contextWindow: each.contextWindow } : {}), efforts: modelEfforts(each) })) }] : []),
    ...(model && efforts.length && choice.effort ? [{ type: 'select', id: 'effort', name: 'Thinking', category: 'thought_level', currentValue: choice.effort, options: efforts.map((value) => ({ value, name: effortLabel(model, value) })) }] : [])
  ]
}

// A config option set to a value, as the choice it leaves; null for one it does not have.
export function chooseOption(choice: RaccoonChoice, configId: string, value: string, models: readonly RaccoonModel[]): RaccoonChoice | null {
  if (configId === 'mode') return Object.values(RACCOON_MODES).some((each) => each === value) ? { ...choice, mode: value } : null
  if (configId === 'model') return models.some((each) => each.id === value) ? settleChoice({ ...choice, model: value }, models) : null
  if (configId === 'effort') {
    const model = models.find((each) => each.id === choice.model)
    return model && modelEfforts(model).includes(value) ? { ...choice, effort: value } : null
  }
  return null
}
