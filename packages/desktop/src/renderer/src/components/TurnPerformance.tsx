import { useCallback, useState, type ReactNode } from 'react'
import { agentDescriptor, formatTps, formatTtfb, hasRequestPerformanceDetails, turnAverageTps, turnPerformance, turnPerformanceVisibility, type AgentKind, type ChatItem } from '@antumi/protocol'
import { workedFor } from '../chat-tools'
import { t } from '../i18n'
import { BoltIcon, ChevronDownIcon, ClockIcon, GaugeIcon } from './icons'
import { Popover } from './Popover'

type TurnItem = Extract<ChatItem, { kind: 'turn' }>

export function formatTurnTtfb(ttfbMs: number | null): string {
  return formatTtfb(
    ttfbMs,
    workedFor,
    (seconds) => t('chatTools.s', { value1: seconds }),
    t('ConversationChat.noMetricData')
  )
}

export function formatTurnTps(tps: number | null): string {
  return formatTps(tps, t('ConversationChat.noTpsData'))
}

// In a reply's action bar (collapsible), a narrow chat folds the metrics into the request list:
// styles.css decides that by the chat's own width, so a long chat watches no sizes itself.
export function TurnPerformance({ turn, agent, collapsible = false }: { turn: TurnItem; agent: AgentKind; collapsible?: boolean }) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const capability = agentDescriptor(agent).capabilities.turnMetrics
  const perf = turnPerformance(turn)
  const { visible, showTtfb, showTps } = turnPerformanceVisibility(turn, capability, perf)
  if (!visible) return null
  const hasDetails = hasRequestPerformanceDetails(perf.requests)
  const showTrigger = hasDetails || collapsible
  const tpsValue = [
    formatTurnTps(perf.tps),
    ...(perf.tpsCoverage ? [t('ConversationChat.tpsCoverage', perf.tpsCoverage)] : [])
  ].join(' · ')
  const tpsLabel = t('ConversationChat.tps', { value: tpsValue })
  // The turn's average over the time its requests spent writing: it stays readable where a request's
  // text speed does not, a call mixed with tool or thinking tokens.
  const average = turnAverageTps(turn)
  const averageLabel = average === null ? '' : t('ConversationChat.averageTps', { value: formatTurnTps(average) })
  const summaryParts = [
    ...(showTtfb ? [t('ConversationChat.ttfb', { value: formatTurnTtfb(perf.ttfbMs) })] : []),
    ...(average === null ? [] : [averageLabel]),
    ...(showTps ? [tpsLabel] : [])
  ]

  return (
    <span className="chat-turn-performance" data-collapsible={collapsible || undefined} data-details={hasDetails || undefined}>
      {showTtfb && <Metric icon={<ClockIcon />} value={formatTurnTtfb(perf.ttfbMs)} label={t('ConversationChat.ttfb', { value: formatTurnTtfb(perf.ttfbMs) })} />}
      {average !== null && <Metric icon={<BoltIcon />} value={formatTurnTps(average)} label={averageLabel} />}
      {showTps && <Metric icon={<GaugeIcon />} value={tpsValue} label={tpsLabel} />}
      {showTrigger && (
        <span className="chat-turn-requests-toggle">
          <span className="menu-anchor chat-turn-requests-anchor">
            <button
              type="button"
              className="chat-turn-requests-button"
              aria-haspopup="dialog"
              aria-expanded={open}
              onClick={() => setOpen((current) => !current)}
            >
              {t('ConversationChat.modelRequests', { count: perf.requests.length })}
              <ChevronDownIcon />
            </button>
            {open && (
              <Popover label={t('ConversationChat.modelRequestsLabel')} onClose={close} side="above">
                <div className="chat-turn-requests-popover">
                  <div className="chat-turn-requests-title">
                    <span>{t('ConversationChat.modelRequestsLabel')}</span>
                    {perf.requests.length > 1 && (
                      <span className="chat-turn-requests-summary">{summaryParts.map((part) => <span key={part}>{part}</span>)}</span>
                    )}
                  </div>
                  <table className="chat-turn-requests-table">
                    <tbody>
                      {perf.requests.map((request) => (
                        <tr key={request.index}>
                          <th scope="row" className="chat-turn-request-name">{t('ConversationChat.modelRequestIndex', { index: request.index })}</th>
                          <td className="chat-turn-request-values">
                            {showTtfb && request.ttfbMs !== null && <span>{t('ConversationChat.ttfb', { value: formatTurnTtfb(request.ttfbMs) })}</span>}
                            {showTps && request.tps !== null && <span>{t('ConversationChat.tps', { value: formatTurnTps(request.tps) })}</span>}
                          </td>
                          <td className="chat-turn-request-tokens">{request.reportedOutputTokens !== undefined
                            ? t('ConversationChat.requestOutputTokens', { count: request.reportedOutputTokens })
                            : null}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Popover>
            )}
          </span>
        </span>
      )}
    </span>
  )
}

// An icon in place of the metric's name, which the request list spells out; the name is still
// read aloud and shown on hover.
function Metric({ icon, value, label }: { icon: ReactNode; value: string; label: string }) {
  return (
    <span className="chat-turn-metric" title={label}>
      {icon}
      <span aria-hidden="true">{value}</span>
      <span className="visually-hidden">{label}</span>
    </span>
  )
}
