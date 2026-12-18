import { useEffect, useState } from 'react'
import { showError } from '../core-store'
import { t } from '../i18n'
import { startReportText } from '../start-report'

// Copies the report of a failed start for a bug report, and says so for a moment.
export function StartReportButton({ conversationId, error }: { conversationId: string; error: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(await startReportText(conversationId, error))
      setCopied(true)
    } catch {
      showError(t('fileActions.copyFailedTryAgain'))
    }
  }
  return (
    <button type="button" className="button ghost" title={t('StartReport.hint')} onClick={() => void copy()}>
      {copied ? t('BranchStatus.copied') : t('StartReport.copy')}
    </button>
  )
}
