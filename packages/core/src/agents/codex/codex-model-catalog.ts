import { stat } from 'node:fs/promises'
import path from 'node:path'
import type { ProviderModel } from '@antumi/protocol'
import type { ProviderLaunch } from '../../provider-launch'
import { launchDir, launchRoot, privateDir, writePrivateFile, type CommandRunner, type StageRef } from '../../stage-launch'
import { codexFastTier } from './codex-provider'
import { runCodexCli } from './codex-cli'

// Codex reads what a model takes from its own model metadata. A provider model it does not know
// falls back to 272k (258.4k usable), however large its context window is, and
// model_context_window is clamped to that. A catalog naming the provider's windows makes Codex
// treat the model as known. The catalog replaces Codex's bundled one, so it starts from the
// installed Codex's bundled list: a model it already knew keeps its own metadata, only with the
// provider's window, and a new one copies a bundled entry's shape (a future required field comes
// along) with the generic behaviour Codex gives an unknown model.

type Recorded = Record<string, unknown>

const recordOf = (value: unknown): Recorded | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : null

type Template = { entry: Recorded; instructions: string }

// A bundled model's prompt stands in for the generic one Codex uses for unknown models, whose text
// is not in the catalog dump. Prefer the closest to a plain coding model (no code-mode-only tools,
// no Responses-lite, visible), so a third-party model keeps the usual tools.
function instructionsTemplate(entries: readonly Recorded[]): Template | null {
  const candidates: Template[] = []
  for (const entry of entries) {
    const instructions = recordOf(entry.model_messages)?.instructions_template
    if (typeof instructions === 'string' && instructions.trim()) candidates.push({ entry, instructions })
  }
  const score = ({ entry }: Template) =>
    (entry.tool_mode === null || entry.tool_mode === undefined ? 4 : 0)
    + (entry.use_responses_lite === true ? 0 : 2)
    + (entry.visibility === 'list' ? 1 : 0)
    + (entry.multi_agent_version === null || entry.multi_agent_version === undefined ? 1 : 0)
  let best: Template | null = null
  for (const candidate of candidates) if (!best || score(candidate) > score(best)) best = candidate
  return best
}

// Fields an unknown model needs set otherwise than the template's. Only those the installed Codex
// prints are written: a catalog it cannot parse stops it from starting at all.
function genericFields(template: Template, model: ProviderModel, window: number, priority: number): Recorded {
  const efforts = model.efforts.filter((effort) => effort.length > 0)
  return {
    slug: model.id,
    display_name: model.label ?? model.id,
    description: null,
    default_reasoning_level: efforts.includes('medium') ? 'medium' : efforts[0] ?? null,
    supported_reasoning_levels: efforts.map((effort) => ({ effort, description: effort })),
    shell_type: 'unified_exec',
    visibility: 'list',
    supported_in_api: true,
    priority,
    additional_speed_tiers: [],
    service_tiers: [],
    default_service_tier: null,
    available_access_programs: null,
    availability_nux: null,
    upgrade: null,
    model_messages: { instructions_template: template.instructions },
    include_skills_usage_instructions: false,
    include_plugin_usage_instructions: false,
    include_apps_usage_instructions: false,
    supports_reasoning_summary_parameter: true,
    default_reasoning_summary: 'auto',
    support_verbosity: false,
    default_verbosity: null,
    apply_patch_tool_type: null,
    web_search_tool_type: 'text',
    truncation_policy: { mode: 'bytes', limit: 10_000 },
    supports_image_detail_original: false,
    context_window: window,
    max_context_window: window,
    auto_compact_token_limit: null,
    comp_hash: null,
    effective_context_window_percent: 95,
    experimental_supported_tools: [],
    // Codex does not need a provider's image flag: it kept sending images to any provider model.
    input_modalities: ['text', 'image'],
    supports_search_tool: false,
    supports_experimental_context: false,
    use_responses_lite: false,
    supports_reasoning_effort_updates: false,
    guardian: null,
    node_repl_auto_review_required: false,
    node_repl_disabled: false,
    requires_sandboxed_review: false,
    auto_review_model_override: null,
    model_specialty: null,
    tool_mode: null,
    multi_agent_version: null,
    multi_agent_reasoning_effort: null,
    multi_agent_tools_in_code_mode: null
  }
}

