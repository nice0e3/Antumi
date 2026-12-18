# Kiro CLI ACP recordings

Captured on 2026-12-04 on Windows 11 from the official installed `kiro-cli 3.8.2` binary running
`kiro-cli acp --agent-engine=v3` in an isolated `KIRO_HOME` directory.

- `kiro-session.jsonl`: `initialize` (`protocolVersion: 1`, `loadSession: true`, image & HTTP/SSE
  MCP capabilities, `strictSessionLoad: true`), `session/new` with `additionalDirectories` returning
  Kiro V3's workflow `mode` (`vibe`, `spec`, `plan`, …), `model` options with
  `_meta.kiro.rateMultiplier`, and `autopilot` (`on`/`off`), followed by Antumi's initial switch of
  `autopilot` from `on` to `off` (Supervised), `session_info_update` (`context_usage`), and
  `available_commands_update`.
- `kiro-resume.jsonl`: `session/load` with `_meta: { kiro: { requireExisting: true } }` restoring
  `sess_00000000-0000-7000-8000-000000000001` in a fresh process, preserving `autopilot: "off"` and
  `workspacePaths`, followed by `config_option_update` and `context_usage`.
- `kiro-session-lost.jsonl`: `session/load` with `_meta: { kiro: { requireExisting: true } }` for
  an unknown session id returning `-32000` (`Session 'sess_00000000-0000-7000-8000-000000000099' not
  found`), recognized as a lost session for handoff fallback instead of an authentication error.

Note: Live `session/prompt` inference turns could not be captured on the recording machine because
the local Kiro account returned `TemporarilySuspendedError` during model invocation. All local CLI
and ACP v3 lifecycle frames above were recorded live; permission requests, MCP tool normalization,
read-only write denial, and quota-limit error classification are covered by unit tests in
`kiro-acp.test.ts`.

Sanitized: working directories are normalized to `/work` and `/work/extra`, `KIRO_HOME` to
`/home/.kiro`, session ids to `sess_00000000-0000-7000-8000-0000000000NN`, and timestamps to fixed
increments. No credentials, emails, usernames, or tokens are stored.
