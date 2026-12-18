import { SupportActions } from './ContactAuthor'
import { useState } from 'react'
import { create } from 'zustand'
import type { UpdateState } from '../../../shared/app-update'
import { t } from '../i18n'
import { canStopForInstall, checkForUpdate, installUpdate, setUpdateAutomatic, setUpdatePrerelease, skipUpdate, useUpdate } from '../update-state'
import { closeTerminal, selectConversation, showTerminal, useCore } from '../core-store'
import { agentLabel } from '../labels'
import { SettingsRow, Toggle } from './SettingsControls'
import { openReleaseNotes } from '../release-notes-state'

const ERROR_TEXT: Record<string, () => string> = {
  'download-failed': () => t('AppUpdate.errorDownload'),
  incomplete: () => t('AppUpdate.errorIncomplete'),
  'digest-mismatch': () => t('AppUpdate.errorDigest'),
  'wrong-app': () => t('AppUpdate.errorBadInstaller'),
  'wrong-version': () => t('AppUpdate.errorBadInstaller'),
  'no-app-in-dmg': () => t('AppUpdate.errorBadInstaller'),
  'agents-running': () => t('AppUpdate.errorAgentsRunning'),
  'core-unresponsive': () => t('AppUpdate.coreUnresponsive'),
  'daemon-unresponsive': () => t('AppUpdate.daemonUnresponsive'),
  'backend-unresponsive': () => t('AppUpdate.errorBackendUnresponsive')
}

export function updateErrorText(error: string): string {
  // Chromium's own network errors (net::ERR_CONNECTION_TIMED_OUT and the like) all mean GitHub was out of reach.
  if (error.startsWith('net::')) return t('AppUpdate.errorNetwork')
  if (error === 'GitHub 403' || error === 'GitHub 429') return t('AppUpdate.errorRateLimited')
  return ERROR_TEXT[error]?.() ?? error
}

const isMac = () => window.antumi?.platform === 'darwin'

type Blocker = UpdateState['blockers'][number]
type Named = Pick<ReturnType<typeof useCore.getState>, 'terminals' | 'conversations' | 'tasks'>

// A blocking session as the app shows it: its terminal, task or conversation.
function describeBlocker({ sessionId, agent }: Blocker, { terminals, conversations, tasks }: Named) {
  const terminal = terminals.find((each) => each.sessionId === sessionId)
  const conversation = Object.values(conversations).find((each) => each.sessionId === sessionId)
  const task = conversation?.taskId ? tasks[conversation.taskId] : null
  const label = terminal ? t('AppUpdate.blockerTerminal', { title: terminal.title })
    : task ? t('AppUpdate.blockerTask', { title: task.title })
    : conversation ? t('AppUpdate.blockerConversation', { title: conversation.title })
    : [agent ? t('AppUpdate.blockerAgent', { agent: agentLabel(agent) }) : t('AppUpdate.blockerUnknown'), sessionId].join(' · ')
  return { sessionId, label, terminal, conversation }
}

// Stops only the sessions shown: one that starts meanwhile blocks the install again, and is listed
// for the next click. The list itself, with what stopping risks, is what the user agrees to.
function stopAndInstall(blockers: readonly Blocker[]): void {
  void installUpdate(blockers.map(({ sessionId }) => sessionId))
}

// Terminals closed from the list, by session, with the name they had: once closed the app no longer
// knows them, and the list would call them unrecognised.
const useClosedBlockers = create<Record<string, string>>()(() => ({}))

function closeBlockingTerminal(sessionId: string, terminalId: string, label: string): void {
  closeTerminal(terminalId)
  useClosedBlockers.setState({ [sessionId]: label })
}

// What kept the update from installing, each named as the app shows it, with what to do about it.
function InstallBlockers({ blockers }: { blockers: UpdateState['blockers'] }) {
  const terminals = useCore((s) => s.terminals)
  const conversations = useCore((s) => s.conversations)
  const tasks = useCore((s) => s.tasks)
  const closed = useClosedBlockers()
  if (blockers.length === 0) return null
  const rows = blockers.map((blocker) => describeBlocker(blocker, { terminals, conversations, tasks }))
  return (
    <ul className="update-blockers">
      {rows.map(({ sessionId, label, terminal, conversation }) => closed[sessionId] ? <li key={sessionId} className="update-blocker-closed">
        <span className="update-blocker-label">{t('AppUpdate.blockerClosed', { label: closed[sessionId] })}</span>
      </li> : <li key={sessionId}>
        <span className="update-blocker-label">{label}</span>
        {terminal ? <>
          <button type="button" className="link-button" onClick={() => showTerminal(terminal.id)}>{t('AppUpdate.open')}</button>
          {!terminal.conversationId && <button type="button" className="link-button" onClick={() => closeBlockingTerminal(sessionId, terminal.id, label)}>{t('AppUpdate.closeTerminal')}</button>}
        </> : conversation && <button type="button" className="link-button" onClick={() => selectConversation(conversation.id)}>{t('AppUpdate.open')}</button>}
      </li>)}
    </ul>
  )
}

