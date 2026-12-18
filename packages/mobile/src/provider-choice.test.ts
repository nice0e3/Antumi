import { describe, expect, it } from 'vitest'
import type { ModelProvider } from '@antumi/protocol'
import { providerChoiceShown, servingProviders } from './provider-choice'

const provider = (changes: Partial<ModelProvider> = {}): ModelProvider => ({
  id: 'p1', name: 'P', preset: 'custom',
  anthropic: { baseUrl: 'https://a.example.com/anthropic', auth: 'auth_token', env: {} },
  openai: null,
  models: [{ id: 'm', label: null, contextWindow: null, maxOutput: null, efforts: [] }],
  defaultModel: 'm', smallModel: 'm', agents: ['claude'],
  hasKey: true, revision: 1, createdAt: 0, updatedAt: 0, ...changes
})

describe('provider choice', () => {
  it('serves an agent only from providers with a key that run it', () => {
    const list = [provider(), provider({ id: 'p2', hasKey: false }), provider({ id: 'p3', agents: ['codex'] })]
    expect(servingProviders(list, 'claude').map((each) => each.id)).toEqual(['p1'])
    expect(servingProviders(list, 'codex')).toEqual([])
  })

  it('hides when only the agent’s own configuration applies', () => {
    expect(providerChoiceShown(null, [])).toBe(false)
    expect(providerChoiceShown(null, [provider()])).toBe(true)
  })

  it('keeps showing a provider gone since, so the user can switch back', () => {
    expect(providerChoiceShown('p-gone', [])).toBe(true)
  })
})
