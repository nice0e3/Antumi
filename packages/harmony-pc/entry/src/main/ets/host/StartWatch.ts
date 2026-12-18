// How long the waiting page may claim a start is in progress. A login shell that read the block
// starts the host in a second or two; past this, it did not, and the page must say so.
export const START_TIMEOUT_MS = 15000;

export function startExpired(startedAt: number, now: number, hostFound: boolean): boolean {
  if (hostFound) return false;
  return now - startedAt >= START_TIMEOUT_MS;
}
