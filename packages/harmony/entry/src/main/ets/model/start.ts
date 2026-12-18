import { flagOf, isRecord, recordOrNull, recordsOf, textOf, textOrNull, textsOf } from '../link/json'
import type { JsonValue } from '../link/json'
import type { ChatModel } from './chat'
import type { ModelProvider } from './usage'
import { providerServes } from './usage'
import { serviceTiersOf } from './service-tier'
import { agentModeName } from './agents'
import { modeDescription, modeName } from './chat-text'
import { agentName } from './conversation'
import { say } from './words'

// What a new conversation or a handoff starts with, as the Android app's pickers: an agent the
// computer has ready, in recent projects, and the mode, model and effort it begins in. The agents'
// rules (start modes, setup) are protocol's agent descriptors.

export interface StartModel extends ChatModel {
  isDefault: boolean
  autoMode: boolean
}

interface AgentStart {
  startModes: string[]
  defaultStartMode: string
  bypass: boolean
  autoMode: boolean
  // account, provider or first-use: what it needs before it can run.
  setup: string
}

const AGENTS: Record<string, AgentStart> = {
  claude: { startModes: ['ask', 'acceptEdits', 'plan'], defaultStartMode: 'auto', bypass: true, autoMode: true, setup: 'account' },
  codex: { startModes: ['acceptEdits', 'ask', 'plan', 'readOnly'], defaultStartMode: 'acceptEdits', bypass: true, autoMode: false, setup: 'account' },
  cursor: { startModes: ['ask', 'plan', 'readOnly', 'auto'], defaultStartMode: 'ask', bypass: true, autoMode: true, setup: 'account' },
  opencode: { startModes: ['ask', 'acceptEdits', 'plan', 'readOnly'], defaultStartMode: 'ask', bypass: true, autoMode: false, setup: 'provider' },
  pi: { startModes: ['ask', 'acceptEdits', 'plan', 'readOnly'], defaultStartMode: 'ask', bypass: true, autoMode: false, setup: 'provider' },
  dsh: { startModes: ['ask', 'acceptEdits', 'plan', 'readOnly'], defaultStartMode: 'ask', bypass: true, autoMode: false, setup: 'provider' },
  antigravity: { startModes: ['ask', 'acceptEdits'], defaultStartMode: 'ask', bypass: true, autoMode: true, setup: 'first-use' },
  zcode: { startModes: ['ask', 'acceptEdits', 'plan', 'readOnly'], defaultStartMode: 'ask', bypass: true, autoMode: true, setup: 'account' },
  kimi: { startModes: ['ask', 'plan', 'auto'], defaultStartMode: 'ask', bypass: true, autoMode: true, setup: 'account' },
  gemini: { startModes: ['ask', 'acceptEdits', 'plan'], defaultStartMode: 'ask', bypass: true, autoMode: false, setup: 'account' },
  codebuddy: { startModes: ['ask', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'fullAccess'], defaultStartMode: 'ask', bypass: true, autoMode: true, setup: 'account' },
  codearts: { startModes: ['ask', 'acceptEdits', 'plan', 'readOnly'], defaultStartMode: 'ask', bypass: true, autoMode: false, setup: 'account' },
  trae: { startModes: ['acceptEdits', 'plan', 'auto'], defaultStartMode: 'acceptEdits', bypass: true, autoMode: true, setup: 'account' },
  omp: { startModes: ['ask', 'acceptEdits', 'plan', 'readOnly'], defaultStartMode: 'ask', bypass: true, autoMode: false, setup: 'provider' },
  hermes: { startModes: ['ask', 'acceptEdits', 'auto'], defaultStartMode: 'ask', bypass: false, autoMode: true, setup: 'account' },
  mcode: { startModes: ['ask', 'auto'], defaultStartMode: 'ask', bypass: true, autoMode: true, setup: 'account' },
  workbuddy: { startModes: ['ask', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'fullAccess'], defaultStartMode: 'ask', bypass: true, autoMode: true, setup: 'account' },
  qoder: { startModes: ['ask', 'acceptEdits', 'auto'], defaultStartMode: 'ask', bypass: true, autoMode: true, setup: 'account' },
  qodercn: { startModes: ['ask', 'acceptEdits', 'auto'], defaultStartMode: 'ask', bypass: true, autoMode: true, setup: 'account' },
  kiro: { startModes: ['ask', 'acceptEdits'], defaultStartMode: 'ask', bypass: false, autoMode: false, setup: 'account' },
  openclaw: { startModes: ['ask'], defaultStartMode: 'ask', bypass: false, autoMode: false, setup: 'account' }
}

export const AGENT_ORDER = ['claude', 'codex', 'cursor', 'opencode', 'pi', 'dsh', 'antigravity', 'zcode', 'kimi', 'gemini', 'codebuddy', 'codearts', 'trae', 'omp', 'hermes', 'workbuddy', 'mcode', 'qoder', 'qodercn', 'kiro', 'openclaw']

// The modes an agent starts in with this model: its own, auto where the model takes it, then
// bypass where the agent has one (protocol's startModes).
export function startModes(agent: string, model: StartModel | null, nativeDshPresets = false): string[] {
  if (agent === 'dsh' && nativeDshPresets) return ['workspace-write', 'read-only', 'plan', 'danger-full-access']
  const known = AGENTS[agent]
  if (known === undefined) return ['ask']
  const out = known.startModes.slice()
  if (model !== null && model.autoMode && known.autoMode && out.indexOf('auto') < 0) out.push('auto')
  if (known.bypass) out.push('bypass')
  return out
}

