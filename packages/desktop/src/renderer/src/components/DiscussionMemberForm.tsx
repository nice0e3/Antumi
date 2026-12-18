import { t, tr } from '../i18n'
import { useCallback, useState } from 'react'
import { checkAddDiscussionMember, MAX_DISCUSSION_MEMBERS, type AgentKind, type AgentProfile, type ChatPermissionMode, type Discussion } from '@antumi/protocol'
import { agentDefaultModelChoice, resolveEffectiveModelChoice, resolveModel, useAgentCatalog } from '../agent-models'
import { discussionModeBlocked } from '../discussion-member-mode'
import { addDiscussionMember, defaultMemberName } from '../discussions'
import { useInstalledAgents } from '../installed-agents'
import { agentLabel } from '../labels'
import { providerFor } from '../model-provider-choice'
import { useCore, useDiscussionMemberModesSupported, useDiscussionModelProvidersSupported, useDiscussionProfilesSupported } from '../core-store'
import { AgentRoutePicker } from './AgentRoutePicker'
import { DiscussionMemberModePicker } from './MemberModePicker'
import { DiscussionProfilePicker } from './DiscussionProfilePicker'
import { AgentIcon } from './icons'
import { Popover } from './Popover'

// A name no member has: the agent's and model's, numbered when another already goes by it.
function freeName(base: string, taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.toLowerCase()))
  if (!used.has(base.toLowerCase())) return base
  for (let n = 2; ; n++) if (!used.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`
}

export function MemberForm({ discussion, onDone }: { discussion: Discussion; onDone: () => void }) {
  const installed = useInstalledAgents()
  const [profile, setProfile] = useState<AgentProfile | null>(null)
  const [own, setAgent] = useState<AgentKind>(installed[0] ?? 'claude')
  const [ownProvider, setModelProvider] = useState<string | undefined>()
  const [ownModel, setModel] = useState<string | undefined>()
  const [ownEffort, setEffort] = useState<string | undefined>()
  // A saved agent joins as it is: its agent, model and name, not the form's.
  const agent = profile?.agent ?? own
  const modelProvider = profile ? profile.modelProvider ?? undefined : ownProvider
  const model = profile ? profile.model ?? undefined : ownModel
  const effort = profile ? profile.effort ?? undefined : ownEffort
  const [permissionMode, setPermissionMode] = useState<ChatPermissionMode | undefined>()
  const [name, setName] = useState<string | null>(null)
  const [role, setRole] = useState('')
  const [busy, setBusy] = useState(false)
  const providersSupported = useDiscussionModelProvidersSupported()
  const modesSupported = useDiscussionMemberModesSupported()
  const profilesSupported = useDiscussionProfilesSupported()
  const providers = useCore((state) => state.modelProviders)
  const agentDefaultModels = useCore((state) => state.chatSettings?.agentDefaultModels)
  const provider = providersSupported ? providerFor(providers, modelProvider, agent) : null
  const catalog = useAgentCatalog(agent, true, provider, modelProvider)
  const agentDefault = agentDefaultModelChoice(agent, modelProvider, agentDefaultModels, catalog)
  const resolved = resolveModel(catalog, resolveEffectiveModelChoice({ model, effort }, agentDefault))
  const names = discussion.members.map((member) => member.name)
  const shownName = profile?.name ?? name ?? freeName(defaultMemberName(agent, model ?? null), names)
  const taken = names.some((each) => each.toLowerCase() === shownName.trim().toLowerCase())
  const blockedMode = modesSupported && discussionModeBlocked(agent, permissionMode)
  const add = async () => {
    if (busy || taken || blockedMode || !shownName.trim()) return
    setBusy(true)
    const added = await addDiscussionMember(discussion.id, {
      ...(profile ? { profileId: profile.id } : {}),
      agent, name: shownName.trim(), role: role.trim(),
      ...(modelProvider ? { modelProvider } : {}),
      ...(model ? { model } : {}), ...(effort && resolved.effort ? { effort: resolved.effort } : {}),
      ...(modesSupported && permissionMode ? { permissionMode } : {})
    })
    setBusy(false)
    if (added) onDone()
  }
  return (
    <form className="note-form discussion-member-form" data-provider={providersSupported || undefined} onSubmit={(event) => { event.preventDefault(); void add() }}>
      <p className="note-form-title">{t('DiscussionMemberForm.addAMember')}</p>
      <p className="menu-note">{t('DiscussionMemberForm.theySeeAllEarlierPostsAndJoinFrom')}</p>
      <div className="discussion-member-form-pickers">
        {profilesSupported && <DiscussionProfilePicker
          value={profile?.id}
          taken={discussion.members.flatMap((member) => (member.profileId ? [member.profileId] : []))}
          disabled={busy}
          onChange={(next) => { setProfile(next); setPermissionMode(undefined) }}
        />}
        {profile ? <span className="discussion-draft-engine muted"><AgentIcon agent={agent} />{[agentLabel(agent), resolved.model?.label ?? model].filter(Boolean).join(' · ')}</span> : <>
          <AgentRoutePicker
            agent={agent}
            agents={installed}
            onAgent={(next) => {
              if (next === agent) return
              setAgent(next)
              setModelProvider(undefined)
              setModel(undefined)
              setEffort(undefined)
              setPermissionMode(undefined)
            }}
            catalog={catalog}
            choice={{ model, effort }}
            defaultSelection={agentDefault}
            modelProvider={modelProvider ?? null}
            onProvider={providersSupported ? (next) => { setModelProvider(next ?? undefined); setModel(undefined); setEffort(undefined) } : undefined}
            disabled={busy}
            onChange={(next) => { setModel(next.model); setEffort(next.effort) }}
          />
        </>}
        {modesSupported && <DiscussionMemberModePicker
          agent={agent}
          model={resolved.model}
          onProvider={Boolean(provider)}
          loading={catalog === undefined}
          value={permissionMode}
          profile={profile}
          placement="below"
          disabled={busy}
          onChange={setPermissionMode}
        />}
      </div>
      <label className="discussion-member-form-field">
        <span>{t('DiscussionDraft.nameForMentions')}</span>
        <input className="input" value={shownName} maxLength={60} disabled={busy} readOnly={Boolean(profile)} title={profile ? t('DiscussionDraft.nameFromAgent') : undefined} onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="discussion-member-form-field">
        <span>{t('DiscussionDraft.positionOrPerspective')}</span>
        <input className="input" value={role} maxLength={2000} placeholder={t('DiscussionMemberForm.optionalEGCritic')} disabled={busy} onChange={(event) => setRole(event.target.value)} />
      </label>
      {taken && <p className="discussion-draft-error">{tr('DiscussionMemberForm.aMemberNamedAlreadyExistsChooseAnotherName', { value1: shownName.trim() })}</p>}
      <div className="note-form-actions">
        <button type="button" className="button ghost" disabled={busy} onClick={onDone}>{t('ChatCommandSettings.cancel')}</button>
        <button type="submit" className="button primary" disabled={busy || taken || blockedMode || !shownName.trim()}>{t('DiscussionMemberForm.join')}</button>
      </div>
    </form>
  )
}

// The end of the member row: a member joins from here, up to the limit.
export function AddMemberButton({ discussion }: { discussion: Discussion }) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const full = checkAddDiscussionMember(discussion) !== null
  return (
    <li className="discussion-member discussion-member-add">
      <span className="menu-anchor">
        <button
          type="button"
          className="discussion-member-open"
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={full}
          data-tooltip={full ? t('DiscussionMemberForm.upToMembers', { MAX_DISCUSSION_MEMBERS: MAX_DISCUSSION_MEMBERS }) : t('DiscussionMemberForm.addAMemberToSpeakFromTheNext')}
          onClick={() => setOpen((current) => !current)}
        >{t('DiscussionMemberForm.member')}</button>
        {open && <Popover label={t('DiscussionMemberForm.addAMember')} onClose={close}><MemberForm discussion={discussion} onDone={close} /></Popover>}
      </span>
    </li>
  )
}
