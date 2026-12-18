// What to do after each look for the address a running sign-in printed. Kept apart from the component so the
// rule is one that can be tried: the buttons appear when an address is found, stay while it keeps being
// found, and go once it is not (the sign-in is over, so core has no terminal to ask), and a sign-in that
// never prints one is given up on rather than asked about for ever.
export type PollState = { url: string | null; misses: number }
export type PollStep = { state: PollState; next: 'wait-short' | 'wait-long' | 'stop' }

export const FIRST_LOOK_MS = 500
export const SEARCH_MS = 1000
export const WATCH_MS = 3000
// How many looks in a row may find nothing before it has not printed one (about two minutes at SEARCH_MS).
export const GIVE_UP_AFTER = 120

export const START: PollState = { url: null, misses: 0 }

export function afterLook(state: PollState, found: string | null): PollStep {
  if (found) return { state: { url: found, misses: 0 }, next: 'wait-long' }
  // Nothing found. If an address was showing, the sign-in is over: the buttons go.
  if (state.url !== null) return { state: { url: null, misses: 0 }, next: 'stop' }
  const misses = state.misses + 1
  return misses > GIVE_UP_AFTER ? { state: { url: null, misses }, next: 'stop' } : { state: { url: null, misses }, next: 'wait-short' }
}
