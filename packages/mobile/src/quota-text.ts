import { newApiQuotaText, quotaVerdict, usageAccount, type AgentKind, type AgentUsage, type ModelProvider, type ProviderPlanUsage, type QuotaReading, type QuotaVerdict, type UsageWindow } from '@antumi/protocol'
import { clock } from './chat-text'
import { locale, t } from './i18n'
import { agentName } from './labels'

// How the phone words usage limits (desktop usage-format and AgentQuota), in this app's words.

export function windowName(window: UsageWindow): string {
  const period = t(window.kind === 'session' ? 'quotaSession' : window.kind === 'daily' ? 'quotaDaily' : window.kind === 'monthly' ? 'quotaMonthly' : 'quotaWeekly')
  return window.model ? `${window.model} ${period}` : period
}

// Within a day as how long is left, further off as when; `compact` keeps to how long, in days.
export function resetText(window: UsageWindow, now = Date.now(), compact = false): string {
  if (window.resetsAt === null) return ''
  const minutes = Math.ceil((window.resetsAt - now) / 60_000)
  if (minutes <= 0) return t('quotaResetting')
  if (minutes < 60) return t('quotaResetsIn', { when: t('durationMinutes', { minutes }) })
  if (minutes < 24 * 60) return t('quotaResetsIn', { when: t('durationHours', { hours: Math.floor(minutes / 60) }) })
  if (compact) return t('quotaResetsIn', { when: t('durationDays', { days: Math.floor(minutes / (24 * 60)) }) })
  return t('quotaResetsAt', { time: clock(window.resetsAt, now) })
}

export function usedText(window: UsageWindow): string {
  return window.usedPercent >= 100 ? t('quotaSpent') : t('quotaUsed', { percent: Math.round(window.usedPercent) })
}

// The agents worth a word, each with the window that binds it first; one signed out or not read
// yet says nothing rather than guessing.
export function shownQuotas(usage: readonly AgentUsage[] | null, now = Date.now()): { usage: AgentUsage; verdict: QuotaVerdict & { window: UsageWindow } }[] {
  return (usage ?? []).flatMap((each) => {
    const verdict = quotaVerdict(each, now)
    return verdict.window ? [{ usage: each, verdict: { ...verdict, window: verdict.window } }] : []
  })
}

export function hasPlanUsage(provider: ModelProvider): provider is ModelProvider & { planUsage: ProviderPlanUsage } {
  const plan = provider.planUsage
  return plan !== undefined && plan.status !== 'signed-out' && (plan.windows.length > 0 || plan.status === 'error')
}

// A plan's own reading wins: an older core still polls New API on a preset, which only fails there.
export function hasNewApiQuota(provider: ModelProvider): boolean {
  return provider.newApiThreshold != null && provider.planUsage === undefined
}

export function quotaProviders(providers: readonly ModelProvider[]): ModelProvider[] {
  return providers.filter((provider) => hasPlanUsage(provider) || hasNewApiQuota(provider))
}

export type ShownProviderPlan = { provider: ModelProvider; planUsage: ProviderPlanUsage; window: UsageWindow | null }

export function shownProviderPlans(providers: readonly ModelProvider[], now = Date.now()): ShownProviderPlan[] {
  return providers.flatMap((provider): ShownProviderPlan[] => {
    if (!hasPlanUsage(provider)) return []
    const verdict = quotaVerdict(provider.planUsage, now)
    if (verdict.window || provider.planUsage.status === 'error') {
      return [{ provider, planUsage: provider.planUsage, window: verdict.window }]
    }
    return []
  })
}

// One line of the 我的 tab per agent account or provider: its tightest window, else what it has to
// say; target is what the quota screen opens on.
export type QuotaRow = { target: string; name: string; agent: AgentKind | null; window: UsageWindow | null; error: string | null; lines: string[] }

export function quotaRows(usage: readonly AgentUsage[] | null, providers: readonly ModelProvider[], now = Date.now()): QuotaRow[] {
  const agents = shownQuotas(usage, now).map(({ usage: each, verdict }): QuotaRow => {
    const account = usageAccount(each)
    return {
      target: `${each.agent}/${account}`, agent: each.agent, window: verdict.window, error: null, lines: [],
      name: each.account && each.account !== 'default' ? `${agentName(each.agent)} · ${each.account}` : agentName(each.agent)
    }
  })
  const plans = shownProviderPlans(providers, now).map(({ provider, planUsage, window }): QuotaRow => ({
    target: `provider/${provider.id}`, name: provider.name, agent: null, window, error: planErrorText(planUsage), lines: []
  }))
  const balances = providers.filter(hasNewApiQuota).map((provider): QuotaRow => ({
    target: `provider/${provider.id}`, name: provider.name, agent: null, window: null, error: null, lines: newApiQuotaText(provider.newApiQuota, locale === 'zh')
  }))
  return [...agents, ...plans, ...balances]
}

export function planErrorText(planUsage: ProviderPlanUsage): string | null {
  if (planUsage.status !== 'error') return null
  return planUsage.error === 'auth-expired' ? t('quotaKeyRejected') : t('quotaRefreshFailed')
}

// For the agent or provider about to be started: said only once a cap is reached.
export function exhaustedText(usage: QuotaReading | undefined, model: string | null, now = Date.now()): string | null {
  const verdict = quotaVerdict(usage, now, model)
  if (verdict.state !== 'exhausted' || !verdict.window) return null
  const window = windowName(verdict.window)
  return verdict.window.resetsAt === null ? t('quotaExhausted', { window }) : t('quotaExhaustedResets', { window, time: clock(verdict.window.resetsAt, now) })
}
