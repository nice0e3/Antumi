import type { AgentKind } from '@antumi/protocol'
import { agentDefaultModelChoice, resolveEffectiveModelChoice, resolveModel, useAgentCatalog } from '../agent-models'
import { useCore, useDiscussionModelProvidersSupported } from '../core-store'
import type { MemberRole } from '../discussion-flow'
import { memberAsJoining, memberProfileUnavailable, type DiscussionMemberDraft } from '../discussions'
import { localized, t } from '../i18n'
import { agentLabel } from '../labels'
import { providerFor } from '../model-provider-choice'
import { DiscussionMemberFields } from './DiscussionMemberRow'
import { DiscussionMemberMark } from './DiscussionMemberMark'
import { TrashIcon } from './icons'
import { Popover } from './Popover'

const ROLE_LABELS: Readonly<Record<MemberRole, string>> = localized(() => ({
  chair: t('DiscussionDraft.roleChair'),
  author: t('DiscussionDraft.roleAuthor'),
  reviewer: t('DiscussionDraft.roleReviewer'),
  researcher: t('DiscussionDraft.roleResearcher')
}))

// One member of a new group chat as a card: its face, name, part in the format and where it runs.
// Clicking it opens what a saved config's row edits beside it. `lead`: the part it would take as the
// chair, offered on the card and in the editor; absent for the chair, and where there is none.
export function DiscussionMemberCard({ member: picked, index, name, role, lead, agents, takenProfiles, busy, removable, editing, onEdit, onClose, onChange, onRemove, onLead }: {
  member: DiscussionMemberDraft
  index: number
  name: string
  role: MemberRole | null
  lead: 'chair' | 'author' | null
  agents: readonly AgentKind[]
  takenProfiles: readonly string[]
  busy: boolean
  removable: boolean
  editing: boolean
  onEdit: () => void
  onClose: () => void
  onChange: (next: DiscussionMemberDraft) => void
  onRemove: () => void
  onLead: () => void
}) {
  const providersSupported = useDiscussionModelProvidersSupported()
  const providers = useCore((state) => state.modelProviders)
  const profiles = useCore((state) => state.agentProfiles)
  const agentDefaultModels = useCore((state) => state.chatSettings?.agentDefaultModels)
  const member = memberAsJoining(picked, profiles)
  const unavailable = memberProfileUnavailable(member, profiles)
  const effectiveProvider = providersSupported ? member.modelProvider : undefined
  const provider = providersSupported ? providerFor(providers, member.modelProvider, member.agent) : null
  const catalog = useAgentCatalog(member.agent, true, provider, effectiveProvider)
  const agentDefault = agentDefaultModelChoice(member.agent, effectiveProvider, agentDefaultModels, catalog)
  const { model } = resolveModel(catalog, resolveEffectiveModelChoice({ model: member.model, effort: member.effort }, agentDefault))
  const leadLabel = lead && t(lead === 'author' ? 'DiscussionDraft.makeAuthor' : 'DiscussionDraft.makeChair')
  return (
    <li className="discussion-draft-card menu-anchor" data-unavailable={unavailable || undefined}>
      <button
        type="button"
        className="discussion-draft-card-main"
        aria-haspopup="dialog"
        aria-expanded={editing}
        disabled={busy}
        data-tooltip={picked.role.trim() || undefined}
        onClick={editing ? onClose : onEdit}
      >
        <span className="discussion-draft-face"><DiscussionMemberMark member={member} /></span>
        <span className="discussion-draft-card-text">
          <span className="discussion-draft-card-name">
            <span className="discussion-draft-card-label">{name}</span>
            {role && <span className="discussion-draft-badge" data-lead={role === 'chair' || role === 'author' || undefined}>{ROLE_LABELS[role]}</span>}
          </span>
          <span className="discussion-draft-card-sub">{[model?.label ?? member.model ?? agentDefault?.model ?? agentLabel(member.agent), t('DiscussionDraft.readOnlyShort')].join(' · ')}</span>
        </span>
      </button>
      {leadLabel && <button type="button" className="discussion-draft-card-lead" disabled={busy} onClick={onLead}>{leadLabel}</button>}
      {editing && (
        <Popover label={t('DiscussionDraft.editMember', { name })} onClose={onClose}>
          <div className="discussion-member-editor">
            <DiscussionMemberFields member={picked} index={index} agents={agents} takenProfiles={takenProfiles} busy={busy} onChange={onChange} />
            <div className="discussion-member-editor-actions">
              {leadLabel && <button type="button" className="button" disabled={busy} onClick={onLead}>{leadLabel}</button>}
              <button type="button" className="button ghost discussion-member-editor-remove" disabled={busy || !removable} onClick={onRemove}>
                <TrashIcon />{t('DiscussionDraft.remove')}
              </button>
            </div>
          </div>
        </Popover>
      )}
    </li>
  )
}
