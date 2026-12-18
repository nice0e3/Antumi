import { describe, expect, it } from 'vitest'
import { AgentProfileFields, RpcError, type AgentProfileDraft } from '@antumi/protocol'
import { agentProfileDraftSeed, draftAskers, draftFailure, draftedText, redrafted, redraftOverwrites } from './agent-profile-drafting'
import { withCapability } from './agent-profile-form'
import { reasonText } from './labels'

const draft: AgentProfileDraft = { name: 'PR 日报员', description: '整理合并的 PR', instructions: '你是 PR 日报员。', capability: 'readOnly', agent: 'codex', model: 'gpt-mini' }

describe('drafting a new agent', () => {
  it('asks the form’s agent first, then the other installed agents, each on its small model', () => {
    expect(draftAskers({ agent: 'codex', modelProvider: null }, ['claude', 'codex', 'gemini'], { codex: 'gpt-mini', claude: 'haiku' })).toEqual([
      { agent: 'codex', model: 'gpt-mini' }, { agent: 'claude', model: 'haiku' }, { agent: 'gemini' }
    ])
  })

  it('asks the first agent on its provider’s small model, never the native pick', () => {
    expect(draftAskers({ agent: 'claude', modelProvider: 'kimi', providerSmallModel: 'kimi-small' }, ['claude'], { claude: 'haiku' })).toEqual([{ agent: 'claude', model: 'kimi-small', modelProvider: 'kimi' }])
    expect(draftAskers({ agent: 'claude', modelProvider: 'kimi', providerSmallModel: null }, ['claude'], { claude: 'haiku' })).toEqual([{ agent: 'claude', modelProvider: 'kimi' }])
  })

  it('asks an agent the form is on even when it is not installed', () => {
    expect(draftAskers({ agent: 'opencode', modelProvider: null }, ['claude'], {}).map((each) => each.agent)).toEqual(['opencode', 'claude'])
  })

  it('tells no agent able to draft apart from a draft that failed', () => {
    expect(draftFailure(new RpcError('no agent', -32000, 'quick-unsupported'))).toEqual({ unsupported: true })
    expect(draftFailure(new RpcError('timed out', -32000, 'quick-failed'))).toEqual({ unsupported: false, detail: reasonText('quick-failed', 'timed out') })
    expect(draftFailure(new Error('closed'))).toEqual({ unsupported: false, detail: 'closed' })
  })

  it('seeds a valid form on the agent that answered, its default model and tools as a blank agent has them', () => {
    const seed = agentProfileDraftSeed(draft, 'kimi')
    expect(seed).toMatchObject({ name: draft.name, description: draft.description, instructions: draft.instructions, agent: 'codex', capability: 'readOnly', model: null, effort: null, modelProvider: 'kimi' })
    expect(seed.skills).toBeUndefined()
    expect(seed.mcpServers).toBeUndefined()
    expect(AgentProfileFields.safeParse(seed).success).toBe(true)
  })

  it('confirms before replacing edited instructions, and keeps the fields the user changed', () => {
    const seed = agentProfileDraftSeed(draft, null)
    const previous = draftedText(seed)
    expect(redraftOverwrites(seed, previous)).toBe(false)
    const edited = { ...seed, name: '我的日报', instructions: '改过的指令' }
    expect(redraftOverwrites(edited, previous)).toBe(true)
    const next = redrafted(edited, previous, { ...draft, name: '新名字', description: '新的说明', instructions: '新指令', capability: 'develop' }, (fields, capability) => withCapability(fields, capability, true))
    expect(next).toMatchObject({ name: '我的日报', description: '新的说明', instructions: '新指令', capability: 'develop' })
    const developed = redrafted({ ...seed, capability: 'develop' }, previous, { ...draft, capability: 'readOnly' }, (fields, capability) => withCapability(fields, capability, true))
    expect(developed.capability).toBe('develop')
  })
})
