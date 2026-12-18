import type { AcpDialect } from '../acp/acp-dialect'

// Hermes speaks standard ACP: its session modes are its edit-approval policies (mirrored in a
// configOptions entry of its own), its models and reasoning levels ride in the session's
// configOptions, and its approvals arrive as standard permission requests. It names its auth
// method after the configured provider and opens sessions without one, so Antumi sends none.
export const hermesDialect: AcpDialect = {
  name: 'Hermes Agent',
  idPrefix: 'hermes',
  modes: { ask: 'default', acceptEdits: 'accept_edits', auto: 'dont_ask' },
  sessionModes: true,
  readOnlyMode: 'ask'
}
