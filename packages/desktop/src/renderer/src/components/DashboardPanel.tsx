import { getLocale, localized, t, tr } from '../i18n'
import { lazy, Suspense, useCallback, useMemo, useState } from 'react'
import { AGENT_KINDS, TASK_STATUSES, type AgentKind } from '@antumi/protocol'
import { useCore } from '../core-store'
import { DASHBOARD_RANGES, type DashboardRange } from '../dashboard-model'
import { STATUS_LABEL } from '../labels'
import { percent } from '../stat-format'
import { ActivityHeatmap } from './ActivityHeatmap'
import { DailyBars } from './DailyBars'
import { DashboardKpis } from './DashboardKpis'
import { SmallModelStats } from './SmallModelStats'
import { UsageDays } from './UsageDays'
import { AgentUsage, TokenMix } from './UsageRings'
import { UsageAccounts, UsageModels, useAccountName } from './UsageTables'
import { agentLabel } from '../labels'
import { agentShares, mergeAccountDrill, mergeModelDrill, sameDrill, useDashboardReport, type UsageDrill } from '../usage-report'
import { AgentIcon, RefreshIcon } from './icons'
import { ModelBreakdown } from './ModelBreakdown'
import { Segmented } from './SettingsControls'
import { StatusIcon } from './StatusIcon'

// Loaded when first drawn: it brings the Markdown renderer, which a page of figures need not.
const PluginOverviewCards = lazy(() => import('./PluginOverviewCards').then((module) => ({ default: module.PluginOverviewCards })))

const SOURCE_OPTIONS = localized(() => [
  { value: 'all', label: t('UsageAnalytics.all') }, { value: 'antumi', label: 'Antumi' }, { value: 'external', label: t('UsageAnalytics.external') }
] as const)
const RANGE_OPTIONS = localized(() => DASHBOARD_RANGES.map((range) => ({ value: String(range), label: t('DashboardPanel.days', { range }) })))
const reportTime = (at: number) => new Intl.DateTimeFormat(getLocale(), { hour: '2-digit', minute: '2-digit', hour12: false }).format(at)

