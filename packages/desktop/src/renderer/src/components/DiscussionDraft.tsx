import { useDiscussionAttachments } from './DiscussionAttachments'
import { getLocale, t, tr } from '../i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import { DEFAULT_DISCUSSION_REQUIREMENTS, MAX_DISCUSSION_MEMBERS, MAX_DISCUSSION_TEXT, MIN_DISCUSSION_MEMBERS, type AgentKind, type Discussion, type DiscussionFormat, type DiscussionPreset } from '@antumi/protocol'
import { closeConversationDraft, openDiscussionPresets, selectDiscussion, useCore, useDiscussionFormatsSupported, useDiscussionFreeSupported, useDiscussionMemberModesSupported, useDiscussionModelProvidersSupported, useDiscussionPresetsSupported, useDiscussionProfilesSupported, useDiscussionRequirementsSupported, type DraftCarry } from '../core-store'
import { composerDraft } from '../composer-drafts'
import { createDiscussion, defaultMemberName, discussionPresetDraftSettings, loadDiscussionPosts, memberAsJoining, memberProfileUnavailable, type DiscussionDraftSettings, type DiscussionMemberDraft } from '../discussions'
import { useInstalledAgents } from '../installed-agents'
import { agentLabel } from '../labels'
import { usePreferences } from '../preferences'
import { useChatTypeface } from '../chat-typeface'
import { useShortcutLabel } from '../keyboard-shortcuts'
import { ChatPicker } from './ChatPicker'
import { sendsMessage } from './ChatComposer'
import { DiscussionFlowStrip } from './DiscussionFlowStrip'
import { DiscussionFormatCards } from './DiscussionFormatCards'
import { discussionModeBlocked } from '../discussion-member-mode'
import { DiscussionMemberCard } from './DiscussionMemberCard'
import { DiscussionRoundsPicker } from './DiscussionRoundsPicker'
import { ChevronDownIcon, CloseIcon, EnterIcon } from './icons'
import { Popover } from './Popover'
import { ProjectPicker } from './ProjectPicker'
import { DiscussionRequirements } from './DiscussionRequirements'
import { DraftModeSwitch } from './DraftModeSwitch'
import { availableFormats, chosenFormat, defaultRounds, DISCUSSION_FORMATS, FORMAT_REASON, REASON_OF, recommendFormat, type FormatChoice } from '../discussion-formats'
import { flowSteps, memberRole } from '../discussion-flow'
import { useFormatSuggestion } from '../discussion-format-suggestion'
import { debateStances } from '../discussion-requirements'
import { useVoiceInput } from '../voice/use-voice-input'
import { VoiceErrorNotice, VoiceInputButton, VoicePreviewBar } from './VoiceInputButton'
import './discussion-draft.css'

// Saved configs shown as chips; the rest are under 更多.
const PRESET_CHIPS = 3

// What the page holds besides what is written, kept while the app runs so switching to one agent
// and back finds the members as they were.
let kept: DiscussionDraftSettings | null = null

function membersFor(installed: readonly AgentKind[], carry: DraftCarry | null): DiscussionMemberDraft[] {
  const first = carry?.agent ?? installed[0] ?? 'claude'
  const second = installed.find((agent) => agent !== first) ?? first
  return [
    {
      key: crypto.randomUUID(), agent: first,
      ...(carry?.modelProvider ? { modelProvider: carry.modelProvider } : {}),
      ...(carry?.model ? { model: carry.model } : {}),
      name: null, role: ''
    },
    { key: crypto.randomUUID(), agent: second, name: null, role: '' }
  ]
}

function settingsFrom(from: Discussion): DiscussionDraftSettings {
  return {
    choice: from.format,
    members: from.members.map((member) => ({
      key: crypto.randomUUID(), agent: member.agent,
      ...(member.profileId ? { profileId: member.profileId } : {}),
      modelProvider: member.modelProvider ?? undefined,
      model: member.model ?? undefined, effort: member.effort ?? undefined,
      permissionMode: member.permissionMode ?? undefined,
      name: member.name, role: member.role
    })),
    chair: Math.max(0, from.members.findIndex((member) => member.id === from.chairId)),
    rounds: from.maxRounds,
    anonymous: from.anonymous,
    requirements: from.requirements ?? DEFAULT_DISCUSSION_REQUIREMENTS
  }
}

