import { useEffect, useId, useRef, useState } from 'react'
import {
  DEFAULT_DISCUSSION_REQUIREMENTS,
  DiscussionPresetFields,
  DiscussionPresetName,
  MAX_DISCUSSION_MEMBERS,
  MIN_DISCUSSION_MEMBERS,
  type AgentKind,
  type DiscussionFormat,
  type DiscussionPreset
} from '@antumi/protocol'
import { discussionModeBlocked } from '../discussion-member-mode'
import { discussionPresetCopySeed } from '../configuration-copy'
import { askConfirm } from '../confirm-dialog'
import {
  dismissError,
  openDiscussionDraftPreset,
  useCore,
  useDiscussionFormatsSupported,
  useDiscussionFreeSupported,
  useDiscussionModelProvidersSupported,
  useDiscussionProfilesSupported,
  useDiscussionRequirementsSupported
} from '../core-store'
import { timeAgo } from '../conversation-state'
import { availableFormats, defaultRounds, DISCUSSION_FORMATS } from '../discussion-formats'
import { debateStances } from '../discussion-requirements'
import {
  defaultMemberName,
  deleteDiscussionPreset,
  discussionPresetDraftSettings,
  memberAsJoining,
  saveDiscussionPreset,
  type DiscussionMemberDraft
} from '../discussions'
import { t, tr } from '../i18n'
import { useInstalledAgents } from '../installed-agents'
import { reasonText } from '../labels'
import { matchesListSearch, searchNeedle } from '../list-search'
import { usePreferences } from '../preferences'
import { AgentsPageHeader } from './AgentsPageHeader'
import { effortLabel } from './ChatOptionsBar'
import { ChatPicker } from './ChatPicker'
import { SupportActions } from './ContactAuthor'
import { DiscussionMemberRow } from './DiscussionMemberRow'
import { DiscussionRequirements } from './DiscussionRequirements'
import { DiscussionRoundsPicker } from './DiscussionRoundsPicker'
import {
  CopyIcon,
  GroupChatIcon,
  PencilIcon,
  PlusIcon,
  TrashIcon
} from './icons'
import { DiscussionMemberMark } from './DiscussionMemberMark'
import { ListSearch } from './ListSearch'

function presetMetaText(preset: DiscussionPreset): string {
  const parts = [
    t('DiscussionPresets.metaSummary', {
      count: preset.members.length,
      format: DISCUSSION_FORMATS[preset.format].label
    })
  ]
  if (preset.format === 'review') {
    parts.push(t('DiscussionPresets.revisionsShort', { rounds: preset.maxRounds }))
  } else if (preset.format === 'roundtable') {
    parts.push(t('DiscussionPresets.roundsShort', { rounds: preset.maxRounds }))
  }
  if (preset.anonymous) {
    parts.push(t('DiscussionDraft.anonymousShort'))
  }
  return parts.join(' \u00b7 ')
}

function defaultPresetMembers(
  installed: readonly AgentKind[],
  defaultProvider: (agent: AgentKind) => string | undefined
): DiscussionMemberDraft[] {
  const first = installed[0] ?? 'claude'
  const second = installed.find((agent) => agent !== first) ?? first
  const firstProvider = defaultProvider(first)
  const secondProvider = defaultProvider(second)
  return [
    {
      key: crypto.randomUUID(),
      agent: first,
      ...(firstProvider ? { modelProvider: firstProvider } : {}),
      name: null,
      role: ''
    },
    {
      key: crypto.randomUUID(),
      agent: second,
      ...(secondProvider ? { modelProvider: secondProvider } : {}),
      name: first === second ? `${defaultMemberName(second, null)} 2` : null,
      role: ''
    }
  ]
}

