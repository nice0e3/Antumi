import { useState } from 'react'
import { routineReads, type AgentProfile } from '@antumi/protocol'
import { patrolBlocker, patrolBlockerText, patrolRoutine, setPatrol } from '../agent-patrol'
import { useAgentHomeSupported } from '../agent-home'
import { setRoutinesOpen, useCore } from '../core-store'
import { t } from '../i18n'
import { agentLabel } from '../labels'
import { pausedText, scheduleText } from '../routines'
import { ClockIcon } from './icons'
import { InfoTip } from './InfoTip'

// The patrol switch, in the agent's configuration: it acts at once, on the agent as saved, not on
// the form, so an agent not yet saved shows it off and out of reach.
export function AgentPatrol({ profile }: { profile: AgentProfile | null }) {
  return profile ? <SavedPatrol profile={profile} /> : <section className="profile-editor-section"><header className="agent-card-head"><span className="agent-card-icon"><ClockIcon /></span><div><h3>{t('AgentPatrol.title')}<InfoTip text={t('AgentPatrol.hint')} /></h3></div></header>
    <div className="agent-patrol-switch">
      <label className="switch">
        <input type="checkbox" role="switch" checked={false} disabled />
        <span className="switch-track" aria-hidden="true" />
        <span>{t('AgentPatrol.switch')}</span>
      </label>
    </div>
    <p className="squad-block-hint muted" role="status">{t('ProfileEditor.afterSaving')}</p>
  </section>
}

function SavedPatrol({ profile: opened }: { profile: AgentProfile }) {
  const profile = useCore((state) => state.agentProfiles[opened.id]) ?? opened
  const routine = useCore((state) => patrolRoutine(state.routines, profile.id))
  const homes = useAgentHomeSupported()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const on = routine?.enabled ?? false
  // Turning it off is never in the way; turning it on is, where the routine could not run.
  const blocker = on ? null : patrolBlocker(profile, routine, homes)
  const target = routine?.target.kind === 'profile' ? routine.target : null
  const paused = routine && !on ? pausedText(routine) : null
  const status = on && routine && target
    ? t('AgentPatrol.on', { schedule: scheduleText(routine.schedule), reads: t(routineReads(profile, target) ? 'AgentPatrol.reads' : 'AgentPatrol.writes') })
    : routine ? paused ?? t('AgentPatrol.paused') : t('AgentPatrol.off')
  const toggle = async (next: boolean) => {
    if (busy) return
    setBusy(true)
    setError(null)
    const changed = await setPatrol(profile, routine, next)
    setBusy(false)
    if (!changed) setError(useCore.getState().error)
  }
  return <section className="profile-editor-section"><header className="agent-card-head"><span className="agent-card-icon"><ClockIcon /></span><div><h3>{t('AgentPatrol.title')}<InfoTip text={t('AgentPatrol.hint')} /></h3></div></header>
    <div className="agent-patrol-switch">
      <label className="switch">
        <input type="checkbox" role="switch" checked={on} disabled={busy || blocker !== null} onChange={(event) => void toggle(event.currentTarget.checked)} />
        <span className="switch-track" aria-hidden="true" />
        <span>{t('AgentPatrol.switch')}</span>
      </label>
      {routine && <button type="button" className="button ghost" onClick={() => setRoutinesOpen(true, 'routines')}>{t('AgentPatrol.edit')}</button>}
    </div>
    {blocker ? <p className="modal-error" role="alert">{patrolBlockerText(blocker, agentLabel(profile.agent))}</p>
      : <p className="squad-block-hint muted" role="status">{status} · {t('AgentPatrol.quota')}</p>}
    {error && <p className="modal-error" role="alert">{error}</p>}
  </section>
}
