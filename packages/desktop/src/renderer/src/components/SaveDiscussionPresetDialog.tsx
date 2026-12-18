import { useEffect, useId, useRef, useState } from 'react'
import { DiscussionPresetName, type Discussion } from '@antumi/protocol'
import { useOccludesBrowser } from '../browser-occlusion'
import { closeSaveDiscussionPreset, dismissError, useCore } from '../core-store'
import { DISCUSSION_FORMATS } from '../discussion-formats'
import { saveDiscussionPresetFromDiscussion } from '../discussions'
import { t } from '../i18n'
import { CloseIcon } from './icons'
import { DiscussionMemberMark } from './DiscussionMemberMark'

export function SaveDiscussionPresetDialog({ discussion }: { discussion: Discussion }) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const titleId = useId()
  const descriptionId = useId()
  const nameId = useId()
  const noteId = useId()

  const [name, setName] = useState(() => discussion.title.slice(0, 200))
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    nameInput.current?.focus()
    nameInput.current?.select()
    dismissError()
    return () => element?.close()
  }, [])

  const close = () => {
    if (busy) return
    dismissError()
    dialog.current?.close()
    closeSaveDiscussionPreset()
  }

  const submit = async () => {
    const parsedName = DiscussionPresetName.safeParse(name)
    if (!parsedName.success) {
      setError(t('DiscussionPresets.nameRequired'))
      nameInput.current?.focus()
      return
    }
    setBusy(true)
    setError(null)
    const saved = await saveDiscussionPresetFromDiscussion(discussion.id, parsedName.data, description.trim())
    setBusy(false)
    if (!saved) {
      const failure = useCore.getState().error
      dismissError()
      setError(failure ?? t('DiscussionPresets.checkConfig'))
      return
    }
    dialog.current?.close()
    closeSaveDiscussionPreset()
  }

  const format = discussion.format
  const roundsText = format === 'research'
    ? null
    : t(format === 'review' ? 'DiscussionPresets.revisionsShort' : 'DiscussionPresets.roundsShort', { rounds: discussion.maxRounds })

  return (
    <dialog
      ref={dialog}
      className="modal save-discussion-preset-dialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => { event.preventDefault(); close() }}
      onClick={(event) => { if (event.target === event.currentTarget) close() }}
    >
      <form className="modal-body" onSubmit={(event) => { event.preventDefault(); void submit() }}>
        <header className="modal-header">
          <h2 id={titleId}>{t('SaveDiscussionPreset.title')}</h2>
          <button type="button" className="icon-button modal-close" aria-label={t('BackdropPicker.close')} disabled={busy} onClick={close}>
            <CloseIcon />
          </button>
        </header>
        <p id={descriptionId} className="discussion-preset-dialog-hint muted">{t('SaveDiscussionPreset.hint')}</p>
        <div className="discussion-preset-dialog-summary">
          <div className="discussion-preset-dialog-meta">
            <span className="squad-tag">{t('DiscussionPresets.metaSummary', { count: discussion.members.length, format: DISCUSSION_FORMATS[format].label })}</span>
            {roundsText && <span className="squad-tag">{roundsText}</span>}
            {discussion.anonymous && <span className="squad-tag">{t('DiscussionDraft.anonymousShort')}</span>}
          </div>
          <div className="squad-card-members">
            {discussion.members.map((member) => (
              <span
                key={member.id}
                className="squad-card-member"
                data-lead={member.id === discussion.chairId || undefined}
                title={[member.name, member.model, member.role].filter(Boolean).join(' · ')}
              >
                <DiscussionMemberMark member={member} />
                {member.name}
              </span>
            ))}
          </div>
        </div>
        <div className="modal-field">
          <label className="modal-label" htmlFor={nameId}>{t('DiscussionPresets.nameLabel')}</label>
          <input
            ref={nameInput}
            id={nameId}
            className="input modal-input"
            value={name}
            maxLength={200}
            required
            disabled={busy}
            placeholder={t('DiscussionPresets.namePlaceholder')}
            onChange={(event) => { setName(event.target.value); setError(null) }}
          />
        </div>
        <div className="modal-field">
          <label className="modal-label" htmlFor={noteId}>
            {t('DiscussionPresets.descriptionLabel')} <span className="modal-optional">({t('Squads.optional')})</span>
          </label>
          <input
            id={noteId}
            className="input modal-input"
            value={description}
            maxLength={2000}
            disabled={busy}
            placeholder={t('DiscussionPresets.descriptionPlaceholder')}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
        {error && <p className="modal-error" role="alert">{error}</p>}
        <footer className="modal-footer">
          <button type="button" className="button ghost" disabled={busy} onClick={close}>{t('ChatCommandSettings.cancel')}</button>
          <button type="submit" className="button primary modal-submit" disabled={busy}>
            {busy ? t('SaveDiscussionPreset.saving') : t('SaveDiscussionPreset.save')}
          </button>
        </footer>
      </form>
    </dialog>
  )
}
