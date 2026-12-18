import { useCallback, useEffect, useReducer, useRef, useSyncExternalStore } from 'react'
import type { PluginViewTarget } from '@antumi/protocol'
import { useCore } from './core-store'
import { getLocale, useLocale } from './i18n'
import { changesView, onPluginViewChanged } from './plugin-view-events'
import { viewGate } from './plugin-view-gate'
import { initialViewFetch, reduceViewFetch, type ViewFetch } from './plugin-view-state'
import { viewKey } from './plugin-view-surfaces'

const subscribeVisibility = (notify: () => void) => {
  document.addEventListener('visibilitychange', notify)
  return () => document.removeEventListener('visibilitychange', notify)
}
const windowShown = () => document.visibilityState === 'visible'

// A declarative view's tree, fetched when its surface is on screen and its target is known, again
// when the plugin says it changed or an action asked, never on a timer and never while hidden
// (a window in the background is hidden too: a change then waits for it to be shown).
export function usePluginView(plugin: string, view: string, target: PluginViewTarget | null, wanted: boolean): { state: ViewFetch; refetch: () => void } {
  const rpc = useCore((s) => s.rpc)
  const locale = useLocale((s) => s.locale)
  const windowVisible = useSyncExternalStore(subscribeVisibility, windowShown)
  const [state, dispatch] = useReducer(reduceViewFetch, initialViewFetch)
  const visible = wanted && windowVisible && rpc !== null
  const key = viewKey(plugin, view, target) + locale
  const shown = useRef({ plugin, view, target })
  shown.current = { plugin, view, target }
  useEffect(() => { dispatch({ type: 'surface', key: wanted ? key : null, visible }) }, [key, visible, wanted])
  useEffect(() => onPluginViewChanged((change) => { if (changesView(change, shown.current)) dispatch({ type: 'changed' }) }), [])
  const seq = state.loading ? state.seq : 0
  useEffect(() => {
    if (!seq || !rpc) return
    let current = true
    viewGate.run(plugin, () => rpc.call('plugins.view', { id: plugin, view, ...(target ? { target } : {}), locale: getLocale() }), () => !current).then(
      (answer) => { if (current && answer) dispatch({ type: 'loaded', seq, view: answer.view }) },
      (failure: unknown) => { if (current) dispatch({ type: 'failed', seq, message: failure instanceof Error ? failure.message : String(failure) }) }
    )
    return () => { current = false }
  // The target is part of the key; a fetch belongs to the sequence number it was started for.
  }, [seq, rpc])
  // A new connection may have missed what changed while it was away.
  const connection = useRef(rpc)
  useEffect(() => {
    if (rpc && connection.current && rpc !== connection.current) dispatch({ type: 'changed' })
    if (rpc) connection.current = rpc
  }, [rpc])
  const refetch = useCallback(() => dispatch({ type: 'changed' }), [])
  return { state, refetch }
}
