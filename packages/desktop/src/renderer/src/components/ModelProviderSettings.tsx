import { SupportActions } from './ContactAuthor'
import { CcSwitchImportSettings } from './CcSwitchImportSettings'
import { keepProbe, probeProvider, useProviderProbes } from '../provider-probes'
import { getLocale, t } from '../i18n'
import { useLayoutEffect, useId, useRef, useState, type FormEvent } from 'react'
import {
  AGENT_KINDS, MODEL_PROVIDER_PRESETS, MODEL_PROVIDER_PRESET_IDS, agentDescriptor, newApiQuotaText, newApiUsageUrl, providerUrlProblem, providerWireFor, sameModels,
  type AgentKind, type GeminiAuth, type GeminiProxy, type ModelProvider, type ModelProviderInput, type ModelProviderModels, type ProviderSmallJobs, type ModelProviderPreset, type ModelProviderPresetId, type ModelProviderProbe, type ProviderModel, type ProviderWire
} from '@antumi/protocol'
import { perform, refreshModelProviderQuota, setSettingsOpen, useAccountsSupported, useCore } from '../core-store'
import { agentLabel } from '../labels'
import { formatTokens, pickedIds } from '../provider-model-limits'
import { blankRow, modelsOfRows, rowOf, rowProblems, withListedRows, withPastedRows, type ModelRow, type RowProblem } from '../provider-model-rows'
import { formatProviderHeaders, parseProviderHeaders } from '../provider-headers'
import { Segmented } from './SettingsControls'
import { ProviderMark } from './ProviderMark'
import { SettingsEmptyState } from './SettingsEmptyState'
import { ArrowLeftIcon, ChevronDownIcon, ChevronRightIcon, CloudIcon, PencilIcon, PlusIcon, RefreshIcon } from './icons'
import { InfoTip } from './InfoTip'
import { StatusDot, type RowStatus } from './RowStatus'

type Draft = {
  id: string | null
  name: string
  preset: ModelProviderPreset
  // The local gateway a custom provider was started from, its addresses filled in; null when none.
  template: ProviderTemplate | null
  apiKey: string
  hasKey: boolean
  quotaThreshold: string | null
  // The models, one a row of the table.
  rows: readonly ModelRow[]
  // Extra request headers, one `Name: value` a line, and where small jobs go.
  headers: string
  smallJobs: ProviderSmallJobs
  defaultModel: string
  smallModel: string
  agents: AgentKind[]
  anthropicUrl: string
  anthropicAuth: 'auth_token' | 'api_key'
  chatUrl: string
  responsesUrl: string
  geminiUrl: string
  geminiAuth: GeminiAuth
  geminiProxy: GeminiProxy
}

// Built-in Gemini model IDs accepted by local agy ACP under gemini-api-key authentication.
const AGY_BUILTIN_GEMINI_MODELS = new Set([
  'gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-4-argon',
  'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.1-pro'
])

// A custom provider for a gateway on this machine, addresses at its default port: not a preset, whose
// addresses are fixed, as the user may have moved the port.
const PROVIDER_TEMPLATES = ['cliproxyapi'] as const
type ProviderTemplate = (typeof PROVIDER_TEMPLATES)[number]
type Choice = ModelProviderPreset | ProviderTemplate
const CLIPROXYAPI_URL = 'http://127.0.0.1:8317'

// The most models a provider holds (ModelProvider.models).
const MODEL_LIMIT = 100

const presetName = (id: ModelProviderPresetId) => (getLocale() === 'en' ? MODEL_PROVIDER_PRESETS[id].translations.en.name : MODEL_PROVIDER_PRESETS[id].name)
const presetNotes = (id: ModelProviderPresetId) => MODEL_PROVIDER_PRESETS[id].notes.map((note) => (getLocale() === 'en' ? note.en : note.zh))

export function draftOfPreset(preset: ModelProviderPreset): Draft {
  const blank = { id: null, template: null, apiKey: '', hasKey: false, quotaThreshold: null, anthropicUrl: '', anthropicAuth: 'auth_token' as const, chatUrl: '', responsesUrl: '', geminiUrl: '', geminiAuth: 'api_key' as const, geminiProxy: 'follow' as const, headers: '', smallJobs: 'provider' as const }
  if (preset === 'custom') return { ...blank, name: '', preset, rows: [blankRow()], defaultModel: '', smallModel: '', agents: [] }
  const entry = MODEL_PROVIDER_PRESETS[preset]
  return {
    ...blank, name: presetName(preset), preset, rows: entry.models.map(rowOf),
    defaultModel: entry.defaultModel, smallModel: entry.smallModel, agents: [...entry.agents]
  }
}

// CLIProxyAPI serves Anthropic, OpenAI and Gemini wires under one local port; models come from its list.
function draftOfTemplate(template: ProviderTemplate): Draft {
  const draft: Draft = {
    // Its accounts are subscriptions: nothing goes to them but what an agent sends itself.
    ...draftOfPreset('custom'), name: 'CLIProxyAPI', template, smallJobs: 'off',
    anthropicUrl: CLIPROXYAPI_URL, responsesUrl: `${CLIPROXYAPI_URL}/v1`, chatUrl: `${CLIPROXYAPI_URL}/v1`,
    geminiUrl: CLIPROXYAPI_URL, geminiProxy: 'direct'
  }
  const endpoints = endpointsOf(draft)
  return { ...draft, agents: (['claude', 'codex', 'opencode', 'antigravity'] as const).filter((agent) => providerWireFor(endpoints, agent)) }
}

const draftOfChoice = (choice: Choice): Draft => (choice === 'cliproxyapi' ? draftOfTemplate(choice) : draftOfPreset(choice))

export function draftOf(provider: ModelProvider): Draft {
  return {
    id: provider.id, template: null, name: provider.name, preset: provider.preset, apiKey: '', hasKey: provider.hasKey, headers: formatProviderHeaders(provider.headers ?? {}), smallJobs: provider.smallJobs ?? 'provider',
    quotaThreshold: provider.newApiThreshold == null ? null : String(provider.newApiThreshold),
    rows: provider.models.map(rowOf),
    defaultModel: provider.defaultModel, smallModel: provider.smallModel, agents: [...provider.agents],
    anthropicUrl: provider.anthropic?.baseUrl ?? '', anthropicAuth: provider.anthropic?.auth ?? 'auth_token',
    chatUrl: provider.openai?.chatUrl ?? '', responsesUrl: provider.openai?.responsesUrl ?? '',
    geminiUrl: provider.gemini?.baseUrl ?? '', geminiAuth: provider.gemini?.auth ?? 'api_key', geminiProxy: provider.gemini?.proxy ?? 'follow'
  }
}

