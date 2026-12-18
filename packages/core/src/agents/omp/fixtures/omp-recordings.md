# omp recordings

Captured from the official omp 19.4.0 release binary (`omp-darwin-arm64`, checked against the
release's SHA256SUMS) on 2026-12-01, driven by Antumi's own `AcpDriver` with `ompDialect` and the
real extension (`OMP_EXTENSION_SOURCE`, its config from `ompExtensionConfig`), launched as the adapter
does: `omp acp --approval-mode yolo --extension <file> --config <overlay>` with `PI_NO_PTY=1`. The
model is a local keyword-scripted OpenAI-compatible mock, set up as a custom provider in an isolated
HOME's `~/.omp/agent/models.yml`. No account or network was used.

- `omp-session.jsonl`: a reply; a write asked through the extension and allowed; a command denied;
  a failing command (exit 3) allowed for the session; Antumi's MCP tool (a stand-in `antumi` echo
  server, so `mcp__antumi_echo`) allowed; omp's `ask` tool form answered; `/antumi-mode readOnly`
  and a write refused by the extension.
- `omp-plan.jsonl`: started in plan mode; a writing command refused; the reply offered as the plan,
  approved to run in acceptEdits (`/antumi-mode acceptEdits`, then the run prompt), which writes.
- `omp-resume.jsonl`: a new process loading the session of `omp-session.jsonl`, then one prompt.
- `omp-lost.jsonl`: loading a session omp does not have.
- `omp-steer.jsonl`: in bypass, a message steered into a slow reply; a slow command cancelled.
- `omp-no-model.jsonl`: an empty HOME with no provider, where the prompt fails "No model selected."

Working directories, HOME and the echo server's path are replaced (`/work/proj`, `/home/user`,
`/work/echo-mcp.mjs`); session ids are left as recorded. Each `available_commands_update` keeps
only `antumi-mode`, `compact`, `model` and `init` of omp's long built-in list.
