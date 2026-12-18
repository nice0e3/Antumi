import { useMemo, useState } from 'react'
import { MAX_AGENT_GROUP_NAME, agentGroupNameTaken } from '@antumi/protocol'
import { MAX_BATCH_FILES, existingNameSet, filterRows, isExistingName, runLimited, type BatchRow } from '../agent-markdown-batch'
import { perform, useAgentGroupsSupported, useCore } from '../core-store'
import { t } from '../i18n'
import { saveAgentGroup } from './AgentGroups'

export type BatchImportResult = { count: number; groupId: string | null }

export type BatchSource = {
  rows: readonly BatchRow[]
  notAgents: number
  unreadable: number
  truncated: boolean
  // The folder or repository the files came from; none for loose files.
  groupName: string | null
}

const SEARCH_FROM = 10
const SAVE_AT_ONCE = 3
const NEW_GROUP = 'new'
const NO_GROUP = 'none'

export function AgentMarkdownBatch({ source, onBack, onFinished, onClose }: {
  source: BatchSource
  onBack: () => void
  onFinished: (result: BatchImportResult) => void
  onClose: () => void
}) {
  const profiles = useCore((state) => state.agentProfiles)
  const groups = useCore((state) => state.agentGroups)
  const groupsSupported = useAgentGroupsSupported()
  const existing = useMemo(() => existingNameSet(Object.values(profiles)), [profiles])
  // Not in `profiles` yet while a run is going, and kept after it so a retry does not repeat them.
  const [saved, setSaved] = useState<ReadonlySet<string>>(new Set())
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState(source.groupName ? NEW_GROUP : NO_GROUP)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [failures, setFailures] = useState<{ id: string; name: string; reason: string }[]>([])
  const [usedGroup, setUsedGroup] = useState<string | null>(null)
  const importing = progress !== null

  const shown = filterRows(source.rows, query).filter((row) => !saved.has(row.id))
  const picked = source.rows.filter((row) => checked.has(row.id) && !saved.has(row.id))
  const toggle = (id: string) => setChecked((current) => {
    const next = new Set(current)
    if (!next.delete(id)) next.add(id)
    return next
  })
  const setAll = (on: boolean) => setChecked((current) => {
    const next = new Set(current)
    for (const row of shown) on ? next.add(row.id) : next.delete(row.id)
    return next
  })
  const allShownChecked = shown.length > 0 && shown.every((row) => checked.has(row.id))

  // The group asked for: the new one is made, or the existing one of that name reused.
  const resolveGroup = async (): Promise<{ ok: boolean; id: string | null }> => {
    if (!groupsSupported || group === NO_GROUP) return { ok: true, id: null }
    if (group !== NEW_GROUP) return { ok: true, id: group }
    const name = (source.groupName ?? '').slice(0, MAX_AGENT_GROUP_NAME)
    const same = agentGroupNameTaken(groups, name) ? groups.find((each) => each.name.trim().toLowerCase() === name.toLowerCase()) : undefined
    if (same) return { ok: true, id: same.id }
    const made = await saveAgentGroup(name)
    return { ok: made !== null, id: made?.id ?? null }
  }

  const run = async () => {
    if (importing || picked.length === 0) return
    setFailures([])
    setProgress({ done: 0, total: picked.length })
    const target = await resolveGroup()
    if (!target.ok) { setProgress(null); return }
    setUsedGroup(target.id)
    const failed: { id: string; name: string; reason: string }[] = []
    const done: string[] = []
    await runLimited(picked, SAVE_AT_ONCE, async (row) => {
      let reason = ''
      const profile = await perform(
        (rpc) => rpc.call('agentProfiles.save', { ...row.fields, ...(target.id ? { groupId: target.id } : {}) }),
        (message) => { reason = message }
      )
      if (profile) {
        done.push(row.id)
        useCore.setState((state) => ({ agentProfiles: { ...state.agentProfiles, [profile.id]: profile } }))
      } else {
        failed.push({ id: row.id, name: row.name, reason })
      }
    }, (settled) => setProgress({ done: settled, total: picked.length }))
    setProgress(null)
    setSaved((current) => new Set([...current, ...done]))
    setFailures(failed)
    if (failed.length === 0) onFinished({ count: saved.size + done.length, groupId: target.id })
  }

  const finish = () => saved.size > 0 ? onFinished({ count: saved.size, groupId: usedGroup }) : onClose()

  return <>
    <div className="agent-markdown-body">
      <div className="agent-batch-top">
        <button type="button" className="button ghost" disabled={importing || saved.size > 0} onClick={onBack}>{t('AgentMarkdown.batchBack')}</button>
        <span className="muted" role="status">{t('AgentMarkdown.batchSelected', { count: picked.length })}</span>
        <button type="button" className="button ghost" disabled={importing || shown.length === 0} onClick={() => setAll(!allShownChecked)}>{t(allShownChecked ? 'AgentMarkdown.batchSelectNone' : 'AgentMarkdown.batchSelectAll')}</button>
      </div>
      {source.rows.length > SEARCH_FROM && <input className="input" type="search" value={query} aria-label={t('AgentMarkdown.batchFilter')} placeholder={t('AgentMarkdown.batchFilter')} spellCheck={false} onChange={(event) => setQuery(event.target.value)} />}
      {shown.length === 0 ? <p className="muted agent-batch-note">{source.rows.length === 0 ? t('AgentMarkdown.noAgentsFound') : t('AgentMarkdown.batchNoMatches')}</p>
        : <ul className="agent-batch-list">{shown.map((row) => <li key={row.id}>
          <label className="agent-batch-row">
            <input type="checkbox" checked={checked.has(row.id)} disabled={importing} onChange={() => toggle(row.id)} />
            <span className="agent-batch-text">
              <span className="agent-batch-title">
                <span className="agent-batch-name">{row.name}</span>
                <span className="squad-card-member">{t(row.fields.capability === 'develop' ? 'AgentMarkdown.batchDevelop' : 'AgentMarkdown.batchReadOnly')}</span>
                {isExistingName(existing, row.name) && <span className="squad-card-member">{t('AgentMarkdown.batchExists')}</span>}
              </span>
              {row.description && <span className="agent-batch-description muted">{row.description}</span>}
              {row.skippedResources && <span className="agent-batch-note muted">{t('AgentMarkdown.batchSkippedResources')}</span>}
            </span>
          </label>
        </li>)}</ul>}
      {source.notAgents > 0 && <p className="muted agent-batch-note">{t('AgentMarkdown.batchNotAgents', { count: source.notAgents })}</p>}
      {source.unreadable > 0 && <p className="muted agent-batch-note">{t('AgentMarkdown.batchUnreadable', { count: source.unreadable })}</p>}
      {source.truncated && <p className="muted agent-batch-note">{t('AgentMarkdown.batchTruncated', { count: MAX_BATCH_FILES })}</p>}
      {failures.length > 0 && <div className="modal-error" role="alert">
        <p>{t('AgentMarkdown.batchFailed', { count: failures.length })}</p>
        <ul>{failures.map((failure) => <li key={failure.id}>{failure.name}: {failure.reason}</li>)}</ul>
      </div>}
    </div>
    <footer className="modal-footer agent-batch-footer">
      {groupsSupported && <label className="agent-batch-group">
        <span className="muted">{t('AgentMarkdown.batchGroup')}</span>
        <select className="input" value={group} disabled={importing} onChange={(event) => setGroup(event.target.value)}>
          {source.groupName && <option value={NEW_GROUP}>{t('AgentMarkdown.batchNewGroup', { name: source.groupName })}</option>}
          <option value={NO_GROUP}>{t('AgentMarkdown.batchNoGroup')}</option>
          {groups.map((each) => <option key={each.id} value={each.id}>{each.name}</option>)}
        </select>
      </label>}
      <button type="button" className="button ghost" disabled={importing} onClick={finish}>{t(saved.size > 0 ? 'AgentMarkdown.batchDone' : 'ChatCommandSettings.cancel')}</button>
      <button type="button" className="button primary" disabled={picked.length === 0 || importing} onClick={() => void run()}>
        {progress ? t('AgentMarkdown.batchImporting', { done: progress.done, total: progress.total }) : t('AgentMarkdown.batchImport', { count: picked.length })}
      </button>
    </footer>
  </>
}
