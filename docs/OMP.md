# omp

Antumi 通过官方 `omp acp` 接入 omp（oh-my-pi，[omp.sh](https://omp.sh)，Pi 的分支），复用通用 ACP driver。支持聊天、任务、定时和例程、会话恢复与分叉、插话、提问和计划审批；模型读取 omp 会话实际提供的选项。

## 运行要求

- 安装 omp（命令是 `omp`）：macOS 和 Linux 上 `curl -fsSL https://omp.sh/install | sh`，也可以 `brew install can1357/tap/omp`；Windows 上 `irm https://omp.sh/install.ps1 | iex`。设置 → 外部智能体 也能安装。
- 需要 18.12.6 以上：从这个版本起，交给它的 MCP 服务器有一个连不上也不会让会话打不开（Antumi 会一起交用户自己的服务器）。它也带着 ACP（17.0.5 起）和 `--plugin-dir` 技能（18.1.9 起）。环境检测执行 `omp --version`（输出 `omp/<版本>`），低于要求时提示升级。
- omp 不登录自己的账号，用的是在它里面配置的模型服务商：在终端运行 `omp`，用 `/login` 登录，或设置服务商的 API key。没有可用模型时，发消息会提示去终端登录。
- 数据目录是 `~/.omp/agent`，尊重 `PI_CODING_AGENT_DIR`、`PI_CONFIG_DIR` 和 `OMP_PROFILE`；会话文件在 `sessions/--<目录>--/` 下。

## 权限与边界

omp 的批准方式（`--approval-mode`）对整个进程生效，ACP 里不能按会话切换；只有 `always-ask` 会问改文件，而自动、只读、规划都需要一个什么都不问的进程。所以 Antumi 一律以 `--approval-mode yolo` 启动，五种模式都由 Antumi 加载进 omp 的扩展执行（和 Pi 一样），切换时发扩展的 `/antumi-mode <模式>`，不调模型、不重启进程：

| Antumi 名称 | 行为 |
| --- | --- |
| 默认 | 读和搜索直接运行；改文件、会改东西的命令和其他工具先在聊天里问你（允许一次、本会话都允许、拒绝） |
| 自动 | 在项目里自由修改、运行命令；改项目外的文件直接拒绝，不问 |
| 规划 | 只读代码、给出计划，你确认后才动手 |
| 只读 | 只能读和搜索；改文件和会改东西的命令直接拒绝 |
| 全部放行 | 什么都不拦，仅在 Antumi 允许全部放行时可选 |

- 「读」指 omp 自己标为只读的工具（`read`、`grep`、`glob`、`ast_grep`、`ask`、`todo` 等）、Antumi 只读的 MCP 工具，以及不带管道、重定向的只读命令（`ls`、`cat`、`git status` 之类）。其余的工具、命令和 MCP 工具，默认模式下问，规划和只读下拒绝；拒绝只让这一个调用失败，回合继续。
- 默认模式的询问由扩展用 `ctx.ui.select` 发出，omp 把它发成和自己批准一样的「Allow tool:」表单，Antumi 显示成批准卡片。用户在 omp 配置里写了 `tools.approval.<工具>: prompt` 的，omp 自己的表单也以同样的卡片出现。
- 自动模式看文件的位置：`write` 的路径、`edit` 输入里的 `[路径#标记]` 和补丁的 `*** … File:` 行、`ast_edit` 的路径通配符的起始目录。看不出要改哪个文件的编辑在自动模式下拒绝。`local://` 下的会话草稿文件不属于任何项目，各模式都可以写。
- 参考项目、只读成员的文件夹和只读的知识库在任何模式下都不能修改；额外项目和可写的知识库在自动模式下可以修改，并写进它的系统提示词，按绝对路径访问（omp 的 ACP 不接受 `additionalDirectories`）。
- 规划和 Pi 一样由 Antumi 做，不用 omp 自己的规划模式：规划模式下每条消息前带一段说明，扩展拦下会改东西的调用，回合结束把回复作为计划交给计划审批；批准时可以选执行模式，Antumi 先切到那个模式，再发「按这个计划开始执行」。omp 原生的规划在批准后同一轮里接着执行，中途切不了扩展的模式，所以不用。
- 扩展加载后写一个就绪文件，等不到就拒绝启动：没有扩展的 yolo 进程什么都不拦。

## MCP、技能和启动说明

- Antumi 的 MCP 和设置 → MCP 里给 omp 选的服务器随 `session/new` 交给它。omp 默认把 MCP 工具挂成它 bash 里的命令，Antumi 用 `--config` 叠加一份 `tools: { commands: false }`（写在会话自己的目录里，不改用户的配置），让它们成为模型直接调用的工具，名字是 `mcp__<服务器>_<工具>`。
- omp 的 ACP 不读它自己的 `mcp.json`，Antumi 按它终端的规则读出来一起交：项目的 `.omp/mcp.json`、`.omp/.mcp.json` 在前，用户的 `mcp.json`、`.mcp.json` 在后，同名的先到先得；遵守 `enabled`、`disabledServers` / `enabledServers` 和 `config.yml` 里的 `disabledProviders`、`disabledExtensions`、`mcp.enableProjectConfig`；带自己工作目录的条目跳过（ACP 没法给）。和 Antumi 里选的服务器同名时用 Antumi 的。omp 本身对项目里的配置和扩展不做信任检查，这一点和在终端里用 omp 一样。
- Antumi 的技能库以 `--plugin-dir` 交给它；它自己的技能在 `<数据目录>/skills`，设置里和技能库并列显示。
- 启动说明、额外项目和只读文件夹写成文件，经 `--append-system-prompt` 进它的系统提示词，不放在第一条消息前面。
- 进程带 `PI_NO_PTY=1`：能答表单的客户端在 omp 看来有界面，要终端的命令会打开 ACP 画不了的界面。

## 会话

- 会话绑定启动目录，恢复用 `session/load`，历史重放不会重复进入聊天；omp 找不到会话（`ACP session not found`）时改用交接，开一个新会话接着做。
- 分叉用它的 `session/fork`，只能整个会话复制，所以只从最新一轮分叉；其他位置的分叉走交接。
- 插话用它声明的 `_session/steering`，回合已结束时它回 `promptRequired`，消息转去排队。
- 每轮的 token 用量来自 prompt 的结果，花费来自会话累计的 `usage_update.cost`。

第一版不做：用 Antumi 的模型服务商运行（用 omp 里自己配置的服务商）、导入在终端里跑过的 omp 会话、聊天平台的锁定运行、关掉 omp 自带的记忆、额度查询。

omp 的 ACP 提问表单用 `__other` 字段接收自填答案，字段名被占用时会追加下划线。Antumi 从表单识别该字段，在桌面端和手机端把它作为同一道题的自填答案提交。单选时自填替代所选项，多选时可与所选项一起提交。桌面端对仅含固定选项的表单显示提供的选项和「不回答」。

## 参考与验证

- [omp 文档](https://omp.sh)，仓库 [can1357/oh-my-pi](https://github.com/can1357/oh-my-pi)：批准方式（`docs/approval-mode.md`）、MCP 配置（`docs/mcp-config.md`）、扩展 API（`packages/coding-agent/src/extensibility/extensions/types.ts`）、ACP 实现（`packages/coding-agent/src/modes/acp/acp-agent.ts`）

`packages/core/src/agents/omp/fixtures/` 保存官方 19.4.0 二进制（macOS arm64，GitHub Release 下载并核对 SHA256SUMS）经 Antumi 的 ACP driver 和真实扩展对本地模拟模型的通信记录：在独立的 HOME 里用 `~/.omp/agent/models.yml` 加一个指向本地 OpenAI 兼容服务的服务商，不需要账号或网络。测试覆盖模式切换、默认模式的允许和拒绝、表单提问、规划和按计划执行、插话和取消、会话恢复与丢失、没有模型的提示、CLI 检测和扩展在各模式下的拦截。录制方式见 `omp-recordings.md`。

另外用同样的模拟模型经 Antumi 的 daemon 和 core 实际跑过：设置 → 外部智能体的检测和模型列表、默认模式审批、Antumi 的 `show_preview`、设置 → MCP 里的服务器和项目 `.omp/mcp.json` 里的服务器各作为独立工具调用、只读和自动模式的拦截、停止后继续、会话丢失后交接、规划后按计划执行、无人值守的例程（当时还有「稳妥」一档，用的是自动模式）。
