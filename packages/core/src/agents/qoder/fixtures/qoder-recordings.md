# Qoder Global & Qoder CN recordings

Captured on 2026-12-04 on Windows 11 from the official installed `qodercli 1.1.105` (Global) and
`qoderclicn 1.1.105` (CN) binaries driven through Antumi's own `AcpDriver` (`qoder` and `qodercn`
adapters), so request ids and responses match what Antumi sends.

- `qoder-session.jsonl`: initialize (`qoder-cli 1.1.105`), `session/new` with Qoder's modes and
  models, mode switch `default -> acceptEdits -> default`, an approved `Write` (`proceed_once`),
  and a denied `Write` (`cancel`).
- `qoder-mcp-cancel.jsonl`: `session/new` with a local stdio MCP server (`echo_srv`), MCP tool
  permission approval and execution (`echo_srv.ping` returning `PONG:hello-antumi`), followed by
  `session/cancel` interrupting an in-flight turn.
- `qoder-question.jsonl`: `AskUserQuestion` delivered as ACP `elicitation/create` (`mode: "form"`)
  with `schema.title` header and `schema.description` prompt text, answered `Blue`.
- `qoder-resume.jsonl`: `session/resume` restoring `00000000-0000-7000-8000-000000000001` in a
  fresh process and answering a continuation question from prior context.
- `qoder-session-lost.jsonl`: `session/resume` for an unknown session id returning `-32602`
  (`Invalid session identifier`), recognized as a lost session for handoff fallback.
- `qoder-auth.jsonl`: `session/new` with an empty `QODER_CONFIG_DIR` returning `-32000
  Authentication required`.
- `qodercn-session.jsonl`: initialize (`qoder-cli-cn 1.1.105`), `session/new` (empty
  `availableModels` on a free-tier CN account), and mode switch to `yolo` (`bypass`).
- `qodercn-resume.jsonl`: `session/resume` restoring `00000000-0000-7000-8000-000000000010` on
  Qoder CN.
- `qodercn-auth.jsonl`: `session/new` with an empty `QODERCN_CONFIG_DIR` returning `-32000
  Authentication required`.

Sanitized: working directories are normalized to `/work`, home directories to `/home`, node to
`/usr/bin/node`, session ids to `00000000-0000-7000-8000-0000000000NN`, timestamps to fixed
increments, streamed thought/message chunks coalesced, and `available_commands_update` trimmed to
three representative entries. No credentials, emails, usernames or tokens are stored.
