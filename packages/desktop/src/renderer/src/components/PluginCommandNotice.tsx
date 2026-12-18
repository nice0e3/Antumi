import { useEffect } from 'react'
import { dismissCommandNotice, usePluginCommandRuns } from '../plugin-command-run'
import { t } from '../i18n'
import { CheckIcon, CloseIcon } from './icons'
import { Spinner } from './Spinner'

const NOTICE_MS = 6_000

// One line for a plugin command: that it is running, wherever the user started it, then what it
// said. Its refusal goes the way of any error (ErrorToast).
export function PluginCommandNotice() {
  const runs = usePluginCommandRuns((state) => state.running)
  const running = Object.values(runs)
  const notice = usePluginCommandRuns((state) => state.notice)
  useEffect(() => {
    if (!notice || running.length > 0) return
    const timer = setTimeout(dismissCommandNotice, NOTICE_MS)
    return () => clearTimeout(timer)
  }, [notice, running.length])
  if (running.length > 0) {
    return <div className="toast plugin-command-toast" role="status" aria-atomic="true">
      <span className="toast-icon" aria-hidden="true"><Spinner /></span>
      <span className="toast-message">{t('PluginCommands.running', { title: running[0] ?? '' })}</span>
    </div>
  }
  if (!notice) return null
  return <div key={notice.id} className="toast plugin-command-toast" role="status" aria-atomic="true">
    <span className="toast-icon" aria-hidden="true"><CheckIcon /></span>
    <span className="toast-message">{notice.text}</span>
    <button type="button" className="icon-button" aria-label={t('BackdropPicker.close')} onClick={dismissCommandNotice}><CloseIcon /></button>
  </div>
}
