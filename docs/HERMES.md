# Hermes Agent

Antumi 以 ACP（Agent Client Protocol）驱动 Hermes Agent：`hermes acp`，标准协议，无扩展。

## 运行要求

- Hermes Agent 0.23 以上（自带 `hermes acp` 子命令）。
- 默认沿用 Hermes 自己的配置（`hermes model` 配置的 provider）。
- 在 Antumi 里给会话、任务或例程选服务商时，这个会话会有一个私有的 Hermes 主目录：从用户的主目录复制 `config.yaml`、`.env`、`SOUL.md`、`AGENTS.md` 和 `memories`（只在第一次搬运，会话写入的记忆留在会话里），并链接 `skills`、`plugins`、`hooks`、`optional-mcps`，以及 Hermes 安装的运行时（`installs`、`bin`、`tools`、`node`、`bootstrap-cache`、插件更新检查）和模型目录缓存。`auth.json` 不复制：Hermes 会先解析其中的凭证池，用户的凭证可能盖过 Antumi 选的 key。Hermes 0.23 的 `acp` 只是网关的客户端，网关从自己主目录的配置和环境启动；私有主目录让它继承 Antumi 的服务商环境，同时不改动用户自己的配置。
  - 复制出的 `config.yaml` 会改写 `model.provider` 和 `model.default` 为 Antumi 选的服务商与默认模型，并去掉用户自己的 `model.base_url`、`model.api_key`、`model.api_mode`、外部密钥源 `secrets`，避免它们盖过 Antumi 注入的 key 和地址；OpenAI Chat 兼容端点会写成 `api_mode: chat_completions`。私有 config 还会去掉用户自己的 `providers` 和 `custom_providers`（按 Hermes 的 YAML 1.1 规则解析，merge key 也覆盖）：Hermes 会把内置服务商名解析到同名 `providers` 条目，条目自带 `base_url` 时会改用用户的地址；`custom_providers` 列表也排在环境之前，一并去掉。`.env` 里 Antumi 注入的变量、编号凭证（`*_2` 等）和聊天渠道配置也会去掉。
  - 支持 OpenCode Go / Zen（Hermes 按模型选择接口）、Anthropic Messages（x-api-key）和 OpenAI Chat 兼容端点。只有 OpenAI Responses 的端点、需要自定义请求头的网关，以及只接受 Bearer 认证的 Anthropic 端点暂不支持。
  - 目录权限为 0700，复制出的文件为 0600（`memories` 目录 0700、文件 0600）。每个会话的网关是独立进程，同时开多个 Hermes 会话时会有多个网关。删除会话时先按私有主目录停掉它启动的网关，确认退出后再删目录；停不下来时保留 `hermes-home`，继续删会话其余部分。轮换 key 时网关没停下会在这里留下 `.antumi-gateway-stale`（0600），下次带服务商的启动会先读到它。
  - 私有主目录启动时设置 `HERMES_DISABLE_LAZY_INSTALLS=1`：否则 Hermes 会把它当成独立安装，在懒安装收尾时重写用户共享的 `hermes` 启动器，把它指向私有主目录。运行时目录已经从用户主目录链接，不需要懒安装。
- 不发送 `authenticate`：Hermes 以当前服务商命名认证方法，但 `session/new` 不要求先认证。用户没在 Antumi 里选服务商时，沿用 Hermes 自己配置的凭证。
- 会话绑定启动目录；恢复走标准 `session/load`（会重放历史）；分叉走标准 `session/fork`（整段）。

## 私有网关的生命周期

Hermes 0.23 的 `hermes acp` 只是网关的客户端：它在私有主目录上自动拉起一个独立的网关进程，默认空闲 600 秒才自己退出。Antumi 的正常启动、暖启动和 `session/load` 恢复都不会停它，所以这个进程能带着它启动时的服务商环境活很久。同一 route 上的继续和暖启动不会停它。需要停它的时机是：删除会话、会话换到另一条 route（切换服务商、跨服务商移交、任务启动或重跑），以及更换或删除服务商的 key。换路由的启动会先确认旧网关退出，确认不了就不启动。

