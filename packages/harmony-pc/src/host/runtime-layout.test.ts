import { describe, expect, it } from 'vitest'
// The rules the ArkTS exporter runs on; kept in plain TypeScript so they run here.
import { runtimeComplete, versionsToKeep } from '../../entry/src/main/ets/host/RuntimeLayout'

describe('runtimeComplete', () => {
  it('accepts a version directory with both trees and the host entry', () => {
    expect(runtimeComplete('1.0.0', '1.0.0\n', true, true, true)).toBe(true)
  })

  it('rejects a matching marker whose host entry is gone', () => {
    expect(runtimeComplete('1.0.0', '1.0.0', true, true, false)).toBe(false)
  })

  it('rejects a marker written for another version', () => {
    expect(runtimeComplete('1.0.0', '0.9.0', true, true, true)).toBe(false)
  })

  it('rejects a directory with no marker', () => {
    expect(runtimeComplete('1.0.0', null, true, true, true)).toBe(false)
  })

  it('demands the remote archives of a build that carries them', () => {
    expect(runtimeComplete('1.0.0', '1.0.0', true, true, true, false)).toBe(false)
  })

  it('accepts a build packed without the remote archives', () => {
    expect(runtimeComplete('1.0.0', '1.0.0', true, true, true, true)).toBe(true)
  })
})

describe('versionsToKeep', () => {
  it('keeps the version a running host reports, even when it is neither current nor previous', () => {
    expect(versionsToKeep('0.24.0', '0.23.0', '0.22.4')).toEqual(['0.24.0', '0.23.0', '0.22.4'])
  })

  it('drops blank names and repeats', () => {
    expect(versionsToKeep('0.24.0', '0.24.0', '')).toEqual(['0.24.0'])
  })
})
