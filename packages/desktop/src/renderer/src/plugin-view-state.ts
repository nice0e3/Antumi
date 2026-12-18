import type { PluginViewShown } from '@antumi/protocol'

// What a view that is fetched has to remember: never fetched on a timer and never while hidden.
// A change that arrives hidden is only remembered (stale) and fetched when it is shown again;
// what was drawn stays up while the new tree loads, so a refresh does not blank the panel.
export type ViewFetch = {
  key: string | null
  visible: boolean
  view: PluginViewShown | null
  error: string | null
  loading: boolean
  stale: boolean
  // Bumped for every fetch to make: a late answer to an earlier one is ignored.
  seq: number
}

export const initialViewFetch: ViewFetch = { key: null, visible: false, view: null, error: null, loading: false, stale: false, seq: 0 }

export type ViewFetchEvent =
  | { type: 'surface'; key: string | null; visible: boolean }
  | { type: 'changed' }
  | { type: 'loaded'; seq: number; view: PluginViewShown }
  | { type: 'failed'; seq: number; message: string }

const fetching = (state: ViewFetch): ViewFetch => ({ ...state, loading: true, stale: false, seq: state.seq + 1 })

export function reduceViewFetch(state: ViewFetch, event: ViewFetchEvent): ViewFetch {
  switch (event.type) {
    case 'surface': {
      // Another target is another view: what was drawn for the last is not shown for this one.
      const next = event.key === state.key ? { ...state, visible: event.visible } : { ...initialViewFetch, key: event.key, visible: event.visible, seq: state.seq }
      if (next.key === null || !next.visible) return next
      const wasShown = state.visible && event.key === state.key
      return !wasShown && (next.view === null || next.stale || next.error !== null || event.key !== state.key) ? fetching(next) : next
    }
    case 'changed':
      if (state.key === null) return state
      return state.visible ? fetching(state) : { ...state, stale: true }
    case 'loaded':
      return event.seq === state.seq ? { ...state, view: event.view, error: null, loading: false } : state
    case 'failed':
      return event.seq === state.seq ? { ...state, error: event.message, loading: false } : state
  }
}