- **删除会话**：先按私有主目录里的记录校验，确认进程确实是这个主目录的网关，再 TERM → 等最多 3 秒 → 强杀 → 再等最多 2 秒；确认退出后才删 `hermes-home`。强杀后仍活着，或停止过程中再也读不到进程的启动时间，就保留 `hermes-home` 并记日志，会话其余部分照删，不阻塞。记录校验不过（PID 已退出、启动时间对不上，或记录指向别的主目录）说明这个主目录没有我们的网关，可以删目录；PID 还活着但读不到启动时间时无法判断，保留 `hermes-home`，不再发信号，也不删目录。
- **切换服务商**：先停掉这个会话（确认 ACP 进程退出），再停上一个服务商留下的网关，确认这个主目录里没有还活着的网关，才用新的 key 和地址启动；网关没能停下或无法确认就不启动，会话留在原服务商（已停下），可重试。同样的回收也发生在跨服务商移交、任务启动/重跑这类「在新 route 上的启动」：分别问会话上一次启动、以及即将启动的 Agent 上一次启动所属 Agent 的 `cleanup`（每个 Agent 只问一次）；同一 route 的继续/暖启动不回收。会话启动中（还没有 session）时不能切换服务商，会提示稍后再试；启动结束后重试即可。被拒绝时，会话/任务的服务商回到原来的值。
- **凭证变更**：写入新的 API Key（`keyRef` 变化）或删除服务商后，先停掉使用该服务商的会话（停 ACP 进程并确认退出），再停它的私有网关——ACP 断线会自动重连，并从自己的环境拉起一个仍带旧 key 的网关；之后立即重开会用新 key 启动新网关。只停这些会话的私有主目录，其他服务商和用户自己的 `~/.hermes` 网关不受影响。这个会话的 ACP 停不下来时，它的网关先不动，但会留下标记，等下次重开时先重试停止。网关自己停不下来（`kept`）时，私有主目录会留下 `.antumi-gateway-stale`；下次带服务商启动时先重试停止，仍停不下来就抛 `provider-route-busy` 不启动，确认退出后清标记再用新 key 启动。删除会话时，网关确认退出后才清掉标记；网关没停下而保留目录时，标记留下，下次带服务商的启动仍会先等它。标记读不出来时同样不启动（`provider-route-busy`，无法确认）。只有带服务商的启动会读标记。
- **平台限制**：macOS 的 `ps` 启动时间只到秒，按 ±2 秒容差比较；Windows 跨提权边界可能读不到命令行，此时按记录的 argv 兜底，且 `taskkill` 不带 `/F` 只是关闭请求，通常要等 TERM 宽限后由强杀结束；停止过程中启动时间读不到时保留目录。换路由或带标记的启动会同步等待网关停止的宽限（约 5 秒；Windows 上进程探测可能更久），期间该会话的其他启动会被拒绝（`conversation-running` / `chat-busy`），需稍后重试。

## 历史会话

Antumi 的「导入外部会话」会读取 Hermes 自己的 `state.db`（默认 `~/.hermes/state.db`，设置了 `HERMES_HOME` 时用该目录），列出它保存的 CLI、桌面和网关会话；隐藏、归档和子代理会话不列出。旧版 CLI 会话没有记录工作目录时导入到用户主目录；导入后默认接着 Hermes 自己的会话继续，未选 Antumi 服务商时使用 Hermes 自己的凭证。

## 权限与边界

Hermes 的 ACP 会话模式是它的编辑审批策略（configOptions 里的 `edit_approval_policy` 是同一设置的另一种写法，Antumi 不看它），经标准 `session/set_mode` 切换，映射到 Antumi：

| Antumi | Hermes | 含义 |
|---|---|---|
| ask | `default` | 编辑前、危险命令前询问 |
| acceptEdits | `accept_edits` | 工作区与临时目录编辑自动放行，敏感路径仍询问 |
| auto | `dont_ask` | 本会话文件编辑自动放行，敏感路径与危险命令仍询问 |

Hermes 没有规划模式和全部放行模式：危险命令与敏感路径的询问是它的安全底线，任何模式下都会发出（标准 `session/request_permission`，选项 `allow_once` / `allow_session` / `allow_always` / `deny`）。

它不能用作只读成员或只读委派：任何模式下，它不认为危险的命令都直接运行、不询问，Antumi 拦不住其中写文件的那些。

模型与推理档位（reasoning_effort）在会话 configOptions 里，Antumi 从会话状态读取。

## 参考与验证

- 测过的 CLI：Hermes Agent 0.23.2（macOS arm64）、0.23.5（Linux x64）和 0.23.6（DeepSeek）。协议为 ACP v1 标准握手：`initialize`（`loadSession: true`、`sessionCapabilities: {fork, list, resume}`）→ `session/new`。Hermes 的 `authMethods` 是以当前服务商命名的一项（如 `custom`、`deepseek`）和终端配置入口 `hermes-setup`，`session/new` 不要求先认证，所以 Antumi 不发 `authenticate`。
- fixture（`packages/core/src/agents/hermes/fixtures/`）用真实 `hermes acp` 进程经 `AcpDriver` 录制，见 `hermes-recordings.md`；本机路径与用户名已替换。
- 录制脚本为 `hermes-record.test.ts`，默认跳过，`RUN_HERMES_RECORD=1` 时真跑。
