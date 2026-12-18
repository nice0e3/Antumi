import { describe, expect, it } from 'vitest'
import { keptStartTier, serviceTierChoices, serviceTierName } from './service-tier'

const fast = { id: 'priority', name: 'Fast', description: '1.5x speed' }
const sol = { serviceTiers: [fast] }

describe('speed tiers on the phone', () => {
  it('offers Standard and the model’s tiers only where the computer, agent, account and model all allow', () => {
    expect(serviceTierChoices(['chat-service-tier'], 'codex', false, sol)).toEqual([
      { value: 'default', label: 'Standard' }, { value: 'priority', label: 'Fast', detail: '1.5x speed' }])
    expect(serviceTierChoices(['chat-service-tier'], 'codex', false, { serviceTiers: [] })).toEqual([{ value: 'default', label: 'Standard' }])
    expect(serviceTierChoices([], 'codex', false, sol)).toBeNull()
    expect(serviceTierChoices(['chat-service-tier'], 'gemini', false, sol)).toBeNull()
    expect(serviceTierChoices(['chat-service-tier'], 'codex', true, sol)).toBeNull()
    expect(serviceTierChoices(['chat-service-tier'], 'codex', false, {})).toBeNull()
  })

  it('names a tier as Codex does, and keeps a pick only on a model offering it', () => {
    const choices = serviceTierChoices(['chat-service-tier'], 'codex', false, sol)
    expect(serviceTierName(choices, 'priority')).toBe('Fast')
    expect(serviceTierName(null, 'default')).toBe('Standard')
    expect(serviceTierName(null, 'flex')).toBe('flex')
    expect(keptStartTier(sol, 'priority')).toBe('priority')
    expect(keptStartTier({ serviceTiers: [] }, 'priority')).toBeUndefined()
    expect(keptStartTier({ serviceTiers: [] }, 'default')).toBe('default')
    expect(keptStartTier({}, 'default')).toBeUndefined()
  })
})
