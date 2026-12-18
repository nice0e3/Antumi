import { describe, expect, it } from 'vitest'
import { MOBILE_METHODS } from './mobile-access'
import { CORE_FEATURES, rpcSchemas } from './rpc'

describe('a failed start\'s report', () => {
  it('is asked for by conversation and may be missing', () => {
    const { params, result } = rpcSchemas['conversations.startReport']
    expect(params.safeParse({ id: 'not-a-uuid' }).success).toBe(false)
    expect(result.parse(null)).toBeNull()
    expect(result.parse({ text: 'report' })).toEqual({ text: 'report' })
  })

  it('is a feature core names, and stays off phones', () => {
    expect(CORE_FEATURES).toContain('chat-start-report')
    expect(Object.keys(MOBILE_METHODS)).not.toContain('conversations.startReport')
  })
})
