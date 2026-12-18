import { HostError } from './host-error'

// Longest an agent's action on a page may take: the slowest it legitimately runs is a navigation
// held for the user's say (35 s) plus reading the page afterwards (10 s). Playwright's mouse and
// keyboard have no timeout of their own, and a page that stops painting never acks their input.
export const ACTION_DEADLINE_MS = 60_000

// The action's result, or a refusal once it is overdue. The action itself is not stopped: input
// already sent can still land, so the agent is told to look before it acts again.
export function withinDeadline<T>(action: Promise<T>, ms: number = ACTION_DEADLINE_MS): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new HostError('browser-action-timeout', `页面 ${Math.round(ms / 1000)} 秒内没有完成这次操作，它可能仍会生效：先用 browser_snapshot 看页面现状，不要直接重做`)), ms)
    timer.unref()
    action.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}