export function PresetEditor({
  preset,
  seed,
  onBusyChange,
  onCancel,
  onSaved
}: {
  preset: DiscussionPreset | null
  seed: DiscussionPresetFields | null
  onBusyChange?: (busy: boolean) => void
  onCancel: () => void
  onSaved: (saved: DiscussionPreset) => void
}) {
  const installed = useInstalledAgents()
  const formatsSupported = useDiscussionFormatsSupported()
  const providersSupported = useDiscussionModelProvidersSupported()
  const requirementsSupported = useDiscussionRequirementsSupported()
  const profilesSupported = useDiscussionProfilesSupported()
  const profiles = useCore((state) => state.agentProfiles)
  const freeSupported = useDiscussionFreeSupported()
  const available = availableFormats({ formats: formatsSupported, free: freeSupported })

  const baseline = preset ?? seed
  const initialDraft = baseline
    ? discussionPresetDraftSettings(
        {
          members: baseline.members.map((member) => ({ ...member, role: member.role ?? '' })),
          chair: baseline.chair,
          format: baseline.format ?? 'roundtable',
          maxRounds: baseline.maxRounds ?? defaultRounds(baseline.format ?? 'roundtable'),
          anonymous: baseline.anonymous ?? false,
          requirements: baseline.requirements ?? DEFAULT_DISCUSSION_REQUIREMENTS
        },
        () => crypto.randomUUID()
      )
    : null

  const defaultProvider = (agent: AgentKind) => {
    const picked = usePreferences.getState().defaultProviders[agent]
    return providersSupported && picked ? picked : undefined
  }

  const [name, setName] = useState(baseline?.name ?? '')
  const [description, setDescription] = useState(baseline?.description ?? '')
  const [members, setMembers] = useState<DiscussionMemberDraft[]>(
    () => initialDraft?.members ?? defaultPresetMembers(installed, defaultProvider)
  )
  const [chair, setChair] = useState(initialDraft?.chair ?? 0)
  const [format, setFormat] = useState<DiscussionFormat>(baseline?.format ?? 'roundtable')
  const [maxRounds, setMaxRounds] = useState(baseline?.maxRounds ?? defaultRounds(baseline?.format ?? 'roundtable'))
  const [anonymous, setAnonymous] = useState(baseline?.anonymous ?? false)
  const [requirements, setRequirements] = useState(baseline?.requirements ?? DEFAULT_DISCUSSION_REQUIREMENTS)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [serverError, setServerError] = useState(false)

  const form = useRef<HTMLFormElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const saving = useRef(false)
  const nameId = useId()
  const descId = useId()

  useEffect(() => () => onBusyChange?.(false), [onBusyChange])

  const reviewing = format === 'review'
  // A saved agent's member goes by the agent as it is now.
  const joining = members.map((member) => (profilesSupported ? memberAsJoining(member, profiles) : member))
  const names = joining.map((member) => (member.name ?? defaultMemberName(member.agent, member.model ?? null)).trim())

  const updateMember = (index: number, next: DiscussionMemberDraft) => {
    setMembers((current) => current.map((each, at) => (at === index ? next : each)))
    setError(null)
    setServerError(false)
  }

  const moveMember = (from: number, to: number) => {
    if (to < 0 || to >= members.length || from === to) return
    const next = [...members]
    const [moved] = next.splice(from, 1)
    if (!moved) return
    next.splice(to, 0, moved)
    setMembers(next)
    setChair((current) => {
      if (current === from) return to
      if (from < to && current > from && current <= to) return current - 1
      if (to < from && current >= to && current < from) return current + 1
      return current
    })
    setError(null)
  }

  const removeMember = (index: number) => {
    if (members.length <= MIN_DISCUSSION_MEMBERS) return
    setMembers(members.filter((_, at) => at !== index))
    setChair((current) => (current === index ? 0 : current > index ? current - 1 : current))
    setError(null)
  }

  const addMember = () => {
    if (members.length >= MAX_DISCUSSION_MEMBERS) return
    const agent = installed[members.length % Math.max(installed.length, 1)] ?? 'claude'
    const modelProvider = defaultProvider(agent)
    const candidate = defaultMemberName(agent, null)
    const used = new Set(names)
    let uniqueName: string | null = null
    if (used.has(candidate)) {
      let n = 2
      while (used.has(`${candidate} ${n}`)) n++
      uniqueName = `${candidate} ${n}`
    }
    setMembers([
      ...members,
      {
        key: crypto.randomUUID(),
        agent,
        ...(modelProvider ? { modelProvider } : {}),
        name: uniqueName,
        role: ''
      }
    ])
    setError(null)
  }

  const pickRequirementPreset = (pickedId: string) => {
    if (pickedId !== 'debate') return
    const stances = debateStances(members.length)
    setMembers(members.map((member, index) => ({ ...member, role: stances.roles[index] ?? '' })))
    setChair(stances.chair)
  }

  const save = async () => {
    if (saving.current) return
    const parsedName = DiscussionPresetName.safeParse(name)
    if (!parsedName.success) {
      setServerError(false)
      setError(t('DiscussionPresets.nameRequired'))
      nameInput.current?.focus()
      return
    }
    const blockedMode = joining.findIndex((member) => discussionModeBlocked(member.agent, member.permissionMode))
    if (blockedMode >= 0) {
      setServerError(false)
      setError(t('DiscussionDraft.memberPermissionBlocked', { name: names[blockedMode] ?? '' }))
      return
    }
    const parsed = DiscussionPresetFields.safeParse({
      name: parsedName.data,
      description: description.trim(),
      members: joining.map((member, index) => ({
        ...(profilesSupported && member.profileId ? { profileId: member.profileId } : {}),
        agent: member.agent,
        ...(providersSupported && member.modelProvider ? { modelProvider: member.modelProvider } : {}),
        ...(member.model ? { model: member.model } : {}),
        ...(member.effort ? { effort: member.effort } : {}),
        ...(member.permissionMode ? { permissionMode: member.permissionMode } : {}),
        name: names[index] ?? defaultMemberName(member.agent, member.model ?? null),
        role: member.role.trim()
      })),
      chair,
      format,
      maxRounds,
      anonymous,
      requirements: requirements.trim()
    })
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      const reason: unknown = issue?.code === 'custom' ? issue.params?.reason : undefined
      setServerError(false)
      setError(typeof reason === 'string' ? reasonText(reason, issue?.message ?? '') : issue?.message ?? t('DiscussionPresets.checkConfig'))
      return
    }
    saving.current = true
    setBusy(true)
    onBusyChange?.(true)
    setError(null)
    setServerError(false)
    const saved = await saveDiscussionPreset(parsed.data, preset?.id)
    saving.current = false
    if (!form.current) return
    setBusy(false)
    onBusyChange?.(false)
    if (!saved) {
      const failure = useCore.getState().error
      dismissError()
      setServerError(true)
      setError(failure ?? t('DiscussionPresets.checkConfig'))
      return
    }
    onSaved(saved)
  }

  return (
    <form
      ref={form}
      className="squad-page-body squad-editor-form"
      onInvalidCapture={(event) => {
        event.preventDefault()
        setServerError(false)
        setError(t('DiscussionPresets.nameRequired'))
        nameInput.current?.focus()
      }}
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <p className="squad-block-hint muted">{t('DiscussionPresets.savedNote')}</p>
      <fieldset className="squad-fields" disabled={busy}>
        <label className="squad-field" htmlFor={nameId}>
          <span><b>{t('DiscussionPresets.nameLabel')}</b></span>
          <input
            ref={nameInput}
            id={nameId}
            className="input"
            autoFocus={!preset}
            value={name}
            maxLength={200}
            required
            placeholder={t('DiscussionPresets.namePlaceholder')}
            onChange={(event) => { setName(event.target.value); setError(null); setServerError(false) }}
          />
        </label>
        <label className="squad-field" htmlFor={descId}>
          <span>
            <b>{t('DiscussionPresets.descriptionLabel')}</b> <span className="muted">{t('Squads.optional')}</span>
          </span>
          <input
            id={descId}
            className="input"
            value={description}
            maxLength={2000}
            placeholder={t('DiscussionPresets.descriptionPlaceholder')}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
      </fieldset>

      <section className="squad-block" aria-label={t('DiscussionPresets.membersSection')}>
        <h3>{t('DiscussionPresets.membersSection')} <span className="muted">{members.length}</span></h3>
        <p className="muted squad-block-hint">{t('DiscussionPresets.membersHint')}</p>
        <ul className="discussion-draft-members discussion-preset-members" aria-label={t('DiscussionDraft.members')}>
          {members.map((member, index) => (
            <DiscussionMemberRow
              key={member.key}
              member={member}
              index={index}
              agents={installed}
              takenProfiles={members.flatMap((each, at) => (at !== index && each.profileId ? [each.profileId] : []))}
              chair={chair === index}
              chairGroup="discussion-preset-chair"
              author={reviewing}
              busy={busy}
              removable={members.length > MIN_DISCUSSION_MEMBERS}
              order={{ count: members.length, onMove: (to) => moveMember(index, to) }}
              onChange={(next) => updateMember(index, next)}
              onRemove={() => removeMember(index)}
              onChair={format === 'free' ? undefined : () => setChair(index)}
            />
          ))}
        </ul>
        {members.length < MAX_DISCUSSION_MEMBERS && (
          <button type="button" className="link-button discussion-draft-add" disabled={busy} onClick={addMember}>
            {t('DiscussionDraft.addMember')}
          </button>
        )}
      </section>

      <section className="squad-block" aria-label={t('DiscussionPresets.formatSection')}>
        <h3>{t('DiscussionPresets.formatSection')}</h3>
        <div className="discussion-preset-format-row">
          {formatsSupported && (
            <label className="discussion-preset-inline-field">
              <span>{t('discussionFormats.label')}</span>
              <ChatPicker
                label={t('discussionFormats.label')}
                value={format}
                placeholder={DISCUSSION_FORMATS[format].label}
                placement="below"
                disabled={busy}
                options={available.map((each) => ({
                  value: each,
                  label: DISCUSSION_FORMATS[each].label,
                  description: DISCUSSION_FORMATS[each].description
                }))}
                onChange={(value) => {
                  const next = available.find((each) => each === value)
                  if (!next || next === format) return
                  setFormat(next)
                  setMaxRounds(defaultRounds(next))
                }}
              />
            </label>
          )}
          <DiscussionRoundsPicker format={format} value={maxRounds} placement="below" disabled={busy} onChange={setMaxRounds} />
          <label className="discussion-preset-anonymous" data-tooltip={t('DiscussionDraft.useMemberABWithoutRevealingAgentOr')}>
            {tr('DiscussionDraft.anonymousPeerReview', {
              value1: (
                <input
                  type="checkbox"
                  checked={anonymous}
                  disabled={busy}
                  onChange={(event) => setAnonymous(event.target.checked)}
                />
              )
            })}
          </label>
        </div>
        {requirementsSupported && (
          <DiscussionRequirements
            value={requirements}
            onChange={setRequirements}
            disabled={busy}
            roundtable={format === 'roundtable'}
            onPreset={pickRequirementPreset}
          />
        )}
      </section>

      {error && (
        <p className="modal-error" role="alert">
          {error}
          {serverError && <SupportActions error={error} />}
        </p>
      )}
      <footer className="squad-editor-footer">
        <button type="button" className="button ghost" disabled={busy} onClick={onCancel}>
          {t('ChatCommandSettings.cancel')}
        </button>
        <button className="button primary" type="submit" disabled={busy}>
          {busy ? t('SourceSettingsSection.saving') : t('FileEditor.save')}
        </button>
      </footer>
    </form>
  )
}

