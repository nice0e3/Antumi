import { describe, expect, it } from 'vitest'
import { draftChoiceFor, providerChoiceKey, rememberedPick } from './draft-choices'

const models = [{ id: 'opus', efforts: ['high', 'max'], isDefault: true }, { id: 'sonnet', efforts: [] }]

describe('rememberedPick', () => {
  it('starts on the model and effort picked last', () => {
    expect(rememberedPick({ model: 'opus', effort: 'max' }, models)).toEqual({ model: 'opus', effort: 'max' })
  })

  it('drops what the catalog no longer has', () => {
    expect(rememberedPick({ model: 'sonnet', effort: 'max' }, models)).toEqual({ model: 'sonnet' })
    expect(rememberedPick({ model: 'haiku', effort: 'high' }, models)).toEqual({})
  })

  it('restores an effort for the default model when only the effort was recorded', () => {
    expect(rememberedPick({ effort: 'high' }, models)).toEqual({ effort: 'high' })
    expect(rememberedPick({ effort: 'low' }, models)).toEqual({})
  })

  it('waits for the catalog', () => {
    expect(rememberedPick({ model: 'opus' }, undefined)).toEqual({})
    expect(rememberedPick(undefined, models)).toEqual({})
  })
})

describe('draftChoiceFor', () => {
  it('keeps native account choices separate from each provider choice', () => {
    const native = { antigravity: { mode: 'ask' as const, model: 'gemini-4-neon', effort: 'low' } }
    const providers = {
      [providerChoiceKey('antigravity', 'gemini-a')]: { mode: 'bypass' as const, model: 'gemini-4-carbon', effort: 'high' },
      [providerChoiceKey('antigravity', 'gemini-b')]: { mode: 'auto' as const, model: 'gemini-4-neon', effort: 'xhigh' }
    }
    expect(draftChoiceFor('antigravity', null, native, providers)).toEqual(native.antigravity)
    expect(draftChoiceFor('antigravity', 'gemini-a', native, providers)).toEqual({ mode: 'bypass', model: 'gemini-4-carbon', effort: 'high' })
    expect(draftChoiceFor('antigravity', 'gemini-b', native, providers)).toEqual({ mode: 'auto', model: 'gemini-4-neon', effort: 'xhigh' })
    expect(draftChoiceFor('antigravity', 'gemini-c', native, providers)).toBeUndefined()
  })
})
