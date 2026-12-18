import { useEffect, useRef, useState } from 'react'
import { t } from '../i18n'
import { useOccludesBrowser } from '../browser-occlusion'
import { submitCloseConfirm, useCloseConfirmOpen, useCloseConfirmSubmitting } from '../close-behavior'

// Split like ConfirmDialog so useOccludesBrowser runs only while the close prompt is mounted.
export function CloseConfirmDialog() {
  const open = useCloseConfirmOpen()
  return open ? <CloseConfirmForm /> : null
}

function CloseConfirmForm() {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const primary = useRef<HTMLButtonElement>(null)
  const submitting = useCloseConfirmSubmitting()
  const [remember, setRemember] = useState(false)

  useEffect(() => {
    dialog.current?.showModal()
    primary.current?.focus()
    return () => dialog.current?.close()
  }, [])

  return (
    <dialog
      ref={dialog}
      className="modal confirm-dialog"
      aria-labelledby="close-confirm-title"
      aria-describedby="close-confirm-body"
      onCancel={(event) => {
        event.preventDefault()
        void submitCloseConfirm('cancel', false)
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) void submitCloseConfirm('cancel', false)
      }}
    >
      <form
        className="confirm-dialog-body"
        onSubmit={(event) => {
          event.preventDefault()
          void submitCloseConfirm('tray', remember)
        }}
      >
        <div className="confirm-dialog-text">
          <h2 id="close-confirm-title">{t('CloseConfirm.title')}</h2>
          <p id="close-confirm-body">{t('CloseConfirm.description')}</p>
          <label className="confirm-dialog-option">
            <input
              type="checkbox"
              checked={remember}
              disabled={submitting}
              onChange={(event) => setRemember(event.target.checked)}
            />
            {t('CloseConfirm.remember')}
          </label>
        </div>
        <footer className="confirm-dialog-footer">
          <button type="button" className="button" disabled={submitting} onClick={() => void submitCloseConfirm('cancel', false)}>
            {t('CloseConfirm.cancel')}
          </button>
          <button type="button" className="button" disabled={submitting} onClick={() => void submitCloseConfirm('quit', remember)}>
            {t('CloseConfirm.quit')}
          </button>
          <button ref={primary} type="submit" className="button primary" autoFocus disabled={submitting}>
            {t('CloseConfirm.minimizeToTray')}
          </button>
        </footer>
      </form>
    </dialog>
  )
}