const DROPPED = new Set(['available_in_plans', 'base_instructions', 'minimal_client_version', 'prefer_websockets', 'supports_parallel_tool_calls', 'supports_reasoning_summaries'])

function unknownModelEntry(template: Template, model: ProviderModel, window: number, priority: number): Recorded {
  const entry: Recorded = {}
  for (const [key, value] of Object.entries(template.entry)) if (!DROPPED.has(key)) entry[key] = value
  for (const [key, value] of Object.entries(genericFields(template, model, window, priority))) if (key in entry) entry[key] = value
  return entry
}

// A Codex catalog carrying the provider models' context windows, or null where no model names one
// or the bundled list has no usable shape (Codex then starts as before, without a catalog).
export function codexProviderCatalog(provider: Pick<ProviderLaunch, 'models'>, bundled: unknown): string | null {
  const windows = new Map<string, number>()
  for (const model of provider.models) if (model.contextWindow) windows.set(model.id, model.contextWindow)
  const fast = new Set(provider.models.filter((model) => model.fast).map((model) => model.id))
  if (!windows.size && !fast.size) return null
  const list = recordOf(bundled)?.models
  if (!Array.isArray(list)) return null
  const entries: Recorded[] = []
  for (const each of list) {
    const entry = recordOf(each)
    if (!entry || typeof entry.slug !== 'string') return null
    entries.push(entry)
  }
  const template = instructionsTemplate(entries)
  if (!template) return null
  const known = new Set(entries.map((entry) => entry.slug))
  const models = entries.map((entry) => {
    const window = typeof entry.slug === 'string' ? windows.get(entry.slug) : undefined
    const sized = window ? { ...entry, context_window: window, max_context_window: window } : entry
    return typeof entry.slug === 'string' && fast.has(entry.slug) ? { ...sized, service_tiers: [codexFastTier] } : sized
  })
  const priority = Math.max(0, ...entries.map((entry) => (typeof entry.priority === 'number' ? entry.priority : 0))) + 1
  provider.models.forEach((model, index) => {
    if (known.has(model.id) || (!model.contextWindow && !model.fast)) return
    // Without metadata Codex silently drops priority on aliases. Keep its 272k fallback window.
    const entry = unknownModelEntry(template, model, model.contextWindow ?? 272_000, priority + index)
    if (model.fast) entry.service_tiers = [codexFastTier]
    models.push(entry)
  })
  return JSON.stringify({ models })
}

// The bundled list only changes with the CLI, so it is read once per installed file.
const bundledCache = new Map<string, Promise<unknown>>()

async function bundledModels(command: string, run: CommandRunner): Promise<unknown> {
  const file = await stat(command).catch(() => null)
  const key = file ? `${command}\0${file.size}\0${file.mtimeMs}` : null
  const cached = key ? bundledCache.get(key) : undefined
  if (cached) return cached
  const read = run(command, ['debug', 'models', '--bundled']).then((printed): unknown => JSON.parse(printed)).catch(() => null)
  if (key) {
    for (const old of bundledCache.keys()) if (old.startsWith(`${command}\0`)) bundledCache.delete(old)
    bundledCache.set(key, read)
  }
  return read
}

type CatalogOptions = { command: string; run?: CommandRunner }

// Writes the provider's catalog into the stage's private launch folder and returns the config
// override naming it. Where the installed Codex cannot print its bundled list, the launch carries
// on without a catalog, as before.
export async function prepareCodexProviderCatalog(stage: StageRef, provider: Pick<ProviderLaunch, 'models'>, { command, run = runCodexCli }: CatalogOptions): Promise<{ args?: string[] }> {
  if (!provider.models.some((model) => model.contextWindow || model.fast)) return {}
  const text = codexProviderCatalog(provider, await bundledModels(command, run))
  if (!text) return {}
  await privateDir(launchRoot(stage.sessionsRoot, stage.conversationId))
  await privateDir(launchDir(stage))
  const file = path.join(launchDir(stage), 'codex-models.json')
  await writePrivateFile(file, text)
  return { args: ['-c', `model_catalog_json=${JSON.stringify(file)}`] }
}
