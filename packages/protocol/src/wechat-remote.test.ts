import { describe, expect, it } from 'vitest'
import { rpcSchemas } from './rpc'
import { WechatRemoteStatus, canBindWechatAgent } from './wechat-remote'

const profileId = '00000000-0000-4000-8000-000000000001'

describe('personal WeChat and saved agents', () => {
  it('takes an agent that can have a home: not archived, nor one only for chat platforms', () => {
    expect(canBindWechatAgent({ archivedAt: null, audience: 'user' })).toBe(true)
    expect(canBindWechatAgent({ archivedAt: null, audience: 'both' })).toBe(true)
    expect(canBindWechatAgent({ archivedAt: 1, audience: 'user' })).toBe(false)
    expect(canBindWechatAgent({ archivedAt: null, audience: 'channels' })).toBe(false)
  })

  it('reads a status from a core before agents, and the agent methods by profile id', () => {
    const old = WechatRemoteStatus.parse({ state: 'off', paired: false, enabled: false, conversationId: null, pairing: null, error: null })
    expect(old.authorizedAgentIds).toBeUndefined()
    expect(old.agentId).toBeUndefined()
    expect(rpcSchemas['wechatRemote.bindAgent'].params.parse({ profileId, retainAllowed: true })).toEqual({ profileId, retainAllowed: true })
    expect(() => rpcSchemas['wechatRemote.setAgentAccess'].params.parse({ profileId: 'nope', allowed: true })).toThrow()
  })
})
