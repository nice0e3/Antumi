# Hermes Agent fixture 录制说明

- CLI：Hermes Agent v0.23.5（2026.9.24 · stable），Linux x64，录制日期 2026-12-03。
- 服务：Hermes 自带的 provider 配置（NewAPI 网关 + Codex 订阅），无模拟服务。
- 录制方式：`RUN_HERMES_RECORD=1 npx vitest run src/agents/hermes/hermes-record.test.ts`，用 `AcpDriver` + `hermesDialect` 直连真实 `hermes acp` 子进程，双向帧按行落盘。

| fixture | 内容 |
|---|---|
| `hermes-session.jsonl` | 握手（initialize → authenticate(custom) → session/new）+ 一轮含 terminal 工具调用（echo）的对话，含 usage 与 config_option_update |
| `hermes-approval.jsonl` | 同上握手 + 一轮触发 `session/request_permission` 的对话（rm 命令），Antumi 选 `allow_once` 放行 |
| `hermes-resume.jsonl` | 握手 + `session/load` 恢复 `hermes-session.jsonl` 的会话，历史重放帧 |

替换：`/home/<user>` → `/home/dev`，session/new 与 session/load 的 `cwd` → `/work`。会话 id 为 Hermes 自身的哈希 id，无本机信息。