// A preset's endpoints come from its table; a custom provider's from what was typed.
function endpointsOf(draft: Draft, canGemini = true): Pick<ModelProvider, 'anthropic' | 'openai' | 'gemini'> {
  if (draft.preset !== 'custom') return { anthropic: MODEL_PROVIDER_PRESETS[draft.preset].anthropic, openai: MODEL_PROVIDER_PRESETS[draft.preset].openai, gemini: null }
  const chatUrl = draft.chatUrl.trim() || null
  const responsesUrl = draft.responsesUrl.trim() || null
  const geminiUrl = draft.geminiUrl.trim()
  return {
    anthropic: draft.anthropicUrl.trim() ? { baseUrl: draft.anthropicUrl.trim(), auth: draft.anthropicAuth, env: {} } : null,
    openai: chatUrl || responsesUrl ? { chatUrl, responsesUrl } : null,
    gemini: canGemini && geminiUrl ? {
      baseUrl: geminiUrl,
      ...(draft.geminiAuth !== 'api_key' ? { auth: draft.geminiAuth } : {}),
      ...(draft.geminiProxy !== 'follow' ? { proxy: draft.geminiProxy } : {})
    } : null
  }
}

// The rows as models; images: whether the table sets image support (a core that keeps it).
const modelsOf = (draft: Draft, images: boolean) => modelsOfRows(draft.rows, images)

// The rows as changed, the default and small model kept where they still are among them.
function withRows(draft: Draft, rows: readonly ModelRow[]): Draft {
  const next = modelsOfRows(rows, false).map((model) => model.id)
  return { ...draft, rows, defaultModel: next.includes(draft.defaultModel) ? draft.defaultModel : next[0] ?? '', smallModel: next.includes(draft.smallModel) ? draft.smallModel : next[0] ?? '' }
}

// An older core keeps neither headers nor where small jobs go: they are sent only to one that does.
export function inputOf(draft: Draft, extras: boolean, images: boolean, canGemini: boolean, canQuota: boolean): ModelProviderInput {
  const endpoints = endpointsOf(draft, canGemini)
  const { gemini: _gemini, ...baseEndpoints } = endpoints
  return {
    ...(canQuota && draft.preset === 'custom' && { newApiThreshold: draft.quotaThreshold === null ? null : Number(draft.quotaThreshold) }),
    ...(extras ? { headers: parseProviderHeaders(draft.headers).headers, smallJobs: draft.smallJobs } : {}),
    id: draft.id, name: draft.name.trim(), preset: draft.preset, ...(draft.preset === 'custom' ? (canGemini ? endpoints : baseEndpoints) : {}),
    models: modelsOf(draft, images), defaultModel: draft.defaultModel, smallModel: draft.smallModel,
    agents: draft.agents.filter((agent) => providerWireFor(endpoints, agent)), apiKey: draft.apiKey.trim() || null
  }
}

// Where a key would go: a kept key goes only where it was saved to go (model-providers.ts in core).
function addressesOf(draft: Draft, canGemini = true): string {
  const { anthropic, openai, gemini } = endpointsOf(draft, canGemini)
  return JSON.stringify([anthropic?.baseUrl ?? null, openai?.chatUrl ?? null, openai?.responsesUrl ?? null, gemini?.baseUrl ?? null])
}

function urlProblems(draft: Draft, canGemini = true): string[] {
  if (draft.preset !== 'custom') return []
  return [draft.anthropicUrl, draft.chatUrl, draft.responsesUrl, ...(canGemini ? [draft.geminiUrl] : [])].map((url) => url.trim()).filter((url) => url && providerUrlProblem(url) !== null)
}

function PresetGrid({ value, onPick }: { value: Choice; onPick: (choice: Choice) => void }) {
  return (
    <div className="provider-presets" role="radiogroup" aria-label={t('ModelProviderSettings.plan')}>
      {[...MODEL_PROVIDER_PRESET_IDS, ...PROVIDER_TEMPLATES, 'custom' as const].map((choice) => (
        <button key={choice} type="button" role="radio" aria-checked={choice === value} className="provider-preset" onClick={() => onPick(choice)}>
          <span className="provider-preset-name">
            <ChoiceMark choice={choice} />
            {choiceName(choice)}
            {choice !== 'custom' && choice !== 'cliproxyapi' && <VerifiedBadge preset={choice} />}
          </span>
          <span className="provider-preset-host" title={choice === 'custom' || choice === 'cliproxyapi' ? undefined : presetHost(choice)}>{choiceHint(choice)}</span>
        </button>
      ))}
    </div>
  )
}

function ChoiceMark({ choice }: { choice: Choice }) {
  return <ProviderMark preset={choice === 'cliproxyapi' ? 'local' : choice} />
}

const choiceName = (choice: Choice) => (choice === 'custom' ? t('ModelProviderSettings.custom') : choice === 'cliproxyapi' ? 'CLIProxyAPI' : presetName(choice))
const choiceHint = (choice: Choice) => (choice === 'custom' ? t('ModelProviderSettings.customHint') : choice === 'cliproxyapi' ? t('ModelProviderSettings.cliProxyHint') : presetHost(choice))

function presetHost(preset: ModelProviderPresetId): string {
  const { anthropic, openai } = MODEL_PROVIDER_PRESETS[preset]
  const url = anthropic?.baseUrl ?? openai?.chatUrl ?? openai?.responsesUrl ?? ''
  try {
    const parsed = new URL(url)
    return `${parsed.host}${parsed.pathname.replace(/\/$/, '')}`
  } catch {
    return url
  }
}

function VerifiedBadge({ preset }: { preset: ModelProviderPresetId }) {
  const verified = MODEL_PROVIDER_PRESETS[preset].verified !== null
  return <span className="provider-badge" data-verified={verified} title={verified ? undefined : t('ModelProviderSettings.unverifiedHint')}>{verified ? t('ModelProviderSettings.verified') : t('ModelProviderSettings.unverified')}</span>
}

type Listing = { result: ModelProviderModels; picked: ReadonlySet<string>; filter: string }

