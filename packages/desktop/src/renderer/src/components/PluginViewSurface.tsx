import type { PluginViewTarget } from '@antumi/protocol'
import { t } from '../i18n'
import { usePluginView } from '../plugin-view-fetch'
import { PluginViewSkeleton, PluginViewTree } from './PluginViewNodes'

// A declarative view as a surface shows it: the skeleton while the first tree loads, the tree
// kept up while a newer one is fetched, a failure with a way to try again (over the old tree if
// there is one, so a plugin that fails once does not blank what was drawn).
export function PluginViewSurface({ plugin, view, target, wanted = true }: { plugin: string; view: string; target: PluginViewTarget | null; wanted?: boolean }) {
  const { state, refetch } = usePluginView(plugin, view, target, wanted)
  const failure = state.error !== null && <div className="pv-error" role="alert">
    <span className="pv-error-text">{t('PluginView.failed', { message: state.error })}</span>
    <button type="button" className="button ghost pv-button" onClick={refetch}>{t('PluginPage.retry')}</button>
  </div>
  if (!state.view) return state.error !== null ? failure : <PluginViewSkeleton />
  return <div className="pv-surface" aria-busy={state.loading || undefined} data-loading={state.loading || undefined}>
    {failure}
    <PluginViewTree view={state.view} context={{ plugin, view, target, compact: false, disabled: false, refresh: refetch }} />
  </div>
}
