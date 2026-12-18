import { t, tr } from '../i18n'
import type { SmallModelStats as Stats } from '@antumi/protocol'
import { coverage, dollars, smallModelRows } from '../model-cost-format'
import { compact } from '../stat-format'
import { useCore } from '../core-store'
import { pluginOwnerName } from '../plugin-owner-name'

export function SmallModelStats({ stats }: { stats: Stats }) {
  const plugins = useCore((state) => state.plugins)
  const rows = smallModelRows(stats, (id) => pluginOwnerName(plugins, id))
  return <section className="dashboard-panel" aria-labelledby="dashboard-small-models">
    <header className="dashboard-panel-header">
      <h3 id="dashboard-small-models">{t('SmallModelStats.smallModelUsage')}</h3>
      <span className="dashboard-panel-note">{t('SmallModelStats.estimatedAtApiListPrices')}</span>
    </header>
    <p className="dashboard-panel-note">{tr('SmallModelStats.savingsAreCalculatedPerRequestAndFlooredAt', { value1: coverage(stats.current) })}</p>
    <table className="dashboard-models">
      <thead><tr><th scope="col">{t('SmallModelStats.purpose')}</th><th scope="col">{t('DailyBars.count')}</th><th scope="col">token</th><th scope="col">{t('SmallModelStats.cost')}</th><th scope="col">{t('SmallModelStats.estimatedSavings')}</th></tr></thead>
      <tbody>{rows.map(({ key, label, totals: row, plugin }) => <tr key={key} title={coverage(row)}>
        <th scope="row">{plugin ? <span className="dashboard-model-plugin">{t('SmallModelStats.pluginRow')} </span> : null}{label}</th><td>{row.count}</td><td>{row.measured ? compact(row.tokens) : row.count ? t('SmallModelStats.unavailable') : '—'}</td><td>{dollars(row.costUsd)}</td><td>{dollars(row.savedUsd)}</td>
      </tr>)}</tbody>
    </table>
    <p className="dashboard-panel-note">{t('SmallModelStats.translationCountsOnlyTheModelPriceDifferenceCommit')}</p>
  </section>
}
