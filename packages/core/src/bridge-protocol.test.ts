import { describe, expect, it } from 'vitest'
import { bridgeControl, bridgePassMessage } from './bridge-protocol'

describe('the bridge\'s messages to a computer', () => {
  it('reads a grant only as the bridge sent it, and a withdrawal', () => {
    const grant = { type: 'grant', pass: 'p.s', exp: 1_800_000_000_000, nodes: [{ address: 'node.example:7830', name: 'tokyo' }, { address: '[2001:db8::1]' }] }
    expect(bridgeControl(JSON.stringify(grant))).toEqual(grant)
    expect(bridgeControl(JSON.stringify({ type: 'grant', nodes: [] }))).toEqual({ type: 'grant', nodes: [] })
    for (const bad of [
      { ...grant, nodes: undefined },
      { ...grant, nodes: [{ address: 'not an address' }] },
      { ...grant, nodes: [{ address: 'a.example', name: ' padded' }] },
      { ...grant, nodes: Array(9).fill({ address: 'a.example' }) },
      { ...grant, pass: 'p'.repeat(1025) },
      { ...grant, pass: 7 },
      { ...grant, exp: 1.5 }
    ]) expect(bridgeControl(JSON.stringify(bad))).toBeNull()
  })

  it('reads the pass a computer sends to renew its own', () => {
    expect(bridgePassMessage(JSON.stringify({ type: 'pass', pass: 'p.s' }))).toBe('p.s')
    expect(bridgePassMessage(JSON.stringify({ type: 'pass', pass: 'p'.repeat(1025) }))).toBeNull()
    expect(bridgePassMessage(JSON.stringify({ type: 'arm', pass: 'p.s' }))).toBeNull()
  })
})
