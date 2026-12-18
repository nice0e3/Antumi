import path from 'node:path'

export function opencodeHistoryEnv(home: string | undefined): Record<string, string> {
  if (!home) return {}
  // Keep the database, data files and service discovery separate. A client must not
  // pick up an already running OpenCode server that opened the ordinary database.
  return {
    OPENCODE_DB: path.join(home, 'opencode.db'),
    XDG_DATA_HOME: path.join(home, 'data'),
    XDG_STATE_HOME: path.join(home, 'state')
  }
}