export function presetEditorHeaderBack(
  editing: boolean,
  editorBusy: boolean,
  onBack: () => void
): { label: string; disabled: boolean; onClick: () => void } | undefined {
  return editing ? { label: t('DiscussionPresets.back'), disabled: editorBusy, onClick: onBack } : undefined
}

export function DiscussionPresetsView({ editorBusy, onBusyChange }: { editorBusy: boolean; onBusyChange: (busy: boolean) => void }) {
  const presets = useCore((state) => state.discussionPresets)
  const [view, setView] = useState<'list' | 'editor'>('list')
  const [editingPreset, setEditingPreset] = useState<DiscussionPreset | null>(null)
  const [seed, setSeed] = useState<DiscussionPresetFields | null>(null)
  const [copyFrom, setCopyFrom] = useState<string | null>(null)
  const [editorKey, setEditorKey] = useState(() => crypto.randomUUID())
  const [query, setQuery] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)

  const sorted = [...presets].sort((a, b) => b.updatedAt - a.updatedAt)
  const shown = sorted.filter((preset) => matchesListSearch(preset, query))
  const searching = searchNeedle(query) !== ''
  const now = Date.now()

  const create = () => {
    setEditingPreset(null)
    setSeed(null)
    setCopyFrom(null)
    setEditorKey(crypto.randomUUID())
    setView('editor')
  }

  const edit = (preset: DiscussionPreset) => {
    setEditingPreset(preset)
    setSeed(null)
    setCopyFrom(null)
    setEditorKey(crypto.randomUUID())
    setView('editor')
  }

  const copy = (source: DiscussionPreset) => {
    setEditingPreset(null)
    setSeed(discussionPresetCopySeed(source, sorted))
    setCopyFrom(source.id)
    setEditorKey(crypto.randomUUID())
    setView('editor')
  }

  const leave = (force = false) => {
    if (!force && editorBusy) return
    setView('list')
    setEditingPreset(null)
    setSeed(null)
    setCopyFrom(null)
  }

  const remove = async (preset: DiscussionPreset) => {
    if (!await askConfirm({
      message: t('DiscussionPresets.deleteConfirm', { name: preset.name }),
      confirm: t('ChatCommandSettings.delete'),
      danger: true
    })) return
    setBusyId(preset.id)
    await deleteDiscussionPreset(preset.id)
    setBusyId((current) => (current === preset.id ? null : current))
  }

  const editing = view === 'editor'
  const headerTitle = editing
    ? editingPreset
      ? t('DiscussionPresets.editTitle', { name: editingPreset.name })
      : copyFrom
        ? t('DiscussionPresets.copyTitle')
        : t('DiscussionPresets.newTitle')
    : t('DiscussionPresets.title')

  return (
    <section
      className="worktrees-page agents-page discussion-presets-page"
      data-editing={editing || undefined}
      aria-label={t('DiscussionPresets.title')}
    >
      <AgentsPageHeader
        title={headerTitle}
        description={editing ? null : t('DiscussionPresets.description')}
        back={presetEditorHeaderBack(editing, editorBusy, () => leave())}
        closeDisabled={editorBusy}
        actions={
          !editing && (
            <button type="button" className="button primary" onClick={create}>
              <PlusIcon />
              {t('DiscussionPresets.create')}
            </button>
          )
        }
      />
      {editing ? (
        <PresetEditor
          key={editorKey}
          preset={editingPreset}
          seed={seed}
          onBusyChange={onBusyChange}
          onCancel={() => leave()}
          onSaved={() => leave(true)}
        />
      ) : (
        <section className="discussion-presets-section" aria-label={t('DiscussionPresets.title')}>
          <ListSearch
            label={t('DiscussionPresets.search')}
            hint={t('ListSearch.byNameOrDescription')}
            value={query}
            onChange={setQuery}
          />
          {searching && shown.length === 0 ? (
            <p className="worktrees-empty muted">{t('DiscussionPresets.noSearchMatches', { query: query.trim() })}</p>
          ) : (
            <>
              {!searching && shown.length === 0 && (
                <p className="agent-templates-empty muted">{t('DiscussionPresets.empty')}</p>
              )}
              <ul className="squad-cards discussion-preset-list">
                {shown.map((preset) => (
                  <li key={preset.id}>
                    <article className="squad-card agent-profile-card discussion-preset-card">
                      <button type="button" className="agent-profile-card-main" onClick={() => edit(preset)}>
                        <span className="squad-card-top">
                          <span className="squad-card-icon" aria-hidden="true"><GroupChatIcon /></span>
                          <span className="squad-card-name">{preset.name}</span>
                        </span>
                        <span className="squad-card-description" data-empty={!preset.description || undefined}>
                          {preset.description || t('Squads.noDescription')}
                        </span>
                        <span className="squad-card-members">
                          {preset.members.map((member, index) => (
                            <span
                              key={`${index}:${member.name}`}
                              className="squad-card-member"
                              data-lead={index === preset.chair || undefined}
                              title={[
                                member.name,
                                member.model ?? t('ChatPicker.defaultModel'),
                                member.effort ? effortLabel(member.effort) : null,
                                member.role
                              ].filter(Boolean).join(' · ')}
                            >
                              <DiscussionMemberMark member={member} />
                              {member.name}
                            </span>
                          ))}
                        </span>
                        <span className="squad-card-foot">
                          <span>{presetMetaText(preset)}</span>
                          <span className="squad-card-time">
                            {t('SourceInboxView.updated', { value1: timeAgo(preset.updatedAt, now) })}
                          </span>
                        </span>
                      </button>
                      <footer className="agent-profile-card-actions">
                        <button
                          type="button"
                          className="button"
                          onClick={() => openDiscussionDraftPreset(preset)}
                        >
                          {t('DiscussionPresets.start')}
                        </button>
                        <button
                          type="button"
                          className="tool-button"
                          aria-label={t('DiscussionPresets.edit')}
                          data-tooltip={t('DiscussionPresets.edit')}
                          onClick={() => edit(preset)}
                        >
                          <PencilIcon />
                        </button>
                        <button
                          type="button"
                          className="tool-button"
                          aria-label={t('CopyButton.copy')}
                          data-tooltip={t('CopyButton.copy')}
                          onClick={() => copy(preset)}
                        >
                          <CopyIcon />
                        </button>
                        <button
                          type="button"
                          className="tool-button"
                          aria-label={t('DiscussionPresets.delete')}
                          data-tooltip={t('DiscussionPresets.delete')}
                          disabled={busyId === preset.id}
                          onClick={() => void remove(preset)}
                        >
                          <TrashIcon />
                        </button>
                      </footer>
                    </article>
                  </li>
                ))}
                {!searching && (
                  <li>
                    <button type="button" className="squad-card squad-card-new" onClick={create}>
                      <span className="squad-card-plus"><PlusIcon /></span>
                      {t('DiscussionPresets.create')}
                      <span className="squad-card-new-hint">{t('DiscussionPresets.createHint')}</span>
                    </button>
                  </li>
                )}
              </ul>
            </>
          )}
        </section>
      )}
    </section>
  )
}