export type DiscussionDraftPresetState = {
  topic: string
  projectPaths: string[]
  appliedPreset: DiscussionPreset | null
  choice: FormatChoice
  members: DiscussionMemberDraft[]
  chair: number
  roundsPicked: number | null
  anonymous: boolean
  requirements: string
}

// Switching or clearing a saved config in an open draft updates only the preset-owned lineup and
// discussion settings, keeping the user's current topic and selected projects intact.
export function applyPresetChoiceToDraft(
  state: DiscussionDraftPresetState,
  value: string,
  presets: readonly DiscussionPreset[],
  recommendedFormat: DiscussionFormat,
  available: readonly DiscussionFormat[]
): { next: DiscussionDraftPresetState; nextShownFormat?: DiscussionFormat } {
  if (!value) {
    return { next: { ...state, appliedPreset: null } }
  }
  const picked = presets.find((item) => item.id === value)
  if (!picked) return { next: state }
  const next = discussionPresetDraftSettings(picked)
  return {
    nextShownFormat: chosenFormat(next.choice, recommendedFormat, available),
    next: {
      ...state,
      appliedPreset: picked,
      choice: next.choice,
      members: next.members,
      chair: next.chair,
      roundsPicked: next.rounds,
      anonymous: next.anonymous,
      requirements: next.requirements
    }
  }
}

