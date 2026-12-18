import { useEffect, useRef, useState } from 'react'
import { dismissError } from '../core-store'
import { t } from '../i18n'
import { briefError, useStartReportOffer } from '../start-report'
import { CloseIcon, WarningIcon } from './icons'
import { StartReportButton } from './StartReportButton'

export const ERROR_TOAST_DURATION_MS = 3_000

export function scheduleErrorToastDismiss(dismiss: () => void, durationMs = ERROR_TOAST_DURATION_MS) {
  let remaining = durationMs
  let started = Date.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  const pause = () => {
    if (timer === undefined) return
    clearTimeout(timer)
    timer = undefined
    remaining = Math.max(0, remaining - (Date.now() - started))
  }
  const resume = () => {
    if (timer !== undefined) return
    started = Date.now()
    timer = setTimeout(dismiss, remaining)
  }
  resume()
  return { pause, resume, cancel: pause }
}

export function ErrorToast({ message }: { message: string }) {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const countdown = useRef<ReturnType<typeof scheduleErrorToastDismiss> | null>(null)
  const report = useStartReportOffer((offer) => offer?.error === message ? offer.conversationId : null)
  useEffect(() => {
    const next = scheduleErrorToastDismiss(dismissError)
    countdown.current = next
    return next.cancel
  }, [message])
  // Gone with the toast, so the same words from another error later offer nothing.
  useEffect(() => () => useStartReportOffer.setState(null, true), [])
  // One that offers a failed start's report stays until closed, for the user to get to it.
  useEffect(() => {
    if (hovered || focused || report) countdown.current?.pause()
    else countdown.current?.resume()
  }, [message, hovered, focused, report])

  return (
    <div className="toast error-toast" role="alert" aria-atomic="true"
      onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)} onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) }}>
      <span className="toast-icon" aria-hidden="true"><WarningIcon /></span>
      <span className="toast-message" title={report ? message : undefined}>{report ? briefError(message) : message}</span>
      {report && <StartReportButton conversationId={report} error={message} />}
      <button type="button" className="icon-button" aria-label={t('BackdropPicker.close')} onClick={dismissError}><CloseIcon /></button>
    </div>
  )
}
