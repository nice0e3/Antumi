import { ZodError } from 'zod'
import { t } from './i18n'

export class GitHubResponseError extends Error {
  constructor(readonly status: number, readonly rateLimited: boolean) {
    super(`GitHub HTTP ${status}`)
  }
}

function httpReason(status: number): string {
  if (status === 429) return t('updateRateLimited')
  if (status === 404) return t('updateResourceMissing')
  return t('updateHttpError', { status })
}

export function updateFailure(error: unknown, action: 'updateFailed' | 'updateDownloadFailed'): string {
  const summary = t(action)
  const reason = failureReason(error)
  return reason ? t('updateFailureDetail', { summary, reason }) : summary
}

function failureReason(error: unknown): string | null {
  if (error instanceof GitHubResponseError) return error.rateLimited ? t('updateRateLimited') : httpReason(error.status)
  if (error instanceof SyntaxError || error instanceof ZodError) return t('updateInvalidResponse')
  if (!(error instanceof Error)) return null
  const message = error.message
  // Expo's APK downloader includes HTTP status and native I/O details in its error message.
  const status = /response has status: ([45]\d{2})\b/i.exec(message)?.[1]
  if (status) return httpReason(Number(status))
  if (/\b(?:ENOSPC|no space left on device)\b/i.test(message)) return t('updateDiskFull')
  if (/SSLHandshakeException|SSLPeerUnverifiedException|CertPathValidatorException|certificate verify failed|trust anchor/i.test(message)) return t('updateTlsFailed')
  if (/UnknownHostException|unable to resolve host|\b(?:ENOTFOUND|EAI_AGAIN)\b/i.test(message)) return t('updateDnsFailed')
  if (/SocketTimeoutException|\b(?:timeout|timed out|ETIMEDOUT)\b/i.test(message)) return t('updateTimedOut')
  if (/^fetch failed:|ConnectException|network request failed|network is unreachable|failed to connect|connection reset|connection refused/i.test(message)) return t('updateConnectionFailed')
  return null
}
