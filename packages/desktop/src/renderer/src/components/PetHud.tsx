import type { PetEdge } from '../../../shared/desktop-pet'
import type { ActionableTarget } from '../attention'
import { t, useLocale } from '../i18n'
import type { CompanionSessionEntry, CompanionSummary } from '../pet-companion-state'
import { AgentIcon, BellIcon, CloseIcon, GearIcon, LockIcon, PauseIcon, PlusIcon, PopInIcon, PopOutIcon } from './icons'
import './pet-companion.css'

function sessionStateLabel(entry: CompanionSessionEntry): string {
  switch (entry.state) {
    case 'awaiting_approval': return t('Pet.stateAwaitingApproval')
    case 'awaiting_input': return t('Pet.stateAwaitingInput')
    case 'failed': return t('Pet.stateFailed')
    case 'collaborating': return entry.activityText || t('Pet.hudTeamBadge')
    case 'tool_running': return entry.toolName ? t('Pet.stateToolRunningNamed', { tool: entry.toolName }) : t('Pet.stateToolRunning')
    case 'thinking': return entry.activityText || t('Pet.stateThinking')
    case 'completed': return entry.unread ? t('Pet.hudUnread') : t('Pet.stateCompleted')
    case 'idle': return t('Pet.stateIdle')
  }
}

