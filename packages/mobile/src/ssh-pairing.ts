// The phone helper prints one JSON object per line: a pairing URI, or an error it could not
// finish. The native exec has already enforced its timeout, so anything unreadable is a failure.

export type SshHelperEvent = { event: string; [key: string]: unknown }

export class SshPairingError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'SshPairingError'
  }
}

export function helperEvents(stdout: string): SshHelperEvent[] {
  const events: SshHelperEvent[] = []
  for (const line of stdout.split('\n')) {
    const text = line.trim()
    if (!text.startsWith('{')) continue
    try {
      const value: unknown = JSON.parse(text)
      if (value && typeof value === 'object' && 'event' in value && typeof value.event === 'string') {
        events.push(value as SshHelperEvent)
      }
    } catch {
      // A stray line from a profile script; the JSON lines are what matter.
    }
  }
  return events
}

export function pairingUri(events: readonly SshHelperEvent[]): string | null {
  for (const event of events) {
    if (event.event === 'pairing' && typeof event.uri === 'string') return event.uri
  }
  return null
}

export function helperFailure(events: readonly SshHelperEvent[]): { code: string; message: string } | null {
  for (const event of events) {
    if (event.event !== 'error') continue
    return {
      code: typeof event.code === 'string' ? event.code : 'ERR_HELPER',
      message: typeof event.message === 'string' ? event.message : 'The phone helper failed'
    }
  }
  return null
}
