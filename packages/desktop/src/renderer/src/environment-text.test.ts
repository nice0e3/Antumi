import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setLocale } from './i18n'
import { checkStatusText } from './environment-text'

beforeEach(() => setLocale('zh-CN'))
afterEach(() => setLocale('zh-CN'))

describe('checkStatusText', () => {
  it('labels the current version clearly when an installed CLI is too old', () => {
    const check = { tool: 'opencode' as const, status: 'unknown' as const, problem: 'incompatible-version' as const, version: '1.19.6', path: '/home/.opencode/bin/opencode', signedIn: null }
    expect(checkStatusText(check)).toBe('需要 OpenCode ≥2.0（当前 1.19.6）')
    setLocale('en')
    expect(checkStatusText(check)).toBe('Requires OpenCode ≥2.0 (current 1.19.6)')
  })

  it('omits empty parentheses when an outdated CLI has no version string', () => {
    const check = { tool: 'opencode' as const, status: 'unknown' as const, problem: 'incompatible-version' as const, version: null, path: '/home/.opencode/bin/opencode', signedIn: null }
    expect(checkStatusText(check)).toBe('需要 OpenCode ≥2.0')
    expect(checkStatusText({ ...check, problem: 'probe-failed' })).toBe('已找到，版本未知')
  })

  it('shows outdated requirements for Hermes and Antigravity instead of version unknown', () => {
    const hermes = { tool: 'hermes' as const, status: 'unknown' as const, problem: 'incompatible-version' as const, version: '0.22.0', path: '/usr/local/bin/hermes', signedIn: null }
    const agy = { tool: 'antigravity' as const, status: 'unknown' as const, problem: 'incompatible-version' as const, version: '1.0.0', path: '/usr/local/bin/agy', signedIn: null }
    expect(checkStatusText(hermes)).toBe('需要 Hermes Agent ≥0.23（当前 0.22.0）')
    expect(checkStatusText(agy)).toBe('需要升级 agy 以支持 ACP（当前 1.0.0）')
    setLocale('en')
    expect(checkStatusText(hermes)).toBe('Requires Hermes Agent ≥0.23 (current 0.22.0)')
    expect(checkStatusText(agy)).toBe('Upgrade agy for ACP support (current 1.0.0)')
  })

  it('falls back to generic incompatibility copy if an agent has no custom outdated text', () => {
    const check = { tool: 'claude' as const, status: 'unknown' as const, problem: 'incompatible-version' as const, version: '0.1.0', path: '/usr/local/bin/claude', signedIn: null }
    expect(checkStatusText(check)).toBe('当前版本与 Antumi 不兼容，需要更新（当前 0.1.0）')
    setLocale('en')
    expect(checkStatusText(check)).toBe('This version is incompatible with Antumi; update it (current 0.1.0)')
  })
})
