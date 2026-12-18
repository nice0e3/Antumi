import { describe, expect, it } from 'vitest'
import { AGENT_KINDS } from './agent'
import { agentDescriptor } from './agents'
import type { ChatModel } from './chat'
import { needsCatalogForMode, resolveDefaultPermissionMode, startModes, unattendedPermission } from './unattended-permission'

const model = (autoMode?: boolean): ChatModel => ({ id: 'm', label: 'M', description: null, efforts: [], isDefault: true, ...(autoMode === undefined ? {} : { autoMode }) })

describe('unattendedPermission', () => {
  it('runs a careful run in each agent\'s own mode for it, as its model takes it', () => {
    const careful = (agent: Parameters<typeof startModes>[0], autoMode?: boolean) => unattendedPermission(agent, 'acceptEdits', startModes(agent, model(autoMode)))
    expect(careful('claude', true)).toBe('auto')
    expect(careful('claude')).toBe('acceptEdits')
    expect(careful('zcode', true)).toBe('auto')
    expect(careful('zcode')).toBe('acceptEdits')
    // Kimi has no accepting of edits; its auto needs nothing of the model.
    expect(careful('kimi')).toBe('auto')
    for (const agent of ['codex', 'opencode', 'pi', 'gemini'] as const) expect(careful(agent)).toBe('acceptEdits')
    expect(careful('dsh')).toBe('workspace-write')
  })

  it.each(['agy-cli', 'managed-acp'])('uses the configured unattended permission on Antigravity %s', (backend) => {
    const offered = startModes('antigravity', undefined, backend)
    expect(unattendedPermission('antigravity', 'acceptEdits', offered)).toBe('acceptEdits')
    expect(unattendedPermission('antigravity', 'bypass', offered)).toBe('bypass')
  })

  it('allows everything where it is offered, takes the agent\'s widest mode where it is not, and gives nothing for an agent with none of its modes', () => {
    expect(unattendedPermission('codex', 'bypass', startModes('codex', model()))).toBe('bypass')
    expect(unattendedPermission('codex', 'bypass', ['ask', 'acceptEdits'])).toBe('acceptEdits')
    // Hermes has no mode that allows everything.
    expect(unattendedPermission('hermes', 'bypass', startModes('hermes', model()))).toBe('auto')
    expect(unattendedPermission('codex', 'bypass', ['ask', 'plan'])).toBeNull()
    expect(unattendedPermission('kimi', 'acceptEdits', ['ask', 'plan'])).toBeNull()
  })

  it('names for every agent that can run unattended a mode a run allowed everything can start in', () => {
    for (const agent of AGENT_KINDS.filter((each) => agentDescriptor(each).capabilities.unattended)) {
      expect(unattendedPermission(agent, 'bypass', startModes(agent, model())), agent).not.toBeNull()
    }
  })

  it('names for every agent that can run unattended a careful mode it can start in', () => {
    for (const agent of AGENT_KINDS.filter((each) => agentDescriptor(each).capabilities.unattended)) {
      expect(unattendedPermission(agent, 'acceptEdits', startModes(agent, model(true))), agent).not.toBeNull()
    }
  })
})

describe('resolveDefaultPermissionMode', () => {
  it('keeps each agent\'s own default when no global default is set', () => {
    expect(resolveDefaultPermissionMode('claude', null, startModes('claude', model()))).toEqual({ mode: 'ask', fallback: false })
    expect(resolveDefaultPermissionMode('codex', undefined, startModes('codex', model()))).toEqual({ mode: 'acceptEdits', fallback: false })
  })

  it('applies the global default when the agent offers it, and falls back with a flag when it does not', () => {
    expect(resolveDefaultPermissionMode('codex', 'plan', startModes('codex', model()))).toEqual({ mode: 'plan', fallback: false })
    expect(resolveDefaultPermissionMode('codex', 'auto', startModes('codex', model()))).toEqual({ mode: 'acceptEdits', fallback: true })
    expect(resolveDefaultPermissionMode('claude', 'auto', startModes('claude', model(true)))).toEqual({ mode: 'auto', fallback: false })
    expect(resolveDefaultPermissionMode('claude', 'auto', startModes('claude', model(false)))).toEqual({ mode: 'ask', fallback: true })
    expect(resolveDefaultPermissionMode('cursor', 'bypass', startModes('cursor', model()))).toEqual({ mode: 'bypass', fallback: false })
  })

  it('reports when offering auto mode waits on the agent\'s model catalog', () => {
    expect(needsCatalogForMode('claude', 'auto')).toBe(true)
    expect(needsCatalogForMode('zcode', 'auto')).toBe(true)
    expect(needsCatalogForMode('kimi', 'auto')).toBe(false)
    expect(needsCatalogForMode('codex', 'auto')).toBe(false)
    expect(needsCatalogForMode('claude', 'plan')).toBe(false)
    expect(needsCatalogForMode('antigravity', 'auto', null, true)).toBe(false)
  })
})
