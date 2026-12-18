import { agentDefaultModelChoice, useProviderCatalog } from '../agent-models'
import { AgentRoutePicker } from './AgentRoutePicker'
import { usePreferences } from '../preferences'
import { SupportActions } from './ContactAuthor'
import { getLocale, localized, t, tr } from '../i18n'
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { agentDescriptor, agentMode, checkRoutineProfile, HOURLY_EVERY, MAX_CRON_LENGTH, nextOccurrence, routineProfileRun, routineReads, RoutineAgent, type CronPreview, type Routine, type RoutineConversationMode, type RoutineFields, type RoutineSchedule } from '@antumi/protocol'
import type { RoutineTemplate } from '../routine-templates'
import { dismissError, useChatOptionsSupported, useCore } from '../core-store'
import { useInstalledAgents } from '../installed-agents'
import { agentLabel } from '../labels'
import { isShortcut, useShortcutLabel } from '../keyboard-shortcuts'
import { createRoutine, AUTO_AGENT_LABEL, updateRoutine, WEEKDAY_LABEL } from '../routines'
import { scheduleTime, UNATTENDED_LABEL } from '../schedules'
import { AgentAvatar } from './AgentAvatar'
import { AgentQuotaHint } from './AgentQuota'
import { ChatAddMenu, ChatImageStrip, useComposerImages } from './ChatImages'
import { modeLabel } from './ChatOptionsBar'
import { ChatPicker } from './ChatPicker'
import { ProjectPicker } from './ProjectPicker'
import { SettingsLink } from './SchedulePicker'
import { Segmented } from './SettingsControls'
import { useOccludesBrowser } from '../browser-occlusion'
import { useAgentHomeSupported } from '../agent-home'

type Kind = RoutineSchedule['kind']
// A saved agent among the picker's values, which are otherwise the bare agents' own names.
const PROFILE = 'profile:'
const KIND_OPTIONS: readonly { value: Kind; label: string }[] = localized(() => ([
  { value: 'daily', label: t('RoutineEditor.daily') },
  { value: 'weekdays', label: t('RoutineEditor.weekdays') },
  { value: 'weekly', label: t('RoutineEditor.weekly') },
  { value: 'hourly', label: t('RoutineEditor.hourly') },
  { value: 'cron', label: t('RoutineEditor.cron') },
  { value: 'manual', label: t('RoutineEditor.manual') }
]))
const CONVERSATION_MODES: readonly { value: RoutineConversationMode; label: string }[] = localized(() => ([
  { value: 'new', label: t('RoutineEditor.newConversationEachRun') },
  { value: 'reuse', label: t('RoutineEditor.reuseConversation') }
]))
// Monday first, as the week is read here.
const WEEK = [1, 2, 3, 4, 5, 6, 0] as const

function scheduleFrom(kind: Kind, time: string, days: readonly number[], every: number, minute: number, expression: string): RoutineSchedule {
  switch (kind) {
    case 'daily':
      return { kind, time }
    case 'weekdays':
      return { kind, time }
    case 'weekly':
      return { kind, days: [...days], time }
    case 'hourly':
      return { kind, every, minute }
    case 'cron':
      return { kind, expression }
    case 'manual':
      return { kind }
  }
}

