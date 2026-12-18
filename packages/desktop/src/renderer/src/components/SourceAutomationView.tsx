import { useEffect, useRef, useState } from 'react'
import type { AutoInvestigationRun } from '@antumi/protocol'
import { selectConversation, selectTask, useCore } from '../core-store'
import { t } from '../i18n'
import { inboxKey, type ActiveInbox } from '../source-inboxes'
import { AUTOMATION_GROUPS, automationGroups } from '../source-automation'
import { AnalysisStatus, SourceFixStatus } from './SourceFixStatus'
import { SupportActions } from './ContactAuthor'

// The latest runs of every source with automation on, grouped by where each stands, each a way
// into its conversation or task. Read once on opening, then kept current as core tells of changes.
const RUNS_PER_SOURCE = 100

export function SourceAutomationView({ inboxes }: { inboxes: readonly ActiveInbox[] }) {
  const rpc = useCore((s) => s.rpc)
  const conversations = useCore((s) => s.conversations)
  const [runs, setRuns] = useState<ReadonlyMap<string, AutoInvestigationRun>>(new Map())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // Changes told while the list was still being read win over what it read.
  const updates = useRef(new Map<string, AutoInvestigationRun>())
  const [attempt, setAttempt] = useState(0)
  const automatic = inboxes.filter(({ inbox }) => inbox.autoInvestigation?.config.enabled)
  const names = new Map(automatic.map(({ inbox, name }) => [inboxKey(inbox), name]))
  const watched = automatic.map(({ key }) => key).join('\n')

  useEffect(() => {
    if (!rpc) return
    let live = true
    setLoading(true); setError(null)
    const unsubscribe = rpc.on('sources.autoInvestigationChanged', ({ run }) => {
      if (!run) return
      updates.current.set(run.id, run)
      setRuns((known) => new Map(known).set(run.id, run))
    })
    void Promise.all(watched.split('\n').filter(Boolean).map((key) => {
      const [provider = '', instance = ''] = key.split('/')
      return rpc.call('sources.autoInvestigations', { provider, instance, limit: RUNS_PER_SOURCE })
    })).then((pages) => {
      if (!live) return
      setRuns(new Map(pages.flatMap((page) => page.items).map((run) => [run.id, updates.current.get(run.id) ?? run])))
    }, (failure: unknown) => {
      if (live) setError(failure instanceof Error ? failure.message : String(failure))
    }).finally(() => { if (live) setLoading(false) })
    return () => { live = false; unsubscribe() }
  }, [rpc, watched, attempt])

  const replace = (run: AutoInvestigationRun) => {
    updates.current.set(run.id, run)
    setRuns((known) => new Map(known).set(run.id, run))
  }
  const groups = automationGroups([...runs.values()].filter((run) => names.has(inboxKey(run))))
  const empty = AUTOMATION_GROUPS.every((group) => groups[group].length === 0)

  return (
    <section className="inbox-section inbox-automation" aria-label={t('SourceAutomation.title')}>
      {error && <p className="inbox-error" role="alert">{error}<SupportActions error={error} /> <button type="button" className="link-button" onClick={() => setAttempt((count) => count + 1)}>{t('AutoInvestigation.retry')}</button></p>}
      {loading && empty && <p className="inbox-empty" role="status">{t('AutoInvestigation.loading')}</p>}
      {!loading && !error && empty && <p className="inbox-empty">{t('SourceAutomation.empty')}</p>}
      {AUTOMATION_GROUPS.map((group) => groups[group].length > 0 && (
        <section key={group} className="inbox-automation-group" data-group={group} aria-labelledby={`automation-${group}`}>
          <header className="inbox-section-header">
            <h3 id={`automation-${group}`}>{t(`SourceAutomation.group.${group}`)}</h3>
            <span className="count">{groups[group].length}</span>
          </header>
          <ul className="inbox-list">
            {groups[group].map((run) => {
              const conversationId = run.conversationId && conversations[run.conversationId] ? run.conversationId : null
              const taskId = run.fix?.taskId ?? null
              return (
                <li key={run.id} className="inbox-row">
                  <div className="inbox-row-text">
                    <div className="inbox-row-meta">
                      <a className="inbox-key" href={run.url} target="_blank" rel="noreferrer">{run.key}</a>
                      <span>{names.get(inboxKey(run))}</span>
                    </div>
                    <div className="inbox-row-title">{run.title}</div>
                    <div className="inbox-row-automation">
                      {run.fix && run.fix.state !== 'skipped'
                        ? <SourceFixStatus info={run.fix} runId={run.id} showTaskLink={false} onContinued={replace} />
                        : <AnalysisStatus run={run} onContinued={replace} />}
                    </div>
                  </div>
                  <div className="inbox-row-actions">
                    {conversationId && <button type="button" className="button" onClick={() => selectConversation(conversationId)}>{t('AutoInvestigation.openConversation')}</button>}
                    {taskId && <button type="button" className="button" onClick={() => selectTask(taskId)}>{t('SourceFix.openTask')}</button>}
                  </div>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </section>
  )
}
