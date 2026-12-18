import { describe, expect, it } from 'vitest'
import type { AgentProfile, AgentUsage, Squad } from '@antumi/protocol'
import { pluginAgents } from './plugin-agents'
import { pluginUsage } from './plugin-usage'

const profile = (patch: Partial<AgentProfile>): AgentProfile => ({
  id: '00000000-0000-4000-8000-0000000000aa', name: 'Reviewer', description: '', instructions: 'secret instructions', agent: 'codex', model: 'gpt-x', effort: null,
  modelProvider: 'my-key', capability: 'develop', delegationMode: null, skills: null, mcpServers: null, callableProfiles: [], callableSquads: [], audience: 'user',
  archivedAt: null, createdAt: 1, updatedAt: 1, ...patch
})

describe('plugin agents and usage', () => {
  it('lists the agents here, the saved agents and teams by name, nothing of their setup', () => {
    const squad = { id: 's1', name: 'Team', archivedAt: null } satisfies Pick<Squad, 'id' | 'name' | 'archivedAt'>
    const listed = pluginAgents(
      (agent) => (agent === 'claude' ? { state: 'ready', via: 'account' } : agent === 'codex' ? { state: 'disabled' } : agent === 'cursor' ? { state: 'needs-account' } : { state: 'missing' }),
      [profile({}), profile({ id: '00000000-0000-4000-8000-0000000000bb', name: 'Gone', archivedAt: 5 })],
      [{ ...squadOf(squad) }, squadOf({ id: 's2', name: 'Old', archivedAt: 3 })]
    )
    expect(listed).toEqual({
      agents: [{ kind: 'claude', label: expect.any(String), ready: true, disabled: false }, { kind: 'codex', label: expect.any(String), ready: false, disabled: true }, { kind: 'cursor', label: expect.any(String), ready: false, disabled: false }],
      saved: [{ id: profile({}).id, name: 'Reviewer', agent: 'codex', model: 'gpt-x', capability: 'develop' }],
      teams: [{ id: 's1', name: 'Team' }]
    })
    expect(JSON.stringify(listed)).not.toMatch(/secret instructions|my-key/)
  })

  it('gives quota windows without the account they were read on', () => {
    const reading: AgentUsage = {
      agent: 'claude', account: 'work@example.test', status: 'ok', plan: 'max', error: null, updatedAt: 9, resetCredits: null,
      windows: [{ kind: 'session', model: null, usedPercent: 40, windowMinutes: 300, resetsAt: 100, recentRate: { percentPerHour: 3, measuredAt: 1 } }],
      wallet: { balance: '$12', hasCredits: true, unlimited: false }
    }
    const mapped = pluginUsage([reading])
    expect(mapped).toEqual({ agents: [{ agent: 'claude', status: 'ok', plan: 'max', windows: [{ kind: 'session', model: null, usedPercent: 40, windowMinutes: 300, resetsAt: 100 }], updatedAt: 9 }] })
    expect(JSON.stringify(mapped)).not.toMatch(/work@|\$12/)
  })
})

function squadOf(found: Pick<Squad, 'id' | 'name' | 'archivedAt'>): Squad {
  return { ...found, description: '', instructions: '', leaderId: '00000000-0000-4000-8000-0000000000aa', members: [], createdAt: 1, updatedAt: 1 }
}
