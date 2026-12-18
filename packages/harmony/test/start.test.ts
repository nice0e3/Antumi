import { beforeAll, describe, expect, it } from 'vitest'
import { agentModeText, agentDescriptor } from '@antumi/protocol'
import { AGENT_ORDER, modeNote, readyAgents, resolveStartMode, startModes } from '../entry/src/main/ets/model/start'
import { modeDescription, modeName } from '../entry/src/main/ets/model/chat-text'
import { STRINGS, useResourceWords } from './words'

// The mode a new conversation, task or hand-off starts in, as the Android app's
// start-permission.test.ts states it, and what the page says of it.

beforeAll(() => useResourceWords())

describe('the mode a start takes', () => {
  const codexModes = startModes('codex', null)
  const claudeModes = startModes('claude', null)

  it('offers the installed OpenClaw CLI with only the Gateway policy', () => {
    expect(readyAgents({ checks: [{ tool: 'openclaw', status: 'ok', signedIn: null }] }, [])).toEqual(['openclaw'])
    expect(startModes('openclaw', null)).toEqual(['ask'])
  })

  it('uses each agent\'s own default when no default or pick is given', () => {
    expect(resolveStartMode('codex', codexModes, null, null, null, false)).toEqual({ mode: 'acceptEdits', fallbackFrom: null })
    expect(resolveStartMode('claude', claudeModes, null, null, null, false)).toEqual({ mode: 'ask', fallbackFrom: null })
  })

  it('applies the computer\'s default when offered, and lets a pick or a hand-off\'s mode win', () => {
    expect(resolveStartMode('codex', codexModes, null, null, 'plan', false)).toEqual({ mode: 'plan', fallbackFrom: null })
    expect(resolveStartMode('codex', codexModes, 'ask', null, 'plan', false)).toEqual({ mode: 'ask', fallbackFrom: null })
    expect(resolveStartMode('claude', claudeModes, 'auto', null, 'bypass', false)).toEqual({ mode: 'ask', fallbackFrom: null })
    expect(resolveStartMode('codex', codexModes, null, 'plan', 'bypass', false)).toEqual({ mode: 'plan', fallbackFrom: null })
  })

  it('keeps the handed-off mode when a model change takes the picked one away', () => {
    expect(resolveStartMode('claude', claudeModes, 'auto', 'plan', null, false)).toEqual({ mode: 'plan', fallbackFrom: null })
  })

  it('falls back to the agent\'s default, and says so once its models are read', () => {
    expect(resolveStartMode('codex', codexModes, null, null, 'auto', false)).toEqual({ mode: 'acceptEdits', fallbackFrom: 'auto' })
    expect(resolveStartMode('claude', claudeModes, null, null, 'auto', true)).toEqual({ mode: 'ask', fallbackFrom: null })
    expect(resolveStartMode('claude', claudeModes, null, null, 'auto', false)).toEqual({ mode: 'ask', fallbackFrom: 'auto' })
    const autoModes = startModes('claude', { id: 'm', label: 'M', description: null, efforts: [], serviceTiers: null, isDefault: true, autoMode: true })
    expect(resolveStartMode('claude', autoModes, null, null, 'auto', false)).toEqual({ mode: 'auto', fallbackFrom: null })
  })
})

describe('what the page says of the mode', () => {
  it('describes each mode as the agent\'s descriptor does', () => {
    for (const agent of AGENT_ORDER) {
      for (const mode of Object.keys(agentDescriptor(agent as never).modes)) {
        if (modeName(agent, mode) === mode) continue
        expect(modeDescription(agent, mode), `${agent} ${mode}`).toBe(agentModeText(agent as never, mode)?.description ?? null)
      }
    }
  })

  it('warns of a mode that lets the agent do anything, and of a default it could not have', () => {
    expect(modeNote('claude', { mode: 'bypass', fallbackFrom: null })).toEqual({ text: '什么都不问，也不受限制', tone: 'danger' })
    expect(modeNote('claude', { mode: 'ask', fallbackFrom: null }).tone).toBe('muted')
    expect(modeNote('codex', { mode: 'acceptEdits', fallbackFrom: 'auto' })).toEqual({
      text: `默认「自动判断」暂不被 Codex 支持，已采用「${modeName('codex', 'acceptEdits')}」：${modeDescription('codex', 'acceptEdits')}`, tone: 'waiting'
    })
    expect(STRINGS.get('default_permission_fallback')).toContain('%3$s')
  })
})
