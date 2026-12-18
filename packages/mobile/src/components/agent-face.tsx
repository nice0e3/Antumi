import { useMemo } from 'react'
import { SvgXml } from 'react-native-svg'
import type { AgentProfile, AgentProfileAvatar } from '@antumi/protocol'
import { useSession } from '../session'
import { agentAvatarXml } from './agent-mascots'

// A saved agent's face, as the desktop draws it.
export type Face = { id: string; avatar?: AgentProfileAvatar }

// Frameless, in the drawing's own colours, which no theme token reaches, as on the desktop.
export function MascotFace({ face, size }: { face: Face; size: number }) {
  const { id, avatar } = face
  const xml = useMemo(() => agentAvatarXml(id, avatar), [id, avatar])
  return <SvgXml xml={xml} width={size} height={size} />
}

export function profileFace(profile: Pick<AgentProfile, 'id' | 'avatar'>): Face {
  return profile.avatar ? { id: profile.id, avatar: profile.avatar } : { id: profile.id }
}

// The face of a saved agent the computer lists; null for an agent called as it is, whose stand-in
// profile has no face of its own and keeps its agent's mark, or where the list is not read yet.
export function useSavedFace(profileId: string | null | undefined): Face | null {
  const profile = useSession((s) => profileId ? s.agents?.find((each) => each.id === profileId) : undefined)
  return useMemo(() => profile ? profileFace(profile) : null, [profile])
}
