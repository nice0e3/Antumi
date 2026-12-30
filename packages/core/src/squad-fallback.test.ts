import { describe, expect, it } from 'vitest'
import { AgentProfile, type SquadMember } from '@antumi/protocol'
import { fallbackMemberIds } from './squad-fallback'

const member = (id: string, name: string, extra: Partial<SquadMember> = {}): SquadMember => ({
  id, name, role: '', agent: 'claude', capability: 'develop', model: null, effort: null, ...extra
})

describe('recognising a fallback executor', () => {
  it('finds the built-in local fallback by name and a fallback designated by a profile', () => {
    const fallbackId = '00000000-0000-4000-8000-000000000003'
    const workerProfile = AgentProfile.parse({ id: '00000000-0000-4000-8000-000000000010', name: 'Worker', agent: 'claude', capability: 'develop', fallbackProfileId: fallbackId, createdAt: 0, updatedAt: 0, archivedAt: null })
    const squad = { members: [
      member('00000000-0000-4000-8000-000000000001', '流水线编排长', { role: '普通执行员优先，兜底成员最后使用' }),
      member('00000000-0000-4000-8000-000000000002', '流水线执行员-百智'),
      member(fallbackId, '本地兜底执行员'),
      member('00000000-0000-4000-8000-000000000004', 'Worker', { profileId: workerProfile.id, profile: workerProfile }),
      member('00000000-0000-4000-8000-000000000005', '实际上还是普通执行员', { profile: workerProfile })
    ] }
    expect([...fallbackMemberIds(squad)]).toEqual([fallbackId])
  })

  it('recognises English fallback names and does not treat a leader whose role mentions the fallback as one', () => {
    const squad = { members: [
      member('00000000-0000-4000-8000-000000000001', 'Lead', { role: 'Uses Local fallback worker only last' }),
      member('00000000-0000-4000-8000-000000000002', 'Local fallback worker')
    ] }
    expect([...fallbackMemberIds(squad)]).toEqual(['00000000-0000-4000-8000-000000000002'])
  })
})
