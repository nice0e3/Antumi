# Qoder（国际版）与 Qoder CN（国内版）

Antumi 将 Qoder 国际版与 Qoder CN（国内版）作为两个独立的外部智能体接入，共用通用 ACP driver 与同一份 Qoder ACP dialect，但分别维护各自的 CLI 检测、安装、登录状态、配置目录与多账号槽位，两个版本之间不共享任何凭据或配置。

## 两个版本与运行要求

| 项 | Qoder（国际版） | Qoder CN（国内版） |
| --- | --- | --- |
| Agent ID | `qoder` | `qodercn` |
| 入口命令 / 原生二进制 | `qoder` / `qodercli` | `qodercn` / `qoderclicn` |
| ACP 启动参数 | `--acp` | `--acp` |
| 配置目录环境变量 | `QODER_CONFIG_DIR`（默认 `~/.qoder`） | `QODERCN_CONFIG_DIR`（默认 `~/.qoder-cn`） |
| 安装（macOS / Linux） | `curl -fsSL https://qoder.com/install \| bash` | `curl -fsSL https://qoder.com.cn/install \| bash` |
| 安装（Windows PowerShell） | `irm https://qoder.com/install.ps1 \| iex` | `irm https://qoder.com.cn/install.ps1 \| iex` |
| npm 全局包 | `@qoder-ai/qodercli` | `@qodercn-ai/qoderclicn` |
| 自更新命令 | `qodercli update` | `qoderclicn update` |
| 代理策略 | 跟随 Antumi 代理设置 | 直连（`noProxy`） |

- 在「设置 → 外部智能体」中可分别检测、安装或升级两个版本；也可以在终端运行 `qoder login` / `qodercn login` 完成各自登录。
- 环境检测优先定位独立的 CLI 原生可执行文件（`qodercli` / `qoderclicn`，含默认安装目录 `~/.qoder/bin/qodercli` 与 `~/.qoder-cn/bin/qoderclicn` 及环境变量 `QODER_CLI_BIN` / `QODERCN_CLI_BIN`）。在 Windows 上，官方安装器放到 `entry/` 里的 `qoder.cmd` / `qodercn.cmd` 会转调 PowerShell 分发脚本，Antumi 跳过需要 shell 的 `.cmd` 包装器，直接以 argv 数组启动原生 `.exe`；在 macOS / Linux 上若回退到 `qoder` / `qodercn` 入口，会先通过 `--help` 核实其属于 CLI 而非 Qoder IDE。
- 登录状态通过 `<cli> status -o json` 读取 `logged_in`、`version` 以及账号展示名（`email` 或 `username`），不读取、不记录、不修改 `.auth/` 内的令牌文件。

## 多账号与配置隔离

- 两个版本的默认目录（`~/.qoder` 与 `~/.qoder-cn`）及环境变量（`QODER_CONFIG_DIR` 与 `QODERCN_CONFIG_DIR`）完全独立，互不干扰。
- 在「设置 → 账号」为国际版或国内版添加额外账号时，Antumi 为该账号分配独立目录（`~/.antumi/agent-accounts/qoder/<id>` 或 `~/.antumi/agent-accounts/qodercn/<id>`），并在启动登录和会话时只设置对应版本的配置目录环境变量。
- 同一版本内部仅将 `projects`、`skills`、`plugins`、`agents`、`commands`、`hooks`、`rules` 链接到该版本自己的默认目录，使同版本换号后会话可继续恢复、本地技能与规则沿用；`.auth/` 与 `settings.json` 各自保留，跨版本绝不链接。
- Qoder CLI 未提供 `logout` 子命令；删除 Antumi 管理的额外账号时，Antumi 仅清理该受管目录自身的 `.auth`（不跟随符号链接），绝不触碰用户的默认 `~/.qoder` 或 `~/.qoder-cn`。

## 权限模式与协议边界

