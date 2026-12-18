import { t } from '../i18n'
import type { PetNoticeEvent } from '../pet-events'
import { CheckIcon, CloseIcon, HelpIcon, LockIcon, WarningIcon } from './icons'
import './pet-companion.css'

function eventIcon(kind: PetNoticeEvent['kind']) {
  switch (kind) {
    case 'permission': return <LockIcon />
    case 'awaiting_input': return <HelpIcon />
    case 'completed': return <CheckIcon />
    case 'failed': return <WarningIcon />
  }
}

export function PetEventToast({
  event,
  onOpen,
  onDismiss
}: {
  event: PetNoticeEvent
  onOpen(): void
  onDismiss(): void
}) {
  return (
    <div className="pet-event-toast" role="status" data-kind={event.kind} data-pet-interactive>
      <span className="pet-event-icon" aria-hidden="true">{eventIcon(event.kind)}</span>
      <button type="button" className="pet-event-content" onClick={onOpen}>
        <span className="pet-event-title" title={event.title}>{event.title}</span>
        <span className="pet-event-body">{event.body}</span>
      </button>
      <button
        type="button"
        className="pet-bubble-dismiss"
        aria-label={t('Pet.dismiss')}
        title={t('Pet.dismiss')}
        onClick={onDismiss}
      >
        <CloseIcon />
      </button>
    </div>
  )
}
