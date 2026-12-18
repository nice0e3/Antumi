import type { ReactNode } from 'react'
import type { PluginAccess, PluginAccessAdded, PluginContribution, PluginSkipped } from '@antumi/protocol'
import { t } from '../i18n'
import { useBackendLocationShown } from '../backend-location-state'
import { accessSummary, accessView, contributionRows, type AccessLine } from '../plugin-access-view'

function Lines({ lines }: { lines: AccessLine[] }) {
  return <ul className="plugin-access-lines">
    {lines.map((line) => <li key={line.id}>{line.text}{line.why && <span className="plugin-access-why"> · {line.why}</span>}</li>)}
  </ul>
}

// Both parts of an access list, the enforced one first. `added` shows only what is there, for the
// items an update brings (code and MCP servers among them); otherwise an empty part says so instead
// of vanishing.
export function PluginAccessList({ access, added }: { access: PluginAccess | PluginAccessAdded | undefined; added?: boolean }) {
  const remote = useBackendLocationShown()
  if (!access) return <p className="plugin-access-empty">{t('PluginAccess.missing')}</p>
  const view = accessView(access)
  const files = access.files.length > 0 || access.processes.length > 0
  return <div className="plugin-access">
    {(!added || view.antumi.length > 0) && <section>
      <h3>{t('PluginAccess.antumiHeading')}</h3>
      {view.antumi.length > 0 ? <Lines lines={view.antumi} /> : <p className="plugin-access-empty">{t('PluginAccess.antumiNone')}</p>}
    </section>}
    {(!added || view.declared.length > 0) && <section>
      <h3>{t('PluginAccess.declaredHeading')}</h3>
      {view.declared.length > 0 ? <Lines lines={view.declared} /> : <p className="plugin-access-empty">{t('PluginAccess.declaredNone')}</p>}
      {remote && files && <p className="plugin-access-empty">{t('PluginAccess.remoteNote')}</p>}
    </section>}
    {view.brings.length > 0 && <section>
      <h3>{t('PluginAccess.bringsHeading')}</h3>
      <Lines lines={view.brings} />
    </section>}
  </div>
}

export function PluginContributionList({ contributions, skipped, known }: { contributions: readonly PluginContribution[]; skipped?: readonly PluginSkipped[]; known?: (item: PluginContribution) => string | undefined }) {
  const rows = contributionRows(contributions, skipped, known)
  if (rows.length === 0) return null
  return <div className="plugin-access">
    <section>
      <h3>{t('PluginAccess.contributionsHeading')}</h3>
      <ul className="plugin-access-lines">
        {rows.map((row) => <li key={row.id}>{row.kind} · {row.name}{row.skipped !== undefined && <span className="plugin-access-skipped"> · {t('PluginAccess.skippedReason', { reason: row.skipped })}</span>}</li>)}
      </ul>
    </section>
  </div>
}

// When a plugin runs by itself (what it subscribes to, its schedules), in words.
export function PluginRunsList({ lines }: { lines: readonly string[] }) {
  if (lines.length === 0) return null
  return <div className="plugin-access">
    <section>
      <h3>{t('PluginEvents.heading')}</h3>
      <ul className="plugin-access-lines">{lines.map((line) => <li key={line}>{line}</li>)}</ul>
    </section>
  </div>
}

// What a settings row shows of a plugin after its marks: a one-line summary that opens into the
// full list. `marks` leads the same line.
export function PluginAccessDetails({ marks, access, contributions, skipped, summarize, known, runs = [] }: { runs?: readonly string[]; marks?: ReactNode; access: PluginAccess | undefined; contributions?: readonly PluginContribution[]; skipped?: readonly PluginSkipped[]; summarize: boolean; known?: (item: PluginContribution) => string | undefined }) {
  const hasContributions = (contributions?.length ?? 0) > 0
  const hasRuns = runs.length > 0
  const opens = hasContributions || hasRuns || (summarize && access)
  if (!marks && !summarize && !hasContributions && !hasRuns) return null
  // Nothing to open: the line stands as it is.
  if (!opens) return <div className="plugin-details">{marks}{summarize && <span className="plugin-access-empty">{accessSummary(access)}</span>}</div>
  return <div className="plugin-details">{marks}<details>
    <summary>{summarize ? accessSummary(access) : hasContributions ? t('PluginAccess.contributionsHeading') : t('PluginEvents.heading')}</summary>
    {summarize && access && <PluginAccessList access={access} />}
    <PluginRunsList lines={runs} />
    {hasContributions && <PluginContributionList contributions={contributions ?? []} skipped={skipped} known={known} />}
  </details></div>
}
