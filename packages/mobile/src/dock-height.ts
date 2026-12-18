const DOCK_SHARE = 0.45
const DOCK_SHARE_WITH_KEYBOARD = 0.3

// A review card above the composer leaves the questions dock half the allowance.
export function dockMaxHeight(window: number, keyboard: number, shared: boolean): number {
  const visible = Math.max(0, window - keyboard)
  const share = keyboard > 0 ? DOCK_SHARE_WITH_KEYBOARD : DOCK_SHARE
  const total = Math.round(Math.min(visible * DOCK_SHARE, window * share))
  return shared ? Math.floor(total / 2) : total
}
