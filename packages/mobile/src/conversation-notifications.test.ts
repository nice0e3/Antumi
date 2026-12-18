import { describe, expect, it, vi } from 'vitest'
import type { Conversation } from '@antumi/protocol'
import { LiveListUpdates, samePairing, routeNotification } from './conversation-notifications'

function conversation(turn: 'idle' | 'running' | 'awaiting', requestId?: string): Conversation {
  return {
    id: 'conv', title: 'private title', titleLocked: false, agent: 'codex', workspacePath: '/private', projectPaths: [],
    managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0,
    chat: { turn, ...(requestId ? { request: { requestId, kind: 'approval' as const, tool: null, title: 'private command', decisions: [], open: 1 } } : {}) }
  }
}

describe('live conversation updates', () => {
  it('keeps live updates and deletions received while requesting a list', () => {
    const updates = new LiveListUpdates<Conversation>()
    const merge = updates.snapshot()
    const live = conversation('awaiting', '2')
    updates.changed(live)
    updates.deleted('deleted')
    expect(merge([conversation('awaiting', '1'), { ...live, id: 'deleted' }])).toEqual({ conv: live })
  })
})

describe('notification routing', () => {
  const target = { computer: 'computer', conversation: 'conv', pairedAt: 1 }
  const lookup = vi.fn(async () => true)
  it('waits for a live unlocked pairing and refuses stale or deleted objects', async () => {
    expect(samePairing(target, { key: 'computer', pairedAt: 2 })).toBe(false)
    expect(samePairing(target, { key: 'computer', pairedAt: 1, paused: 'revoked' })).toBe(false)
    expect(await routeNotification(target, () => 'wait', lookup)).toBe('wait')
    expect(lookup).not.toHaveBeenCalled()
    expect(await routeNotification(target, () => 'ready', async () => false)).toBe('drop')
  })

  it('rechecks ownership after an in-flight lookup and rejects a superseded tap', async () => {
    let eligible = true
    expect(await routeNotification(target, () => eligible ? 'ready' : 'drop', async () => {
      eligible = false
      return true
    })).toBe('drop')
  })
})
