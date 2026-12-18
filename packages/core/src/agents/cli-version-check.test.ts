import { describe, expect, it } from 'vitest'
import type { LaunchHost } from '@antumi/protocol/node'
import { Rejection } from '../rejection'
import { checkCliVersion } from './cli-version-check'

const upgrade = new Rejection('tool-upgrade-required', '请升级')

function windows(files: Record<string, string>): LaunchHost {
  return { platform: 'win32', isFile: (file) => file in files, isExecutable: (file) => file in files, read: (file) => files[file] ?? null }
}

const reason = (run: () => void) => {
  try {
    run()
  } catch (error) {
    return error instanceof Rejection ? error.reason : String(error)
  }
  return null
}

describe('checkCliVersion', () => {
  it('asks for an upgrade only when a version was read', () => {
    const host = windows({ 'C:\\bin\\tool.exe': '' })
    expect(reason(() => checkCliVersion('C:\\bin\\tool.exe', '2.0.0', true, upgrade, {}, host))).toBeNull()
    expect(reason(() => checkCliVersion('C:\\bin\\tool.exe', '1.0.0', false, upgrade, {}, host))).toBe('tool-upgrade-required')
    expect(reason(() => checkCliVersion('C:\\bin\\tool.exe', null, false, upgrade, {}, host))).toBe('cli-version-unreadable')
  })

  it('says a shim Antumi cannot start needs cmd, not an upgrade', () => {
    const host = windows({ 'C:\\bin\\tool.cmd': '@echo off\r\nset X=1\r\ntool.exe %*' })
    expect(reason(() => checkCliVersion('C:\\bin\\tool.cmd', null, false, upgrade, {}, host))).toBe('command-needs-shell')
  })
})
