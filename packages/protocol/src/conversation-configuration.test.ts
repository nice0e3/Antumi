import { describe, expect, it } from 'vitest'
import { ConversationConfiguration } from './conversation'

const base = { agent: 'codex', projectPaths: ['/project'], modelProvider: null, permissionMode: 'plan', model: 'gpt-6', effort: 'high' }

describe('reusable conversation configuration', () => {
  it('keeps the shape of configurations from older cores', () => {
    expect(ConversationConfiguration.parse(base)).toEqual(base)
  })

  it('preserves optional profile and account choices, including null', () => {
    const profileId = '11111111-1111-4111-8111-111111111111'
    expect(ConversationConfiguration.parse({ ...base, profileId, account: 'work-account' })).toEqual({ ...base, profileId, account: 'work-account' })
    expect(ConversationConfiguration.parse({ ...base, profileId: null, account: null })).toEqual({ ...base, profileId: null, account: null })
  })

  it('validates profile UUIDs and account identifiers', () => {
    expect(ConversationConfiguration.safeParse({ ...base, profileId: 'missing' }).success).toBe(false)
    expect(ConversationConfiguration.safeParse({ ...base, account: '../work' }).success).toBe(false)
  })
})
