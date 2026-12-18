import { z } from 'zod'

// A named folder on the Agents page that saved agents are sorted into (feature agent-groups).
// A profile is in one group at most, by AgentProfile.groupId; groups have no order of their own.
export const MAX_AGENT_GROUP_NAME = 40
export const AgentGroupName = z.string().trim().min(1).max(MAX_AGENT_GROUP_NAME)
export const AgentGroup = z.object({ id: z.string().uuid(), name: AgentGroupName, createdAt: z.number(), updatedAt: z.number() })
export type AgentGroup = z.infer<typeof AgentGroup>

// Names are told apart as people read them, not by case or surrounding space.
export function agentGroupNameTaken(groups: readonly Pick<AgentGroup, 'id' | 'name'>[], name: string, exceptId?: string): boolean {
  const wanted = name.trim().toLocaleLowerCase()
  return groups.some((group) => group.id !== exceptId && group.name.toLocaleLowerCase() === wanted)
}

// By name, Chinese by pinyin and numbers by value, as every list of groups shows them.
export function sortAgentGroups<T extends Pick<AgentGroup, 'name'>>(groups: readonly T[]): T[] {
  return [...groups].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }))
}
