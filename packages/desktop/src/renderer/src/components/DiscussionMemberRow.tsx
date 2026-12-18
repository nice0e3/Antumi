import type { AgentKind } from '@antumi/protocol'
import { agentDefaultModelChoice, resolveEffectiveModelChoice, resolveModel, useAgentCatalog } from '../agent-models'
import { useCore, useDiscussionMemberModesSupported, useDiscussionModelProvidersSupported, useDiscussionProfilesSupported } from '../core-store'
import { defaultMemberName, memberAsJoining, memberProfileUnavailable, type DiscussionMemberDraft } from '../discussions'
import { localized, t, tr } from '../i18n'
import { agentLabel } from '../labels'
import { providerFor } from '../model-provider-choice'
import { DiscussionMemberModePicker } from './MemberModePicker'
import { DiscussionMemberModelPicker } from './DiscussionMemberModelPicker'
import { DiscussionProfilePicker } from './DiscussionProfilePicker'
import { AgentIcon, ArrowDownIcon, ArrowUpIcon, CloseIcon } from './icons'

const ROLE_HINTS = localized(() => ([t('DiscussionDraft.supporter'), t('DiscussionDraft.opponent'), t('DiscussionDraft.focusOnSecurityAndRisk'), t('DiscussionDraft.focusOnPerformanceAndCost'), t('DiscussionDraft.critic')]))

// One member of a group chat being set up, as a row of a saved config.
export function DiscussionMemberRow({ member: picked, index, agents, takenProfiles, chair, chairGroup, author, busy, removable, order, onChange, onRemove, onChair }: {
  member: DiscussionMemberDraft
  index: number
  agents: readonly AgentKind[]
  // Saved agents other members are.
  takenProfiles: readonly string[]
  chair: boolean
  // Each page's chair radios are a group of their own.
  chairGroup: string
  // A review's chair is its author, and the others review.
  author: boolean
  busy: boolean
  removable: boolean
  // Only where the order is the user's to change.
  order?: { count: number; onMove: (to: number) => void }
  onChange: (next: DiscussionMemberDraft) => void
  onRemove: () => void
  // Absent where the format has no chair, as a free chat.
  onChair?: () => void
}) {
  const profiles = useCore((state) => state.agentProfiles)
  const member = memberAsJoining(picked, profiles)
  const shownName = member.name ?? defaultMemberName(member.agent, member.model ?? null)
  const letter = <span className="discussion-draft-index">{String.fromCharCode(65 + index)}</span>
  return (
    <li className={order ? 'discussion-draft-member discussion-preset-member' : 'discussion-draft-member'}>
      {order ? (
        <span className="discussion-preset-order">
          {letter}
          <span className="discussion-preset-move">
            <button type="button" className="icon-button" aria-label={`${t('DiscussionPresets.moveUp')} (${shownName})`} data-tooltip={t('DiscussionPresets.moveUp')} disabled={busy || index === 0} onClick={() => order.onMove(index - 1)}>
              <ArrowUpIcon />
            </button>
            <button type="button" className="icon-button" aria-label={`${t('DiscussionPresets.moveDown')} (${shownName})`} data-tooltip={t('DiscussionPresets.moveDown')} disabled={busy || index === order.count - 1} onClick={() => order.onMove(index + 1)}>
              <ArrowDownIcon />
            </button>
          </span>
        </span>
      ) : letter}
      <DiscussionMemberFields member={picked} index={index} agents={agents} takenProfiles={takenProfiles} busy={busy} onChange={onChange} />
      {onChair && <label className="discussion-draft-chair" data-tooltip={author ? t('DiscussionDraft.theAuthorWritesTheDraft') : t('DiscussionDraft.theChairSummarizesWhenTheDiscussionEnds')}>{tr(author ? 'DiscussionDraft.author' : 'DiscussionDraft.chair', { value1: <input type="radio" name={chairGroup} checked={chair} disabled={busy} onChange={onChair} /> })}</label>}
      <button type="button" className="icon-button" aria-label={t('DiscussionDraft.removeMember', { value1: index + 1 })} data-tooltip={t('ChatQuoteCards.remove')} disabled={busy || !removable} onClick={onRemove}>
        <CloseIcon />
      </button>
    </li>
  )
}