// What the tasks are now: the range does not apply, a task has no history of its statuses.
function TaskStatuses() {
  const tasks = useCore((s) => s.tasks)
  const all = Object.values(tasks)
  const counts = TASK_STATUSES.map((status) => ({ status, count: all.filter((task) => task.status === status).length }))
  return (
    <section className="dashboard-panel" aria-labelledby="dashboard-statuses">
      <header className="dashboard-panel-header">
        <h3 id="dashboard-statuses">{t('DashboardPanel.taskStatus')}</h3>
        <span className="dashboard-panel-note">{tr('DashboardPanel.totalNow', { value1: all.length })}</span>
      </header>
      {all.length === 0 ? (
        <p className="dashboard-empty muted">{t('DashboardPanel.noTasksYet')}</p>
      ) : (
        <>
          <div className="dashboard-status-bar" aria-hidden="true">
            {counts.map(({ status, count }) => count > 0 && <span key={status} data-status={status} style={{ flexGrow: count }} />)}
          </div>
          <ul className="dashboard-status-list">
            {counts.map(({ status, count }) => (
              <li key={status}>
                <StatusIcon status={status} decorative />
                <span>{STATUS_LABEL[status]}</span>
                <span className="dashboard-status-count">{count}</span>
                <span className="dashboard-status-share muted">{percent(count, all.length)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

// What an agent's page is narrowed to further: one of its models or accounts.
function DrillChip({ drill, onClear }: { drill: UsageDrill; onClear: () => void }) {
  const name = useAccountName()
  if (drill.agent === undefined || (drill.account === undefined && drill.model === undefined)) return null
  const parts = [...(drill.account !== undefined ? [name(drill.agent, drill.account, drill.identity)] : []), ...(drill.model !== undefined ? [drill.model ?? t('UsageAnalytics.unknownModel')] : [])]
  return (
    <span className="dashboard-drill">
      {parts.join(' · ')}
      <button type="button" className="button ghost" onClick={onClear}>{t('UsageAnalytics.clearFilters')}</button>
    </span>
  )
}

// All, or one agent by its logo; the agents are those the range used, in a fixed order so a logo stays put.
function AgentSwitch({ agents, value, onChange }: { agents: readonly AgentKind[]; value: AgentKind | undefined; onChange: (agent: AgentKind | undefined) => void }) {
  const shown = AGENT_KINDS.filter((agent) => agents.includes(agent) || agent === value)
  if (shown.length < 2 && value === undefined) return null
  return (
    <div className="segmented dashboard-agents" role="radiogroup" aria-label={t('UsageRings.byAgent')}>
      <button type="button" role="radio" aria-checked={value === undefined} onClick={() => onChange(undefined)}>{t('UsageAnalytics.all')}</button>
      {shown.map((agent) => (
        <button key={agent} type="button" role="radio" aria-checked={agent === value} aria-label={agentLabel(agent)} data-tooltip={agentLabel(agent)} onClick={() => onChange(agent)}>
          <AgentIcon agent={agent} />
        </button>
      ))}
    </div>
  )
}

// The overview's 统计: the days before, as its 现在 is the work at hand.
export function DashboardPanel() {
  const [range, setRange] = useState<DashboardRange>(7)
  const [drill, setDrill] = useState<UsageDrill>({})
  const updateDrill = useCallback((next: UsageDrill) => setDrill((current) => (sameDrill(current, next) ? current : next)), [])
  const { usageSupported, snapshot, statsError, loading, scanning, refresh } = useDashboardReport(range, drill)
  const spent = snapshot?.usage ?? null
  const days = snapshot ? snapshot.stats.days.slice(-snapshot.range) : []
  const empty = snapshot !== null && snapshot.stats.days.every((day) => day.runs === 0 && day.turns === 0 && (day.quickRequests ?? 0) === 0)
  const agents = useMemo(() => agentShares(spent?.models ?? []), [spent])
  const busy = loading || scanning || spent?.scan.running === true
  return (
    <div className="dashboard-stats">
      <div className="dashboard-toolbar">
        <p className="muted">{snapshot && t('DashboardPanel.updated', { value1: reportTime(snapshot.at) })}</p>
        <DrillChip drill={drill} onClear={() => updateDrill({ source: drill.source, agent: drill.agent })} />
        {usageSupported && (
          <>
            <AgentSwitch agents={snapshot?.usedAgents ?? []} value={drill.agent} onChange={(agent) => updateDrill({ source: drill.source, agent })} />
            <Segmented
              labelId="dashboard-source"
              value={drill.source ?? 'all'}
              options={SOURCE_OPTIONS}
              onChange={(value) => updateDrill({ ...drill, source: value === 'all' ? undefined : value })}
            />
            <span id="dashboard-source" hidden>{t('UsageAnalytics.source')}</span>
          </>
        )}
        <Segmented
          labelId="dashboard-range"
          value={String(range)}
          options={RANGE_OPTIONS}
          onChange={(value) => setRange(DASHBOARD_RANGES.find((option) => String(option) === value) ?? 7)}
        />
        <span id="dashboard-range" hidden>{t('DashboardPanel.timeRange')}</span>
        <button type="button" className="tool-button" aria-label={t('DashboardPanel.scanAndRefresh')} data-tooltip={t('DashboardPanel.scanAndRefresh')} disabled={busy} onClick={() => void refresh()}>
          <span className="dashboard-refresh" data-loading={busy || undefined}><RefreshIcon /></span>
        </button>
      </div>
      {snapshot === null ? (
        <p className="dashboard-empty muted" role="status">{t(statsError ? 'DashboardPanel.failed' : 'DashboardPanel.loading')}</p>
      ) : (
        <div className="dashboard-grid" aria-busy={loading || undefined}>
          {statsError && <p className="dashboard-empty muted" role="status">{t('DashboardPanel.failed')}</p>}
          {empty && !statsError && !snapshot.usageError && !spent?.totals.requests && (
            <p className="dashboard-empty dashboard-empty-all muted">{t('DashboardPanel.noRunHistoryYetCompletedTaskRunsConversation')}</p>
          )}
          {snapshot.usageError && !spent && <p className="dashboard-empty muted" role="status">{t('UsageAnalytics.failed')}</p>}
          <div className="dashboard-row dashboard-row-wide">
            <DashboardKpis stats={snapshot.stats} days={days} range={snapshot.range} usage={spent} usageSupported={usageSupported} />
            {spent && <UsageDays days={spent.days} range={snapshot.range} />}
          </div>
          {spent && (
            <div className="dashboard-row">
              <TokenMix totals={spent.totals} />
              <AgentUsage agents={agents} totals={spent.totals} onPick={(agent) => updateDrill({ source: drill.source, agent })} />
            </div>
          )}
          <div className="dashboard-row dashboard-row-wide">
            <DailyBars days={days} />
            <TaskStatuses />
          </div>
          {spent && (
            <div className="dashboard-row dashboard-row-wide">
              <UsageModels report={spent} drill={snapshot.drill} onDrill={(next) => setDrill((current) => {
                const merged = mergeModelDrill(current, next)
                return sameDrill(current, merged) ? current : merged
              })} />
              <UsageAccounts report={spent} drill={snapshot.drill} onDrill={(next) => setDrill((current) => {
                const merged = mergeAccountDrill(current, next)
                return sameDrill(current, merged) ? current : merged
              })} />
            </div>
          )}
          <ModelBreakdown models={snapshot.stats.models} />
          {snapshot.stats.smallModels && <SmallModelStats stats={snapshot.stats.smallModels} />}
          <ActivityHeatmap days={snapshot.stats.days} />
        </div>
      )}
      <Suspense fallback={null}><PluginOverviewCards /></Suspense>
    </div>
  )
}
