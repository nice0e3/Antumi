import type { Squad, SquadMember } from '@antumi/protocol'

type Member = Pick<SquadMember, 'id' | 'name' | 'role' | 'profileId' | 'profile'>

// The default template calls it 本地兜底执行员 (Local fallback worker). A team may also name the
// member itself, and profiles can designate a fallback through fallbackProfileId.
export function fallbackMemberIds(squad: Pick<Squad, 'members'>): Set<string> {
  const designated = new Set(squad.members.flatMap((member) => member.profile?.fallbackProfileId ? [member.profile.fallbackProfileId] : []))
  // A leader's role may talk about the fallback; only the member's and its profile's own names
  // identify the fallback role itself.
  const looksLikeFallback = (member: Member): boolean => /兜底|fallback/i.test([member.name, member.profile?.name].filter(Boolean).join(' '))
  return new Set(squad.members
    .filter((member) => looksLikeFallback(member) || Boolean(member.profileId && designated.has(member.profileId)))
    .map((member) => member.id))
}
