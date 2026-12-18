import { describe, expect, it } from 'vitest'
import { helperEvents, helperFailure, pairingUri } from './ssh-pairing'

describe('phone helper output', () => {
  it('reads the pairing URI and ignores profile noise', () => {
    const events = helperEvents([
      'Welcome to the server',
      '{"event":"pairing","id":"p1","uri":"antumi://pair?p=abc"}',
      '{"event":"armed","id":"p1"}'
    ].join('\n'))
    expect(pairingUri(events)).toBe('antumi://pair?p=abc')
    expect(helperFailure(events)).toBeNull()
  })

  it('reads an error the helper printed', () => {
    const events = helperEvents('{"event":"error","code":"ERR_BACKEND_MISSING","message":"not installed"}')
    expect(pairingUri(events)).toBeNull()
    expect(helperFailure(events)).toEqual({ code: 'ERR_BACKEND_MISSING', message: 'not installed' })
  })

  it('has no URI when the helper printed only progress', () => {
    expect(pairingUri(helperEvents('{"event":"status","running":true}'))).toBeNull()
  })
})
