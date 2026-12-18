# DeepSeek Harness

Antumi 会尝试运行能正常报告版本的官方 DSH。安装命令使用 npm 的 `latest` 标签；已安装的预发布版也可以直接尝试。设置 → 外部智能体 显示检测到的 CLI 版本，能否开启会话由实际启动和 ACP 握手决定。

```sh
npm install -g @deepseek-ai/dsh
```

DSH 可沿用自己的服务商配置，也能选择 Antumi 设置里的服务商。后者支持 Chat Completions、Responses 和 Anthropic 接口；模型和推理强度以实际目录为准，空闲时可切换。图片支持由 DSH 握手和所选模型决定。回复和思考使用官方 ACP 的已提交语义事件，不伪造逐 token 增量。仅记录实际报告的 token，没有可靠价格时不显示估算费用。

## 权限和规划

权限菜单显示并保存 DSH 的原生预设 ID，也可选择「规划」。标准预设为 `workspace-write`、`read-only` 和 `danger-full-access`。上游 Auto 集成实际启用且会话允许它时，运行中的会话才显示 `auto`。群聊和其他带受保护参考目录的会话会限制可扩大沙箱的预设。在桌面群聊里选「完全权限」会说明原因，并要求为该成员重新选择后才能发起讨论。「规划」使用 DSH 的规划状态，执行已批准的计划时切回 `workspace-write`。

已有会话在下次启动时将旧的 `ask`、`readOnly`、`bypass` 对应到三个原生预设。旧的「自动」采用 `workspace-write`，并在会话里提示重新确认权限。旧的规划会话继续保留规划状态。

## 常见问题

在「设置 → 外部智能体」点击 DeepSeek Harness 的「验证本机模型」，可重新读取原生模型目录，不会发送对话消息。未验证或未读到模型不代表账号未登录。首次验证与新建会话一样，可能需要准备 Antumi 专用运行时。

新建会话时选不了模型，模型栏旁会写明原因，点「去设置」到 设置 → 外部智能体 处理：

- **模型目录为空或缺少 API Key**：「本机配置」使用 Antumi 启动的 `antumi` profile。Harness 桌面版专属的服务商配置不会自动带入。点「查看详情」可确认实际检查的配置路径，开启隔离历史时路径也会随之改变。可在该 profile 配置凭据和模型，或在会话中选择 Antumi 的模型服务商。
- **会话启动失败**：新版或预发布版可能改变 ACP 或插件接口。Antumi 记着自己验证到的 DSH 版本（现为 `0.2.2-rc.5`）：已装的版本或 npm 的 `latest` 比它新时，设置 → 外部智能体 会写明，升级照常可用，旁边给出退回的命令。`0.2.3-alpha.2` 目前过不了下面的运行时集成检查。升级后无法使用，可以用 `npm install -g @deepseek-ai/dsh@<版本号>` 退回此前能用的版本。
- **Windows 只找到桌面版**：用上面的命令安装 npm 版。如果桌面版命令排在 PATH 前面，Antumi 会继续查找并使用 PATH 上能正常报告版本的 npm 版。
- **DeepSeek Harness 首次准备失败**：首次使用要安装随 Antumi 提供的运行时插件，DSH 用 pnpm 从网络下载依赖。请先确认 `pnpm --version` 能运行（`npm install -g pnpm`），网络能访问 npm 源，然后关掉新会话页重新打开即可重试，已有配置不会被清理。
- **尚未安装 Agent**：执行上面的安装命令后，在 设置 → 外部智能体 里重新检测。

升级 Antumi 后如果 DSH 版本要求变了，也会在这里提示。按新版本重装 DSH 即可，专用 profile 会自动重新准备。

## 专用 profile 与分发

`packages/dsh-runtime` 是随 Antumi 提供的 DSH 插件，不需要发布到 npm。`scripts/build-plugins.mjs` 构建并打包它；桌面后端打包时将 tarball 放入 `plugins/dsh/runtime.tgz`。

首次读取模型目录或启动 DSH 时，core 通过 argv 调用 `dsh plugin --profile antumi add <tarball>`。profile 位于 `$DSH_HOME/profiles/antumi`，默认 `~/.dsh/profiles/antumi`；DSH 自己准备基础依赖，因此主机需要可用的 pnpm 和网络。首次准备可能比正常启动久。

内容摘要与安装记录一致时复用已有插件；更新 Antumi 后按新摘要安装，先移除旧插件再装新的（部分 pnpm 版本不会重新读取原路径上被替换的安装包）。并发准备合并为一次，失败不清理 profile，下一次操作可重试。其他 profile、凭据文件和用户的 DSH 默认模型设置不改动。用户对专用 profile 的额外自定义可能影响兼容性。