// The new page set to a group chat: the topic is written where a first message would be, the
// projects sit above it, and the members and options are in the middle. One begun from another
// group starts with its members, projects and options, for a topic of its own.
export function DiscussionDraft({ from, preset = null }: { from: Discussion | null; preset?: DiscussionPreset | null }) {
  const installed = useInstalledAgents()
  const sendKey = useShortcutLabel('send-message')
  const width = usePreferences((p) => p.chatWidth)
  const typeface = useChatTypeface()
  const requirementsSupported = useDiscussionRequirementsSupported()
  const providersSupported = useDiscussionModelProvidersSupported()
  const presetsSupported = useDiscussionPresetsSupported()
  const savedPresets = useCore((s) => s.discussionPresets)
  const profiles = useCore((s) => s.agentProfiles)
  const profilesSupported = useDiscussionProfilesSupported()
  const modesSupported = useDiscussionMemberModesSupported()
  // From one agent's draft: what was written, its projects, and its agent as the first member.
  const [carry] = useState(() => useCore.getState().conversationDraftCarry)
  const requested = useCore((s) => s.conversationDraftProjects)
  const [appliedPreset, setAppliedPreset] = useState<DiscussionPreset | null>(() => (from ? null : preset))
  // Going on from what a group chat produced, the format asked for comes along.
  const [settings] = useState<DiscussionDraftSettings>(() => {
    const base = from ? settingsFrom(from) : preset ? discussionPresetDraftSettings(preset) : kept ?? {
      choice: 'auto', members: membersFor(installed, providersSupported ? carry : carry && { ...carry, modelProvider: null }), chair: 0, rounds: null, anonymous: false, requirements: DEFAULT_DISCUSSION_REQUIREMENTS
    }
    return carry?.format ? { ...base, choice: carry.format, rounds: null } : base
  })
  const [topic, setTopic] = useState(() => carry?.text ?? '')
  const trimmedTopic = topic.trim()
  const topicTooLong = trimmedTopic.length > MAX_DISCUSSION_TEXT
  const topicInput = useRef<HTMLTextAreaElement>(null)
  const [projectPaths, setProjectPaths] = useState<string[]>(() => [...(from?.projectPaths ?? carry?.projects ?? requested?.paths ?? [])])
  const [choice, setChoice] = useState<FormatChoice>(settings.choice)
  const [members, setMembers] = useState<DiscussionMemberDraft[]>(settings.members)
  const [chair, setChair] = useState(settings.chair)
  const [roundsPicked, setRoundsPicked] = useState(settings.rounds)
  const [anonymous, setAnonymous] = useState(settings.anonymous)
  const [requirements, setRequirements] = useState(settings.requirements)
  // The member whose editor is open, and whether the requirements are.
  const [editing, setEditing] = useState<string | null>(null)
  const [requirementsOpen, setRequirementsOpen] = useState(false)
  const closeEditor = useCallback(() => setEditing(null), [])
  const closeRequirements = useCallback(() => setRequirementsOpen(false), [])
  const [busy, setBusy] = useState(false)
  const voice = useVoiceInput({ textarea: topicInput, setText: setTopic, disabled: busy, resetKey: from?.id ?? 'new-discussion' })
  useEffect(() => { if (!from && !appliedPreset) kept = { choice, members, chair, rounds: roundsPicked, anonymous, requirements } }, [from, appliedPreset, choice, members, chair, roundsPicked, anonymous, requirements])
  const formatsSupported = useDiscussionFormatsSupported()
  const freeSupported = useDiscussionFreeSupported()
  const available = availableFormats({ formats: formatsSupported, free: freeSupported })
  // Auto follows what is written: the rule's guess at once, then a member agent's small model's
  // judgement once typing pauses. The format a start runs is what the page shows throughout.
  const quickModels = usePreferences((p) => p.quickModels)
  const suggestion = useFormatSuggestion(trimmedTopic, members.map((member) => ({ agent: member.agent, ...(quickModels[member.agent] ? { model: quickModels[member.agent] } : {}) })), formatsSupported && choice === 'auto' && !topicTooLong)
  const judged = suggestion.format && available.includes(suggestion.format) ? suggestion.format : null
  const recommended = judged ? { format: judged, reason: REASON_OF[judged] } : recommendFormat(topic, available)
  const format = chosenFormat(choice, recommended.format, available)
  const reviewing = format === 'review'
  // Research runs in three steps, and a free chat in none, with no rounds to pick.
  const researching = format === 'research'
  const free = format === 'free'
  // Rounds and revisions are different counts: a pick for one does not carry to the other.
  const shownFormat = useRef(format)
  useEffect(() => {
    if (shownFormat.current !== format) setRoundsPicked(null)
    shownFormat.current = format
  }, [format])
  const sortedPresets = [...savedPresets].sort((a, b) => b.updatedAt - a.updatedAt)
  const selectPreset = (value: string) => {
    const { next, nextShownFormat } = applyPresetChoiceToDraft(
      { topic, projectPaths, appliedPreset, choice, members, chair, roundsPicked, anonymous, requirements },
      value,
      sortedPresets,
      recommended.format,
      available
    )
    if (nextShownFormat) shownFormat.current = nextShownFormat
    setAppliedPreset(next.appliedPreset)
    setChoice(next.choice)
    setMembers(next.members)
    setChair(next.chair)
    setRoundsPicked(next.roundsPicked)
    setAnonymous(next.anonymous)
    setRequirements(next.requirements)
  }
  // The first few by when they changed, and the one applied though older.
  const presetChips = sortedPresets.slice(0, PRESET_CHIPS)
  if (appliedPreset && !presetChips.some((item) => item.id === appliedPreset.id)) presetChips.splice(PRESET_CHIPS - 1, 1, appliedPreset)
  const morePresets = sortedPresets.filter((item) => !presetChips.some((chip) => chip.id === item.id))
  const rounds = roundsPicked ?? defaultRounds(format)
  // A debate also sets who argues which side and who judges; the stances stay the user's to change.
  const pickPreset = (preset: string) => {
    if (preset !== 'debate') return
    const stances = debateStances(members.length)
    setMembers(members.map((member, index) => ({ ...member, role: stances.roles[index] ?? '' })))
    setChair(stances.chair)
  }
  // Switching draft type leaves the single chat's attachments in its draft.
  const [imagesLeft] = useState(() => composerDraft(null).images.length)
  // Names in use more than once would make @ ambiguous. A saved agent's member goes by the agent.
  const joining = members.map((member) => (profilesSupported ? memberAsJoining(member, profiles) : member))
  const blockedModeIndex = modesSupported ? joining.findIndex((member) => discussionModeBlocked(member.agent, member.permissionMode)) : -1
  const names = joining.map((member) => (member.name ?? defaultMemberName(member.agent, member.model ?? null)).trim())
  const unavailableNames = profilesSupported ? members.flatMap((member, index) => (memberProfileUnavailable(member, profiles) ? [profiles[member.profileId ?? '']?.name ?? names[index] ?? ''] : [])) : []
  const unavailable = unavailableNames.length > 0
  const clash = names.find((name, index) => names.indexOf(name) !== index)
  const attachments = useDiscussionAttachments(busy)
  const canStart = !busy && !voice.active && !topicTooLong && !attachments.waiting && (!attachments.hasAttachments || attachments.enabled)
    && (trimmedTopic !== '' || attachments.hasAttachments) && members.length >= MIN_DISCUSSION_MEMBERS && !clash && names.every(Boolean) && !unavailable
  const attachTopic = () => {
    const file = new File([topic], t('DiscussionDraft.topicAttachmentName'), { type: 'text/plain' })
    void attachments.addText(file, () => {
      setTopic((current) => current === topic ? '' : current)
      topicInput.current?.focus()
    })
  }

  // Rows settle their modes in the same commit, so each change applies to the latest list.
  const update = (index: number, next: DiscussionMemberDraft) => setMembers((current) => current.map((each, at) => (at === index ? next : each)))
  const add = () => setMembers([...members, { key: crypto.randomUUID(), agent: installed[members.length % Math.max(installed.length, 1)] ?? 'claude', name: null, role: '' }])
  const remove = (index: number) => {
    setEditing(null)
    setMembers(members.filter((_, at) => at !== index))
    setChair((current) => (current === index ? 0 : current > index ? current - 1 : current))
  }
  const first = members[0]
  const toSingle = (): DraftCarry => ({
    text: topic, projects: projectPaths, agent: first?.agent ?? null,
    ...(first?.modelProvider ? { modelProvider: first.modelProvider } : {}),
    model: first?.model ?? null
  })
  const start = async () => {
    if (!canStart) return
    const blockedMember = members[blockedModeIndex]
    if (blockedMember) {
      setEditing(blockedMember.key)
      return
    }
    setBusy(true)
    const created = await createDiscussion({
      topic: trimmedTopic,
      ...attachments.value,
      ...(requirementsSupported ? { requirements: requirements.trim() } : {}),
      projectPaths,
      members: joining.map((member, index) => ({
        ...(profilesSupported && member.profileId ? { profileId: member.profileId } : {}),
        agent: member.agent,
        ...(providersSupported && member.modelProvider ? { modelProvider: member.modelProvider } : {}),
        ...(member.model ? { model: member.model } : {}),
        ...(member.effort ? { effort: member.effort } : {}),
        ...(modesSupported && member.permissionMode ? { permissionMode: member.permissionMode } : {}),
        name: names[index] ?? agentLabel(member.agent),
        role: member.role.trim()
      })),
      chair,
      maxRounds: rounds,
      anonymous,
      ...(format !== 'roundtable' ? { format } : {})
    })
    setBusy(false)
    if (!created) return
    kept = null
    void loadDiscussionPosts(created.id)
    selectDiscussion(created.id)
  }
  const startLabel = [t('DiscussionDraft.startDiscussion'), sendKey].filter(Boolean).join(' · ')
  // Saved presets, beside the formats they set, so the mode switch above stays where it is on both pages.
  const presetRow = presetsSupported && (
    <div className="discussion-draft-presets" role="group" aria-label={t('DiscussionDraft.presetLabel')}>
      {sortedPresets.length > 0 && <span className="discussion-draft-presets-label">{t('DiscussionDraft.presetStart')}</span>}
      {presetChips.map((item) => {
        const applied = item.id === appliedPreset?.id
        return (
          <button
            key={item.id}
            type="button"
            className="discussion-draft-chip"
            aria-pressed={applied}
            disabled={busy}
            data-tooltip={item.description || t('DiscussionPresets.metaSummary', { count: item.members.length, format: DISCUSSION_FORMATS[item.format].label })}
            onClick={() => selectPreset(applied ? '' : item.id)}
          >
            {item.name}
          </button>
        )
      })}
      {morePresets.length > 0 && (
        <ChatPicker
          label={t('DiscussionDraft.presetLabel')}
          value={null}
          placeholder={t('DiscussionDraft.presetMore')}
          placement="below"
          align="end"
          disabled={busy}
          options={morePresets.map((item) => ({
            value: item.id,
            label: item.name,
            description: item.description || t('DiscussionPresets.metaSummary', { count: item.members.length, format: DISCUSSION_FORMATS[item.format].label })
          }))}
          onChange={selectPreset}
        />
      )}
      <button type="button" className="discussion-draft-chip" data-dashed="" disabled={busy} onClick={openDiscussionPresets}>
        {t('DiscussionDraft.managePresets')}
      </button>
    </div>
  )
  return (
    <section className="detail terminal-view conversation-view" aria-label={t('DiscussionDraft.newGroupChat')}>
      <header className="detail-header conversation-header">
        <span className="terminal-view-title">{t('DiscussionDraft.newGroupChat')}</span>
        <div className="toolbar">
          <button type="button" className="tool-button" aria-label={t('BackdropPicker.close')} data-tooltip={t('BackdropPicker.close')} onClick={closeConversationDraft}><CloseIcon /></button>
        </div>
      </header>
      <div className="terminal-body">
        <div className="chat-view" data-width={width} {...typeface}>
          <div className="chat-list chat-draft">
            <DraftModeSwitch mode="group" carry={toSingle} disabled={busy} />
            <div className="chat-draft-start discussion-draft-start">
              {!formatsSupported && presetRow}
              {appliedPreset
                ? <p className="discussion-draft-from">{t('DiscussionDraft.presetApplied', { name: appliedPreset.name })}</p>
                : from && <p className="discussion-draft-from">{tr('DiscussionDraft.reuseMembersProjectsAndSettingsFromEachMember', { value1: from.title })}</p>}
              {formatsSupported && (
                <section className="discussion-draft-section">
                  <div className="discussion-draft-section-head">
                    <h3 className="discussion-draft-section-label">{t('discussionFormats.label')}</h3>
                    {presetRow}
                  </div>
                  <DiscussionFormatCards
                    choices={['auto', ...available]}
                    value={choice}
                    resolved={format}
                    disabled={busy}
                    onChange={setChoice}
                  />
                  <p className="discussion-draft-about">
                    {choice !== 'auto'
                      ? DISCUSSION_FORMATS[format].about
                      : recommended.reason
                        ? t('discussionFormats.recommended', { format: DISCUSSION_FORMATS[recommended.format].label, reason: FORMAT_REASON[recommended.reason] })
                        : t('discussionFormats.autoPending')}
                    {choice === 'auto' && suggestion.state === 'asking' && <span className="discussion-draft-judging">{t('discussionFormats.checking')}</span>}
                    {choice === 'auto' && judged && suggestion.model && <span className="discussion-draft-judging">{t('discussionFormats.judgedBy', { model: suggestion.model })}</span>}
                  </p>
                </section>
              )}
              <section className="discussion-draft-section">
                <h3 className="discussion-draft-section-label">
                  {t('DiscussionDraft.members')}
                  <span className="discussion-draft-count">{t('DiscussionDraft.memberCount', { count: members.length, max: MAX_DISCUSSION_MEMBERS })}</span>
                </h3>
                <ul className="discussion-draft-cards" aria-label={t('DiscussionDraft.members')}>
                  {members.map((member, index) => (
                    <DiscussionMemberCard
                      key={member.key}
                      member={member}
                      index={index}
                      name={names[index] ?? ''}
                      role={memberRole(format, index, chair)}
                      lead={free || chair === index ? null : reviewing ? 'author' : 'chair'}
                      agents={installed}
                      takenProfiles={members.flatMap((each, at) => (at !== index && each.profileId ? [each.profileId] : []))}
                      busy={busy}
                      removable={members.length > MIN_DISCUSSION_MEMBERS}
                      editing={editing === member.key}
                      onEdit={() => setEditing(member.key)}
                      onClose={closeEditor}
                      onChange={(next) => update(index, next)}
                      onRemove={() => remove(index)}
                      onLead={() => setChair(index)}
                    />
                  ))}
                  {members.length < MAX_DISCUSSION_MEMBERS && (
                    <li>
                      <button type="button" className="discussion-draft-card-add" disabled={busy} onClick={add}>{t('DiscussionDraft.addMember')}</button>
                    </li>
                  )}
                </ul>
                {blockedModeIndex >= 0 && <p className="discussion-draft-error" role="status">
                  {t('DiscussionDraft.memberPermissionBlocked', { name: names[blockedModeIndex] ?? '' })}
                </p>}
                {clash && <p className="discussion-draft-error">{tr('DiscussionDraft.twoMembersAreNamedRenameOneSoThey', { clash: clash })}</p>}
                {unavailableNames.map((name) => <p key={name} className="discussion-draft-error">{t('DiscussionDraft.profileUnavailableNote', { name })}</p>)}
              </section>
              <section className="discussion-draft-section">
                <h3 className="discussion-draft-section-label">{t('discussionFlow.label')}</h3>
                <DiscussionFlowStrip steps={flowSteps(format, members.length, chair, rounds)} members={joining} names={names} />
                <div className="discussion-draft-pills">
                  <DiscussionRoundsPicker compact format={format} value={rounds} placement="below" disabled={busy} onChange={setRoundsPicked} />
                  <button type="button" className="chat-picker" aria-pressed={anonymous} data-tooltip={t('DiscussionDraft.useMemberABWithoutRevealingAgentOr')} disabled={busy} onClick={() => setAnonymous(!anonymous)}>
                    {t(anonymous ? 'DiscussionDraft.anonymousOn' : 'DiscussionDraft.anonymousOff')}
                  </button>
                  {requirementsSupported && (
                    <span className="menu-anchor">
                      <button type="button" className="chat-picker" aria-haspopup="dialog" aria-expanded={requirementsOpen} disabled={busy} onClick={() => setRequirementsOpen(!requirementsOpen)}>
                        <span className="chat-picker-value">{t('DiscussionDraft.requirementsPill', { state: requirements.trim() === DEFAULT_DISCUSSION_REQUIREMENTS ? t('DiscussionDraft.requirementsDefault') : requirements.trim() ? t('DiscussionDraft.requirementsCustom') : t('DiscussionDraft.requirementsNone') })}</span>
                        <ChevronDownIcon />
                      </button>
                      {requirementsOpen && (
                        <Popover label={t('DiscussionRequirements.discussionRequirementsOptional')} onClose={closeRequirements}>
                          <div className="discussion-draft-requirements-panel">
                            <DiscussionRequirements value={requirements} onChange={setRequirements} disabled={busy} roundtable={format === 'roundtable'} onPreset={pickPreset} />
                          </div>
                        </Popover>
                      )}
                    </span>
                  )}
                </div>
              </section>
              {imagesLeft > 0 && <p className="chat-draft-hint muted">{t('DiscussionDraft.imagesStayBehind', { count: imagesLeft })}</p>}
            </div>
          </div>
          <div className="chat-dock">
            <div className="chat-dock-header chat-draft-projects">
              <ProjectPicker projects={projectPaths.map((path) => ({ path, worktreePath: null }))} onChange={setProjectPaths} locked={busy} />
            </div>
            <div className="chat-input-card" data-working={busy || undefined} {...attachments.handlers}>
              {attachments.preview}
              <textarea
                ref={topicInput}
                className="chat-input"
                rows={3}
                autoFocus
                value={topic}
                disabled={busy}
                aria-label={t('DiscussionDraft.topic')}
                aria-invalid={topicTooLong || undefined}
                aria-describedby={topicTooLong ? 'discussion-draft-topic-limit' : undefined}
                placeholder={reviewing ? t('DiscussionDraft.whatShouldBeDrafted') : researching ? t('DiscussionDraft.whatShouldBeResearched') : free ? t('DiscussionDraft.whatToSayFirst') : t('DiscussionDraft.whatShouldBeDiscussedDescribeTheQuestionAnd')}
                onChange={(event) => setTopic(event.target.value)}
                onKeyDown={(event) => {
                  if (voice.onKeyDown(event)) return
                  if (!sendsMessage(event)) return
                  event.preventDefault()
                  void start()
                }}
              />
              <VoicePreviewBar voice={voice} />
              <VoiceErrorNotice voice={voice} />
              {topicTooLong && (
                <div className="discussion-draft-topic-error">
                  <span id="discussion-draft-topic-limit" role="status">
                    {t(attachments.enabled ? 'DiscussionDraft.topicTooLongWithAttachments' : 'DiscussionDraft.topicTooLong', { max: MAX_DISCUSSION_TEXT.toLocaleString(getLocale()) })}
                  </span>
                  {attachments.enabled && (
                    <button type="button" className="link-button" disabled={busy || voice.active || attachments.waiting} onClick={attachTopic}>
                      {t('DiscussionDraft.attachTopic')}
                    </button>
                  )}
                </div>
              )}
              <div className="chat-options">
                {attachments.picker}
                <span className="discussion-draft-readonly" data-tooltip={t('DiscussionDraft.membersReadOnlyHint')} data-tooltip-side="top">{t('DiscussionDraft.membersReadOnly')}</span>
                <span className="chat-dock-spacer" />
                <VoiceInputButton voice={voice} />
                <button type="button" className="button primary discussion-draft-start" data-tooltip={startLabel} data-tooltip-side="top-end" disabled={!canStart} onClick={() => void start()}>
                  {busy ? t('DiscussionDraft.starting') : reviewing ? t('DiscussionDraft.startReview') : researching ? t('DiscussionDraft.startResearch') : free ? t('DiscussionDraft.startFreeChat') : t('DiscussionDraft.startDiscussion')}
                  <EnterIcon />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