export function PetHud({
  summary,
  mode,
  dnd,
  miniEdge,
  onOpenTarget,
  onDismissFailure,
  onOpenPermission,
  onOpenMain,
  onNewConversation,
  onToggleDnd,
  onToggleMini,
  onOpenSettings,
  onClose
}: {
  summary: CompanionSummary
  mode: 'in-app' | 'desktop'
  dnd: boolean
  miniEdge: PetEdge | null
  onOpenTarget(target: ActionableTarget): void
  onDismissFailure?(conversationId: string, failureKeys: readonly string[]): void
  onOpenPermission(): void
  onOpenMain(): void
  onNewConversation(): void
  onToggleDnd(): void
  onToggleMini?(): void
  onOpenSettings(): void
  onClose(): void
}) {
  useLocale((s) => s.locale)
  return (
    <section className="pet-hud" data-pet-interactive aria-label={t('Pet.hudTitle')}>
      <header className="pet-hud-header">
        <div className="pet-hud-heading">
          <span className="pet-hud-title">{t('Pet.hudTitle')}</span>
          <span className="pet-hud-pills">
            {summary.activeCount > 0 && (
              <span className="pet-hud-pill" data-tone="running">{t('Pet.hudActiveCount', { count: summary.activeCount })}</span>
            )}
            {summary.waitingCount > 0 && (
              <span className="pet-hud-pill" data-tone="warning">{t('Pet.hudPendingCount', { count: summary.waitingCount })}</span>
            )}
            {summary.failedCount > 0 && (
              <span className="pet-hud-pill" data-tone="danger">{t('Pet.hudFailedCount', { count: summary.failedCount })}</span>
            )}
            {dnd && (
              <span className="pet-hud-pill" data-tone="muted">{t('Pet.stateDnd')}</span>
            )}
          </span>
        </div>
        <div className="pet-hud-actions">
          <button
            type="button"
            className="pet-hud-icon-btn"
            aria-pressed={dnd}
            aria-label={t('Pet.menuToggleDnd')}
            title={t('Pet.menuToggleDnd')}
            onClick={onToggleDnd}
          >
            {dnd ? <PauseIcon /> : <BellIcon />}
          </button>
          {mode === 'desktop' && onToggleMini && (
            <button
              type="button"
              className="pet-hud-icon-btn"
              aria-pressed={miniEdge !== null}
              aria-label={miniEdge ? t('Pet.menuExitMini') : t('Pet.menuEnterMini')}
              title={miniEdge ? t('Pet.menuExitMini') : t('Pet.menuEnterMini')}
              onClick={onToggleMini}
            >
              {miniEdge ? <PopOutIcon /> : <PopInIcon />}
            </button>
          )}
          <button
            type="button"
            className="pet-hud-icon-btn"
            aria-label={t('Pet.menuOpenSettings')}
            title={t('Pet.menuOpenSettings')}
            onClick={onOpenSettings}
          >
            <GearIcon />
          </button>
          <button
            type="button"
            className="pet-hud-icon-btn"
            aria-label={t('Pet.dismiss')}
            title={t('Pet.dismiss')}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
      </header>

      {summary.pendingQueue.length > 0 && (
        <div className="pet-hud-pending-banner">
          <LockIcon />
          <span className="pet-hud-pending-text">{t('Pet.hudPendingBanner', { count: summary.pendingQueue.length })}</span>
          <button type="button" className="pet-hud-pending-btn" onClick={onOpenPermission}>
            {t('Pet.hudHandleNow')}
          </button>
        </div>
      )}

      <div className="pet-hud-list" role="list">
        {summary.sessions.length === 0 ? (
          <div className="pet-hud-empty">
            <p>{t('Pet.hudEmpty')}</p>
            <p className="pet-hud-empty-hint">{t('Pet.hudEmptyHint')}</p>
          </div>
        ) : (
          summary.sessions.map((entry) => {
            const stateText = sessionStateLabel(entry)
            const kindBadge = entry.isSquad ? (entry.squadName ?? t('Pet.hudTeamBadge')) : entry.isTask ? t('Pet.hudTaskBadge') : null
            const failureKeys = entry.state === 'failed' ? entry.failureKeys : undefined
            const canDismiss = Boolean(onDismissFailure && failureKeys && failureKeys.length > 0)
            return (
              <div
                key={entry.conversationId}
                role="listitem"
                className="pet-hud-row"
                data-state={entry.state}
                data-dismissible={canDismiss || undefined}
              >
                <button
                  type="button"
                  className="pet-hud-row-main"
                  onClick={() => onOpenTarget(entry.target)}
                >
                  <span className="pet-hud-agent-ring" data-state={entry.state} aria-hidden="true">
                    <AgentIcon agent={entry.agent} />
                  </span>
                  <span className="pet-hud-row-body">
                    <span className="pet-hud-row-top">
                      <span className="pet-hud-row-title" title={entry.title}>{entry.title}</span>
                      {kindBadge && <span className="pet-hud-row-kind">{kindBadge}</span>}
                    </span>
                    <span className="pet-hud-row-meta">
                      <span className="pet-hud-row-agent">{entry.agentName}</span>
                      <span className="pet-hud-row-sep" aria-hidden="true">/</span>
                      <span className="pet-hud-row-project" title={entry.projectPath ?? undefined}>
                        {entry.projectName ?? t('Pet.hudManagedWorkspace')}
                      </span>
                    </span>
                  </span>
                  <span className="pet-hud-row-state" data-state={entry.state} title={entry.activityText ?? stateText}>
                    <span className="pet-hud-state-dot" aria-hidden="true" />
                    <span className="pet-hud-row-state-text">{stateText}</span>
                  </span>
                </button>
                {canDismiss && failureKeys && (
                  <button
                    type="button"
                    className="pet-hud-row-dismiss"
                    aria-label={t('Pet.hudDismissFailureFor', { title: entry.title })}
                    title={t('Pet.hudDismissFailure')}
                    onClick={() => onDismissFailure?.(entry.conversationId, failureKeys)}
                  >
                    <CloseIcon />
                  </button>
                )}
              </div>
            )
          })
        )}
      </div>

      <footer className="pet-hud-footer">
        <button type="button" className="pet-hud-footer-btn" onClick={onNewConversation}>
          <PlusIcon />
          <span>{t('Pet.hudNewSession')}</span>
        </button>
        {mode === 'desktop' && (
          <button type="button" className="pet-hud-footer-btn" onClick={onOpenMain}>
            <PopInIcon />
            <span>{t('Pet.hudOpenMain')}</span>
          </button>
        )}
      </footer>
    </section>
  )
}
