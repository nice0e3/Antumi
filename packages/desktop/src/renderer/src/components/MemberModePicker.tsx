import { useEffect } from 'react'
import { permissionModesForClient, restorePermissionMode, ChatPermissionMode, heldMode, startModes, type AgentKind, type AgentProfile, type ChatModel } from '@antumi/protocol'
import { t } from '../i18n'
import { useCore } from '../core-store'
import { discussionModeBlocked, memberMode } from '../discussion-member-mode'
import { modeDescription, modeOptions, modeTone, useAgentBackend } from './ChatOptionsBar'
import { ChatPicker } from './ChatPicker'

type Props = {
  agent: AgentKind
  model: ChatModel | undefined
  onProvider: boolean
  // While the model list loads the modes it offers are not known yet: nothing settles.
  loading: boolean
  value: ChatPermissionMode | undefined
  disabled: boolean
  placement?: 'above' | 'below'
  size?: 'field'
  onChange: (mode: ChatPermissionMode) => void
}

// A member's permission mode beside its agent and model (a group chat's, a team's developer), of
// those its agent and model offer before a start. The pick settles to what `settle` makes of them
// once it is not offered, so what the form holds is what it sends. offer: which of them the member
// may work in. held: the label it shows, not to be changed, where the saved agent it is holds it to
// a mode.
export function MemberModePicker({ agent, model, onProvider, loading, value, disabled, placement, size, onChange, offer, settle, held, warning }: Props & {
  offer?: (modes: ChatPermissionMode[]) => ChatPermissionMode[]
  settle: (offered: readonly ChatPermissionMode[]) => ChatPermissionMode
  held?: ((mode: ChatPermissionMode) => string) | null
  warning?: (mode: string) => string | undefined
}) {
  const backend = useAgentBackend(agent, onProvider)
  const modes = startModes(agent, model, backend, onProvider)
  const offered = offer ? offer(modes) : modes
  const mode = settle(offered)
  useEffect(() => {
    if (!loading && !held && value !== mode) onChange(mode)
  }, [loading, held, value, mode, onChange])
  return (
    <>
      <ChatPicker
        label={t('ChatHandoff.permissionMode')}
        value={mode}
        placeholder={t('ChatHandoff.permissionMode')}
        placement={placement}
        size={size}
        options={held ? [{ value: mode, label: held(mode) }] : modeOptions(agent, offered).map((option) => ({ ...option, description: warning?.(option.value) ?? option.description }))}
        tone={modeTone(mode)}
        title={warning?.(mode) ?? modeDescription(agent, mode) ?? undefined}
        disabled={disabled || Boolean(held)}
        onChange={(next) => {
          const picked = ChatPermissionMode.safeParse(next)
          if (picked.success) onChange(picked.data)
        }}
      />
      {warning?.(mode) && <p className="discussion-draft-error discussion-mode-warning" role="status">{warning(mode)}</p>}
    </>
  )
}

// A group chat member's: what the user picked, else the mode the saved agent it is holds it to,
// else the one its agent asks least in.
export function DiscussionMemberModePicker({ profile, ...props }: Props & { profile?: Pick<AgentProfile, 'permissions' | 'delegationMode'> | null }) {
  const nativeDshPresets = useCore((s) => s.rpc?.features.includes('dsh-native-permission-presets') ?? false)
  const nativeModes = useCore((s) => s.rpc?.features.includes('codebuddy-native-permission-modes') ?? false)
  const picked = props.value ? ChatPermissionMode.safeParse(restorePermissionMode(props.agent, props.value)).data : undefined
  return <MemberModePicker {...props}
    offer={(modes) => permissionModesForClient(props.agent, modes, nativeDshPresets)
      .filter((mode) => nativeModes || (mode !== 'dontAsk' && mode !== 'fullAccess'))}
    warning={(mode) => discussionModeBlocked(props.agent, mode) ? t('DiscussionDraft.permissionRequiresProtectedAttachments') : undefined}
    settle={(offered) => {
      if (props.value && offered.includes(props.value)) return props.value
      if (picked && offered.includes(picked)) return picked
      const usable = offered.filter((mode) => !discussionModeBlocked(props.agent, mode))
      return memberMode(props.agent, usable, profile ? heldMode(profile, usable) : null)
    }} />
}
