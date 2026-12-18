import type { ReactNode } from 'react'
import { openOverview } from '../core-store'
import { t } from '../i18n'
import { ArrowLeftIcon, CloseIcon } from './icons'

export function AgentsPageHeader({ title, description, back, actions, closeDisabled }: {
  title: string
  description?: ReactNode
  // labelled: the back button says where it goes, for a step back that is not plainly "back".
  back?: { label: string; disabled?: boolean; labelled?: boolean; onClick(): void }
  actions?: ReactNode
  closeDisabled?: boolean
}) {
  return <header className="worktrees-header agents-page-header">
    {back && (back.labelled
      ? <button type="button" className="button ghost agents-page-back" disabled={back.disabled} onClick={back.onClick}><ArrowLeftIcon />{back.label}</button>
      : <button type="button" className="tool-button" aria-label={back.label} data-tooltip={back.label} disabled={back.disabled} onClick={back.onClick}><ArrowLeftIcon /></button>)}
    <div className="worktrees-heading"><h2>{title}</h2>{description && <p className="muted">{description}</p>}</div>
    {actions}
    <button type="button" className="tool-button" aria-label={t('BackdropPicker.close')} data-tooltip={t('BackdropPicker.close')} disabled={closeDisabled} onClick={openOverview}><CloseIcon /></button>
  </header>
}