export function defaultStartMode(agent: string, offered: string[]): string {
  const known = AGENTS[agent]
  if (known === undefined) return offered.length > 0 ? offered[0] : 'ask'
  if (agent === 'dsh' && offered.includes('workspace-write')) return 'workspace-write'
  return offered.indexOf(known.defaultStartMode) >= 0 ? known.defaultStartMode : known.startModes[0]
}

// The agents the computer can run now, in the order the desktop lists them: installed and working,
// and signed in, on a provider that serves them, or ready to sign in on first use, as
// protocol's agentReadiness counts ready, unknown-auth and authorize-on-use. disabled: those the
// user turned off on the computer, which are not offered.
export function readyAgents(environment: JsonValue | undefined, providers: ModelProvider[], disabled: string[] = []): string[] | null {
  const record = recordOrNull(environment)
  if (record === null) return null
  const checks = new Map<string, Record<string, JsonValue>>()
  for (const check of recordsOf(record['checks'])) {
    const tool = textOrNull(check['tool'])
    if (tool !== null) checks.set(tool, check)
  }
  const out: string[] = []
  for (const agent of AGENT_ORDER) {
    const check = checks.get(agent)
    const known = AGENTS[agent]
    if (check === undefined || known === undefined || disabled.indexOf(agent) >= 0) continue
    const status = textOf(check['status'], 'missing')
    if (status !== 'ok' || textOrNull(check['problem']) !== null) continue
    const signedIn = check['signedIn']
    if (signedIn === true) {
      out.push(agent)
      continue
    }
    if (providers.some((provider: ModelProvider) => providerServes(provider, agent))) {
      out.push(agent)
      continue
    }
    if (known.setup === 'first-use' || signedIn === null) out.push(agent)
  }
  return out
}

export function parseCatalog(value: JsonValue | undefined): StartModel[] | null {
  const record = recordOrNull(value)
  if (record === null) return null
  const out: StartModel[] = []
  for (const model of recordsOf(record['models'])) {
    const id = textOrNull(model['id'])
    // A model a stage runs under another name is never offered to a new chat.
    if (id === null || flagOf(model['unlisted'])) continue
    out.push({
      id: id,
      label: textOf(model['label'], id),
      description: textOrNull(model['description']),
      efforts: textsOf(model['efforts']),
      serviceTiers: serviceTiersOf(model['serviceTiers']),
      isDefault: flagOf(model['isDefault']),
      autoMode: flagOf(model['autoMode'])
    })
  }
  return out
}

export function defaultModel(models: StartModel[]): StartModel | null {
  return models.find((model: StartModel) => model.isDefault) ?? (models.length > 0 ? models[0] : null)
}

// Whether a project is a git repo, from projects.branches; null when the computer cannot say.
export function isGit(value: JsonValue | undefined): boolean | null {
  return isRecord(value) && typeof value['git'] === 'boolean' ? value['git'] : null
}

// How a new conversation or task's mode was settled, as the Android app's start-permission.ts.
// fallbackFrom: the computer's default mode where this agent does not offer it (once its models
// are read, where they decide) and the agent's own default stands in.
export interface StartModeChoice {
  mode: string
  fallbackFrom: string | null
}

// Whether offering the mode waits on the agent's models, as auto does where only some models take
// it (protocol's needsCatalogForMode): no fallback is told before they are read.
function needsCatalogForMode(agent: string, mode: string | null): boolean {
  const known = AGENTS[agent]
  return mode === 'auto' && known !== undefined && known.autoMode && known.startModes.indexOf('auto') < 0
}

// The page's own pick, then a handed-off conversation's mode, then the computer's default (a new
// ordinary chat's; a task passes none), then the agent's own default.
export function resolveStartMode(agent: string, offered: string[], picked: string | null, from: string | null, defaultMode: string | null, loading: boolean): StartModeChoice {
  if (picked !== null && offered.indexOf(picked) >= 0) return { mode: picked, fallbackFrom: null }
  if (from !== null && offered.indexOf(from) >= 0) return { mode: from, fallbackFrom: null }
  const base = defaultStartMode(agent, offered)
  if (defaultMode !== null && picked === null) {
    if (offered.indexOf(defaultMode) >= 0) return { mode: defaultMode, fallbackFrom: null }
    return { mode: base, fallbackFrom: loading && needsCatalogForMode(agent, defaultMode) ? null : defaultMode }
  }
  return { mode: base, fallbackFrom: null }
}

// The tone of the line under the mode: waiting where the default could not be had, danger where it
// lets the agent do anything, else muted (the new page shows a muted one only in the mode's sheet).
export function modeNoteTone(choice: StartModeChoice): string {
  if (choice.fallbackFrom !== null) return 'waiting'
  return choice.mode === 'bypass' || choice.mode === 'fullAccess' || choice.mode === 'danger-full-access' ? 'danger' : 'muted'
}

export interface ModeNote {
  text: string
  // waiting, danger or muted (modeNoteTone)
  tone: string
}

// What the picked mode means, and why it is not the computer's default where it could not be had.
export function modeNote(agent: string, choice: StartModeChoice): ModeNote {
  const description = modeDescription(agent, choice.mode)
  const tone = modeNoteTone(choice)
  if (choice.fallbackFrom === null) return { text: description ?? '', tone: tone }
  const requested = agentModeName(choice.fallbackFrom)
  const text = description !== null
    ? say('default_permission_fallback_with_description', requested, agentName(agent), modeName(agent, choice.mode), description)
    : say('default_permission_fallback', requested, agentName(agent), modeName(agent, choice.mode))
  return { text: text, tone: tone }
}
