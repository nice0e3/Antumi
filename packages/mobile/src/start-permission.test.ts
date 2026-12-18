import { describe, expect, it } from 'vitest'
import { startModes } from '@antumi/protocol'
import { resolveStartPermissionMode } from './start-permission'

describe('resolveStartPermissionMode', () => {
  const codexModes = startModes('codex', undefined)
  const claudeModes = startModes('claude', undefined)

  it('uses each agent\'s own default when no global default or pick is given', () => {
    expect(resolveStartPermissionMode({ agent: 'codex', offeredModes: codexModes, loading: false })).toEqual({ mode: 'acceptEdits', fallbackFrom: null })
    expect(resolveStartPermissionMode({ agent: 'claude', offeredModes: claudeModes, loading: false })).toEqual({ mode: 'ask', fallbackFrom: null })
  })

  it('applies the computer\'s global default when offered and lets explicit or handoff modes win', () => {
    expect(resolveStartPermissionMode({ agent: 'codex', offeredModes: codexModes, defaultMode: 'plan', loading: false })).toEqual({ mode: 'plan', fallbackFrom: null })
    expect(resolveStartPermissionMode({ agent: 'codex', offeredModes: codexModes, defaultMode: 'plan', pickedMode: 'ask', loading: false })).toEqual({ mode: 'ask', fallbackFrom: null })
    expect(resolveStartPermissionMode({ agent: 'claude', offeredModes: claudeModes, defaultMode: 'bypass', pickedMode: 'auto', loading: false })).toEqual({ mode: 'ask', fallbackFrom: null })
    expect(resolveStartPermissionMode({ agent: 'codex', offeredModes: codexModes, defaultMode: 'bypass', fromMode: 'plan', loading: false })).toEqual({ mode: 'plan', fallbackFrom: null })
  })

  it('keeps the inherited handoff mode when a model change makes the picked mode unavailable', () => {
    expect(resolveStartPermissionMode({ agent: 'claude', offeredModes: claudeModes, pickedMode: 'auto', fromMode: 'plan', loading: false }))
      .toEqual({ mode: 'plan', fallbackFrom: null })
  })

  it.each(['plan', 'auto'] as const)('uses %s on Antigravity only when its backend offers it', (defaultMode) => {
    const agent = 'antigravity'
    const native = startModes(agent, undefined, 'agy-cli')
    const standalone = startModes(agent, undefined, 'managed-acp')
    expect(resolveStartPermissionMode({ agent, offeredModes: native, defaultMode, loading: false, backend: 'agy-cli' }))
      .toEqual({ mode: defaultMode, fallbackFrom: null })
    expect(resolveStartPermissionMode({ agent, offeredModes: standalone, defaultMode, loading: true, backend: 'managed-acp' }))
      .toEqual({ mode: 'ask', fallbackFrom: defaultMode })
  })

  it('falls back to the agent\'s default with fallbackFrom when the global default is unsupported', () => {
    expect(resolveStartPermissionMode({ agent: 'codex', offeredModes: codexModes, defaultMode: 'auto', loading: false })).toEqual({ mode: 'acceptEdits', fallbackFrom: 'auto' })
    expect(resolveStartPermissionMode({ agent: 'claude', offeredModes: claudeModes, defaultMode: 'auto', loading: true })).toEqual({ mode: 'ask', fallbackFrom: null })
    expect(resolveStartPermissionMode({ agent: 'claude', offeredModes: claudeModes, defaultMode: 'auto', loading: false })).toEqual({ mode: 'ask', fallbackFrom: 'auto' })
    const claudeAutoModes = startModes('claude', { id: 'm', label: 'M', description: null, efforts: [], isDefault: true, autoMode: true })
    expect(resolveStartPermissionMode({ agent: 'claude', offeredModes: claudeAutoModes, defaultMode: 'auto', loading: false })).toEqual({ mode: 'auto', fallbackFrom: null })
  })
})
