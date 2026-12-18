import { beforeEach, describe, expect, it, vi } from 'vitest'
import { t } from './i18n'
import { updateFailure } from './update-failure'
import { checkForUpdate } from './updates'

const { fetch } = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }))
vi.mock('expo/fetch', () => ({ fetch }))
vi.mock('expo-application', () => ({ nativeApplicationVersion: '1.2.0' }))
vi.mock('expo-device', () => ({ supportedCpuArchitectures: ['arm64-v8a'] }))
vi.mock('./storage', () => ({ loadUpdateCheck: vi.fn(), saveUpdateCheck: vi.fn() }))

beforeEach(() => fetch.mockReset())

describe('Android update failures', () => {
  it.each([
    [new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } }), t('updateRateLimited')],
    [new Response(null, { status: 403 }), t('updateHttpError', { status: 403 })],
    [new Response(null, { status: 503 }), t('updateHttpError', { status: 503 })],
    [new Response('<html></html>'), t('updateInvalidResponse')]
  ])('explains the release check failure', async (response, reason) => {
    fetch.mockResolvedValue(response)
    await expect(checkForUpdate().catch((error) => updateFailure(error, 'updateFailed'))).resolves.toBe(
      t('updateFailureDetail', { summary: t('updateFailed'), reason })
    )
  })

  it.each([
    ['Unable to download a file: response has status: 404', t('updateResourceMissing')],
    ['java.net.UnknownHostException: Unable to resolve host "github.com"', t('updateDnsFailed')],
    ['java.net.SocketTimeoutException: timeout', t('updateTimedOut')],
    ['javax.net.ssl.SSLHandshakeException: certificate rejected', t('updateTlsFailed')],
    ['TypeError: Network request failed', t('updateConnectionFailed')],
    ['write failed: ENOSPC (No space left on device)', t('updateDiskFull')]
  ])('shows only the recognized reason for %s', (message, reason) => {
    expect(updateFailure(new Error(message), 'updateDownloadFailed')).toBe(
      t('updateFailureDetail', { summary: t('updateDownloadFailed'), reason })
    )
  })

  it('keeps unrecognized native details out of the UI', () => {
    expect(updateFailure(new Error('Unexpected file error with a local path'), 'updateDownloadFailed')).toBe(t('updateDownloadFailed'))
  })
})