core 为每个阶段在自己的会话目录写入启动覆盖层，注入技能路径和服务商元数据。Key 仅通过子进程环境交付，不写入参数、覆盖层或 wire 日志；DSH 的 MCP 启动器会过滤凭据形状的环境变量，Antumi 的 shell 提供者还显式清空服务商 Key。启用服务商时只允许选择该服务商的模型。

## 权限与项目范围

| 模式 | 行为 |
|---|---|
| 默认 | 项目内编辑和命令直接执行，扩大权限需审批 |
| 自动 | 项目内直接执行，扩大权限的操作拒绝；适用于定时和例程 |
| 规划 | 只读探索；`exit_plan_mode` 显示计划卡，批准后进入自动模式 |
| 只读 | 读和搜索，拒绝编辑、任意代码执行和未经允许的 MCP 工具 |
| 全部放行 | 仅在 Antumi 允许 bypass 且没有额外只读目录时提供 |

规划专用阶段和团队的只读成员保留阶段约束。恢复会话时重新应用当前阶段模式，旧的全部放行权限不能覆盖它。无人值守期间的问题与审批由 Antumi 现有的代答规则处理。

文件提供者以规范化后的实际路径校验项目和只读目录，拒绝通过符号链接越界。shell 每次根据 `workdir` 选择对应项目作为可写根，保留 DSH 平台沙箱的临时目录权限；一个命令需同时修改多个项目时，应拆成每个项目各一次调用，不扩大到共同父目录。

知识库可写时作为额外项目根；只读时加入保护目录。若可写项目内嵌有保护目录，shell 无法表达该排除项时直接拒绝，避免放宽保护。规划与只读模式保守允许原生读取工具、受限只读命令及 Antumi 已声明的读取工具；未经证明的外部 MCP 调用拒绝。

## 协议与生命周期

插件通过官方 ACP 的 stream 扩展提供 `_antumi/models`、`_antumi/question`、`_antumi/plan` 和权限配置项；初始化返回桥接协议版本，不兼容时在打开会话前失败。会话、模型选择、MCP 连接、图片处理、取消和持久化继续由官方 ACP 实现。

插件还声明 ACP 的插话扩展（`_meta.steering.supported`）：回合进行中的 `_session/steering` 交给 `agent.steer()`，在下一步的边界接住；没有回合时回 `promptRequired`，不让它自己开一轮。只收文字，带图片的插话被拒后排到回合结束。

core 使用通用 ACP driver，按握手能力调用 `session/resume`。计划映射到共享计划卡；批准时先确认权限切换，再回复批准。取消后仍不退出的进程由 daemon 按宽限期终止。会话绑定目录，没有原生 fork 的场景沿用 Antumi 的移交。

新增 Agent 类型将 core 协议递增到 16，旧客户端会拒绝不匹配的 core；桌面端与远程 core 同步更新即可，数据库无需迁移，daemon 协议不变。

## 验证

默认 `pnpm test` 使用假 CLI 和协议帧，并测试实际文件写入、符号链接、保护目录、恢复握手、计划卡及日志重放。不会查找或执行用户已安装的 DSH，也不调用真实模型。

显式集成检查可针对任意已安装的 DSH CLI 运行，使用同一份打包插件、独立 DSH home 和本地假服务商：

```sh
node scripts/build-plugins.mjs
node --import tsx scripts/smoke-dsh-catalog.mjs /absolute/path/to/@deepseek-ai/dsh/lib/bin.js
pnpm test:dsh-runtime --dsh /absolute/path/to/@deepseek-ai/dsh/lib/bin.js
```

新版 DSH 通过这两项检查后，把 `packages/core/src/agents/dsh/dsh-adapter.ts` 里的 `maintenance.checkedVersion` 改成它，设置里就不再把它说成未验证的版本。

运行时插件用 rc.3 的依赖做开发和类型检查，安装后由实际启动的 DSH CLI 提供这些模块，避免覆盖 CLI 自带版本。模型目录检查已在 `0.2.2-rc.3`、`0.2.2-rc.4` 和 `0.2.2-rc.5` 上通过，走真实的 profile 安装流程验证原生模型与 Antumi 服务商路由，不调用模型接口。

检查覆盖三种服务商协议、MCP 共存和凭据隔离、多项目写入与命令、越界拒绝、提问、计划审批、取消及只读恢复。测试目录位于系统临时目录和仓库忽略的 `work/`，结束后清理；命令沙箱检查需要主机能启动 DSH 的原生沙箱。
