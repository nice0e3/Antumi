import { describe, expect, it } from 'vitest'
import { AgentGroup, AgentGroupName, agentGroupNameTaken, sortAgentGroups } from './agent-group'
import { AgentProfile } from './agent-profile'
import { CORE_FEATURES, rpcNotificationSchemas, rpcSchemas } from './rpc'
import { MOBILE_METHODS } from './mobile-access'

const id = '00000000-0000-4000-8000-000000000001'
const other = '00000000-0000-4000-8000-000000000002'

describe('agent groups', () => {
  it('trims a name and holds it to 1–40 characters', () => {
    expect(AgentGroupName.parse('  前端  ')).toBe('前端')
    expect(AgentGroupName.safeParse('   ').success).toBe(false)
    expect(AgentGroupName.safeParse('x'.repeat(40)).success).toBe(true)
    expect(AgentGroupName.safeParse('x'.repeat(41)).success).toBe(false)
    expect(AgentGroup.parse({ id, name: ' Review ', createdAt: 1, updatedAt: 1 }).name).toBe('Review')
  })

  it('tells names apart regardless of case and surrounding space', () => {
    const groups = [{ id, name: 'Review' }]
    expect(agentGroupNameTaken(groups, ' review ')).toBe(true)
    expect(agentGroupNameTaken(groups, 'REVIEW', id)).toBe(false)
    expect(agentGroupNameTaken(groups, 'Reviews')).toBe(false)
  })

  it('sorts by name, Chinese by pinyin and numbers by value', () => {
    expect(sortAgentGroups([{ name: 'b' }, { name: '前端' }, { name: 'A' }, { name: '组 10' }, { name: '后端' }, { name: '组 2' }]).map((group) => group.name))
      .toEqual(['后端', '前端', '组 2', '组 10', 'A', 'b'])
  })

  it('reads a profile from an older core, which leaves its group out, as ungrouped', () => {
    const saved = { id, name: 'Reviewer', agent: 'claude', archivedAt: null, createdAt: 1, updatedAt: 1 }
    expect(AgentProfile.parse(saved).groupId ?? null).toBeNull()
    expect(AgentProfile.parse({ ...saved, groupId: other }).groupId).toBe(other)
    expect(AgentProfile.safeParse({ ...saved, groupId: 'not-a-uuid' }).success).toBe(false)
  })

  it('declares its feature, RPCs and notification, kept off phones', () => {
    expect(CORE_FEATURES).toContain('agent-groups')
    expect(rpcSchemas['agentGroups.save'].params.parse({ name: ' Ops ' })).toEqual({ name: 'Ops' })
    expect(rpcSchemas['agentProfiles.setGroup'].params.safeParse({ ids: [], groupId: null }).success).toBe(false)
    expect(rpcSchemas['agentProfiles.setGroup'].params.parse({ ids: [id], groupId: null })).toEqual({ ids: [id], groupId: null })
    expect(rpcSchemas['agentProfiles.save'].params.parse({ name: 'New', agent: 'claude', groupId: other }).groupId).toBe(other)
    expect(rpcNotificationSchemas['agentGroups.changed'].parse({ groups: [] })).toEqual({ groups: [] })
    for (const method of ['agentGroups.list', 'agentGroups.save', 'agentGroups.delete', 'agentProfiles.setGroup']) expect(Object.keys(MOBILE_METHODS)).not.toContain(method)
  })
})
