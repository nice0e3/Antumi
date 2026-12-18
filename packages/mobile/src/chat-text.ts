import { antigravityProviderError, cursorProviderError, formatTokens, formatTps, formatTtfb, hasRequestPerformanceDetails, turnPerformance, turnPerformanceVisibility, type ChatItem, type TurnMetricsCapability } from '@antumi/protocol'
import { locale, t } from './i18n'

// How the chat's own lines read (desktop ConversationChat, chat-notices and ChatUsageLimit), in this
// app's words.

type Turn = Extract<ChatItem, { kind: 'turn' }>
type UsageLimit = Extract<ChatItem, { kind: 'usageLimit' }>

// How long something worked, as a person says it.
export function workedFor(durationMs: number): string {
  const seconds = Math.max(1, Math.round(durationMs / 1000))
  if (seconds < 60) return t('durationSeconds', { seconds })
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return seconds % 60 ? t('durationMinutesSeconds', { minutes, seconds: seconds % 60 }) : t('durationMinutes', { minutes })
  const hours = Math.floor(minutes / 60)
  return minutes % 60 ? t('durationHoursMinutes', { hours, minutes: minutes % 60 }) : t('durationHours', { hours })
}

// A moment as a clock reads it, with the date when it is not today.
export function clock(at: number, now = Date.now()): string {
  const date = new Date(at)
  const time = `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`
  return date.toDateString() === new Date(now).toDateString() ? time : `${t('monthDay', { month: date.getMonth() + 1, day: date.getDate() })}${time}`
}

// How a turn ended, how long it ran and what it took.
export function turnText(item: Turn): string {
  const tokens = !item.usage ? '' : 'total' in item.usage ? t('totalTokens', { count: formatTokens(item.usage.total) }) : ` · ↑ ${formatTokens(item.usage.input)} ↓ ${formatTokens(item.usage.output)}`
  const took = (item.durationMs !== null ? ` · ${workedFor(item.durationMs)}` : '') + tokens
  const why = !item.resumed ? '' : item.resumedBy === 'command' ? t('resumedAfterCommand') : item.resumedBy === 'subagent' ? t('resumedAfterSubagent') : t('autoResumed')
  const error = item.error ? `：${readableNotice(item.error)}` : ''
  if (item.state === 'completed') return t('turnCompleted', { why, took })
  return t(item.state === 'interrupted' ? 'turnInterrupted' : 'turnFailed', { why, took, error })
}

export function formatTurnTtfb(ttfbMs: number | null): string {
  return formatTtfb(
    ttfbMs,
    workedFor,
    (seconds) => t('durationTenthsSeconds', { seconds }),
    t('noMetricData')
  )
}

export function formatTurnTps(tps: number | null): string {
  return formatTps(tps, t('noTpsData'))
}

export function turnPerformanceText(item: Pick<Turn, 'state' | 'requests'>, capability?: TurnMetricsCapability): string {
  return turnMetricValues(item, capability)
    .map(({ metric, value }) => t(metric === 'ttfb' ? 'turnTtfb' : 'turnTps', { value }))
    .join(' · ')
}

// The summary's values without their names, which TurnEnd shows as icons; turnPerformanceText
// spells them out for screen readers.
export function turnMetricValues(item: Pick<Turn, 'state' | 'requests'>, capability?: TurnMetricsCapability): Array<{ metric: 'ttfb' | 'tps'; value: string }> {
  const perf = turnPerformance(item)
  const { visible, showTtfb, showTps } = turnPerformanceVisibility(item, capability, perf)
  if (!visible) return []
  const metrics: Array<{ metric: 'ttfb' | 'tps'; value: string }> = []
  if (showTtfb) metrics.push({ metric: 'ttfb', value: formatTurnTtfb(perf.ttfbMs) })
  if (showTps) {
    const speed = formatTurnTps(perf.tps)
    metrics.push({ metric: 'tps', value: perf.tpsCoverage ? `${speed} · ${t('turnTpsCoverage', perf.tpsCoverage)}` : speed })
  }
  return metrics
}

export function turnRequestLines(item: Pick<Turn, 'state' | 'requests'>, capability?: TurnMetricsCapability): string[] {
  const perf = turnPerformance(item)
  const { visible, showTtfb, showTps } = turnPerformanceVisibility(item, capability, perf)
  if (!visible || !hasRequestPerformanceDetails(perf.requests)) return []
  return perf.requests.map((request) => {
    const parts = [t('turnRequestItem', { index: request.index })]
    if (showTtfb && request.ttfbMs !== null) parts.push(t('turnTtfb', { value: formatTurnTtfb(request.ttfbMs) }))
    if (showTps && request.tps !== null) parts.push(t('turnTps', { value: formatTurnTps(request.tps) }))
    if (request.reportedOutputTokens !== undefined) parts.push(t('requestOutputTokens', { count: request.reportedOutputTokens }))
    return parts.join(' · ')
  })
}

// Claude Code once said when a usage limit lifts only as epoch seconds after a bar; a Cursor
// provider error reads as its summary.
export function readableNotice(text: string): string {
  const uiLocale = locale === 'zh' ? 'zh-CN' : 'en'
  const trimmed = text.trim()
  const provider = cursorProviderError(trimmed, uiLocale) ?? antigravityProviderError(trimmed, uiLocale)
  if (provider && !provider.rest) return provider.summary
  return text.replace(/Claude AI usage limit reached\|(\d{10})/g, (_match, seconds: string) => {
    const at = new Date(Number(seconds) * 1000)
    const time = `${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`
    const date = at.toDateString() === new Date().toDateString() ? '' : t('monthDay', { month: at.getMonth() + 1, day: at.getDate() })
    return t('claudeUsageLimit', { date, time })
  })
}

// What became of a turn the usage limit stopped: when it goes on, or went on.
export function usageLimitText(item: UsageLimit, now = Date.now()): string {
  if (item.rateLimited) return item.resetsAt === null ? t('workbuddyRateLimited') : t('workbuddyRateLimitedUntil', { time: clock(item.resetsAt, now) })
  if (item.status === 'retrying') return t('usageLimitResuming')
  if (item.status === 'continued') return item.continuedAt === null ? t('usageLimitResumed') : t('usageLimitResumedAt', { time: clock(item.continuedAt, now) })
  if (item.status === 'waiting' && item.autoContinue && item.continueAt !== null) return t('usageLimitAutoAt', { time: clock(item.continueAt, now) })
  if (item.resetsAt !== null && item.resetsAt <= now) return t('usageLimitRestored')
  return item.resetsAt === null ? t('usageLimitExhausted') : t('usageLimitResets', { time: clock(item.resetsAt, now) })
}
