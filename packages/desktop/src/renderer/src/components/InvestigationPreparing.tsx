import { useState } from 'react'
import type { Conversation } from '@antumi/protocol'
import { perform, useCore } from '../core-store'
import { preparingError } from '../conversation-state'
import { inboxKey } from '../source-inboxes'
import { timeOfDay } from '../labels'
import { t } from '../i18n'
import { Spinner } from './Spinner'

// Where an issue's conversation stands before its agent can start: core fetching the issue, then
// its images; or why that stopped, with a retry.
export function InvestigationPreparing({ conversation }: { conversation: Conversation }) {
  const { preparing, source } = conversation
  const rpc = useCore((s) => s.rpc)
  const inbox = useCore((s) => source && conversation.autoInvestigationId ? s.inboxes[inboxKey(source)] : undefined)
  const [retrying, setRetrying] = useState(false)
  if (!preparing) return null
  const key = source?.key ?? conversation.title
  if (preparing.error !== null) {
    const waiting = inbox?.items.find((item) => item.autoInvestigation?.id === conversation.autoInvestigationId)?.autoInvestigation
    const retryAt = waiting?.status === 'retry-wait' ? waiting.retryAt : null
    const hint = inbox && !inbox.active ? t('InvestigationPreparing.disconnected')
      : inbox?.problem && retryAt !== null ? t('InvestigationPreparing.refreshFailed', { source: source?.name ?? inbox.provider })
      : retryAt !== null && retryAt > Date.now() ? t('InvestigationPreparing.retryAt', { time: timeOfDay(retryAt) })
      : retryAt !== null ? t('InvestigationPreparing.queued') : null
    const retry = async () => {
      setRetrying(true)
      const retried = await perform((client) => client.call('sources.retryInvestigation', { id: conversation.id }))
      if (retried) useCore.setState((s) => ({ conversations: { ...s.conversations, [retried.id]: retried } }))
      setRetrying(false)
    }
    return (
      <div className="chat-initial-error chat-notice" data-level="error" role="alert">
        <span className="chat-initial-error-text" title={preparing.error}>{t('InvestigationPreparing.failed', { key, error: preparingError(preparing) })}</span>
        {hint && <span>{hint}</span>}
        <div className="chat-initial-error-actions">
          <button type="button" className="button ghost" disabled={!rpc || retrying || inbox?.active === false} onClick={() => void retry()}>{t(retryAt !== null ? 'ChatUsageLimit.retryNow' : 'ChatContextMenu.retry')}</button>
        </div>
      </div>
    )
  }
  return (
    <div className="chat-working" role="status">
      <Spinner />
      <span>{preparing.step === 'images'
        ? t('InvestigationPreparing.fetchingImages', { key })
        : t('InvestigationPreparing.fetchingIssue', { key, source: source?.name ?? '' })}</span>
    </div>
  )
}