// What a member is and how it speaks: the agent or saved agent it is, where it runs, its permission
// mode, then its name and stance. In a saved config's row, and in the new page's member editor.
export function DiscussionMemberFields({ member: picked, index, agents, takenProfiles, busy, onChange }: {
  member: DiscussionMemberDraft
  index: number
  agents: readonly AgentKind[]
  takenProfiles: readonly string[]
  busy: boolean
  onChange: (next: DiscussionMemberDraft) => void
}) {
  const providersSupported = useDiscussionModelProvidersSupported()
  const modesSupported = useDiscussionMemberModesSupported()
  const profilesSupported = useDiscussionProfilesSupported()
  const providers = useCore((state) => state.modelProviders)
  const profiles = useCore((state) => state.agentProfiles)
  const agentDefaultModels = useCore((state) => state.chatSettings?.agentDefaultModels)
  // A saved agent's member shows the agent as it is now, which is how it joins.
  const member = memberAsJoining(picked, profiles)
  const profile = member.profileId ? profiles[member.profileId] : undefined
  const unavailable = memberProfileUnavailable(member, profiles)
  const effectiveProvider = providersSupported ? member.modelProvider : undefined
  const provider = providersSupported ? providerFor(providers, member.modelProvider, member.agent) : null
  const catalog = useAgentCatalog(member.agent, true, provider, effectiveProvider)
  const agentDefault = agentDefaultModelChoice(member.agent, effectiveProvider, agentDefaultModels, catalog)
  const { model } = resolveModel(catalog, resolveEffectiveModelChoice({ model: member.model, effort: member.effort }, agentDefault))
  const shownName = member.name ?? defaultMemberName(member.agent, member.model ?? null)
  return (
    <>
      <div className="discussion-draft-config">
        {profilesSupported && (
          <DiscussionProfilePicker
            value={member.profileId}
            taken={takenProfiles}
            disabled={busy}
            onChange={(next) => onChange(next
              ? { key: member.key, profileId: next.id, agent: next.agent, name: next.name, role: member.role }
              : { key: member.key, agent: member.agent, name: null, role: member.role })}
          />
        )}
        {member.profileId ? (
          <span className="discussion-draft-engine muted" title={[agentLabel(member.agent), model?.label ?? member.model ?? agentDefault?.model].filter(Boolean).join(' · ')}>
            <AgentIcon agent={member.agent} />{[agentLabel(member.agent), model?.label ?? member.model ?? agentDefault?.model].filter(Boolean).join(' · ')}
          </span>
        ) : <>
          <DiscussionMemberModelPicker
            agent={member.agent}
            agents={agents}
            onAgent={(agent) => { if (agent !== picked.agent) onChange({ ...picked, agent, modelProvider: undefined, model: undefined, effort: undefined, permissionMode: undefined }) }}
            member={member}
            catalog={catalog}
            provider={provider}
            providersSupported={providersSupported}
            defaultSelection={agentDefault}
            disabled={busy}
            placement="above"
            onChange={onChange}
            onProvider={(modelProvider) => onChange({ ...picked, modelProvider: modelProvider ?? undefined, model: undefined, effort: undefined })}
          />
        </>}
        {modesSupported && (
          <DiscussionMemberModePicker
            agent={member.agent}
            model={model}
            onProvider={Boolean(provider)}
            loading={catalog === undefined}
            value={member.permissionMode}
            profile={profile}
            disabled={busy}
            onChange={(permissionMode) => onChange({ ...picked, permissionMode })}
          />
        )}
      </div>
      <div className="discussion-draft-voice">
        {/* The name is what @ picks the member by: the @ says so where no head row does. */}
        <label className="discussion-draft-name" data-tooltip={member.profileId ? t('DiscussionDraft.nameFromAgent') : t('DiscussionDraft.nameForMentions')}>
          <span aria-hidden="true">@</span>
          <input
            aria-label={t('DiscussionDraft.memberSNameUsedToMentionThem', { value1: index + 1 })}
            value={shownName}
            maxLength={60}
            disabled={busy}
            readOnly={Boolean(member.profileId)}
            onChange={(event) => onChange({ ...picked, name: event.target.value })}
            onBlur={() => { if (member.name !== null && !member.name.trim()) onChange({ ...picked, name: null }) }}
          />
        </label>
        <input
          className="discussion-draft-role"
          aria-label={t('DiscussionDraft.memberSPositionOrPerspective', { value1: index + 1 })}
          placeholder={t('DiscussionDraft.optionalEG', { value1: ROLE_HINTS[index % ROLE_HINTS.length] })}
          value={member.role}
          maxLength={2000}
          disabled={busy}
          onChange={(event) => onChange({ ...picked, role: event.target.value })}
        />
      </div>
      {unavailable && <p className="discussion-draft-error discussion-draft-member-issue">{t('DiscussionDraft.profileUnavailableNote', { name: profile?.name ?? picked.name ?? '' })}</p>}
    </>
  )
}