| Antumi 名称（Qoder 原名） | ACP 模式 | 行为 |
| --- | --- | --- |
| 询问（Default） | `default` | 按 Qoder 默认规则在敏感工具执行前先询问 |
| 自动接受编辑（Accept Edits） | `acceptEdits` | 自动允许文件编辑，命令与其他敏感操作仍询问 |
| 自动审查（Auto） | `auto` | 由 Qoder 安全分类器自动放行或拦截工具调用；无人值守运行使用此模式 |
| 全部放行（Bypass Permissions） | `yolo` | 所有工具直接运行，不再询问；仅在 Antumi 允许全部放行时可选 |

- **不声明 `plan` 与 `readOnly`**：Qoder ACP 当前未提供原生规划模式；其内置 `dontAsk` 模式依靠已保存的权限规则而非只读沙箱拦写，因此 Antumi 不开放计划审批与只读委派（Qoder 可担任团队的开发成员，暂不担任只读队长或只读成员）。
- **模型与推理强度**：模型清单与每个模型支持的推理强度（`configOptions` 中的 `reasoning_effort`）在新建会话时从 ACP 动态读取，不做硬编码。由于 Qoder CLI 会持久化模型切换，Antumi 在临时隔离配置目录中完成模型探测（链接 `.auth` 以复用登录凭据，并将 `settings.json`/`state.json` 拷贝为副本，结束时先解除 `.auth` 链接再清理临时目录），即使中途报错或超时也不会改动用户的默认模型配置。若当前账号套餐尚未包含可用模型（例如国内版免费账号返回空模型列表），模型探测会立即返回空目录，不会等待超时。
- **工具审批、提问、MCP、技能与图片**：支持标准 `session/request_permission`（允许一次、始终允许、拒绝）；`AskUserQuestion` 通过 ACP `elicitation/create` 表单提问，Antumi 读取字段的 `description` 作为题干、`title` 作为标题；支持通过 `session/new` 的 `mcpServers` 接入 Antumi 内置与用户选择的 MCP，工具名规范为 `<server>.<tool>`；支持通过 `--plugin-dir` 加载 Antumi 技能库 bundle 及多项目 `additionalDirectories`；支持图片输入、`session/cancel` 取消与跨进程 `session/resume` 恢复。
- **尚未支持**：外部历史导入、原生会话分叉（分叉走 Antumi 交接以隔离 MCP 与目录权限）、官方用量额度查询、回复进行中动态追加引导（`managedSteer`）以及自定义模型服务商覆写。

## 验证记录

2026-12-04 在 Windows 11 上针对本机已安装的官方 `qodercli 1.1.105`（国际版）与 `qoderclicn 1.1.105`（国内版）进行了实机验证：

- **Qoder（国际版）**：验证 CLI 检测与版本/登录读取、ACP 握手、动态读取 19 个模型与分模型 `reasoning_effort`、真实对话与多轮继续、工具审批允许与拒绝、`AskUserQuestion` 表单提问、stdio MCP 工具发现与调用、`--plugin-dir` 技能加载、图片输入、`session/cancel`、`session/resume` 跨进程上下文恢复及无效会话 ID 判定。
- **Qoder CN（国内版）**：验证 CLI 检测与版本/登录读取、ACP 握手、新建会话、`yolo` 模式切换、`session/resume`、以及 `QODERCN_CONFIG_DIR` 与 `QODER_CONFIG_DIR` 双向完全隔离。本机国内版账号为免费版（`personal_standard`），`availableModels` 为空且推理接口返回 403 套餐升级提示，因此已额外验证空模型目录探测快速返回、不阻塞。
- **macOS**：用 npm 安装的 `1.1.106` 验证了两个版本的检测（含 `qoder` / `qodercn` 入口经 `--help` 识别）、未登录状态读取，以及未登录时模型探测在超时前返回空目录；登录后的链路未在 macOS 上实测。
- 脱敏回归样本与录制说明位于 `packages/core/src/agents/qoder/fixtures/`。

[Qoder 国际版官网](https://qoder.com) · [Qoder CN 官网](https://qoder.com.cn)
