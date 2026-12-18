# Kiro CLI

Antumi 通过官方 `kiro-cli acp --agent-engine=v3` 接入 **Kiro CLI**（要求 `3.0.0` 及以上版本）。

## 安装与登录

- **macOS / Linux**：`curl -fsSL https://cli.kiro.dev/install | bash`（或 `brew install --cask kiro-cli`）
- **Windows（PowerShell）**：`irm 'https://cli.kiro.dev/install.ps1' | iex`（默认安装到 `%LOCALAPPDATA%\Kiro-Cli\kiro-cli.exe`，Antumi 会自动查找该路径）
- **登录**：在终端里运行 `kiro-cli login`（支持 AWS Builder ID、IAM Identity Center 以及 Google/GitHub 等账号）。Antumi 通过 `kiro-cli whoami --format json` 检查登录状态，默认复用已完成的 CLI 登录态。

可以通过环境变量 `KIRO_CLI_BIN` 指定自定义可执行文件路径，通过 `KIRO_HOME` 指定 Kiro 配置与会话目录（默认 `~/.kiro`）。

## 权限模式与只读委派

Kiro CLI v3 将工作流模式（`mode`：`vibe` / `spec` / `plan` 等）与工具审批开关（`autopilot`：`off` / `on`）分开控制，并明确不再在 ACP v3 中接受 v2 的 `--trust-all-tools` 参数。Antumi 直接控制 `autopilot` 配置项：

| Antumi 模式 | Kiro `autopilot` | 行为 |
|---|---|---|
| **监督确认（Supervised）** | `off` | 修改文件及执行受限操作前先询问（默认启动模式） |
| **自动执行（Autopilot）** | `on` | 自动批准文件修改与常规工具调用；受限操作仍遵循 Kiro 权限规则 |

- **不支持「全部放行」（`bypass`）**：ACP v3 移除了 `--trust-all-tools`，Antumi 不虚报全放行能力。
- **支持只读委派与团队只读角色**：只读阶段会将 `autopilot` 锁定为 `off`（Supervised），并由 Antumi 在 ACP 权限请求层自动拒绝所有文件写入与非只读 Shell 命令（仅允许确认为只读的命令走常规审批）。如你在本机 `permissions.yaml` 中手动配置了宽泛放行规则，仍以 Kiro 自身策略为准。
- **支持定时与预约（无人值守）**：以「自动执行（`autopilot: on`）」启动；即使全局无人值守默认偏好为「全部放行」，不支持 `bypass` 的智能体也会自动使用其对应的无人值守模式启动，剩余权限请求按无人值守规则处理。

## 模型、上下文、MCP 与历史会话

- **模型目录与积分倍率**：Antumi 在临时 `KIRO_HOME` 目录中探测模型与推理强度（`effortLevel`），不会在 `~/.kiro/sessions` 留下空会话。模型下拉会显示每个模型的积分倍率（如 `x1`、`x1.3`、`x0.05`）。
- **多项目目录**：支持通过 `additionalDirectories` 传入额外项目目录，并附带路径提示。
- **MCP**：支持传入 Antumi 内置 MCP 与「设置 → MCP」中启用的用户 MCP 服务器，并支持从 `~/.kiro/settings/mcp.json`（或 `$KIRO_HOME/settings/mcp.json`）导入。
- **本地技能**：Antumi 会只读展示 `~/.kiro/skills`（或 `$KIRO_HOME/skills`）与 `~/.agents/skills` 中的技能；由于 `kiro-cli acp` 暂不提供命令行注入技能目录的参数，Antumi 技能库不会自动注入 Kiro 会话。
- **历史会话导入与原生恢复**：支持扫描 `$KIRO_HOME/sessions/<workspaceHash>/<sessionId>/` 下的 `session.json` 与 `messages.jsonl`，导入后可通过 `session/load`（携带 `_meta.kiro.requireExisting: true`）原生恢复；若远端会话不存在则自动降级为交接（handoff）。
- **上下文与用量边界**：会话内会根据 Kiro 的 `context_usage` 通知显示当前上下文 token 数。截至 `kiro-cli 3.8.2`，Kiro CLI 尚未公开独立的 credits 查询命令或 ACP 用量扩展方法，因此底栏暂不显示账户剩余 credits，请在 `kiro.dev` 账号页面或 Kiro 会话内使用 `/usage` 查看。
- **单账号限制**：Kiro CLI 的登录令牌存放在系统应用数据目录的 `data.sqlite3` 中，不随 `KIRO_HOME` 隔离，因此暂不支持在 Antumi 内管理多个 Kiro 账号。
