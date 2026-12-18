import { describe, expect, it } from 'vitest'
import { launchesAtLogin, supportsLoginItem } from './login-item'

describe('login item', () => {
  it('is offered on macOS and Windows only', () => {
    expect(supportsLoginItem('darwin')).toBe(true)
    expect(supportsLoginItem('win32')).toBe(true)
    expect(supportsLoginItem('linux')).toBe(false)
    expect(supportsLoginItem('freebsd')).toBe(false)
  })
  it('reads openAtLogin on macOS', () => {
    expect(launchesAtLogin('darwin', { openAtLogin: true })).toBe(true)
    expect(launchesAtLogin('darwin', { openAtLogin: false })).toBe(false)
  })
  it('trusts executableWillLaunchAtLogin on Windows, which openAtLogin outlives in Task Manager', () => {
    expect(launchesAtLogin('win32', { openAtLogin: true, executableWillLaunchAtLogin: false })).toBe(false)
    expect(launchesAtLogin('win32', { openAtLogin: true, executableWillLaunchAtLogin: true })).toBe(true)
    expect(launchesAtLogin('win32', { openAtLogin: true })).toBe(false)
  })
})
