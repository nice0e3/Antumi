import { describe, expect, it } from 'vitest'
import { SshConfig, sshSummary, validateSshConfig } from './ssh-config'

describe('SSH config', () => {
  it('fills the defaults and keeps a jump host', () => {
    const parsed = SshConfig.parse({
      endpoint: { host: 'login01', username: 'kdy', auth: { kind: 'key', keyId: 'k1' } },
      jump: { host: 'kdy', port: 65091, username: 'kdy', auth: { kind: 'password', save: true } }
    })
    expect(parsed.enabled).toBe(true)
    expect(parsed.mode).toBe('auto')
    expect(parsed.gatewayPort).toBe(7820)
    expect(parsed.endpoint.port).toBe(22)
    expect(parsed.jump?.port).toBe(65091)
  })

  it('rejects a config with no host or username', () => {
    expect(validateSshConfig({ endpoint: { host: '', username: '', auth: { kind: 'password', save: false } } })).toBeNull()
  })

  it('rejects an auth kind this version does not know', () => {
    expect(SshConfig.safeParse({ endpoint: { host: 'h', username: 'u', auth: { kind: 'nope' } } }).success).toBe(false)
  })

  it('describes the route in one line', () => {
    const labels = { sshDirect: 'Direct', sshJump: 'Via jump' }
    const label = (key: keyof typeof labels) => labels[key]
    const parsed = SshConfig.parse({ endpoint: { host: 'srv', username: 'u', auth: { kind: 'password', save: false } } })
    expect(sshSummary(parsed, label)).toBe('Direct u@srv:22')
    expect(sshSummary({ ...parsed, jump: parsed.endpoint }, label)).toBe('Via jump srv · u@srv:22')
    expect(sshSummary({ ...parsed, enabled: false }, label)).toBeNull()
  })
})
