import type { AgentKind } from '@antumi/protocol'
import { ProfileAvatar } from './AgentAvatar'
import { AgentIcon } from './icons'

// A group chat member's mark: the face of the saved agent it is (its agent's logo once that agent is
// gone), else its agent's logo.
export function DiscussionMemberMark({ member }: { member: { agent: AgentKind; profileId?: string | null } }) {
  return member.profileId ? <ProfileAvatar profile={{ id: member.profileId, agent: member.agent }} /> : <AgentIcon agent={member.agent} />
}
