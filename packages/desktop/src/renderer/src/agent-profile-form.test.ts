import { afterEach, describe, expect, it } from 'vitest'
import type { AgentProfileFields } from '@antumi/protocol'
import { dispatchesToNobody, runtimeSummary, withCapability } from './agent-profile-form'
import { setLocale } from './i18n'

afterEach(() => setLocale('zh-CN'))

describe('the agent form', () => {
  it('sums up the tool, the model or its default, and how it asks', () => {
    expect(runtimeSummary({ agent: 'Claude Code', model: null, asking: '执行时按会话设置询问' })).toBe('用 Claude Code · 默认模型 · 执行时按会话设置询问')
    expect(runtimeSummary({ agent: 'Codex', model: 'GPT-5', asking: null })).toBe('用 Codex · GPT-5')
    setLocale('en')
    expect(runtimeSummary({ agent: 'Codex', model: '', asking: null })).toBe('On Codex · Default model')
  })

  it('warns of dispatching only with no agent or team to dispatch to', () => {
    expect(dispatchesToNobody(true, { agents: 0, teams: 0 })).toBe(true)
    expect(dispatchesToNobody(true, { agents: 1, teams: 0 })).toBe(false)
    expect(dispatchesToNobody(true, { agents: 0, teams: 2 })).toBe(false)
    expect(dispatchesToNobody(false, { agents: 0, teams: 0 })).toBe(false)
  })

  it('drops the mode it was held to when it comes to only read', () => {
    const fields: AgentProfileFields = { name: 'A', agent: 'claude', capability: 'develop', delegationMode: 'acceptEdits', permissions: { mode: 'acceptEdits' } }
    expect(withCapability(fields, 'readOnly', true)).toMatchObject({ capability: 'readOnly', delegationMode: null, permissions: null })
    expect(withCapability(fields, 'readOnly', false)).toMatchObject({ capability: 'readOnly', delegationMode: null, permissions: { mode: 'acceptEdits' } })
    expect(withCapability({ ...fields, capability: 'readOnly' }, 'develop', true)).toMatchObject({ capability: 'develop', delegationMode: 'acceptEdits' })
  })
})
