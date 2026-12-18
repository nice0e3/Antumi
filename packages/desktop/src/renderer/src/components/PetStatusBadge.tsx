import { t } from '../i18n'
import type { CompanionSummary } from '../pet-companion-state'
import { CheckIcon, CodeIcon, HelpIcon, LockIcon, PauseIcon, SquadIcon, WarningIcon } from './icons'
import './pet-companion.css'

export function PetStatusBadge({ summary, dnd, reduced }: {
  summary: CompanionSummary
  dnd: boolean
  reduced: boolean
}) {
  if (dnd) {
    return (
      <span className="pet-status-badge" data-tone="muted" title={t('Pet.stateDnd')}>
        <PauseIcon />
        {summary.waitingCount > 0 && <span>{summary.waitingCount}</span>}
      </span>
    )
  }
  if (summary.state === 'awaiting_approval') {
    return (
      <span className="pet-status-badge" data-tone="warning" data-animated={!reduced || undefined} title={t('Pet.stateAwaitingApproval')}>
        <LockIcon />
        <span>{Math.max(1, summary.waitingCount)}</span>
      </span>
    )
  }
  if (summary.state === 'awaiting_input') {
    return (
      <span className="pet-status-badge" data-tone="warning" data-animated={!reduced || undefined} title={t('Pet.stateAwaitingInput')}>
        <HelpIcon />
        <span>{Math.max(1, summary.waitingCount)}</span>
      </span>
    )
  }
  if (summary.state === 'failed') {
    return (
      <span className="pet-status-badge" data-tone="danger" title={t('Pet.stateFailed')}>
        <WarningIcon />
        {summary.failedCount > 1 && <span>{summary.failedCount}</span>}
      </span>
    )
  }
  if (summary.state === 'collaborating') {
    return (
      <span className="pet-status-badge" data-tone="running" data-animated={!reduced || undefined} title={t('Pet.stateCollaborating', { count: Math.max(1, summary.collaboratingCount) })}>
        <span className="pet-status-pulse" aria-hidden="true" />
        <SquadIcon />
        <span>×{Math.max(2, summary.collaboratingCount)}</span>
      </span>
    )
  }
  if (summary.state === 'tool_running') {
    return (
      <span className="pet-status-badge" data-tone="running" data-animated={!reduced || undefined} title={summary.activeTool ? t('Pet.stateToolRunningNamed', { tool: summary.activeTool }) : t('Pet.stateToolRunning')}>
        <span className="pet-status-pulse" aria-hidden="true" />
        <CodeIcon />
      </span>
    )
  }
  if (summary.state === 'thinking') {
    return (
      <span className="pet-status-badge" data-tone="running" data-animated={!reduced || undefined} title={t('Pet.stateThinking')}>
        <span className="pet-status-dots" aria-hidden="true"><span /><span /><span /></span>
      </span>
    )
  }
  if (summary.state === 'completed' && summary.unreadCount > 0) {
    return (
      <span className="pet-status-badge" data-tone="done" title={t('Pet.stateCompleted')}>
        <CheckIcon />
        {summary.unreadCount > 1 && <span>{summary.unreadCount}</span>}
      </span>
    )
  }
  return null
}
