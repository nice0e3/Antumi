import { describe, expect, it } from 'vitest'
import { isRetryableEmptyStreamTimeout, isStreamIdleTimeoutText } from './stream-idle-timeout'

const message = 'Request timed out. No data arrived for more than 5 minutes. If a proxy or gateway on your network holds responses until they complete, set CLAUDE_STREAM_IDLE_TIMEOUT_MS above the limit in force (300000 by default, up to 1800000), and API_TIMEOUT_MS at least as high.'

describe('retrying a Claude stream-idle timeout', () => {
  it('recognises the stream-idle timeout, but not ordinary API errors', () => {
    expect(isStreamIdleTimeoutText(message)).toBe(true)
    expect(isStreamIdleTimeoutText('No data arrived for more than 12 minutes')).toBe(true)
    expect(isStreamIdleTimeoutText('API Error: 429 rate limit')).toBe(false)
    expect(isStreamIdleTimeoutText(null)).toBe(false)
  })

  it('only retries a failed turn that produced no output', () => {
    expect(isRetryableEmptyStreamTimeout({ state: 'failed', error: message, usage: { input: 300_000, output: 0 } })).toBe(true)
    expect(isRetryableEmptyStreamTimeout({ state: 'failed', error: message, usage: { input: 300_000, output: 120 } })).toBe(false)
    expect(isRetryableEmptyStreamTimeout({ state: 'failed', error: message, usage: null })).toBe(false)
    expect(isRetryableEmptyStreamTimeout({ state: 'completed', error: message, usage: { input: 1, output: 0 } })).toBe(false)
    expect(isRetryableEmptyStreamTimeout({ state: 'failed', error: 'API Error: 429 rate limit', usage: { input: 1, output: 0 } })).toBe(false)
  })
})
