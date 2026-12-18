import { flagOf, numberOf, numberOrNull, recordOrNull, recordsOf, textOf, textOrNull, textsOf } from '../link/json'
import type { JsonValue } from '../link/json'
import { clock } from './chat-text'
import { say } from './words'

// Each agent's usage limits on the computer (protocol's usage.ts), and how the phone words them,
// as the Android app's quota strip does.

export interface UsageWindow {
  // session, weekly, monthly or daily
  kind: string
  model: string | null
  usedPercent: number
  resetsAt: number | null
}

export interface AgentUsage {
  agent: string
  account: string
  // ok, signed-out or error
  status: string
  windows: UsageWindow[]
  plan: string | null
  updatedAt: number
}

export const USAGE_WINDOW_KINDS = ['session', 'weekly', 'monthly', 'daily']
// Two missed polls: numbers older than this are shown with when they were read.
export const QUOTA_STALE_MS = 30 * 60000

export function parseUsage(value: JsonValue | undefined): AgentUsage | null {
  const record = recordOrNull(value)
  if (record === null) return null
  const agent = textOrNull(record['agent'])
  if (agent === null) return null
  const windows: UsageWindow[] = []
  for (const window of recordsOf(record['windows'])) {
    const kind = textOf(window['kind'], '')
    if (USAGE_WINDOW_KINDS.indexOf(kind) < 0) continue
    windows.push({
      kind: kind,
      model: textOrNull(window['model']),
      usedPercent: Math.min(100, Math.max(0, numberOf(window['usedPercent'], 0))),
      resetsAt: numberOrNull(window['resetsAt'])
    })
  }
  const status = textOf(record['status'], 'ok')
  return {
    agent: agent,
    account: textOf(record['account'], ''),
    status: status === 'signed-out' || status === 'error' ? status : 'ok',
    windows: windows,
    plan: textOrNull(record['plan']),
    updatedAt: numberOf(record['updatedAt'], 0)
  }
}

// The window that binds first: closest to its cap, among those every model shares and that have
// not started over. null when there is nothing to judge by.
export function tightestWindow(usage: AgentUsage, now: number): UsageWindow | null {
  if (usage.status === 'signed-out') return null
  let tightest: UsageWindow | null = null
  for (const window of usage.windows) {
    if (window.model !== null || (window.resetsAt !== null && window.resetsAt <= now)) continue
    if (tightest === null || window.usedPercent > tightest.usedPercent) tightest = window
  }
  return tightest
}

// normal, warning (from 60%) or critical (from 80%), as on the desktop.
export function usageLevel(usedPercent: number): string {
  return usedPercent >= 80 ? 'critical' : usedPercent >= 60 ? 'warning' : 'normal'
}

export function windowName(window: UsageWindow): string {
  const period = window.kind === 'session' ? say('quota_session') : window.kind === 'daily' ? say('quota_daily') : window.kind === 'monthly' ? say('quota_monthly') : say('quota_weekly')
  return window.model !== null ? `${window.model} ${period}` : period
}

// Within a day as how long is left, further off as when; compact keeps to how long, in days.
export function resetText(window: UsageWindow, now: number, compact: boolean): string {
  if (window.resetsAt === null) return ''
  const minutes = Math.ceil((window.resetsAt - now) / 60000)
  if (minutes <= 0) return say('quota_resetting')
  if (minutes < 60) return say('quota_resets_in', say('duration_minutes', minutes))
  if (minutes < 24 * 60) return say('quota_resets_in', say('duration_hours', Math.floor(minutes / 60)))
  if (compact) return say('quota_resets_in', say('duration_days', Math.floor(minutes / (24 * 60))))
  return say('quota_resets_at', clock(window.resetsAt, now))
}

export function usedText(window: UsageWindow): string {
  return window.usedPercent >= 100 ? say('quota_spent') : say('quota_used', Math.round(window.usedPercent))
}

export function percentText(window: UsageWindow): string {
  return window.usedPercent >= 100 ? say('quota_spent') : `${Math.round(window.usedPercent)}%`
}

export function stale(usage: AgentUsage, now: number): boolean {
  return usage.status === 'error' || now - usage.updatedAt > QUOTA_STALE_MS
}

// A model provider as the phone sees it (protocol's ModelProvider, never a key): which agents it
// serves, over which wires, and whether it has a key to use.
export interface ModelProvider {
  id: string
  name: string
  agents: string[]
  anthropic: boolean
  openaiChat: boolean
  openaiResponses: boolean
  gemini: boolean
  hasKey: boolean
}

export function parseProvider(value: JsonValue | undefined): ModelProvider | null {
  const record = recordOrNull(value)
  if (record === null) return null
  const id = textOrNull(record['id'])
  if (id === null) return null
  const openai = recordOrNull(record['openai'])
  return {
    id: id,
    name: textOf(record['name'], id),
    agents: textsOf(record['agents']),
    anthropic: recordOrNull(record['anthropic']) !== null,
    openaiChat: openai !== null && textOrNull(openai['chatUrl']) !== null,
    openaiResponses: openai !== null && textOrNull(openai['responsesUrl']) !== null,
    gemini: recordOrNull(record['gemini']) !== null,
    hasKey: flagOf(record['hasKey'])
  }
}

// The wires each agent takes a provider over (its descriptor's capabilities.modelProviders).
const AGENT_WIRES: Record<string, string[]> = {
  claude: ['anthropic'],
  codex: ['openai-responses'],
  opencode: ['openai-chat', 'openai-responses', 'anthropic'],
  pi: ['openai-chat', 'openai-responses', 'anthropic'],
  dsh: ['openai-chat', 'openai-responses', 'anthropic'],
  zcode: ['anthropic', 'openai-chat', 'openai-responses'],
  antigravity: ['gemini'],
  workbuddy: ['openai-chat']
}

export function agentTakesProviders(agent: string): boolean {
  return (AGENT_WIRES[agent] ?? []).length > 0
}

// Whether the provider can run the agent: set to serve it, with a key, over a wire it takes.
export function providerServes(provider: ModelProvider, agent: string): boolean {
  if (!provider.hasKey || provider.agents.indexOf(agent) < 0) return false
  for (const wire of AGENT_WIRES[agent] ?? []) {
    if (wire === 'anthropic' && provider.anthropic) return true
    if (wire === 'openai-chat' && provider.openaiChat) return true
    if (wire === 'openai-responses' && provider.openaiResponses) return true
    if (wire === 'gemini' && provider.gemini) return true
  }
  return false
}

const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']

// A reasoning effort as the desktop names it; one it has no name for shows as the agent says it.
export function effortName(effort: string): string {
  return EFFORTS.indexOf(effort) >= 0 ? say(`effort_${effort}`) : effort
}

// What a level that works differently from a deeper think says under its name; the rest say nothing.
export function effortDetail(effort: string): string | null {
  return effort === 'persistent' ? say('effort_persistent_hint') : null;
}
