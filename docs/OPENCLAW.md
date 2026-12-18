# OpenClaw

Antumi 通过官方 `openclaw acp` 连接已经运行的 OpenClaw Gateway。可以在 Antumi 中新建会话、追问、查看工具调用、处理命令审批和中断回复。

## 运行要求

1. 在运行 Antumi 的电脑上[安装 OpenClaw](https://docs.openclaw.ai/install)，在 OpenClaw 中配置模型和本机 Gateway。确认 `openclaw --version` 和 `openclaw acp --help` 能运行。
2. 用 `openclaw gateway status` 确认本机 Gateway 可用。Antumi 不启动 Gateway，不改写 OpenClaw 配置，也不传入地址或凭据。CLI 沿用现有连接设置，使用前请核对目标，尤其是在配置过远程 Gateway 的电脑上。
3. 在「设置 → 外部智能体」中重新检测。版本检测只能确认 CLI 已安装，连接与认证在启动会话时由 OpenClaw 检查。新建会话时选 OpenClaw，权限选择「Gateway 默认」。

旧版客户端仍可加载原有的会话、任务和智能体列表。查看其中的 OpenClaw 条目需要使用支持它的客户端。编辑智能体时选择 OpenClaw 不会为探测模型而新建会话。

## 权限与会话

- **命令审批**由 Gateway 的工具策略决定。当前回合收到命令审批请求时，Antumi 展示 Gateway 提供的选项。它直接允许的操作不会在 Antumi 再问一次。OpenClaw 的 ACP 模式代表思考强度，Antumi 不用它切换权限，也不设置提权选项。
- **会话隔离**由桥为新会话生成独立的 `acp-bridge:<uuid>` 键。同一项目可以开多条会话，不复用主聊天。停止后继续使用保存的 ACP 会话 ID，优先走 `session/resume`。更换目录和分叉走 Antumi 的移交。Gateway 管理历史的保留时间，独立会话仍会使用 OpenClaw 自身的记忆。
- **工作目录**随新会话提交给 Gateway，实际可访问的路径取决于 Gateway 的工作区和工具策略。它不提供 Antumi 可强制执行的只读模式、规划模式或全部放行模式，不用于定时、预约和需要锁定工具的聊天平台接入。
- **模型和工具**在 OpenClaw 中配置。桥拒绝会话级 MCP，因此不会注入 Antumi 和用户的 MCP 服务器。OpenClaw 会话不能通过 Antumi 工具向其他智能体或团队派活，也不能通过这些工具写入待办和记忆。不支持在 Antumi 内切换 OpenClaw 的模型服务商、账号或加载 Antumi 技能库。

## 参考与验证

- [OpenClaw 的 ACP 命令与能力表](https://docs.openclaw.ai/cli/acp) · [官方图标来源](https://github.com/openclaw/openclaw/blob/v2026.12.10/ui/public/favicon.svg)
- 2026-12-13 用 OpenClaw 2026.12.10、Node.js 24.22.3 在隔离的 Linux arm64 容器中运行 Antumi 的 ACP driver、官方 CLI 和本机 Gateway。模型是回环地址上的模拟服务，未使用真实账号。验证了连续对话、同目录新会话隔离、重启 CLI 后续接、拒绝和允许一次 `pwd`、命令返回的工作目录及取消回合。
- [脱敏录制与测试说明](../packages/core/src/agents/openclaw/fixtures/openclaw-recordings.md)。离线回放无需安装 OpenClaw。
