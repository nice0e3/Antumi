import { createContext, useContext } from 'react'

// Whether the live timers and turning rings below move: home gives each tab whether it is shown
// (TabTicking). Only those leaves read it, so a tab coming back restarts a few of them rather than
// rendering every row again. Outside a tab, on a pushed screen, they move.
export const Ticking = createContext(true)

export function useTicking(): boolean {
  return useContext(Ticking)
}
