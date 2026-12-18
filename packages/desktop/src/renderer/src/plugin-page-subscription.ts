// What one frame has core deliver: what it asked for, and only while it is on screen. A hidden
// page is sent nothing (it catches up by asking its backend when shown), and on show it is
// subscribed anew with the same set.
export type PageSubscriptionState = { visible: boolean; wanted: readonly string[] | null; holding: readonly string[] | null }
export type PageSubscriptionChange = { visible: boolean } | { wanted: readonly string[] | null } | { end: true }
// hold: have core deliver exactly these (the first time, or the set changed); release: stop.
export type PageSubscriptionAction = { kind: 'hold'; events: readonly string[] } | { kind: 'release' } | null

export const idlePageSubscription = (visible: boolean): PageSubscriptionState => ({ visible, wanted: null, holding: null })

const normal = (names: readonly string[] | null): readonly string[] | null => {
  const unique = names ? [...new Set(names)].sort() : []
  return unique.length > 0 ? unique : null
}

export function stepPageSubscription(state: PageSubscriptionState, change: PageSubscriptionChange): { state: PageSubscriptionState; action: PageSubscriptionAction } {
  const visible = 'visible' in change ? change.visible : 'end' in change ? false : state.visible
  const wanted = 'wanted' in change ? normal(change.wanted) : 'end' in change ? null : state.wanted
  const holding = visible ? wanted : null
  const action: PageSubscriptionAction = !holding ? (state.holding ? { kind: 'release' } : null)
    : state.holding && state.holding.length === holding.length && state.holding.every((name, index) => name === holding[index]) ? null
    : { kind: 'hold', events: holding }
  return { state: { visible, wanted, holding }, action }
}
