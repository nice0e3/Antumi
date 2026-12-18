import { describe, expect, it } from 'vitest'
import { RpcError } from '@antumi/protocol'
import { z } from 'zod'
import { t } from './i18n'
import { requestFailure } from './request-failure'

describe('mobile request failures', () => {
  it('shows a short compatibility message instead of raw validation issues', () => {
    const result = z.object({ agent: z.enum(['codex']) }).safeParse({ agent: 'future-agent' })
    if (result.success) throw new Error('expected invalid response')
    expect(requestFailure(result.error)).toBe(t('incompatibleResponse'))
    expect(requestFailure(result.error)).not.toContain('invalid_value')
  })

  it('preserves the message for a request answered on another device', () => {
    expect(requestFailure(new RpcError('already answered', -32000, 'chat-request-gone'))).toBe(t('requestGone'))
  })

  it('says why a routine run started by hand was refused', () => {
    expect(requestFailure(new RpcError('the last run has not ended', -32000, 'previous-running'))).toBe(t('routineAlreadyRunning'))
    expect(requestFailure(new RpcError('a run for this moment already exists', -32000, 'schedule-busy'))).toBe(t('routineAlreadyRunning'))
    expect(requestFailure(new RpcError('the last run waits for the user', -32000, 'previous-awaiting'))).toBe(t('routineStillAwaiting'))
    expect(requestFailure(new RpcError('the chat is busy', -32000, 'chat-busy'))).toBe(t('chatBusy'))
    expect(requestFailure(new RpcError('the agent is archived', -32000, 'profile-archived'))).toBe(t('agentArchived'))
    expect(requestFailure(new RpcError('the agent is archived', -32000, 'profile-archived'))).not.toMatch(/定时|routine/i)
    expect(requestFailure(new RpcError('no routine', -32000, 'routine-not-found'))).toBe(t('routineUnavailable'))
  })

  it('says a provider switch waits for the previous gateway instead of a busy conversation', () => {
    expect(requestFailure(new RpcError('the previous gateway is still running', -32000, 'provider-route-busy'))).toBe(t('providerRouteBusy'))
    expect(requestFailure(new RpcError('the previous gateway is still running', -32000, 'provider-route-busy'))).not.toBe(t('chatBusy'))
  })

  it('keeps ordinary server and transport errors readable', () => {
    expect(requestFailure(new RpcError('not allowed', -32000, 'mobile-not-allowed'))).toBe(t('error', { message: 'not allowed' }))
    expect(requestFailure(new Error('connection closed'))).toBe(t('error', { message: 'connection closed' }))
  })
})
