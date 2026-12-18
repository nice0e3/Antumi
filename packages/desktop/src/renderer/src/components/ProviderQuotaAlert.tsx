import { useEffect, useRef, useState } from 'react'
import { quotaAlertText, type QuotaAlert } from '@antumi/protocol'
import { clearProviderQuotaAlerts, dismissProviderQuotaAlert, setSettingsOpen, useCore } from '../core-store'
import { getLocale, t } from '../i18n'
import { usePreferences } from '../preferences'
import { scheduleErrorToastDismiss } from './ErrorToast'
import { CheckIcon, CloseIcon, WarningIcon } from './icons'

export const QUOTA_RESTORED_DURATION_MS = 6_000

// Restored alerts clear on their own; low and exhausted stay in the status bar until acknowledged
// or inspected, so New API alerts stay visible in-app even while the built-in browser is open.
// Dismissing one shows the next still waiting.
function ProviderQuotaAlertPill({ alert, onView }: { alert: QuotaAlert; onView: () => void }) {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const countdown = useRef<ReturnType<typeof scheduleErrorToastDismiss> | null>(null)
  const restored = alert.level === 'restored'
  const onDismiss = () => dismissProviderQuotaAlert(alert.id)
  useEffect(() => {
    if (!restored) return
    const next = scheduleErrorToastDismiss(() => dismissProviderQuotaAlert(alert.id), QUOTA_RESTORED_DURATION_MS)
    countdown.current = next
    return () => {
      next.cancel()
      countdown.current = null
    }
  }, [alert.id, restored])
  useEffect(() => {
    if (!restored) return
    if (hovered || focused) countdown.current?.pause()
    else countdown.current?.resume()
  }, [alert.id, restored, hovered, focused])

  const { title, body } = quotaAlertText(alert, getLocale() !== 'en')
  const fullText = `${title} · ${body}`
  return (
    <span
      className="provider-quota-alert"
      data-level={alert.level}
      role={restored ? 'status' : 'alert'}
      aria-atomic="true"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) }}
    >
      <button
        type="button"
        className="provider-quota-alert-open"
        title={fullText}
        aria-label={`${fullText} · ${t('EnvironmentNotice.view')}`}
        onClick={onView}
      >
        <span className="provider-quota-alert-icon" aria-hidden="true">
          {restored ? <CheckIcon /> : <WarningIcon />}
        </span>
        <span className="provider-quota-alert-text">
          <strong>{title}</strong>
          {' · '}
          {body}
        </span>
      </button>
      <button
        type="button"
        className="provider-quota-alert-dismiss"
        aria-label={t('BackdropPicker.close')}
        title={t('BackdropPicker.close')}
        onClick={onDismiss}
      >
        <CloseIcon />
      </button>
    </span>
  )
}

export function ProviderQuotaAlert() {
  const alerts = useCore((s) => s.providerQuotaAlerts)
  const alert = alerts.at(-1)
  const settingsOpen = useCore((s) => s.settingsOpen)
  const settingsSection = useCore((s) => s.settingsSection)
  const quotaAdvice = usePreferences((s) => s.quotaAdvice)
  const viewingProviders = settingsOpen && settingsSection === 'model-providers'

  useEffect(() => {
    if (alerts.length > 0 && (viewingProviders || !quotaAdvice)) clearProviderQuotaAlerts()
  }, [alerts, viewingProviders, quotaAdvice])

  if (alert?.target.kind !== 'provider' || !quotaAdvice || viewingProviders) return null

  return (
    <ProviderQuotaAlertPill
      key={alert.id}
      alert={alert}
      onView={() => {
        clearProviderQuotaAlerts()
        setSettingsOpen(true, 'model-providers')
      }}
    />
  )
}
