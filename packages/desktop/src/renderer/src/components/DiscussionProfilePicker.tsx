import { checkDiscussionProfile, type AgentProfile } from '@antumi/protocol'
import { withGroupSections } from '../agent-groups'
import { useCore } from '../core-store'
import { t } from '../i18n'
import { AgentAvatar } from './AgentAvatar'
import { ChatPicker } from './ChatPicker'

// Whether a group chat member is a saved agent, and which: set up here alone, or one of those that
// can sit in a group chat and is not another member already. One picked before that no longer can
// (gone, archived, for chat platforms alone) stays shown, and cannot be picked again.
export function DiscussionProfilePicker({ value, taken, disabled, placement = 'below', onChange }: {
  value: string | undefined
  // Saved agents other members are.
  taken: readonly string[]
  disabled: boolean
  placement?: 'above' | 'below'
  onChange: (profile: AgentProfile | null) => void
}) {
  const profiles = useCore((state) => state.agentProfiles)
  const groups = useCore((state) => state.agentGroups)
  const current = value ? profiles[value] : undefined
  const unavailable = value && checkDiscussionProfile(current) !== null
  const offered = Object.values(profiles)
    .filter((item) => checkDiscussionProfile(item) === null && (item.id === value || !taken.includes(item.id)))
    .sort((a, b) => a.name.localeCompare(b.name))
  return (
    <ChatPicker
      label={t('AgentProfiles.role')}
      value={value ?? ''}
      placeholder={t('AgentProfiles.customMember')}
      placement={placement}
      disabled={disabled}
      options={[
        { value: '', label: t('AgentProfiles.customMember') },
        ...(unavailable ? [{ value, label: current?.name ?? t('DiscussionDraft.profileUnavailable'), disabled: true }] : []),
        ...withGroupSections(offered, (item) => item.groupId, groups, t('AgentGroups.ungrouped'))
          .map((item) => ({ value: item.id, label: item.name, description: item.description || null, icon: <AgentAvatar id={item.id} />, section: item.section }))
      ]}
      onChange={(id) => onChange(id ? profiles[id] ?? null : null)}
    />
  )
}
