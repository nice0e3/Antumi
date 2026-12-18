# TRAE CLI recordings

Captured from the official TRAE CLI 2.0 release 0.217.0 (macOS arm64) on 2026-11-29. The binary
came from the official installer's `offline-download` and was checked against its manifest's
SHA-256. Each recording drove the real `traecli acp serve` through Antumi's own `AcpDriver`, so
request ids and answers are what Antumi sends.

The CLI ran with an isolated `HOME` and `TRAE_HOME`, and a `traecli.toml` pointing its model at a
local scripted OpenAI-compatible provider (`model_provider = "mock"`, `wire_api = "responses"`).
No TRAE account, credentials or paid model calls were used. The scripted model answers by keyword:
`run <command>` calls the `Bash` tool, `ask` calls `AskUserQuestion`, `plan` replies with a
`<proposed_plan>` block, and anything else gets plain text.

- `trae-session.jsonl`: initialize (Antumi offers form elicitation), session creation with the four
  modes, a command outside the workspace that asks and is allowed (`approved`), then one that asks
  and is refused (`abort`).
- `trae-question.jsonl`: a turn whose `AskUserQuestion` call comes as `elicitation/create` (a form
  with one choice field and a free-text "Other" field), answered `Blue`.
- `trae-plan.jsonl`: a switch to Plan, a turn that proposes a plan, the plan review as a
  `switch_mode` permission request, its approval, Antumi's switch back to Workspace Edit, and the
  CLI's own "Implement the plan." follow-up.
- `trae-resume.jsonl`: initialize and `session/load` of the session recorded in
  `trae-session.jsonl` (its history replayed before the response), then a second prompt.
- `trae-auth.jsonl`: initialize and `session/new` refused with `-32000 Authentication required`,
  from a fresh `TRAE_HOME` with no sign-in and no custom provider.

Normalized: the working directory is `/work`, the folder outside it `/outside`, the home `/home`;
session, thread and turn ids are renumbered `00000000-0000-7000-8000-00000000000N` consistently
across files (so the resume loads the session the first recording created); timestamps and process
ids are fixed. The recordings were made in a project TRAE had been told to trust; Antumi's launch
trusts the session's folder on the command line for the untrusted case (`docs/TRAE.md`), which was
checked separately against a fresh, untrusted folder.