// What can be done about the newer version: install it in place where main can, else fetch the
// installer; the release page and skipping either way.
export function UpdateActions({ state, onSkip }: { state: UpdateState; onSkip?: () => void }) {
  const latest = state.latest
  const closed = useClosedBlockers()
  if (!latest) return null
  if (state.status === 'downloading') {
    const percent = Math.round((state.progress ?? 0) * 100)
    return (
      <div className="update-progress" role="status">
        <span>{t('AppUpdate.downloading', { percent })}</span>
        <progress max={100} value={percent} />
      </div>
    )
  }
  if (state.status === 'installing') return <div className="update-progress" role="status">{t('AppUpdate.installing')}</div>
  const failedInstall = state.status === 'error' && state.canInstall
  const sessionsInTheWay = state.status === 'error' && state.error === 'agents-running'
  // Once every session listed was closed from the list, install as usual: it lists any still there.
  const blocked = sessionsInTheWay && state.blockers.some((b) => !closed[b.sessionId])
  return (
    <>
      {state.status === 'ready' && state.automatic && <p className="update-hint" role="status">{t('AppUpdate.installOnNextLaunch')}</p>}
      {/* Sessions in the way are a question for the user, not a failure to report. */}
      {blocked ? <p className="update-hint">{t('AppUpdate.sessionsInTheWay')}</p>
        : !sessionsInTheWay && state.error && state.status === 'error' && <p className="update-error">{t('AppUpdate.failed', { reason: updateErrorText(state.error) })}<SupportActions error={updateErrorText(state.error)} /></p>}
      {state.status === 'error' && <InstallBlockers blockers={state.blockers} />}
      {!state.canInstall && <p className="update-hint">{isMac() ? t('AppUpdate.manualMac') : t('AppUpdate.manualWindows')}</p>}
      <div className="update-actions">
        {state.canInstall && blocked && canStopForInstall() && state.blockers.length > 0 ? (
          <button type="button" className="button danger" onClick={() => stopAndInstall(state.blockers)}>{t('AppUpdate.stopAndInstall')}</button>
        ) : state.canInstall ? (
          <button type="button" className="button primary" onClick={() => void installUpdate()}>{sessionsInTheWay ? t('AppUpdate.installDownloaded') : failedInstall ? t('AppUpdate.retry') : state.status === 'ready' ? t('AppUpdate.installDownloaded') : t('AppUpdate.installAndRestart')}</button>
        ) : (
          latest.download && <a className="button primary" href={latest.download} target="_blank" rel="noreferrer">{t('AppUpdate.downloadInstaller')}</a>
        )}
        <a className="button" href={latest.page} target="_blank" rel="noreferrer">{t('AppUpdate.releasePage')}</a>
        {onSkip && <button type="button" className="button update-skip" onClick={onSkip}>{t('AppUpdate.skipVersion')}</button>}
      </div>
      {/* Once sessions are named above, the note would say the same again. */}
      {state.canInstall && !blocked && <p className="update-hint">{isMac() ? t('AppUpdate.restartNote') : t('AppUpdate.restartNoteWindows')}</p>}
    </>
  )
}

function statusText(state: UpdateState): string {
  if (state.status === 'checking') return t('AppUpdate.checking')
  if (state.status === 'error' && !state.latest && state.error) return t('AppUpdate.checkFailed', { reason: updateErrorText(state.error) })
  if (state.latest && state.latest.version === state.skipped) return t('AppUpdate.skipped', { version: state.latest.version })
  if (state.latest) return t('AppUpdate.available', { version: state.latest.version })
  if (state.status === 'none') return t('AppUpdate.upToDate')
  return ''
}

// Under 关于: where the app stands against the latest release, a check on demand, and whether
// pre-releases count.
export function UpdateSettings() {
  const [savingAutomatic, setSavingAutomatic] = useState(false)
  const [automaticError, setAutomaticError] = useState(false)
  const changeAutomatic = async (value: boolean) => {
    setSavingAutomatic(true)
    setAutomaticError(false)
    try { await setUpdateAutomatic(value) }
    catch { setAutomaticError(true) }
    finally { setSavingAutomatic(false) }
  }
  const state = useUpdate((s) => s.state)
  if (!state) return <button type="button" className="button" onClick={openReleaseNotes}>{t('Updates.currentRelease')}</button>
  const skipped = state.latest !== null && state.latest.version === state.skipped
  const checked = state.checkedAt === null ? null : new Date(state.checkedAt).toLocaleString()
  return (
    <>
      <div className="update-actions"><button type="button" className="button" onClick={openReleaseNotes}>{t('Updates.currentRelease')}</button></div>
      <SettingsRow
        label={t('AppUpdate.updates')}
        description={[t('AppUpdate.updatesDescription'), checked && t('AppUpdate.lastChecked', { time: checked })].filter(Boolean).join(' ')}
        control={() => (
          <span className="update-settings-status">
            <span className="muted">{statusText(state)}</span>
            {skipped && <button type="button" className="button" onClick={() => skipUpdate(null)}>{t('AppUpdate.unskip')}</button>}
            <button type="button" className="button" disabled={state.status === 'checking' || state.status === 'downloading' || state.status === 'installing'} onClick={checkForUpdate}>{t('AppUpdate.checkNow')}</button>
          </span>
        )}
      />
      {state.latest && !skipped && (
        <div className="update-settings-actions">
          <UpdateActions state={state} />
        </div>
      )}
      <SettingsRow
        label={t('AppUpdate.automatic')}
        description={t('AppUpdate.automaticDescription')}
        control={(labelId) => <Toggle labelId={labelId} checked={state.automatic} disabled={savingAutomatic || state.status === 'installing' || !window.antumi?.setUpdateAutomatic} onChange={(value) => void changeAutomatic(value)} />}
      />
      {automaticError && <p className="update-error" role="alert">{t('AppUpdate.automaticSaveFailed')}<SupportActions error={t('AppUpdate.automaticSaveFailed')} /></p>}
      <SettingsRow
        label={t('AppUpdate.prerelease')}
        description={t('AppUpdate.prereleaseDescription')}
        control={(labelId) => <Toggle labelId={labelId} checked={state.prerelease} onChange={setUpdatePrerelease} />}
      />
    </>
  )
}
