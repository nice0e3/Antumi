# OpenClaw ACP recordings

Captured 2026-12-13 with Antumi's driver, the official `openclaw@2026.12.10`
CLI and its Gateway (Linux arm64, Node 24.22.3). A disposable container with
no external network used a fresh home and a loopback OpenAI-compatible model
stub. No real provider credentials were used. Each stage ran a fresh CLI.

- `openclaw-new.jsonl` starts a session, sends a greeting and asks the stub
  whether its input still includes that greeting.
- `openclaw-resume.jsonl` resumes the same session and asks again. In between,
  a new session in the same folder received a different key and no greeting.
- `openclaw-deny.jsonl` and `openclaw-allow.jsonl` each request `pwd` under
  the Gateway's ask policy. The first was denied, the second returned the
  session directory. `openclaw-cancel.jsonl` cancels a delayed model response.
  These three omit the identical six-frame handshake from the resume trace.

Session, tool, process and approval IDs, working directories and timestamps
are normalized. Only the first two advertised commands are kept.
