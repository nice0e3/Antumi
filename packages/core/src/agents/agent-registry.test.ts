import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AGENT_KINDS, agentBypassMode, agentDescriptor } from '@antumi/protocol'
import { adapterOf, checkAdapter } from '.'
import type { ChatDriver } from '../chat-driver'

// The frames a driver sends while every request it makes is answered with an empty result.
function handshake(driver: ChatDriver): unknown[] {
  const frames: unknown[] = []
  for (let round = 0; round < 3; round++) {
    const due = driver.due()
    frames.push(...due)
    for (const frame of due) driver.apply({ dir: 'out', at: 0, frame })
    for (const frame of due) {
      const request = z.looseObject({ id: z.union([z.string(), z.number()]), method: z.string() }).safeParse(frame)
      if (request.success) driver.apply({ dir: 'in', at: 0, frame: { id: request.data.id, result: {} } })
    }
  }
  return frames
}

describe('agent registry', () => {
  it.each(AGENT_KINDS)('describes %s to clients as its adapter runs it', (kind) => {
    const adapter = adapterOf(kind)
    const descriptor = agentDescriptor(kind)
    expect(adapter.kind).toBe(kind)
    // A client names exactly the modes core lets the agent start in, and offers only those.
    expect(Object.keys(descriptor.modes).sort()).toEqual([...adapter.permissionModes].sort())
    expect(descriptor.startModes.every((mode) => adapter.permissionModes.includes(mode))).toBe(true)
    expect(adapter.permissionModes.includes(descriptor.defaultStartMode)).toBe(true)
    // An inbox issue's conversation starts in it, as a new conversation would.
    expect(descriptor.startModes).toContain(descriptor.discussionMode)
    expect(adapter.permissionModes.includes(agentBypassMode(kind))).toBe(descriptor.capabilities.bypass)
    expect(adapter.permissionModes.includes('auto')).toBe(Boolean(descriptor.capabilities.autoMode || descriptor.runtimeAutoMode))
    if (adapter.fallbackMode) expect(adapter.permissionModes).toContain(adapter.fallbackMode)
    if (descriptor.backendModes) {
      for (const [backend, modes] of Object.entries(descriptor.backendModes)) {
        expect([...modes].sort()).toEqual([...(adapter.permissionModesFor?.(backend) ?? adapter.permissionModes)].sort())
      }
    }
    // Settings → Agents offers a backend choice exactly where core can take one, with a name for each.
    const backends = Object.keys(descriptor.backendModes ?? {})
    expect(Boolean(adapter.chooseBackend)).toBe(backends.length > 0)
    for (const locale of ['zh-CN', 'en'] as const) expect(Object.keys(agentDescriptor(kind, locale).backendNames ?? {}).sort()).toEqual([...backends].sort())
    if (descriptor.legacyBackend !== undefined) expect(backends).toContain(descriptor.legacyBackend)
    // A client is told whether the agent takes a skills bundle only where it is given one: on its
    // command line, in its environment, or in its driver's handshake.
    const launch = { providerSessionId: null, resume: false, handoffPath: null, extraProjects: [], skills: { dir: '/antumi/skills/bundles/abc' } }
    const command = adapter.command(launch)
    const given = (value: string) => value.replace(/\\+/g, '/').includes('/antumi/skills/bundles/abc')
    expect([...command.args, ...Object.values(command.env ?? {})].some(given) || given(JSON.stringify(handshake(adapter.createDriver('stage', { cwd: '/tmp', extraDirs: [], resume: null, skills: launch.skills })))))
      .toBe(descriptor.capabilities.skills)
  })

  it.each(AGENT_KINDS)('gives %s a driver for every turn hook it declares', (kind) => {
    const adapter = adapterOf(kind)
    const driver = adapter.createDriver('stage', { cwd: '/tmp', extraDirs: [], resume: null })
    if (adapter.turns?.firstFrameTimeoutMs) expect(driver.turnSignal).toBeTypeOf('function')
  })

  it('refuses an adapter that watches for stalls it cannot stop and retry', () => {
    const adapter = { ...adapterOf('cursor'), turns: { firstFrameTimeoutMs: 1000 } }
    expect(() => checkAdapter(adapter)).toThrow(/stopAfterCancel and retryByRestart/)
  })
})