// The models the endpoints listed, to pick from: those already in the list start picked.
function ModelListing({ listing, current, onChange, onTake }: { listing: Listing; current: readonly string[]; onChange: (next: Listing | null) => void; onTake: (taken: Listing) => void }) {
  const { result, picked, filter } = listing
  const shown = result.models.filter((model) => !filter.trim() || `${model.id} ${model.label ?? ''}`.toLowerCase().includes(filter.trim().toLowerCase()))
  const total = pickedIds(current, result.models.map((model) => model.id), picked).length
  const toggle = (id: string, on: boolean) => {
    const next = new Set(picked)
    if (on) next.add(id)
    else next.delete(id)
    onChange({ ...listing, picked: next })
  }
  return (
    <div className="provider-model-listing">
      {result.models.length > 0 && <input className="input" value={filter} onChange={(event) => onChange({ ...listing, filter: event.target.value })} placeholder={t('ModelProviderSettings.listedSearch')} aria-label={t('ModelProviderSettings.listedSearch')} autoFocus />}
      {result.models.length > 0
        ? <ul className="provider-model-listed">
          {shown.map((model) => (
            <li key={model.id}><label>
              <input type="checkbox" checked={picked.has(model.id)} onChange={(event) => toggle(model.id, event.target.checked)} />
              <span className="mono">{model.id}</span>
              {(model.label || model.contextWindow !== null) && <span className="muted">{[model.label, model.contextWindow !== null ? t('ModelProviderSettings.listedContext', { value1: formatTokens(model.contextWindow) }) : null].filter(Boolean).join(' · ')}</span>}
            </label></li>
          ))}
        </ul>
        : <p className="settings-note">{t('ModelProviderSettings.listedEmpty')}</p>}
      {result.endpoints.some((endpoint) => !endpoint.ok) && (
        <ul className="provider-checks" role="status">
          {result.endpoints.map((endpoint) => (
            <li key={endpoint.wire} className="provider-check" data-ok={endpoint.ok}>
              <span>{endpoint.ok ? '✓' : '✗'} {WIRE_LABELS[endpoint.wire]}</span>
              <span className="muted">{endpoint.ok ? ` · ${t('ModelProviderSettings.listedCount', { value1: endpoint.count })}` : ` · ${endpoint.status ?? t('ModelProviderSettings.noResponse')}${endpoint.message ? ` · ${endpoint.message}` : ''}`}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="plugin-actions">
        {total > MODEL_LIMIT && <span className="settings-note warning">{t('ModelProviderSettings.tooManyModels', { value1: MODEL_LIMIT })}</span>}
        <button type="button" className="button ghost" onClick={() => onChange(null)}>{t('ChatCommandSettings.cancel')}</button>
        {result.models.length > 0 && <button type="button" className="button primary" disabled={total === 0 || total > MODEL_LIMIT} onClick={() => onTake(listing)}>{t('ModelProviderSettings.listedTake', { value1: total })}</button>}
      </div>
    </div>
  )
}

const SMALL_JOBS = ['provider', 'account', 'off'] as const satisfies readonly ProviderSmallJobs[]
const SMALL_JOB_LABELS = { provider: 'ModelProviderSettings.smallJobsProvider', account: 'ModelProviderSettings.smallJobsAccount', off: 'ModelProviderSettings.smallJobsOff' } as const satisfies Record<ProviderSmallJobs, string>

const ADDRESS_LABELS = { anthropic: 'ModelProviderSettings.anthropicUrl', 'openai-responses': 'ModelProviderSettings.responsesUrl', 'openai-chat': 'ModelProviderSettings.chatUrl', gemini: 'ModelProviderSettings.geminiUrl' } as const satisfies Record<ProviderWire, string>

// Why an agent can't be ticked: for a custom provider, the address it would need (any of those its
// descriptor takes); an agent that takes no provider, or a preset's, which has the addresses it has.
function UnservableHint({ servable, custom, canGemini }: { servable: readonly AgentKind[]; custom: boolean; canGemini: boolean }) {
  const unservable = AGENT_KINDS.filter((agent) => !servable.includes(agent))
  const wiresOf = (agent: AgentKind) => agentDescriptor(agent).capabilities.modelProviders.filter((wire) => canGemini || wire !== 'gemini')
  const needs = custom ? unservable.filter((agent) => wiresOf(agent).length > 0) : []
  const never = unservable.filter((agent) => !needs.includes(agent))
  if (unservable.length === 0) return null
  return (
    <>
      {needs.length > 0 && <span className="chat-command-hint">{t('ModelProviderSettings.agentsNeed', { value1: needs.map((agent) => t('ModelProviderSettings.agentAddress', { value1: agentLabel(agent), value2: wiresOf(agent).map((wire) => t(ADDRESS_LABELS[wire])).join(t('ModelProviderSettings.or')) })).join(t('ModelProviderSettings.listSeparator')) })}</span>}
      {/* Counted, not listed: those that can never take it are most agents, named only on asking. */}
      {never.length > 0 && (
        <details className="provider-agents-other">
          <summary>{t('ModelProviderSettings.agentsOther', { count: never.length })}<ChevronDownIcon /></summary>
          <span className="chat-command-hint">{t('ModelProviderSettings.agentsUnservable', { value1: never.map(agentLabel).join('、') })}</span>
        </details>
      )}
    </>
  )
}

// One row of the model table. locked: a preset's list on an older core, which keeps only its ids.
function ModelRowCells({ row, problems, locked, images, fast, focus, onChange, onRemove }: {
  row: ModelRow; problems: readonly RowProblem[]; locked: boolean; images: boolean; fast: boolean; focus: boolean
  onChange: (patch: Partial<ModelRow>) => void; onRemove: () => void
}) {
  const name = row.id.trim() || t('ModelProviderSettings.newModel')
  const cell = (field: 'id' | 'label' | 'context' | 'output' | 'efforts', label: string, placeholder: string, mono: boolean) => (
    <input className={`input${mono ? ' mono' : ''}`} value={row[field]} onChange={(event) => onChange({ [field]: event.target.value })} placeholder={placeholder} spellCheck={false}
      aria-label={field === 'id' ? label : `${name} ${label}`} aria-invalid={problems.includes(field) || (field === 'id' && problems.includes('duplicate'))} disabled={locked} autoFocus={field === 'id' && focus} role="cell" />
  )
  return (
    <div className="provider-model-row" role="row">
      {cell('id', t('ModelProviderSettings.modelId'), 'model-id', true)}
      {cell('label', t('ModelProviderSettings.modelLabel'), '', false)}
      {cell('context', t('ModelProviderSettings.limitContext'), '—', true)}
      {cell('output', t('ModelProviderSettings.limitOutput'), '—', true)}
      {cell('efforts', t('ModelProviderSettings.efforts'), '—', true)}
      {fast && <span role="cell" className="provider-model-checkbox"><input type="checkbox" checked={row.fast} disabled={locked} onChange={(event) => onChange({ fast: event.target.checked })} aria-label={`${name} Fast`} title={t('ModelProviderSettings.fastHint')} /></span>}
      {images && <span role="cell" className="provider-model-checkbox"><input type="checkbox" checked={row.images} disabled={locked} onChange={(event) => onChange({ images: event.target.checked })} aria-label={`${name} ${t('ModelProviderSettings.images')}`} /></span>}
      <span role="cell"><button type="button" className="icon-button provider-model-remove" disabled={locked} onClick={onRemove} aria-label={`${t('ModelProviderSettings.removeModel')} ${name}`}>×</button></span>
    </div>
  )
}

// Past this many models the table shows the first few, the rest a click away.
const ROWS_FOLDED_AFTER = 10
const ROWS_SHOWN_FOLDED = 8

// choosing: the plan is the form's default rather than one the user picked, so the picker starts open.
export function ProviderForm({ initial, choosing = false, onDone }: { initial: Draft; choosing?: boolean; onDone: (saved: ModelProvider | null, retest?: boolean) => void }) {
  const [draft, setDraft] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [listing, setListing] = useState<Listing | 'running' | null>(null)
  const canList = useCore((s) => s.rpc?.features.includes('model-provider-models') ?? false)
  const canExtras = useCore((s) => s.rpc?.features.includes('model-provider-headers') ?? false)
  const canImages = useCore((s) => s.rpc?.features.includes('provider-model-images') ?? false)
  const canQuota = useCore((s) => s.rpc?.features.includes('new-api-quota') ?? false)
  const canGemini = useCore((s) => s.rpc?.features.includes('model-provider-gemini') ?? false)
  const [pasting, setPasting] = useState<string | null>(null)
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const [picking, setPicking] = useState(choosing && initial.id === null)
  const [allRows, setAllRows] = useState(false)
  // What is set there already shows; otherwise it holds nothing most providers need.
  const [advancedOpen, setAdvancedOpen] = useState(() => Boolean(initial.headers.trim()) || initial.quotaThreshold !== null)
  const authId = useId()
  const geminiAuthId = useId()
  const geminiProxyId = useId()
  const keyId = useId()
  const keyHintId = useId()
  const modelsId = useId()
  const agentsId = useId()
  const addressesId = useId()
  const plansId = useId()
  const form = useRef<HTMLFormElement>(null)
  useLayoutEffect(() => { form.current?.closest('.settings-content')?.scrollTo({ top: 0 }) }, [])
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }))
  const endpoints = endpointsOf(draft, canGemini)
  const canFast = useCore((s) => s.rpc?.features.includes('provider-codex-fast') ?? false) && Boolean(endpoints.openai?.responsesUrl)
  const models = modelsOf(draft, canImages)
  const ids = models.map((model) => model.id)
  const servable = AGENT_KINDS.filter((agent) => providerWireFor(endpoints, agent))
  const antigravitySelected = draft.agents.includes('antigravity') && servable.includes('antigravity')
  const unknownAntigravityModels = antigravitySelected
    ? ids.filter((id) => !AGY_BUILTIN_GEMINI_MODELS.has(id.slice(id.lastIndexOf('/') + 1)))
    : []
  const badUrls = urlProblems(draft, canGemini)
  const presetId = draft.preset === 'custom' ? null : draft.preset
  const preset = presetId ? MODEL_PROVIDER_PRESETS[presetId] : null
  const choice = draft.template ?? draft.preset
  // Saved as the preset's own list, core keeps it following the preset (model-providers.ts).
  const followsPreset = preset !== null && sameModels(models, preset.models)
  // An older core keeps a preset's list by its ids alone, and would drop what is edited there.
  const locked = preset !== null && !canList
  const problems = rowProblems(draft.rows)
  const hasEndpoint = Boolean(endpoints.anthropic || endpoints.openai || endpoints.gemini)
  const moved = draft.id !== null && addressesOf(draft, canGemini) !== addressesOf(initial, canGemini)
  const { headers: typedHeaders, bad: badHeaders } = parseProviderHeaders(draft.headers)
  const keyReady = Boolean(draft.apiKey.trim() || (draft.hasKey && !moved))
  const validThreshold = draft.quotaThreshold === null || (draft.quotaThreshold.trim() !== '' && Number.isFinite(Number(draft.quotaThreshold)) && Number(draft.quotaThreshold) >= 0)
  const ready = validThreshold && draft.name.trim() && keyReady && ids.includes(draft.defaultModel) && ids.includes(draft.smallModel)
    && draft.agents.some((agent) => servable.includes(agent)) && badUrls.length === 0 && hasEndpoint && problems.size === 0 && ids.length <= MODEL_LIMIT && !(canExtras && badHeaders.length)
  const canFetch = canList && hasEndpoint && badUrls.length === 0 && keyReady && listing !== 'running'
  const keyNotes = [...(presetId ? presetNotes(presetId) : []), ...(draft.template === 'cliproxyapi' ? [t('ModelProviderSettings.cliProxyNote')] : [])]
  // A long list folds after its first rows; a row to fix, or one just added, always shows.
  const folds = !allRows && draft.rows.length > ROWS_FOLDED_AFTER
  const shownRows = folds ? draft.rows.filter((row, index) => index < ROWS_SHOWN_FOLDED || problems.has(row.key) || row.key === focusKey) : draft.rows
  // Agents that can take it, plus any still ticked that no longer can, so a saved choice never vanishes unseen.
  const agentChoices = AGENT_KINDS.filter((agent) => servable.includes(agent) || draft.agents.includes(agent))
  const quotaMonitor = canQuota && !presetId
  // Something there to fix keeps the part open: a folded mistake would leave save greyed out unexplained.
  const advancedInvalid = (canExtras && badHeaders.length > 0) || (quotaMonitor && !validThreshold)
  const advancedParts = [
    ...(preset ? [t('ModelProviderSettings.addresses')] : []),
    ...(quotaMonitor ? [t('ModelProviderSettings.newApiMonitor')] : []),
    ...(canExtras ? [t('ModelProviderSettings.smallJobs'), t('ModelProviderSettings.headers')] : [])
  ]

  // Picking a preset starts its form over; the key typed so far stays.
  const pick = (next: Choice) => { setDraft((current) => ({ ...draftOfChoice(next), apiKey: current.apiKey })); setPicking(false); setAllRows(false) }
  const setRows = (update: (rows: readonly ModelRow[]) => readonly ModelRow[]) => setDraft((current) => withRows(current, update(current.rows)))
  const setCell = (key: string, patch: Partial<ModelRow>) => setRows((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)))
  const addRow = () => { const row = blankRow(); setFocusKey(row.key); setAllRows(true); setRows((rows) => [...rows, row]) }
  // The preset's models whole, their contexts and efforts too.
  const restorePreset = (entry: NonNullable<typeof preset>) => setRows(() => entry.models.map(rowOf))
  const fetchModels = async () => {
    setListing('running')
    const { gemini: _gemini, ...baseEndpoints } = endpoints
    const result = await perform((rpc) => rpc.call('modelProviders.fetchModels', { id: draft.id, preset: draft.preset, ...(canGemini ? endpoints : baseEndpoints), apiKey: draft.apiKey.trim() || null, ...(canExtras ? { headers: typedHeaders } : {}) }))
    setListing(result ? { result, picked: new Set(result.models.filter((model) => ids.includes(model.id)).map((model) => model.id)), filter: '' } : null)
  }
  const takeListed = (taken: Listing) => {
    setDraft((current) => {
      // What the endpoint tells fills a cell left empty, never one typed.
      return withRows(current, withListedRows(current.rows, taken.result.models, taken.picked))
    })
    setListing(null)
  }
  const save = async (event?: FormEvent) => {
    event?.preventDefault()
    if (!ready || saving) return
    setSaving(true)
    const saved = await perform((rpc) => rpc.call('modelProviders.save', inputOf(draft, canExtras, canImages, canGemini, canQuota)))
    setSaving(false)
    // Tested again only where a test could answer differently: each test is requests the provider sees.
    const retest = draft.id === null || Boolean(draft.apiKey.trim()) || addressesOf(draft, canGemini) !== addressesOf(initial, canGemini) || draft.anthropicAuth !== initial.anthropicAuth
      || draft.geminiAuth !== initial.geminiAuth || draft.geminiProxy !== initial.geminiProxy
      || draft.defaultModel !== initial.defaultModel || draft.smallModel !== initial.smallModel || draft.headers !== initial.headers || draft.smallJobs !== initial.smallJobs
    if (saved) onDone(saved, retest)
  }

  const customAddresses = (
    <>
      <label className="chat-command-field">
        <span>{t('ModelProviderSettings.anthropicUrl')}</span>
        <input className="input mono" value={draft.anthropicUrl} onChange={(event) => set({ anthropicUrl: event.target.value })} placeholder="https://api.example.com/anthropic" spellCheck={false} />
        <span className="chat-command-hint">{t('ModelProviderSettings.anthropicUrlHint')}</span>
      </label>
      {draft.anthropicUrl.trim() && (
        <div className="chat-command-field">
          <span id={authId}>{t('ModelProviderSettings.keyHeader')}</span>
          <Segmented labelId={authId} value={draft.anthropicAuth} options={[{ value: 'auth_token', label: 'Authorization: Bearer' }, { value: 'api_key', label: 'x-api-key' }]} onChange={(anthropicAuth) => set({ anthropicAuth })} />
        </div>
      )}
      {canGemini && (
        <>
          <label className="chat-command-field">
            <span>{t('ModelProviderSettings.geminiUrl')}</span>
            <input className="input mono" value={draft.geminiUrl} onChange={(event) => set({ geminiUrl: event.target.value })} placeholder="https://generativelanguage.googleapis.com" spellCheck={false} />
            <span className="chat-command-hint">{t('ModelProviderSettings.geminiUrlHint')}</span>
          </label>
          {draft.geminiUrl.trim() && (
            <>
              <div className="chat-command-field">
                <span id={geminiAuthId}>{t('ModelProviderSettings.keyHeader')}</span>
                <Segmented labelId={geminiAuthId} value={draft.geminiAuth} options={[{ value: 'api_key', label: 'x-goog-api-key' }, { value: 'auth_token', label: 'Authorization: Bearer' }]} onChange={(geminiAuth) => set({ geminiAuth })} />
              </div>
              <div className="chat-command-field">
                <span id={geminiProxyId}>{t('ModelProviderSettings.geminiProxy')}</span>
                <Segmented labelId={geminiProxyId} value={draft.geminiProxy} options={[{ value: 'follow', label: t('ModelProviderSettings.geminiProxyFollow') }, { value: 'direct', label: t('ModelProviderSettings.geminiProxyDirect') }]} onChange={(geminiProxy) => set({ geminiProxy })} />
                <span className="chat-command-hint">{t('ModelProviderSettings.geminiProxyHint')}</span>
              </div>
            </>
          )}
        </>
      )}
      <label className="chat-command-field">
        <span>{t('ModelProviderSettings.responsesUrl')}</span>
        <input className="input mono" value={draft.responsesUrl} onChange={(event) => set({ responsesUrl: event.target.value })} placeholder="https://api.example.com/v1" spellCheck={false} />
      </label>
      <label className="chat-command-field">
        <span>{t('ModelProviderSettings.chatUrl')}</span>
        <input className="input mono" value={draft.chatUrl} onChange={(event) => set({ chatUrl: event.target.value })} placeholder="https://api.example.com/v1" spellCheck={false} />
        <span className="chat-command-hint">{badUrls.length ? t('ModelProviderSettings.badUrl') : t('ModelProviderSettings.openaiUrlHint')}</span>
      </label>
    </>
  )

  return (
    <form ref={form} className="chat-command-form provider-settings-form" onSubmit={(event) => void save(event)}>
      <div className="settings-section-toolbar provider-form-heading">
        <div><button type="button" className="link-button" onClick={() => onDone(null)}><ArrowLeftIcon />{t('SettingsPage.backToProviders')}</button><h3>{draft.id === null ? t('ModelProviderSettings.add') : draft.name || t('ModelProviderSettings.custom')}</h3></div>
      </div>
      {/* The plan, one line once chosen; a saved provider keeps its plan, changing it would start another. */}
      <div className="provider-plan">
        <div className="provider-plan-chosen">
          <ChoiceMark choice={choice} />
          <span className="provider-plan-name">{choiceName(choice)}</span>
          {presetId && <VerifiedBadge preset={presetId} />}
          <span className="provider-plan-host" title={choiceHint(choice)}>{choiceHint(choice)}</span>
          {draft.id === null && (
            <button type="button" className="link-button" aria-expanded={picking} aria-controls={plansId} onClick={() => setPicking(!picking)}>
              {picking ? t('ModelProviderSettings.hidePlans') : t('ModelProviderSettings.changePlan')}
            </button>
          )}
        </div>
        {draft.id === null && (
          <div id={plansId} className="provider-plan-picker" hidden={!picking}>
            <PresetGrid value={choice} onPick={pick} />
          </div>
        )}
      </div>
      <label className="chat-command-field">
        <span>{t('ChatCommandSettings.name')}</span>
        <input className="input" value={draft.name} onChange={(event) => set({ name: event.target.value })} maxLength={60} autoFocus={draft.id !== null} />
      </label>
      <div className="chat-command-field">
        <div className="provider-field-label">
          <label htmlFor={keyId}>API Key</label>
          <InfoTip text={t('ModelProviderSettings.keyHint')} />
          {preset && <a className="provider-link" href={preset.keyUrl} target="_blank" rel="noreferrer">{t('ModelProviderSettings.getKey')}</a>}
        </div>
        <input id={keyId} className="input mono" aria-label="API Key" aria-describedby={keyHintId} type="password" autoComplete="new-password" value={draft.apiKey} onChange={(event) => set({ apiKey: event.target.value })}
          placeholder={draft.hasKey && !moved ? t('McpSettingsSection.alreadySetLeaveEmptyToKeep') : ''} />
        <div id={keyHintId} className="provider-key-notes">
          {draft.hasKey && moved && !draft.apiKey.trim() && <span className="chat-command-hint warning">{t('ModelProviderSettings.keyAgain')}</span>}
          {keyNotes.map((note) => <span key={note} className="chat-command-hint">{note}</span>)}
        </div>
      </div>
      {!preset && (
        <section className="provider-form-section" aria-labelledby={addressesId}>
          <div className="provider-form-section-head"><h4 id={addressesId}>{t('ModelProviderSettings.addresses')}</h4></div>
          {customAddresses}
        </section>
      )}
      <section className="provider-form-section" aria-labelledby={modelsId}>
        <div className="provider-form-section-head">
          <h4 id={modelsId}>{t('ModelProviderSettings.models')}</h4>
          {ids.length > 0 && <span className="provider-form-section-count">{ids.length}</span>}
          <InfoTip text={preset && followsPreset ? `${t('ModelProviderSettings.modelsHint')} ${t('ModelProviderSettings.modelsFollowPreset')}` : t('ModelProviderSettings.modelsHint')} />
          {canList && <span className="provider-form-section-actions"><button type="button" className="link-button" disabled={!canFetch} title={canFetch ? undefined : t('ModelProviderSettings.fetchModelsNeeds')} onClick={() => void fetchModels()}>{listing === 'running' ? t('ModelProviderSettings.fetchingModels') : t('ModelProviderSettings.fetchModels')}</button></span>}
        </div>
        {listing && listing !== 'running' && <ModelListing listing={listing} current={ids} onChange={setListing} onTake={takeListed} />}
        <div className="provider-model-table" role="table" aria-labelledby={modelsId} data-images={canImages} data-fast={canFast}>
          <div className="provider-model-row provider-model-row-head" role="row">
            {[t('ModelProviderSettings.modelId'), t('ModelProviderSettings.modelLabel'), t('ModelProviderSettings.limitContext'), t('ModelProviderSettings.limitOutput'), t('ModelProviderSettings.efforts'), ...(canFast ? ['Fast'] : []), ...(canImages ? [t('ModelProviderSettings.images')] : [])].map((title) => <span key={title} role="columnheader">{title}</span>)}
            <span role="columnheader" aria-label={t('ModelProviderSettings.removeModel')} />
          </div>
          {shownRows.map((row) => <ModelRowCells key={row.key} row={row} problems={problems.get(row.key) ?? []} locked={locked} images={canImages} fast={canFast} focus={row.key === focusKey}
            onChange={(patch) => setCell(row.key, patch)} onRemove={() => setRows((rows) => rows.filter((each) => each.key !== row.key))} />)}
        </div>
        <div className="provider-model-actions">
          {draft.rows.length > ROWS_FOLDED_AFTER && (
            <button type="button" className="link-button provider-model-more" onClick={() => setAllRows(!allRows)}>
              {folds ? t('ModelProviderSettings.showMoreModels', { count: draft.rows.length - shownRows.length }) : t('ModelProviderSettings.showFewerModels')}
            </button>
          )}
          <button type="button" className="button" disabled={locked} onClick={addRow}><PlusIcon />{t('ModelProviderSettings.addModel')}</button>
          <button type="button" className="link-button" disabled={locked} onClick={() => setPasting(pasting === null ? '' : null)}>{t('ModelProviderSettings.pasteModels')}</button>
          {preset && !followsPreset && <button type="button" className="link-button" onClick={() => restorePreset(preset)}>{t('ModelProviderSettings.restorePresetModels')}</button>}
        </div>
        {pasting !== null && (
          <div className="provider-model-paste">
            <textarea className="input mono mcp-args" rows={4} value={pasting} onChange={(event) => setPasting(event.target.value)} placeholder={t('ModelProviderSettings.pasteHint')} aria-label={t('ModelProviderSettings.pasteModels')} spellCheck={false} autoFocus />
            <div className="plugin-actions">
              <button type="button" className="button ghost" onClick={() => setPasting(null)}>{t('ChatCommandSettings.cancel')}</button>
              <button type="button" className="button primary" disabled={!pasting.trim()} onClick={() => { const text = pasting; setRows((rows) => withPastedRows(rows, text)); setPasting(null); setAllRows(true) }}>{t('ModelProviderSettings.pasteAdd')}</button>
            </div>
          </div>
        )}
        {(problems.size > 0 || ids.length > MODEL_LIMIT) && (
          <span className="chat-command-hint">
            {problems.size > 0 && <span className="warning">{t('ModelProviderSettings.rowsInvalid')}</span>}
            {ids.length > MODEL_LIMIT && <span className="warning"> {t('ModelProviderSettings.tooManyModels', { value1: MODEL_LIMIT })}</span>}
          </span>
        )}
        {unknownAntigravityModels.length > 0 && (
          <span className="chat-command-hint warning">
            {t('ModelProviderSettings.antigravityModelHint', { value1: unknownAntigravityModels.slice(0, 4).join('、') + (unknownAntigravityModels.length > 4 ? '…' : '') })}
          </span>
        )}
        <div className="provider-model-pickers">
          <label className="chat-command-field">
            <span>{t('ModelProviderSettings.defaultModel')}</span>
            <select className="input mono" value={draft.defaultModel} onChange={(event) => set({ defaultModel: event.target.value })}>
              {ids.map((id) => <option key={id} value={id}>{id}</option>)}
            </select>
          </label>
          <label className="chat-command-field">
            <span className="provider-field-label">{t('ModelProviderSettings.smallModel')}{(!canExtras || draft.smallJobs === 'provider') && <InfoTip text={t('ModelProviderSettings.smallModelHint')} />}</span>
            <select className="input mono" value={draft.smallModel} onChange={(event) => set({ smallModel: event.target.value })}>
              {ids.map((id) => <option key={id} value={id}>{id}</option>)}
            </select>
          </label>
        </div>
      </section>
      <section className="provider-form-section" aria-labelledby={agentsId}>
        <div className="provider-form-section-head"><h4 id={agentsId}>{t('ModelProviderSettings.agents')}</h4></div>
        {agentChoices.length > 0 && (
          <span className="mcp-agents">
            {agentChoices.map((agent) => (
              <label key={agent} className="mcp-agent">
                <input type="checkbox" disabled={!servable.includes(agent)} checked={draft.agents.includes(agent) && servable.includes(agent)}
                  onChange={(event) => set({ agents: event.target.checked ? [...draft.agents, agent] : draft.agents.filter((each) => each !== agent) })} />
                {agentLabel(agent)}
              </label>
            ))}
          </span>
        )}
        <UnservableHint servable={servable} custom={draft.preset === 'custom'} canGemini={canGemini} />
      </section>
      {advancedParts.length > 0 && (
        <details open={advancedOpen || advancedInvalid} onToggle={(event) => setAdvancedOpen(event.currentTarget.open)} className="settings-disclosure provider-advanced">
          <summary>{t('ModelProviderSettings.advanced')}<span>{advancedParts.join(' · ')}</span><ChevronDownIcon /></summary>
          {preset && (
            <div className="chat-command-field">
              <span>{t('ModelProviderSettings.addresses')}</span>
              <ul className="provider-endpoints mono">
                {preset.anthropic && <li>{preset.anthropic.baseUrl}<span className="muted"> · Anthropic</span></li>}
                {preset.openai?.responsesUrl && <li>{preset.openai.responsesUrl}<span className="muted"> · Responses</span></li>}
                {preset.openai?.chatUrl && <li>{preset.openai.chatUrl}<span className="muted"> · Chat Completions</span></li>}
              </ul>
            </div>
          )}
          {quotaMonitor && <div className="chat-command-field">
            <label><input type="checkbox" checked={draft.quotaThreshold !== null}
              onChange={(event) => set({ quotaThreshold: event.target.checked ? '50000' : null })} /> {t('ModelProviderSettings.newApiMonitor')}</label>
            {draft.quotaThreshold !== null && <label className="chat-command-field">
              <span>{t('ModelProviderSettings.newApiThreshold')}</span>
              <input className="input mono" type="number" min="0" step="any" required value={draft.quotaThreshold}
                onChange={(event) => set({ quotaThreshold: event.target.value })} />
              <span className="chat-command-hint">{newApiUsageUrl(endpoints)}</span>
            </label>}
          </div>}
          {canExtras && (
            <>
              <div className="chat-command-field">
                <div className="provider-field-label">
                  <label htmlFor={`${keyId}-jobs`}>{t('ModelProviderSettings.smallJobs')}</label>
                  <InfoTip text={t('ModelProviderSettings.smallJobsHint')} />
                </div>
                <select id={`${keyId}-jobs`} className="input" value={draft.smallJobs} onChange={(event) => { const value = SMALL_JOBS.find((each) => each === event.target.value); if (value) set({ smallJobs: value }) }}>
                  {SMALL_JOBS.map((value) => <option key={value} value={value}>{t(SMALL_JOB_LABELS[value])}</option>)}
                </select>
              </div>
              <div className="chat-command-field">
                <div className="provider-field-label">
                  <label htmlFor={`${keyId}-headers`}>{t('ModelProviderSettings.headers')}</label>
                  <InfoTip text={t('ModelProviderSettings.headersHint')} />
                </div>
                <textarea id={`${keyId}-headers`} className="input mono mcp-args" rows={3} value={draft.headers} onChange={(event) => set({ headers: event.target.value })} spellCheck={false} placeholder="User-Agent: my-client/1.0" aria-invalid={badHeaders.length > 0} />
                {badHeaders.length > 0 && <span className="chat-command-hint"><span className="warning">{t('ModelProviderSettings.headersInvalid', { value1: badHeaders.map((each) => each.line).join('、') })}</span></span>}
              </div>
            </>
          )}
        </details>
      )}
      {/* Kept in view at the foot of the scrolling page, so saving never needs a scroll down. */}
      <div className="chat-command-actions provider-form-actions">
        <button type="button" className="button ghost" onClick={() => onDone(null)}>{t('ChatCommandSettings.cancel')}</button>
        <button type="submit" className="button primary" disabled={!ready || saving}>{saving ? t('McpSettingsSection.saving') : t('McpSettingsSection.saveAndTest')}</button>
      </div>
    </form>
  )
}

const WIRE_LABELS: Record<ProviderWire, string> = { anthropic: 'Anthropic', 'openai-responses': 'Responses', 'openai-chat': 'Chat Completions', gemini: 'Gemini API' }

function ProbeResult({ probe }: { probe: ModelProviderProbe | 'running' }) {
  if (probe === 'running') return <p className="settings-row-description" role="status">{t('ModelProviderSettings.testing')}</p>
  return (
    <ul className="provider-checks" role="status">
      {probe.checks.map((check) => (
        <li key={`${check.wire}/${check.model}`} className="provider-check" data-ok={check.ok}>
          <span>{check.ok ? '✓' : '✗'} {WIRE_LABELS[check.wire]} · <span className="mono">{check.model}</span></span>
          <span className="muted">
            {check.ok ? ` · ${check.latencyMs ?? 0} ms` : ` · ${check.status ?? t('ModelProviderSettings.noResponse')}${check.message ? ` · ${check.message}` : ''}`}
          </span>
        </li>
      ))}
      {!probe.ok && <li className="settings-note">{t('ModelProviderSettings.probeFailedHint')}<SupportActions error={probe.checks.filter((check) => !check.ok).map((check) => `${check.wire} · ${check.model}: ${check.status ?? ''} ${check.message ?? ''}`).join('\n')} /></li>}
    </ul>
  )
}

// Only custom providers with New API monitoring enabled support on-demand quota refresh on cores advertising it.
export function canRefreshProviderQuota(provider: Pick<ModelProvider, 'preset' | 'newApiThreshold'>, supported: boolean): boolean {
  return supported && provider.preset === 'custom' && provider.newApiThreshold != null
}


// The one thing a row says beside its name: what stops it first, else how its last test went. A
// passed test names its slowest check, the wait an agent would see at worst.
export function providerStatus(provider: Pick<ModelProvider, 'hasKey'>, probe: ModelProviderProbe | 'running' | undefined): RowStatus {
  if (!provider.hasKey) return { text: t('ModelProviderSettings.noKey'), level: 'warning' }
  if (probe === 'running') return { text: t('ModelProviderSettings.statusTesting'), level: 'progress' }
  if (!probe) return { text: t('ModelProviderSettings.statusUntested'), level: 'muted' }
  if (probe.ok) {
    const latencies = probe.checks.flatMap((check) => (check.latencyMs === null ? [] : [check.latencyMs]))
    return { text: latencies.length ? t('ModelProviderSettings.statusOkLatency', { ms: Math.max(...latencies) }) : t('ModelProviderSettings.statusOk'), level: 'ok' }
  }
  const failed = probe.checks.filter((check) => !check.ok).length
  return {
    text: failed > 0 && failed < probe.checks.length ? t('ModelProviderSettings.statusPartFailed', { failed, total: probe.checks.length }) : t('ModelProviderSettings.statusFailed'),
    level: 'danger'
  }
}

// Two agents by name; more read as a count, every one named in the title and the expanded part.
function agentsShort(agents: readonly AgentKind[]): string {
  return agents.length <= 2 ? agents.map(agentLabel).join(t('ModelProviderSettings.listSeparator')) : t('ModelProviderSettings.agentCount', { count: agents.length })
}

function ProviderRow({ provider, probe, canRefreshQuota, refreshingQuota, onProbe, onRefreshQuota, onEdit }: {
  provider: ModelProvider; probe: ModelProviderProbe | 'running' | undefined; canRefreshQuota: boolean; refreshingQuota: boolean
  onProbe: () => void; onRefreshQuota: () => void; onEdit: () => void
}) {
  const bodyId = useId()
  const [expanded, setExpanded] = useState<boolean | null>(null)
  const [removing, setRemoving] = useState(false)
  const [busy, setBusy] = useState(false)
  const preset = provider.preset === 'custom' ? null : provider.preset
  const status = providerStatus(provider, probe)
  const failed = probe !== undefined && probe !== 'running' && !probe.ok
  // A failed test opens its row, so what the provider answered is in view without asking.
  const open = expanded ?? failed
  const toggle = () => setExpanded(!open)
  const agents = provider.agents.map(agentLabel).join(t('ModelProviderSettings.listSeparator'))
  const remove = async () => {
    setBusy(true)
    try { await perform((rpc) => rpc.call('modelProviders.remove', { id: provider.id })) } finally { setBusy(false) }
  }
  // The row's one action: a key first where there is none, else a test, named again after a failure.
  const action = provider.hasKey
    ? <button type="button" className="button" disabled={busy || probe === 'running'} onClick={onProbe}>{failed ? t('ModelProviderSettings.retest') : t('McpSettingsSection.testConnection')}</button>
    : <button type="button" className="button" disabled={busy} onClick={onEdit}>{t('ModelProviderSettings.addKey')}</button>
  return (
    <div className="agent-item provider-item" data-open={open || undefined}>
      <div className="agent-item-main" onClick={(event) => { if (!(event.target instanceof Element) || !event.target.closest('button, a, input, label')) toggle() }}>
        <ProviderMark preset={provider.preset} />
        <div className="agent-item-text">
          <div className="agent-row-head">
            <span className="settings-row-label">{provider.name}</span>
            <span className="agent-row-version mono" title={`${t('ModelProviderSettings.defaultModel')} ${provider.defaultModel}`}>{provider.defaultModel}</span>
          </div>
          <StatusDot status={status} meta={provider.agents.length > 0 && <span className="provider-item-agents" title={agents}>· {agentsShort(provider.agents)}</span>} />
        </div>
        <div className="agent-item-actions">
          {action}
          <button type="button" className="icon-button agent-item-run" disabled={busy} aria-label={t('ModelProviderSettings.editProvider', { name: provider.name })} title={t('chatTools.edit')} onClick={onEdit}>
            <PencilIcon />
          </button>
          <button
            type="button"
            className="icon-button agent-item-disclosure"
            aria-expanded={open}
            aria-controls={bodyId}
            aria-label={t('ModelProviderSettings.providerDetails', { name: provider.name })}
            title={t('ModelProviderSettings.providerDetails', { name: provider.name })}
            onClick={toggle}
          >
            <ChevronDownIcon />
          </button>
        </div>
      </div>
      <div id={bodyId} className="agent-item-body" hidden={!open}>
        {probe && <ProbeResult probe={probe} />}
        <p className="settings-row-description">{t('ModelProviderSettings.summary', { value1: agents, value2: provider.defaultModel })}</p>
        {provider.newApiThreshold != null && newApiQuotaText(provider.newApiQuota, getLocale() !== 'en').map((line) =>
          <p className="settings-row-description" key={line}>{line}</p>)}
        {canRefreshQuota && (
          <div className="agent-install-actions">
            <button
              type="button"
              className="button provider-quota-refresh"
              data-loading={refreshingQuota || undefined}
              aria-busy={refreshingQuota || undefined}
              aria-label={t(refreshingQuota ? 'ModelProviderSettings.refreshingQuotaAria' : 'ModelProviderSettings.refreshQuotaAria', { value1: provider.name })}
              title={t('ModelProviderSettings.refreshQuotaTitle')}
              disabled={busy || refreshingQuota || !provider.hasKey}
              onClick={onRefreshQuota}
            >
              <RefreshIcon />
              {refreshingQuota ? t('ModelProviderSettings.refreshingQuota') : t('ModelProviderSettings.refreshQuota')}
            </button>
          </div>
        )}
        {preset && (
          <p className="settings-row-description">
            {presetNotes(preset)[0]}
            {' '}<a className="provider-link" href={MODEL_PROVIDER_PRESETS[preset].consoleUrl} target="_blank" rel="noreferrer">{t('ModelProviderSettings.console')}</a>
          </p>
        )}
        {/* Away from the everyday actions, and asked again before it goes. */}
        <div className="agent-install-actions provider-item-remove">
          {removing ? (
            <>
              <span className="settings-row-description">{t('ModelProviderSettings.removeWarning')}</span>
              <button type="button" className="button" disabled={busy} onClick={() => void remove()}>{t('McpSettingsSection.confirmDeletion')}</button>
              <button type="button" className="button ghost" onClick={() => setRemoving(false)}>{t('ChatCommandSettings.cancel')}</button>
            </>
          ) : <button type="button" className="button ghost" disabled={busy} onClick={() => setRemoving(true)}>{t('ModelProviderSettings.remove')}</button>}
        </div>
      </div>
    </div>
  )
}

// Third-party coding plans an agent can be started on in place of its own account. Nothing goes into
// the agents' own configuration; the key stays in Antumi's credentials.
export function ModelProviderSettings() {
  const connected = useCore((s) => s.connection === 'connected')
  const providers = useCore((s) => s.modelProviders)
  const [draft, setDraft] = useState<Draft | null>(null)
  // Added from the list's button: its plan is only the first one, not yet chosen.
  const [choosing, setChoosing] = useState(false)
  const [importing, setImporting] = useState(false)
  const canImport = useCore((s) => s.rpc?.features.includes('cc-switch-import') ?? false)
  const canRefreshQuota = useCore((s) => s.rpc?.features.includes('new-api-quota-refresh') ?? false)
  const refreshingQuotas = useCore((s) => s.refreshingProviderQuotas)
  const accountsSupported = useAccountsSupported()
  const probes = useProviderProbes((state) => state.probes)
  const choosePlanId = useId()

  if (!connected) return <SettingsEmptyState icon={<CloudIcon />} title={t('SettingsPage.providersDisconnected')}>{t('ChatCommandSettings.connectToAntumiCoreToView')}</SettingsEmptyState>
  if (importing && canImport) return <CcSwitchImportSettings onDone={() => setImporting(false)} />
  if (draft) return <ProviderForm key={draft.id ?? 'new'} initial={draft} choosing={choosing} onDone={(saved, retest) => { setDraft(null); if (saved && retest) void probeProvider(saved.id); else if (saved) keepProbe(saved.id, saved.revision - 1, saved.revision) }} />
  const importButton = canImport && (
    <button type="button" className="button" title={t('CcSwitchImport.entryHint')} onClick={() => setImporting(true)}>{t('CcSwitchImport.title')}</button>
  )
  return (
    <div className="provider-settings">
      {providers.length === 0 ? <>
        <SettingsEmptyState icon={<CloudIcon />} title={t('SettingsPage.providerGetStarted')} actions={<>
          <button type="button" className="button" onClick={() => { setChoosing(false); setDraft(draftOfPreset('custom')) }}><PlusIcon />{t('SettingsPage.providerCustomAdd')}</button>
          {importButton}
        </>}>
          {t('SettingsPage.providerEmptyHint')}
        </SettingsEmptyState>
        <section className="provider-start" aria-labelledby={choosePlanId}>
          <h3 id={choosePlanId}>{t('SettingsPage.providerChoosePlan')}</h3>
          <div className="agent-install-cards provider-start-cards">
            {MODEL_PROVIDER_PRESET_IDS.map((preset) => (
              <button type="button" key={preset} className="agent-install-card provider-start-card" onClick={() => { setChoosing(false); setDraft(draftOfPreset(preset)) }}>
                <span className="agent-install-card-head">
                  <ProviderMark preset={preset} />
                  <span className="settings-row-label" title={presetName(preset)}>{presetName(preset)}</span>
                  <VerifiedBadge preset={preset} />
                </span>
                <span className="settings-row-description agent-install-card-description">{MODEL_PROVIDER_PRESETS[preset].agents.map(agentLabel).join(t('ModelProviderSettings.listSeparator'))}</span>
              </button>
            ))}
            {PROVIDER_TEMPLATES.map((template) => (
              <button type="button" key={template} className="agent-install-card provider-start-card" onClick={() => { setChoosing(false); setDraft(draftOfTemplate(template)) }}>
                <span className="agent-install-card-head">
                  <ChoiceMark choice={template} />
                  <span className="settings-row-label">{choiceName(template)}</span>
                </span>
                <span className="settings-row-description agent-install-card-description">{choiceHint(template)}</span>
              </button>
            ))}
          </div>
        </section>
        <div className="provider-account-alternative"><h3>{t('SettingsPage.providerAccountAlternative')}<InfoTip text={t('SettingsPage.providerAccountHint')} /></h3>{accountsSupported && <button type="button" className="link-button" onClick={() => setSettingsOpen(true, 'accounts')}>{t('AgentAccounts.manage')}<ChevronRightIcon /></button>}</div>
      </> : (
        <div className="settings-card provider-list">
          <div className="agent-list-head">
            <span className="agent-list-title">{t('ModelProviderSettings.added')}</span>
            <span className="agent-list-count">{providers.length}</span>
            <InfoTip text={t('ModelProviderSettings.intro')} />
            <span className="provider-list-actions">
              {importButton}
              <button type="button" className="button primary" onClick={() => { setChoosing(true); setDraft(draftOfPreset(MODEL_PROVIDER_PRESET_IDS[0])) }}><PlusIcon />{t('ModelProviderSettings.add')}</button>
            </span>
          </div>
          {providers.map((provider) => (
            <ProviderRow
              key={provider.id}
              provider={provider}
              probe={probes[provider.id]?.revision === provider.revision ? probes[provider.id]?.result : undefined}
              canRefreshQuota={canRefreshProviderQuota(provider, canRefreshQuota)}
              refreshingQuota={refreshingQuotas.includes(provider.id)}
              onProbe={() => void probeProvider(provider.id)}
              onRefreshQuota={() => void refreshModelProviderQuota(provider.id)}
              onEdit={() => { setChoosing(false); setDraft(draftOf(provider)) }}
            />
          ))}
        </div>
      )}
    </div>
  )
}
