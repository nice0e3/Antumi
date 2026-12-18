import { describe, expect, it } from 'vitest'
import { startModes } from '@antumi/protocol'
import { discussionModeBlocked, initialMemberMode, memberMode } from './discussion-member-mode'

describe('group chat member modes', () => {
  it('starts in bypass where offered, else the careful unattended mode, else the read-only mode', () => {
    expect(initialMemberMode('claude', startModes('claude', undefined))).toBe('bypass')
    expect(initialMemberMode('codex', startModes('codex', undefined))).toBe('bypass')
    expect(initialMemberMode('kiro', startModes('kiro', undefined))).toBe('acceptEdits')
    expect(initialMemberMode('hermes', startModes('hermes', undefined))).toBe('auto')
    expect(initialMemberMode('cursor', startModes('cursor', undefined))).toBe('bypass')
    expect(initialMemberMode('cursor', startModes('cursor', undefined).filter((mode) => mode !== 'bypass'))).toBe('readOnly')
  })

  it('keeps a pick while it is offered, and goes back to the initial mode once it is not', () => {
    expect(memberMode('claude', startModes('claude', undefined), 'plan')).toBe('plan')
    expect(memberMode('kiro', startModes('kiro', undefined), 'bypass')).toBe('acceptEdits')
    expect(memberMode('claude', startModes('claude', undefined), null)).toBe('bypass')
  })

  it('flags a DSH full access selection and keeps a valid default', () => {
    const offered = startModes('dsh', undefined)
    const usable = offered.filter((mode) => !discussionModeBlocked('dsh', mode))
    expect(memberMode('dsh', offered, 'danger-full-access')).toBe('danger-full-access')
    expect(discussionModeBlocked('dsh', 'danger-full-access')).toBe(true)
    expect(discussionModeBlocked('dsh', 'bypass')).toBe(true)
    expect(initialMemberMode('dsh', usable)).toBe('workspace-write')
    expect(discussionModeBlocked('codex', 'bypass')).toBe(false)
  })
})