// Makes a routine, or changes one: what to do, which agent in which projects, and when. Runs go
// unattended in the mode the settings give every scheduled run. A new one may start from a
// template, or from another routine's fields when it is copied, all to change at will.
export function RoutineEditor({ routine, seed = null, template = null, onClose }: { routine: Routine | null; seed?: RoutineFields | null; template?: RoutineTemplate | null; onClose: () => void }) {
  const submitKey = useShortcutLabel('submit-form')
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const titleInput = useRef<HTMLInputElement>(null)
  const ids = useId()
  const error = useCore((s) => s.error)
  const connected = useCore((s) => s.connection === 'connected')
  const mode = useCore((s) => s.chatSettings?.unattendedMode ?? 'acceptEdits')
  const rpc = useCore((s) => s.rpc)
  const optionsSupported = useChatOptionsSupported()
  const providersSupported = rpc?.features.includes('provider-selection-v2') ?? false
  const cronSupported = rpc?.features.includes('routine-cron') ?? false
  const conversationModeSupported = rpc?.features.includes('routine-conversation-mode') ?? false
  const installed = useInstalledAgents().filter((agent) => agentDescriptor(agent).capabilities.unattended)
  // A copy starts from the fields of the routine it came from, without that routine's id or history.
  const baseline = routine ?? seed
  const [conversationMode, setConversationMode] = useState<RoutineConversationMode>(baseline?.conversationMode ?? 'new')
  const [title, setTitle] = useState(baseline?.title ?? template?.title ?? '')
  const [text, setText] = useState(baseline?.target.text ?? template?.text ?? '')
  // A routine runs a bare agent, or one of the user's saved agents, which brings its own model.
  const bare = baseline?.target.kind === 'new' ? baseline.target : null
  const profiles = useCore((s) => s.agentProfiles)
  const profilesSupported = rpc?.features.includes('routine-profiles') ?? false
  const runnable = profilesSupported ? Object.values(profiles).filter((each) => checkRoutineProfile(each, { into: 'new' }) === null).sort((a, b) => a.name.localeCompare(b.name)) : []
  const [profileId, setProfileId] = useState<string | null>(baseline?.target.kind === 'profile' ? baseline.target.profileId : null)
  const [readOnly, setReadOnly] = useState(baseline?.target.kind === 'profile' && baseline.target.readOnly === true)
  const profile = runnable.find((each) => each.id === profileId) ?? null
  // Where a saved agent's runs go: a conversation of each run's own, or the agent's home, which
  // works in the agent's projects. Either may only look, which the run's message says.
  const homes = useAgentHomeSupported()
  const [into, setInto] = useState<'new' | 'home'>(baseline?.target.kind === 'profile' ? baseline.target.into : 'new')
  const home = profile !== null && homes && into === 'home'
  const reads = readOnly
  const [agent, setAgent] = useState<RoutineAgent>(bare?.agent ?? installed[0] ?? 'auto')
  const [projectPaths, setProjectPaths] = useState<string[]>(baseline?.target.projectPaths ?? [])
  const [model, setModel] = useState<string | null>(bare?.model ?? null)
  const [effort, setEffort] = useState<string | null>(bare?.effort ?? null)
  // A new routine starts on this device's default provider. A saved one, or a copy of it, keeps
  // what it was saved with, where none means the agent's own configuration.
  const [modelProvider, setModelProvider] = useState<string | null>(
    baseline === null && agent !== 'auto' ? usePreferences.getState().defaultProviders[agent] ?? null : bare?.modelProvider ?? null
  )
  const catalog = useProviderCatalog(profileId || agent === 'auto' ? null : agent, modelProvider)
  const given = baseline?.schedule ?? template?.schedule
  const [kind, setKind] = useState<Kind>(given?.kind ?? 'daily')
  const [time, setTime] = useState(given && 'time' in given ? given.time : '09:00')
  const [days, setDays] = useState<number[]>(given?.kind === 'weekly' ? given.days : [1])
  const [every, setEvery] = useState(given?.kind === 'hourly' ? given.every : 1)
  const [minute, setMinute] = useState(given?.kind === 'hourly' ? given.minute ?? 0 : 0)
  const [expression, setExpression] = useState(given?.kind === 'cron' ? given.expression : '')
  const [preview, setPreview] = useState<{ expression: string; rpc: typeof rpc; result: CronPreview | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const attached = useComposerImages()
  const submitting = useRef(false)

  useEffect(() => {
    // Sizes are not kept with the routine; the strip shows them by their ids alone.
    if (baseline?.target.images?.length) attached.setImages(baseline.target.images.map((id) => ({ id, width: 0, height: 0 })))
    const element = dialog.current
    if (element && !element.open) element.showModal()
    titleInput.current?.focus()
    dismissError()
    return () => element?.close()
    // Once, on opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const cronExpression = expression.trim()
  const previewResult = preview?.expression === cronExpression && preview.rpc === rpc ? preview : null
  useEffect(() => {
    if (!rpc || !connected || !cronSupported || kind !== 'cron' || !cronExpression) return
    let current = true
    const connection = rpc
    async function requestPreview() {
      const started = performance.now()
      try {
        const result = await connection.call('routines.previewCron', { expression: cronExpression })
        if (!current) return
        setPreview({ expression: cronExpression, rpc: connection, result })
        const first = result.times[0]
        if (first !== undefined) {
          const delay = first - result.checkedAt - (performance.now() - started)
          timer = setTimeout(() => {
            setPreview(null)
            void requestPreview()
          }, Math.min(2_147_483_647, Math.max(250, delay)))
        }
      } catch {
        if (current) setPreview({ expression: cronExpression, rpc: connection, result: null })
      }
    }
    let timer = setTimeout(() => void requestPreview(), 250)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [connected, cronSupported, kind, cronExpression, rpc])

  const schedule = scheduleFrom(kind, time, days, every, minute, cronExpression)
  const next = kind === 'cron' ? null : nextOccurrence(schedule, Date.now())
  const cronPreview = previewResult?.result
  const cronTimes = cronPreview?.times.length
    ? new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short', timeZone: cronPreview.timeZone })
    : null
  const agentDefaultModels = useCore((s) => s.chatSettings?.agentDefaultModels)
  const agentDefault = agent !== 'auto' ? agentDefaultModelChoice(agent, modelProvider, agentDefaultModels, catalog) : undefined
  const modelId = model ?? agentDefault?.model ?? catalog?.models.find((each) => each.isDefault)?.id ?? null
  const efforts = catalog?.models.find((each) => each.id === modelId)?.efforts ?? []
  // A saved effort outlives a catalog still on its way, or one that could not be read: the picker
  // offers nothing then, and dropping it would silently change the rule. Once the catalog answers,
  // an effort the model no longer takes is left out.
  const chosenEffort = effort !== null && (!catalog || efforts.includes(effort)) ? effort : null
  const hasPrompt = text.trim() !== '' || attached.images.length > 0
  const validSchedule = kind === 'cron' ? cronSupported && Boolean(cronPreview?.times.length) : kind === 'manual' || next !== null
  // The agent a routine named may have gone since, or become one no routine can run.
  const runnerGone = profileId !== null && profile === null
  // How its run goes with nobody watching: allowed everything, held to reading, or waiting for the user.
  const run = profile ? routineProfileRun(profile, { readOnly: reads }) : null
  const canSubmit = connected && !busy && attached.uploading === 0 && hasPrompt && validSchedule && !runnerGone

  async function submit() {
    if (!canSubmit || submitting.current) return
    submitting.current = true
    setBusy(true)
    dismissError()
    const fields: RoutineFields = {
      title: title.trim() || text.trim().split('\n')[0]?.slice(0, 40) || t('OverviewView.routines'),
      schedule,
      ...(conversationModeSupported ? { conversationMode } : {}),
      target: profile ? {
        kind: 'profile',
        profileId: profile.id,
        into: home ? 'home' : 'new',
        projectPaths: home ? [] : projectPaths,
        text: text.trim(),
        ...(attached.images.length ? { images: attached.images.map((image) => image.id) } : {}),
        ...(reads && profile.capability === 'develop' ? { readOnly: true } : {})
      } : {
        kind: 'new',
        agent,
        projectPaths,
        text: text.trim(),
        ...(attached.images.length ? { images: attached.images.map((image) => image.id) } : {}),
        ...(providersSupported && agent !== 'auto' && modelProvider ? { modelProvider } : {}),
        ...(agent !== 'auto' && model ? { model } : {}),
        ...(agent !== 'auto' && chosenEffort ? { effort: chosenEffort } : {})
      }
    }
    const saved = routine ? await updateRoutine(routine.id, fields) : await createRoutine(fields)
    submitting.current = false
    setBusy(false)
    if (saved) onClose()
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.repeat && isShortcut('submit-form', event.nativeEvent)) {
      event.preventDefault()
      void submit()
    }
  }
  const onBackdrop = (event: MouseEvent) => {
    if (event.target === dialog.current) onClose()
  }
  const toggleDay = (day: number) => setDays((current) => (current.includes(day) ? current.filter((each) => each !== day) : [...current, day]))

  return (
    <dialog
      ref={dialog}
      className="modal routine-editor"
      aria-labelledby={`${ids}-heading`}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onKeyDown={onKeyDown}
      onClick={onBackdrop}
    >
      <div className="modal-body">
        <header className="modal-header">
          <h2 id={`${ids}-heading`}>{routine ? t('RoutineEditor.editRoutine') : t('RoutineEditor.newRoutine')}</h2>
          <button type="button" className="icon-button modal-close" aria-label={t('BackdropPicker.close')} onClick={onClose}>×</button>
        </header>

        <label className="modal-field">
          <span className="modal-label">{tr('RoutineEditor.name', { value1: <span className="modal-optional">{t('RoutineEditor.useTheFirstInstructionLineIfEmpty')}</span> })}</span>
          <input ref={titleInput} className="input modal-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('RoutineEditor.forExampleDailyCodeReview')} maxLength={200} />
        </label>

        <div className="modal-field">
          <span className="modal-label" id={`${ids}-prompt`}>{t('RoutineEditor.whatAgentShouldDoEachRun')}</span>
          <div className="chat-input-card routine-editor-card" onDragOver={attached.handlers.onDragOver} onDrop={attached.handlers.onDrop}>
            <ChatImageStrip images={attached.images} uploading={attached.uploading} onRemove={attached.remove} />
            <textarea
              className="chat-input routine-editor-prompt"
              aria-labelledby={`${ids}-prompt`}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onPaste={attached.handlers.onPaste}
              placeholder={t('RoutineEditor.writeInstructionsAsInChatEachScheduledRun')}
              rows={4}
            />
            <div className="chat-options routine-editor-options">
              <ChatAddMenu disabled={busy} onAdd={attached.add} />
              <ChatPicker
                label="agent"
                value={profileId ? `${PROFILE}${profileId}` : agent}
                placeholder={t('RoutineEditor.pickRunner')}
                options={[
                  ...runnable.map((each) => ({ value: `${PROFILE}${each.id}`, label: each.name, description: t('RoutineEditor.savedAgentOn', { agent: agentLabel(each.agent) }), icon: <AgentAvatar id={each.id} /> })),
                  ...installed.map((kind) => ({ value: kind, label: agentLabel(kind) })),
                  { value: 'auto', label: AUTO_AGENT_LABEL(), description: t('RoutineEditor.useAnAgentWithAvailableQuotaWhenDue') }
                ]}
                disabled={busy}
                onChange={(value) => {
                  if (value.startsWith(PROFILE)) { setProfileId(value.slice(PROFILE.length)); return }
                  const picked = RoutineAgent.safeParse(value)
                  if (picked.success) { setProfileId(null); setAgent(picked.data); setModel(null); setEffort(null); setModelProvider(picked.data === 'auto' ? null : usePreferences.getState().defaultProviders[picked.data] ?? null) }
                }}
              />
              {profile?.capability === 'develop' && (
                <label className="routine-editor-reads"><input type="checkbox" checked={readOnly} disabled={busy} onChange={(event) => setReadOnly(event.target.checked)} />{t('RoutineEditor.readOnlyRun')}</label>
              )}
              {!profileId && agent !== 'auto' && (optionsSupported || (providersSupported && agentDescriptor(agent).capabilities.modelProviders.length > 0)) && (
                <AgentRoutePicker
                  agent={agent}
                  catalog={optionsSupported ? catalog : null}
                  choice={{ model: model ?? undefined, effort: chosenEffort ?? undefined }}
                  defaultSelection={agentDefault}
                  modelProvider={modelProvider}
                  onProvider={providersSupported ? (value) => { setModelProvider(value); setModel(null); setEffort(null) } : undefined}
                  disabled={busy}
                  onChange={(choice) => { setModel(choice.model ?? null); setEffort(choice.effort ?? null) }}
                />
              )}
              {profile ? !profile.modelProvider && <AgentQuotaHint agent={profile.agent} className="routine-editor-quota" />
                : !profileId && agent !== 'auto' && !modelProvider && <AgentQuotaHint agent={agent} className="routine-editor-quota" />}
              <span className="chat-dock-spacer" />
              {!home && <ProjectPicker projects={projectPaths.map((path) => ({ path, worktreePath: null }))} onChange={setProjectPaths} locked={busy} />}
            </div>
          </div>
          {!profileId && agent === 'auto' && <span className="muted routine-editor-note">{t(conversationMode === 'reuse' ? 'RoutineEditor.pickAgentOnFirstRun' : 'RoutineEditor.useWhicheverAgentHasAvailableQuotaWhenDue')}</span>}
          {runnerGone && <span className="modal-error routine-editor-note" role="alert">{t('RoutineEditor.runnerGone')}</span>}
        </div>

        {profile && homes && (
          <div className="modal-field">
            <span className="modal-label" id={`${ids}-into`}>{t('RoutineEditor.sendInto')}</span>
            <Segmented labelId={`${ids}-into`} value={into} options={[{ value: 'new', label: t('RoutineEditor.intoNew') }, { value: 'home', label: t('RoutineEditor.intoHome') }]} onChange={setInto} />
            <span className="muted routine-editor-note">
              {home ? t('RoutineEditor.intoHomeHint', { name: profile.name }) : t('RoutineEditor.intoNewHint')}
              {home && run?.kind === 'allowed' && agentMode(profile) === null && ` ${t('RoutineEditor.intoHomeAllowed')}`}
            </span>
          </div>
        )}

        {/* A run sent into the agent's home goes on there already. */}
        {conversationModeSupported && !home && (
          <div className="modal-field">
            <span className="modal-label" id={`${ids}-conversation-mode`}>{t('RoutineEditor.conversationMode')}</span>
            <Segmented labelId={`${ids}-conversation-mode`} value={conversationMode} options={CONVERSATION_MODES} onChange={setConversationMode} />
          </div>
        )}

        <div className="modal-field">
          <span className="modal-label" id={`${ids}-when`}>{t('RoutineEditor.when')}</span>
          <Segmented labelId={`${ids}-when`} value={kind} options={cronSupported ? KIND_OPTIONS : KIND_OPTIONS.filter((option) => option.value !== 'cron')} onChange={setKind} />
          <div className="routine-editor-when">
            {(kind === 'daily' || kind === 'weekdays' || kind === 'weekly') && (
              <input type="time" className="input routine-editor-time" aria-label={t('RoutineEditor.time')} value={time} onChange={(e) => setTime(e.target.value)} />
            )}
            {kind === 'weekly' && (
              <div className="routine-editor-days" role="group" aria-label={t('RoutineEditor.weekday')}>
                {WEEK.map((day) => (
                  <button key={day} type="button" role="checkbox" aria-checked={days.includes(day)} className="weekday-toggle" onClick={() => toggleDay(day)}>
                    {WEEKDAY_LABEL[day]}
                  </button>
                ))}
              </div>
            )}
            {kind === 'hourly' && (
              <>
                <label className="routine-editor-every">{tr('RoutineEditor.everyHours', {
                  value1: <select className="input" aria-label={t('RoutineEditor.hourInterval')} value={every} onChange={(e) => setEvery(Number(e.target.value))}>
                    {HOURLY_EVERY.map((count) => <option key={count} value={count}>{count}</option>)}
                  </select>
                })}</label>
                <label className="routine-editor-every">{tr('RoutineEditor.atMinute', {
                  value1: <input
                    type="number"
                    className="input routine-editor-minute"
                    aria-label={t('RoutineEditor.triggerMinute')}
                    aria-invalid={!validSchedule}
                    min={0}
                    max={59}
                    step={1}
                    value={Number.isNaN(minute) ? '' : minute}
                    onChange={(e) => setMinute(e.target.valueAsNumber)}
                  />
                })}</label>
              </>
            )}
            {kind === 'cron' && (
              <div className="routine-editor-cron">
                <input className="input" aria-label={t('RoutineEditor.cronExpression')} aria-describedby={`${ids}-cron-help`}
                  aria-invalid={Boolean(previewResult && !validSchedule)} value={expression} maxLength={MAX_CRON_LENGTH}
                  placeholder="0 9 1 * *" spellCheck={false} onChange={(event) => setExpression(event.target.value)} />
                <span id={`${ids}-cron-help`} className="muted routine-editor-note">{t('RoutineEditor.cronHint')}</span>
                <div className="routine-editor-note" aria-live="polite">
                  {cronExpression && !previewResult && <span className="muted">{t('RoutineEditor.cronChecking')}</span>}
                  {previewResult && !cronPreview && <span className="modal-error">{t('RoutineEditor.cronUnavailable')}</span>}
                  {cronPreview && !cronTimes && <span className="modal-error">{t('RoutineEditor.cronInvalid')}</span>}
                  {cronPreview && cronTimes && (
                    <>
                      <span className="muted">{t('RoutineEditor.cronNextRuns', { zone: cronPreview.timeZone })}</span>
                      <ul>{cronPreview.times.map((time) => <li key={time}>{cronTimes.format(time)}</li>)}</ul>
                    </>
                  )}
                </div>
              </div>
            )}
            <span className="muted routine-editor-note">
              {kind === 'manual' && t('RoutineEditor.runsOnlyWhenYouClickRunNow')}
              {kind === 'weekly' && days.length === 0 && t('RoutineEditor.chooseAWeekday')}
              {kind === 'hourly' && !validSchedule && t('RoutineEditor.minuteRange')}
              {next !== null && t('RoutineEditor.next', { value1: scheduleTime(next, Date.now()) })}
            </span>
          </div>
        </div>

        {profile && routineReads(profile, { readOnly: reads }) && <p className="muted routine-editor-mode">{t('RoutineEditor.runsReading')}</p>}
        {run?.kind === 'waits' && profile ? <p className="muted routine-editor-mode">{t('RoutineEditor.runsWaiting', { name: profile.name, mode: modeLabel(profile.agent, run.mode) })}</p>
          : <p className="muted routine-editor-mode">{tr('RoutineEditor.runsUnattendedInModeNothingRunsWhileThe', { value1: UNATTENDED_LABEL[mode], value2: <SettingsLink /> })}</p>}

        {error && <p className="modal-error" role="alert">{error}<SupportActions error={error} /></p>}

        <footer className="modal-footer">
          <button type="button" className="button" onClick={onClose}>{t('ChatCommandSettings.cancel')}</button>
          <button type="button" className="button primary modal-submit" disabled={!canSubmit} onClick={() => void submit()}>
            {routine ? t('FileEditor.save') : t('RoutineEditor.create')}
            {submitKey && <kbd>{submitKey}</kbd>}
          </button>
        </footer>
      </div>
    </dialog>
  )
}
