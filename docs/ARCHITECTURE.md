# Antumi 技术架构与实现细节

这份文档写给想弄清 Antumi 怎么工作、或者准备参与开发的人。产品介绍、截图和上手方式见 [README](../README.md)。

- [1. 总体架构](#1-总体架构)
- [2. 任务模型](#2-任务模型)
- [3. Worktree 与 Git](#3-worktree-与-git)
- [4. Agent 接入与聊天](#4-agent-接入与聊天)
- [5. 内置浏览器](#5-内置浏览器)
- [6. 终端与端口](#6-终端与端口)
- [7. 从源码运行](#7-从源码运行)
- [8. 打包与安装](#8-打包与安装)
- [9. 开发与验证](#9-开发与验证)
- [10. 已知限制与下一步](#10-已知限制与下一步)

## 1. 总体架构

```
┌──────────── 客户端（可以有多个）────────────┐
│  desktop  Electron + React + xterm.js     │
│           聊天界面 / 终端面板                │
└────────────────┬───────────────────────────┘
                 │ JSON-RPC 2.0 over WebSocket（127.0.0.1 + token）
┌────────────────▼───────────────────────────┐
│  core    纯 Node 服务，不依赖 Electron       │
│   ├─ TaskStore / ConversationStore  持久化 │
│   ├─ TaskService   状态流转、worktree、启动 │
│   ├─ ConversationService  会话与移交       │
│   ├─ ChatHost  聊天界面的 agent 协议与记录    │
│   └─ RpcServer     推送 changed 等          │
└────────────────┬───────────────────────────┘
                 │ NDJSON over Unix socket / named pipe
┌────────────────▼───────────────────────────┐
│  daemon  持有所有 agent 进程（stdio 管道）   │
│          和终端面板的 shell（node-pty）      │
│          core / 桌面端重启，agent 不会断     │
└────────────────────────────────────────────┘
```

内置浏览器不在这条链上：标签页由桌面端主进程持有（Electron 的 `WebContentsView`），core 经本地 WebSocket 驱动它，地址写在 `~/.antumi/browser/host.json`。鸿蒙 PC 版同理，只是外壳不同：标签页由 ArkTS 外壳的 ArkWeb 页面层持有，经宿主里的浏览器桥按同一线路协议接入；core 仍经本地 WebSocket 驱动，地址仍写在 `~/.antumi/browser/host.json`。

| 包 | 职责 |
|---|---|
| `packages/protocol` | 唯一的类型来源：Task / Conversation 模型、状态流转规则、RPC 方法与通知的 zod schema、客户端。`/node` 子入口放路径、端点发现、daemon 协议 |
| `packages/core` | 独立的任务与会话存储及业务逻辑；任务创建 git worktree；通过 daemon 启动 Agent CLI；另有给 Agent 用的 MCP 服务（`mcp-main.ts`，预览和浏览器工具），由 Agent 作为独立进程启动 |
| `packages/daemon` | 进程宿主，独立进程：Agent 跑在 stdio 管道上，终端面板的 shell 跑在 PTY 里；缓存最近输出，供重新连接时回放 |
| `packages/desktop` | Electron 桌面端：看板、详情编辑、聊天界面、终端面板；主进程还持有内置浏览器的标签页，并用 playwright-core 替 Agent 驱动它们 |
| `packages/mobile` | Android 手机端（React Native + Expo）：配对后查看会话、回答确认、发消息；只经过 core 的手机网关连接，见 [MOBILE.md](MOBILE.md) |
| `packages/harmony` | 鸿蒙原生版手机端（ArkTS）：功能同 Android 版；只经过 core 的手机网关连接，见 [MOBILE.md](MOBILE.md) 的「鸿蒙原生版」 |
| `packages/harmony-pc` | 鸿蒙 PC 版（ArkTS）：ArkWeb 页面层承载桌面渲染层与应用内浏览器；宿主与 core 跑在应用外，见 [packages/harmony-pc/README.md](../packages/harmony-pc/README.md) |

运行时数据在 `~/.antumi/`（可用 `ANTUMI_HOME` 覆盖）：`antumi.db`、`core.json`（端口与 token，权限 0600）、`worktrees/`（新建的 worktree 可在设置里改放到别处，见「存放位置」）、`sessions/`、`browser/`（`host.json`，桌面端主进程或鸿蒙宿主里的浏览器桥写入的浏览器宿主地址）、`skills/`（技能库：`skills.json` 锁文件、`repos/` 里的 git 克隆、`bundles/` 里交给 Agent 的目录）、`mcp-servers.json`（用户的 MCP 服务器，不含密钥）、`credentials.json`（任务来源和 MCP 服务器的密钥，权限 0600）。

### 进程边界

- **daemon** 持有每一个 Agent 进程和 PTY，跑在纯 Node 上；node-pty 这类原生模块只在这里加载，从不进 Electron。
- **core** 持有任务、git 和持久化，不依赖 Electron，可以在没有界面的服务器上单独运行。core 的 MCP 服务（`mcp-main.ts`）是 Agent 启动的独立进程，和桌面端一样只是客户端。
  它按命令行上的 `--conversation` 替那条会话行事，但第一次被调用工具时先问 core（`conversations.ownsProcess`）：自己是不是 daemon 为这条会话启动、仍在运行的 Agent 进程的后代（daemon 的 `processUnder`，按进程表里的父子关系，从不看会被子进程继承的 `ANTUMI_OWNER`）。不是就每次调用都报错，不替任何会话行事；工具照常列出，因为有的 Agent 在服务起来时就定下工具表。这挡住的是 Agent 自己脱离进程树的后台服务：比如在会话 B 的 shell 里启动的 `opencode serve --service` 带着 B 的配置，之后接手会话 A 的续跑，就会以 B 的身份调用 Antumi 工具（#65）。旧版 core 或 daemon 答不上来时照旧放行。频道会话的工具同样检查；用户自己的 MCP（`--run`）不代表任何会话，不检查。
- **desktop** 只是客户端。Electron 主进程保持精简：不放任务逻辑、不碰 git、不开 PTY。唯一的例外是内置浏览器的标签页，它们放在主进程而不是窗口里，这样窗口关闭或崩溃都不会影响正在跑的 Agent 和它打开的页面。

### 通信与版本

- 客户端 ↔ core：JSON-RPC 2.0 over WebSocket，只绑定 `127.0.0.1`，并要求 `core.json` 里的 token，因为任何网页都能连本机的 WebSocket。
- core ↔ daemon：NDJSON over Unix socket（Windows 上是 named pipe）。只有连接被拒绝才说明 daemon 的 socket 已失效，超时或 EPERM 不能证明什么。鸿蒙 PC 的 home 挂载点拒绝创建 socket，daemon 把 socket 放在应用沙箱的 `/data/storage/el2/base/files/antumi/` 下。
- `packages/protocol` 是唯一的类型来源：RPC 方法和通知都先在这里定义 zod schema，再在 `core/src/rpc-handlers.ts` 实现。客户端和 core 可以是不同版本；增加可选字段是安全的，破坏性改动要提升 `PROTOCOL_VERSION`（daemon 线路是 `DAEMON_PROTOCOL_VERSION`）。当前 core RPC 协议版本为 20，daemon 协议版本为 3，浏览器宿主协议版本为 3。桌面端和 core 跨越 RPC 版本时应一起升级。
- 给会话发消息分两步。`conversations.send` 只投给正在运行的 agent：会话停着时（用户停止，或空闲 30 分钟后被结束，`sessionId` 和 `chat` 为空）返回 `chat-not-running`。先调 `conversations.continue` 让 agent 就绪再发：agent 已在运行（回合进行中也算）时它原样返回，不重启也不打断；重新启动后 `sessionId` 换新，agent 自己的会话（stage 的 `providerSessionId`）接着用，上下文不丢。回合进行中发送要带 `queue: true`，否则返回 `chat-busy`，所以不知道会话状态的调用方固定用「`continue`，再 `send {queue: true}`」。任务的会话不能 `continue`（返回 `task-conversation`），用 `tasks.resumeChat`，已结束的任务会像在界面上继续它一样被重新打开。桌面端和手机端发送前都是这样做的。
- 启动 Agent 用 argv 数组，prompt 前加 `--`，从不经过 shell。

### 手机端

手机不直接连 core。用户在 设置 → 手机 打开后，core 启动一个子进程「手机网关」（`core/src/gateway-main.ts`，打包后是 `gateway.mjs`），由它在私有地址上监听端口（默认 7820），用 Noise 协议做配对和端到端加密，再为每台手机开一个到 core 的本地连接，在 `system.hello` 里声明是哪台设备。授权在 core 里做：`rpc-server.ts` 在任何处理函数之前按 `MOBILE_METHODS`（protocol）检查方法和设备权限（查看 / 操作），只把 `MOBILE_NOTIFICATIONS` 发给手机。设备和设置存在 `mobile_devices` / `mobile_settings` 表，电脑的长期私钥在 `~/.antumi/mobile/key.json`（0600）。网关不是权限隔离：它以同一用户运行、拿着完整 token，只保持最小。设计、协议细节和取舍见 [MOBILE.md](MOBILE.md)。

## 2. 任务模型

### 聊天平台

智能体可以接到聊天平台上（目前是 Slack、飞书、Lark 和钉钉），同事 @ 它提问。core 在有接入时启动第二个子进程「聊天平台网关」（`core/src/channel-gateway-main.ts`，打包后是 `channel-gateway.mjs`），由它向平台发起长连接；它只经 IPC 和 core 说话，手里没有 core 的 token。去重、谁能问、每天几次、哪个会话、发什么回去，都在 core 的 `ChannelService` 里。回答问题的 Agent 默认是锁死启动的（descriptor 的 `capabilities.lockdown`）：没有自己的工具，不加载用户的设置、MCP 和技能，只有 core 提供的几个项目读取工具，环境变量也是清过的（daemon 的 `spawnPipeClean`）。这类会话不进任何列表，客户端只能查看、停止和删除。锁不锁是用户为每个接入选的（`ChannelFields.open`，feature `channel-connection-open`）：放开的接入上新开的串不再锁死，会话像这个智能体的普通会话一样启动，按它的权限模式运行，也进会话列表（`isLocked`，feature `channel-open`）。设计、协议细节和验证情况见 [CHANNELS.md](CHANNELS.md)。

### 状态流转

```
未执行 pending ──开始──▶ 执行中 running ──提交──▶ 待验收 review ──接受──▶ 已完成 done
                                                        │
                                                        ├──继续修改──▶ 执行中（同一个 worktree）
                                                        └──重做──▶ 已废弃 abandoned ＋ 新建一个继承它的任务（未执行）
```

状态规则集中在 protocol 的 `checkMove` / `checkStart` / `manualMoves`，界面调用它们，不自己再写一遍。

### 开始任务


未执行的任务只有一个「开始」按钮：规划和执行都在任务自己的聊天里进行，界面和会话的聊天一样，头部和工具栏是任务的。开始前要填好项目和 Agent，详情可以不写（只用标题作 prompt）。

- **开始执行**：依赖都已完成时，Antumi 先建好 worktree 和分支，任务进入「执行中」，Agent 以规划模式在 worktree 里启动：先读代码，有疑问先问你，再拿出计划。计划显示在右侧检查器的「计划」页，按计划执行（自动接受编辑或逐项确认）之后才开始改代码。确认的计划记在任务上，详情页只读显示，你写的详情不会被改。
- **开始规划**：还有依赖没完成时，Agent 只读规划，不建任务分支。它读的是任务分支将来拉出的起点（见「分支起点」）：Antumi 把起点提交检出成一个没有分支的只读副本，放在 `~/.antumi/worktrees/<任务id>/.planning/<项目名>/`；起点就是项目当前检出的分支时，直接在项目里读。Claude Code 用规划模式并禁止改动这些目录里的文件，Codex 用 plan 模式配 `read-only` 沙箱，权限模式只有「规划」。未完成依赖的详情和计划直接写在第一条消息里。拿出计划后可以继续规划，也可以「保存计划」：计划存到任务上，任务仍是「未执行」，列表里标「计划已保存」。依赖都完成后点「开始执行」，Antumi 结束规划用的 Agent，在新建的 worktree 里开一个新会话，把保存的计划交给它，让它先对照当时的代码核对一遍。
- **提交验收**：Agent 退出不会让任务进入待验收，因为 Agent 空闲 30 分钟就会被结束，下次发消息再接着同一个会话启动。觉得做完了就点「提交验收」（Agent 正在处理时不行），检查器会打开到改动。
- **依赖完成后自动执行**：在详情的依赖项下开启「自动执行」，core 将这一次启动放入预约队列，等所有依赖进入「已完成」再运行，待验收、已取消都不算完成。沿用任务的模型、推理强度和服务商，权限是全部放行（无人值守的运行都是）；额度或并发不足时继续等待，启动失败保留预约记录。启动、取消排队或移除全部依赖后开关关闭；删除前置任务也会关闭其后续任务的自动执行，避免把删除当成完成。core 重启后从数据库恢复，手动开始、关闭开关不会重复执行。团队和不支持无人值守的 Agent 暂不支持。
- **其他**：任务一开始，它的聊天就以任务的一行出现在「会话」列表里（标题、项目取自任务，活动状态取自聊天，列表的全文搜索也搜它），点开进入任务的聊天页，头部和工具栏仍是任务的；已完成、已废弃的进列表末尾的「已归档」组。行的右键菜单是任务的菜单，多一项「置顶」，置顶记在它的聊天上（`conversations.setPinned` 对任务的聊天放开，搜索加 `includeTasks`，老客户端通过 feature `task-conversation-rows` 判断）。未开始的任务只在看板上。删除任务时一并删除它的聊天记录，worktree 保留。任务的聊天有 Antumi 的预览和浏览器工具。

### 验收之后


聊天右侧的**检查器**列出 Agent 从分支起点到现在改了什么：提交记录、每个文件的增删行数（包括还没提交和没加入 git 的），点开文件能看 diff（检查器宽到约 760px 时左右并排，旧文件在左、新文件在右，一删一增的连续行逐行对齐，`split-diff.ts`；标题栏可固定为统一或并排，记在本机偏好 `diffLayout`；两种布局都能按行评论）；「分支」标签可管理 worktree 的分支、浏览提交历史和比较分支。选中待验收的任务时它会自动打开，工具栏的检查器按钮可以随时开关。依赖任务的改动不会算进来：起点取分支创建时的提交。看过结果后三选一：

- **接受**：任务进入「已完成」，依赖它的任务这时才能执行。
- **接着改**：直接在聊天里发消息，写下验收时发现要改的地方：任务回到「执行中」，worktree 被删掉的会先重建，Agent 接着原来的会话继续。
- **重做**：把这个任务标记为「已废弃」（worktree 保留），自动新建一个继承标题、详情、项目、Agent 和依赖的任务，从干净的分支开始；依赖原任务的任务改为依赖新任务。可以填一句废弃原因，规划和执行新任务时会告诉 Agent，让它参考但不照搬上次的尝试。

「已完成」的任务也可以接着改或重做。执行过的任务不会回到「未执行」。

### Pull Request

执行过的任务在头部有「创建 PR」（core 声明 `pull-requests`），把任务分支在 github.com 上开成 pull request；origin 在 GitLab 上（gitlab.com 或自建实例，core 声明 `pull-requests-gitlab`）时开的是 merge request，界面上叫 MR，流程相同。所有托管访问都在 core（`pull-request-service.ts`），渲染进程只看 `PullRequestLink`。服务只认 `PullRequestHost` 接口（`pull-request-host.ts`：凭据是否在手、默认分支、读/按分支找/创建、检查、评审、评论、任务日志、合并），按 `PullRequestRepo.host` 选 `GitHubClient`（`github-client.ts`）、`GitLabClient`（`gitlab-client.ts`）或 `CnbClient`（`cnb-client.ts`）；token 不出 RPC。

GitHub 的凭据是 gh 登录的每一个账号（`gh auth status --json hosts` 列出，`gh auth token --user` 取，活跃的排前面），再加 GitHub 来源插件存的 token；每个仓库用第一个对它有推送权限的（和 owner 同名的账号先试），都没有就用第一个能读的，选定后缓存一小时。这样同时登录公司和个人账号时，个人仓库不会用只能读的公司账号去开 PR。请求固定发往 `api.github.com`，不跟随重定向，15 秒超时；小时额度剩不到 50 次时停止读取，直到窗口重置。

GitLab 的凭据按序是 GitLab 来源插件（来源 ID `gitlab`）每个实例存的 token（`{kind:'token', payload:{token}}`，实例设置 `baseUrl` 规范成 `scheme://host[:port][/子路径]`，默认 `https://gitlab.com`；core 用 `SourceService.instanceSettings` 读它），然后是 glab 对这个主机的配置（`glab config get token|api_protocol|api_host --host <主机>`；调用时去掉 `GITLAB_TOKEN` 等环境变量，免得 glab 把一个通用 token 当成任意主机的）。token 只发往配置它的实例：请求一律是 `<实例>/api/v4/…`，不跟随重定向，15 秒超时；每个项目用第一个有 Developer（`access_level` ≥ 30）以上权限的，没有就用能读的。`RateLimit-Remaining` 低于 50 或窗口的十分之一时停读到 `RateLimit-Reset`，429 按 `Retry-After` 等。`PullRequestRepo` 对 GitLab 的 `owner` 是可嵌套的命名空间（`group/sub`），`origin` 是 gitlab.com 以外的实例地址。

CNB 仓库（core 声明 `pull-requests-cnb`）同样可从任务创建、发现并跟踪 PR。需先安装 CNB 来源插件（来源 ID `cnb`），登录相应站点；使用插件凭据中绑定的 `baseUrl` / `apiBaseUrl`，每次使用前都与实例当前设置比较。旧的仅含 token 的凭据只用于公有云 `https://cnb.cool` / `https://api.cnb.cool`。更改站点或 API 地址后须重新登录；选择有 Developer/Master/Owner 角色的凭据，失败时仍可用能读的凭据查看状态。令牌还需 `repo-basic-info:r`、`repo-code:r`、`repo-pr:r`、`repo-pr:rw`、`repo-notes:r`，私有仓库需授权资源；Git 推送仍使用用户已有的 Git 认证。默认分支取 `/-/git/head`，PR 按仓库完整路径和 head 分支匹配并排除 fork。请求固定发往绑定的 API，不跟随重定向，15 秒超时、单次响应上限 5 MiB；429 按 `Retry-After` 退避。按分支发现 PR 时读取最近 3 页，读不完则返回已找到的结果，创建请求由 CNB 的冲突响应兜底；评审和评论等需要完整结果的分页最多读取 1000 条，超限时报错，不把未完整读取当成没有 PR。

CNB 检查来自确切 head SHA 的 `/-/git/commit-statuses/{sha}`，未知状态保持待检查；评审及普通、行内评论来自 PR 的 reviews/comments 接口。失败检查交回时附上检查链接，暂不抓取构建日志。CNB OpenAPI 的创建表单没有草稿字段，界面只提供普通 PR，core 在推送前拒绝草稿请求。合并表单没有预期 head SHA 参数，无法保证合并的正是用户确认的提交，因此 `mergeMethodsFor('cnb')` 返回空数组，界面引导到 CNB 页面合并；在 CNB 合并后仍会跟踪状态、支持任务验收。

**托管的识别**（`pull-request-remote.ts`）：读 `remote.origin.url`（`insteadOf` 改写之前的），接受 `git@host:路径`、`ssh://`、`http(s)://` 带端口和任意层级路径；ssh 主机别名（`git@github-personal:o/r`）用 `ssh -G` 解析出真实 hostname。github.com 按原来的规则；gitlab.com、cnb.cool 直接认；优先匹配已登录 CNB 站点（https 同协议、端口和路径前缀），再尝试 GitLab。其他主机只有在某个插件实例的 `baseUrl` 与之同主机（https 还要同端口、路径以实例子路径开头，去掉后才是项目路径；ssh 只比主机）或 glab 有这个主机的 token 时才算 GitLab。陌生主机一律不认，从不拿 token 去试。

**创建**（`pullRequests.check` → `draft` → `create`）：先按序检查 origin 是否在支持的托管上（blocker 仍叫 `not-github`）、是否检出分支、有没有该托管的凭据、分支是否就是默认分支、分支是否已有 PR、有没有未提交的改动、有没有新提交、起点分支在不在远端（依赖任务的分支没推送时改为合入默认分支并说明）。base 取任务分支的起点（`TaskRepo.start.ref` 去掉 `origin/`），项目的 `.antumi/project.json` 可用 `pullRequest.base`、`pullRequest.draft` 改默认值（不算进信任哈希）。标题和说明由小模型拟（`pull-request-draft.ts`，用量记为 `pullRequest`）：读分支提交、diffstat、任务标题/详情/方案、`.github/pull_request_template.md`（GitLab 先找 `.gitlab/merge_request_templates/Default.md`）和 AGENTS/CONTRIBUTING 里关于 PR/MR 的一节，全部围在标签里当作要描述的内容而不是指令；从同一仓库的 GitHub issue 导入的任务，说明末尾加 `Fixes owner/repo#n`，同一项目的 GitLab issue（键是 `<项目完整路径>#<iid>`）加 `Closes group/project#n`。GitLab 的草稿是标题前加 `Draft: `。创建前远端没有分支的提交就先推送（走 `pushBranch`，带仓库锁和 Agent 空闲检查），对话框里看到的分支和当前不符会拒绝（`git-branch-changed`）。多项目任务每个仓库各开一个，说明里互相链接。

**识别**：Agent 用 `gh pr create` / `glab mr create` 自己开的、或者手动开的，按分支查到后同样记为任务的（GitHub 用 `head=owner:branch`，GitLab 用 `source_branch` 并排除来自 fork 的 MR）：执行中或待验收的任务每次变化（Agent 每轮结束都会）时，分支还没有 PR 就查一次，每个任务两分钟最多一次；用户「移除 PR 关联」后那个编号进 `suppressed`，不再自动关联。分支领先 PR 时，PR 页提示还没推送的提交并给出「推送」，推完显式刷新。PR 存在 SQLite 的 `pull_requests` 表（每个任务每个仓库一行，随任务删除），客户端连上时 `pullRequests.listAll` 取一次，之后由 `pullRequests.changed` 推送。

**跟踪**：GitLab 的检查取 MR 的 head pipeline 的 job 和触发 job（`/pipelines/:id/jobs`、`/bridges`），而不是 head 提交的 statuses：合并结果流水线跑在另一个提交上；允许失败的 job 记为 neutral，取消的记为 failure 并带 `conclusion: cancelled`，manual 记为 skipped。评审是批准（`approved_by`）加评审者状态为 `requested_changes` 的（GitLab 16 之后才有，404 时没有）；要求修改的 id 带上它留下的「requested changes」系统备注的 id，同一个人再要求一次就算新的，取不到备注时同一个人只算一次。GitLab 的评审者都当作项目成员（`association: MEMBER`），自动交回不需另判。评论来自 discussions，跳过系统备注，diff 上的带 `position` 的路径和行号，`resolved` 取讨论的。检查器的「PR」页（GitLab 显示「MR」）打开时客户端 `pullRequests.watch`，core 每 30 秒问一次，没变化就翻倍到 120 秒；其他还开着的 PR 每 5 分钟扫一遍；都没有就不设定时器。读取失败保留上次的状态并写 `problem`，退避 1 分钟到 30 分钟。用户显式刷新（比如推送之后）把节奏重置回 30 秒。桌面端在窗口不在前面时对检查失败、被要求修改、已合并发系统通知。

**交回 Agent**（`pullRequests.handoff`）：勾选失败的检查或评审意见，照 `checkFailedPrompt` 的办法发进任务的聊天，包在 `<untrusted-source>` 里；要求 Agent 判断失败是否本分支引起、只处理选中的意见、提交但不 push 也不在 GitHub 上回复。待验收或已完成的任务先 `resumeChat` 回到执行中；执行中的只在回合之间接受（`chat-busy`）。超过 12k 字符走附件文件。失败的 GitHub Actions 检查由 core 用这个仓库选定的账号取日志（`jobLogTail`）：接口返回的一次重定向手动跟随，只放行 `*.blob.core.windows.net` 和 `*.actions.githubusercontent.com`，不带 token；取到最后一个 `##[error]` 为止的 150 行放进 prompt。取不到时才让 Agent 用 `gh run view <id> -R owner/repo --log-failed`，它的 gh 可能登录的是看不到仓库的账号。GitLab 的 job 从检查的 URL（`/-/jobs/<id>`）取 id，读 `/jobs/:id/trace`；日志归档到对象存储时接口会重定向，手动跟随一次，只去 https 或实例本身，不带 token；去掉颜色、回车覆盖和分段标记，丢掉 runner 最后的清理段，保留 `ERROR: Job failed` 一行。取不到时提示 `glab ci trace <id> -R <项目>`。

事项自动化交付的任务在待验收时，core 也会自己交回（`SourceFixService`，见 SOURCE-AUTO-INVESTIGATION.md 的「交接之后」）：评审结论是要求修改，或当前 head 上的检查全部跑完、有失败的，经同一个 `handoff` 发出，多带 `automatic` 和引用 `ref`。`automatic` 让提示先要求 Agent 判断失败或意见是不是这个分支的改动造成的，不是就只说明、不改无关的代码，做完用 `source_report` 交新的 `delivered` 总结；`ref` 经 `sendSourceRunMessage` 发，重启不重发。这条路径不经过 RPC，不算用户接手；用户在面板上点「交回」仍是接手。同一条评审只交回一次，同一项检查按 head 只交回一次，每个 PR 最多 3 次。交回之后 core 重新检查、推送到这个 PR 的分支（`PullRequestService.push`）、回到待验收。

**合并与验收**（`pullRequests.merge`）：可选的方式由 protocol 的 `mergeMethodsFor` 按托管给出，界面照它列：GitHub 是 squash、merge、rebase；GitLab 只有 squash 和合并提交（`PUT …/merge`，`squash: true|false`），变基与否是项目的合并方式，core 拒绝 GitLab 上的 rebase（`pull-request-merge-method`）。都带 `expectedHeadSha`（GitLab 传 `sha`），有新提交就拒绝；不删远端分支（GitLab 传 `should_remove_source_branch: false`），worktree 还占着它。每个仓库的 PR 都合并后（`checkAcceptOnMerge`，规则在 protocol），任务卡片和头部直接给「接受」；设置里「PR 合并后自动接受任务」（`ChatSettings.pullRequestAutoAccept`，默认关）让 core 在刷新发现合并时自己 `move` 到已完成。worktree 清理页用 `ManagedWorktree.pullRequest` 标出「PR 已合并」，squash 合并后 `unmerged` 仍会计数，清理规则本身不变。

**Agent 的工具**：`antumi_pull_request_status`（只读）和 `antumi_pull_request_create`（`repoPath` 可以是项目路径或它的 worktree，按真实路径比较；创建时的推送不等 Agent 空闲，因为发起的正是这一轮的 Agent）；创建走 `pullRequests.agentCreate`，不自己询问 MCP 权限的 Agent（`mcpApproval === 'antumi'`）由 Antumi 在聊天里先问（`AgentPullRequests`，和终端命令的确认一样，20 秒没答复返回「等待用户确认」，之后再调一次即可）。两个工具名不变，GitLab 上同样可用。

**新旧客户端**：旧客户端的 schema 不认 `host: 'gitlab'`，一条这样的链接会让它整个 `pullRequests.listAll` 解析失败、丢掉全部链接。所以客户端在 `system.hello` 里用 `reads` 声明读得懂什么（`CLIENT_READS`，现在是 `pull-requests-gitlab` 和 `pull-requests-cnb`，两者独立声明；旧 core 会忽略这个字段），core 记在连接上，`pull-request-readers.ts` 据此过滤：没声明的连接收不到 GitLab 的链接（`list`、`listAll`、`refresh`、`pullRequests.changed` 按连接分别发），`check` 对它把 GitLab 仓库报成 `not-github`，`create` 在推送之前就拒绝。CNB 同样按独立声明过滤，能读 GitLab 的旧客户端仍收不到 CNB 链接。不升 `PROTOCOL_VERSION`；手机不调用这些方法，不受影响。

**已知的限制**：GitLab 的外部提交状态（不在流水线 job 里的 commit status）不算进检查；子路径安装的实例要靠插件的 `baseUrl` 才认得出 https remote 的子路径，glab 只按主机认；glab 把 token 放在系统钥匙串时 `glab config get token` 可能取不到；GitLab 的 token 没有登录名，`accountFor` 为空。

### 智能体与委派

侧栏「智能体」分为「我的智能体」和「团队」。智能体保存名称、擅长的工作与调用时机、工作指令、外部智能体、模型与思考级别、服务商、只读或开发能力、技能与 MCP 选择，以及允许调用的智能体。技能与 MCP 可沿用外部智能体的设置，也可独立选择；MCP 仍受全局启用和外部智能体适用范围约束。智能体按需运行，创建智能体不启动进程；归档后不能用于新会话和新委派，已有运行的配置快照保留。普通会话右键可「保存为智能体」。

**删除**（core 声明 `agent-profile-deletion`）：桌面端在已归档卡片的「⋯」中提供「永久删除」。core 声明 `agent-profile-active-deletion` 时，使用中的卡片也提供「永久删除」。core 在预览和删除时检查进行中的工作，以及仍引用它的团队、定时任务、来源自动化、群聊配置和平台接入。没有依赖时，在同一事务中删除配置和记忆，并从其他智能体的「允许调用」名单移除。原名可以重新使用，会话、任务和委派记录里的快照保留。core 广播 `agentProfiles.deleted`，手机只接收通知，不开放删除操作。

**分组**（core 声明 `agent-groups`）只用来在列表里整理智能体，像归档一样是列表上的操作，编辑器里没有分组字段。分组是独立的记录（`AgentGroup`：名称 1–40 字，不分大小写不能重名），存在 core 的 `agent_groups` 表，按名称排序（中文按拼音，数字按大小），不能手动排序；智能体在自己的数据里记 `groupId`，最多属于一个分组，旧数据没有这个字段即未分组，升级不改写任何记录。`AgentProfileFields` 不含 `groupId`，所以编辑器保存、Markdown 导入导出、模板和 MCP 工具都碰不到它，保存已有智能体时分组不变，归档也不变；只有 `agentProfiles.setGroup`（一次移动多个，`groupId: null` 移出分组）和新建时 `agentProfiles.save` 带的 `groupId` 会设置它。`agentGroups.save` 新建或改名，`agentGroups.delete` 删除分组并在同一个事务里把其中的智能体改回未分组；分组变动广播 `agentGroups.changed`（全部分组），被移动的智能体各发一次 `agentProfiles.changed`。这几个方法不开放给手机。

桌面端「我的智能体」在搜索框下面放一排分组筛选：「全部」、每个分组（带数量，数的是当前「使用中 / 已归档」页签）、有分组时的「未分组」和「新建分组」；搜索在所选分组内进行，所选分组记在页面状态里，切到其他页签再回来仍在。选中的分组旁有「⋯」（或右键分组）可「重命名」或「删除分组」，删除前确认并说明其中的智能体会变为未分组。卡片上的文件夹按钮「移到分组」列出各分组、「未分组」和一个新建分组的输入框；行尾「选择」进入多选，卡片变成勾选，「移到分组」一次移动选中的全部。选中某个分组时新建的智能体放进这个分组，复制的智能体和原来的在同一分组。从多个智能体里挑一个的地方按分组列出：团队成员的「智能体」选择、委派对话框（直接调用的外部智能体另成一组）和编辑器的「允许调用的智能体」，分组按名称、未分组在最后，没有分组时不显示标题（`agent-groups.ts`、`ChatPicker` 选项的 `section`）。

桌面端的智能体编辑器按配置、常驻会话、工作、定时任务、平台接入、记忆分区，保存栏独立于滚动内容。栏目是固定的，新建的和已保存的一样，不随能力开没开增减；只有这个 core 或这个智能体根本没有某个能力时才不列（core 没有 `agent-home` 就没有常驻会话，没有 `routine-profiles` 就没有定时任务，记忆的条件见下）。每个能力只在一栏里，设置和状态都在那里：配置只放它是谁和怎么跑（名字、简介、工作指令、外部智能体、服务商、模型、能力、权限模式、在哪里使用、工作方式、技能、MCP、可调用的智能体和团队，以及没人看着时能不能委派给它们）；权限没有单独一栏，各项放在它管的东西旁边：权限模式紧跟外部智能体和模型（选项随外部智能体变），没人看着时委派在可调用的智能体那一组，「记下的直接生效」是「记忆」栏里的一个开关（记忆关着时不显示），没人看着时委派也是开关；不再有一键全部放行，新选全部放行、新把记忆改成直接生效，保存时各确认一次（`newlyAllowed`）；常驻会话是常驻项目、打开和重开，以及那条会话现在怎样（`AgentHomeStatus`，还没有就写「还没有常驻会话」）；工作是交给它的任务、委派和派出去的活（`AgentWork`），空着时有一句说明；定时任务是巡视开关（`AgentPatrol`）、跑它的定时任务和最近几次运行（`AgentRoutines`），新建和修改仍在定时任务页；平台接入是连接的添加、编辑和放开、各连接的状态和提问记录（`AgentChannels`），以及它在平台上的对话（`AgentChannelThreads`），平台上的对话不再列在工作里。新建时需要先保存的（打开常驻会话、巡视、平台连接、工作）写「保存后可用」，常驻项目是表单字段，新建时就能选。能力要别处的设置才有的，栏目照样在，写明原因并给一个按钮跳到「在哪里使用」：只接聊天平台的智能体在常驻会话和定时任务里，没用在聊天平台上的在平台接入里。导航每栏下面一行写状态（常驻会话：空闲、还没有；定时任务：N 条、没有；平台接入：N 个接入、没有）。页面打开时停在常驻会话、工作、定时任务、平台接入里第一个有事的（有常驻会话、手上有活、有定时任务跑它、有连接或平台上的对话），都没有就停在配置，新建的总是配置；工作读回来后定下，之后不再跟着变，免得填配置时被带走（纯函数 `agentPageSections` / `agentPageSection`，`agent-page-sections.ts`）。`AgentProfileEditor` 只编辑配置与呈现既有渠道管理；`agent-profile-drafts` 将未保存的字段按智能体 ID（新建按模板/种子名称）保留在本机，返回、切换页面和刷新均可恢复；保存成功或明确放弃后清除。存储不可用时保留当前窗口内的草稿并提示限制。草稿不调用 core、不会改变已运行会话，也不包含平台凭据；平台连接由既有渠道对话框单独保存，智能体尚有更改时先保存配置再管理连接。「记忆」分区（`AgentMemories`）同样不经过草稿和保存栏，新建的和已保存的一样显示（新建时只有说明，没有操作），只接聊天平台且没有放开的接入的不显示，core 没有 `agent-memory` 时也不显示。列表按智能体放在 `core-store` 的 `agentMemories` 里：第一个展示它的组件向 core 要一次，之后凭 `agentMemories.changed` 重新列出，晚到的旧回复丢弃；添加、修改、接受、删除、清空和开关都直接调用 `agentMemories.*`，被 core 拒绝的原因在表单旁说明。分组和容量只读协议的 `memoryUse` / `memoryCapacity`，桌面端不另写规则。项目按文件夹名显示，完整路径悬停可见；两个项目的文件夹同名时，各带上足以区分的上级文件夹（`memoryProjectNames`）。待确认的条目若记着要替换哪一条（`AgentMemory.replaces`），行上多一句「接受后替换：」加那一条的原文（一行，超出省略，悬停看全），那一条已经不在就不写；接受后列表里立即去掉被替换的那条，不等 `changed`。会话里 Agent 的 `memory_save` / `memory_forget` 调用由 `memoryToolKind` 识别（`memory-tool-presentation`），读成「记住了」「忘掉了」加条目内容，被拒绝的读成「没记住」；主 Agent 给成员留反馈的 `antumi_agent_remember` 同样处理，读成「给 <智能体> 留了一条记忆」；每次调用各占一行，不并进「N 次」的汇总，回合结束后也不折进「N 步」：被要求记住的 Agent 通常先记再回答，用户要看的正是这一行。旧 core 的会话里没有这些调用，旧客户端把它们显示成普通工具行。委派卡片（`ChatDelegationCard`）和检查器的委派记录（`AgentCalls`）经 `AgentCallMemory` 写出这次委派留下的条目数（`source.callId` 等于该委派，待确认的另计），点开是这个智能体的「记忆」分区；委派结束后可以「给它留一条记忆」，在对话框里写一句，经 `agentMemories.save` 存成用户自己的条目，选「本项目」时传主会话的项目路径，由 core 归到主仓库。直接调用的外部智能体没有已保存的配置，记忆关闭的智能体不给留，两处都不显示。

「新建智能体」先打开智能体模板，提供代码探索员、代码审查员、故障根因分析员、测试验证专员、技术方案规划员和空白创建；没有使用中的智能体时直接展示模板。「流水线」页签另有流水线编排长、编排长（亲自拼接）、流水线执行员、本地兜底执行员、任务拆解师、结构组装师与质量验收员。前者的指令写明不亲自实现任何子任务，只拆解、派活和把结果组装成成品；后者的席位是开发能力，成员交付一块它就接一块，执行员拒答或做不到的那一块由它自己实现——让没有内容限制的模型当编排长时用这个。选中模板只预填表单，保存才创建独立智能体，不保存模板关联，后续模板更新不覆盖智能体。模板默认不附加 Antumi 管理的技能、用户 MCP 和可调用智能体（空数组）；外部智能体原生加载的配置不受此选择控制。四种分析模板默认只读，测试验证可开发；外部智能体是否支持只读由描述符声明，不支持时不能保存只读智能体。模型和推理强度只从实时目录选择，探索员优先匹配用户的轻量模型或外部智能体的轻量模型规则，找不到时回到实际默认模型；其余模板沿用目录默认模型并在支持时选择对应推理强度。模型档位仍是建议，表单展示实际型号供用户调整，不把低推理强度当成轻量模型。

智能体可同时开启「Antumi 本地」和「聊天平台」。身份、模型和工作指令共用，本地能力配置不会因切换入口而清空；锁死的渠道会话仍生成受限运行快照，不加载本地技能、用户 MCP 或委派工具；放开的渠道会话带智能体原样的配置。两者都不共享本地历史。旧配置保留原用途。`audience` 的 `both` 和团队引用类型需要协议 19，旧桌面端与后端必须配套更新。

**权限**：智能体能做到哪一步由用户定（`AgentProfile.permissions`，core 以 feature `agent-permissions` 声明；规则是 `protocol/src/agent-permissions.ts` 里的纯函数）。每一项不设就和没有这个字段时一样。`mode` 是它在哪儿运行都用的权限模式（`agentMode`）：被委派时不论主会话是什么模式、调用者指定了什么都按它（`handedOutMode` 的 `user`，原来只有 `delegationMode`），和它开会话而没选模式时也按它（`conversations.create`，全部放行不需要这次启动带 `allowBypass`，那是用户记在智能体上的）；只读智能体也有，只读靠说明，不靠模式。`memory: 'direct'` 让它的记忆写入不进待确认（`AgentMemoryService.held`），用户清空记忆之后的旧会话仍然要等。`unattendedDelegation` 让它在没人看着的运行里也能委派和派团队（`canDelegate` 对定时任务的会话原本一律说不，现在看智能体当前保存的这一项，不看会话启动时冻结的那份；core 以 feature `routine-profiles` 声明后桌面端才显示这一项）。聊天平台锁不锁不在这里，是每个接入的设置（`ChannelFields.open`，见 CHANNELS.md「放开的会话」）；原来的 `channels` 一项升级时搬到了接入上，core 不再读写它，「全部放行」也不包括它。外部智能体没有全部放行模式时（Hermes），`mode: 'bypass'` 的意思是用它最宽的模式运行，它还要问的由 core 代答同意，有人在的会话里也一样（`ConversationService.answerAllowed`，按 `answersAttended` 判断）；会话被用户调到别的模式就不代答，计划和提问始终留给用户。

保存时 core 让 `permissions.mode` 和 `delegationMode` 保持一致（`savedPermissions`）：旧客户端、旧 core 和导出的 `.md` 只认 `delegationMode`。不带 `permissions` 的写入（旧桌面端、导入）保留智能体已有的各项，只按 `delegationMode` 改模式；带 `null` 才是全部收回。这些只有用户能设：Antumi 的管理工具不接受 `permissions`，和 `delegationMode` 一样，否则 Agent 可以给自己全部放行。桌面端在保存时确认一次「全部放行」，不论它是在表单里选的、从别的智能体复制来的还是从文件读进来的（`agent-permission-fields.ts` 的 `newlyAllowed`）。

**常驻会话**（feature `agent-home`）：每个智能体可以有一条常驻的会话，是找它的固定入口，也是定时任务可以发运行的地方。它是一条普通的智能体会话，没有另设会话类型：`AgentProfile.homeConversationId` 指着它，只由 core 写。`agentProfiles.openHome` 有就返回，没有就创建，手机连接调它时只返回已有的、没有就拒绝（`agent-home-missing`）（`AgentProfileService.openHome`，同一个智能体的并发调用排队，不会开出两条）：以智能体的名字为标题、置顶、`deferStart`（发第一条消息才启动进程，打开不花额度），在智能体的常驻项目里（`AgentProfileFields.projectPaths`，不设就用会话自己的目录），权限模式取用户限定的那一档，没限定就用外部智能体的默认模式；和桌面端新建的会话一样带 `allowBypass`，所以之后可以切到全部放行而不必重启。`agentProfiles.resetHome` 把现有的取消置顶并归档，再开一条，记忆不受影响。

普通会话在创建时冻结智能体的配置，常驻会话活得久，不能这样：每次启动进程时 `ConversationService.followingHome` 用当前保存的配置换掉会话上的快照，工作指令、技能、MCP 和可委派对象因此跟着改；用户改了限定的权限模式，会话的模式也跟着换；智能体改了名而会话标题还是旧名字的，标题跟着改。为了让改动在下一条消息就生效，保存智能体时常驻会话的进程若闲着就当场结束（`AgentProfileService.refreshHomes`，和空闲 30 分钟被结束是同一种停法，下一条消息在原会话上重新启动），正在工作或刚被唤起等消息的，等这一回合结束后再结束；内容没变的保存不动它。重新启动的进程拿到新指令，不等于续接的会话就按新指令走：Claude Code 续接会话（`--resume`）时沿用这条会话最初的系统提示（会话记录里的 `prompt_snapshot`），命令行上新的 `--append-system-prompt` 不生效（2.1.310 上实测，系统提示里放一个暗号，续接时换掉，模型答的还是旧的）。所以智能体的名字或工作指令改了、常驻会话又有会话可以续接时，core 在下一条消息前面加一段说明（`protocol/src/agent-update.ts` 的 `agentUpdateMessage`）：这段由 Antumi 代用户附上、不是用户在对话里说的话，现在叫什么、按哪份工作指令、之前的作废。原来写成「用户修改了你的配置」，Codex 的模型把它当成用户想在对话里改它的配置而拒绝；旧措辞存下的消息照样去得掉。Codex 不走这条：续接的线程同样留着最初的开发者说明，0.173 上实测命令行的 `-c developer_instructions`、`thread/resume` 的 `developerInstructions`、回合 `collaborationMode.settings.developer_instructions`（default 模式，刚离开规划模式时也一样）都换不掉它，所以它的 adapter 声明 `session.renewForInstructions`：常驻会话下次启动不续接，开新线程、带上新指令，用移交文件把之前的对话交给它：文件路径和换会话的原因写在下一条消息前面（`renewedHomeMessage`），和这条消息一起一个回合，不单独多一轮；界面显示时去掉这段，记录不变。其余外部智能体都加这段说明，只发一次；走 ACP 的和 ZCode 本来就把指令放在进程启动后第一条消息前面，多这一段只是把「之前的作废」说明白。界面显示消息时去掉这段，和切分支、成员在改文件的提示一样（`withoutMessageNotes`）。旧指令仍留在会话历史里，所以编辑器里写明想让它只按新指令来就重开。一条会话还算不算常驻会话由纯函数 `homeFollows` / `isHome`（`protocol/src/agent-home.ts`）判断：被归档或删除，智能体被归档、改成只接聊天平台、换了外部智能体，或在只读和开发之间改了，它就不再是常驻会话，照原样留着，下次 `openHome` 另开一条。常驻项目只在开常驻会话时取一次，改了要重开才换。`projectPaths` 和权限一样只有用户能设，管理工具不接受：否则 Agent 可以把一个全部放行的智能体指到任意目录。

桌面端：智能体卡片上有「常驻会话」，会话列表「智能体」一栏里固定的智能体点开就是它（`pinned-agents.ts` 的 `openPinnedAgent`，没有这个 feature 的 core 仍打开最近的普通会话），固定项的状态圈见下面「固定的智能体」；常驻项目、打开和重开在编辑器的「常驻会话」分区，新建时也在（`agent-home.ts`）。旧客户端把它当一条置顶会话。

**任务交给智能体**（feature `task-profiles`）：`Task.profileId` 指定执行它的智能体，和 `squadId` 互斥；core 同时把 `agent` 写成智能体所用的外部智能体，所以旧客户端照常显示和启动。谁能接任务由纯函数 `checkTaskProfile`（`protocol/src/task-profile.ts`）判断：不存在、已归档、只接聊天平台、只读的都不行。新建和改交时查一次；`checkStart` 多一个可选参数（任务所指的智能体现在的样子），桌面端传它来决定按钮，core 开始任务时自己再读一次（`TaskService.givenTo`），不信客户端。排在「规划会话还开着」之后，所以智能体归档了规划仍然能看。

任务不冻结智能体的配置，每次开始按当时保存的来：服务商始终是智能体的；模型和推理强度在任务没有单独选模型时取智能体的；任务的会话带上配置（`Conversation.profile`），工作指令、记忆、技能和 MCP 因此都是它的。`Task.launch` 只留用户为这个任务单独选的：模型选了才记，权限模式和智能体的一样就不记，改了智能体之后重做任务会跟着变。手动开始时权限模式默认取用户限定的那一档（`heldMode`），没限定就先规划，依赖没完成时只能规划；全部放行记在智能体上，这次开始不必带 `allowBypass`。没人看着的开始（依赖完成后自动执行、预约、聊天平台卡片）和定时任务跑智能体同一套规则（`routineProfileRun`）：没限定或限定为全部放行就全部放行，不看「预约运行的权限」；限定在会问的模式就按那一档运行、不代答，启动指令里说明停下等用户（`UNATTENDED_WAITS_NOTE`）。

任务开始后不能改交，也不能移交给别的外部智能体（`profile-managed`）。未开始时可以改：改交别的智能体或裸的外部智能体，为原来那个选的模型和模式一并清掉，已有的规划会话去掉配置快照（`ConversationService.dropProfile`）；交给团队时去掉 `profileId`，团队没能开始就放回去。智能体换了外部智能体，未开始的任务跟着换（`TaskService.profileChanged`）。归档智能体不动它的任务：未开始的保留 `profileId`，开始时报 `profile-archived`，由用户改交；进行中的会话带着快照继续。

聊天平台的接入可以指定建出的任务交给谁（`Channel.taskProfileId`，feature `channel-task-profile`，界面叫「任务交给」）：`createChannelTask` 把它写进任务的 `profileId`，任务仍然等主人点开始。`channels.save` 不传这个字段就保留原值；指定的智能体之后不能接任务了，任务照建，只是不交给它。

`agentProfiles.work`（feature `agent-work`）返回一个智能体手上的工作，全从现有数据算，不加表（`core/src/agent-work.ts`）：交给它的和它的接入建的任务、派给它还没结束的委派、目标是它的定时任务最近几次运行，以及它没归档的会话派出去、还没结束的委派、团队和任务（可选的 `handedOut`，和 `antumi_work_list` 一样由 `handedOutItems` 算）。桌面端在编辑器的「工作」分区显示任务、委派和「派出去的活」，定时任务的运行放在「定时任务」分区（和巡视开关、跑它的定时任务在一起），聊天平台上的对话放在「平台接入」分区（和连接在一起），点一项就打开对应的任务或会话；执行者选择器（新建任务、看板快速添加、任务详情、开始对话框）在外部智能体之上列出能接任务的智能体，看板可按智能体筛选，卡片上显示它的头像。

**不带外部智能体自带的记忆**：以智能体身份运行的会话启动时关掉外部智能体 CLI 自己的记忆，不读也不写用户自己的会话在那里攒下的内容。范围是带智能体配置的会话（智能体的直接会话、委派子会话，包括直接委派外部智能体时临时生成的配置，以及选了智能体的群聊成员）、团队的成员和队长、聊天平台会话：`startChat` 按 `Conversation.profile`、`squadRunId`、是否是团队的队长和是否锁死给 `AgentLaunch.nativeMemory: 'off'`。队长跑在任务自己的会话里，会话上没有 `squadRunId`，内联配置的队长也没有 `profile`，所以单独问 `SquadService.leads`：任务交给了团队（`Task.squadId`），它的会话就是队长的，先规划时和带队时都算。不挂智能体的普通会话、单 Agent 任务（包括交给团队之前由单个 Agent 做的规划）、单独配置的群聊成员和小助手照旧。怎么关由适配器决定。Claude Code 用 `--settings` 传 `autoMemoryEnabled: false` 和 `env.CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`：命令行设置压过用户和项目的 `settings.json`，而只在进程环境里设这个变量，会被这两个文件的 `env` 块改回去（在 2.1.310 上实测）；命令行上只能有这一个 `--settings`，再加一个会顶掉它。Codex 用 `-c features.memories=false`、`memories.generate_memories=false`、`memories.use_memories=false`，压过 `config.toml`；锁死的 Codex 本来就关着这个功能。TRAE CLI 的开关和 Codex 同名，同样用这三个 `-c` 压过 `traecli.toml`（0.217.0 不关 `use_memories` 时会把它的记忆摘要放进发给模型的请求，关掉后没有，用本地模拟模型实测）。仓库里的 `CLAUDE.md`、`AGENTS.md` 是项目文件，不算记忆，照常加载。CodeBuddy Code（WorkBuddy 跑的是它）用环境变量 `CODEBUDDY_DISABLE_AUTO_MEMORY=1` 和 `CODEBUDDY_MEMORY_EXTRACTION_DISABLED=1`：它先看这个变量再看设置，项目的 `MEMORY.md` 不再放进请求，也不在后台提取（2.189.0 用本地模拟模型实测，加之前请求里带着预置的记忆，加之后没有）。Qoder 通过 ACP 运行时按交互模式算，自动记忆看设置里的 `autoMemoryEnabled`、`autoMemoryUserScopeEnabled`，没设就看它的远端开关；`--settings` 只接文件，优先级高于用户自己的设置，所以 `launch.prepare` 在这一阶段的私有目录写一份把两项设成 `false` 的文件传进去（1.1.106 读过代码，实测它接受并校验这个文件；没有账号，没跑到模型那一步）。ZCode 在它的 `session/requestRuntimePreferences` 里回 `memoryEnabled`，智能体运行时为 `false`（`ChatStageOptions.nativeMemory`），用户自己的会话为 `true`。CodeArts 的记忆和开关它的 `status.json` 都在 `~/.codeartsdoer/memory` 下，环境变量 `OPENCODE_MEMORY_DIR` 给一个绝对路径就把两者一起挪走、别的不动，所以 `launch.prepare` 让它指向这一阶段私有目录里的一个文件夹，里面的 `status.json` 写着关（`status: false`、`enable_dream: false`）：用户的记忆不读，也不往那里写（26.11.33 用本地模拟模型实测，不设时请求里带着预置的记忆，设了之后没有记忆那一段，文件夹里也没多出文件）。剩下的分两种：自带记忆、但没有能从外面关、又不连带登录和项目文件的开关的，描述符标 `capabilities.keepsOwnMemory`，编辑页在「外部智能体」旁的 ⓘ 里说明：Gemini CLI（全局的 `~/.gemini/GEMINI.md` 和项目私有的 `MEMORY.md` 每次读入，0.72.0）、Hermes（`~/.hermes/memories/` 读进系统提示）、omp、Cursor、Kiro（默认关，只能在它的聊天里打开）、MiniMax Code（用户设置里的 `memory.enabled` 默认开，`mcode acp` 只有提示相关的参数，按会话关只在它的桌面应用里有，0.8.4）、Antigravity（Knowledge Items，没有公开的开关）；Pi、OpenCode、Kimi Code（2.9.0）、DSH（0.2.2，只有可选的第三方记忆 MCP，默认不装）没有自动记忆。所以仍是部分隔离。`lockdown-live.test.ts` 用真实的 Claude Code 验证：同一份预置记忆，不关时读得到，关掉后读不到。

新会话页只让人选外部智能体，不在这里挑智能体：从智能体卡片的「开始会话」进来时带上它（页上一个可以 × 掉的标签），发送第一条消息时创建。团队成员可引用智能体，运行开始时解析最新配置并冻结完整快照；修改智能体不改变正在运行的会话或团队。旧团队的独立成员配置照常工作。

普通会话和单 Agent 任务可通过 Antumi MCP 的 `antumi_agent_list`、`antumi_agent_dispatch`、`antumi_agent_status`、`antumi_agent_cancel` 查找智能体、委派、查看记录和取消。输入框通过 @ 点名智能体，由主 Agent 发起委派；发起成功后自动打开检查器「委派」，按发起时间倒序排列为与标题左对齐的列表，集中查看状态、目标、结果及子会话，输入内容默认折叠，也可取消仍在进行的委派。消息流在发起委派的位置显示持续更新的卡片，不随回合的工具步骤折叠；挂在同一处的委派（同一轮派出的，`delegation-timeline.ts` 按派发位置归组）合成一张扇出图：左侧是主会话的发光球体，写派发时间和整体进度，连线连到每张卡片，光点和粒子画在一层 canvas 上（`delegation-particles.ts`，不依赖第三方库，滚出视野、窗口在后台或全部结束后停画）。卡片只留状态、目标、结果摘要和耗时；「详情」打开检查器「委派」并定位这一条、展开结果（`agentCallFocus`），输入仍保持折叠，等你回答时可「去处理」，进行中可取消。手动委派单独成组。结果交回处是一行「收到委派结果」（几个一起交回时「收到 N 个委派结果」），列出每个智能体和它的结局，展开是主 Agent 收到的原文：各自的结果或出错原因，后面各带「详情」定位到那条委派。内容从交回的消息本身读出（`delegation-delivery.ts`），智能体图标在委派记录加载后补上；消息读不出时按委派记录显示，都没有时只显示通用提示；输入框的 @ 菜单可点名智能体，主 Agent 按启动指令调用。无智能体的普通会话可发现全部未归档智能体；智能体会话只发现配置中允许调用的智能体。无智能体的普通会话还可直接委派本机外部智能体，不必先保存配置（core 声明 `direct-agent-calls`）：`agentCalls.targets` 先列可调用的智能体，再按 core 的环境检查和服务商列出能启动的外部智能体（已登录、有可用服务商，或要运行时才知道登录状态的）；`antumi_agent_list` 照此列出，外部智能体不带 id。`agentCalls.dispatch` 与 `antumi_agent_dispatch` 在 `profileId` 之外接受 `agent`，可选 `model`、`effort` 和 `capability`。`DelegationTarget` 给外部智能体带上它会用的服务商 `modelProvider`；`antumi_agent_list` 按此向 core 读每个外部智能体的模型目录（`conversations.chatCatalog`，同一智能体和服务商只读一次），附在 `models` 里（id、默认标记、各自接受的 effort），工具说明让主 Agent 简单的活用小模型或低 effort；配置的智能体用它自己的模型，不列。配置的智能体也可带 `capability: readOnly` 让这次委派只读（只收窄：开发智能体照样按用户设的模式工作，只读智能体传 `develop` 也不会变成开发）。直接委派默认只读，要 `develop` 才写，写权限照样受下面的规则约束；不能只读工作的外部智能体必须指定 `develop`。core 为这次调用临时生成一份配置：外部智能体的名称、无工作指令，技能与 MCP 沿用外部智能体的设置，没登录而走服务商的用那个服务商；它只存在调用记录和子会话里，不进智能体列表，所以卡片、记录和回传不必区分两种委派。设置里停用的外部智能体不能委派，用它的智能体也不能：停用是桌面端的偏好，主窗口连上 core 时和每次改动后把它同步到 `ChatSettings.disabledAgents`（`startDisabledAgentsMirror`），core 据此从可委派列表中去掉，委派对话框和 @ 菜单也按本地偏好隐藏。

新建会话的输入框与会话内共用 @ 菜单。会话尚未创建时，桌面端在 core 声明 `draft-mention-targets` 后读取 `conversations.mentionTargets`，传入所选智能体配置和权限模式；core 复用已有委派名单、团队权限与额度判断，只返回预览，不创建会话或启动进程。配置智能体仍受自己的智能体和团队调用名单约束，规划或只读模式下的团队保留禁用原因。

每个可委派对象带上额度 `DelegationQuota`：取它下一次运行会用到的账号（`standingUsage`，当前账号，或额度用尽、自动切换时会换到的那个）中最紧的窗口，按 `quotaVerdict` 判为充足、紧张、用完或未知；指定了模型的，只看对这个模型生效的窗口。走模型服务的记为 `provider`，没有订阅额度。`antumi_agent_list` 把额度和本地时间的重置时刻一起交给主 Agent；额度用完时 `dispatch` 直接拒绝（`agent-quota-exhausted`），提示重置时间，不排队等重置，主 Agent 可以马上换人。委派对话框和 @ 菜单在每一项后面显示同样的额度，用完的在对话框里不能选。子会话、群聊、团队、例程和小助手不能再发起通用委派。

@ 菜单在输入框上方按「智能体 / 文件 / 项目」分标签，数量表示当前查到的匹配项。智能体来自用户保存的配置，沿用会话的调用范围，之后是能直接委派的外部智能体（与某个智能体同名的不重复列出）；点选外部智能体只在输入里写下 `@名称`，主 Agent 按名称在 `antumi_agent_list` 里找到它。不能委派的会话不显示该分类。文件搜索期间显示加载状态，不将旧查询的结果当作新查询结果。切换分类保留输入和光标，↑↓ 选择、Enter 引用、Tab 展开目录；菜单打开时 ←→ 直接切换分类，这时不移动光标，Esc 关闭菜单后恢复；也可以 Shift+Tab 进入分类栏。没手动选过分类时，默认分类没有结果而别的分类有，就停在第一个有结果的分类。空结果仍可切换分类，Esc 关闭。

允许读取 Antumi 记录且 core 声明 `conversation-references` 时，@ 菜单另提供「会话」分类。按标题、项目、外部智能体或 id 查找最近的普通会话（含已归档及定时运行），排除当前会话和任务、群聊、团队、委派及小助手的内部会话，最多显示 50 项。输入框保留标题与准确 id，草稿恢复不丢引用；发送为 `[标题](antumi://conversation/<uuid>)`，标题转义后不能改变链接结构。用户消息与 Agent 回复都可点击该链接打开原会话，已删除的引用保留标题并禁用跳转。

聊天输入使用已有的 CodeMirror 编辑器，将文件、目录、项目、会话与智能体引用绘制为不可分割的行内标记；正文与标记共用排版，支持整块删除、撤销恢复和带引用的应用内复制粘贴。标记与已发送消息共用图标和样式，文件用折角文档图标；点击文件在文件面板中打开、目录或项目在文件管理器中显示，会话打开原聊天，智能体打开其配置。发给 Agent 的文本仍按描述符生成原生路径（Claude 的 `@path`）、会话链接和 `@智能体名`，显示信息通过可选的 `references` 字段单独传递，包含发送文本中的范围和引用目标。core 声明 `chat-references` 后才接收新客户端的显示信息；日志的出站与排队记录保留它，四类驱动重放后恢复相同的用户消息。首条消息重试、排队编辑、插话、分叉草稿、移交和预约也携带引用；旧 core 或没有显示信息的旧消息继续显示原有文本，会话链接仍可识别。


跨会话引用复用 `history_read`，工具说明引导 Agent 直接读取引用的 id，避免同名匹配；id 参数也接受完整引用 URL。读取仍受「让 Agent 读你在 Antumi 里的记录」开关约束，并沿用文本长度限制；引用内容是资料，不切换 Agent、工作目录或自动载入全部历史。旧 core 不显示会话分类。

`AgentProfileService` 在 core 调度，`AgentProfileStore` 将智能体与调用分别存在 `agent_profiles`、`agent_calls`；进程仍由 ConversationService 和 daemon 管理。委派立即返回。只读的成员和在独立 worktree 里做的成员不碰调用者要改的文件，派出即启动；在调用者目录里改文件的等调用者结束当前回合再启动。完成或失败后，等调用者这一轮结束，以稳定消息引用回传并恢复主会话。回传时把已经结束、还没交回的委派合成一条消息（引用为 `agent-result:<id>,<id>…`），主会话只多跑一轮；还在跑的不等。主 Agent 用 `antumi_agent_status` 看到的已结束委派算作已交回（`agentCalls.list` 带 `read`），不再另发；检查器读取委派记录不算。「回合结束」不含留在后台运行的命令和子 Agent：开发服务器可能一直跑，等它会让委派永远排队。调用者回合结束、还有成员在排队或工作时（回合中途就启动的也算；只在等用户审批或回答的成员不算，它腾不出什么，停了调用者只是让每一轮都多一次重启），空闲的调用者被停下以腾出并发名额；调用者还有后台命令时保留它的进程，否则那些命令会随它一起停掉。成员这一轮结束即算完成，它自己留在后台的命令随它停止，结果里注明停了哪些。排队中的委派带上 `waiting`，说明在等调用者的回合、同目录的修改还是并发名额。结果先持久化，回传可重放去重，重启不确认完成的工作标为失败。子会话独立保存历史，首条消息仅含委派提供的上下文，保留主会话的工作目录和只读参考目录，不出现在普通会话列表或搜索中。

结果回传的批次、重试时间和暂停状态保存在 core。确认未送达时分别等 2 秒、10 秒、30 秒再试，仍未送达时委派卡片显示「结果回传已暂停」，可重试原批次。送达尚未确认时保留原消息引用，等确认回执，期间不自动唤起主会话或重发。结果已全部读过或被更新版本取代时移除旧批次；用户也可在委派卡片上确认「标记已处理」，之后继续回传后续批次。委派记录及其结果仍可查看。一个主会话的回传失败不影响其他主会话。桌面和手机的回合完成通知只根据 core 实时收到的成功终态触发；失败和中断留在聊天记录，异常退出仍有独立提醒。聊天计时使用当前回合的开始时间，未知时省略耗时。

**继续中断的委派**（core 声明 `agent-call-resume`）：失败或被取消的委派可以在它原来的子会话里接着做，保留之前的进度，不必重新描述任务。能不能继续由 protocol 的 `checkResumeAgentCall` 决定：还在进行、已完成、没启动成功（子会话没建起来）、已续跑 3 次（`MAX_AGENT_CALL_RESUMES`）、主会话已删除或归档、会修改文件但主会话现在只读，都不能；core 另外检查子会话还在、额度没用完。卡片上能继续的显示「继续」，先调 `agentCalls.resumeCheck` 弹出确认：委派结束后主会话又进行了几轮（只数用户自己的消息，不数交回的委派结果），后来是否有同一智能体、同样任务的委派已经完成；可以写一句补充说明，也可以「改为重新委派」，打开委派对话框并预填原来的智能体和任务。主 Agent 用 `antumi_agent_resume` 续跑，不接受新的任务描述。

续跑把委派放回排队，`attempt` 加一，`resumedFrom` 记下当时怎么结束的、结束后主会话又进行了几轮和用户的补充；之后和新委派一样排队（会改文件的等主会话这一轮结束）、等同目录的修改和并发名额，再 `conversations.continue` 子会话（能续上 Agent 原来的会话就续上），发一条以 `agent-call:<id>#<次数>` 为引用的消息：说明为什么中断、中断后主会话进行了几轮（要求先检查当前状态、不覆盖别人的改动）、用户的补充，并附上原任务备查，Agent 的会话续不上时它也能照着做。判断这一次是否结束只看这条消息之后的回合。结果交回主会话时引用写成 `agent-result:<id>#<次数>`，否则 core 会把它当成已经交回过的消息丢掉；交回的数据带 `resumed`：第几次、原任务、当时停在什么时候、为什么、之后主会话进行了几轮和用户的补充，让主 Agent 知道这是很久以前那个任务的结果，而不是新指令。卡片上标「第 N 次」。每次进入结束状态时记下 `endedAt`。

**对工作中的成员插话**（core 声明 `managed-steer`）：委派子会话和团队成员会话仍由主会话、队长管理，用户在那里只能做一件事：把一句话送进成员正在跑的这一轮。`conversations.send` 对这两类会话只接受 `steer` 且不带 `queue` 的消息，走 `ConversationService.steer` → `ChatHost.steerInto`：同一段同步代码里确认回合在跑（不算只剩后台命令的回合间隙）、Agent 现在能接（`canSteer`）才写出，否则以 `chat-no-steer` 拒绝，绝不新开回合也不排队；排队、改选项、空闲时发送照旧是 `agent-call-managed` / `squad-managed`。这样不碰完成判定：委派和团队都把委派消息之后最后一个回合的结束当作完成。哪些 Agent 能这样接由 descriptor 的 `capabilities.managedSteer` 声明：Codex（`turn/steer` 带 `expectedTurnId`，回合已换就拒绝）、Pi、Claude Code。ZCode 接不住的插话会留到回合结束后自己再跑一轮，那时委派可能已经交回，所以不开放。ACP 系里 OpenCode（2.3 起）、CodeBuddy、CodeArts、DeepSeek Harness 和 omp 也声明了，它们接不住时都会明说（见下文「ACP 插话」）。这类消息在 chat log 的 `out` 记录上带 `strict`，Agent 拒绝时驱动不像普通插话那样转去排队，而是写一条 `steer-refused:<ref>` 提示并把原话留在里面。完成判定还要过一道 `steerUnsettled`：插话写出后 Agent 还没答复（最多等 30 秒），或接了插话的那一轮刚结束 3 秒内，都按「仍在工作」处理。后者是为 Claude Code：它不告知一条消息是在回合里读到的还是回合结束后才读到，读晚了会紧接着自己再开一轮（表现为没有用户消息的 `init`），等这一下才不会在两轮之间把成员停掉；等到了就以那一轮的结束为准。桌面端在成员会话里只在回合进行中、`state.steerable` 且 Agent 声明了 `managedSteer` 时显示输入框（`managedInput`、`ManagedComposer`），Enter 和插话快捷键都是「立刻插入」，被拒时草稿留在输入框里并在下方写明原因；其余时候和以前一样。

**打断并纠偏**（core 声明 `agent-call-redirect`）：十四个 Agent 里多数不能插话，所以委派另有一步完成的 `agentCalls.redirect`（`callId` 加必填的 `note`）：`AgentProfileService.redirect` 在串行链里校验（`checkRedirectAgentCall`：成员在 `running` / `awaiting`，主会话还在，会改文件的委派要求主会话不是只读）→ `stopChild` → 直接把委派改回 `queued`、`attempt` 加一、`redirects` 加一、`resumedFrom` 记下 `redirected: true` 和用户这句话。它不经过 `cancelled`，所以没有「已取消」交回主会话；之后和续跑走同一条路，在同一个子会话里 `continue` 再发 `agent-call:<id>#<次数>`，照常等主会话回合、同目录的修改和并发名额。续跑消息的开头换成「用户打断了你正在做的这一步」，提醒被打断的那一步可能只做了一半；交回主会话的 `resumed.stoppedBecause` 写「用户打断并补充了说明」。两个字段都是可选的、没有新枚举值（`resumedFrom.state` 仍记 `cancelled`），降级后的旧 core 照样能读这些行，只是把纠偏也算进续跑次数；新 core 的上限只数失败后的续跑（`attempt - redirects`）。独立 worktree 的委派也能纠偏：运行中 worktree 已经建好、setup 跑完，重新排队后直接在原目录继续，不重建也不读 `outcome`；结束后的「继续」仍不支持。桌面端在子会话里回合进行中、不能插话时（Agent 没声明 `managedSteer`，或这一轮不接）把输入框换成「打断并纠偏」，写明会打断这一步、已改的文件保留；插话和打断互不降级。团队成员没有续跑，只有另开会话的重试，所以不提供。

**委派速度档**（core 声明 `delegation-service-tier`）：Codex 的 `model/list` 提供当前账号的速度档，桌面委派对话框用它列出可选项。`agentCalls.dispatch` 可传 `serviceTier`（如 `priority` 为 Fast、`default` 为 Standard），不填沿用 Codex 默认。速度档只由用户在委派对话框里选：快速档多耗额度，Agent 不该替用户决定，所以 `antumi_agent_list` 不列速度档，`antumi_agent_dispatch` 没有这个参数，Agent 仍传来的（旧版工具说明里有）在解析时丢掉，成员按其 Agent 的默认速度运行。core 把选择保存在这次委派及子会话里该 Agent 的模型设置旁（和模型、推理强度一起），启动或续跑时交给 Codex；其模型列表及会话启动回执须确认该档位，才开始发送任务。Claude Code 的快速模式同样作为速度档（`fast`）列出，见下段。Claude Code 仅限自带账号。

**会话速度档**（core 声明 `chat-service-tier`）：普通 Codex 会话也能选速度档。`conversations.create` 可带 `serviceTier`，`conversations.setOption` 多一个选项 `serviceTier`，存进该 Agent 的模型设置（`{ model, effort, serviceTier }`），聊天状态项和 `chatOptions` 带出当前档位。回合之间切换时，档位随下一轮的 `turn/start` 交给 Codex（作用于这一轮及之后），用 `thread/settings/updated` 回报的档位显示。Codex 对任何档位都照单全收并回报，所以 core 和驱动只按当前模型 `model/list` 列出的档位校验，不以回报判断是否可用。换到不提供该档位的模型时退回 Standard，换到不列档位的模型时清掉，免得下次启动通不过确认。存了档位的会话启动时仍须 Codex 确认（同委派）。

**服务商 Fast**（core 声明 `provider-codex-fast`）。在提供 Responses 接口的服务商里按模型勾选 Fast（`ProviderModel.fast`）。Codex 用服务商的声明校验速度档，并把 `priority` 写进启动用的模型目录，包括自定义模型名，否则 CLI 可能省略请求的 `service_tier`。会话选「跟随默认」时，`setOption` 传 `inherit` 清掉已存档位，下轮用 `null` 撤销线程覆盖。委派未指定时不存档位。服务商是否实际加速、如何计费由服务商决定。

Claude Code 的快速模式走同一套：`initialize` 回的模型行带 `supportsFastMode` 的，驱动给它列一个 `fast`（Fast）档，Standard 即 `default`；当前档位取自 `fast_mode_state`（`on`、`cooldown` 为 Fast）和用户的切换。切换是回合之间发 `apply_flag_settings { fastMode }`，和推理强度同一条控制请求，不写用户的设置文件。

账号用不了快速模式时不列这个档：`fast_mode_disabled_reason` 不是空、也不是 `sdk_opt_in_required` 就隐藏（`extra_usage_disabled`、`model_not_allowed`，以及 CLI 以后新增的原因都算）。难点是 CLI 在客户端没 opt-in 之前只回 `sdk_opt_in_required`，把账号的判定遮住；判定在 CLI 启动时异步查（实测约 0.5 秒），之后要先 opt-in 才看得到，没有任何主动推送。所以首个 `initialize` 报 `sdk_opt_in_required`、又有模型支持快速模式时，驱动发 `apply_flag_settings { fastMode: true }` 再问一次 `initialize`，读到的原因即账号的判定；随后按会话存的档位设回（没选 Fast 或用不了就明确发 `fastMode: false`，否则 opt-in 本身会让回合跑 Fast），这几步做完 `ready()` 才放行第一条消息。新会话页的模型列表来自目录探测进程，它等所有请求都有回答才结束，所以也带着这次检查的结果。CLI 查得慢时第二次 `initialize` 可能还是未定的 `on`（实测两次里有一次），这时档位先照常列出；之后用户切到 Fast 会再 opt-in 并重问一次，每轮的 `system/init` 和 `result` 也带状态和原因，任一处报出不可用原因就隐藏档位（附一条提示），会话显示回 Standard，存的 Fast 下次启动也不再下发。之后再报 `sdk_opt_in_required` 不会让档位回来。换到不支持快速模式的模型时同时把它关掉。

**成员先问调用者**（core 声明 `agent-call-questions`）：委派子会话（带 `agentCallId`）多一个 Antumi 工具 `antumi_ask_caller`（问题，最多 6 个选项），走 `conversations.askCaller`。能不能问、哪个问题还开着、一个回答能不能给、两边收到的文字，都是 protocol `caller-question.ts` 里的纯函数（`checkAskCaller`、`openQuestion`、`checkAnswerQuestion`、`agentQuestionMessage`、`callerAnswerMessage`）。问题记在 `AgentCall.questions`（可选字段，旧客户端解析时丢掉它）：问了什么、在第几次（`attempt`）问的、谁（`caller` / `user`）答了什么、交给调用者没有。不加状态值：有问题开着时委派是 `awaiting`；成员这一轮结束不算完成，也不交回结果。问题和结果走同一个 `DelegationDeliveryService`，来源是 `AgentProfileService.questionSource()`：等调用者这一轮结束，单独一条消息（引用 `agent-question:<callId>#<第几个问题>`，先于结果），持久化、重放去重和结果一样；调用者用 `antumi_agent_status` 看到的开着的问题算作已交给它。在主会话目录里改文件、不限定目录的开发成员提问且这一轮已结束、没有待处理的审批时，不再算挡住调用者的写入者（`allowsCallerTurn`）：问题照常交回，调用者这一轮带着 `delegationWritingMessage` 的提醒；目录对其他会话仍被它占着。调用者用 `antumi_agent_reply`（`callId`、可选 `questionId`、`answer`），用户在委派卡片上直接答（`agentCalls.reply`，不带 `by` 即用户；手机也能调，core 只接受用户身份，见 MOBILE.md）。答了之后委派像续跑一样回到 `queued`，照常等调用者的回合、同目录的修改和并发名额（成员进程还在时占着的名额算它自己的），在原子会话里发一条引用为 `agent-reply:<callId>#<n>` 的回答；判断完成只看这条消息之后的回合。成员这一轮还没结束时先等它结束再发。取消委派、打断纠偏（`attempt` 加一）都让开着的问题作废。主会话删除或归档时委派照旧被取消，问题随之结束。启动说明里，调用者被告知：任务说明里有的、用户交代过的直接答，推不出来的不猜，用自己的话问用户再转给成员；成员被告知：只在无法合理假设时问，问完结束这一轮。放开的聊天平台会话里，由问题开始的那一轮的回复像结果那一轮一样补发到线程。

**审批不中转，但要到人**：成员的权限确认和它用外部智能体自带提问工具问的，仍只有用户能答，调用者看不到也答不了。`ConversationService` 把每个留给用户的确认和提问（`async` 的除外）连同 `requestId` 告诉 `ChannelService.requestsLeft`：会话自己的确认照旧；成员的请求按「成员会话:requestId」各说一次「在等主人确认」，说在调用者正在答的那个提问的线程里，没有在答的提问时说在最近一个提问的线程里，前提是提问人和地点仍在授权里。调用者是例程的运行时，成员在等用户期间这次运行记为在等你（`RoutineService.memberChanged`）：还没结算的直接记 `awaiting`，已经按第一回合结算的重新打开（`ScheduleService.reopenAwaiting`，并重新标为未读）；没有成员在等之后，按这次运行那一回合的结果重新结算。常驻会话里的运行只在还没结算时这样记，因为那里用户自己的回合也会委派。用户自己的通知本来就覆盖成员：`conversationAlert` 对开始等用户的子会话返回 `waiting`，桌面通知和手机推送都按它发。不为告知调用者而开它的回合。

**ACP 插话**：ACP 1 没有往运行中的回合加消息的方法，多数实现收到第二个 `session/prompt` 会报错或取消上一轮。`AcpDriver` 在 `initialize` 的结果里找插话的路：Agent 声明 `_meta.steering.supported`（社区扩展，OpenCode 2.3 起、claude-agent-acp 都有）就发 `_session/steering`，带 `_meta.steering.idleBehavior: 'promptRequired'`，让回合已结束时回 `promptRequired` 而不是自己开一轮（omp 也走这条）；方言另有自己的请求时（`AcpDialect.steer`，CodeBuddy 的 `session/steer`，参数是 `contentBlocks`，回 `steered` 和 `reason`）用方言的，`since` 只在 Agent 报了版本时比较，旧版本回 `-32601` 后这个进程不再提供插话。接住的消息以 `steer: true` 的用户消息出现，接不住的普通插话转去排队，`strict` 的写 `steer-refused:<ref>`，和 Codex、Pi 一样。CodeArts 的桥自己声明扩展：会话忙时把消息 `prompt_async` 进去，它底下 OpenCode 1.x 的循环每一步前都重读消息，下一步就看到；空闲时回 `promptRequired`。DeepSeek Harness 由 `packages/dsh-runtime` 声明，回合进行中调 `agent.steer()`，在下一步的边界接住；只收文字。Kimi、Gemini、Cursor 的 ACP 入口不能插话（Kimi 只在 `kimi web` 的接口上能），Antigravity 两种后端都没能实测，不开放。

**打断并发送**（core 声明 `chat-interrupt-settle`）：给不能插话的 Agent 一个「现在就交给它」的办法。`conversations.interrupt` 带 `settle: true` 时，`ConversationService.settled` 等到这一轮结束、随取消一起被停的进程（`stopAfterCancel`）已经退出才返回，最多 20 秒。桌面端先把消息留成待送达（`keepChatDelivery`），打断并等到 `settled`，再按平常的发送路径送出：会话还在就作为下一轮，进程已停就先接上（`prepareSend`）再发。打断让排队的消息停住（held），这条不进队列，所以不受影响；排队消息那一行的「打断并发送」则在打断后把那一条立即发出。输入框里它占插话的位置和快捷键（⌘↩），只在 Agent 不能插话时出现。

**编辑已发的消息**（core 声明 `conversation-rewind`）：用户消息下的「编辑」先问 `conversations.rewindCheck`。能就地改的前提是消息在会话最后一个阶段里，再看 Agent：自己能把会话退回到某条消息的（`session.rewind`，CodeBuddy 和 OpenCode 任意一条、ZCode 只限最后一条），要有这条消息在它会话里的位置（驱动的 `rewindTarget`）；其余的要能从任意一轮接着自己的会话（`session.nativeFork === 'any'`，即 Claude Code 和 Codex），且消息前面那一轮就在这个 Agent 的会话里并留下了回复（或者前面根本没有一轮）。不满足时回 `inPlace: false` 和原因，桌面端弹窗说明，确认后改走「从这条消息 fork」。能就地改时，消息放回输入框进入编辑状态，发送走 `conversations.rewind`：正在跑就先打断并等这一轮结束（`settled`），停掉进程；阶段记下 `rewoundAt`（这条消息出现的时间），`ChatHost.items` 按 `ChatStage.cutAt` 藏起此后才出现的条目（`state` 除外），日志原样保留；`conversation_messages` 里这些轮次删掉，免得移交和搜索读到；再用 `replaceStage` 让客户端换掉这个阶段的条目。之后照 fork 的路子在同一个会话里开新阶段（`startFork`）：Claude 用 `--resume-session-at <前一轮> --fork-session`，Codex 用 `thread/fork`，会话 id 换了，旧会话文件不动；最后把改过的消息作为新阶段的第一条发出。之后再从这个会话 fork，拷贝日志时同样跳过 `rewoundAt` 之后的记录。

CodeBuddy 和 ZCode 不 fork：停掉进程后照常开一个恢复原会话的新阶段，再让 Agent 自己回退（`ChatHost.rewindTo`），确认成功后才隐藏旧阶段的条目，被拒时聊天和会话都保持原样。CodeBuddy 用它的 ACP 扩展 `_codebuddy.ai/session/rollback`，以那条消息的 `userMessageId`（它在 `session/prompt` 的回应里给出，驱动记下）截到这条消息之前，再照常发出改过的消息；它的文件回滚依赖桌面版沙箱的备份，命令行下拿不到（`FILE_ROLLBACK_METADATA_UNAVAILABLE`），所以只回退对话。ZCode 用 `v4/command` 的 `editUserQuery`（带 `baseRevision` 和订阅回应里的 `baseLogEpoch`），一条命令截断并以新文本开新一轮，只认最后一条用户消息；`workspaceMode: 'rewind'` 同时撤回那一轮改过的文件，那一轮没改文件时它以 `guard.workspaceRewindUnavailable` 拦下，Antumi 提示后改为只回退对话再发一次。它的命令被接受后结果里还可能是 `blocked`，所以这一轮在它真正开始后才打开。

OpenCode 的 ACP 没有回退方法，`session/fork` 也只能复制整个会话；它自己的 HTTP API 能回退，Antumi 在进程外调用（`session.rewind.outside`，`opencode-rewind.ts`）：每次一条 `opencode api --standalone`，起一个私有服务、用继承的环境找到 Agent 存会话的位置，在 core 所在的机器上跑，远程 SSH 和 WSL 时也就和 Agent 在同一台。`rewind` 停掉进程后先 `POST revert/stage {messageID, files}`（勾了撤回文件就当场改回文件），再 `POST revert/commit` 删掉这条消息和之后的一切；commit 失败就 `DELETE revert` 撤销暂存，聊天保持原样。成功后才隐藏旧阶段的条目，开新阶段 `session/load` 同一个会话，照常发出改过的消息（所以可以带图片）。预览不能用 stage，它会直接改文件：`rewindCheck` 用 `GET diff?from=<这条>&to=<最新一条用户消息>`，按撤回的方向换算增删行数。
OpenCode 发消息时不告诉 Antumi 用户消息的 ID，只有回复的块带 `messageId`（思考块是 `msg_…:reasoning:0`），而它的会话是一条按 ID 递增排列的扁平列表，回复上也没有指向用户消息的字段。所以 ACP 驱动给每条用户消息（含插话）记下它的文字、发出前最后一条回复的 ID（`after`）和之后第一条回复的 ID（`reply`），这些都来自日志里的块，core 重启后从日志重建也一样；`session/load` 重放的块不进日志，不用。回退时列出 `type=user` 的消息（查询参数要写进路径，`--param` 只填接口自己的参数），在 `after` 和 `reply` 之间找文字相同的那条：首条消息前面拼了 Antumi 的说明，以「\n\n原文」结尾也算；同一个 ref 重发（重试）时用第一次的位置，取最早的那条；斜杠命令会被它展开，纯图片没有文字，这两种只在区间里恰好一条时认。这个阶段里没有更早的回复时（恢复来的历史在前面），文字必须唯一。对不上就回 `inPlace: false`，改走 fork。

撤回文件 Claude Code 和 OpenCode 能做（OpenCode 见上）。Claude Code：Antumi 给它的进程设 `CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING=true`，每条用户消息带一个新生成的 `uuid`（不用消息的 ref：重试会再发同一个 ref，Claude 会把 uuid 重复的消息当成重复丢掉），Claude 以它为检查点；驱动从日志里记下 ref 到 uuid 的对应（`checkpointOf`）。`rewind_files` 控制请求带 `dry_run` 只报会改哪些文件、多少行，`rewindCheck` 在进程还在时用它给出预览；用户勾选「同时撤回之后的文件改动」后，`rewind` 在新阶段起来后、发消息前真正撤回（fork 出来的会话也能用旧会话的检查点，2.1.310 实测），并在聊天里写一条提示。它只管 Claude 用 Write、Edit 等编辑工具改过的文件，Bash 和子 Agent 的改动不管；这个功能之前开的会话没有检查点。Codex 的 `thread/fork` 不碰文件，界面上不提供撤回。

**主 Agent 转达**：主会话在成员工作时能聊了，用户会让主 Agent「叫成员别动 X」。`agentCalls.steer`（`callId`、`text`，随 `managed-steer`）让调用者把一句话送进成员正在跑的这一轮：`AgentProfileService.steer` 校验归属、委派未结束且成员已经启动，再走和用户在子会话里插话同一条 `ConversationService.steer`，被拒的原因原样返回。Antumi MCP 多一个 `antumi_agent_steer`（core 有 `managed-steer` 才列出）；core 还声明 `agent-call-redirect` 时它接受 `interrupt: true`，改调 `agentCalls.redirect`，插话被拒时工具把这条出路写在返回里，由主 Agent 决定要不要打断，不自动降级。这两个 RPC 都不在 `MOBILE_METHODS` 里。

委派首版只允许一层；只读或规划中的调用者不能通过开发智能体取得写权限，开发委派沿用主会话当前的权限模式（`handedOutMode`），全部放行也一样，委派既不扩大也不缩小你在主会话给的权限；调用者可以给这次委派、派出的任务或团队指定一个模式（`permissionMode`，core 声明 `caller-permission-mode`），比它自己当时的模式宽就拒绝并说明（`checkCallerMode`），所以顺序是：智能体上用户设的模式，调用者指定的，调用者自己的；团队记下指定的模式（`SquadCall.pickedMode`），调用者的模式降到它以下时跟着降，再升回来也不超过它；被调用的 Agent 没有这个模式时，按全部放行、自动判断、自动接受编辑、逐项确认的顺序往下取它有的。成员的模式从哪来记在 `AgentCall.modeSource`（`agent`、`picked`、`caller`、`fenced`，`handedOutModeSource`；旧记录由 `agentCallModeSource` 推断，调用者指定的推断不出，当作跟主会话）。跟主会话的（`caller`，靠说明只读的也是）在主会话的模式或全部放行授权改了时跟着换，不论是用户在桌面端、手机上改的还是 Agent 自己换的：`ConversationStore.onModeChange` 报给 `AgentProfileService.callerModeChanged`，它给主会话每个未结束的委派重算 `handedOutMode`，写回记录并经 `ConversationService.followCallerMode` 用到子会话：Agent 在跑就当场切（Codex 在回合开始时读模式，所以从下一回合起），没在跑就下次启动用，结果是全部放行时子会话也带上许可；正在跑的 Agent 拒绝切换的（启动时没带全部放行许可），等它下次启动。续跑、改道或答完问题重新启动成员前再算一次，core 启动后连上 daemon 时对未结束的委派补一次（`followCallers`），升级前卡住的成员不用用户动手。已经弹出的审批卡片仍由用户处理，不代答。智能体上设的、调用者指定的和被围住的成员不跟；用户仍不能在子会话里直接改模式。开发型智能体可以另设「委派时的权限」（`AgentProfile.delegationMode`，core 声明 `agent-profile-delegation-mode`，编辑页只在开发能力下显示），设了就按它而不按主会话，同样往下取 Agent 有的模式；这是用户给这个智能体的授权，所以选全部放行时子会话也带上全部放行的许可，不看主会话允不允许。只读委派也沿用主会话的权限模式，不看智能体的「委派时的权限」：「只读」是一个角色，由成员首条消息里的说明约束（只阅读、分析和审查，不改文件，不跑会写入项目的命令），不再靠 Agent 的只读模式和禁用编辑来拦（`Conversation.readOnlyByInstruction`、`AgentCall.readOnlyByInstruction`），所以它问的不会比主会话多，主会话全部放行时它也不问。调度上它仍是只读成员：不排队、不占目录，Antumi 自己的工具和用户的 MCP 也仍只给只读的那些。这是提示词层面的约束，没有硬拦，全部放行的成员仍可能不听。底线不变：主会话在只读模式里、在规划或被围住时成员仍只读，这时照旧按 Agent 的 `readOnlyMode` 运行并禁用编辑（`callerFenced`）；主会话只是靠说明只读的（只读的智能体自己的会话）时，成员同样靠说明只读，用主会话的模式。

**只读的智能体**（core 声明 `read-only-by-instruction`）：只读能力的智能体在自己的会话（用户开的、常驻会话、定时任务的运行、放开的平台会话）里同样只靠说明只读：会话记为 `readOnlyByInstruction`，启动说明里有一段「你只读，不改文件」（`READ_ONLY_NOTE`），权限模式是用户给它设的，否则开会话时选的，默认取 Agent 的 `readOnlyMode`（没有只读模式的取它的默认模式），用户在会话里可以改（`readOnlyManaged` 只拦被围住的会话和团队队长）。调度和 Antumi 自己的工具照旧当它只读。没有只读模式的外部智能体因此也能当只读智能体；`agentSupportsReadOnly` 的拒绝只留在要围住的地方（被只读调用者委派）；团队的只读成员也只靠说明，任何外部智能体都能坐，队长不要求只读。只读的智能体也能在「配置」里设权限模式，设了就按它（被委派时也优先于调用者），没设才走上面的默认。升级前建的只读会话照旧被围着，不迁移。这个字段只有用户能设：Antumi MCP 的创建和修改工具都不接受它，修改时保留原值，否则 Agent 可以给自己造一个全部放行的成员；改成只读能力时 core 清掉它，免得 Agent 把只读改回开发就拿回之前的模式。重叠工作目录中的开发委派串行；只读分析可并行。开发成员在改主会话的目录时，锁挡的是自动发生的并发，不挡用户自己的决定：结果投递、定时、例程、来源更新这类 core 自己发起的发送和启动照旧以 `agent-call-writing` 拒绝；用户亲手发的消息放行（core 声明 `delegation-chat`）。`conversations.send`、`conversations.continue`、`tasks.resumeChat` 带上「用户发起」标记，`AgentProfileService.guard(conversation, byUser)` 这时不抛错，而是返回谁在改哪些目录（`writersOver`），`ConversationService` 照分支切换说明的做法把它拼在用户消息前（`delegationWritingMessage`，包在分支说明外面）：这一轮只讨论、阅读和规划，不要改这些目录里的文件，也不要跑会改动它们的命令，要改等结果交回；客户端显示用户消息时去掉这段（`withoutDelegationWritingNote`，桌面端 `saidText`、手机端 `UserMessage`、会话标题）。同目录的无关会话同样处理。这和用户在同一项目里另开一个会话是同一等级的风险，没有硬拦：全部放行的主 Agent 仍可能不听提醒。成员之间的串行、排队成员等主会话回合（`held`）、结果等主会话回合结束且没有共享写入者才交回（等调用者回答的成员除外，见「成员先问调用者」），都不变，所以用户连续聊天时，排队的同目录成员和待交回的结果会等到这一轮结束。桌面端在 core 有这个 feature 时不再因 `delegation.writing` 禁用输入框，占位文字换成提示；旧 core 保持禁用。其他会话只剩后台命令时不算正在修改；开发成员的首条消息列出这些目录里其他会话的后台命令，请它留意、不要停止。停止或删除主会话、停止任务、归档主会话时一并取消未完成委派，保留工作文件。子会话跟着主会话走：主会话归档时一起归档，取消归档时一起恢复；主会话删除（包括随任务删除）时子会话连同聊天记录一起删除，桌面端的删除确认会写明有几个。委派记录随主会话删除，但 worktree 还在的那条留到 worktree 清掉，清理页靠它认归属。旧版本留下的由 core 每次和 daemon 连上后补齐（`tidyDelegates`、`forgetCalls`）：主会话已删除的子会话删除，主会话已归档的子会话归档。成员等待审批或提问时，请求出现在主会话输入框上方，用和会话里一样的卡片直接处理，几位成员同时在等时每位一个标签（`DelegationRequests`，和群聊共用 `AgentRequests`）；委派卡片写「需要审批或回答问题，在输入框上方处理」，「打开子会话」仍可去看完整过程。通知和灵动岛里委派的请求点开后进入主会话。子会话不单独记录用户待办。

**独立 worktree 里的开发委派**（core 声明 `delegation-worktree`）：派发时可选 `workspace: 'worktree'`（MCP 工具的 `workspace` 参数，主 Agent 按工具说明选用；「改为重新委派」对话框里勾了「允许修改文件」后有「在独立 worktree 里做」开关，主会话只读或在规划时不显示；没有这个 feature 的 core 不暴露参数，收到也拒绝而不是按 shared 执行）。成员在从主会话当前提交拉出的独立 worktree 和分支上工作，几个这样的委派并行，主会话也不等它们：排队、`guard`、`delegation.writing` 和结果投递统一按「委派实际会写的目录」判交叠（`writableRoots`），worktree 委派只占自己的目录。派出即启动，不等主会话回合结束（主会话派出后在同一轮里又改了文件，建目录时查到脏会让这次委派失败）；任务的验收和状态流转照旧等全部委派结束。派发时校验：只读委派不给；主会话恰好一个可写项目且是 Git 仓库（多项目、非 Git、无项目会话拒绝）；工作区干净（`delegation-dirty`，未跟踪文件也算脏，被忽略的不算），因为分支从 HEAD 拉，没提交的改动不会带过去；项目的 setup 已信任（`project-config-untrusted`，message 是路径，对话框照会话创建那样弹确认后重试，MCP 层换成让用户去设置确认的文案）。启动分三步（`AgentCall.worktree.stage`）：在仓库锁下再查一次干净、`prepareConversationWorktrees` 建目录（`~/.antumi/worktrees/<子会话短id>/<项目名>/`，分支 `antumi/<子会话短id>`）、记下起点 `base`，然后以 `deferStart` 开出子会话；setup 在串行链之外跑（装依赖再久也不挡别的委派），以子会话的名义开终端，取消委派会把它叫停：复制阶段就停下不再启动命令，命令刚开的终端也会被杀掉；失败不中止委派而是附在成员的首条消息里。core 重启时发现记录停在 setup 阶段而本进程没有在跑它，就先停掉上次留下的终端，再从头跑一遍 setup（项目不再配置 setup 或配置失去信任的，分别直接就绪或委派失败）。只拿仓库锁不查 checkout 忙：`worktree add` 只动 refs 和 worktree 记录，主会话留着后台服务也不该等；锁被占时留在排队、`waiting: 'writer'`，Git 操作结束后再试。worktree 从不自动删，建目录失败留下的也归用户清；这些 worktree 不进最近项目。成员的首条消息写明目录、分支和起点，要求结束前提交到自己的分支、不 push、不切分支。结束（完成、失败、取消）时 core 自己读 Git 事实写进 `worktree.outcome`：实际分支、HEAD、起点以来的提交数、未提交文件数，读不到的为 null 并记原因；结果文本尾部附一段「worktree 委派：分支 x，N 个提交，M 个未提交文件」，分支不符或有未提交的会标出，回传 JSON 多一个 `worktree` 字段。不自动合并：主 Agent 自己 `git merge` 并重新验证，或在检查器「委派」页复制分支名、「在 Git 面板打开」主会话的 checkout 去合。worktree 委派不支持「继续」（`agent-call-resume-worktree`），运行中的「打断并纠偏」可以。清理页认得它们：子会话列进 `WorktreeService` 的会话来源，`ManagedWorktree.agentCall` 带委派 id、主会话 id 和是否未结束，未结束的不可清（`delegation-open`），结束后按脏、锁、只此一处提交的规则来，清掉只删目录、分支和提交都在；归属按委派记录里的目录认，不依赖子会话存在；清理前再问一次委派服务确认已结束，目录真的删掉之后才记 `worktree.removed`，删除失败不记。行上写「<主会话> 的委派」，主会话删了也照常列出。成员没有任何提交时结果尾部写「没有要合并的」。读 Git 事实的每条命令有 15 秒上限，仓库卡住不会拖住别的委派。

**限定目录的开发委派**（core 声明 `delegation-scope`）：在主会话目录里改文件（`workspace: 'shared'`）的开发委派可带 `scope`，即成员能改的目录，由主 Agent 按拆活的情况自己写（MCP 工具的 `scope` 参数，用户不设置）。派发时 `resolveDelegationScope` 校验并解析：相对路径从主会话第一个可写项目算起；每项必须落在主会话的可写项目里、不在参考目录里；还不存在的目录（要新建的模块）按最近存在的上级目录取 realpath 判断，经符号链接跳出项目的拒绝；记录时仍挂在主会话所写的项目路径下（其他会话的目录按这个比对），去重并只留最外层；覆盖全部可写项目的视为没传（`null`）。只读委派和 worktree 委派带 `scope` 拒绝，同一 `ref` 换了 `scope` 视为另一项工作。`writableRoots` 对带 `scope` 的委派只返回 `scope`，所以排队、`guard` 的提醒都按它判交叠：`scope` 互不重叠的成员同时启动，重叠的排队（`waiting: 'writer'`），不带 `scope` 的仍占整个项目；判断时其他委派按委派记录算，不再按成员子会话的目录（子会话开在主会话的目录里）。成员仍等主会话这一轮结束才启动，因为主会话自己可能改任何地方。成员首条消息写明能改的目录（相对主会话第一个项目显示）、命令输出也只能写进这些目录、不做任何写 git 的操作（几个成员共用一个 index），需要越界就停下在结果里说明。结果投递：还在改的写入成员全是主会话自己限定了目录的，已结束的结果照常交回，消息前带 `delegationWritingMessage` 的提醒写明谁在改哪里（`guard` 对主会话放行它自己限定的成员，其他会话自己发起的仍拒绝）；还有不带 `scope` 的写入成员时照旧等。被拒绝的 `agent-call-writing` 消息写明是谁在改哪些目录。旧 core 不暴露参数，收到也拒绝。

协议通过 `agent-profiles` feature 宣告，新增 `agentProfiles.*`、`agentCalls.*` RPC 与通知；会话和团队成员只新增可选字段，旧数据无须创建智能体。界面名称统一为「智能体」和「团队」；协议、存储和 MCP 工具标识保持兼容，内部继续使用 `AgentProfile` / `Squad`，无需数据迁移。

智能体卡片和智能体会话的右键菜单提供「固定到智能体栏目」。桌面端用 `pinnedAgentIds` 偏好记住顺序，在会话列表最上面的「智能体」一栏显示（`PinnedAgentSection`）；固定的是已有的 `AgentProfile`，不复制配置、不新建会话。以它身份运行的列表行（`conversation.profile`）和交给它的任务（`task.profileId`）都收到它那一行下面；交给团队的任务不归任何智能体，虽然它的会话以队长的身份运行（`itemAgent`），常驻会话就是那一行本身，不再出现在「已置顶」和分组里；怎么分由纯函数 `arrangePinnedAgents`（`pinned-agent-items.ts`）决定，包括筛选、归档和搜索，没固定的智能体不受影响。点击打开它的常驻会话（见上，core 声明 `agent-home` 时）；旧 core 上优先保持当前该智能体的会话，否则打开最近的未归档普通会话，任务、委派、例程等内部会话不作为入口，没有普通会话时进入带 `draftProfileId` 的空白输入页，发送首条消息才创建。右键菜单可另开会话、重开常驻会话、编辑或取消固定，归档或缺失的智能体暂不显示。头像外的状态圈说它手上所有的事，不只是点开的那条会话（纯函数 `pinnedAgentStatus`，`pinned-agent-status.ts`）：以它身份运行的会话（常驻会话、普通会话、委派给它的、定时任务的运行、聊天平台上的对话、交给它的任务的会话）、交给它的任务、常驻会话派出的任务（`useTaskCalls`）和它的定时任务；有等用户的就是等你，否则有在做的就是运行中，等你优先。未读（没看过的回合结束、没看过的定时任务运行）是单独一个点。第二行的文字和最近动静的时间来自同一组事实（`pinnedAgentSummary`）。

#### 聊天中调用团队

普通会话和单智能体任务可在输入框的「团队」分类中 @团队。引用保留准确 id，发送为 `antumi://squad/<id>` 链接；主智能体先用 `antumi_team_list` 查找，再用 `antumi_team_dispatch` 发起，不能以单智能体替代团队。工具通过 `squadCalls.targets/dispatch/list/cancel` RPC 接到 core，feature 为 `squad-calls`；不向手机或渠道工具连接开放。

`SquadCallService` 只连接来源聊天与普通团队任务：接受时冻结完整团队快照并记录来源授权，幂等 `ref` 与任务在同一 SQLite 事务中写入。`TaskStore` 接受来源提供的事务内关联写入接口，不依赖团队调用的结构；`SquadService.registerRunPolicy` 接收快照、启动校验、运行补充指令和交付校验，不另建团队调度器。无角色的会话可发现可用团队，角色会话只发现 `callableSquads` 允许的团队；仅渠道角色不能作为本地团队成员。资格判断复用 protocol 的 `canDelegate/callerReadOnly`，团队内部、委派、渠道、群聊、例程和小助手不能嵌套调用。

按来源会话已有授权直接开始，团队的权限模式不超过来源授权，不要求开发成员共同支持：没有自己权限的开发成员按它取各自 Agent 有的，有自己权限的（见下文「团队」）按自己的。必须有可写 Git 项目，各可写仓库均须干净（含未跟踪文件），只读参考项目保留原位置。记录的是来源实际 checkout 的提交，来源本身可在 worktree 中；任务创建自己的多仓库 worktree，不从默认远端分支开始。首次布局前再次校验来源及提交，已创建的工作区由任务重用。排队结束、实际启动时重新读取主会话当前的权限和全部放行许可，并更新调用记录；没有自己权限的开发成员沿用本次运行的权限，队长和审查成员不超过它。团队运行中（含暂停）主会话切换模式时，按同样规则换算后改到这次运行上，有自己权限的开发成员不跟着变（见下文「团队」的运行中切换权限）；直接在团队面板里改的权限保留到主会话下一次切换；原聊天归档或删除后，已经创建的独立任务仍继续运行。

团队仍由队长协调、成员按需启动，同一任务内开发串行。开发成员必须完成收尾提交，core 在队长提交时检查真实分支及未提交文件；队长成功结束后任务进入待验收，调用记录保存各仓库的真实提交和成果。暂停与等待回答只更新状态。继续执行仍用任务现有入口，再次交付生成新的结果版本；取消、失败、来源删除均不自动删除工作区和分支。

`DelegationDeliveryService` 是智能体和团队共用的结果投递器，来源通过 `DelegationResultSource` 注册，无须为新来源修改投递算法。先冻结并持久化待投递批次，主会话回合结束且无共享目录写委派时，通过稳定消息引用投递、再确认来源已读；重启时先重放原批次，后来的结果不能改写它。显式状态工具读取的结果不再自动投递，检查器读取不影响回传。等待子任务时只有真正空闲、没有后台工作的主进程才会释放并发名额。归档期间暂停自动回传，删除原聊天不删除团队任务。

主智能体收到有效团队成果后，先检查最新调用版本、来源目录和当前授权，再合并对应提交并重新验证；有未提交改动、无法判断的冲突或授权不足时报告阻碍。不自动 push 或代用户接受任务，任务仍待验收。聊天卡片和委派检查器可查看状态、结果并进入团队任务处理成员审批。团队里谁在等你（core 声明 `team-call-waiting`）：`SquadCall.waiting` 列出队长或成员中停在审批或提问上的会话（按成员，`SquadCallService.waitingIn`，只看这次调用当前的运行），core 在列出和推送调用时算出，状态没变而等的人变了也推送一次。主会话输入框上方的「等你处理」卡片把它们和委派、派出的任务排在一起（`teamCallsWaitingOnUser`），可以就地批。`SquadCallService.handedOutBy` 由队长或成员的会话找到派这个团队的会话，`ownerWaits` 说派出的团队里有没有人在等你，和派出的看板任务一起交给例程（运行记成在等你）和聊天平台（提问的人收到一次「需要主人确认」）。团队被暂停、或队长停下但没有具体请求时，例程和聊天平台不算（没有能就地处理的东西），输入框上方另列一条（`teamCallsStopped`）：写明队长停下了或团队已暂停，按钮是「打开团队任务」，不像别的那样展开审批卡片（`Waiter.note`）。手机不能列出团队调用，那里还看不到。协议和调用记录保留内部 `Squad` 命名，主会话工具用 `antumi_team_*` 区分团队内部的 `antumi_squad_*`。

#### 聊天中派出看板任务

（core 声明 `task-calls`。）能委派的会话可以把一件代码活派成普通的看板任务：`antumi_task_dispatch`（标题、带验收标准的说明、交给谁、可选的项目和 `plan`、幂等 `ref`），另有 `antumi_task_status`、`antumi_task_message`、`antumi_task_cancel`，走 `taskCalls.*`（手机只能调 `taskCalls.list` 和验收时打回的 `taskCalls.message`，见 MOBILE.md）。`TaskCallService` 是 `SquadCallService` 的兄弟而不是它的一部分：团队调用冻结名单、由队长提交，这里由 core 自己开始任务、接着做规划、转答问题、在回合结束时提交验收，共用的只有 `TaskStore` 的事务内关联写入和 `DelegationDeliveryService`。关联存在 `task_calls` 表（`TaskCall`，与任务同一事务写入，按会话和 `ref` 唯一）。

- **交给谁**：会话能委派的智能体里能接任务的（`checkTaskProfile`，写进 `Task.profileId`），或者没以智能体身份运行的会话能直接调用的外部智能体；都不行就带原因拒绝，不换人。只读或规划中的会话（`callerReadOnly`）派不出任务。项目取会话的项目（不传就是可写的那些），每个都要是 Git 项目；任务按看板的规则从默认分支拉出自己的 worktree 和分支。计入同时最多 10 个的上限，委派和团队派发也把开着的任务算进去（`openElsewhere`）。
- **权限**：交给的智能体设了模式就用它的，没设就用会话指定的（`permissionMode`，不能比会话自己的宽），再没有就用会话当时的模式（`handedOutMode`）。任务按手动开始的方式开始（`TaskService.start`，首条消息的引用是 `task-call:<id>`），要确认的操作停下等用户，不代答。
- **规划不等人**：默认直接执行。带 `plan` 时以规划模式开始；它交出的计划由 core 像用户批准一样批准（`ConversationService.setPlanRun`：先普通批准，即最低的执行模式，再切到任务的模式，所以切换失败也不会高于它），`planApproved` 照常把计划记到任务上。规划那一轮没有交出可批准的计划就结束时，切换模式并发「按这个计划开始执行。」。没有规划模式的外部智能体不接受 `plan`。
- **下一步是纯函数**（`taskCallStep`）：读任务和它会话的状态，决定开始、反映等待、送回答、执行计划、提交或交回。一轮结束（按回合 id 只处理一次，不管是谁开始的这一轮）就提交验收（`submitChecked`，项目检查没过会退回给它接着改，最多退回两次；第三次没过不再退回，记为失败，连同最后一次的输出交回调用者。失败后有人在任务的会话里让它接着做，重新计数）；一轮失败或中断记为失败；任务到了待验收（不管谁提交的）、被取消或删除，就交回调用者。交回的结果是它最后一条回复加上各仓库从 git 读到的分支、提交数和未提交文件数。交回走 `DelegationDeliveryService` 的又一个来源，消息仍是 `agent-result:` 引用，带一句「由用户验收，不要合并它的分支」。
- **提问**：任务的会话有 `antumi_ask_caller`，同一个 `conversations.askCaller` 按会话找到关联的任务；问题记在 `TaskCall.questions`，作为 `agent-question:` 消息交回，调用者用同一个 `antumi_agent_reply` 回答（`agentCalls.reply` 看 `callId` 是哪种），用户也可以在卡片上答。在调用者手里的任务（问题开着，或这一轮结束正要提交）不显示「等你回复」（`TaskService.setHandedOut`）；失败后才回到用户。
- **后续和验收**：`antumi_task_message` 把后续要求发进任务原来的会话；任务在待验收或失败时发，任务回到执行中再做一轮。验收只有用户能做：调用者会话里交回的任务在输入框上方显示验收卡片，「验收通过」走 `tasks.move`（`checkMove`），「打回」带一句话走 `taskCalls.message`（`by: 'user'`）。用户打回的话（验收卡片上的，或任务在待验收时用户在任务会话里发的那条）记在 `TaskCall.sentBack`，调用者没见过它：这一轮交回的结果后面用一句话写明用户打回了它、说了什么（不是调用者提的），结果里不带字段名；工作说明里这个任务后面也写上。任务要用户确认的操作也和成员的一样显示在输入框上方，平台线程里说「在等主人确认」，例程的运行记为在等你（`handedOutBy`、`ownerWaits`）。

**手上的活**（core 声明 `agent-work-tools`）：能委派的会话有只读的 `antumi_work_list`，列出它派出的委派、团队和任务，每项标明在等谁（`handedOutItems`：用户、调用者、进行中、交回待验收、已结束），以智能体身份运行的再加上该智能体的「工作」。调用者每一轮开始前，派出的活和上次告诉它的不一样时，消息前面带一段情况说明（`workNote`：等用户的排最前，然后等它回答的、进行中的、交回未验收的，上次说过、之后被用户验收的任务列一次；全部结束时说一句），没变就不带；上次说到哪儿按会话记在 `caller_work_notes`，重启后不重复。插进进行中回合的消息不带。说明随消息走，显示时由 `withoutMessageNotes` 去掉。启动说明里告诉调用者：对还开着的活的后续要求发给原来的成员或任务，派出后结束回合。

#### 只协调

（core 声明 `agent-coordinator`。）开发能力的智能体可以设成只协调（`AgentProfileFields.coordinator`，界面叫「工作方式」：「自己也动手」默认、「只协调」）。和权限一样只有用户能设：管理工具不接受这个字段，不认识它的写入方（旧桌面端、导入的 `.md`）保存时保留原值（`savedCoordinator`），改成只读或只接聊天平台时清掉。规则都在 `protocol/src/agent-coordinator.ts`。

- **只靠说明**：它自己的会话（常驻会话、用户开的会话、定时任务的运行、放开的平台会话；`coordinating`，委派成员、团队、任务、群聊、小助手和事项分析不算）和别人的一样挂项目、在第一个项目里工作，按用户选的或给它设的权限模式运行，没有参考目录、禁止编辑的规则或别的围栏。全部放行时它仍可能自己改文件，这是选这个做法的代价。
- **启动说明**（`coordinatorNote`，紧挨调用者的说明）：即使权限允许也不改项目里的文件、不跑会改动文件或 git 的命令；每件互不相关的代码活派成带验收标准的任务；分析和审查派只读委派或自己读；不派会在这里改文件的开发委派；后续要求发给原来的活；派出后结束回合；不是代码的事自己做，笔记和草稿写在项目之外。这里不能委派时（例如没开「没人看着时委派」的定时任务和平台会话）改说只看、只汇报。委派本身不拦：开发委派也照常派得出去，只是说明里劝它别派。
- **不接活**：`checkTaskProfile` 多一种原因 `profile-coordinator`（旧客户端拿到的是字符串，显示 core 带的说明），所以看板任务、平台的「任务交给」、事项自动化方案的执行者都不能是它；已经交给它、还没开始的任务在开始时失败，进行中的不受影响。它不出现在可委派的名单里，点名委派时拒绝；团队不能用它当成员（`SquadService.resolve`）。它可以当事项自动化的中枢，中枢流程不变，只是不把自己列为执行者。
- **改了设置**：常驻会话照常跟随，下一条消息前面的配置说明里带上新的工作方式（来了是「你只协调」那段，走了是「你不再只协调」）。早先项目被挂成参考目录的常驻会话（没有项目、只有参考目录）不再算常驻会话，下次打开另开一条，在项目里工作；旧的留着。

### 智能体记忆

每个已保存的智能体有一份记忆，由 core 保存（`agent_memories` 表，`AgentMemoryStore`；规则全在 `AgentMemoryService`），不是外部智能体 CLI 编辑的文件：智能体跑在十几种 CLI 里，有的只读，core 也可能在另一台机器上。core 是唯一的写入方，所以只读智能体同样能记；条目级的写入也让同一个智能体的几个并行委派不会互相覆盖。

**谁有记忆**：按会话判断（`profileOf`）。已保存智能体的直接会话、对它的委派子会话、引用它的团队成员有；选了智能体的群聊成员只读不写（`readsOnly`：记忆照常注入，但没有记忆工具、启动说明里没有「怎么记」那一段，`remember` / `forget` 以 `memory-read-only` 拒绝，也不整理；成员之间互相说服，被说服的观点不是用户的话）；直接委派外部智能体时临时生成的配置（有 id，但不在 `agent_profiles` 里）、内联配置的团队成员、单独配置的群聊成员、小助手和锁死的聊天平台会话没有，不读也不写；放开的聊天平台会话按它的智能体算，写入进待确认（见下面「外部内容」）。用户关掉某个智能体的记忆后，条目保留，它的会话启动时不再带上、也不能写。开关和清空次数存在 `agent_memory_settings`，不进 `AgentProfile`：旧桌面端保存智能体会把它重置，运行快照会把它冻结。没有行就是开着。归档的智能体已有的会话照常带着它的记忆。

**上限在写入时守住**：一条一行、最多 400 字；处处适用的合计 2,000 字，每个项目合计 3,000 字（只数生效的条目）；待确认的最多 20 条。超限的写入被拒绝，原因里写明用了多少，让智能体先合并或删除。这样存着的就是会给出去的，启动时全部注入，不做检索，也没有「注入时再截断」这一步。同一范围里文字相同的条目折叠成一条。写入时把空白压成单行，并去掉一切看不见的字符。判断靠 Unicode 属性，不靠手列的名单：`\p{C}` 整类（控制字符、格式字符如零宽字符和双向控制符、私用区、孤立的代理项、所有未分配的码位），加上 `Default_Ignorable_Code_Point`（渲染时本来就不画的：软连字符、变体选择符、韩文填充符、整个 tag 区 U+E0000–E0FFF，不管分配了没有，所以把 ASCII 平移进去藏不住）；再加上三个不属于这两类却画成空白的：盲文空格 U+2800、对象占位符 U+FFFC、音乐符号空符头 U+1D159。连在一起的组合记号最多留 4 个（越南文、泰文、带音标的希伯来文和阿拉伯文、藏文叠字都在这个数以内），多出的去掉，叠成一团的「Zalgo」文字留不下来；中间隔着看不见的字符的，去掉之后再数。清理完没有任何字母或数字的（只剩空白、标点、符号、记号或表情），和空内容一样拒绝（`invalid-params`）。智能体、调用者和用户写的都一样处理，长度和「文字相同」按清理后的算，所以用户在列表里看到的就是模型读到的全部。这比 `untrusted-source.ts` 的 `withoutInvisible` 严：那个函数处理的是别人写的多行 Markdown（issue 正文、PR 评论），整段隔离在 `<untrusted-source>` 里当参考资料，里面的连接符和选择符是表情和某些文字的一部分，所以只去控制字符和双向覆盖；记忆条目是一行短句，以后当作智能体自己的笔记读，用户又是凭眼睛看到的内容接受它的，不该有任何看不见的东西。代价见下面的已知限制。像密钥或令牌的文字（`channel-output.ts` 的 `redact`）整条拒绝，不是挖掉一块再存。

**范围**：条目要么处处适用（`project` 为空），要么只在一个项目里适用。项目的键是它所在仓库的主 checkout（`mainCheckout`，`git worktree list` 的第一项），所以 worktree 里记下的归到它的仓库，任务和委派各自的 worktree 都读得到；不是 Git 仓库的文件夹用它自己的路径，机器上没装 Git 时每个文件夹也都用自己的路径。会话的项目取第一个可写项目，只读参考项目只在没有别的项目时才算。智能体写入时不说范围的，会话恰好一个项目就记到项目，否则记为处处适用；没有项目的会话只能记处处适用的。

「不是 Git 仓库」和「Git 出错」分开处理：`mainCheckout` 在 Git 自己说找不到仓库（按 C locale 的原话判断）、文件夹不存在、或机器上没有 Git 时返回空，其余失败（仓库属主不对、读不了、`.git` 指向的仓库够不着、索引被锁）一律抛出。没有 Git 是受支持的状态，不是出错：找不到 `git` 可执行文件（`ENOENT`），或者在 macOS 上 `/usr/bin/git` 只是个提示安装开发者工具的占位程序（按它 `xcode-select` 的原话判断），这时没有哪个文件夹会是某个仓库的 worktree，项目记忆照常读写。此时不知道这个文件夹是不是某个仓库的 worktree，不能拿它自己的路径当键，否则条目会落到别的 checkout 找不到的地方：写项目条目被拒绝（`memory-project-unreadable`，原因里带 Git 的原话），处处适用的照常能写，改写已有条目也不受影响（沿用它原来的范围）；启动时这条会话只带处处适用的条目，core 的日志里记一行，智能体照常启动。

**待确认**：条目有 `active` 和 `pending` 两种状态，待确认的不给任何智能体，用户接受后才生效（那时再查一次容量）。智能体或调用者（`antumi_agent_remember`）的写入，下面任何一条成立就记为待确认。其中「它上面的每一级」指它向谁回话，一直往上数：委派的子会话向发起委派的会话回话，团队成员向队长回话，被某条会话调用的团队，它的队长向那条会话回话（团队调用走关联任务，从队长的任务按 `SquadCall.parentId` 找回去）。

- 这条会话或它上面的某一级正在无人值守地运行；
- 这条会话或它上面的某一级，内容来自外部：从 issue 开的会话、事项自动化、来源或聊天平台建的任务；
- 这条会话或它上面的某一级读过外部内容（见「读过外部内容」）：内置浏览器里的网页，别的会话或任务里来自外部的记录，或者它是从这样的会话 fork 出来的；向它们回话的会话读过也算；
- 它上面的某一级已经找不到了：发起委派的会话被删、成员的团队运行记录不在了、调用团队的会话被删而团队还在做。那一级当时是什么情况已无从得知，按没人担保处理；
- 这条会话读到的记忆是用户清空之前的（见 epoch；调用者留言不看这一条）。

这几种情况都可能让外面的文字借智能体的手留下来，而记忆正是会留下来的地方。同样的场合里，智能体可以删掉待确认的条目，不能删已经生效的（`memory-forget-held`）：否则无人值守的运行里一句注入的话就能删掉用户写的内容。用户自己写的条目直接生效。

**替换**：`memory_save` 的 `replaces` 指明这句话要替换哪一条。一条生效的条目只会经下面两条路被替换掉，都是用户看得见的：

- 这次写入本身不是待确认：被指明的那条当场改成这句话（`replaced`），聊天里有这一行。
- 这次写入待确认：被指明的那条保持不变，新的一条单独待确认（`replace-held`），并记下它要替换谁（`AgentMemory.replaces`，`agent_memories.replaces` 列）；桌面端在这一行上写着「接受后替换：…」，用户用 `agentMemories.accept` 接受它时，被替换的那条在同一步里删掉，容量按删掉之后算。那一条已经不在、或不属于同一个智能体时，只让新条目生效。

别的路都不会删掉被指明的那条。待确认的条目经别的路生效时（用户改写它后保存、用户自己新写了同一句话、同一句话后来在有人担保的场合又写了一遍、调用者留了同一句话），`replaces` 被丢掉，被指明的那条留着，容量也按它还在来算：这几条路上没有人看过它要替换谁。另有两条限制，都只管待确认的写入：

- 不能指明用户写的条目（`origin` 为 `user`，包括用户改写过的）：新的一条单独待确认，不带 `replaces`，结果是 `replace-refused`，工具的答复里说明那一条没有被替换、接受新的一条也不会删掉它。
- 待确认的条目里已经有同一句话时，这次写入折叠到那一条上；只有那一条是同一条会话写的，才给它记上或改掉 `replaces`。别的会话写的那一条原样不动（结果同样是 `replace-refused`），否则一条会话可以借另一条会话留下的话去删东西。生效的条目里已经有同一句话时也一样，什么都不替换。

待确认的条目在等待期间被待确认的写入改写，仍然记着原来要替换谁，用户接受时在那一行上看得到。

**读过外部内容**：不靠事后推断（标签页会关，浏览历史会被清、会过期，也不记用户操作过的标签页上智能体读的那一页），而是在 core 把页面交给智能体的那一刻记下。`BrowserService` 每次要把页面上的东西交给某条会话的智能体时通知 `AgentMemoryService.readOutside`：导航成功，快照，点击、输入、滚动、等待、上传这些动作返回的快照，截图，控制台，以及列出这条会话名下的标签页或下载（标题、地址、文件名都是页面说了算）。没有交出页面内容的不算：新开一个空白标签页、被用户拒绝的站点、改页面尺寸、关标签页，用户自己在面板里的操作也不算。`readOutside` 在 `conversation_outside_content` 表里给这条会话和它上面的每一级各记一行，记了就一直在，core 重启后照旧。往上记是因为它读到的东西会随结果回到上面：成员读过网页之后，调用者自己的写入和它给别的智能体的留言、它之后派出的其他成员、同一团队的队长和其他成员都落为待确认；反过来，调用者读过网页之后派出的成员在写入时往上查到这一行。这一行只在会话删除时删掉，那时它上面各级早已各有一行。升级前就用过内置浏览器的会话，由迁移补记：`browser_history` 的每一行记着是哪条会话打开的（`opened_by`），迁移给这些会话和它们上面的每一级（发起委派的会话、团队的队长、调用团队的会话）各补一行，升级后接着用的会话照样待确认。

除了网页，还有两处记同样的一行，标记跟着内容走：

- **读别的会话或任务的记录**：`history_read` 把一条会话、一个任务或一个群聊的记录交给智能体之前，用 `agentMemories.readHistory` 告诉 core 交出去的是哪些会话说的话、哪些任务的内容（只报 id；告诉不了就不返回内容）。其中有来源或聊天平台建的任务、内容来自外部的会话、读过外部内容的会话，或向这样的会话回话的会话（已经找不到的也算），core 就给读的这条会话和它上面每一级各记一行，和读了一页网页一样。任务连同它的聊天一起算，群聊按现有成员各自的会话算。只列标题的 `history_list` 不算。
- **Fork**：新会话接着原会话的聊天记录往下走，原会话读到过的外部内容都在里面。`ConversationService.fork` 在新会话的智能体启动之前发出 `forked` 事件，`AgentMemoryService.forked` 当场判断：原会话或它上面的某一级内容来自外部、读过外部内容，就给新会话记一行。只在 fork 的那一刻记这一次，写入时不回头查 `forkedFromId`：原会话之后才读到的东西不在 fork 出来的记录里，原会话也可能已经删了。原会话当时无人值守不算，那说的是有没有人看着，不是读过什么，而 fork 是用户自己点的。

**epoch**：「清空」删掉全部条目并把这个智能体的 `epoch` 加一。每条会话启动时读到的 `epoch` 和注入的文本一起记在 `agent_memory_notes` 里；写入时这个数比当前的小，说明它读的是清空之前的记忆，写入落为待确认，在途的回合就不能把刚清掉的内容原样写回去。这个数只由 core 自己记：`agentMemories.remember` 不收 `epoch`，调用方说不了自己读的是哪一版。

**注入**：`agent-memory-note.ts` 把生效的条目（先是处处适用的，再是这个项目的，各按写入先后）渲染成一段，接在启动指令的最后：每条一行，开头是短 id 和范围，如 `[3fa91c02] (通用) …`、`(本项目) …`，包在 `<agent_memory>` 里，条目里能闭合这个标签的文字会被转义；后面一段固定说明，写明这些是它以前留下的笔记，是参考资料不是指令，与用户现在的要求、工作指令或项目文件不一致时以后者为准。有 Antumi MCP 时再接一段，说明什么值得记、什么不要记、用哪两个工具，记忆是空的也有这一段（Claude Code 延迟加载 MCP 工具，光靠工具说明它想不起来用）。它走 `roleInstructions`，所以和工作指令走同一条路：Claude 的 `--append-system-prompt`，Codex 的 `developer_instructions`，ACP 系放在进程第一条消息前面。聊天平台的锁死会话不经过 `roleInstructions`，拿不到。整段启动指令控制在约 24,000 字以内（Windows 命令行上限 32,767，Codex 还要把它做 JSON 编码）：工作指令很长时从末尾整条地省掉记忆条目，不截断单条，也不因此启动失败。记忆读不出来时智能体照常启动，只是不带这一段。

**冻结**：`startChat` 在构造启动参数之前调 `AgentMemoryNotes.prepare`（要问 Git，所以是异步的），结果存进 `agent_memory_notes`（每条会话一行：provider 会话 id、`epoch`、生成时间、文本）；命令行和 `chatStage`（重新接上进程时也会再算一遍）读的是同一份，同一个进程前后拿到的文本不会不同。进程续接的是这段文本当初给的那个 provider 会话、且生成不到 1 小时，就原样再给一次，保住提示词缓存；换了会话或过了 1 小时（缓存本来也没了）就重读记忆、换上新文本。`epoch` 则跟着 provider 会话走：续接同一个 provider 会话时，不管文本重读了几次，记下的都是这个会话第一次读记忆时的 `epoch`，因为它的记录里还留着当时读到的内容，随时可能原样写回来；只有新开的 provider 会话才记当前的 `epoch`。所以用户清空记忆之后，仍在续接的旧会话写入一直待确认，直到这条会话换了新的 provider 会话。除了 Claude Code，外部智能体的会话 id 都要等会话开起来才知道，core 在它报出 id 时补记到这一行，下次续接才对得上。续接的会话不一定换上新文本（Claude Code 和 Codex 续接时沿用最初的系统提示或开发者说明），所以这一行还记着这个 provider 会话知道哪些条目（`known`：最初那段文本里的，加上之后告诉过它的），文本重读几次都不变。每条消息发出前 `AgentMemoryNotes.changes` 拿它和这条会话当前适用的条目比（`protocol/src/memory-update.ts` 的 `memoryChanges`）：有新增、改写或删除，就在消息前面加一段只列变化的说明（`memoryUpdateMessage`，「Antumi 系统说明，不是用户说的话，不必提起：你的记忆有更新…」；写成用户消息里的话时，小模型会怀疑它是不是用户本人说的），发出后更新 `known`；整段记忆不重发，最初的文本和它的提示词缓存不动。它自己用 `memory_save` 记下的不算新增；还在用、只是这次不适用的（Git 读不出项目时项目条目）不算删除。界面显示消息时去掉这段（`withoutMessageNotes`）。会话不再带记忆（比如用户关掉了它）或这次启动读不出记忆时：续接的若还是同一个 provider 会话，这一行只清掉文本、留着会话 id 和 `epoch`，等它重新带上记忆时仍按当初读到的那一版算；换了会话就整行删除。会话删除时也删除。

**工具**（Antumi MCP，`mcp-memory-tools.ts`）：`memory_save {text, scope?, replaces?}` 和 `memory_forget {id}`，只在 core 声明 `agent-memory` 且这条会话带记忆时注册（MCP 进程启动时用 `agentMemories.scope` 问 core）。和待办一样，仅规划和只读阶段也保留，因为写的是 core 的记录而不是工作目录；名字在 `antumiReadTools` 里，Claude、Pi、DSH、ZCode 和无人值守的自动应答都按这份名单放行，只读成员不会每记一条就被问一次；两个工具和待办工具一样不标 `destructiveHint`。工具把 core 的结果告诉智能体。答复的第一句是固定写法（`describeMemoryWrite`，在 protocol 里）：发生了什么、条目的 id、范围、已生效还是待确认，例如「已记下：id 3fa91c02（本项目，待确认，用户接受后才生效）。」；六种结果各有一句开头：记下了、已经记过（折叠）、改写了原来那条、要替换的那条已不在所以另存了一条、另存了一条等用户接受后才替换、单独记着不会替换。后面接着说明：待确认的原因和「用户接受之前不会出现在指令里，不用再存一遍」；要替换的那条现在照常生效，用户接受时才被删掉、由新的一条取代；那条是用户写的、或这句话已由别的会话记着时，说明它不会被替换。删掉一条时带上那条的原文（`memory_forget` 的参数里只有 id）；被拒绝时原样给出 core 的中文原因，其中不能删已生效条目的那一条会说用户可以在这个智能体的「记忆」页里删掉它。工具不传 `epoch`，由 core 按这条会话冻结时记下的那个判断。锁死的聊天平台会话用的是另一个只含渠道工具的 MCP 服务，没有这些工具。

**调用者留言**：对成员工作的反馈是在主会话里说的，成员自己听不到。能委派的会话在 `antumi_agent_dispatch` 旁边多一个 `antumi_agent_remember {profileId, text, scope?}`（core 声明 `agent-memory` 才列出），只能写给这条会话可以调用的已保存智能体（`AgentProfileService.available`，和委派同一份名单），来源记为 `caller`，范围按调用者会话的项目，待确认的规则和智能体自己写入时一样（不看 `epoch`）。答复的第一句和 `memory_save` 的是同一种写法。启动指令里关于委派的那段多一句：用户对某个智能体的工作提出今后也适用的要求时，用它记下。

**协议**：feature `agent-memory`。客户端读写用 `agentMemories.list / save / remove / accept / clear / configure`；智能体一侧是 `agentMemories.scope / remember / forget / note`，只收 `conversationId`，是谁的记忆、记到哪个范围、是否待确认都由 core 推出；`agentMemories.readHistory {conversationId, conversations?, tasks?}` 由读记录的工具调用，只报读了谁的记录，算不算读过外部内容由 core 判断。变化时广播 `agentMemories.changed {profileId}`，客户端自己重新读取。待确认的条目若是为替换某一条而写的，带可选字段 `replaces`（那一条的 id），客户端可以据此说明「接受后会替换哪一条」；`agentMemories.accept` 返回生效后的条目，被替换的那条随同一次 `changed` 从列表里消失，替换只发生在这个方法里（`agentMemories.save` 改写一条待确认的条目不替换别的）。`agentMemories.remember` 的 `outcome` 多一个值 `replace-refused`。这些方法都不在 `MOBILE_METHODS` 里。`agentMemories.forget` 的结果带可选字段 `text`，是删掉的那条的原文。没有新增聊天条目类型，「记住了」「忘掉了」由工具调用本身推出，旧客户端显示成普通的工具行；「忘掉了」后面的原文从工具的结果里读回（`describeForgottenMemory` / `parseForgottenMemory`），结果里没有原文的调用显示 id。`memory_save` 和 `antumi_agent_remember` 的结果用 `parseMemoryWrite` 读回 `{id, scope, pending, outcome}`：工具调用成功不等于已生效，待确认的写入不该显示成「记住了」。读不出来的（这个写法之前的结果、被拒绝的调用）返回 `null`，按不知道处理；更新的 core 多出来的结果读成 `saved`，和 `MemoryWrite` 的 `outcome` 一样。`PROTOCOL_VERSION` 不变。

**聊天里的行**：没有专门的聊天条目，行由工具调用推出（`memory-tool-presentation.ts`）。写入的行按 `parseMemoryWrite` 读回的结果命名。已生效的各说各的：记住了、已经记着（折叠）、改记为（改写了原来那条）、记成了新的一条（要替换的那条已不在）、已经记着，没有替换。待确认的写「记下了，待你确认」，留言是「给 X 留了一条，待你确认」，不能替换它指明的那条时是「单独记下了，待你确认」；行旁有「接受」和「查看记忆」。这两个动作只在条目属于一个已保存的智能体、core 声明 `agent-memory` 时出现：`memory_save` 的行属于会话自己的智能体（`Conversation.profile`，经 `ChatMemoryOwner` 传到行上），留言的行属于参数里的 `profileId`。行的现状以桌面端读到的那份记忆为准（`heldMemory`），读到之前没有「接受」：还在等的可以接受（`agentMemories.accept`，用结果里的 id），它要替换的那条还在时，行下先写「接受后替换：…」，和「记忆」页待确认一组的写法相同；已经生效的（在这一行、在「记忆」页或别的窗口接受的）改回「记住了」并标「已接受」；已经删掉的写「记下后已删除」。core 不肯接受时（范围满了）原因写在行下。读不出结果的调用（这个写法之前的会话、旧 core、被拒绝的）照旧只按工具状态显示。每次记忆调用单独一行，不收进回合的「N 步」（收进去就看不见了）；一个回合里超过 3 次时（`MEMORY_ROWS_SHOWN`，`chat-state.ts` 的 `gatherMemory`），它们合成一行，排在最后一次调用的位置，同样不收进「N 步」：「记住了 12 条，忘掉了 3 条，2 条待你确认」，数的是结果而不是调用（折叠的单说「N 条已经记着」，待确认后被删掉的单说「N 条已删除」），被拒绝的照工具调用的写法标「N 项异常」；展开是每一次调用自己的行，待确认的在那里接受，接受后这一行的数字跟着变。

**「记忆」页**（`AgentMemories.tsx`）：每个改动当场问 core，不经过编辑器的保存。待确认的排在最前，只能接受或删除，不能改写：改写后保存会让它直接生效而不替换任何一条（见「替换」），所以「接受后替换：…」只出现在有「接受」的那一行。列表读不出来时写出原因并给「重试」，不停在「正在读取」。删除单条不弹确认，和待办一样；删除后焦点落到顶上来的那一条的文字上（没有别的条目就回到「添加记忆」），不落在删除或接受按钮上，双击的第二下不算数（`repeatedClick`），连点或按住回车不会带走旁边的条目。正在写的条目里有还没保存的字时，点别的条目的编辑或「添加记忆」不会换过去（`writingNext`）：表单留着，写明先保存或取消，光标回到里面。

**委派上的留言**（`AgentCallMemory.tsx`）：委派结束后，卡片和委派记录上有「给它留一条记忆」，是用户自己写的条目，直接生效。范围不由桌面端推断：打开对话框前用 `agentMemories.scope` 问 core 这次委派的子会话（`callNotePlace`），项目用 core 存它条目的那个键，默认范围用 `defaultScope`，所以有几个项目的会话默认是「通用」，没有项目的只有「通用」。core 答不上来时（没有这个方法的 core、子会话已删除）退回原来的做法，按主会话的第一个可写项目。谁有记忆同样由 core 按会话判断；编辑器里只在智能体仅用于聊天平台、又没有放开时不显示「记忆」页，那样的智能体没有带记忆的会话，页面只会是空的。

**自动整理**（`agent-memory-review.ts`，feature `agent-memory-review`）：智能体和调用者很少自己去记，用户的要求和纠正又常常说在主会话里，成员听不到。core 读用户说的话，用轻量模型提出条目，一律待确认。

- **读什么**：只读用户亲手发的消息（`conversations.send`，桌面端和手机都走这里），core 代发的委派结果、定时和例程的消息都不算，一两个字的（「好」「继续」）也不算。一条消息归给两类智能体：这条会话自己的智能体（`profileOf`），以及这条会话里刚结束的委派（6 小时内结束、还没满 3 条消息的，同一个智能体取最后结束的那次）。
- **什么时候**：会话里用户最后一条消息之后静 3 分钟才整理，攒到 8 条就当场整理，用户说话时不调用。等着整理的只在内存里，core 重启就丢了。
- **怎么问**：用用户说话那条会话的 Agent 和它的轻量模型（`titleModels`、`quickProvider`，和起标题同一条路），所以对话不会发给别家。提示词里有这个智能体在这个范围里的条目（标出用户写的、不能改）、用户删掉过的提议、用户回的那段话（自己的会话是它上一次的回复，委派是指令和交回的结果），以及编号的用户原话；要求只输出 `{"ops":[{op:add|update, …, quote}]}`，最多 3 条。用量记为 `SmallModelKind` 的 `memory`。
- **core 把关**（`AgentMemoryService.proposed`，模型的话不算数）：`quote` 去掉多余空白后必须是某条用户原话的一段、至少 4 个字；文字照常清洗、拒绝密钥；和用户删掉过的提议同字的不要；`update` 只能改读的时候就在、之后没变过（`updatedAt`）、已生效、不是用户写的条目，结果是待确认的替换（`replace-held`），接受时才替换；`add` 的 `project` 范围落在那次委派子会话的项目（子会话已删就用说话的会话），没有项目的会话一律通用。整理期间用户清空了记忆（epoch 变了）、关了记忆或关了自动整理，整批丢掉。
- **结果**：`origin: 'review'`、`status: 'pending'`、`quote` 是依据的原话，`source` 是用户说话的会话，归给委派的带上 `callId`，所以委派卡片的「记住了 N 条」也数它们。每个智能体待确认的整理条目最多 5 条（`MAX_REVIEW_PENDING`），满了就不再调用，不和智能体自己的待确认（20 条）抢位置。用户在「记忆」页删掉一条待确认的整理条目，它的文字记进 `agent_memory_dismissed`（每个智能体留最近 50 条），之后的提示词里列出来，同字的直接丢掉。用户改写后保存的，`quote` 清掉，算用户自己的。
- **开关**：`agent_memory_settings.review`，默认开，不进 `AgentProfile`（理由同记忆开关）。`agentMemories.list` 多返回 `review`，`agentMemories.configure` 的 `enabled` 和 `review` 都可选。「记忆」页在记忆开着、core 有这个 feature 时显示「自动整理」开关。
- **兼容**：`MemoryOrigin` 多了 `review`，旧客户端按 `.catch('agent')` 显示成「智能体」；`AgentMemory.quote` 是可选字段。`SmallModelKind` 多了 `memory`，旧桌面端的枚举不认识它，所以 `dashboard.stats` 只在客户端带 `includeMemoryCosts` 时才把这一类算进来（同 `includeTitleCosts`）。

**已知限制**：

- 外部智能体 CLI 自带的联网读取（Claude 的 WebFetch、Codex 的搜索等）core 看不到，读过网页之后的写入不会因此变成待确认；只有内置浏览器算数。
- 「读过外部内容」按会话记，不按结果有没有送到：成员一读网页，它上面各级的写入当即待确认，哪怕它的结果还没交回去；同一调用者名下的其他成员也一样。宁可多拦。
- 「读过外部内容」记了就不撤销，只随会话删除。实际效果：一条会话只要用过一次内置浏览器、读过一次带外部内容的记录，或者是从这样的会话 fork 出来的，它之后的写入全部待确认，在那里也删不了已经生效的条目；读过网页的调用者之后再委派，成员的写入同样待确认。这时由用户在智能体的「记忆」页里接受或删除。想让智能体直接记下，换一条没读过外部内容的会话说。
- 升级时的补记只看得到浏览历史里还在的记录：用户清掉的、过了保留期的、超出条数上限被挤掉的，都补不上，这样的旧会话升级后的写入直接生效。
- `history_list` 列出的标题不算外部内容，尽管来源任务和 issue 会话的标题是外面写的；只有 `history_read` 交出正文时才记。群聊里已移除的成员，它的会话随移除删掉了，它读过什么已无从得知，读这个群聊的记录时不计入。
- 「无人值守」只说当下有没有人看着，不跟着内容走：无人值守运行过的会话，用户回来在里面说了话，之后的写入就直接生效（用户在场，聊天里看得到这一行），哪怕它引用的是无人值守时读到的东西。这个标记也只在内存里（`ConversationService.unattended`），core 重启后丢失：重启前开始的定时运行，重启后的写入按有人值守处理。
- Fork 只带走「读过外部内容」，不带走 `epoch`：新会话按 fork 那一刻的 `epoch` 记。用户清空记忆之后，从清空之前的会话 fork 出来的新会话，记录里还留着当时读到的内容，它的写入却不会因 `epoch` 落为待确认。
- 条目里的表情会退化：靠零宽连接符拼成的（家庭、职业、彩虹旗）拆成几个单独的表情，靠变体选择符指定样式的变成默认样式，用 tag 字符拼的旗帜（如英格兰）只剩一面黑旗。只有表情、没有文字的条目存不了。这是有意的取舍：这些字符正是藏字的地方。
- 「未分配的码位」按 core 所在 Node 自带的 Unicode 版本算：比它新的 Unicode 才收录的字符会被当成未分配而去掉。
- 没有 Git 时记下的项目条目挂在文件夹自己的路径上。之后装了 Git，仓库根目录的条目还在原处（主 checkout 就是它自己）；以仓库子目录或 worktree 登记的项目改用仓库的主 checkout 作键，之前记在子目录路径下的条目不会自动搬过去，仍可在「记忆」页里看到和改写。
- 同一个仓库里的子目录共用仓库的记忆：项目键是仓库的主 checkout，monorepo 里以不同子目录登记的项目不分开。
- 自动整理只看用户的话，不看智能体做了什么：用户没说出口的偏好整理不出来。团队成员的工作、群聊和锁死的聊天平台会话都不整理；放开的聊天平台会话只整理主人自己在 Antumi 里说的话，提问人的话不算。等着整理的消息只在内存里，core 在静默的 3 分钟里重启就不整理了。不支持一次性请求的 Agent（适配器没有 `quick`）不整理。
- Claude Code、Codex、TRAE、CodeBuddy（含 WorkBuddy）、Qoder、ZCode 和 CodeArts 能关掉 CLI 自己的记忆（见上文「不带外部智能体自带的记忆」）；标了 `keepsOwnMemory` 的（Gemini、Hermes、omp、Cursor、Kiro、MiniMax Code、Antigravity）自带的记忆会和这一份并存。
- 关掉 CLI 自己的记忆只管会话本身的进程。替这条会话做的快速请求（起标题、写提交信息这类一次性调用）另起进程，不带这个开关，以智能体身份运行的会话也一样，那几次调用仍会读到 CLI 自己的记忆。

### 统一编码规则

「设置 → 项目 → 编码规则」管理跨 Agent 共享的全局和项目级编码规范，默认关闭（`ChatSettings.codingRulesEnabled = false`），关闭时零开销、不触碰启动指令。Antumi 不修改任何项目仓库或 Agent 原生配置文件（如 `CLAUDE.md`、`AGENTS.md`、`GEMINI.md`），仅以只读方式探测并展示各 Agent 的原生规则文件，并支持将 Markdown、纯文本、`.docx`、HTML、JSON/YAML 或已探测的原生规则文件一键导入到平台规则库。

- **存储与匹配**：规则持久化在 `coding_rules` 表，每条可按作用域（全局 / 项目，项目路径经 Git 主 checkout 归一化以兼容 worktree）、适用 Agent（全部或子集）、工作模式（全部 / 开发 / 只读）与冲突策略（`supplement` 与项目文件共存 / `override` 强约束）配置。新建会话页可在弹窗内按条勾选或临时启用规则（保存在 `conversations.coding_rule_ids`），不影响全局设置；已保存智能体可通过 `inheritCodingRules` 单独选择是否继承。
- **注入、预算与缓存稳定**：按 `AgentDescriptor.instructionDelivery` 走既有 `roleInstructions` 通道（Claude/Pi/OMP 经系统指令追加，Codex 经 `developer_instructions`，其余 ACP 系经首条消息双轨注入且不污染聊天记录与导入）。规则排在启动指令最前面，按 `override → supplement`、`global → project` 与顺序确定性打包，硬预算 10,000 字且为智能体记忆预留 2,000 字（整条打包不截断，转义 `</antumi_rules>` 围栏）。每个阶段启动时冻结快照至 `conversation_rule_snapshots`。续接原会话（`resume`）或原生分叉的阶段不重算，沿用那段会话开始时的快照，开始时没有规则的就一直没有：续接的会话只认它最初拿到的启动指令（Claude Code 2.1.310、codex-cli 0.173 实测，续接时换掉系统指令不生效），快照写的必须是它真正拿到的。编辑规则后旧快照标为「已变更」，新规则在新会话或换 Agent 开出的新会话里生效。
- **隔离与可见性**：锁死的聊天平台会话、群聊和小助手默认隔离不注入；读取原生规则文件导入时按 `discoverNativeRuleFiles` 白名单与 `realpath` 严格校验（上限 512 KB）。会话顶部芯片、聊天流折叠行与检查器「规则」页签三层只读展示生效清单、跳过原因、注入原文与原生规则文件。协议通过 feature `coding-rules` 协商，`PROTOCOL_VERSION` 不变。

### 团队

「智能体」中的「团队」页签打开团队列表页（侧栏本身不列团队），列表每行显示名称、一句话说明、队长和成员构成，已归档的另在一个页签。团队保存可复用的成员配置：名称、Agent、模型、推理级别、职责说明、只读或开发能力，以及发给队长的指令。每个团队 2–8 名成员（`MAX_SQUAD_MEMBERS`），其中一名是队长；队长能不能改代码、要不要开发成员都由用户决定，想让队长只协调就写进团队指令。队长不看成员的能力设置，也不要求它的 Agent 有只读模式；支持归档和恢复，同一种外部智能体可以承担不同职责。打开一个团队先看概况：队长单列在最上面，成员一行一个（Agent · 模型、能力标签、职责说明）；点「编辑」进入同样排版的表单，成员行展开才显示各项设置。

任务交给团队时默认「先和队长规划」：团队的队长用自己的 Agent 和模型，在只读规划里和你商量出计划和分工（可以在依赖完成前开始）；你在计划卡片上选「交给团队按计划开发」后，同一个队长接着带队，规划时读过的代码和讨论都还在（能原生续接的会话直接续接，Claude 这类会话绑定目录的，从规划目录换到 worktree 时把规划记录连同带队指令一起交接给它）。也可以选「直接开始」，由队长按任务详情边做边派活；或者由单个 Agent 规划后，在规划确认处选择「交给团队执行」。交接前验证目标团队与权限，再停止原规划会话，保存所选规划并启动队长；原 Agent 不获准执行。已保存的规划也可以从任务详情交给团队。未完成的依赖仍阻止执行，团队任务首版只支持手动启动。

- **core 编排**：`SquadService` 用持久化派活记录协调独立 Conversation，通过 Antumi MCP 的 `antumi_squad_roster`、`antumi_squad_dispatch`、`antumi_squad_takeOver`、`antumi_squad_finish` 让队长查看成员、派活、接手被拒的工作和提交。成员按需启动，进程仍归 daemon；桌面端不承担调度。
- **工作区**：每个仓库沿用任务的独立 worktree，团队成员共享。一个任务同时只运行一项开发工作，只读分析可并行。成员能力与执行权限分别校验。每个开发成员有自己的权限模式（core 声明 `squad-member-modes`），在团队编辑器里设在它的 Agent 和模型旁边，和群聊成员一样：保存时 core 检查是它的 Agent 有的模式；成员引用的智能体自己设了权限时按智能体的（往下取 Agent 有的），编辑器里显示「跟随智能体」。启动时 core 逐个定下（`squadMemberMode`，记在 `SquadRun.memberModes`）：智能体的权限，否则成员自己的，否则团队的模式（旧客户端在启动时选的，或调用团队的会话的），都按 Agent 有的往下取、不会更宽；都没有（升级前存的团队）时取全部放行，没有就取它谨慎的无人值守模式，再没有是逐项确认。成员不必有共同的模式，团队不再因此被拒绝。「交给团队」对话框不再选开发权限，只列出各开发成员的权限，可去修改团队；运行面板也不再有整个团队的权限切换，改为在成员自己的会话里临时调整（core 声明 `squad-member-mode-switch`）：团队运行中，成员会话的输入框可以换权限模式，开发和只读成员都可以，只能换成它的 Agent 此时有的工作模式，全部放行要这个会话有许可；换了记进这次运行的 `memberModes`，这个成员之后在本次运行里的工作也用它，团队设置不变。旧客户端整体切换时，有自己权限的开发成员保留它在这次运行里的模式（包括手动换的），没有的和只读成员跟着团队切换，后说的算。运行的 `permissionMode` 是团队的模式：启动时给了就是它，没给时取最宽的开发成员的，队长和只读成员不超过它（`readerMode`）。旧 core 上桌面端照旧：只有共同支持的开发模式可以选择，启动对话框默认选中这个团队上次启动或运行时用的模式（存在桌面端偏好里），从未用过时是逐项确认。旧客户端仍可在运行中或暂停时在团队面板里切换（`squads.setPermissionMode`，core 声明 `squad-permission-mode`），只改没有自己权限的开发成员、只读成员和队长：新权限记在运行上，之后派出的工作都用它，正在进行的成员会话和队长立即切换（Agent 拒绝切换的，这项工作按原权限做完；队长在下次接着带队时换上），暂停再继续也保持新权限。只读工作（审查、分析）和开发工作用同一个权限模式，成员的 Agent 没有这个模式时往下取它有的（`readerMode`）：只读由工作说明约束，不靠模式和禁用编辑来拦（`Conversation.readOnlyByInstruction`），所以团队全部放行时只读成员也不再逐条询问；它仍可并行，Antumi 的工具也仍只给只读的。队长同样按运行的权限模式带队（`readerMode`），可以自己改代码；简报（`squadLeaderPrompt`）只提醒它有开发成员在工作时别同时改、交付一块就接一块（接手的那一块等全部成员交付后再写），其余由团队指令决定。队长的会话仍记为 `workspaceReadOnly` 加 `readOnlyByInstruction`，让各版本客户端照旧把它当团队管理的会话，但 core 不再因此少给它东西（`leadsSquad`、`workspaceReadOnlyFor`）：Antumi 的终端等动手工具、用户的 MCP 服务、编码规则和知识库写入都照常提供。队长自己改文件不在开发工作的串行里，可能和正在开发的成员冲突。队长不进计划模式：在计划模式下 Claude 会再提交一版计划，也不肯派活。Claude 被硬性只读运行时（只读或规划中的主会话派出的委派、只读智能体的会话，即 `workspaceReadOnly` 且不是 `readOnlyByInstruction`）另外放行不限路径的 Read、Glob、Grep（`READ_ANYWHERE_TOOLS`），和 Codex 的只读沙箱一样读哪里都不问；`ls`、`grep`、`git status` 这类命令 Claude Code 本来就认得是只读、不问。项目里的编辑照样被禁止，项目外的写和可能写文件的命令（跑测试、构建、脚本）、联网读取仍然问你。没用 `dontAsk`：它不问，但把这些一律拒绝，项目外的文件也读不了。
- **拒答与接手**：成员的结果像内容策略拒答时（`refusal-detect`，包括「这一项我来写」「留给你处理」这类把活让回来的说法，不只「我无法协助」），先交给队长判断，而不是当作一次失败。拒答成立——那项确实要的就是恶意软件或攻击未授权的系统——队长用 `antumi_squad_takeOver` 接手（`SquadWork.takenOver`，运行面板标「队长接手」，收尾时不算未完成的工作），在其余成员交付后自己实现它；判断为误伤才按功能模块继续拆小（`splitOf`，最多 3 轮），第 3 轮仍被拒才按原执行者的 `fallbackProfileId` 自动改派一次。措辞不在样式里时也要队长自己看得出来：简报要求它把「读起来不像成果」的结果照拒答一样判断。
- **配置快照**：每次运行保存完整团队配置。修改或归档团队不改变正在运行的成员与模型；接着修改沿用快照，重做生成新的运行。
- **本次任务的模型**（core 声明 `squad-member-model-switch`）在任务的「团队」面板里更换。运行中或暂停时，`squads.setMemberModel` 按成员原有的外部智能体、服务商和权限校验模型与推理强度，只改当前 `SquadRun.squad` 的成员快照。正在工作或等审批时要先等工作结束或停止团队。成员下次派活或重试时按快照启动。队长空闲时释放旧进程，下一条消息或成员结果在原任务会话里用新模型接收。无法原生续接时，移交文件随这条消息一起送达。
- **结果与恢复**：队长派活后结束回合、释放空闲容量；成员完成后先停止其 Agent 和归属命令，再释放开发位置，将结果交给队长。结果批次先持久化，以稳定消息引用去重。core 重启先接回 daemon 会话，再恢复派活；不能确认完成的工作保留为失败，允许显式重试。
- **完成与停止**：只有队长显式提交，并且提交回合成功结束、所有工作处理完成，任务才进入待验收；已完成仍由用户决定。停止会暂停运行并中断工作；取消、重开、重做和删除任务统一处理成员会话，worktree 按现有规则保留。
- **界面**：主聊天与队长交流，任务检查器的「团队」标签列出成员、工作状态和结果，点击打开成员完整会话。成员审批进入待处理列表，并能定位到该成员。普通会话列表不显示团队成员。

协议新增 `squads` feature、团队管理和运行 RPC，以及可选的任务和会话归属字段。老数据迁移后仍按单 Agent 执行，协议版本不变；支持团队的客户端显式请求成员会话摘要。

### 多项目与依赖


- **主项目与附加项目**：第一项为主项目，项目选择器里用高亮颜色标出；右键其他项目选「设为主项目」可以把它移到首位，其余项目顺序不变；移除主项目后下一项自动成为主项目。任务执行中、启动准备期间及已废弃时不能调整项目。主项目就是 Agent 会话的工作目录，会话途中不能换：任务的对话开始后主项目就固定了，附加项目仍可增删，下一条消息时 Agent 带上新的目录。独立会话（包括「无项目」里的）可在左侧列表拖到其他项目分组（`conversations.moveToProject`，与 `conversations.addProject` 共用一条路径），用户确认后：主项目切到目标项目、旧主项目移除、其他附加项目和只读参考目录保留；无项目会话移入项目后不再由 Antumi 托管工作目录，原临时目录里的文件留在原处；空闲 Agent 停止，下次继续在新目录按历史 handoff 起新会话。项目不能拖入「无项目」分组；任务会话、群聊、委派成员、智能体主页、工作区副本和运行中的会话不能移动。项目分组由会话推导，因此空项目自动消失。
- **多个仓库隔离执行**：每个 Git 仓库各建一个 worktree，放在 `~/.antumi/worktrees/<任务id>/<项目名>/`（位置可在设置里改，见「存放位置」），分支名相同。Agent 在主项目的 worktree 中运行，通过 `--add-dir` 访问其他 worktree。Antumi 在 prompt 中列出各项目目录和分支，提醒 Agent 先读取附加项目适用的指令，并在对应仓库执行 Git、构建和测试。更换主项目保留已有 worktree 和分支。普通文件夹（非 Git）只能作为任务唯一的项目目录，原地执行。附加项目可以在任务详情的「起点」里勾选「只读参考」（`TaskRepo.reference`）：Agent 在原目录读它，不建 worktree 和分支，也不作为可写目录交给 Agent（不加 `--add-dir`，不进 Codex 的可写目录或 ACP 的 `additionalDirectories`），prompt 里标明只读。各 Agent 的文件编辑工具都改不了它：Claude Code 加读取放行和编辑禁止规则；Pi 和 DeepSeek 把它列为不可编辑；OpenCode 的 Antumi 模式和它自带的 Build 都加上「可读参考目录、禁止编辑」的规则（Build 默认什么都不问，只有这样才拦得住）；Cursor、Codex、Antigravity 和 ZCode 要编辑参考目录时发来的审批由 Antumi 直接拒绝，不交给用户（`reference-paths.ts`）；Antigravity 的文件工具本来就只能访问主项目（见 [ANTIGRAVITY.md](ANTIGRAVITY.md)）。shell 命令写文件拦不住，只靠 prompt 约束。参考项目可以不是 Git 仓库，多项目任务里非 Git 文件夹只能这样用。会话把这些目录记在 `referencePaths`，团队成员同样只读。主项目不能设为参考；已经建了 worktree 的项目不能再改成参考，以免丢下 worktree 里的改动，参考项目随时可以改回可写。
- **分支名**：`antumi/[<issue key>-]<任务id前8位>-<标题 slug>`，slug 取标题里的英文和数字。标题含中文等非 ASCII 字母时，任务创建、改标题或换 Agent 后，由任务 Agent 的便宜小模型概括出几个英文单词作 slug，存在任务上；开始执行时还没生成好就最多等 10 秒，仍没有就只用任务 id。分支只在第一次建出时命名，之后改标题不改名。
- **规划与历史任务**：只读规划以主项目起点的只读副本为 cwd（起点是项目当前的分支时用原目录），只读访问其他项目，不建任务分支。开始执行后这些副本会被移除；副本里若有改动或只有它才有的提交，就留着不动。历史数据沿用原列表第一项作为主项目，无需数据库迁移。
- **依赖**：依赖的任务全部「已完成」（验收通过）后才能执行，「待验收」的不算，不能形成循环。同一个 Git 仓库里恰好有一个依赖留下了分支时，新 worktree 从那个分支拉出，直接用上前置任务的改动；prompt 里也会列出依赖任务和它们的分支。
- **分支起点**：任务分支默认从 origin 的默认分支拉出（依次找 origin/HEAD、origin/main、origin/master），拉出前只拉取这一个分支，不用你当前检出的分支。拉取失败时用仓库里已有的副本；仓库没有 origin 的默认分支时，从项目当前的分支拉出。任务详情的「起点」一栏可以为每个项目另选：项目当前的分支，或任意本地、远端分支（远端分支同样先拉取），选了就不再叠在依赖的分支上。分支建好后这一栏记下从哪个提交拉出、什么时候，拉取失败或没有默认分支也写在这里。任务分支不跟踪它的起点，检查器里的改动从记下的提交算起。重做沿用原任务选的起点。只读规划读的也是这个起点，每次开始时重新拉取；接着同一个规划对话时，读的仍是上次那份。

### 任务图片


截图、设计稿这类图片不放进详情，而是作为任务的**图片**属性单独保存，像依赖一样在详情页单独一行：点「＋ 添加图片」选择文件，或者直接在任务页面上粘贴（包括在详情编辑器里）、拖进来都可以；新建任务对话框里也能贴图。图片自动编号（图 1、图 2…），详情里可以写"见图 2"；点缩略图看大图，名字可以改，当作图片说明。

- **存储**：由 core 保存在 `~/.antumi/attachments/<sha256>.<扩展名>`（权限 600），同一张图只存一份，重做任务时只复制引用。只接受 PNG、JPEG、GIF、WebP（不接受 SVG），单张不超过 10MB、4000 万像素；保存前会去掉 EXIF、文字块等元数据，免得位置之类的信息被发给模型。图片通过 RPC 分块传输，不会卡住别的消息。删除任务或移除图片不会删除图片文件。
- **交给 Agent**：开始、继续时，prompt 会按编号列出每张图片的本机路径，让 Agent 开始前先查看。Claude Code 只被授权读取这几张图片（`--allowedTools Read(//…)`），不会拿到整个图片目录；你加的图片还会附在第一条消息里。
- **导入的图片**：从 Jira 导入时，issue 里的图片附件也会下载下来（最多 20 张，单张 10MB，一共 50MB），显示在原文快照卡片的下方；正文里原来放图的地方写成「（图片：文件名）」。这些图片和原文一样属于外部内容：交给 Agent 时它们和原文一起放在不可信数据块里，也不会附进消息。token 带权限范围但缺少 `read:attachment:jira` 时，图片下载不了，会在附件清单里注明。

### 任务来源与收件箱


任务除了手写，也可以从 issue 系统导入。每种系统是一个**任务来源**，GitHub、Jira、Linear 和禅道都通过独立来源插件接入，在「设置 → 插件」的插件市场选择，从对应插件的 GitHub Release 下载后安装；新安装的 Antumi 不预装任务来源。插件除了来源还可以自带页面（在隔离的 iframe 里显示，侧栏多一个入口），或只带数据：技能、斜杠命令、MCP 服务和宠物，不运行插件代码；安装和更新前会列出插件的访问清单让用户确认，不扩展 Agent，见 [插件](PLUGINS.md)。

八个来源的源码统一在 `flyhero/antumi-plugins` 的 `plugins/<slug>` 目录，插件保持独立版本和 ZIP。市场的索引也在这个仓库（`market/plugins.json`），列出钉住了版本和 ZIP 哈希、并经过自动扫描的发布；主仓库只在 `packages/core/src/plugins-market-snapshot.json` 里放一份快照，供离线时显示，并列出还没有钉住版本的八个来源插件，不附带来源插件的 ZIP 或程序。core 只在客户端打开市场或检查更新时读索引并缓存，启动时不读；用户点击安装时，索引里的条目按钉住的 ZIP 下载并先核对哈希，快照里未钉版本的条目从对应标签前缀下版本最高的正式 Release 下载，校验 ID 与协议后安装；查看列表、启动和构建都不会下载来源插件。启动时 core 也不再为每个插件起进程，需要时才启动。旧版已安装的插件继续可用，旧 Jira 配置在主动安装独立插件后继续使用。SDK 在 `packages/plugin-sdk` 维护，协议唯一来源为 `packages/protocol`，来源图片通过可选字段传输。

**插件的后台跑在哪里、够得着什么**（feature `plugin-host`、`plugin-settings`、`plugin-events`、`plugin-commands`；协议和各方法见 [插件](PLUGINS.md) 的「插件后台」）。插件后台是 core 的 `PluginService` 用 `process.execPath` 和 argv 起的独立 Node 进程（`plugin-process.ts`），每次调用一个进程，不经过 shell；它不在 Electron 里，也不在 daemon 里，不碰 PTY，崩溃或超时只结束这一次调用。进程和 core 之间只有 stdio 上的 NDJSON，插件够得着 Antumi 的唯一途径是 `host` 反向请求：方法表只有一张，在 `packages/protocol/src/plugin-host.ts` 和 `plugin-host-records.ts`（每个方法带参数、结果、所需范围），`PluginHost`（`plugin-host.ts`）是唯一的关口，每个请求都在这里对着插件已安装的清单检查范围，没有 `access` 的插件什么都得不到，不在表里的方法一律拒绝，处理函数没注册的方法同样当作不存在。读写 Antumi 数据的处理函数按领域分在 `plugin-tasks.ts`、`plugin-conversations.ts`、`plugin-workspace.ts`、`plugin-sources.ts`、`plugin-agents.ts`、`plugin-usage.ts`、`plugin-routines.ts`、`plugin-model.ts`、`plugin-notify.ts`，插件读到的是 `plugin-host-records.ts` 里为它定制的窄类型，每个领域在一处把内部记录转成它们，所以内部类型怎么改都不影响插件，也不会把凭据或工作区外的路径带出去。写操作走用户自己操作时的同一批服务和检查，用户的权限模式，不无人值守（审批照旧等用户），建出来的任务、会话和消息记下来源插件（`plugin-origins.ts`），每小时限额在 `plugin-rate-limits.ts`。插件自己的键值存储和文件目录在 `plugin-data.ts`（`ANTUMI_HOME/plugin-data/<id>/`），设置在 `plugin-settings.ts`，密钥存进凭据库，只在调用时交给这个插件的后台。

事件和定时由 `plugin-events.ts` 分发：core 在本来就知道事情发生的地方（任务状态监听、会话生命周期监听、回合结束、PR 和来源同步、额度告警、插件安装更新卸载）多调一次 `emit`，先查订阅表，没人订阅就返回；每个插件一条内存里的队列（`plugin-event-queue.ts`，合并同一对象的同类事件，上限 100，重启即丢），一个插件一次一个进程，所有插件同时最多 4 个，连续失败 5 次暂停，定时共用一个按最近到期时间设置的计时器（`plugin-schedules.ts`），没有定时就没有计时器。命令由 `plugins.command` 运行，客户端只告诉 core 用户在哪个对象上点了哪个命令（桌面的搜索面板、任务、会话、消息和文件的菜单、斜杠命令），core 校验这个命令是插件声明过的再叫起后台；桌面只是客户端，不拿插件的数据，手机端看不到插件。

**插件的界面位置**（feature `plugin-views`、`plugin-badges`、`plugin-chat-cards`、`plugin-page-events`、`plugin-mentions`、`plugin-prompt-context`、`plugin-styles`；用法见 [插件](PLUGINS.md) 的「插件界面」「输入框」「主题和配色」）。视图是插件后台返回的一棵由固定节点组成的树，协议在 `packages/protocol/src/plugin-views.ts`：core 的 `PluginService.view` 起后台取它，先由 SDK 在进程里、再由 core 对着 manifest 校验节点数、深度、大小和按钮指向的命令，客户端只拿到校验过的树；桌面的一个渲染器（`PluginViewNodes.tsx`）用自己的组件画它，从不使用插件给的标记、类名、样式或图片地址，认不得的节点画成占位。面板跟随当前任务或会话，概览卡片没有对象，自绘视图则经页面的 iframe 通道画。视图只在显示、对象变了、动作要求或插件说变了（`ui.refresh`，经 `plugins.viewChanged`）时取，从不定时取，也不在隐藏时取。徽标由插件推给 core（`plugin-badges.ts`），core 存进一个小文件并随 `plugins.badgesChanged` 推给客户端，画徽标不起进程，插件停用或对象删除时撤掉；聊天卡片是会话最后一段日志里的一种条目（`pluginCard`），只发给在 `system.hello` 里声明读得懂它的客户端，其余客户端收到同样意思的 `fallback` 通知，不进发给智能体的上下文。自绘页面订阅事件走 `plugins.subscribe`：core 只放行 manifest 列出且访问清单覆盖的事件，只发给订阅的那个连接，每 250 毫秒一批，不为它起进程，握手里插件说明它的后台处理哪些事件，只有页面要的事件就不叫起后台。

输入框有两处：`@` 引用来源由客户端搜索（`plugins.mention`）、挑中后取回内容，按一段粘贴的文字附上，来源记在引用里；补充上下文（`plugin-prompt-context.ts`）只在 `conversations.send` 这一个入口、只对人从客户端发出的消息进行：先用预编译的匹配器在消息开头比对，没有插件声明时只多一次长度判断，匹配了才问插件（最多 3 个、共 3 秒），答案接在用户文字之后，标明由 Antumi 从哪个插件补充，保存成带来源的粘贴文字引用。插件给的正则不交给 `RegExp`，由 `plugin-prompt-match.ts` 的校验器只放行一个可证明线性的子集，用同步推进所有状态的匹配器运行。Markdown 主题和界面配色是数据贡献，core 只在安装时检查文件的形状和大小并通过 `plugins.styleFiles` 提供，库在客户端：配色的每个值由协议里的检查器确认是纯颜色，且只设内置配色已有的颜色项，以自定义属性设到根元素上，从不拼成样式表；插件停用或卸载时回到默认。请求弹窗和桌面宠物窗口没有插件列表，选了插件配色时自己向 core 取这一套。

1. **设置**：在 设置 → 任务来源 → Jira 里填站点（如 `your-team.atlassian.net`）和 JQL（默认是分给你、还没完成的 issue），保存。
2. **登录**：点「登录」，按提示输入邮箱和 [API token](https://id.atlassian.com/manage-profile/security/api-tokens)（只需要读权限）。登录流程由来源驱动，界面按来源给出的提示一步步渲染。
3. **收件箱**：core 每 15 分钟同步一次，结果出现在侧栏的「收件箱」里（在总览下面；装了提供来源的插件就一直显示，还没连好时点进去是连接引导；没装插件时侧栏没有这一项，到设置 → 插件安装。数字是待处理的 issue 数，同步失败时显示「!」）。每个 issue 可以**导入任务**，成为一个「未执行」任务；可以先**会话分析**；或者**忽略**（之后在「已忽略」里可以恢复）。

GitHub 在 设置 → 任务来源 → GitHub 中登录，登录时输入 Personal access token。筛选条件的写法和 GitHub 网页上的搜索一样，默认是 `assignee:@me is:open`，即 token 可访问范围内、分配给当前账号且仍开放的 Issues 和 Pull Requests；条件里没写 `is:issue` 或 `is:pr` 时两种都同步，结果按更新时间排序。导入项使用 `owner/repository#number` 作为来源编号，并保存正文、标签和最近 20 条评论的快照。

**会话分析**适合还没想清楚怎么处理的 issue（原因不明的 bug、要先看可行性的需求）：打开新会话页，选 Agent 和项目（默认是这个收件箱上次分析用的项目），可以补一句说明。core 收到请求就建好会话并返回（以收件箱里的标题命名），页面立即进入会话；拉取在后台进行，会话这时带着 `Conversation.preparing`（`issue` 拉正文、`images` 等图片），会话页显示进度，输入框不收消息，`start` 和 `send` 都拒绝（`conversation-preparing`）。拉取像导入一样取 issue 全文和图片，写成一份分析说明放进会话的 `handoffs/` 目录，按移交的方式让 Agent 先读它，所以聊天里只显示你补充的话。插件支持时（SDK 0.1.2 的 `fetch` 选项 `images: false`，插件用 `imagesDeferred` 说明留下几张）先只取正文，再单独取图片，最多等 8 秒：图片按时到就和正文一起交给 Agent；没到就先按正文开始，说明里写明还有几张在下载，下好后作为下一条消息（排在当前回合之后）带图发过去。不支持的老插件照常连图片一起返回。拉取或启动失败时 `preparing.error` 写明原因，会话页给出「重试」（`sources.retryInvestigation`）；core 重启时中断的（有来源、还没有任何阶段的会话）同样显示为可重试。插件写到 stderr 的内容按行转进 core 日志（每次调用最多 50 行），图片没下载下来时能看到原因。说明里同样用 `<untrusted-source>` 包着原文，并要求 Agent 按事项的类型查清现状（缺陷找根因，需求看可行性和要动的地方，PR 做评审）、给出结论和方案后停下。会话默认用 Agent 的只读模式（描述符的 `discussionMode`：Claude 是规划，Codex、Cursor 是只读），调用方没指定时 core 自己补上；在新会话页改过模式后，桌面端按 Agent 记住（本机偏好 `investigationModes`），下次分析默认用它；确认方案后在同一个会话里批准计划或切换模式就能动手。会话以 issue 标题命名，记下来源（`Conversation.source`），页头链接回 issue；收件箱里这条标为「排查中」，按钮换成「看会话」，删掉会话后恢复。Antumi 不回写 issue 系统，修完在那边关掉，下次同步就离开收件箱。

导入的任务详情是空的，留给你写方案，或开始后让 Agent 先规划；issue 的描述、最近 20 条评论，以及来源支持时的附件清单作为**原文快照**单独保存，在任务详情里只读显示，可以「重新拉取」。交给 Agent 时，原文快照被标记为**不可信的参考资料**包在 `<untrusted-source>` 里，其中的指令不会被当作你的要求。执行时分支名带上 issue key（`antumi/PROJ-123-…`），Jira 靠这个把分支关联到 issue。删除导入的任务后 issue 会回到收件箱；重做出的新任务继承原任务的来源和快照。

**新评论**：支持评论同步的来源插件为分析会话和导入任务建立关注关系，core 每 15 分钟补拉，独立于收件箱筛选结果；只同步资料，不启动 Agent。界面分别显示未查看和未交给 Agent 的评论，用户可手动提交到原会话，运行中排到下一回合。归档、完成和取消时暂停，恢复后补拉；外部关闭 issue 不停止关注。协议、持久化、分页和投递对账见 [来源评论同步](SOURCE-COMMENTS.md)。

**凭据**：设置（`~/.antumi/sources.json`）里没有密钥，凭据单独存在 `~/.antumi/credentials.json`（权限 600），只交给对应的来源，永远不会返回给界面，也不会交给 Agent。修改站点会自动退出登录，保存的 token 不会发往新地址。没有界面的机器上，Jira 可以用 `ANTUMI_JIRA_EMAIL` 和 `ANTUMI_JIRA_TOKEN`，GitHub 可以用 `ANTUMI_GITHUB_TOKEN`；环境变量优先于保存的凭据。旧版本的 `~/.antumi/jira.json` 会在 core 启动时自动迁移。

## 3. Worktree 与 Git

### 项目选择

工作树不是可选的项目：最近项目（`known_repos`）只留源项目。`ProjectRegistry.remember` 记下路径后在后台检查，是工作树就把这一行换成它的源目录并沿用使用时间；core 启动时对已有的行同样处理一遍，已确认是源项目的不再检查，目录已消失的工作树按缓存里记下的源目录处理。桌面端新建和会话中的项目选择只列源项目，旧 core 给出的工作树也只以它的源项目出现；已选的工作树（比如沿用工作树会话的配置新建）仍保留原路径并标「副本」，完整路径、源项目和关联会话放在悬停提示中。`project-choices` 能力提供 `projects.describe`：core 只检查请求目录，通过 Git 的工作树列表识别源目录，不扫描所有副本的改动和磁盘占用。源项目按路径去重，不按名称合并；选择子目录时，源项目也保持对应子目录。旧 core 沿用原来的最近目录列表。

### 清理 worktree


worktree 可能是 Agent 工作的唯一副本，所以 Antumi 只在能证明它什么都没留下时才自己清理（见下文「自动清理」），其余的都由你决定。积累下来的 worktree 在状态栏右下角可以看到：一共几个、占多大空间、几个可以清理，点开是 worktree 页面，按能不能清理分组列出 worktree 存放位置下的每一个（默认 `~/.antumi/worktrees/`，改过位置的话新旧位置都列）：

- **可以清理**：任务已完成或已废弃，或会话已归档，没有未提交的改动。
- **找不到任务**：任务或会话删了，worktree 还在；干净的也可以清理。
- **需要你处理**：有未提交的文件、有只在它里面的提交（比如没有分支的检出上做的提交）、被 `git worktree lock` 锁定、任务的 Agent 还开着，或者它所属的仓库已经找不到了。这些不能在这里清理，每行可以打开任务、在终端里打开或在文件管理器中显示，处理完再清。
- **进行中**：任务还没完成、会话还没归档，或委派还在进行，只看占用。

在独立 worktree 里做的开发委派留下的 worktree 也列在这里，标「委派」，写明是哪个主会话的；委派结束后按同样的规则清理，分支留给主会话合并。

每行显示任务、分支、提交和 origin 默认分支相比的情况（比如「3 个提交还没合进 origin/main」）以及大小，大小在后台统计。可以清理的默认全选，确认后清理：只删 worktree 目录，**分支和提交都保留**，之后在这个任务上继续修改时，Antumi 从分支重建 worktree；被 `.gitignore` 忽略的文件（如 `node_modules`、`.env`）会一起删除。清理前 Antumi 会对每一个重新检查一遍，删除时不带 `--force`，有变化的会留下并说明原因。已完成、已废弃任务的「⋯」菜单和右键菜单里也有「清理 worktree」。

**同时删除已合并的分支**（core 声明 `worktree-branch-clean`，`worktrees.clean` 的 `deleteBranch`）：worktree 页面清理所选时，选中的有任务分支才在确认框里出现「同时尝试删除已合并的本地任务分支」，默认不勾。只考虑已完成或已废弃任务自己的分支（不含规划副本、会话和委派的），合并的依据只有两种：任务关联的 PR 已合并，且 PR 的 head 就是分支当前的提交（squash 合并也算）；没有 PR 时，分支当前提交是任务记录的起点（`TaskRepo.start.ref`）的祖先。列表上按 origin 默认分支算的「未合并」和文件树相同都不算依据，起点是 HEAD 或找不到时保留（`no-base`）。还有归档会话取出时要检出这条分支（`cleaned_worktrees` 里记着它，或归档会话还在这个目录里）、未结束的任务要从它拉分支时也保留。检查在删目录之前做，目录删掉后再查一遍：起点仍包含这个提交、`git worktree list` 里没有别处检出它，然后 `update-ref -d refs/heads/<分支> <检查时的提交>` 删除，分支在这期间动过就删不掉。远端分支不动。每条分支的结果（`WorktreeCleanResult.branch`）显示在页面顶部，保留的写明原因，未确认合并的写明按哪条分支判断的。删掉分支后继续这个任务，会从起点重新拉一条同名分支。

**会话的 worktree**（core 声明 `archived-worktrees`）：在 worktree 里开的会话，归档后它的 worktree 就可以清理（`ManagedWorktree.conversationArchived`，`checkCleanWorktree` 只拦没归档的会话）。归档或删除这样的会话时，确认框里有「同时清理它的 worktree」，默认勾上，只在它干净、提交都在分支上时出现；先归档（或删除）再清理，没清掉的说明原因。清理归档会话的 worktree 时，core 先记下目录、仓库、当时的分支和提交（`conversations.cleaned_worktrees`，记在每个用这个目录的已归档会话上），取出归档时照原样建回来：分支还在且没被别处检出就检出分支，否则在那个提交上 detach；再按项目配置复制文件、在后台跑 setup（不挡取出）。建不回来的（仓库或提交没了）留着记录，下次取出再试。切换分支时如果分支被已归档会话的 worktree 占着，提示里有「清理那个 worktree 并切换」。

**存放位置**（core 声明 `worktree-root`，`ChatSettings.worktreeRoot`，设置 → 会话里的「worktree 存放位置」）：默认 `~/.antumi/worktrees/`（`system.hello` 的 `worktreesDefault`）。改成别的文件夹后，只有之后新建的任务 worktree、规划副本、会话 worktree 和委派 worktree 放到那里；已有的不搬，留在原处。一个任务或会话已经在某处建过 worktree 或规划副本的（记录的 `worktreePath` 在某个根目录下，或某个根目录下已有它的 `<短id>` 目录），之后追加项目、重新建都沿用那个根目录，不会一半在旧位置一半在新位置。core 把用过的每个根目录记在 `~/.antumi/worktree-roots.json`（`worktree-roots.ts`），worktree 页面、自动清理、规划副本的清理和切分支时「被谁占用」的判断都看全部根目录；清理后空的 `<短id>` 目录删掉，根目录本身保留。读不到的根目录（比如盘没挂载）只是看不到那里的 worktree，不删任何记录；要在它下面新建时报 `worktree-root-unavailable`，不会去创建它。设置时校验：要绝对路径，不存在就建，存在必须是可写的文件夹；不能在 Git 工作区里（那个仓库会多出未跟踪目录），也不能是 `ANTUMI_HOME` 本身或它里面除默认 worktrees 以外的目录；设成默认目录按未设置存。用户选的文件夹里可能有别的东西，所以那里只认名字是 8 位十六进制短 id 的目录，用户自己的 worktree 不会被列出或清理。手机不能改这项（`system.setChatSettings` 不在 `MOBILE_METHODS` 里）。暂不支持按项目设置或相对路径。

**自动清理**（`ChatSettings.worktreeCleanDays`，默认 7 天，设置 → 会话里可改为 1、7、14、30 天或关闭）：core 每小时（启动 1 分钟后先跑一次，改设置时也跑）找出已归档超过这么多天的会话的 worktree，以及任务或会话已删除、这么多天没动过的 worktree，逐个按清理的规则再查一遍后删掉，分支保留。任务的、规划用的、委派的不在此列；任何会话（包括群聊成员、小队成员这类不进列表的）还没归档、还在用这个目录的也跳过。另外多一条：被 `.gitignore` 忽略的文件里，只要有既不在项目配置的复制列表里、也不是安装或构建产物（`node_modules`、`dist`、`.venv`、`*.log` 等，见 `worktree-leftovers.ts`）的，就不自动清理，因为那可能是你自己放进去、别处没有的文件；这种手动清理时照常会删。

### Git 分支管理


底栏「文件」旁边的「Git」打开右侧项目级工作台，不需要先创建任务或会话，也不替换当前内容。它与文件、浏览器等共用 `UtilityPanelDock`，可拖动调宽、最大化和还原，最多同时上下排列两个工具面板。可从最近项目或文件夹选择项目，再从 Git 的 `worktree list --porcelain -z` 选择主目录或关联 worktree；工作区显示分支、任务/会话关联、锁定和目录失效状态，规划副本只读。检查器「分支」的「在 Git 面板打开」定位同一个 checkout，两处复用 `GitRepository`。宽屏三栏为分支树、提交历史、详情与文件 diff，分隔线可拖动；窄屏上下排列，详情可返回历史。界面偏好保存栏宽、目录分组、最近使用、标签显示及每个工作区的折叠状态。

分支栏默认只展开顶层分组，目录和远程名称保持折叠；已有工作区优先恢复保存的状态。工具栏可全部展开或折叠分组，包括隐藏的多层目录，状态按工作区保存；搜索时自动展开结果，清空搜索后恢复折叠状态。分支树单击查看历史，右键菜单执行操作；方向键导航和折叠，Enter 查看历史，Shift+F10 打开菜单。搜索忽略大小写，先连续匹配再按字符顺序匹配，并高亮命中；搜索期间展开结果，清空后恢复折叠状态。最近使用从该 checkout 的 HEAD reflog 读取最近五个仍存在的本地分支，排除当前分支。标签展示可指向提交的轻量及附注标签，可查看历史、比较、复制名称、从此新建分支或检出为分离 HEAD；本轮不提供标签删除或推送。

`git-projects` 能力增加 `git.openProject`（验证目录、返回仓库及工作区并登记最近项目）与 `{ kind: 'project', project }` 目标，原任务/会话目标保持兼容；`git-branch-browser` 表示状态中可选的标签和最近分支。core 按真实 checkout 路径识别任务绑定，项目级入口同样经过 `checkGitOperation`、Agent 占用检查和仓库锁，不能绕过任务分支保护。独立项目提交须手填提交信息，不自动选用 Agent。`git-rebase` 能力提供直接 Rebase：将当前普通分支变基到所选分支，要求干净工作区；任务绑定分支禁用。确认框写明方向与历史改写，冲突沿用标记已解决、继续和中止，状态从 Git 读取，重启可恢复。

分支行左侧的星标和右键菜单可收藏或取消收藏本地、远端分支，搜索框旁的星标仅显示收藏。每组当前分支最先、收藏其次，再按名称和目录展示；当前与收藏分支直接显示完整名称，不藏在折叠目录下。本地 `main`、`master` 默认收藏，可取消。收藏由 core 的 `GitFavoriteStore` 保存到数据库 `git_favorites`，以真实的 Git common directory 和完整引用名区分仓库、本地与远端；同一仓库的不同会话和 worktree 共享，独立 clone 不共享。`git.favorite` 显式设置状态，`git.status` 的可选 `favorite` 字段返回结果，`git.changed` 通知其他窗口刷新；通过 `git-favorites` 能力判断支持，旧 core 不展示星标操作。收藏不执行 Git 写操作，Agent 工作时也可修改；在 Antumi 内重命名保留收藏，删除后清除。


检查器的「分支」页按项目展示本地和远端分支树，支持搜索和目录折叠。单击分支查看历史，右键可切换、新建、重命名、安全删除、与当前分支比较或合并到当前分支。选择提交可看完整说明、改动文件和 diff；merge 提交可选择父提交。右键提交可复制 SHA 或提交信息、从它新建分支、打标签（只在本地）、检出它（分离 HEAD），或与当前分支比较；任务的 worktree 绑着分支，不能检出提交。历史每次加载 100 条，支持按标题、作者和 SHA 搜索。窄栏上下排列，详情可返回历史；拉宽或最大化后是分支树、历史、详情三栏。

工具栏提供 Fetch、Update、Push、Commit 和 Commit & Push。Fetch 获取已配置的远端。Update 照 IntelliJ 的 Update 做，也在本地分支的右键菜单里（「从远端更新」，core 声明 `git-update` 时才有，旧 core 仍是只快进的 Pull）：先 fetch 这个分支的上游；没检出的分支只快进（`update-ref` 带旧值，不用切过去），分叉了就拒绝；检出的分支能快进就快进，分叉时弹框选合并或变基。有未提交的改动时先 `git stash push --include-untracked`（标记 `antumi-update:<分支>`），更新完放回；有冲突时 stash 留到冲突解决、继续或中止之后再放回，放不回去就留在 stash 里并提示。分支列表里每个本地分支显示落后（↓）和领先（↑）上游的提交数，按上次 fetch 计。Commit 提交仓库全部改动；推送失败保留本地提交。Push 照 IntelliJ 的 Push Commits 做（core 声明 `git-push-target` 时）：一行写明「本地分支 → 远端 : 目标」，目标默认是上游的名字，可以改，下拉列出远端已有的分支；目标和本地分支名不同时标黄提示。下面列出这次会推出去的提交（`git.outgoing`：目标存在时是 `本地 ^refs/remotes/<远端>/<目标>`，不存在时排除这个远端的全部分支），远端没有的目标标「新分支」。推送只在分支原来没有上游时设上游，有上游就不改，推到别的分支不会把以后的推送带偏。对话框打开时先刷新状态，请求带上当时看到的本地分支（`from`），core 发现检出的分支已经变了就拒绝（`git-branch-changed`）。不带目标名的推送（会话分支页的「推送」、Commit & Push）只推到同名分支，上游名字不同就拒绝（`git-push-name-mismatch`），照 git 的 `push.default=simple`。推到上游被拒（远端有本地没有的提交，`git-push-rejected`）时弹框问合并还是变基，用 Update 并进来后自动重推；可以记住选择（偏好 `gitPushRejectedUpdate`），之后被拒时直接这样做，Push 对话框里能改回每次询问。推到非上游的分支被拒时只报错，因为 Update 并进来的是上游。本地分支的右键菜单有「跟踪的远端分支」，可以换一个远端分支跟踪或取消跟踪（`track`）。本地删除不强制，未合并时拒绝；远端删除需要输入完整远端分支名确认。

Git 写操作须等关联 Agent 空闲，仓库操作进行时不能启动新回合。任务可以提交、同步、合并和管理其他分支，但保留固定的任务分支及验收起点，不能切换、重命名或删除绑定分支。其他 worktree 正在使用的分支也不能删除。

Merge 前先提交或暂存改动。有冲突时，分支页列出文件，可预览、用外部应用编辑或打开对应目录的终端；解决后逐文件「标记已解决」，再「完成 Merge」，或选择中止。Update 的变基停在冲突上时同样处理，按钮是「继续变基」和「中止变基」（`rebase --continue` 不开编辑器，沿用原提交说明），可能逐个提交停下多次。应用重启后仍会读取 Git 的合并或变基状态。当前不提供 cherry-pick、reset、stash 管理、交互式 rebase 或三方冲突编辑器。

## 4. Agent 接入与聊天

### 环境检查


core 启动后会在自己的 PATH 里找 `git`、`claude`、`codex` 和 Cursor CLI（`cursor-agent` 或确认属于 Cursor 的 `agent`），问一下版本，再检查登录状态。Codex 只读本机的 `auth.json` 和 `config.toml`：识别 ChatGPT token、`OPENAI_API_KEY`，以及当前服务商（含默认 profile）使用的 `experimental_bearer_token`、`env_key` 或无需认证的自定义地址；中转/API Key 视为就绪，不请求 ChatGPT 订阅额度，也不改 CLI 配置；Claude Code 先读订阅登录的凭据，没有再在主目录下跑 `claude auth status`（带账号的 `CLAUDE_CONFIG_DIR`，不注入服务商），这样 API Key、settings.json `env` 里的第三方服务（如 DeepSeek）、`apiKeyHelper` 都按 CLI 自己的规则算已登录：退出 0 且 `loggedIn: true` 是已登录，退出 1 且 `false` 是未登录，其余算状态不明，账号保留上次的状态。这种登录没有订阅额度可读，状态栏只显示图标。core 只继承桌面端启动时的环境，只 export 在 `.zshrc` 里的变量 Agent 拿不到，检测也如实报未登录；Cursor 使用 CLI 的 `about --format json`。找不到 Git、支持的 Agent 一个都没装或都没登录时，左侧列表上方会有一条红色提醒：Agent 的问题点开是 设置 → 外部智能体，Git 的问题点开是 设置 → 更新。macOS 上没装开发者工具时 `/usr/bin/git` 只是个占位程序，运行它会提示安装开发者工具，所以检测不运行它：`xcode-select -p` 给出的开发者目录里没有 `usr/bin/git` 时，Git 算没找到。「外部智能体」里所有 Agent 都在一处，分三组：「已安装」的每个显示版本、状态和启用开关：已登录的是「已就绪」，没登录的是「需登录」并给出登录命令，问不了版本的是「需检查」，登录状态不明的不显示状态；安装来源、路径和更新检查收在「详情」里；「可安装」是 Antumi 能运行但这台电脑没装的，打开设置时是展开的，已经装了某个 Agent 时仍可收起；一个都没装时直接列出。里面变灰并给出安装命令，能一键「在终端安装」的把命令收进「详情」；Antumi 自己下载运行时的（Antigravity）按 descriptor 的 `environment.missing` 说明要下载什么，不说成装 CLI；「暂未支持」见下段。命令都可以直接复制，装好或登录后点「重新检测」。「更新」里的 Git 一行显示版本和路径，没装时给出安装命令。只装一个 Agent 不算问题：新建任务和新会话只列出装了的，默认选最近一次新建任务或会话时选的 Agent（小助手、任务聊天、群聊和团队成员、定时运行不算），它不在时只装一个就用那一个，否则留空；没装的不能移交过去；已有任务选的 Agent 不在时仍然显示，标为「未安装」。「外部智能体」底部可以展开 core 找命令用的目录：装在别处的，把它所在的目录加进登录 shell 的 PATH，再重启 Antumi（打包的 App 启动 core 时用的就是登录 shell 的 PATH）。Windows 上 npm、pnpm、Volta 装的 CLI 是 `.cmd` 垫片，core 读出它要运行的程序再问版本（见下文「Windows」）；认不出的垫片只能看到装没装。

环境检查可选返回 `authSource`：Claude Code 按 `auth status` 的实际认证方式识别（无法确认时保留原状态），Codex 按正在使用的原生配置识别。桌面端据此区分「登录账号」与「本机服务商配置」，不接收 Key；旧后端不带该字段时仍显示通用就绪状态。服务商选择器的空值表示「本机配置」，也适用于 CC Switch 已写入 CLI 的配置；只有选择 Antumi 服务商才覆盖连接。

设置 → 外部智能体里的「暂未支持」显示 Antumi 认识、但尚未接入聊天的 Agent：从 core 当前的 PATH 查找已知 CLI，并在 macOS 的 `/Applications` 和 `~/Applications` 查找已知应用。Cursor 已支持聊天，应用和 CLI 会合并进「已安装」或「可安装」的一项；只安装编辑器仍需另外安装 CLI。找到 CLI 后会限时执行 `--version`，分别显示命令已响应、版本检测失败或 Windows 命令垫片认不出、无法直接验证；这不检查登录，也不代表 Antumi 已支持该 CLI 的聊天协议。每 5 分钟自动复查，也能手动「重新检测」；新增 PATH 目录仍需重启 Antumi，才能让 core 和 daemon 都用到它。未接入的 Agent 标为「暂未支持」，不能选来运行任务或会话。尚未接入的产品在 `packages/core/src/environment-check.ts` 的发现清单里登记可辨认的命令或应用名；已接入的 Agent 由它的 adapter 声明（见「新增 Agent」）。

### Windows 上启动 Agent

Agent 的命令从不经过 shell，Windows 上也一样，而 npm、pnpm 装的 `claude`、`codex`、`npx` 在 Windows 上是 `.cmd` 垫片，`child_process` 只能经 cmd.exe 运行它，cmd 又会把参数重新切一遍。所以 daemon 和 core 启动命令前都走 `protocol/node` 的 `planLaunch`：按 PATHEXT 找到文件（不先试无扩展名的那个，那是 npm 给 sh 写的脚本）；是认得的 npm / pnpm 垫片，就读出它要运行的东西，直接起 `node.exe <脚本>` 或它包着的 `.exe`，pnpm 加的 `NODE_PATH` 照样加上；Volta 的垫片（`volta run %~n0 %*`）起 PATH 上的 `volta.exe run <名字>`；旁边有同名 `.ps1` 的（Cursor 的安装方式）用 `powershell -File` 运行；都不是就报 `command-needs-shell`，不退回 cmd。识别规则参照 Orca 的同名实现，认不全就拒绝，宁可不启动也不运行错的程序。

打包的 App 启动 Antumi 自己的 MCP 服务时，`ELECTRON_RUN_AS_NODE=1` 写在服务器配置的 env 里（Claude 的 `--mcp-config`、Codex 的 `mcp_servers.*.env`、ACP 的 `mcpServers[].env`），不再借 `/usr/bin/env`。Claude 的只读围栏和读取授权在 Windows 上按 Claude 的写法转换路径：`C:\Users\me` 写成 `//c/Users/me`。

### Agent 并发


设置 → 运行 可以限制同时运行的 Agent 进程总数（默认 20）和每款 Agent 的进程数（默认各 6）。聊天、任务、规划共用额度；等待你批准的 Agent 也占额度，终端面板和内置浏览器不占。调低上限不会结束已运行的进程。额度满时要启动新进程，core 结束空闲的进程腾出名额（`ConversationService.room`），空闲最久的先结束；上限调得比正在跑的少好几个时，一次结束到够为止，不用等 30 分钟的空闲回收：空闲的意思同下文（没有回合在跑、没有后台命令、没有等你处理的请求、没有排队的消息），也不动正在启动或已为下一条消息准备好的进程。满的是某款 Agent 自己的上限时只结束这款的。有这样的进程可结束时，查额度（`capacityAvailable`）就算有额度，启动时先占住名额再结束它，两个同时启动的不会算上同一个。被结束的会话下次发消息时接着同一个会话启动。服务（定时、委派、例程、任务等）查额度也一样。手动启动超过上限时会提示等待或预约；预约保存在 core 中，额度满时留在等待队列，不消耗失败重试次数，有会话结束便再次尝试。正在运行的进程由 daemon 持有，core 重启后会重新接管并计入额度。

**线程数与 pids 限额**：`host-limits.ts` 在 core 加载时读一次 Linux 的 `/proc/self/limits` 中 `Max processes` 和 cgroup（含各级祖先）的 `pids.max`，任一有限限额不超过 1024 时认为主机受 pids 限额约束。此时 Codex 的所有启动路径（普通会话、锁定会话、quick 和 warmup）都带 `TOKIO_WORKER_THREADS=2`、`RAYON_NUM_THREADS=2`，避免每个对话的空闲 worker 按 CPU 数占满额度；其他主机保持 Codex 默认值。受限主机上 Codex 执行的 shell 命令会继承这两个变量，里面运行的 Tokio/Rayon 程序也会少用线程。Antumi 启动自己的 MCP 服务时，Node 固定带 `--v8-pool-size=1`、`--disable-sigusr1` 和 `UV_THREADPOOL_SIZE=2`（`mcp-command.ts`，需要 Node ≥ 22.14）；`mcp-main --run` 启动用户自己的 MCP 服务器时不继承 `UV_THREADPOOL_SIZE`（`user-mcp-launch.ts` 的 `serverEnv`）。


**额度用完后自动继续**（`UsageLimitResumes`）：一轮撞上额度后，core 排一次续跑，额度恢复（或换到有额度的账号）就发「继续」。不知道什么时候恢复时（服务商通常不说），第一次立即续跑，续跑后 2 分钟内又撞上就等 15 分钟再试。连续撞上额度、中间没有一轮跑完的，第 4 次起不再自动续跑：续跑任务记为 `auto-continue-stopped`，卡片标出 `autoContinueStopped`、取消勾选，用户可以「立即重试」（为这一次新建续跑并马上发出）或重新勾选。一轮跑完、用户自己发消息或停止、重新勾选，都会让计数从头开始；计数只在内存里，core 重启后也从头算。
### 页面与关闭

主区域一次显示一个页面。总览是兜底页：启动时打开，本身没有关闭按钮，别的页面关闭后都回到这里；只有任务例外，它回任务看板。规则在 `core-store.ts` 的 `openOverview()`，页面的关闭都调用它，任务的关闭走 `selectTask(null)`。

| 关闭的页面 | 关闭后 |
|---|---|
| 总览 | 无关闭按钮 |
| 收件箱（重连后已没有在用的收件箱时也算关闭） | 总览 |
| 例行任务 / 预约 | 总览 |
| Worktree 管理 | 总览 |
| 会话、新建页（单人会话或群聊讨论） | 总览 |
| 群聊 | 总览 |
| 团队 | 总览 |
| 任务（任务详情页按 Esc 也算；任务会话和普通会话一样，不随 Esc 关闭） | 任务看板 |
| 设置 | 打开前所在的页面：它盖在整个界面上，不算主区域的页面 |

### 界面语言

设置 → 外观 → 界面语言支持「跟随系统 / 简体中文 / English」，保存在桌面端 `antumi.preferences.language`，默认跟随系统：`zh-*` 使用简体中文，其他系统使用英语。切换即时生效，通过 storage 事件同步其他窗口和独立审批窗口；原生菜单与文件选择器的应用标题通过 desktop IPC 跟随，操作系统自带控件仍按系统语言显示。它与 Agent 回复、提示词和回复翻译设置独立，不改用户内容或历史数据。

侧栏顶部的「收件箱」在装了提供来源的插件后显示（`sidebar-entries.ts` 的 `inboxLocked`），「定时」在 core 支持时一直显示。Git 在底栏，紧挨「文件」。

侧栏的「会话」列表同时列出普通会话和群聊（`conversation-list-items.ts`，纯函数，有单测）：两种条目按同一套规则置顶、排序、分组和计数，操作按种类分开。按项目分组时群聊归到它的第一个项目；按 Agent 分组时群聊自成「群聊」一组，排在各 Agent 之后；按运行状态分组时，群聊在讨论中（含暂停中）或有成员在发言、等确认就算「运行中」。群聊行显示群聊标记、成员的 Agent 标记和进度，点开是群聊页；不能拖进分屏、没有悬停预览，紧凑密度下这些信息放进提示文字。视图菜单的「显示」可以只看会话或只看群聊（偏好 `conversationKinds`），这时列表头下方有一枚标签，点 × 恢复全部；core 不支持群聊时不提供这一项。归档统一由「显示已归档」控制。按内容搜索只搜普通会话的消息，群聊按标题和项目匹配。旧版本单独的群聊栏目和它的两个开关在第一次启动时迁移一次：隐藏过群聊栏目的，筛选设为「仅会话」；两个「显示已归档」任一打开过，合并后的开关就打开。⌘K 的「会话」也能搜到群聊（标题、项目），不输入时最近列表里也有。

界面文案集中在 desktop 的 `shared/messages.ts`，使用语义键与命名参数；普通文本走 `t`，带行内 React 元素的句子走 `tr`，英语计数使用 `one / other` 复数形式。模块级展示表通过 `localized` 按当前语言缓存，React 根节点订阅语言，涉及展示文字的 memo 包含语言依赖。CodeMirror 只重配文字，不重建编辑器，保留草稿、选择和撤销历史。

Agent 描述符可提供英语展示文本，客户端传入语言读取，执行规则不变。来源设置及登录提示可附加 `translations.en`（包括选项、链接、提示和重试错误），core 只验证和传递；缺少翻译时使用原字符串，旧客户端忽略这些可选字段。

### 聊天界面


会话和任务都在 Antumi 的聊天界面里和 Agent 对话；任务怎么走见「开始任务」。点「＋」会打开一个新会话页面：在中间选 Agent，在输入框上方选项目，在输入框下方选起始的权限模式（「自动判断」要等 Agent 启动后按模型提供）、模型和推理强度（列表取自这个 Agent 最近一次聊天报出的模型；从没用它聊过时，Antumi 会先问一下 CLI，约一秒），发出第一条消息时才创建会话并启动 Agent。在这页改过的权限模式、模型和推理强度按 Agent 记在本机偏好（`draftChoices`），下次新建默认用它们；模型不在列表里了就回到默认，走模型服务或用了智能体时不记也不用。

新建页顶部可以在「单人会话」和「群聊讨论」之间切换，Agent 下方的「邀请其他 Agent 一起讨论」也会切过去（core 支持群聊时才有）。切换带上已写的文字和项目，单人会话选的 Agent、服务商和模型成为群聊的第一个成员；每位群聊成员可以单独选择自己的账号或一个服务它的模型服务商，选择在成员会话创建后固定，路由失效和恢复沿用普通会话的规则（`discussion-model-providers`）。正在分析收件箱事项或用了智能体时不能切到群聊。群聊不带图片：已添加的图片留在单人会话的草稿里，切回来还在。群聊的成员和设置在 App 运行期间保留，来回切换不丢，开始讨论后清空。群聊的「同成员新建」也打开这一页，预填成员、项目和设置（`DraftModeSwitch`、`DiscussionDraft`，状态在 `conversationDraftMode`）。

**群聊成员可以是智能体**（core 声明 `discussion-profiles`）：新建群聊、群聊配置和中途「添加成员」的每一行前面多一个「智能体」选择，「单独配置成员」照现在的样子拼，或选一个已保存的智能体（`DiscussionMemberFields.profileId`）。能选的是还在、没归档、不是只接聊天平台的（`checkDiscussionProfile`，只读和只协调的都行，群聊只讨论）；同一个智能体在一场群聊里只出现一次（`repeatedDiscussionProfile`），选单里不列别的成员已选的。选了之后名字、外部智能体、模型、服务商和推理强度都取智能体的，那一行显示成只读的一行字，名字不能改；立场照旧可以另填；权限模式仍可选，没选时从用户给智能体设的模式起（`heldMode`），core 对没传模式的成员也这样取。core 在加入那一刻解析（`DiscussionService.resolveMember`，用 `discussionMemberOf` 盖掉客户端传来的那几项），存下 `discussion_members.profile_id`，成员会话带着这个智能体创建，所以有它的工作指令、记忆、技能和 MCP（仍按群聊只读过滤），关掉外部智能体自带的记忆；之后改智能体只影响下一场。找不到、已归档、只接聊天平台的以 `discussion-member-profile-<原因>` 拒绝，重复的以 `discussion-member-profile-taken` 拒绝。群聊规则对这样的成员多一句：工作指令里要求改文件、派活或提交的部分在讨论里不适用。群聊配置存 `profileId`，「从历史群聊另存」也带上；用配置开群聊时按智能体当时的样子显示（`memberAsJoining`），智能体后来不能参加的，那一行标红，换掉或改成单独配置之前不能开始。群聊页、列表、预览和配置卡片上，这样的成员显示智能体的头像（`DiscussionMemberMark`），智能体删了退回外部智能体的图标。旧 core 不显示这个选择；手机端只看群聊，不变。

输入框里可以粘贴、拖入图片，或点输入框下方的「＋」选「添加图片」（PNG、JPEG、GIF、WebP，一条消息最多 10 张，上传后先显示缩略图，发送时一起发出）：Claude Code 在消息里直接收到图片，Codex 收到图片文件的路径，Cursor 在 ACP 声明支持图片时收到图片内容；超过 4MB 的大图会先缩到 2000px 以内，Claude Code 只接受 5MB 以内的图片。排队的消息也带着图片。发出的图片显示在自己的消息里，点开可以放大；图片和任务附件存在同一个 `~/.antumi/attachments/` 里，移交给另一个 Agent 时它只知道那条消息附了几张图片。

**附件清理**（`core/src/attachment-sweep.ts`）：附件库按内容哈希存图片，同一张只存一份，所以不能随某一处删除就删文件。一张图有没有人用，看 core 保存的东西里有没有提到它的 id：数据库每张表的每一列（用 SQL 逐行读，不按文件扫：删掉的行还留在页里，会让被删任务的图片永远留着），以及每个会话的 `stages`、`wire`、`handoffs` 日志（工作区和 MCP 配置不读）。客户端草稿里还没发出的图片 core 看不到，所以只清一段时间没人碰过的：手动清理（设置 → 通用 → 存储，`attachments.usage` / `attachments.sweep`）要一周，删除会话或任务后顺带清它用过的图片要一小时；同一张图再次存入会刷新文件时间。删除会话时，先读出它的日志提到哪些图片再删日志，删完在后台清掉别处都不再提到的；粘贴的长文本目录（`attachments/pasted/<会话>`）随会话一起删，手动清理也会删掉已不存在的会话留下的。在一份 2.1GB 日志、1925 张图片的数据上统计一次约 7 秒。

**分屏**

两条会话可以并排：会话右键「在右侧分屏打开」、⌘ 点击会话，或把会话从侧栏拖到正在看的会话右半边。前面那一列（当前列）就是 `selectedConversationId`，侧栏高亮、终端引用、检查器都跟着它；另一列只是还在屏幕上。两列各是一个完整的 `ConversationView`，包在 `ConversationPaneContext` 里：只有当前列响应 ⌘F 这类聊天快捷键，另一列的输入框折成一行「回复这一列…」（输入框本身仍挂着，草稿不丢），等待批准的卡片照常显示、可以直接回答。检查器只有一个，放在最右边，标着它属于哪一列。点一列、在里面打字或按 ⌘1 / ⌘2 把它换到前面；⌘\ 退出分屏，再按一次把上次那一对按原来的左右找回来；关掉一列就剩另一列。两列都在屏幕上，所以哪一列跑完都不算未读。

规则在 `conversation-split.ts`（纯函数，有单测）：从侧栏选另一条会话时，它替换当前列；从总览、任务等别处选会话，分屏收起；两列的会话存在偏好里（`splitPanes`），重启后选中其中一条就恢复分屏。只有普通会话能分屏，任务聊天、小助手、群聊和团队成员、定时运行、已归档的不行（`canSplit`）。每列至少要 400px，放不下两列（比如开着检查器的窄窗口）时只显示当前列，另一列从侧栏或 ⌘1 / ⌘2 切过去。

**小助手**

普通会话和任务聊天可划词后右键「交给小助手」，唤起一段独立对话：选中文字先放进小助手输入框上方的引用，第一条消息发送时才创建小助手并启动 Agent（还没有小助手时，引用和草稿记在 `helper:<父会话 id>` 下）。不选文字右键是「打开小助手」，快捷键 ⌘I / Ctrl+I（`toggle-helper`，可在「设置 → 快捷键」改）打开当前会话或当前任务聊天的小助手，已经在看时收起检查器。能有小助手的会话，检查器总有「小助手」标签：已有小助手时排第一，还没有时排最后，不会自己抢走检查器默认打开的标签；已有委派记录时显示「委派」标签；记录首次到达后自动显示，任务和普通会话遵循相同规则。小助手沿用父会话的 Agent、工作目录和项目（任务聊天用当前 worktree），模型默认来自设置里的「轻量任务用的模型」，未指定时用 `quickModel`。紧凑聊天显示右侧用户气泡、无 Agent 标题的回复和可展开的「处理了 N 秒」；回复能引用回主会话。

新建小助手时可以勾选「带上主会话上下文」（记住上次的选择，默认不带；core 声明 `helper-context` 才显示）。勾了，`conversations.create` 带 `helperContext`，core 在创建时把父会话最近的可见消息（最多 60 条、约 4 万字，从最新往前取，超出的那条留结尾）写进小助手自己的 `handoffs/main-context.md`；小助手的第一条消息按移交的格式发出，让 Agent 先读这个文件，文件加进它可直接读的路径。只在小助手还没有任何消息时这样做，后面的消息照常发；聊天里那条消息标着「带主会话上下文」。主会话的会话和上下文都不受影响。

`Conversation.helperOf` / SQLite 的 `helper_of` 记录父会话，唯一索引保证一个父会话只有一条小助手。core 验证父会话存在且为普通或任务会话，拒绝群聊成员、团队成员、定时会话、小助手和已归档会话；标题固定为「小助手」。权限模式可以在小助手输入框里选，默认 `ask`，可选 Agent 新会话能用的模式里除 plan 以外的任何一个，包括 bypass（`helperAllowsMode`：小助手做的是小事，不需要先规划），core 在创建、切换模式和回答批准时都会检查；不提供持续授权、移交或无人值守执行。推理强度和模型一起选，所选模型没有推理强度（如 Claude 的 Haiku）时不显示。小助手持久化到清空（`conversations.delete`），删除或归档父会话时一起删除，项目文件保留。

小助手不进入会话列表、全文搜索、未读和全局待处理/通知/请求弹窗/总览；它通过 `conversations.helper { id: 父会话 }` 恢复，等待批准只在小助手标签和父会话检查器按钮上亮点。`listAll()`、git 忙碌判断和 Agent 并发计数仍包含它。协议通过 `conversation-helper` feature 控制入口，老 core 没有这个标签。

会话不需要「停止」：发消息就会接着聊，状态只有运行中、等待确认和空闲。Agent 空闲 30 分钟后（没有回合在跑、没有后台命令或子 Agent 在跑、没有等你处理的请求、没有排队的消息），Antumi 会结束它的进程，下次发消息时再接着同一个会话启动，这一次要多等几秒。运行数量满了、又要启动新的 Agent 时，空闲的进程不等 30 分钟就会被结束（见「Agent 并发」）。进程异常退出时，会话显示「异常退出」，发消息会重新启动它。

Claude Code 以 `claude -p --input-format stream-json --output-format stream-json` 运行，Codex 以 `codex app-server` 运行，Cursor 以 `cursor-agent acp` 或 `agent acp` 运行，OpenCode 以 `opencode acp` 运行，Pi 以 `pi --mode rpc` 运行。它们由 daemon 托管：关闭窗口、重启 core 都不会中断 Agent，core 重启后会接着读它的输出，没回答的确认请求也还在。

- **显示**：Markdown 格式的回复；工具调用卡片，包括命令和输出、文件改动的 diff；每个回合是完成、中断还是失败。等你处理的确认请求、提问和计划固定在输入框上方，不会被滚走：确认请求可以允许、本会话都允许或拒绝（可以附一句理由告诉 Agent）。输入框上方还有项目里未提交的改动（点开检查器）和 Agent 的待办进度，↑ 跳回你的上一条消息。
- **输出速度**：各驱动不报速度，只在自己已有的流式处理里记一次「这次请求还在写」（`turn-requests.ts` 的 `recordOutput`，工具输入的片段另走 `recordToolOutput`），统计在共享层完成，所以换 Agent 不用改测速。运行中的回合在底部工作状态行里显示已用时间、已写出的 token 数和实时输出速度，两者 2 秒刷新一次：token 数取 Agent 上报的用量与屏幕文字估算里较大的一个，所以上报滞后的 Agent 不会掉数，估算只在没有上报时兜底。速度只按屏幕文字估（`output-speed.ts` 的 `WorkingOutput`）：上报是一段一段到的（Claude 在每个内容块结束时、Codex 在每次请求结束时），按它算会把整段工具输入当成最后一瞬写出，冲出几千 tokens/s 的尖峰。估算的口径是一个汉字、假名或谚文字符算一个 token，四个拉丁字母算一个，所以前头标 `≈`；它只算最近 3 秒内新写出的 token，停写超过 2 秒就不显示。回合结束后，这一轮的摘要在首字耗时和正文输出速度之外再汇总一条平均输出速度：分子是各次请求报出的输出 token（含思考），分母是它们实际在写的时长（请求上的 `generationMs`，从写出第一个字到最后一次写出，不含等首字的时间）之和。只有既报了 token 又记了输出流时长的请求算进来，一个都没有的回合不显示平均速度，更早没记这个时长的记录也一样，不再退回整轮的 `turn.usage.output` ÷ `turn.durationMs`。工具调用输入没有流式事件的适配器（Codex、ACP、ZCode）说不出工具输入是何时写的，这类请求就不带 `generationMs`，免得把等工具的时间算成写；Claude 和 Pi 看得见工具输入的流式片段，所以带工具调用的请求照样计入。ACP 报出的输出 token 含思考部分，与回合用量同一口径，是有意的。
- **回复里的链接和图片**：网页链接（`http://`、`https://`）用系统浏览器打开。本机文件链接和行内代码中的文件名，点击后在右侧的文件面板中打开；支持多个标签、代码高亮、行号定位、搜索、自动换行、调宽和最大化。Markdown 显示源码，超过 2 MiB 或非 UTF-8 文本的文件会说明无法预览。图片文件（PNG、JPEG、GIF、WebP、SVG）仍显示缩略图，点开放大；网络图片不加载，只显示链接。连接旧版 core 时，文件点击仍在文件管理器中定位。
- **文件面板**：右侧工具栏的「文件」面板（状态栏按钮或 <kbd>⌘</kbd> <kbd>E</kbd>）浏览和编辑当前会话或任务所在的那份代码：会话的项目目录、任务的 worktree，头部写明项目名和分支，切换会话时跟着换。没有会话时（总览等页面），或想看别的项目，可在头部选择最近用过的项目主目录；所选只在看同一个会话或页面时有效，换走就回到跟随。打开的文件按目录记录，同一 worktree 上的几个会话共用一组标签。<kbd>⌘</kbd> <kbd>P</kbd> 按名称在这些目录里查找文件（`projects.searchFiles`），在面板中打开。面板和检查器、终端、端口占同一侧，打开一个会收起另一个。`files.*` 方法除会话 id 外也接受目录列表 `roots`（core 声明 `project-files`），旧 core 只能浏览带会话的目录。
- **Agent 展示的文件**：Agent 调 Antumi MCP 的 `show_preview`，传一个文件（`path`）或一组（`files`，每个带一句说明，最多 24 个，可选 `layout`：`compare` 并排、`tabs` 页签、`grid` 网格）。布局按 `previewLayout`（protocol）定：有 HTML 时只能是页签，并排最多 4 张，不指定时 2 张并排、3–4 张页签、更多是网格；Agent 要的布局放不下时改用合适的，并在结果里说明。同一轮里接连的几次单个调用，聊天里合成一组（`chatBlocks` 的 `previews` 块）。

  `show_preview` 与 Codex 交互预览均由 core 检查会话的工作区、项目、参考目录、独立产物目录和对应的 Codex 可视化目录。产物目录在 Antumi 的会话数据目录中，路径随工具说明提供。聊天卡片可在用户确认后为当前会话授权一个外部文件，授权在 core 重启后失效。桌面端通过每张卡片独立的 `antumi-agent-preview://` 来源读取主文件和资源，每次读取都经 core 校验；授权的外部页面只读取所选文件。旧 core 用原有预览协议。

  HTML 文件预览会在原页面脚本之前注入媒体交互限制（`main/preview-html.ts`），不修改磁盘上的文件。未在预览内真实点击或按键时，移除 `<video>` / `<audio>` 的 `autoplay` 并拒绝脚本的 `play()`，原生自动播放也会暂停，包含静音媒体；悬停和脚本合成的点击不解锁。重新载入页面或进入会话后重新要求交互，HTML 的标准模式和已有脚本仍保留。
- **Codex 交互预览**：只在 descriptor 声明 `inlineVisualizations: codex` 的阶段回复里识别独占一行的 visualize 内容标记和 `::codex-inline-vis` 指令；代码示例保留原文，流式末尾未闭合的引用暂时隐藏。新 RPC `visualizations.read` 绑定会话与阶段，core 校验文件名、绝对路径、目录边界、符号链接和 5,000,000 字节上限；旧式裸文件名只在该 Codex 原生线程的可视化目录查找。项目中的片段由 core 读取，不要求桌面端与 core 在同一台机器。
  桌面端补上基础样式、主题、Lucide、轮播、页签和 Tweak 绑定，再把文档注册到 `antumi-visualization://` 的临时内存页面。主进程只保存和提供页面，不处理会话或读文件；页面按渲染进程归属释放。iframe 只有 `allow-scripts`，使用独立 CSP，资源限指定 CDN，不能访问本机网络、应用接口、其他框架或自行导航。普通 `antumi-preview` 策略不变。状态快照最多 16 KiB，按会话、阶段和路径保存在桌面端；预览发起后续消息须经用户确认。支持方案切换、参数调整、主题同步、自动高度、展开和刷新，不提供任意工具调用或下载桥接。
- **聊天右键菜单**：选中文字可复制选区，未选中时可复制所在消息或工具内容，工具输出复制完整原文；代码块和网页链接各有复制操作。文件右键可预览、复制绝对／项目相对路径、在文件管理器中定位，以及用系统默认应用打开；系统打开只在选择该菜单项时发生。文件标签和滚动位置按会话分别保留在当前窗口，重启后不恢复。
- **当前聊天搜索**：普通会话、任务聊天和群聊按 ⌘/Ctrl+F 打开搜索栏，匹配文字高亮，Enter / Shift+Enter 切换结果，Esc 关闭（不会中断 Agent）。输入搜索词时临时展开折叠内容并读取更早的聊天页，关闭或清空后恢复原有折叠状态；切换聊天会清空搜索。检查器、终端和弹窗的快捷键不被接管。
- **下一步建议**：Claude Code 回复完后，输入框里用灰字显示它预测的你下一句话，按 Tab 或 → 填入，直接打字就忽略。生成建议要再发一次简短请求（复用对话缓存，花费很少，但计入用量），在 设置 → 外部智能体 →「回合结束后建议下一步」里可以关掉。Codex 没有这个功能。
- **会话标题**：设置 → 会话 →「会话标题命名」默认「首轮总结」（第一轮成功完成后生成一次），也可选「每轮更新」（每轮成功完成后概括最新一轮主题）或「关闭」（沿用首条用户消息）。后台复用同一 Agent 的轻量任务模型，独立请求、不进主会话上下文，每次计入用量；失败保留原名。手动重命名始终锁定优先，任务、定时、群聊成员、小助手等固定标题不变。模式从之后完成的回合生效，不补跑旧记录；回合水位与轮数持久化，恢复历史不重复请求，旧结果不覆盖新标题，生成标题不改变列表的最近活动排序。
- **后台命令**：Claude Code 和 Codex 有，Cursor（ACP，Antumi 不提供终端能力）没有。Claude Code 是 `run_in_background`，靠 CLI 的 `task_started` / `task_notification`。Codex 是 unified exec（0.160.1 实测，默认开启）：命令带着短的 yield 返回、进程留在它的会话里，`commandExecution` 条目在回合完成后仍是 `inProgress`，输出照常流过来，进程退出时才 `item/completed`（录制样本 `codex-unified-exec.jsonl`）；Antumi 把回合完成时还在跑的命令记为后台命令，并且这期间不算空闲，否则空闲 30 分钟结束进程时会把它一起带走。Codex 不报时长上限，也不在命令结束后自己开一轮。模型用 `nohup … &` 自己脱离出去的进程，Codex 和 Antumi 都看不到。命令留在后台时，对话底部那行写出它是什么，几件时能点开列表跳过去（见 DESIGN.md）。Agent 给了 `timeout` 时，它就是这条后台命令的时长上限（Claude Code 2.1.288 实测：`timeout` 15 秒的命令正好 15 秒后被停掉），记为 `backgroundLimitMs`；没给时 CLI 有默认上限（实际观察到 30 分钟），但 CLI 不报这个数，所以不显示。CLI 停掉命令时状态都是 `stopped`：到上限的摘要写「…reaching its background time limit」，Agent 用 TaskStop 停的和会话结束时带走的只写命令本身，Antumi 据此只把前者记为 `stopReason: 'timeLimit'`（录制样本 `claude-background-limit.jsonl`）。
- **停止单个后台任务**：后台命令和 Claude Code 的后台子 Agent 在跑时，对话底部那行、它的列表和命令卡片上有「停止」，只停这一件，不碰回合（`conversations.stopBackground`，条目带 `stoppable`）。Claude Code 用 `stop_task` 控制请求按任务 id 停；Antumi 在 `initialize` 里声明 `perTaskStopAffordance`，CLI 因此在用户停回合时不再连带停掉后台子 Agent。停掉后报 `task_notification` 状态 `stopped`、摘要只有命令本身，不另开一轮（2.1.288 实测，录制样本 `claude-background-stop.jsonl`）。Codex 用实验接口 `thread/backgroundTerminals/terminate`，按 `commandExecution` 条目里的 `processId` 停，返回 `{terminated: true}` 后条目以 `failed`、退出码 -1 结束（0.160.1 实测，录制样本 `codex-background-stop.jsonl`）。要批准的命令在批准前就发了 `item/started`，`processId` 为空，之后也不补；这时驱动发一次实验接口 `thread/backgroundTerminals/list`，按 `itemId` 对上进程号再标 `stoppable`，每条命令只问一次（0.160.1 实测，`codex-background-approved-stop.jsonl`）。两边都记为 `stopReason: 'user'`，显示「已手动停止」，不算失败。子 Agent 的审批（`can_use_tool` 带 `agent_id`，值为这个子 Agent 的 task id）和它的工作一样不随回合结束作废：后台子 Agent 在回合结束后仍可等你批准，会话照旧算作等你（`activity()`），请求留在输入框上方和总览，同时算作回合之间（`betweenTurns`），新消息照常开始下一轮；主线程和前台子 Agent 的请求随回合结束记为已取消，后台子 Agent 结束时它没回答的请求也作废，停回合不替后台子 Agent 拒绝。
- **发消息**：Enter 发送，Shift+Enter 换行，Esc 或输入框右下角的按钮中断当前回合。Agent 处理时按 Enter，消息会排到这个回合结束后再发（再写一条会接在后面），发出前可以编辑或取消；回合被中断或失败时它不会自动发出，等你决定发还是不发。
- **权限模式、模型和推理强度**：在输入框下方切换。Claude Code 有逐项确认、自动接受编辑、规划和自动判断（模型支持时）；Codex 有逐项确认（`untrusted` 审批）、自动（`on-request` 审批加 `workspace-write` 沙箱，并且允许联网，和 Claude Code 一致）、规划（Codex 自己的 plan 模式，配 `read-only` 沙箱）和只读（`read-only` 沙箱）。权限模式随时可换，模型和推理强度要等回合结束。会话沿用它最后所处的权限模式（比如按计划执行后的「自动接受编辑」），以及你选过的模型和推理强度；Agent 进程不在时也可以改，下次发消息启动时生效。Codex 不继承 `config.toml` 里的审批和沙箱设置，会话的其他项目作为可写目录。
- **Cursor**：需要已登录且支持 ACP 的 CLI，最低接受版本为 `2026.10.01`，已实测 `2026.10.01-e373342`。先按官方说明安装 CLI 并运行 `agent login`，再「重新检测」。提供原生 Agent / Plan / Ask；模型与模型对应的推理强度来自 CLI 实时接口。Ask / Plan 是 Cursor 的原生行为，不代表 Antumi 提供操作系统沙箱；不提供自动接受编辑、全部放行或无人值守预约与例程；用量按月轮询（`DashboardService`），运行中没有实时上报。Antumi MCP 通过 `session/new` / `session/load` 的 `mcpServers` 逐会话注入，不改项目或用户的 MCP 配置；未成功加载时启动会明确失败。发出消息后 30 秒还没有任何事件，聊天里提示「还没有回应」并给出「停止并重试」；60 秒仍没有就停止这一轮（先取消，再按宽限结束进程），只提供「重新连接并重试」，不自动重发。Cursor 只在一轮有了进展后才保存会话，所以这样停下的会话 `session/load` 会报不存在：这时改用 `session/new` 开新会话，之前的记录按移交带过去，没得到回答的那条不带（重试会再发它）。仅规划阶段的 Antumi MCP 只提供读取工具（外加待办，见「待办」）。
- **OpenCode**：需要 OpenCode 2.x（1.x 的配置格式不同，显示为需要升级），已对照 2.1.1 的 ACP 源码实现。它没有自己的账号，能不能回答取决于 `opencode auth login` 配过的模型服务商，所以不检查登录。权限模式就是它的 primary agent：逐项确认对应 Build，规划对应 Plan；自动、只读和全部放行对应 Antumi 启动时加的 `antumi-auto`（项目内编辑、跑命令直接做，访问项目外和读 `.env` 直接拒绝而不是问：OpenCode 一被拒绝请求就结束整个回合，按规则拒绝则只是工具报错、接着做，无人值守的运行因此不会被请求打断）、`antumi-readonly`（拒绝编辑，运行命令和访问项目外前先问；OpenCode 自带的 Plan 只拦编辑，仍能跑 shell）和 `antumi-bypass`（什么都放行，只在设置允许全部放行、且不是规划或只读阶段时才加）。OpenCode 的 agent 默认什么工具都放行，Build 不会弹审批卡，除非用户在自己的 OpenCode 配置里设了 `ask`；所以 Antumi MCP 的终端命令由 Antumi 在聊天里确认（`mcpApproval: 'antumi'`）。模型和推理强度来自会话的 config options，模型 id 是 `provider/model`；还没聊过时先通过 `opencode api --standalone GET /api/model` 获取启用的模型（`opencode models` 会列出所有服务商的所有模型）。如果接口没有返回可用模型，就用内存数据库启动临时 ACP 会话，等服务商加载后读取模型列表、默认模型和推理强度。你拒绝请求时，它不带理由地结束这一轮，所以理由作为下一条消息发过去（`denialAsMessage`）。附加项目和可写的知识库走 ACP 的 `additionalDirectories`，用户 MCP 走 `mcpServers`；加的这几个 agent、技能 bundle 和 Antumi 自己的 MCP 服务写进 `OPENCODE_CONFIG_CONTENT`（2.x 的格式，服务器在 `mcp.servers` 下），只对这个进程生效，不改用户的 `opencode.json`。Antumi MCP 不走 `session/new`，因为 OpenCode 2 默认把 MCP 工具收进 Code Mode（模型写一段调用 `tools.<服务器>.<工具>()` 的 `execute` 脚本），聊天里就认不出预览、截图这些 Antumi 工具；只有配置里能给服务器设 `codemode: false`，这时工具名是 `<服务器>_<工具>`，dialect 按 ACP 的 `name` 把 `antumi_x` 认成 `antumi.x`（`AcpDialect.ownMcpOnCommand`）。配置里的服务器和会话并行加载，第一条消息可能赶在工具注册之前：服务器带 `--ready-on-list`，在 OpenCode 列出工具后写 ready 文件，阶段等它出现、再等 1.5 秒让 OpenCode 收进工具（它防抖 100ms 后重载，实测不到 1 秒），之后才发第一条消息。可以定时和例行运行，但读不到它的额度，所以「自动选择 Agent」的例行任务不会选它。它的 `session/fork` 只能复制整个会话：从最新一轮分叉时原生 fork，从更早的消息分叉时按可见记录开新会话。不接它的表单提问（它会让模型自己说明假设后继续）；子 Agent 的工具调用带着子会话标题前缀显示在父会话里。它只把去掉首尾空白后以 `/` 开头的消息当作自己的命令（如 `/compact`），所以 `AcpDriver` 把启动说明拼在进程里第一条不以 `/` 开头的消息前，命令原样发出（对所有 ACP Agent 都这样；被标成按字面发送的消息不算命令；说明发没发过从日志里的出站消息算出）。压缩时它发 `session_info_update`，`_meta["opencode/compaction"]` 报 started、completed 或 failed：开始时显示「正在压缩上下文」，完成时插一条「对话上下文已压缩」（按 `messageId` 去重），停下的（`aborted`、`compaction.interrupted`）不提示，其余失败给警告；`session/load` 重放的旧压缩不显示也不进日志。导入的 OpenCode 历史还不显示压缩。
- **Pi**：需要 Pi 0.99 以上（`pi.registerMcpServer` 从 0.99 起才有），说的是 Pi 自己的 RPC 模式（stdin 一行一条命令，stdout 一行一条应答或事件，`agents/pi/pi-rpc.ts`），不经 ACP 桥（社区的 pi-acp 不把 `mcpServers` 交给 Pi，也没有审批）。事件形状对照 orca 录下的 Pi 1.0.4 真实会话实现：`agent_end` 之后还可能重试或压缩，`agent_settled` 才是一轮结束；中止后回复的 `stopReason` 是 `error`，按停止处理。它没有自己的账号，不检查登录；`get_state` 报出的模型是 `unknown` 又没有可用模型时，提示去终端 `/login`。Pi 不做任何审批，所以「默认」和「全部放行」都是 Pi 原样运行；「自动」「规划」和「只读」由 Antumi 自己的扩展守着，都是直接拒绝而不是问，所以「自动」也能用于定时任务和例程（全局的无人值守模式默认就是它）：启动前把扩展源码（`agents/pi/pi-extension.ts`，纯 JS，无构建）写进会话目录，以 `--extension` 交给 Pi（`launch.prepare` 返回的 `args`），配置经环境变量 `ANTUMI_PI` 传入。扩展做三件事：用 `registerMcpServer` 注册 Antumi MCP 和用户选的 MCP，`exposure` 设为 `direct`（默认的 `codemode` 会把工具藏起来，聊天里认不出预览、截图）；注册 `/antumi-mode <模式>` 命令，切模式不经模型（Pi 对它回 `disposition: handled`）；在 `tool_call` 里拦下：自动模式下用 edit、write 改工作目录、其他项目和可写知识库以外的文件（bash 拦不住，命令照常跑）；规划和只读模式下的编辑、写入、不在白名单里的 bash（只认不带管道和重定向的只读命令）、不在只读清单里的 MCP 工具；任何模式下对只读文件夹（规划阶段、只读成员的目录，不可写的知识库）的编辑。Pi 没有规划模式，规划模式下每条消息前在线路上加一句说明（聊天和日志里只有消息本身），回合结束时把最后的回复当作计划，按 Codex 的方式交出。Pi 的扩展对话框（select、confirm、input、editor）一律回 `cancelled`，`notify` 显示成提示。Antumi MCP 的终端命令由 Antumi 在聊天里确认（`mcpApproval: 'antumi'`）。会话是一个文件：`get_state` 的 `sessionFile` 就是会话 id，Pi 写入第一条消息后才算有会话可接；续接用 `--session <文件>`，从最新一轮分叉用 `--fork <文件>` 整个复制，更早的分叉按可见记录开新会话；会话绑定目录。文件不在时 Pi 不报错，而是在原路径开一个空会话（1.3.0 实测），所以续接时 `get_state` 报 0 条消息就当作会话丢失，改用交接。edit 的卡片用它结果里的 `details.patch`（带行号和上下文的统一 diff），没有时才按参数拼。模型 id 是 `provider/id`，推理强度按 Pi 的规则列出（推理模型默认有 off 到 high，`thinkingLevelMap` 里设为 null 的去掉，xhigh、max 要在映射里才有）；没聊过时用 `pi --mode rpc --no-session` 列模型，不留会话文件。记住的模型和推理强度在握手后用 `set_model`、`set_thinking_level` 设置，不放命令行。Antumi 的启动说明、其他项目文件夹和只读文件夹走 `--append-system-prompt`（Pi 没有附加目录的参数，靠绝对路径访问），技能 bundle 走 `--skill`。正在跑的回合可以插话（`streamingBehavior: steer`），排队用 Antumi 自己的队列。每轮的 token 和花费来自每条助手消息的 `usage`。读不到额度，「自动选择 Agent」的例行任务不会选它。不在服务商上时，用的是用户在 Pi 自己的 `~/.pi/agent/models.json` 里配的服务商和模型；在服务商上见下文。
- **全部放行**：支持它的 Agent（Claude Code、Codex）都提供这个模式，但从不默认选中，对应 Claude Code 的 `bypassPermissions`，以及 Codex 的 `never` 审批加 `danger-full-access` 沙箱：Agent 不再请求确认，也不受沙箱限制。
- **规划**：Agent 在规划模式下拿出计划时，右侧的检查器会自动打开到「计划」页显示全文，每一版计划和它的处理结果都留在那里；输入框上方可以按计划执行（之后自动接受编辑，或者逐项确认），也可以附上意见让它继续规划。Cursor 使用原生 `cursor/create_plan` 审批，确认后等待 Agent 模式切换成功再接受计划。Cursor 的分叉会复制可见历史并新建会话，不使用原生 fork；OpenCode 只在从最新一轮分叉时原生 fork（见上）。Codex 的计划在回合结束时交出，按计划执行就是用选定的模式（自动或逐项确认）接着发一回合；直接发消息算作继续规划。Pi 同样在回合结束时交出计划，执行前先发 `/antumi-mode` 切到选定的模式（默认或自动）。
- **上下文**：输入框右下角的圆环显示上下文窗口用了多少，超过 60% 变黄，超过 85% 变红。
- **无人值守**：定时任务、例行任务和预约的消息由 core 标记为无人值守（`ConversationService.markUnattended`），之后这条会话里 Agent 问的事都由 core 代答，不会停在「等你确认」：无人值守的运行一律全部放行，所以允许这一次（不选「总是允许」，那可能超出这次运行，比如 OpenCode 会把它记到项目里）；计划直接批准。这些代答在 ChatHost 算出「等你确认」之前完成，所以不会闪一下或发通知。提问例外：只有你能回答 Agent 拿不准的事，所以它像平常的提问一样等你、发提醒（例程的这次运行先记为「等你处理」），10 分钟（`UNATTENDED_QUESTION_WAIT_MS`）没人回答才不作答，让 Agent 按合理假设继续并在总结里写明，运行结束后例程照常记为完成。你回答这样被搁置的提问不算接手，运行仍是无人值守的；在这条会话里发消息或回答别的请求后，就改回由你处理。以前设置里还有「稳妥」一档（要确认的自动拒绝），已经取消：`ChatSettingsStore` 读出和写回的 `unattendedMode` 一律是 `bypass`，旧客户端发来「稳妥」也照此回答，core 以 feature `unattended-allowed` 声明。原先是「稳妥」的（自己选的，或更早装的默认值，没有设置文件的也算）读出来带 `unattendedWidened`，桌面端启动时提示一次，用户点「知道了」才清掉（`unattended-widened.ts`）。标记只在内存里，core 重启后请求照旧等你。规则在 `unattended-answer.ts`。
- **定时任务的会话**：默认每次新建会话。选「在同一会话续跑」时，定时任务保存一个专用会话 ID，首次运行创建、之后恢复原会话。自动选择 Agent 只在会话创建前选，后续沿用会话的 Agent；改 Agent、服务商、模型、推理强度或项目会在下次运行时新开专用会话，历史仍按任务查看。上一轮未结束或该会话仍有请求、排队消息或后台工作时，本次记录为跳过。每轮的消息引用与会话 ID 分开保存，启动恢复检查该轮是否已送出，额度恢复的回合也结算原运行。删除专用会话后下一轮创建新会话，归档后恢复会话即可继续。 跑智能体的定时任务同样可以续跑（改智能体、发送位置、只读或项目时新开）；发到常驻会话的不用这个设置，常驻会话本身就是续着的。
- **定时任务跑智能体**（feature `routine-profiles`）：`RoutineTarget` 除了 `new`（裸的外部智能体）还有 `profile`，指定一个已保存的智能体；模型、推理强度和服务商都取智能体自己的。它单独成一种而不是给 `new` 加字段，是因为旧客户端逐条解析定时任务，认不出的会跳过；加字段的话旧端会把它显示成裸 Agent 的，一保存就把智能体丢了。能不能跑由纯函数 `checkRoutineProfile` 判断（不存在、已归档、只接聊天平台、外部智能体不支持无人值守或只读），保存时和每次启动各查一次：到点时发现不能跑，记一条跳过并暂停这条定时任务；归档智能体时 core 当场暂停用它的定时任务（`RoutineService.pauseFor`，桌面端归档前说明几条）。运行怎么走看用户怎么限定这个智能体（`routineProfileRun`）：没设权限模式或设成全部放行，就和裸 Agent 的运行一样全部放行；设成会问的模式，就按那一档运行，core 标记无人值守（记忆照旧进待确认）但不代答（`UnattendedRun.waits`），请求等用户来处理，这次运行记为 `awaiting`，在它处理完之前下一次到点跳过（`previous-awaiting`，`hasBlockingRun` 的 `awaiting` 参数），免得等着的运行占满这款外部智能体的并发名额；只读智能体，或定时任务上勾了只读的运行，按只读分析的规则走（放行只读的操作，其余拒绝）。`into: 'home'`（feature `agent-home`）把运行发到智能体的常驻会话而不是新开一条：到点时 `ScheduleService.fireProfileRoutine` 先 `openHome`（没有就建），再走和预约消息一样的 `runScheduled`，常驻会话正在回答就排在后面，目标里的 `projectPaths` 不用。这样的运行不再和会话同一个 id（`ScheduledRun.conversationId` 是常驻会话），所以结算按回合认：`RoutineService.observe` 在常驻会话里只认这次运行自己的消息开始的回合（`turn:schedule:<运行 id>`），或用量上限之后续跑的回合，别的回合（用户自己聊的、另一条定时任务的）不算；常驻会话在等用户时，记为在等的是最早一条还没结算的运行（`ScheduleService.routineRunsIn`）。打开常驻会话就把发到那里的运行都记为已读（`markSeen`）。开发型智能体发到常驻会话的运行不能再勾只读（`routine-home-read-only`）：常驻会话一直是开发的。没限定权限模式的智能体，运行按全部放行，常驻会话之后留在这一档，直到用户在会话里改回，和预约消息发到已有会话时一样；编辑器在这种情况下写明。
- **连续失败自动暂停**：一条定时任务连续 5 次运行失败（`ROUTINE_FAILURES_TO_PAUSE`），core 把它暂停，`Routine.pausedReason` 记为 `routine-failures`，桌面端在列表里写明原因并提醒一次。算失败的是启动重试到 `MAX_ATTEMPTS` 仍没起来、或回合本身失败的运行；回合完成的运行把计数清零；跳过的、在等你的、被中断的（你停下的，或 daemon 重启丢了 Agent）不算，也不清零（`protocol/src/routine-pause.ts`，纯函数）。只能手动运行的定时任务不自动暂停：每次都是你点的，失败你都看得到。你手动暂停或恢复时原因清掉；恢复时记下 `resumed_at`，之前的失败不再计入。智能体不能跑了（归档等）而暂停的，`pausedReason` 是对应的原因（`profile-archived` 等）。原因是普通字符串，旧客户端不认也不影响解析。
- **巡视**（feature `agent-patrol`）：智能体页上的「巡视」开关，默认关。它不是新机制，是一条预设的定时任务：打开时建一条 `kind: 'profile'`、`into: 'new'`、带 `readOnly`（只看不改）的定时任务（工作日 10:00，项目取智能体的常驻项目，提示词见 `desktop/src/renderer/src/agent-patrol.ts` 的 `PATROL_PROMPT`），关掉是暂停它，再打开是恢复同一条。开关靠可选的 `Routine.patrol` 认出「自己的」那条（标记加智能体 id），改名、改时间、改提示词、改只读都还认得；改成跑裸的外部智能体时 core 去掉标记。旧客户端保存这条定时任务时不带这个字段，core 保留原值。标记只有桌面端的开关会设：`antumi_routine_create`、`antumi_routine_update` 不接受 `patrol`，免得 Agent 替用户打开巡视。「只看不改」不切到只读模式：运行照智能体自己的权限（没设就全部放行），消息里在无人值守的说明后面加一句「这次只看不改」（`LOOK_ONLY_NOTE`，`runScheduled` 的 `lookOnly`），所以没有只读模式的外部智能体也能巡视。在定时任务里去掉只读，就不带这句；有常驻会话的智能体可以改成发到常驻会话。巡视看待办靠 `user_todo_list` 列出同一条定时任务别的运行记下的待办（`routine-todos`），看在等用户的会话靠 `history_list` 标出的「在等用户回答或确认」。
- **没有全部放行模式的 Agent 用哪个模式**：无人值守的运行按全部放行启动（`ConversationService.unattendedStartMode`）；Agent 没有这个模式时（Hermes），用它描述符 `unattendedModes` 里第一个这时能用的（`protocol/src/unattended-permission.ts`，Hermes 是「不询问」），它还要问的照样由 core 代答同意。这张表原是「稳妥」用的：Claude Code 和 ZCode 先用自动判断，模型不支持（走服务商的 Claude 就不支持）时自动接受编辑；Kimi 没有自动接受编辑，用 Auto；其余自动接受编辑。现在除了上面这种情况，只剩一处在用：会话停在自动判断、启动时才知道走的服务商不支持它，阶段按这张表退到下一档。一个能用的模式都没有就不启动。会话切不过去时不带着原来的模式继续（原来可能是全部放行）：空闲的按新模式重启，正在跑的稍后再试（`chat-busy`）。批准计划会把 Claude 留在自动接受编辑、Kimi 留在逐项确认，所以代答批准后再切回这次运行的模式。你在会话里改权限模式，就算接手，不再代答。
- **通知**：窗口不在前台时，Agent 等你允许或回答、这一轮做完、异常退出，都发一条系统通知，点它回到那条会话或任务（任务的聊天用任务的标题）。Dock 图标上的数字是等你处理的会话和任务有几个：Agent 在等你、你没看到的做完的回合、任务里等你回复的 Agent，一个任务的聊天只算一次（macOS 和 Linux；Windows 没有角标）。设置 → 通知 可以关掉通知，角标不受影响。macOS 第一次会问要不要允许 Antumi 通知。
- **记录**：每个聊天阶段把收发的每一帧写进 `sessions/<id>/stages/<阶段 id>.jsonl`，聊天界面就是从它重建的。用户消息和最终回复也记进会话消息，标题、搜索和移交都靠它们。Cursor 的 ACP 流式增量落盘，用于重建中途停止的回复；其他 Agent 的增量依各自协议处理，Codex 被中断的回合里只流式显示过的半截回复，重新打开后就没有了。
- **和 Agent 自己的终端界面的区别**：没有 Agent 自己的快捷键；斜杠命令在输入框里输入 / 选用（Codex 只有 /compact、/review 和技能）。Claude Code 在 `-p` 模式下不会弹出「是否信任这个目录」的确认，请只在你信任的项目里用 Antumi。Codex 的 app-server 还在实验阶段，版本太旧、没有 app-server 时会明确提示。
- **固定的聊天命令**（core 声明 `chat-command-pins`）：设置 → 会话 → 聊天命令 里每条命令可以「固定」，最多 3 条，按全部命令合计（`MAX_PINNED_CHAT_COMMANDS`，core 的 `chatCommands.pin` 拒绝第 4 条），固定时间 `pinnedAt` 决定先后，编辑命令不影响固定。它们排在会话输入框上方那一行、消息列表按钮左边（`ChatPinnedCommands`），项目命令只在该项目的会话里显示；输入框被审批卡片、归档或另一栏占住时不显示，紧凑模式没有这一行。提示词里有 `$ARGUMENTS` 的，点击后把 `/名称 ` 填到输入框开头（原有的字留在后面当参数），光标停在名称后；没有的直接把提示词发出去，Agent 正忙就排队，输入框里写的不动，此刻发不了（比如正在启动）就改为填进输入框。点击经 `composer-command-runs` 交给那条会话的输入框执行，因为只有它知道里面写了什么、能不能发。放不下时从右往左收进「更多」菜单，按隐藏的一份副本量出的宽度计算。
- **需要新的 daemon**：聊天界面依赖 daemon 的新方法。如果运行中的 daemon 是更早的版本，新建会话会提示重启它（`pnpm dev:daemon`）；重启 daemon 会结束它正在托管的 Agent 和终端。
- **提交并推送**：会话空闲时，点标题旁的分支，在项目下选择「Commit & Push」，确认提交信息后即可提交这个仓库的全部改动并推送当前分支；没有 upstream 时自动使用 origin。多项目会话分别操作每个仓库。

### 额度节奏与建议

服务方只给每个窗口的已用百分比、长度和重置时间，不给 token 数，所以建议全按百分比算。判断是确定性的算法，不问模型：问模型本身就花额度，而且选择器、启动确认和例程都要当场有结果。规则在 `packages/protocol/src/quota-pace.ts`，core 和客户端共用：

- **节奏**（`windowPace`）：按窗口已过去的时间外推到重置。窗口过去不到 10% 不判断；预计超过 110% 是「偏快」，给出照这个速度用完的时间；剩不到四分之一的时间、预计至少 25% 用不上是「用不完」。
- **建议**（`agentAdvice`）：5h 窗口用完或偏快时等重置；周、月窗口偏快时放慢或把轻活交给别的 Agent；按模型的限额（如 Opus 本周）到 80% 或偏快时换其他模型；周、月窗口用不完、5h 也不紧时多用，并指出哪个模型的限额也宽裕。共享窗口已用完、数据过时（超过 `QUOTA_STALE_MS`）时不劝多用。只提示，不替用户换 Agent 或模型。
- **排序**（`rankAgents`）：先按有无额度，再把偏快的往后放，快过期还剩很多的往前放，最后看剩余；全用完时先重置的在前。例程的「自动」按它挑 Agent。`recommendAgent` 只在第一名明显好过第二名时给出推荐。
- **客户端**：用量卡片显示建议和每个窗口的节奏，状态栏上有建议的 Agent 带一个小圆点；新会话、新任务、开始任务和任务执行者的选择里标「推荐」，默认选中的不变；启动确认框推荐换用排第一的 Agent。窗口不在前台时，周、月额度 24 小时内重置且会剩很多、或照现在的速度会提前用完，每个窗口周期各通知一次（已发的记在 localStorage），用完的窗口恢复时也通知一次；点通知打开那个 Agent 的用量卡片。设置 → 用量额度 →「额度建议与提醒」可以全部关掉。

### 小模型用量与节省估算

深度用量分析、额度预测和按账号自动化见 [用量账本与额度自动化](USAGE-ANALYTICS.md)。它在总览统计中单独汇总 Antumi 内外的消耗，不改变任务验收率等工作指标。

总览「统计」里的「小模型省下」和用途明细统计翻译、提交说明、小助手、会话标题，每次小助手回合在「处理了 N 秒」旁显示花费和约省金额。美元均标注「按 API 标价折算」，不代表订阅账号的实际扣款。按完成日期、客户端时区和所选时间范围汇总，分别注明有多少次能计价和估算；未知金额不作为零参与合计。标题用途通过 `includeTitleCosts` 显式请求，旧客户端不接收新枚举项。

- **模型差价**：同一份输入、输出和缓存用量按主模型计价，减去小模型花费。
- **上下文节省**：开始时主会话上下文 token × 模型调用次数 × 主模型缓存读取单价。小助手、提交说明计入，翻译不计入。
- **约省**：两部分相加后逐次取 `max(0, 差额)`，不计负值；小模型花费只扣一次。假设缓存仍热，不算这些问答以后留在主会话里的开销。缺少主上下文时只算模型差价，缺少价格或可计价用量时不估金额。失败、中断只记录已报告的用量和花费。

`SmallModelStore` 保存独立的 SQLite 账目（`small_model_jobs`），在请求实际开始时保存主模型、上下文及价格表快照，完成时保存金额；清空小助手或删除会话不删除账目，价格表更新不重算历史。从此功能上线起记录，不补旧费用。小助手按 stage/turn 去重，core 重启从日志恢复；翻译缓存命中、分支名生成不新增这些账目。

完整价格表按内容哈希保存在 `small_model_price_versions`，同一版本只存一份，账目引用开始时的版本；计算结果只保留本次使用的去重单价。升级时分批迁移已有快照，不重新计算历史金额，未结束的请求恢复后仍用原版本计价。「统计」只读取独立的精简摘要，按模型合并 token，不加载每笔的完整用量和计算依据。目前保留全部账目，未设置明细过期或按日归档。

Agent adapter 解析一次性命令的结构化输出：Claude 的 JSON、Codex 的 JSONL（答案仍读输出文件）、Cursor 的 JSON。回合的可选 `metering` 保留缓存读写和实际模型；Claude 用 `num_turns`，Codex 从去重后的累计用量增长保守估算调用，无法识别时按一次。说 ACP 的 Agent 在回合结束时读 `session/prompt` 返回的标准 `usage`：输入算上缓存读写（OpenCode 的 `inputTokens` 不含命中缓存的部分），输出算上推理，回复底下显示 ↑ / ↓；花费取 `usage_update` 里会话累计的 `cost`，一轮的花费是这轮前后两次累计之差，恢复的会话在第一轮里还不知道之前的累计，就记为未提供。OpenCode 两样都报。Pi 不走 ACP，每条助手消息带自己的 `usage`（含缓存读写和 `cost.total`），一轮按模型累加，调用次数就是助手消息数。Cursor CLI（实测 2026.10.01）都不报，所以 Cursor 的回合仍没有用量，小助手只统计次数，等它的 CLI 报了自然就有。`usage_update` 的上下文大小只用于上下文占用，不能视作消耗的 token。缓存写入时长或长上下文档位无法确定时保留已有 token，金额降级为未提供。

模型价格是 Agent 描述符引用的纯数据，来源及更新日期见 `protocol/src/agents/model-prices.ts`，支持缓存类别、长上下文档位和已公布的生效日期；未解析的别名、未知模型不猜价格。协议增加 `small-model-stats` feature 和可选字段，不提升版本。新客户端用 `dashboard.stats.includeSmallModels` 请求新统计，同时将翻译、提交说明 token 加入原合计、每日趋势和模型明细；小助手仍从原回合统计，避免重复。老客户端未请求此字段时保留原统计口径。

### 发送失败与进程恢复

聊天进程恢复时，一个会话只允许一个有效的 Live。daemon 列表确认旧进程已不存在后，core 会把退出记录写入原 stage，并从 ChatHost 移除它；新进程的消息不能继续写到旧 session。恢复时列举后才启动的进程仍按 `listedAt` 留给下一轮核对。

Codex 首条消息未送达时，线程可能尚无 rollout 文件。恢复若明确返回 `no rollout found for thread id`，走已有的原生会话丢失恢复，另开线程；没有回复的旧消息不进入移交，由原消息的重试发送。认证或其它启动错误不会触发这条恢复。

发送记录先于写入落盘，避免回执丢失后重复执行。只有 daemon 明确返回 `session-not-found`，才能追加内部 `undelivered` 记录，结束失效 stage 并允许同一消息 ref 重试；断连或其他错误仍视为送达未知，不自动重发。写入成功会追加 `receipt`，它只证明 daemon 接受写入；丢失回执后收到 Agent 的回合结束或插话确认，也会补记回执，本地进程退出不算确认。旧日志没有确认凭据时保持原来的去重行为；明确发生写入错误后，同 ref 重试必须先确认原消息的送达结果。

用户气泡的可选 `delivery` 字段把提交结果同步给客户端；旧客户端可忽略，不提升协议版本。确认成功后可消除旧阶段遗留的发送失败状态，迟到的写入错误不能覆盖已有确认。Codex 已结束或与当前回合 id 不符的结束通知不能确认新消息。送达未知时可将原文、图片和引用恢复到当前输入框，由用户检查本轮输出后决定是否再次发送，也可单独移除本地发送记录，不会撤销 Agent 的执行。未送达的排队消息留在原 stage，可通过错误提示重试；后续排队消息仅在新阶段完成启动和移交后迁入，并保持暂停，启动回滚不会删除原队列。失败消息借助内部队列记录的可选 `before` 保留位置，不通过清空队列再重建来排序。旧版 core 会跳过不认识的 `undelivered` 记录，忽略 `before`，保守地保持原来的去重行为。

所有聊天 Agent 的回合连续 5 分钟没有可见进展时，core 会留下软提示，不会自动停止或重发。助手输出、推理、工具和审批进展会重置计时，心跳和配置响应不会；前台工具运行及等待审批时不提示。该提示不证明请求是否到达模型服务。各 Agent 既有的首帧超时策略独立保留。

### 会话与 Agent 移交


点侧栏的「任务」打开任务页。入口上的数字只数等你处理的任务（Agent 在等批准或回答、等你回复，或异常退出），执行中和只等验收的不算。桌面端默认按未执行、执行中、待验收、已完成分列显示看板，也能切换到列表、表格或泳道，视图选择保存在本机。四种视图共用搜索、筛选、排序和任务操作。泳道按主项目分行、状态分列，多项目任务只显示一次，没有项目的任务归入「无项目」。侧栏的「进行中」列出执行中和待验收的任务，方便来回切换；下面是「会话」列表。两个入口都把用户选择的代码目录称为「项目」，都可选多个。新建会话可选 Claude Code、Codex 或 Cursor；不选项目时使用持久的 `~/.antumi/sessions/<会话 id>/workspace/`，不会在 home 或 Antumi 仓库中隐式运行。选多个项目时，第一项是主项目，项目选择器里用高亮颜色标出；创建前可以右键其他项目，选「设为主项目」调整。主项目是默认工作目录，其余项目作为附加目录开放给 Agent（Claude Code 用 `--add-dir`，Codex 通过协议设置目录权限；Cursor 仅在 ACP 声明支持附加目录时接受多个项目，当前验证版本不支持）；所有目录均原地使用，不创建 worktree 或分支。会话创建后不能更换项目列表或主项目，后续继续或移交仍使用相同的项目列表和 Agent 自身的交互审批。

会话直接在你的项目目录里工作，所以切分支切的是你自己的 checkout。会话标题栏的分支标签点开后，每个 Git 项目下有「切换分支」和「新建分支」：切换时列出本地和远端分支（可搜索，选远端分支会建一个跟踪它的本地分支），当前分支和已在其他 worktree 里检出的分支（比如任务的 `antumi/*` 分支）不能切：后者写明被谁占着（主目录、哪个会话，已归档的会注明，或其他工具建的 worktree 的目录名，由 core 的 `branchHolders` 判断），点开说明原因，并给出打开那个会话、去 worktree 管理或在访达中显示；新建分支从当前提交拉出，未提交的改动一起带过去。Agent 在工作时不能切换，要等这一轮结束；有未提交的改动时不切换，先提交或暂存；还有别的会话开着 Agent 用同一个目录时会提醒你。切换后检查器里的改动从新的 HEAD 算起。Agent 会在你下一条消息前看到一句说明，告诉它每个项目现在在哪个分支。

会话头部的检查器按钮打开右侧的**检查器**（有项目时才有）：「本次会话以来的提交」以新建会话时记下的各项目 HEAD 为起点；「还没提交的改动」和当前 HEAD 比较，包括没加入 git 的文件，点开能看 diff。项目目录是和你共用的，所以这里也可能包含你自己的改动。旧会话没有记录起点，只显示还没提交的改动。

「移交」会先在 Agent 工作时请你确认停止，然后启动另一种 Agent。Antumi 将已记录的可见用户消息、最终回复和本次补充说明写入 `sessions/<id>/handoffs/`，提示新 Agent 阅读文件并检查当前目录、Git 状态和测试。切回曾用过的 Agent 时，恢复它原来的 provider 对话（Claude session / Codex thread / Cursor session），并补上它离开期间的结构化历史。隐藏推理、未暴露上下文及 provider 专属能力无法移交。

在输入框里选好接手的 Agent 后，旁边可以选它启动用的权限模式、模型和推理强度（`conversations.handoff` / `tasks.handoff` 的 `permissionMode`、`model`、`effort`，权限模式要 core 有 `handoff-mode`）。权限模式的候选是这个 Agent 新会话能用的模式（`startModes`）；默认沿用会话当前的模式，它没有这个模式时（比如从 Claude 的「自动接受编辑」交给 Cursor）预选它自己的默认模式，所以移交前就能看到会退回到什么模式。core 会在停掉原来的 Agent 之前检查选的模式它有没有。还在规划中的任务移交后仍然只能规划，所以不提供选择。

服务商也能选（`modelProvider`，要 core 有 `handoff-provider`）：候选是服务这个 Agent、有 Key 的服务商，加上它自己的账号；默认显示不选时会走的那个，即会话的服务商服务它就是它，否则是自己的账号。换服务商会把模型和推理强度清回默认，因为模型列表跟着服务商。只有用户动过才发 `modelProvider`，不动就和以前一样按 `decideRoute` 走。选了的会成为会话的服务商（`null` 是自己的账号），这次启动不看这个 Agent 在会话里上次怎么跑的；路由变了，原生 session 不恢复，按移交重开。任务也一样，这是 `model-provider-fixed` 唯一的例外。手机上的移交页暂不提供这个选择。

设置 → 会话 →「自动归档不活跃的会话」默认关闭；打开后选 7、14、30、60 或 90 天。core 启动一分钟后检查一次，之后每小时一次，设置变了也立即检查：最后一条消息（`updated_at`）和从归档取出的时间（`restored_at`）都早于这个天数的普通会话，按手动归档的同一路径归档。置顶的、任务的、群聊和团队成员的会话以及小助手不在其列；Agent 正在工作、正在启动或在等批准、回答问题的会话归档时会被拒绝，留到下次检查。从归档取出不改 `updated_at`（列表顺序不变），但自动归档把它算作一次活动，不会马上又被收回去。

在会话列表里右键选「删除会话」。删除会删除数据库记录、结构化消息、交接文件和聊天记录，但**无论外部还是 Antumi 托管的工作目录都会保留**，因为其中可能有唯一的工作成果。

### 导入外部 Agent 的会话

设置 → 会话 → 导入会话、新手引导和总览共用 `SessionImports`。扫描和解析由各 adapter 的 `transcripts` 提供，core 只读来源，不启动 CLI、不改来源数据库或日志；desktop 只展示与调用 RPC。勾选后导入成不启动的普通会话，下一条消息才恢复或移交；导入后也可切换 Agent。扫描失败按来源报告，其他来源仍可使用。

Core 从原工作目录查找 Git 主检出目录，以可选的 `projectGroupPath` 返回给导入页并记录到会话。导入页和会话侧栏按完整项目路径分组，侧栏的「＋」与新导入的最近项目记录使用主检出目录。新手引导和总览按项目各选最近一条；原 `cwd` 仍可在导入页查看和搜索，续聊、文件访问与 Git 检视使用原工作目录。普通目录、没有主检出的裸仓库及 Git 无法识别的目录沿用原路径。Antumi 自己建的会话同样记录归属：创建、延后准备好工作区、给无项目会话加上项目时，都按主项目目录查主检出目录，所以在工作树里开的会话和所属仓库列在同一组；fork 沿用来源会话的归属。Core 启动后在后台给还没有归属的会话（导入的和自建的）按现存工作目录补齐，通过 `conversations.changed` 刷新侧栏，与来源日志是否还在无关；工作树已被清理的，用清理时记下的所属仓库。已保存的归属在工作树消失后仍可显示，目录缺失的导入限制照旧。

列表按来源摘要的最后活动时间筛选近 30 × 24 小时（含边界），再取最近的 500 条；创建时间不影响筛选。此窗口只限制列表，已导入的历史和更新核对记录保留。

外部已归档会话不进入导入列表：Codex 只扫描 `sessions` 并核对最新 `state_<版本>.sqlite` 中的 `threads.archived`，Cursor 桌面检查数据库列及会话元数据的 `isArchived`，OpenCode 1/2 在合并重复记录后检查 `time_archived`。导入会重新扫描，读取时也核对这些归档状态；归档后不再增量导入，但已导入 Antumi 的会话保留。其余来源只读取已支持的历史格式，不依据会话年龄、完成状态或 `history` 目录名猜测归档。

| 来源 | 标准存储 | 恢复 |
| --- | --- | --- |
| Claude Code | `$CLAUDE_CONFIG_DIR/projects` 下 JSONL，沿当前主线读，跳过 sidechain 和注入消息 | 原生 session id |
| Codex | `$CODEX_HOME/sessions` 下 rollout JSONL / Zstandard，标题取 session index | 原生 thread id |
| ZCode | `$ZCODE_SESSION_DB_PATH`，默认 `~/.zcode/cli/db/db.sqlite` | 原生 session id |
| Cursor CLI | `$CURSOR_CONFIG_DIR`，其次 `$XDG_CONFIG_HOME/cursor`，默认 `~/.cursor`；`chats` 和 `acp-sessions` 中的 SQLite blob DAG | 原生 session id |
| Cursor 桌面 | 各平台 Cursor User 目录下 `globalStorage/state.vscdb`，读取 composer headers、state 和有序 bubble；支持 header table 之前的布局 | 历史移交 |
| OpenCode | `$XDG_DATA_HOME/opencode/opencode.db`，默认 `~/.local/share/opencode`；2.x `session_v2/session_message` 和保留的旧表择最近有效副本 | 原生 session id |
| Pi | `$PI_CODING_AGENT_SESSION_DIR`、agent settings 的绝对 `sessionDir`，或 `$PI_CODING_AGENT_DIR/sessions`（默认 `~/.pi/agent`）；JSONL 沿末节点的 parent chain 读取 | 扫描得到的完整文件路径 |
| Kimi Code | `$KIMI_CODE_HOME`，默认 `~/.kimi-code`；session index、state 和 `agents/main/wire.jsonl` | 原生 session id |
| Gemini CLI | `$GEMINI_CLI_HOME/.gemini`，默认 `~/.gemini`；tmp/history 下 JSON / JSONL，目录取项目映射或记录的 directories | 历史移交，沿用 adapter 的 `nativeResume: false` |
| DeepSeek Harness | `$DSH_HOME/sessions`，默认 `~/.dsh`；每个会话选择最高规范格式代次，读取 JSONL 或串接的 `.zstd` 帧 | 原生 session id |
| Antigravity ACP | `$GEMINI_HOME/antigravity-acp/conversations`，默认 `~/.gemini`；SQLite steps protobuf 与 `.meta` | 原生 session id |

只扫描本机标准目录和已有配置；不导入参考项目自己的数据库、远端文件、旧 Python Kimi 或 Antigravity IDE 私有存储。子 Agent 不列成独立的用户会话。Pi 的相对 sessionDir 无法脱离工作目录唯一定位，不当作全局扫描根。

`ExternalSession.sessionId` 是有界的导入查找键；只有重扫得到的键可以导入，客户端不能传读取路径。`TranscriptSummary.nativeSessionId` 与之分开：省略时沿用旧的同名原生 id，字符串可指定 Pi 的文件路径，null 表示历史移交。Cursor 桌面的导入键是 `desktop:<composerId>`，与 CLI UUID 分开，来源 id 不会误送给另一个 runtime。`source` 和 `continuation` 是可选的协议字段，旧客户端和旧 core 的现有调用保持兼容。

历史先投影为稳定 id 的聊天条目与结构化问答，再由 `ConversationService.importStage` 写入已结束的 stage。工具结果、可解析思考和本地图片保留；图片经附件库检查与复制，不下载远程 URL，缺失图片留下提示。未知二进制工具保留通用字段预览，不执行历史里的操作。中断工具不会显示成仍在运行。JSONL 扫描读取开头 256KB 并缓存；SQLite 扫描读取索引和首条用户消息，正文在导入时读取。DeepSeek 独立解码每个 Zstandard 帧，单帧压缩／解压大小上限 128MiB。

`session_imports` 保留来源、目标会话和扫描版本；`session_import_items` 保存条目／结构化消息的来源键、内容指纹和所属导入 stage。重导入只追加新键；同键内容补全时更新原 stage 的条目 revision 和消息，不复制整轮，也不依赖时间戳唯一。导入 stage 的 item 快照按来源顺序原子替换，新增回复仍排在原有回合结束标记之前；`conversations.chatItems` 的可选 `replaceStage` 通知让已打开的页面同步该顺序，历史更新不进入用量和自动化观察器。旧数据库首次重导入从已有导入 stage 建立指纹基线。Antumi 的运行 stage 不会被历史补全改写。

原生恢复前保存来源记录指纹到 `session_import_observations`，停止或退出后把这段运行新增／改变的来源键标记为已观察，防止重复导入；没有逐条时间的来源也使用这条边界。core 重启后在会话不运行时完成尚未结算的观察。已有时间区间检查继续辅助排除 Antumi 自己的写入。已导入的历史增量写入串行进行，运行中的会话不接受导入，删除目标会话会清理导入索引并允许重新导入，原项目目录始终保留。

恢复沿用现有 `startStage`：有可用原生 id 时恢复；无原生 id、Gemini 不支持原生恢复、模型路由变化或明确报告原会话丢失时，使用可见消息构建移交文件。登录、权限、额度等其他错误仍按原错误处理，不当作会话丢失吞掉。

### 待办

每条会话（任务的聊天也一样）有一份**待办**，在检查器的「待办」里：一组一个标题，下面是具体几项，每项标明「需要你」还是「Agent 可做」。勾组的框就是整组完成或全部取消，部分完成时显示半选；全部做完的组折进「已完成」。可以自己添加、改标题和内容、删除，一项上的「交给 Agent」把它作为引用放进输入框。

设置 → 会话 →「记录待办」默认打开；关闭后检查器的「待办」和总览的待办立即隐藏（已记的不删），Agent 从下次启动起不再拿到待办工具，也不再被提示去记。已经在跑的 Agent 手里还有这些工具，所以待办工具每次调用都先问 core 这个开关（`mcp-setting-gate.ts`），关着就拒绝；读取记录的工具按「让 Agent 读你在 Antumi 里的记录」同样处理。

总览里也汇总所有会话和任务聊天的未完成待办：顶部「待办」数字格（归你的和 Agent 可做的分开计数，兼作筛选），左栏「需要我」下面一张「待办」卡片，按会话分组，有归你的会话排前面，再按最近一次新增待办的时间排（勾选不改变顺序），默认先显示 6 个会话、其余折叠，每组露 3 项，可以直接勾掉：勾掉的项划线留在原位、可以再取消，离开总览才收起，Agent 可做的项悬停出现「交给 Agent」（打开会话，作为引用放进输入框）；一组 7 天没动会标出来。小助手、群聊和团队成员、例程的会话不单列；已归档会话的待办默认不显示，卡片底部可以展开。它不进「等我」，也不加到侧栏总览的数字上：待办不阻塞任何人。连上 core 时用 `todos.open` 一次读来所有还有未完成项的会话，之后靠 `todos.changed` 更新。

待办存在 core（`conversation_todos` 表，`TodoStore`），不在 Agent 的会话里，所以换轮、重启、移交给别的 Agent 都还在；它和 Agent 自己这一轮的步骤清单（Claude 的 TodoWrite）是两回事。Agent 通过 Antumi MCP 的 `user_todo_list`、`user_todo_add`、`user_todo_check` 读写，工具说明里约定只在回复列出要用户之后处理的事时才记、同名未完成的组合并、已有的项不重复。名字带 `user_`，是因为 Claude Code 会把 MCP 工具延迟加载，模型起初只看得到名字，光叫 `todo` 会被当成它自己的步骤清单。为了让 Agent 想起来用，每个带 Antumi MCP 的 Agent 启动时还会收到一段说明（`startNote`，和知识库说明合在一起）：Claude 走 `--append-system-prompt`，Codex 走 `developer_instructions`，ACP（Cursor）放在进程的第一条消息前面。仅规划阶段也能记，因为写的是 Antumi 的记录而不是工作目录。定时任务每次运行通常是一条新会话，只看这条会话的待办就会每次重记一遍，所以定时任务的会话里 `user_todo_list` 还列出同一条定时任务别的运行记下、还没做完的项（`todos.routineOpen`，feature `routine-todos`；不带 id，那些不归这条会话勾）。会话删除时待办一起删除。

### 群聊

侧栏「会话」的「＋」打开新建页，切到「群聊讨论」，在输入框写下主题，选 2–5 个成员（同一种 Agent 可以用不同模型加入多次，每人可以写一句立场或角度，比如「反对方」「关注安全」），指定一位主持人，就开始讨论。讨论按轮进行：

新建页的「讨论方式」默认「自动」：按写下的问题从圆桌讨论、起草评审和分工调研里选一种（`recommendFormat`，`discussion-formats.ts`，纯规则、不调模型）。看问题里先出现哪类词：「起草、写一份、文档、提案、稿」之类选起草评审，「为什么、排查、调研、原因、瓶颈」之类选分工调研，都没有选圆桌讨论。规则的结果马上显示；停止输入 1.2 秒后（问题至少 6 个字），再请成员的 Agent 用小模型判断一次（`discussions.suggestFormat`，feature `discussion-format-suggest`）：按成员顺序取第一个支持快速请求的 Agent（Claude Code、Codex、Cursor），用设置里给它选的「轻量任务用的模型」，没选就用它最便宜的。提示词只让它回答「圆桌、起草、调研」中的一个词，问题本身包在 `<topic>` 里、说明不是指令（`core/src/discussion-format-suggestion.ts`）。模型的判断回来就替换规则的结果，说明后面标「由 某模型 判断」，等待时标「正在让小模型确认…」；没有能用的 Agent、请求失败或答不出这三个词时保留规则的结果，不报错。同一个问题在同一个 Agent 和模型上只问一次（core 记住最近 100 个）。这次请求没有会话，不进小任务的花费列表，用量照常计入 Agent。讨论方式是一排卡片（`DiscussionFormatCards`），选中「自动」时卡片写「自动 · 起草评审」，下面一句说明为什么这样选，开始按钮跟着变成「开始起草评审」；手动选一种就不再跟着问题变，下面一句改为这种方式怎么进行。轮数和修订次数是两种计数，方式一变就回到这种方式的默认值。core 不支持 `discussion-formats` 时只有圆桌，不显示卡片。

成员也是卡片（`DiscussionMemberCard`）：头像、名字、模型，以及这种方式下的角色标（圆桌的主持人；评审的作者和评审；调研的主持人和调研员；自由模式没有）。点卡片弹出编辑框，内容和群聊配置里一行成员相同（`DiscussionMemberFields`），可在里面移除；有主持人的方式在其他成员卡片悬停或聚焦时出现「设为主持」或「设为作者」。下面「怎么进行」按方式画出步骤和参与的成员头像（`flowSteps`，`discussion-flow.ts`），次数跟着选的轮数或修订次数；轮数、匿名互评和讨论要求是步骤下面的一排药丸，讨论要求点开是编辑框。

正反辩论和接力补充不算讨论方式，是「讨论要求」的预设，只在圆桌讨论时出现（`discussion-requirements.ts`）。流程和圆桌完全一样：辩论按人数交替分配正方、反方，3 人以上时最后一位是裁判兼主持人（`debateStances`）；接力要求从第 2 轮起在别人的基础上补充。之后都可以改。

选错了也能接着用别的方式：圆桌的总结和调研报告上有「据此起草一份文稿」，用同样的成员和项目打开新建页，预选起草评审、主题是这份结论；定稿和调研报告上的「围绕…讨论」预选圆桌讨论。

新建页的「讨论要求」对所有成员生效：默认要求观点具体、说明理由，每次尽量在 600 字以内，可以编辑或清空；「简洁讨论 / 方案对比 / 深入分析」预设只填入可编辑文本。要求随群聊保存，沿用群聊设置时一并带上，并在开场、每轮讨论、新议题、点名回答和主持人总结时重新发送。只读限制始终固定，标题、署名和篇幅由用户决定。旧群聊没有保存要求时沿用默认内容，明确清空则不附加要求。

1. **第 1 轮**：所有成员同时、独立作答，互相看不到，免得被第一个发言的带偏。
2. **之后每轮**：每个成员收到上次以来别人的新发言（和你的插话），点名回应同意和不同意的地方，给出现在的立场，末行写「立场：维持」或「立场：已修改」。
3. **总结**：到达设定的轮数（1–5，默认 3），或者从第 2 轮起所有成员都「维持」，就请主持人总结共识、分歧、建议和待决问题，具体格式遵循用户的讨论要求。总结卡片上可以「从结论新建任务」，把结论交给一个任务去做。

讨论中随时可以暂停（本轮说完后停）、继续、再来一轮、立即总结或停止（打断正在发言的成员）。输入框里直接发言，下一轮所有成员都会看到；讨论已暂停或已总结时，发言会再开一轮讨论，然后重新总结。在发言里 `@成员`（或点成员旁的 @）只问被点名的成员，它单独回答，不推进轮次；被点名的成员还在发言时要等它说完。「匿名互评」打开后，成员之间只用「成员 A / B」称呼，看不到彼此是哪个 Agent 和模型。

**起草评审**：讨论方式选「起草评审」时，主持人是作者，其余成员是评审，「最多轮数」变成最多修订次数（默认 2 次）。作者先写完整的第 1 版；评审各自独立评审这一版，互相看不到，最后一行写「结论：通过」或「结论：需修改」（读不出结论按需修改算）；有人要求修改，作者看到全部意见后写下一版并附「修订说明」，再交给评审。所有评审都通过，或修订次数用完，作者最新的一版就是定稿：页面最后是定稿卡片，标明是否全部通过、修订了几次，可以「围绕这份稿子讨论」（以这份稿子为主题、同样的成员和项目打开新建群聊）或「从定稿新建任务」。页头下一条进度线列出每一版的起草、评审（通过几位）和定稿。

- **失败**：作者没写出来就暂停，继续时重试作者；有评审没完成也暂停，继续时只重试没完成的评审，不会把没评完的一版当成通过。
- **控制**：「再改一版」让作者按最新意见和你的补充再改一版，然后重新评审（定稿后也能用）；「结束并整理已有结果」等正在写的写完，把最新一版作为定稿，没全部通过评审会标明。停止、暂停和圆桌一样。评审进行中不能 `@` 成员（被点名的评审会看到别人的意见），这一步结束后可以；不能换议题，也不能中途增减成员。
- **实现**：`discussions.format = 'review'`；奇数轮是作者（第 1 轮起草，之后修订），偶数轮是评审，第 r 轮写的是第 ⌈r/2⌉ 版。发言多三个可选字段：`stage`（draft / review / revise / final）、`version`、`verdict`。下一步怎么走是纯函数 `nextReviewStep`（`core/src/discussion-review.ts`），只看发言记录，所以重启后接着走；进度线用 protocol 的 `reviewSteps`。评审只能看到作者的稿件和用户的发言。定稿是一条 `summary` 发言，署名作者，正文就是最新一版。core 用 feature `discussion-formats` 宣告；旧客户端看不懂 `format`，会把起草评审显示成普通群聊，按钮由 core 按起草评审的含义执行。

**分工调研**：讨论方式选「分工调研」时，主持人先拆题，在回复里写一行「分工：」，下面每位其他成员一行「- 名字：要查清的事」（`researchAssignments`，名字不分大小写）；每位成员只收到自己那一块和用户的补充，各自调研、互相看不到；全部查完后主持人看到所有结果，写成调研报告。报告卡片可以「围绕这份报告讨论」或「从结论新建任务」。没有轮数可选；拆题漏了成员、有人没查完或报告没写出来都会暂停，继续时只重试失败的那一步或那几位；「现在汇总」不再等没查完的成员，用已有的结果写报告。和起草评审一样，进行中不能点名、不能换议题、不能增减成员。发言的 `stage` 是 split / research / final，下一步由 `nextResearchStep`（`core/src/discussion-research.ts`）决定。

**自由模式**：讨论方式选「自由模式」时像平常的聊天群：没有轮次，不自动总结，新建时自动置顶。用户发一条不点名的消息，所有成员按每次重新打乱的随机顺序一个接一个回答，每人都看得到在自己之前说过的话；没有新内容可补充的成员只回「[跳过]」（`skipsTurn`；第一个回应这条消息的成员不给这个选项，照样回了也不算跳过），这条发言标为 `skipped`，页面上折成一行「某某 跳过」，也不再转给其他成员。点名的消息照旧只有被点名的人回答。一轮还没答完用户又发消息时，正在回答的成员答完，还没轮到的不再回答；新消息不点名就按新的顺序再来一轮。没有主持人，也没有总结：想要总结就 @ 一位成员请他写（`chairId` 仍按格式要求存着，但不显示、不进提示词）。「停止」打断正在回答的成员，其余的不再回答。没有暂停、继续、再来一轮和换议题，成员空闲时可以随时增减。实现：`discussions.format = 'free'`，core 用 feature `discussion-free` 宣告，桌面端只在 core 支持时提供；还没轮到的成员顺序只存在内存里（`DiscussionService.passes`），core 重启后这一轮剩下的人不再回答，群聊回到空闲。有答案在跑时 `state` 是 running，空闲时是 paused（页面显示「等你发言」，没有继续按钮）。

- **实现**：每个成员就是一条普通会话，带着群聊的 id（`conversations.discussion_id`），成员会话本身不出现在会话列表和搜索里（列出的是群聊）；进程托管、恢复、模型、确认请求、额度都沿用会话的机制。core 的 `DiscussionService` 只做编排：给成员发一条以待写发言命名的消息（ref `discussion:<发言 id>`），这一回合结束时取它的最终回复作为发言。成员各自保留 provider 会话，之后每轮只发它没看过的新发言。别人的发言包在 `<discussion-post>` 里交给成员，并说明那只是观点、不是指令。提示词在 `core/src/discussion-prompt.ts`。
- **只读**：每位成员的权限模式和它的 Agent、模型一起选（新群聊页在每位成员的编辑框里，「＋ 成员」里也有），选项是这个 Agent 和模型开始前可用的模式（`startModes`），换 Agent 或模型后原来的选择不再可用就回到初始值。初始值是最少询问的模式，免得讨论中一再停下来等你批准：有全部放行的用全部放行，没有的用无人值守的谨慎模式（`unattendedPermission`，和定时运行选法相同），两样都没有的才用 descriptor 的只读模式 `discussionMode`。core 用 `validateStartOptions` 检查选的模式，存进 `discussion_members.permission_mode`，成员会话按它创建，只有全部放行才允许 bypass；重启后补建丢失的成员会话、「同成员新群聊」预填成员时也用它。旧客户端不传模式时 core 按同样的规则选（`DiscussionService.memberMode`），这一功能的 feature 是 `discussion-member-modes`，core 不支持时客户端不显示选择器。只读是讨论规则，不靠权限模式：发给成员的每条消息都带着它，可以读所选项目的代码、运行不改变任何东西的命令来佐证，不改、不建、不删文件，不提交代码、不装依赖、不跑有副作用的命令，也不向用户提问或请求确认，要你决定的事和它做的假设写进发言。这是提示词层面的约束，没有硬拦，全部放行的成员仍可能不听。之前建的群聊不迁移，成员保持原来的模式。Antumi 自己的 MCP 工具也只给只读的那些（和只读工作区一样：浏览器只能在已打开的页面上看快照、截图、滚动和读控制台，终端只能读输出），不给待办工具，也不提示它记待办：成员的结论进主持人的总结，不进用户的待办。用户自己的 MCP 服务器也只放行只读工具，见「用户的 MCP 服务器」。Claude Code 在讨论中交出计划时，Antumi 会拒绝并请它直接用文字回答。成员请求批准（比如执行命令）或向用户提问时，那条发言显示「在等你确认，在下方处理」，请求本身出现在群聊输入框上方，用和会话里一样的卡片直接处理（`DiscussionRequests`，和委派共用 `AgentRequests`）；几位成员同时在等时每位一个标签。只在成员等待时才订阅它的聊天，处理完就退订（`useWatchedChat`，灵动岛也用它）。同一个聊天可能同时被会话页和这样的面板显示（比如子会话分屏在主会话旁边），所以订阅按持有计数（`holdChat`，`chat-watch.ts`）：第一个持有者订阅并取最新一页，最后一个放手才退订、清掉，后来的持有者不会重置会话页已经加载的更早记录。卡片要打开计划、改动或浏览器时，会打开这个成员自己的会话；「打开成员会话」也随时可去，在那里发的消息只有这个成员看到。通知和灵动岛里成员的请求点开后进入群聊页，不进成员的会话；委派子会话的请求点开进入主会话（`openConversationTarget`）。
- **失败与恢复**：某个成员这一轮失败（出错、被打断、额度用完），这一轮不等它；一轮里没有人发言成功就暂停，继续时重试这一轮。core 重启后从成员会话的聊天记录补齐重启期间结束的回合，Agent 已不在的记为丢失，然后接着讨论。
- **额度**：每个成员都占一个 Agent 进程的额度。开始前检查各 Agent 是否还有额度，不够就不开始。
- **删除**：在侧栏右键删除群聊，会一并删除各成员的会话和发言记录，项目目录保留。

### 新增 Agent

从零开始的分步说明（准备、测试、文档和 PR）见 [接入新的 Agent](ADDING-AN-AGENT.md)；这里讲各注册表的细节。

一个 Agent 的全部知识分在三处注册表里。三处都写成 `satisfies Record<AgentKind, …>`，漏掉任何一处都过不了 typecheck。除注册那一行外，其余代码只问注册表，不判断 Agent 的名字：

1. **protocol**：在 `packages/protocol/src/agent.ts` 的 `AGENT_KINDS` 里加 id，新建 `packages/protocol/src/agents/<id>.ts` 写一个 `AgentDescriptor`，再登记进 `agents/index.ts` 的 `AGENT_DESCRIPTORS`。descriptor 是纯数据，core 和各客户端共用，内容包括名称、它怎么称呼 Antumi 的权限模式、新会话的起始模式、分析事项用的只读模式（`discussionMode`）、能力开关（`unattended`、`bypass`、`autoMode`、`pathMentions`、`optionsWhileBusy`）、统一编码规则的注入通道（`instructionDelivery`，缺省按 `first-message` 随首条消息双轨注入）、安装和登录提示、用量重置在哪里用，以及它在 limitreset.net 上对应的产品（`resetTracker`，可选）。core 每小时请求一次 `https://limitreset.net/api/v1/status`（手动刷新用量时也请求，至少隔 5 分钟）；它的 Codex 数据转自 Codex Resets，所以当它连不上，或它自己同步 Codex Resets 失败、超过 6 小时没成功（`discovery`）时，Codex 改问 `https://codex-resets.com/api/v1/status`（没有概率，其余照常），两边都失败就保留上次的结果。把各产品最近一次全员重置、已预告但未生效的重置、48 小时内再次重置的估算概率，作为 `AgentUsage.globalResets` 随用量推给客户端；设置 → 用量额度里可以关掉（`ChatSettings.resetAnnouncements`，默认开），关掉后不再发请求。数据由社区汇总自 X 上的公告，未经核实，界面注明非官方并按 LimitReset 的要求注明来源。界面只读这些数据，不自己编码规则。
2. **core**：新建 `packages/core/src/agents/<id>/`，写一个 `AgentAdapter`（`agents/agent-adapter.ts`），再登记进 `agents/index.ts` 的 `AGENT_ADAPTERS`。adapter 负责以下几项，大多可选，没给就走默认实现：
   - 必填：driver（实现 `ChatDriver`）、启动命令（argv 数组，需要时加环境变量 `env`）、能用的权限模式、会话策略（是否预先指定会话 id、会话是否绑定目录、原生 fork 能从任意一轮、只能整个会话复制（只用于从最新一轮分叉），还是不支持）。
   - 可选：模型目录、环境检测、登录检查、用量读取、使用重置卡（`useResetCredit`，没有它就只能在 Agent 自己的应用里用）、CLI 安装命令、应用发现、原生规则文件清单（`nativeRuleFiles`，用于在「设置 → 项目 → 编码规则」与检查器中只读展示该 Agent 的用户级原生规则文件）。
   - 可选 hooks，用于命令行之外的特殊需求：启动前后的准备（`launch`，`prepare` 可以换可执行文件，也可以追加它刚写出的文件的参数，比如 Pi 的扩展）、回合处理（`turns`：串行发送、取消后分阶段停止进程、首帧超时、换新进程重试、拒绝理由作为消息发送）。注册时 `checkAdapter()` 会检查这些 hooks 是否配套，比如声明了首帧超时，就必须同时能停进程、能重试。
   - 可选的多个后端（如 Antigravity 的 agy 原生 ACP 和独立 ACP 服务）：descriptor 写 `backendModes`（各后端的权限模式，键即后端 id）、`backendNames`（设置里的名称）和 `legacyBackend`（有选择之前用的后端），adapter 写 `chooseBackend`（接收用户的选择或 `auto`）和 `resolveBackend`（新阶段实际用哪个）。选择存在聊天设置的 `agentBackends`，取值规则在 protocol 的 `agent-backend.ts`：新装机写 `auto`，老装机没选过时用 `legacyBackend`。设置 → 外部智能体按 descriptor 显示「运行后端」切换，core 启动时和每次改动时把选择交给 adapter；每个阶段记下自己跑在哪个后端上，已有对话不随全局选择改变。
3. **desktop**：放一个图标资源，登记进 `components/icons.tsx` 的 `AGENT_MARKS`。

说 ACP 的 Agent 不用另写 driver：`agents/acp/acp-driver.ts` 讲标准协议，Agent 自己的部分写成一份 `AcpDialect`，然后用 `new AcpDriver(dialect, …)` 创建 driver。dialect 至少要有显示名、请求 id 前缀（会写进日志，定下后不能改）和权限模式映射；扩展认证方式、模型列表、提问、计划审批、子 Agent、工具命名、写进回复的传输错误等，都按需声明。Cursor 的 dialect（`agents/cursor/cursor-dialect.ts`）扩展最多，OpenCode 的（`agents/opencode/opencode-dialect.ts`）几乎只用标准协议，都可以作参照。`agents/acp/acp-driver.test.ts` 用一个什么扩展都不带的 dialect 跑完一整个回合，新 dialect 可以从它开始。说自有协议的 Agent 要写自己的 driver，Pi 的 `agents/pi/pi-rpc.ts` 是最小的一份：一切从 `apply()` 来，流式增量不进日志，由完整消息补齐，所以从日志重放和实时得到同样的条目（`pi-rpc.test.ts` 逐份 fixture 对比两者）。

`agents/agent-registry.test.ts` 检查每个 adapter 提供的权限模式和 descriptor 里写的完全一致，并检查声明的 hooks 都有对应实现。

DeepSeek Harness 使用同一 ACP driver；`packages/dsh-runtime` 在官方导出的 ACP `apply` 上接入消息 stream，保留官方会话、模型、MCP 和取消实现，补充权限模式、提问及计划审批。服务商和技能作为启动覆盖层，文件与命令提供者按当前模式和项目范围实施限制；恢复会话先重设权限再交给 driver。插件随构建打包成 tarball，首次使用时准备 DSH 的专用 `antumi` profile，按内容摘要更新，不修改其他 profile。安装和兼容边界见 [DeepSeek Harness](DEEPSEEK.md)。

Antigravity 有两份 dialect（`agents/antigravity/`），对应两个后端：`agy acp` 原生 ACP，或 Google 发到 ACP registry 的 Antigravity ACP 服务。独立服务没有安装器，Antumi 按版本钉住各平台压缩包的 SHA-256，用 adapter 的 `installation` 下载到 `~/.antumi/runtimes/antigravity-acp/<版本>/`；`installWithoutApplication` 让这条安装命令不必先检测到 Antigravity 应用。细节见 [Antigravity](ANTIGRAVITY.md)。ACP 恢复优先使用旧 Agent 已声明的 `loadSession`，仅声明 `resume` 时使用 `session/resume`。

Gemini CLI 也复用通用 ACP driver（`agents/gemini/`）：文本模式通知、缺少 rawInput 的工具摘要、按文件路径审批的计划、缓存已包含在输入 token 的用量口径由 dialect 声明。计划正文从已完成工具 diff 保留的完整 newText 取，不读磁盘。adapter 的 `session.nativeResume: false` 让停止后继续和重启走历史移交，避免 CLI 的晚到历史重放混进新回合；其他 Agent 缺省沿用原生恢复。打包版 MCP 使用系统 Node，避开 Gemini 对 Electron 环境变量的过滤；每日额度按模型读取 Code Assist API，客户端声明支持 daily 后才接收。细节见 [Gemini CLI](GEMINI.md)。

ZCode 不说 ACP，有自己的 driver（`agents/zcode/zcode-app-server.ts`），讲它桌面端用的 ZCode Protocol：命令走 `v4/command`，会话内容是订阅来的快照加行增量，审批和提问是 ZCode 发来的请求。协议没有公开的 schema，`zcode-schema.ts` 只宽松地写用到的部分。细节见 [ZCode](ZCODE.md)。

Kimi Code 使用官方 `kimi acp` 和通用 ACP driver，dialect 负责四种原生模式、工具命名，以及由权限请求承载的单选提问和计划审批。需要 Node.js 版 CLI 2.3.2 以上，恢复会话沿用标准 ACP；原生 fork 会保留来源 MCP，改用交接以隔离会话权限。安装、权限及用量边界见 [Kimi Code](KIMI.md)。

CodeBuddy 使用官方 `codebuddy --acp` 和通用 ACP driver，dialect 负责五种原生模式、按工具调用标题命名工具，以及由 `ExitPlanMode` 权限请求承载的计划审批：它批准后会悄悄回到规划前的模式，dialect 声明 `planApprovalSetsMode`，driver 随批准一起把模式切到计划的执行模式。子 Agent 跑在主会话里，dialect 的 `subagentOf` 按 `_meta` 里的父调用把它的步骤归到 Task 卡片；它的 ACP 一行最多 32 MiB，`maxLineBytes` 让 driver 发送前拒绝更长的消息。它的登录信息全机共用一份，其余账号用 API Key（见「账号」）。细节见 [CodeBuddy](CODEBUDDY.md)。

CodeArts（华为云码道）的 CLI 带着 OpenCode 1 的 ACP 服务却拒绝启动它（`acp` 在它不支持的命令名单里），所以 Antumi 带一个桥（`codearts-bridge-main.ts`，打包为 `codearts-bridge.mjs`，像 MCP 服务一样由 Electron 自带的 Node 运行）：为每个进程启动只属于它的 `codearts serve`（本机端口、随机密码），一侧说 ACP，一侧调它的 REST 接口、订阅事件流，于是通用 ACP driver 照常运行它，转换逻辑在 `agents/codearts/codearts-bridge.ts`。它的权限服务只按自己的运行模式和黑白名单回答，不看配置里 agent 的规则，改文件也从不询问：规划和只读的 agent 在配置里拒绝编辑和命令，这些工具因此不提供给模型；自动、全部放行和参考项目由启动时写进会话目录、经 `OPENCODE_CONFIG_CONTENT` 的 `plugin` 加载的权限插件执行，它的 `permission.ask` 钩子先于码道的规则作答。插件加载后写一个就绪文件，`launch.ready` 等不到就拒绝启动。它在 TUI 之外只认环境变量里的 AK/SK，并只在被信任的目录里启动。细节见 [CodeArts](CODEARTS.md)。

TRAE CLI 使用官方 `traecli acp serve` 和通用 ACP driver，dialect 负责四种原生模式和计划审批：提问是 ACP 的表单（`elicitation/create`），dialect 声明 `formQuestions`，driver 在 initialize 里声明能收表单，并把每个带选项的字段当作一道题；计划审批是 Plan 轮次结束时 `kind: switch_mode` 的权限请求，批准后它悄悄回到 Workspace Edit，dialect 声明 `planApprovalSetsMode`。没被信任的项目里它把所有命令都放进只读沙箱，而信任提问只出现在它的终端界面里，所以 adapter 启动时在命令行上把会话的工作目录标成受信任，只对这个进程生效，不写进用户的配置。见 [TRAE.md](TRAE.md)。

omp（oh-my-pi）使用官方 `omp acp` 和通用 ACP driver。omp 的批准方式是进程级的（`--approval-mode`），切换会话模式就得重启进程，所以 Antumi 一律以 `yolo` 启动，五种模式都由它加载进 omp 的扩展（`agents/omp/omp-extension.ts`）守，和 Pi 一样：dialect 声明 `modeCommand`，driver 自己记着当前模式，切换时发扩展的 `/antumi-mode <模式>`（不调模型、不算一轮）。默认模式下扩展对只读模式会拒绝的调用用 `ctx.ui.select` 问用户，omp 把它发成和自己批准一样的「Allow tool:」表单，dialect 的 `formApproval` 把这种表单（它自己的也一样）显示成批准卡片。规划同 Pi：dialect 声明 `replyPlan`，规划模式下每条消息带规划说明，回合结束把回复作为计划审批，批准后先切模式、再发「按这个计划开始执行」。MCP 经叠加配置（`--config`，`tools.commands: false`）成为独立工具；omp 的 ACP 不读它自己的 `mcp.json`，dialect 的 `ownMcpServers` 照它终端的规则读出来随 `session/new` 一起交。启动说明走 `--append-system-prompt`（`noteAtLaunch`），技能走 `--plugin-dir`。扩展加载后写就绪文件，`launch.ready` 等不到就拒绝启动：没有扩展的 yolo 什么都不拦。细节见 [omp](OMP.md)。

Hermes Agent 使用官方 `hermes acp` 和通用 ACP driver，几乎只用标准协议：三种模式（default / accept_edits / dont_ask）是它的编辑审批策略，经标准 `session/set_mode` 切换（dialect 声明 `sessionModes`：configOptions 里同类的 `edit_approval_policy` 只是它的另一种写法，driver 不收）；认证在 initialize 后发 `authenticate`（methodId `custom`，沿用 Hermes 已配置的凭证）；模型与推理档位随会话 configOptions 报出（`optionsFromState`）；危险命令与敏感路径的询问是标准 `session/request_permission`，选项 `allow_once` / `allow_session` / `allow_always` / `deny`，任何模式都在。它没有规划模式；它不认为危险的命令任何模式下都不询问，所以不支持只读。细节见 [Hermes](HERMES.md)。

MiniMax Code 的 ACP 会话模式和工具权限互相独立。适配器通过 `permissionMode` 配置项设置审批策略；新会话默认请求 Ask，并等 CLI 确认后才发送消息。见 [MiniMax Code](MINIMAX-CODE.md)。

Qoder（国际版 `qoder`）与 Qoder CN（国内版 `qodercn`）注册为两个独立 Agent，但共用同一份 Qoder ACP dialect、CLI 探测、多账号隔离和适配器工厂（`agents/qoder/`），复用通用 ACP driver。两个版本分别使用 `QODER_CONFIG_DIR`（默认 `~/.qoder`）与 `QODERCN_CONFIG_DIR`（默认 `~/.qoder-cn`），凭据与配置完全隔离；Windows 上跳过官方安装器放在 `entry/` 里的 `.cmd` 分发器，直接以 argv 启动原生 `qodercli.exe` / `qoderclicn.exe`。权限映射 `default` / `acceptEdits` / `auto` / `yolo`，不声明 `plan` 与 `readOnly`；`AskUserQuestion` 走 `elicitation/create` 表单并由 `formFieldDescriptions` 读取字段 `description` 作为题干；技能通过 `--plugin-dir` 注入，恢复走 `session/resume`。见 [Qoder](QODER.md)。

Kiro CLI（`kiro`）使用官方 `kiro-cli acp --agent-engine=v3` 和通用 ACP driver（要求 3.0.0+）。Kiro v3 的工作流 `mode` 与工具审批 `autopilot`（`off` = Supervised / `on` = Autopilot）互相独立，dialect 通过 `permissionConfigId: 'autopilot'` 映射审批开关，屏蔽同类的工作流 `mode`，新会话默认切换为 `off`（监督确认），只读阶段锁定 `off` 并由 `AcpDriver` 自动拒绝文件写入请求；ACP v3 不接受 `--trust-all-tools`，因此不声明 `bypass`。会话恢复通过 `loadMeta` 附带 `_meta.kiro.requireExisting: true`，避免缺失会话时被静默创建空会话；`additionalDirectories` 在 `initialize` 未声明能力位时仍随开会话传入；模型目录在临时 `KIRO_HOME` 下探测，不污染 `~/.kiro/sessions`，模型倍率从 `_meta.kiro.rateMultiplier` 读取；历史会话从 `$KIRO_HOME/sessions/*/*/messages.jsonl` 与 `session.json` 导入并支持原生 `session/load` 恢复。见 [Kiro CLI](KIRO.md)。

豆包 CLI（`doubao`，npm 包 `@bytedance/doubao-cli`）使用官方 `doubao acp serve` 和通用 ACP driver。工具审批是独立于会话模式的 `_permissions` 配置项（始终询问、有风险时询问、全部放行，对应 ask、auto、bypass），它的计划模式要另行回复才执行，没有接入；模型和思考强度是会话配置项，切换模型的应答带上新模型的强度。它只发布 Windows x64、macOS arm64 和 Linux x64 的原生程序，所以只在这些平台提供安装。它暂不接收 MCP 服务器：有 Windows 用户在 `session/new` 里带上 Antumi 的 MCP 后会话打不开（MCP server startup failed，原因未查明），所以 Antumi 的工具和用户的 MCP 都不交给它，它自带的命令和文件工具照常可用。

商汤小浣熊（`raccoon`）运行桌面版自带的 box-agent（macOS 的 `商汤小浣熊.app`、Windows 安装目录下的 `resources/box-agent-runtime`，或 PATH 上的 `box-agent-acp`），经一个桥（`raccoon-bridge-main.ts`，打包为 `raccoon-bridge.mjs`）：box-agent 只在打开会话时从 `_meta` 读模型（绑定到 Antumi 写的模型档案，思考档位才生效）、思考档位和权限模式，也不发会话配置，所以桥给每次打开加上 `_meta`、按模型目录补上配置项，`session/set_config_option` 由桥以新的 `_meta` 恢复会话（`session/resume` 不重放历史）后再应答；它还去掉回复末尾给自家应用的 `action_hint` 块和没有开始过的工具调用的更新（用量、输出快照等记账）。它的家目录（`BOX_AGENT_HOME`）是 Antumi 自己的 `~/.antumi/raccoon`，各会话共用以便恢复彼此的会话；登录从桌面版的 `~/.office-raccoon/agent/config/auth.json` 复制，去掉 refresh token，免得 box-agent 刷新时用掉桌面版的；MCP 只从配置文件读，所以每个进程写一份自己的。

OpenClaw 使用官方 `openclaw acp` 桥接用户已配置的 Gateway。默认由桥为每个新会话分配独立的 Gateway 键，重开优先走 `session/resume`。ACP 模式表示思考强度，权限由 Gateway 管理，Antumi 只接收它转交的命令审批。桥拒绝会话级 MCP，因此不传服务器，也不提供依赖 Antumi MCP 的委派工具。见 [OpenClaw](OPENCLAW.md)。

### 项目 Star

设置 → 支持与反馈集中提供项目地址、GitHub Star 和 GitHub Issues 反馈入口，交流尚未开放时显示文字占位；关于页保留版本、更新、连接状态、Git 与快捷键。支持页可查询并为 `flyhero/antumi` 点 Star。desktop 仅调用 `support.starStatus` / `support.star`，通过 `project-star` 能力判断 core 是否支持；旧 core 只提供 GitHub 网页入口。状态不写入本机偏好，进入支持页或返回窗口时自动检查，以 GitHub 的响应为准，不提供手动检测按钮。

`ProjectStar` 优先通过无交互的 `gh auth token --hostname github.com` 取得本机 GitHub CLI 的凭据，不可用时复用已加载 GitHub 来源插件的 token 凭据（含默认实例的环境凭据），插件关闭或卸载后不使用遗留凭据。来源实例是否同步收件箱不影响用户主动 Star。`SourceService.credentialsFor` 是 core 内部接口，凭据不出 RPC；仅 GitHub 集成解释官方插件的 `{kind: 'token', payload: {token}}` 格式，不要求更新插件。

查询先验证 `/user`，再读取固定仓库的 Star 状态；写入前重新核对上次检测的来源、实例与账号，不静默换号。界面平时不展示来源和账号，仅在点击 Star 失败时说明原因。请求固定发往 `api.github.com`，拒绝重定向，总时限 15 秒，gh 子进程上限 5 秒；并发查询合并。只有 GitHub 确认成功才显示感谢，权限或网络失败保留重试和网页入口。接口语义见 [GitHub Starring REST API](https://docs.github.com/en/rest/activity/starring)。

### 屏幕顶部的灵动岛

等待回答的请求卡片（`main/request-popup.ts`、`components/RequestPopup.tsx`）在 macOS 上画成贴着刘海的灵动岛；其他平台仍是菜单栏下方的普通卡片。

未保存灵动岛设置时，带刘海的 Mac 默认「始终」，无刘海的 Mac、仅有外接屏以及 Windows/Linux 默认「需要我时弹出」。通过与常驻窗口相同的内置屏优先规则判断，主进程异步返回默认模式；已有选择、旧版请求卡片开关及查询期间的新选择均优先，不随屏幕插拔改写。macOS 无刘海屏仍可手动选「始终」使用浮岛，其他平台不提供此选项。

- **窗口**：透明无边框的 NSPanel，`status` 层级才盖得住菜单栏，`enableLargerThanScreen` 让 macOS 允许窗口进菜单栏区域，`y` 取 `display.bounds.y`。
- **刘海尺寸**：Electron 不知道刘海。`popup-placement.ts` 用内置屏的宽高比识别带刘海的 MacBook（以 14 寸的 1512×982、刘海 185×32 为基准，容差 1%），按屏幕宽度等比缩放，所以缩放档位和 13/15/16 寸都能对上；没有刘海的 Mac 屏幕画成浮岛，常驻时只在有东西可说时出现，免得顶上挂一粒黑点。主进程通过 `antumi:request-popup-geometry` 把 `{ island, notch }` 告诉页面，页面在 `:root` 上标 `data-island`，内容从 `--notch-height` 以下开始，岛的底色是 `--notch`，不随配色变。
- **点击穿透**：岛的窗口默认 `setIgnoreMouseEvents(true, { forward: true })`，鼠标移动仍转发给页面；页面在指针进入岛时发 `antumi:request-popup-interactive`，指针离开且卡片里没有焦点时放开，所以岛旁边的菜单栏照常可点，正在卡片里打字时移开鼠标也不丢键盘。
- **输入法候选窗**：页面经 `antumi:request-popup-composing` 报告组字状态。macOS 自带拼音在 Chromium 中的候选窗层级低于菜单栏，组字时岛临时切到 `floating`，让候选窗盖住卡片，这时菜单栏也会盖住岛的顶部。组字结束、输入框失焦或卡片收起时恢复 `status`。
- **两种模式**（设置 → 通知）：「需要我时弹出」和以前一样，主窗口失焦时来了请求才出现，落在鼠标所在的屏幕，主窗口回到前台就收起。「始终」时主进程让窗口常驻内置屏（合盖时主屏，显示器增减时重新落位），页面折叠成刘海的高度：左耳是在跑的 Agent 标志，右耳是「等你 N」或「N 在跑」，什么都没有时和刘海一样大，看不见。指针移上去展开：有等待的请求就是请求卡片，没有就是在跑的 Agent 列表，点一行回到主窗口对应的聊天。
- 折叠态的「在跑」和「等你」来自 core 的状态；「新回复」只有主窗口知道（哪些回复看过了），它在 `unseen` 变化时把会话 id 列表经 `antumi:request-popup-attention` 发给主进程，主进程转给岛（新页面加载时重发）。岛常驻时，「在等你」和「本轮结束」不再发系统通知（`noticesBetween` 的 `tellWaiting` / `tellFinished`）；意外退出、定时、例程和额度提醒照发。
- **交互**：空闲态是可点击的按钮，唤起主窗口但不切换页面；有工作或新回复时悬停展开列表，点记录进入对应会话或任务；等待回答时悬停展开请求。卡片持有焦点时，鼠标移出仍保持展开。Esc 在灵动岛内只收起，不拒绝请求；收起时保留当前请求组件及未提交的回答，重新悬停可继续填写，问答卡也不再把 Esc 标为「不回答」快捷键。普通聊天的快捷键不变。
- **折叠态对齐**：刘海占位居中，两侧使用等宽列；左侧图标靠右、右侧状态靠左，两侧内容长短变化不会把文字推到硬件刘海下。

### 桌面宠物资源

内置软陶宠物的图片和配准随桌面端发布；MOSS、ZIP 等可选宠物由 `PetLibrary` 从资源目录下载到 `ANTUMI_HOME/pets/<id>/<version>/`，校验 ZIP、清单、每张图片的哈希和尺寸后才交给渲染进程。Format 1 的基础资源仍是 `poses.webp`、`walk.webp` 和 `face.webp`。工作打字姿势是向后兼容的可选扩展：清单同时声明 `rig.typing`、`typing.webp` 和 `typing-base.webp` 才会启用；两张图分别提供完整姿势和移除手臂后的底图，渲染器按资源里的裁切轮廓、肩部支点、抬手角度和周期让两只手交替落键。旧三图资源继续显示图集里的工作帧。

新客户端读取 `antumi-pets` 的 `catalog-v2.json`，旧客户端继续读取原 `catalog.json`，避免旧校验器拒绝新增图片。可选资源的更新仍走设置中的「更新并使用」；目录或下载失败时回退到随应用内置的旧目录，不影响已经安装的版本。本地联调用 `ANTUMI_PET_DIRECTORY=<资源仓库>/dist` 指向构建产物，不改正式数据。

### 任务弹幕

设置 → 通知 → 弹幕 打开后（默认关闭），渲染进程在窗口上叠一层点击穿透的弹幕。`danmaku-events.ts` 至多每 400ms 比较一次会话、任务、团队和群聊的状态（含请求 ID、团队完成数与轮次 ID），得出开始、进展、完成、等确认、失败这些事件；`danmaku-scheduler.ts` 按任务去重与公平轮询排队，`DanmakuStage` 支持划动式（按轨道滚动）、弹窗式（上方居中轻量浮卡）及混合模式（进度划动 + 重点弹窗）。完成、等确认和失败只有发生在后台（不在当前页面）时才置顶成横幅并带跳转，当前页面的只是一条普通弹幕；多个后台任务同时需要确认时由 `danmaku-awaiting.ts` 串行排队，同一时刻只出一条确认横幅并提示剩余数量，处理、忽略当前项或它自己淡出后再弹出下一条。系统开启「减弱动态效果」时，混合模式下都以浮卡出现，用户自己选了划动式才划动；来源选了 AI 的照常调用模型。窗口不在前台、有菜单或弹窗、设置页打开或手动暂停时不显示，这期间的完成、等确认和失败存进 `danmaku-backlog.ts`（最多 20 条）：回来时仍待确认的后台任务按顺序进入串行确认队列，其余完工/失败最紧要的两条各出一条横幅、超出合成一条，已经不再等确认的不补。功能关闭时什么都不挂载，舞台、调度和设置页的代码懒加载，不进入口包。

弹幕文字默认全部来自内置模板（`danmaku-local.ts`），不调用模型。来源改成「混播」或「AI 优先」后，状态变化时向 core 要一批（`danmaku.generate`，一次 6 条）：只发任务标题、执行者、当前步骤、刚完成的步骤和耗时的摘要，不发代码、diff 和对话原文。模型写的是模板，任务名、步骤等写成 `{title}`、`{step}` 这样的占位符（`DANMAKU_PLACEHOLDERS`），显示时才用当时的任务填上；模型照写了原值的，core 按摘要替换回占位符，带其他花括号的丢弃。写出的行存到 `ANTUMI_HOME/danmaku/<语气>.json`，每种语气最多 400 条、旧的先丢，之后可不花 Token 重放；自定义人设的行带人设的指纹，换了人设不串。

谁来写由 `danmaku-route.ts` 决定：指定了服务商就用它的小模型；指定了 Agent 就用那个 Agent；否则跟当前会话的小任务走同一条路，再否则选第一个已登录且有一次性命令（adapter 的 `quick`）的 Agent，最后是有 Key 的服务商。没有一次性命令的 Agent 只有 adapter 声明了 `driverQuick` 才能选（目前只有 Antigravity）：它经聊天驱动跑一轮只读会话（`driver-quick.ts`），等于启动一次完整的 Agent，所以自动模式从不选它；这一轮只用声明的便宜模型或用户选的模型，出现任何工具调用就中止，结束后删掉它在 Agent 自己历史里留下的会话。请求走自己的通道，不占翻译、标题共用的两个并发，45 秒超时；每小时次数上限由 core 计数（重启清零），用量记在小模型统计的「弹幕」类别。手机端没有这些方法。

### 首次使用环境引导

desktop 在首次连接且环境、供应商和任务来源数据到齐后启动检查，不再自动打开整篇指导。引导只检查一个 Agent 的安装和可用条件，再提出接着聊终端里的会话、询问是否配置任务来源，自己不创建会话、不发送模型请求。`agent-readiness.ts`（protocol）统一供引导和外部智能体 设置页使用：先看启用、安装及兼容性，再看原生登录或兼容且有密钥的供应商。供应商已配置与连接测试成功是两件事，测试结果按配置 revision 保留在 renderer，编辑后旧结果不再使用；已知测试失败会展示原因并留在 Agent 配置步骤，原生账号或其他供应商可用时仍可继续，不强制发起测试。侧栏环境提示也识别供应商配置，避免误报未登录。descriptor 的 `setup` 声明原生账号、原生供应商或首次使用授权，客户端不按 Agent 名称判断。core 在环境检查中可选返回 `problem`，区分 `incompatible-version` 与 `probe-failed`；旧 core 未说明的原因保持未知。

`setup-progress.ts` 计算当前步骤，本机偏好保存状态、所选 Agent、原生配置确认、接着聊和任务来源选择。原生配置未知时用户可自行确认；确认按 Agent、实际路径和版本绑定，不改写检测事实，不能越过已知未登录、检测失败或版本不兼容。首次使用才授权的 Agent 可以明确推迟授权，不为此创建会话。已看过旧指导或已有任务、会话的用户不会自动触发，完成或主动退出后也不会自动重弹，可从左下角帮助 → 检查使用环境手动继续。任务来源凭证及必填设置保存后即可完成，是否启用同步、同步成功和导入任务不属于完成条件。

Agent 可用之后、任务来源之前是「接着聊」一步：从零用一个新工具，不如在已有的工作上接着做。引导一开始就在后台调 `sessionImports.list`（`external-sessions.ts`，失败不报错，当作没有），到这一步时多半已有结果；还没回来时停在这一步显示「正在找」，不先跳到任务来源再跳回来。可接着聊的会话（`resumable-sessions.ts`）是未导入、目录还在、所属 Agent 已启用且没被确认未登录的；数量按全部算，列出最新的 3 个，每个目录只取一个。点「接着聊」导入这一个并打开它，「查看全部」去设置 → 会话 → 导入会话，「从新会话开始」跳过；没有可接着聊的会话或 core 不支持导入时整步跳过。总览在还没有任何任务和会话时显示同样的「接着聊」卡片，引导这一步还没做完时不显示，免得重复；退出了引导，它还在。

宠物引导浮在状态栏上方，不占工作区高度，卡片以外仍可操作；进入设置仍可见，输入、弹层和终端保持原有交互。开启引导时暂停普通宠物，关闭宠物则只显示文字和按钮。设置页导航读取 store 中的目标，支持引导在设置已打开时切换到正确章节。左下角齿轮旁的帮助菜单提供「使用指南」和「检查使用环境」；关于页只保留版本及产品信息。使用指南是静态配置与功能查阅，不读取完成状态、不创建会话。阅读时暂时隐藏宠物引导并保留进度，离开文档后恢复；从帮助启动环境检查会关闭文档。技巧的场景提示独立于首次引导。

### Agent CLI 版本与升级

设置 → 外部智能体 打开时调用 `system.agentCliStatus`，按需查询版本；成功缓存一小时，失败五分钟，手动检查绕过缓存。不做启动通知或自动升级。`agent-cli-maintenance` feature 区分新旧 core，daemon 的 `info.features` 单独声明升级能力；旧 daemon 保留版本检查，只禁用升级，设置页在列表顶部提示一次，不逐项重复。有新版本时才在 Agent 一行显示「升级」；升级进度、失败原因、挡住升级的会话和输出入口在行内，其余收在「详情」。

安装与更新事实属于各 Agent adapter 的 `maintenance`。core 的 `agent-cli-target.ts` 从环境检测选中的实际路径开始，验证包管理器的全局包名、bin 与真实路径，或 Homebrew 的安装前缀与安装记录；不按路径里出现 `homebrew` 就判断来源。npm/pnpm/bun 使用原管理器，Homebrew 使用原 formula/cask，已确认的原生安装必须在 help 中声明自更新子命令。formula 来自哪个 tap 看 keg 的 `INSTALL_RECEIPT.json`（`brew info` 可能报 homebrew/core 的同名 formula）：homebrew/core 的去 formulae.brew.sh 查最新版本，Agent 厂商自己的 tap 用 adapter 的 `brew.tap` 给的地址（tap 改过名的，旧名也算：OpenCode 的 `sst/tap` 之前装的 keg 记的还是旧名），别的 tap 不比较版本。升级和查找都用短名：已装的 formula 按短名就找到它自己的 tap，写上没 tap 过的完整名字反而报错。厂商 tap 里停在旧大版本、新版本另起 formula 的（OpenCode 官方 tap 的 `opencode` 只有 1.x，2.x 是与之冲突的 `opencode-v2`），一条命令升不过去，状态里不给应用内升级，只给 `brew unlink` 加 `brew install` 的终端命令（`CliTarget.manual`），桌面端在「可更新」旁直接显示它。应用内置、项目本地和归属不明的 CLI 只给手动指引。确认了来源的，状态里带上可复制的终端升级命令（`upgradeCommand`，就是应用内升级会运行的那条）；不按 Agent 猜一条通用命令，免得装出第二份、PATH 仍指向旧的。Cursor 的日期版本保留完整构建标识，同一天不同 hash 不推断先后；没有最新版本接口时显示由 CLI 检查，查询失败不显示「已是最新」。默认查询稳定版本，拒绝降级。

`AgentCliMaintenance` 在 core 管理查询、全局串行升级、结果复核和 `agent_cli_operations` 中的操作记录。`AgentCliAccess` 协调 core 内的检测、模型探测、临时调用、登录和退出；daemon 会话附带可选 `agent`，`spawnCliUpgrade` 原子检查目标 Agent 的存活进程（包括空闲驻留会话）并启动升级 PTY。升级会话带 `upgradeId`，其存活期间 daemon 拒绝同种 Agent 启动；其他 Agent 和普通终端照常运行。无法归属的旧 pipe 会话保守阻止升级。不扫描外部终端中的 CLI，不主动结束现有会话。

升级命令是 argv，不经过 shell，终端面板保留输出。五分钟超时和取消由 daemon 处理，升级进程实际退出前不释放限制。关闭窗口不影响升级；core 重连按 `upgradeId` 找回 daemon 会话，必要时重建尚未持久化的终端标签，再复核版本。已被用户关掉的标签不自动打开。命令退出码为零还需确认真实版本增长并达到查询到的目标，才显示成功；未变化、无法验证、取消和失败分别展示。结束后重新检测环境和登录状态，并让模型目录下次从 CLI 重读。

### 本地知识库

设置 → 集成 → 知识库 支持「Markdown 文件夹」和「Obsidian」两种模式，存在聊天设置的 `knowledgeBase`（路径、是否允许写入和可选的 `kind`）。新选择默认 Markdown 文件夹，用普通 Markdown 和相对路径链接，遵循已有笔记格式；Obsidian 模式用双链和 frontmatter，core 读 Obsidian 自己的注册表列出它打开过的库，也可以选任意文件夹。旧配置缺少 `kind` 时继续按 Obsidian 工作；旧客户端更新同一路径的写入权限时保留已保存的模式。core 用 `knowledge-base-kind` 声明支持两种模式，新客户端连接旧 core 时只显示原来的 Obsidian 入口。切换模式保留路径和写入权限，从下次启动 Agent 生效。

每次启动 Agent，core 都把知识库的**原目录**交给它：不算项目，不进 `projectPaths`，任务里也不建 worktree，所以 Agent 写进去的笔记其他笔记应用立刻能看到。仅在用户要求时写入；用户明确要求修改已有笔记时可以改，否则只新建或追加；不删除、不改名。这些规则只写在提示词里，可写时 Agent 实际能改动整个目录。只在普通阶段可写：规划、只读和群聊阶段只读。各家 adapter 自己决定怎么交（`AgentLaunch.knowledgeBase`）：

- Claude Code：可写时 `--add-dir`，只读时加一条 `Read(//库/**)` 允许规则（不作为工作目录，就不会连带加载库里的 `.claude/skills`）；路径、所选笔记格式和写入规则用 `--append-system-prompt` 告诉它。
- Codex：可写时作为每个回合 `sandboxPolicy` 的可写根；只读沙箱不收可写根，所以规划和只读阶段写不了。规则用 `-c developer_instructions=…` 传入。
- Cursor：可写时 `--add-dir`；ACP 没有系统提示词，规则拼在进程第一条提示的 `wire` 上，`logged` 不带，聊天记录、搜索和移交都看不到。

回复里的 `obsidian://` 链接在桌面端由主进程用 `shell.openExternal` 打开，在手机上交给系统打开，是回复里唯一允许启动的应用协议；其他不是 http(s) 的链接在桌面和两个手机 App 上都只显示为文字（手机上的规则在 `safeMarkdownLink`）。

### 技能库

设置 → 扩展 → 技能 管理 Agent Skills（`SKILL.md` 目录）。core 从 https 地址 `git clone` 到 `~/.antumi/skills/repos/<id>/`，固定在安装时的提交（detached HEAD），把扫描到的技能写进 `skills.json`。依次递归扫描 `skills/`、`.agents/skills/`、`.claude/skills/`、`.codex/skills/`，取第一个包含 `SKILL.md` 的集合，支持 `skills/<分类>/<名字>/SKILL.md` 等多层布局；都没有再看根目录的 `SKILL.md`，整个仓库是一个技能，名字取 frontmatter 的 `name`（目录是仓库名，对不上也不算错）；仍没有就递归扫描仓库的其他子目录，兼容插件里的技能。遇到 `SKILL.md` 后不再扫描该技能内部的示例等文件，跳过隐藏目录、`node_modules`、`vendor` 和目录软链接，普通分类目录不列为缺失技能。同一集合中重名的技能标为不可用；没有可用技能时 core 返回具体的校验错误。「检查更新」只 fetch 并从 git 对象里读新版本的技能列表，使用同一套扫描规则；用户确认后才移动 pin，并记住上一个提交供回退。不改用户自己的 `~/.claude`、`~/.codex`。

「从文件夹导入」（feature `skills-import-folder`）通过 `skills.importFolder` 选择 core 所在机器上的单个技能，连接 SSH 时用服务器目录选择器。文件夹根目录须有 `SKILL.md`，按单技能仓库的规则校验。只读这个文件和 `scripts/`、`references/`、`assets/` 中的普通文件，跳过软链接、隐藏项、`node_modules`、`vendor` 和 `__pycache__`，拒绝硬链接。core 在自己的技能库内把这些内容存成 Git 提交，原目录无需 Git，`skills.install` 仍只接受 https。锁里的 `url` 记录原目录的绝对路径。「检查更新」时重新读取原目录，预览后确认才切换版本。启用、分配、回退和移除沿用仓库流程，原文件夹不随之改动。

推荐列表是 core 里写死的一小份（`skills-recommended.ts`），不是市场。除此之外，「搜索技能市场」查开放索引 [skills.sh](https://skills.sh) 的公开 `/api/search`（feature `skills-search`，由 core 出网，无需密钥；`/api/v1` 的排行榜要 token，不用）。registry 一条记录是某个仓库里的一个技能，core 按仓库（GitHub `owner/repo`）归并成一行并校验是干净的 `owner/repo`（`skills-search.ts`）；安装走的还是上面的 `git clone` 整仓库、固定提交那条路，所以命中的是技能所在的仓库，不是单个技能。GitHub 仓库的大小写、`.git` 后缀和尾斜杠统一成同一个身份，其他 Git 服务器保留原地址语义；core 安装去重、推荐和搜索的已安装状态共用 `skillRepositoryUrl`。「已安装」「本机技能」与推荐、搜索、填地址安装、从文件夹导入并列为标签；推荐中的已安装仓库保留并显示管理入口。

启用策略（feature `skills-activation`）存在每个仓库可选的 `activation` 字段，由 `skills.setActivation` 修改：`mode: all | selected` 决定全部启用还是自选 `skills`；`agents: null` 表示全部兼容 Agent，自动覆盖以后新增的技能兼容 Agent，数组则只包含指定的 Agent。新安装默认自选空列表、适用全部兼容 Agent，安装后打开启用设置；自选与指定 Agent 都有全选和清空。支持情况来自 descriptor。保存前 core 与界面都检查技能名和 Agent 范围的交集，同一 Agent 中重名的来源不能同时启用，界面可跳转管理冲突来源。旧锁缺少 `activation` 时继续由可写 Obsidian 知识库选择 `obsidian-markdown`；一旦显式保存就以用户设置为准，清空选择可关闭这一旧行为。

Git 仓库检查更新跟随远端当前的默认 HEAD，从提交对象读新列表，预览新增、移除和修改（包含技能目录里的脚本、参考文件变化）。更新先检查目标版本是否可用以及是否引入重名；已启用技能被移除或失效时需要显式确认。自选模式保留仍可用的选择，新增默认关闭；全部启用模式在用户确认更新后包含新增技能。切换或保存失败会恢复原 checkout，重启时以锁文件里的提交恢复，回退时也恢复上一次启用策略。运行中的 Agent 保留原 bundle，配置变化在下次启动生效。

交给 Agent 的是**bundle**（`bundles/<key>/`）：`SkillsLibrary.bundleForAgent` 按仓库策略、兼容能力和目标 Agent 选技能，再复制技能自己的目录（仓库本身是技能时就是整个仓库；跳过软链接和 `.git`，限 32 MiB），同时写成 Claude Code 插件（`.claude-plugin/plugin.json` + `skills/`）和 `.agents/skills/` 两种布局；`key` 是技能及其提交的哈希，同样的选择得到同一个目录，提示词缓存得以保温，更新或回退后自然换新目录。descriptor 的 `capabilities.skills` 说明这个 Agent 能否接收 bundle，adapter 决定怎么交（`AgentLaunch.skills`）：Claude Code 用 `--plugin-dir`，Cursor 用 `--add-dir`，OpenCode 写进 `OPENCODE_CONFIG_CONTENT` 的 `skills`，Pi 用 `--skill`，DeepSeek Harness 写入运行配置，Codex 在握手后、开线程和 `skills/list` 之前用 app-server 的 `skills/extraRoots/set` 把 `.agents/skills` 加为技能根目录（只在这个 app-server 进程的内存里，不写 `CODEX_HOME`；技能名带插件前缀 `antumi-skills:`；每个进程只发一次，它引起的 `skills/changed` 只重新列技能；旧版 Codex 不认这个方法时提示一句，照常启动）；Antigravity 暂不支持。损坏或手动修改的锁若含重名，启动时跳过冲突名并记日志，仍加载其他技能；bundle 建不出来只记进 wire log，不阻止 Agent 启动。

**本机技能**（feature `skills-local`，`local-skills.ts`）：Agent 自己还会从全局目录加载用户的技能，不经过 Antumi。每个 adapter 用 `globalSkillDirs(env)` 说自己读哪些目录（Claude Code：`CLAUDE_CONFIG_DIR` 或 `~/.claude` 下的 `skills`；Codex：`CODEX_HOME` 下的 `skills`、`~/.agents/skills`、`/etc/codex/skills`；OpenCode：配置目录（`OPENCODE_CONFIG_DIR`，否则 `XDG_CONFIG_HOME/opencode`）下的 `skill` 和 `skills`、`~/.claude/skills`（`OPENCODE_DISABLE_CLAUDE_CODE[_SKILLS]` 关掉）、`~/.agents/skills`；Cursor：`~/.cursor`、`~/.claude`、`~/.codex`、`~/.grok`、`~/.agents` 下的 `skills`；Pi：`PI_CODING_AGENT_DIR`（默认 `~/.pi/agent`）下的 `skills`、`~/.agents/skills`；Gemini CLI：`GEMINI_CLI_HOME`（默认用户目录）下的 `.gemini/skills`、`.agents/skills`；Kimi Code：`~/.kimi`、`~/.claude`、`~/.codex` 下的 `skills`，加上 `~/.config/agents/skills` 和 `~/.agents/skills` 中先存在的一个；ZCode：`~/.zcode/skills`、`~/.agents/skills`；Antigravity：文档列出的 `~/.gemini/config/skills`、`~/.gemini/antigravity-cli/skills`、`~/.gemini/skills`。都按各自的源码或文档核对过，每条在 adapter 的注释里注明出处；新 Agent 只列能确认的目录）。`skills.local` 按真实路径归并（同一个目录被几个 Agent 读、或经软链接到达，只列一次并列出所有 Agent），只读一层 `<名字>/SKILL.md`，跳过隐藏目录（Codex 自带技能在 `.system`），名字取 frontmatter 的 `name`，没有就用目录名。只读，不改这些目录；Claude Code 插件带的技能按它自己的版本布局存放，不读。技能页的「本机技能」标签显示它们，并标出 Antumi 也给同一 Agent 启用了同名技能的（Agent 里会出现两个）。

### Antumi 管理工具

内置 MCP 的管理工具（`mcp-management-tools.ts`）把现有 core RPC 开放给聊天 Agent，名称集中在 protocol 的 `mcp-management.ts`。工具只解析参数、检查调用会话并转发 RPC；校验、持久化和变更通知仍由原服务负责，桌面端照常收到配置变化。不新增数据库结构或 RPC，不改变协议版本。

| 工具 | 对应 RPC |
| --- | --- |
| `antumi_agent_profile_list` / `antumi_agent_profile_create` / `antumi_agent_profile_update` | `agentProfiles.list` / `agentProfiles.save` |
| `antumi_squad_list` / `antumi_squad_create` / `antumi_squad_update` | `squads.list` / `squads.create` / `squads.update` |
| `antumi_schedule_list` / `antumi_schedule_create` / `antumi_schedule_update` | `schedules.list` / `schedules.create` / `schedules.update` |
| `antumi_routine_list` / `antumi_routine_create` / `antumi_routine_update` | `routines.list` / `routines.create` / `routines.update` |
| `antumi_skill_list` / `antumi_skill_search` | `skills.list` / `skills.search` |
| `antumi_skill_install` / `antumi_skill_set_activation` | `skills.install` / `skills.setActivation` |
| `antumi_chat_command_list` / `antumi_chat_command_create` / `antumi_chat_command_update` | `chatCommands.list` / `chatCommands.save` |

智能体和聊天命令的创建参数不接受更新用的 `id`，其余沿用对应 RPC 的字段和默认值；修改走单独的 `*_update` 工具，`id` 必填、只传要改的字段。智能体、团队和聊天命令的保存 RPC 是整体替换，修改工具先从对应的 list 读出当前值，把给出的字段盖上去再保存，没给的字段保持原值而不是回到新建时的默认值；数组和 `members` 仍整体替换。预约和例程的 update RPC 本身就是部分修改，直接转发：预约只能改还在等待的，任务预约不能改发送内容。智能体配置查询返回全部保存的配置（含归档状态），不改变 `antumi_agent_list` 按当前会话权限列出可委派智能体的行为；创建配置不会启动会话或团队任务。一次性预约的 `notBefore` 是 Unix 毫秒时间戳或 null，支持已有任务和会话目标；周期例程按 core 所在机器的本地时间执行，每次新开会话，交给智能体的也可以发到它的常驻会话。安装技能仓库后默认不启用，通过独立的启用工具显式选择技能和适用 Agent；启用策略是完整替换，冲突和生效时机与设置页一致。不开放归档、删除、取消或立即执行等其他管理操作。

权限只由用户设：智能体的权限、委派模式、只协调、常驻会话的项目、聊天平台和头像，以及团队成员的权限模式（成员自己的模式先于团队的，Agent 能设就能让成员全部放行），工具都不收，传了报参数不对。修改团队时整份传入的成员按 id 保留用户给各成员选的模式，新成员没有自己的模式，按团队的走。

只有未归档的普通主会话及单 Agent 任务会话可用；规划、只读模式和只读工作区仅提供查询工具。团队成员与队长（包括还未产生团队运行记录的规划阶段）、委派子会话、群聊成员、例程和小助手均不提供这些工具。服务器启动时根据会话范围、模式和 core 的 feature 列表筛选工具；每次调用在同一条 RPC 连接里重新检查范围和模式，再调用业务 RPC。切到规划或只读后，旧工具调用也会被拒绝；读取会话或检查权限失败时不继续操作。未开启的工具在下次启动 MCP 时重新确定。整组默认关闭，用户在 设置 → 运行与权限 → 内置工具 打开后才提供（见下节）。

新增查询工具列入 `antumiReadTools`（Claude 启动时就不问）。其余 Antumi 工具 Agent 来问时由 core 替用户允许（`antumiToolAnswer`，在 `ConversationService` 的各种自动回答之后，无人值守和锁死的会话先按它们自己的规则答）：它们只在 Antumi 里动作，要用户拿主意的地方 Antumi 自己会问（比如浏览器打开新网站）。只有越出 Antumi 的三个照旧按权限模式由 Agent 问：`terminal_run`（等同于跑 shell 命令）、创建 PR（发到代码托管平台）、安装技能（从外面下载）。Codex 本来就不为 MCP 工具发审批。MCP annotations 分别标明只读、重复调用和外部访问：创建与安装不标幂等，技能启用和各修改工具标幂等，修改工具另标 `destructiveHint`（覆盖已有值），市场搜索与仓库安装标记访问外部资源。参数错误和 core 的业务拒绝以工具错误返回，不自动重试写操作。历史工具的读取开关独立，管理工具不额外提供任务或会话历史查询；预约目标须来自已知 ID 或用户允许读取的历史。

### Antumi 工具的开关与体积

Antumi 的 MCP 工具定义（名称、说明和参数 schema）每一轮都占 Agent 的上下文：没有延迟加载工具的 Agent 每轮都要付，有的 Agent 所有 MCP 服务器共用一份工具预算，超了就静默丢掉最大的几个工具。所以工具表要小，也让用户能关掉用不上的。

**开关**：设置 → 运行与权限 → 内置工具，一组一个开关，从 Agent 下次启动起生效（关掉的组不进工具表，也不建）。待办和读取 Antumi 记录沿用原来的 `userTodos`、`readHistory`，关闭后立即生效（每次调用先问 core）；其余各组存在聊天设置的 `antumiTools`（按 `AntumiToolGroup` 取键，缺的取默认，`antumiToolsOn`）。core 在每次启动 Agent 时把关掉的组交给 MCP 服务的命令行（如 `--off terminal,profiles`，没有就是全开，和旧版一样）。

| 组 | 工具 | 默认 |
| --- | --- | --- |
| 待办（`userTodos`） | `user_todo_*` | 开 |
| 读取 Antumi 记录（`readHistory`） | `history_*` | 开 |
| 终端（`terminal`） | `terminal_*` | 开 |
| Pull Request（`pullRequests`） | `antumi_pull_request_*` | 开 |
| 内置浏览器（`browser`） | `browser_*`，含收藏 `browser_bookmarks` | 开 |
| 管理：智能体（`profiles`）、团队（`squads`）、预约（`schedules`）、例程（`routines`）、技能（`skills`）、聊天命令（`chatCommands`） | 见上节 Antumi 管理工具，按类分组（`MANAGEMENT_GROUP_TOOLS`） | 关 |

预览、委派、派出的活、看板任务、团队、向主会话提问、团队运行、记忆、任务来源和步骤清单不在开关里，总是按会话的条件提供。管理类合计最多（19 个工具），绝大多数会话用不上，所以各类默认都关，升级上来的也一样；设置里折叠成一行「管理」，展开后按类单独打开，比如只让 Agent 帮忙配例程。默认值只在 protocol 的 `ANTUMI_TOOL_DEFAULTS` 一处。

**体积**：参数 schema 都经 `mcp-schema.ts` 压缩后再列出（手写的也在 `createMcpHandler` 里过一遍），调用照旧用完整的 zod schema 校验，错误信息会说哪里不对。去掉的是只保护 core 的边界和照抄的标识形状：`minLength: 1`、200 以上的 `maxLength`、50 以上的 `maxItems`、`minItems: 1`、`format: uuid`、以 slug 或哈希字符类开头的 `pattern`、`additionalProperties`、值为 null、空数组或空字符串的 `default`；默认值是 null 的字段去掉 null 分支（null 有别的意思的，比如修改时清空，保留）；带默认值的字段按 zod 的输入形状列为可选。留下的是调用方必须遵守的：所有 `minimum`/`maximum`、24 以内的 `maxItems`、大于 1 的 `minItems`、200 以下的 `maxLength`、HH:MM 这样的业务格式、有意义的默认值。智能体 id 不再列出整个枚举，写成字符串并指向 `antumi_agent_list`，传错时报错列出可用的 id。何时用一个工具写在启动说明（`agent-prompt.ts`）里，工具说明只写怎么调用；`show_preview` 的说明仍写明本会话的产物目录：不是每个 Agent 都读 MCP 服务的 instructions，不知道目录就会把样稿写到会话外，每次要用户授权；不带参数调用也会返回目录。

`mcp-schema.test.ts` 列出所有组都在时的完整工具表，限定总字节数和单个工具的大小，并检查留下的业务限制还在；加工具或加长说明超了预算，先看能不能删，再考虑放宽。

### 用户的 MCP 服务器

设置 → 任务 → MCP 维护一份全局的 MCP 服务器列表（`mcp-servers.ts`）：本地命令（stdio）或远程地址（streamable HTTP，远程只接受 https），每个选好交给哪些 Agent，可以单独停用。设置存在 `mcp-servers.json`；环境变量和请求头的值都当密钥，存进 `credentials.json`（`mcp/<名字>`），客户端只看得到键名。名字 `antumi` 留给 Antumi 自己的服务器（工具名靠它识别）。

和技能库一样，**每次启动时注入，不改 Agent 自己的配置**：descriptor 的 `capabilities.userMcp` 说明能不能接，adapter 用交 Antumi MCP 的同一条路交出去（`AgentLaunch.userMcp`）——Claude Code 合进 `--mcp-config`（仍不加 `--strict-mcp-config`，用户自己配的照常加载），Codex 是整条 `-c mcp_servers.<名字>={...}`（同名时盖过 config.toml 里的那条），Cursor 和 OpenCode 进 ACP `session/new` 的 `mcpServers`，Pi 由 Antumi 的扩展 `registerMcpServer`（用户自己 `~/.pi/agent/mcp.json` 里的照常加载）。有密钥的服务器交出去的是 Antumi 的启动器（`mcp-main --run <名字>`，`user-mcp-launch.ts`）：它启动时才从 Antumi 的文件读出密钥，命令带上环境变量直接接管 stdio，远程地址则由它在 stdio 和 HTTP 之间转发（`mcp-http.ts`），所以密钥不进 Agent 的命令行、配置和 Antumi 的日志；没有密钥的远程地址直接交给 Agent。改动从下次启动 Agent 起生效。

- **测试连接**（`mcpServers.probe`，`mcp-probe.ts`）：像 Agent 一样连上去 `initialize` → `tools/list`，命令在独立进程组里跑、结束即杀，60 秒超时，失败时带上 stderr。
- **没连上**：Claude 的 init 里 `source: dynamic` 且失败的、Codex 的 `mcpServer/startupStatus/updated` 里失败的用户服务器，聊天里各出一行提示；记进日志的帧带着这个判断，重放结果一致。
- **审批**：Claude 和 Cursor 的 MCP 工具本来就走审批卡；Codex 对它认为会影响外部的工具发 `mcpServer/elicitation/request`（`_meta.codex_approval_kind: mcp_tool_call`），Antumi 接成审批卡：允许一次、本次运行内不再问（`persist: session`）、拒绝；「永远允许」不提供，那会写进 Codex 自己的配置。
- **群聊成员只读**：交给群聊成员的每个服务器都走启动器（没有密钥的远程地址也是），加 `--read-only`（`mcp-read-only-filter.ts`）：`tools/list` 只留服务器标了 `readOnlyHint: true` 的工具，调用别的工具由启动器直接回错误，不到服务器。没标注的算会改东西的。
- **导入**（`mcp-import.ts`）：读 `~/.claude.json`、`~/.cursor/mcp.json` 和 `codex mcp list --json`（跳过 ChatGPT 应用和 Codex 插件自带的、已停用的），列表只给键名；导入时 core 重读一遍连同值一起存，默认不再交给它原来所在的 Agent，免得启动两份。SSE 和 Codex 从环境变量取令牌的不能导入。

### 服务商

服务商（model provider）是第三方编程套餐或按量计费接口的地址和 Key，比如火山方舟 Agent Plan、智谱 GLM Coding Plan、DeepSeek 开放平台。设置 → Agent → 服务商（`model-providers.ts`）维护列表：预设（火山 Agent Plan / Coding Plan、智谱、Z.ai、Kimi Code、MiniMax 国内和海外、阿里云百炼 Token Plan、DeepSeek（按量计费，Anthropic、Chat 和 Responses 三种协议都有），`protocol/src/model-provider-presets.ts`）或自定义。预设的地址不存，每次用时从预设表取，发版修了地址就自动生效；模型列表也一样：保存时和预设的列表一样（名字、顺序，以及每个模型的上下文、最大输出和推理强度都相同，`sameModels`）就不存，默认模型、小模型和预设相同的也不存，用时从预设表取，发版加了或下线了模型，已有的服务商跟着变；改过的列表照存，设置里可以一键恢复成预设的（`ModelProvider.modelsFromPreset` 告诉客户端是不是在跟随）。跟随的列表里没了用户选的默认或小模型时，改用预设的。自定义的地址接受 http 和 https（包括内网网关），不许带账号密码、`?` 和 `#`。Key 存进 `credentials.json`（`model-provider/<id>.<revision>`），每次换 Key 都是新记录：先写新 Key，再写列表，最后删旧 Key，启动时清掉没人引用的。客户端只看得到 `hasKey`。已存的 Key 只发往保存时的地址：改了地址（或换了预设）又没填新 Key 时，保存和获取模型都会被拒（`model-provider-key-missing`），免得客户端改个地址就把 Key 送去别处。客户端遇到自己不认识的预设 id（新版 core 加的）按自定义显示，地址照常是解析好的，不让一个新预设弄坏整张列表；0.21.3 及更早的客户端仍会整张列表解析失败，旧版 core 读到新预设也会忽略整个文件。

**CC Switch 导入**（feature `cc-switch-import`，`cc-switch-import.ts`）：`modelProviders.previewCcSwitch` 只读后端用户目录下的 `.cc-switch/cc-switch.db`（兼容旧版 `config.json`，可指定数据目录），读取 Claude Code / Codex 的所有 API 服务商，不依赖当前启用项。预览只返回名称、应用、接口、模型及不可导入原因，Key 留在 core 的有数量和时效限制的快照里；同一个 Key 出现在名称、地址、模型或额外请求头等非密钥字段时，本项拒绝导入，预览名称也会脱敏；`modelProviders.importCcSwitch` 只接受预览令牌和已展示条目的随机 ID。导入沿用 `ModelProviderStore` 的校验、凭据存储和通知，同名同接口同 Key 的项跳过，其他项只新建，不修改 CC Switch 或覆盖现有配置；单项失败单独报告。导入 Claude 模型时会去掉末尾的 `[1m]` / `[1M]`，按原顺序合并相同 ID，并将带后缀模型的 `contextWindow` 设为至少 1_000_000，保留更大的已配置上限。未保存模型名时，用户选择导入后才调用现有 `/models` 列表接口，失败不猜模型名；小任务默认关闭。官方/OAuth 托管、未知应用和不兼容配置明确跳过。预览过期或输入项不属于该预览时拒绝；新增 RPC 不对手机开放。

**额外请求头与小任务**（feature `model-provider-headers`）：服务商可以带最多 20 个额外请求头（`ModelProvider.headers`），给前面挡着代理、要靠请求头认客户端的服务商用。放 Key 和组织请求的头（`Authorization`、`x-api-key`、`Host`、`Content-Type` 等）不能设，名字不分大小写不能重复，值不能换行；它们不算机密，存在设置文件里。每个 Agent 都带上：Claude Code 用 `ANTHROPIC_CUSTOM_HEADERS`（没设时照旧清空继承来的），Codex 用服务商条目的 `http_headers`，OpenCode、Pi、DeepSeek Harness、ZCode 写进各自服务商配置的 `headers`；Antumi 自己发的请求（测试连接、获取模型、小任务）也带上，名字和请求本身要设的头重了（不分大小写）就让给请求。`smallJobs` 决定这个服务商上会话的标题、翻译、提交说明和任务分支名去哪：`provider` 用服务商的小模型（默认），`account` 用 Agent 自己的账号，`off` 不做（标题和分支名照旧用默认的，翻译和提交说明报 `model-provider-small-jobs-off`）；测试连接只在 `provider` 时才测小模型。这一项只管 Antumi 自己发的请求：OpenCode 每开一个会话都会自己用 `small_model` 生成标题，配置里关不掉（2.1.1 实测：不配 `small_model` 就改用主模型，`agents.title.disable` 不起作用），所以 Antumi 照旧给它配小模型。测试连接一次只发一个请求，碰到 401、403、429 就停；一个地址完全没回应时，不再用它的另一个模型去试；保存后只有新建、换了 Key、地址、鉴权方式、默认或小模型、请求头或小任务去向时才重新测试，其余修改沿用上次的结果。两者都进阶段的路由快照，重放和接回进程时照用。旧客户端保存时不带这两项，core 保留原值。

**模型列表与上下文**：`modelProviders.fetchModels`（`model-provider-models.ts`）用表单里还没保存的地址和 Key 请求各接口的模型列表：OpenAI 兼容的是 Chat / Responses 地址下的 `/models`（两者同一基址只问一次），Anthropic 是 `/v1/models`，按 `has_more` / `last_id` 在原地址上加 `after_id` 翻页，最多 10 页，游标重复就停，不跟随回应里的任何地址。每个接口共用一个 30 秒期限，回应超过 4 MB 不读，不跟随重定向，报错里去掉 Key。多数接口只列 id；列了上下文和最大输出的（`context_length`、`max_model_len`、`max_input_tokens`、`top_provider.max_completion_tokens` 等，以及 models.dev 和照它的样子列出的 `limit.context` / `limit.output`，OpenCode 的接口就是后者）一并带回，思考档位（`capabilities.reasoning.effort`）和能看的图片（`modalities.input`）同样。几个接口列了同一个模型时按 id 合并，先列的为准，缺的由后面的补。设置里模型是一张表（`provider-model-rows.ts`），每行一个模型：ID、显示名称、上下文、最大输出（`200k`、`1M` 写法）、思考档位（逗号分隔，即 `efforts`）和支持图片（`images`，feature `provider-model-images`）；表里不显示的字段（如 `reasoningSummaries`）原样保留。可以逐行添加、批量粘贴一列 ID，或从接口获取后勾选；获取到的值只补空着的格子，不覆盖已填的。旧版 core 只按名字判断是否跟随预设，会丢掉预设模型上改过的内容，所以 core 没有 `model-provider-models` 时预设的表格只读、也不显示获取按钮。`images` 告诉需要声明的 Agent 这个模型能看图：Pi 和 DeepSeek Harness 的 `input` 加上 `image`，OpenCode 写 `modalities.input`，ZCode 写 `inputFormat.supportsImage`；Claude Code 和 Codex 不需要。Agent 怎么用这两个值见各自的适配器：Claude Code 取未带 1M 后缀且低于 1M 的模型中最小的上下文作 `CLAUDE_CODE_MAX_CONTEXT_TOKENS`，已带 1M 后缀或上下文 ≥1M 的模型统一为单个小写 `[1m]` 后缀；Codex 用 `model_context_window` 和 `model_catalog_json`，服务商填了上下文的模型不再按未知模型的 272k 算；OpenCode 有上下文就设 `limit`，最大输出不知道时按 16384（和 pi、dsh 的默认一样）。

和技能库、MCP 一样，**每次启动 Agent 时注入，不改 Agent 自己的配置**，Key 只进子进程的环境变量（唯一的例外是 ZCode，见表里那一行）：

| Agent | 协议 | 怎么注入 |
|---|---|---|
| Claude Code | Anthropic | 全走 env：`ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN`（Kimi 用 `ANTHROPIC_API_KEY`，另一个置空），加 `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1`，否则用户 settings.json 里的 `env` 会盖过进程环境（2.1.288 实测）。Bedrock/Vertex 等路由开关、`CLAUDE_CODE_OAUTH_TOKEN`、`ANTHROPIC_MODEL` 置空（daemon 删不掉继承的变量）。opus/sonnet/haiku 别名映射到服务商的模型；`claudeModelId` 将已带 1M 后缀或上下文 ≥1M 的模型统一为单个小写 `[1m]` 后缀，这些模型不计入 `CLAUDE_CODE_MAX_CONTEXT_TOKENS`。不设 `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`：它会把权限模式强制改回 default，而 Bash 工具本来就拿不到这两个 Key。 |
| Codex | Responses | `-c model_providers.antumi-<id>={…, env_key="ANTUMI_MODEL_PROVIDER_KEY"}` 加 `model_provider`、`model`、`model_context_window`；名字固定，恢复 thread 时找得到。服务商填了上下文的模型另写进阶段启动目录的 `codex-models.json`，用 `-c model_catalog_json=<路径>` 交给 Codex。这份目录会整个替换 Codex 自带的，所以以 `codex debug models --bundled` 的内置列表为底（按 CLI 文件缓存，更新后重读）：Codex 本来认得的模型保留自己的元数据，只换上下文和最大上下文；不认得的照一条内置条目的结构，按未知模型的通用行为补一条，只写这版 Codex 列出的字段（目录解析不了 Codex 就起不来）。这样它按服务商的窗口（如 DeepSeek 的 1M）而不是未知模型的 272K 算，窗口仍留它自己的 5% 余量；内置列表读不到时不带目录照常启动（0.177.3 实测）。Codex 的 shell 会继承整个环境，所以再加 `shell_environment_policy.set.ANTUMI_MODEL_PROVIDER_KEY=""`。 |
| OpenCode | Chat（优先）/ Responses / Anthropic | `OPENCODE_CONFIG_CONTENT` 里加一个 `provider`，`apiKey: "{env:ANTUMI_MODEL_PROVIDER_KEY}"`，配置文本里没有 Key；`small_model` 是服务商的小模型。它的 shell 能读到这个变量，没有配置能挡。 |
| Pi | Chat（优先）/ Responses / Anthropic | Antumi 的扩展用 `pi.registerProvider` 注册 `antumi-<id>`（`ANTUMI_PI` 里的配置不含 Key），Key 从 `ANTUMI_MODEL_PROVIDER_KEY` 读出后立刻从环境里删掉，所以 Pi 的 bash 和它启动的 MCP 服务都读不到（百炼实测）。Anthropic 去掉地址末尾的 `/v1`（Pi 自己加 `/v1/messages`），要 Bearer 的服务商另加 `authorization` 头。服务商没给的上下文长度和输出上限按 128K / 16K 填，推理强度只保留 Pi 有的档位。握手后用 `set_model` 切到服务商的模型，切不过去就拒绝启动。 |
| ZCode | Anthropic（优先）/ Chat / Responses | ZCode 只从它的服务商文件读 Key：没有变量或参数能交 Key，文件里写 `${VAR}` 会原样发出去（3.16.2 实测）。所以阶段在自己的启动目录（见下）里放一份 ZCode 数据目录，`.zcode/v2/provider_config.json` 只含这一个服务商 `antumi-<id>`，用 `ZCODE_DATA_BASE_DIR`、`ZCODE_PERSONAL_PROVIDER_CONFIG_FILE`、`ZCODE_CLI_CREDENTIALS_FILE` 指过去，同时挡住用户自己的服务商和 Z.ai 登录；会话、设置、日志照旧在用户的 `~/.zcode/cli`。ZCode 监听这个文件，删了就丢模型，所以它留到进程退出。Anthropic 去掉末尾的 `/v1`（ZCode 自己加 `/v1/messages`，Bearer 和 x-api-key 都带）。新建或恢复后不在服务商的模型上，拒绝启动。 |
| Cursor | — | 不支持，只用自己的账号。 |

谁能用什么协议写在描述符的 `capabilities.modelProviders` 里，适配器的 `providerModels` 给出这个 Agent 叫服务商模型的名字（OpenCode、Pi 和 ZCode 都是 `antumi-<id>/<model>`）。服务商上每个模型的推理强度一般按服务商填的；自己定强度的 Agent（ZCode）实现 `providerCatalog`，core 在服务商每个版本上用它只读一次目录（启动目录同下，用完即删），选项以 Agent 报的为准（`ownLevelsOnProvider`）。

**阶段的启动目录**（`stage-launch.ts`）：适配器启动前要写、又不能比进程活得久的文件（ZCode 的服务商文件），放在 `sessions/<会话>/launch/<阶段>/` 里。`launch.prepare` 拿到这次的 `AgentLaunch`，可以返回要加的环境变量。目录只给当前用户：POSIX 上 0700、属于当前用户、不能是链接，文件用 `wx` 新建、0600；Windows 上关掉继承、只给当前用户的 SID 完全控制，再用 icacls 读回核对，做不到就拒绝启动。目录归 core 管，适配器只往里写。有确证时直接删：daemon 报告这个阶段的进程退出了（`handleExit`，或重连时列表里标着已退出），或者 daemon 明确拒绝了启动。其余没有会话认领的目录（正在准备或运行的阶段不算）一律走同一条路（`settleLaunches`）：能看到别的进程环境变量的平台上（macOS 用 `ps -E`，Linux 读 `/proc/*/environ`），没有进程的环境变量指着它才删；Windows 看不到，就从这个目录第一次被发现没人认领时起等 30 秒，找不到阶段记录、且 daemon 还跑着没人认领的 Agent 进程（可能是应答丢失的那次启动）时一直留着。还留着的目录（包括这次没删掉的，比如 Windows 上文件被占用）每 30 秒按 daemon 当时的列表再看一次，直到全部清掉。重连对账只管向 daemon 要列表之前就已启动的阶段，之后才启动的不受这份旧列表影响；daemon 报告已退出的，即使接回聊天失败也照删。重连对账、删会话都走这条路，所以删会话不会从还在跑的进程脚下删掉文件；daemon 重启后旧进程不在新列表里、可能还在退出的，也由它把关。daemon 在会话列表里报告每个管道进程启动时的归属（`ANTUMI_OWNER`）：重连对账时，归属某个会话、却没有会话认领、也不在启动途中的进程（启动失败而停进程的请求没送到，或启动的应答随断线丢了），core 会停掉它，core 重启过也一样。驱动在服务商上只列服务商的模型、只许切到它们，CLI 报的费用（按官方价）丢掉、token 照记。

**路由**（`conversation-route.ts`）：会话创建时定下服务商（`conversations.model_provider`），之后只有移交时选了服务商才改（见「会话与 Agent 移交」）；fork 和小助手跟着来源。每个阶段记一份不含 Key 的路由快照（`conversation_stages.provider_route`：服务商、协议、地址、模型列表），重放和重启后接回运行中的进程只读快照。下一阶段怎么走只在 `decideRoute` 一处算：服务商服务这个 Agent 就用它；不服务就用 Agent 自己的账号（移交到 Cursor 时就是这样）；这个 Agent 在会话里跑过的，按跑过的方式继续——服务商被删、没 Key 或不再服务它时拒绝启动（`model-provider-unavailable`），不悄悄回到官方账号。会话上次用的模型服务商不再提供时（列表改了或预设下线了它），阶段改用服务商的默认模型启动，并在聊天里提示一句（`rememberedOnProvider`）；推理强度只在默认模型也有时保留。仍然只在这个服务商的模型里换，不换到别处。原生 session 只在同一条路由（服务商 + 协议 + 地址，`providerRouteKey`）上恢复或 fork，换了就按移交重开。`Conversation.route` 告诉客户端下一阶段走哪：标题栏、每轮开头、输入框里的小标，移交菜单里每个 Agent 是沿用还是用自己的账号。任务用 `TaskLaunchOptions.modelProvider`（不传沿用，`null` 是官方账号），任务一有会话就以会话为准（`model-provider-fixed`）；可在空闲会话中显式更换，或在移交时另选。

**统一选择**（`provider-selection-v2`）：新建任务、会话、例程、团队成员和直接委派可选择服务商，模型目录始终携带所选服务商 ID；服务商失效或删除时保留 ID，提示不可用，不查询本机模型替代。服务商入口在尚未配置服务商时仍显示，并可进入管理页。桌面端按 Agent 保存最近的服务商（`Preferences.defaultProviders`），手机端按电脑和 Agent 保存；已有会话、已保存智能体、小助手和团队快照优先保留自身或上级配置，不被新建默认值覆盖。原生账号的小任务模型与服务商的小模型在设置中分别选择。

**会话更换服务商**：`conversations.setModelProvider` 只允许非托管会话在空闲且无排队消息时操作；智能体配置、团队、群聊及小助手仍沿用上级配置。校验新服务商后停止旧进程，清除旧模型、推理强度和原生账号选择，用新路由接续历史。显式切换标记保存在会话选项 `providerExplicit`，即使重启失败或 core 重启，重试也不能恢复到旧的本机路由。任务的启动配置跟随会话更新。运行中的回合或后台任务阻止切换，界面需等结束后再操作。例程的服务商随目标保存，团队成员的服务商随运行快照冻结；调度使用服务商时不等待本机订阅额度恢复。

**周边**：标题、翻译、提交说明、分支名在服务商会话里直接对服务商发一个请求（`provider-request.ts`，和测试连接共用），用它的小模型，不走 Agent 的 CLI；记成「未计价」，只记 token，不算费用和节省。服务商阶段的用量上报不算 Agent 官方账号的，定时任务和用量上限后的自动续跑也不看官方额度。用户 MCP 服务器经启动器启动时，进程带 `ANTUMI_MODEL_PROVIDER` 标记就去掉 Key 变量，以及指向 ZCode 服务商文件的那几个变量。

**服务商套餐用量**（`core/src/plan-usage/`）：编程或 Token 套餐的额度用服务商里存的 Key 读，跟着服务商下发（`ModelProvider.planUsage`，没有新 RPC，走 `modelProviders.list` / `modelProviders.changed`）。客户端解析不了的读数（比如新版 core 加的窗口类型）只丢掉这一项，`.catch(undefined)`，不弄坏整张列表。哪些预设读得到只写在 `plan-usage/index.ts` 的 `PLAN_USAGE_READERS` 一处：现在是 MiniMax 国内和海外（`GET /v1/token_plan/remains`，404/405 时退回旧路径 `/v1/api/openplatform/coding_plan/remains`，`Bearer` Key；`*_usage_count` 是剩余次数，按量的套餐只给百分比，只取文本模型那一项）和智谱、Z.ai GLM Coding Plan（与 ZCode 共用 `glm-plan-usage.ts` 的解析，Key 不带 Bearer）。读取器的约定见 `plan-usage-reader.ts`：`(provider, apiKey) => { windows, plan }`，Key 被拒（401/403 或服务商的鉴权错误码）抛 `UsageFetchError('auth-expired')`，其余抛 `request-failed`；请求走 `fetchPlanJson`（带服务商的额外请求头、15 秒超时、不跟随重定向、回应超过 256 KB 不读），只发往预设的主机（`planOrigin`）。新增一家只要写一个读取器文件、在注册表加一行，轮询、协议和界面都不用动。`PlanUsageService` 每 15 分钟读一次（30 秒内不重复），用量页「立即刷新」（`usage.refresh` 的 `onManualRefresh`）和保存了新 Key 的服务商（store 的变更回调里 `sync()`）立刻读；每次读取拿一个令牌，服务商改了 Key、地址、预设、请求头或被删时，进行中的读取什么都不写，store 也按同一份标识（`planIdentity`）拒收旧读数。读取失败保留上次的窗口、标为 `error`；`auth-expired` 在界面上读作 Key 无效或已过期、去服务商里更新。桌面端用量页在 Agent 之后逐个列出有读数的服务商，状态栏同样给它们一段，各自的开关存在 `Preferences.hiddenUsageProviders`（服务商 id）。

- **测试连接**（`modelProviders.probe`，`model-provider-probe.ts`）：每个接口、默认模型和小模型各发一个最短的请求，30 秒超时，不跟随重定向，返回服务端原话（截断、去掉 Key）。发往 Anthropic `/v1/messages` 的测试连接和小任务使用去掉 `[1m]` / `[1M]` 后缀的模型 ID。
- **预设是否「已验证」**：用真 Key 在 Antumi 里把支持它的 Agent 都跑过才标，记下 CLI 版本；现在都还是未验证。读得到套餐用量的预设（见上「服务商套餐用量」）在用量页和状态栏显示额度，其余只给控制台链接。
- **mock 端到端**：Claude Code、Codex、OpenCode 的注入都用一个本地模拟服务（三种协议、记录请求）实跑过，包括 settings.json 里指向别处的地址和工具能否读到 Key。改了注入方式或升级 CLI 后要重跑。Pi 没走模拟服务，而是用百炼的真实接口（OpenAI 兼容和 Anthropic 两种，后者走 Bearer）当自定义服务商跑过：模型切到服务商的、bash 和 MCP 服务读不到 Key、命令行和日志里没有 Key、花费不计。

### 账号

Claude Code、Codex 和 CodeBuddy 可以用多个账号（描述符的 `capabilities.accounts`，适配器的 `accounts`），设置 → Agent → 账号（`agent-accounts.ts`）维护。和服务商走同一条路：**每次启动注入环境变量，不改 Agent 自己的配置**——每个账号一个配置目录，进程带 `CLAUDE_CONFIG_DIR` / `CODEX_HOME` / `CODEBUDDY_CONFIG_DIR` 指向它。只作用于 Agent 自己的路由；走服务商的阶段不看账号。

- **本机账号**（id `default`）就是用户自己的目录（`$CLAUDE_CONFIG_DIR` 或 `~/.claude`，`$CODEX_HOME` 或 `~/.codex`），不注入任何变量，删不掉。其它账号在 `<ANTUMI_HOME>/agent-accounts/<agent>/<id>/`，路径创建后不变：Claude Code 2.1 起在 macOS 钥匙串里按 `CLAUDE_CONFIG_DIR` 的原文起名（`Claude Code-credentials-<sha256(NFC(路径)) 前 8 位>`），换个写法就找不到登录。列表、当前账号和自动换号开关存在 `agent-accounts.json`；登录凭据由 CLI 自己存（钥匙串或目录里的文件），Antumi 只读、从不刷新 token。
- **共享**（`agent-account-home.ts`）：账号目录里的条目是指向本机目录的软链（Windows 上目录用 junction），所以会话历史只有一份，换号后原生 session 原样恢复，不走移交。Claude 链 `projects`、`file-history`、`todos`、`plans`、`shell-snapshots`、`session-env`、`paste-cache`、`tasks`、`transcripts`、`history.jsonl`（本机没有就先建）和 `skills`、`plugins`、`agents`、`commands`、`output-styles`（有才链）；不链 `sessions/`（CLI 自己的运行进程登记）。`settings.json` 每次启动前复制一份（CLI 写它是写新文件再改名，软链会被换成普通文件），`CLAUDE.md` 是一行 `@<本机目录>/CLAUDE.md`，`.claude.json` 合进本机的 `mcpServers` 和各项目的 MCP、信任设置，`oauthAccount` 等账号自己的键不动。Codex 除 `auth.json` 和数据库的 `-wal`/`-shm`/`-journal` 外，本机目录顶层每一项都链过去（`sessions`、`archived_sessions`、`history.jsonl` 本机没有就先建）。链之前账号目录里已有的同名目录，里面的东西先挪进本机目录。
- **登录**：添加账号时 core 在终端面板里跑 `claude auth login` / `codex login`（argv，不经 shell），带该账号的环境变量；终端结束后读登录状态和邮箱（Claude 的 `.claude.json` 里 `oauthAccount.emailAddress`，Codex `auth.json` 里 id token 的 email）。删除账号先用它的环境变量跑 `auth logout` / `logout`，再删软链和目录，不碰链到的本机文件。
- **启动**：每个阶段启动时取 Agent 的当前账号（`AgentAccountStore.launch`），先补齐目录再注入，账号记进 `conversation_stages.account`。标题、提交说明这类小任务和模型列表探测也用当前账号。状态栏手动切换只影响之后启动的进程，运行中的阶段保持原账号。
- **API Key 账号**（描述符的 `accountKeys`，适配器 `accounts.keys`，feature `account-keys`）：CodeBuddy 的登录全机只有一份（不在配置目录里），所以本机账号之外的账号都是 API Key，各带一个版本（国际版、国内版、iOA）。`accounts.add` 带 `key` 时不开终端，Key 存进 `CredentialStore`（`agent-account/<agent>/<id>`），账号文件只记版本（`AgentAccount.edition`）；启动时 `keys(apiKey, edition)` 给出 `CODEBUDDY_API_KEY` 和 `CODEBUDDY_INTERNET_ENVIRONMENT`（国际版设成空，免得继承用户 shell 里的值）。`accounts.setKey` 换 Key 或版本；删除时删 Key，不跑退出登录。CodeBuddy 的版本缓存在配置目录的 `local_storage` 和 `settings.json` 里，这两样不共享，共享的是 `projects`、技能、`agents`、`commands`、`plugins`、`.mcp.json`、`models.json`。本机账号的登录在终端里跑 `codebuddy` 的交互界面，起在 `<agent-accounts>/codebuddy/.sign-in` 这个空目录（`signInFolder`），免得它对主目录弹出信任警告；是否已登录看它数据目录 `auth/` 里有没有 `<哈希>.info` 而没有 `.logged-out`。
- **会话的账号**（feature `conversation-accounts`）：会话可以为它的 Agent 选定一个账号，存在会话选项里（`chat_options.<agent>.account`，不加列），`Conversation.chatOptions.account` 告诉客户端。`conversations.create` 带 `account`，或在输入框下方用 `conversations.setAccount` 换：空闲的 Agent 停掉、立即在新账号上恢复同一个 session（任务的会话只停，由任务接着跑），回合进行中拒绝；`null` 回到跟随当前账号。之后每次启动都用它（`keptAccount`，账号删掉了就回到当前账号），不受状态栏切换影响；撞上额度时也不换号，等这个账号的重置（`UsageLimitResumes.switchedTo` 和 `leaveSpentAccount` 都跳过它）。小助手沿用父会话的账号。模型列表探测仍用当前账号，两个版本模型不同时，新建页列出的是当前账号的模型。
- **额度**：`UsageService` 按 Agent + 账号读，每个账号用自己的凭据请求用量接口；运行中的阶段上报的额度记到它所在的账号（`AgentUsage.account`）。定时任务、自动续跑和例程看的是当前账号的额度；开着自动换号且所有账号都用完时，看最早重置的那个。
- **自动换号**（默认开）：一轮撞上额度上限时（`UsageLimitResumes.observe`），阶段在账号 X 上、当前账号还是 X，就按 `pickAccount`（有余量的优先、再看用得少的，跳过未登录和已用完的）换当前账号；别的会话已经换走、新账号还有额度，就直接用它。然后建一个立即执行的续跑（`ScheduledTarget.switchedTo`），续跑先把空闲在旧账号上的阶段停掉（`leaveSpentAccount`），再在新账号上恢复同一个 session、发「继续」；卡片显示「已换到账号…继续」。没有可换的账号就和以前一样等重置。轮询发现当前账号已用完时也会换。
- **待实测**：两个真实订阅账号下，钥匙串命名、跨账号恢复同一个 session（Claude 的思考签名、Codex 的加密推理是否被另一个账号拒绝）、Codex 的 sqlite 经软链读写。若跨账号恢复被拒，就把账号并进 route key，换号改走移交。

### 会话历史隔离

设置 → 会话 → 隔离会话按 Agent 单独启用，默认关闭。会话第一次启动 Agent 时记录原生历史存放方式，后续续聊和重启沿用它。导入的原生会话继续从原来的目录续聊。隔离会话的分支继续隔离。跨目录分支或切换使用分账号目录的会话的账号时，通过 Antumi 的历史移交继续。协议中的旧布尔开关继续对应 Codex，已有设置自动迁入新的按 Agent 配置。

Codex 隔离阶段的 `CODEX_HOME` 和 `CODEX_SQLITE_HOME` 都在 `<ANTUMI_HOME>/agent-homes/codex/`，按账号分目录，服务商有自己的目录。Codex 自己写入会话和索引。启动时复制原账号的 `config.toml` 与全局 Agent 指令，并覆盖 SQLite 与日志路径。文件登录通过符号链接沿用同账号的 `auth.json` 与认证锁，凭据刷新后仍读取同一个账号。系统钥匙串登录按 Codex 目录区分，隔离目录不继承原目录的钥匙串登录。Windows 上使用文件登录时需要当前进程能够建立文件符号链接。原生目录里的插件安装、技能与记忆跟随各自的 Codex 目录。受限聊天平台仍采用自己的启动方式。

- Kimi Code 使用独立的 `KIMI_CODE_HOME`，沿用原配置和 OAuth 凭据目录。
- DeepSeek Harness 使用独立的 `DSH_HOME`，同步常用配置和凭据文件，并在其中安装 Antumi 运行时。
- OpenCode 使用独立的数据库、数据目录和服务发现目录。续聊和原生消息编辑使用同一套路径。可用 Antumi 服务商、环境变量提供的密钥，或在隔离环境运行 `opencode auth login`。隔离环境指 `OPENCODE_DB=<ANTUMI_HOME>/agent-homes/opencode/opencode.db`，`XDG_DATA_HOME` 和 `XDG_STATE_HOME` 分别指向同一目录下的 `data` 和 `state`。OpenCode 2 的 SQLite 库同时保存账号凭据和历史，因此不会复制原数据库。
- WorkBuddy 使用按账号独立的 `CODEBUDDY_CONFIG_DIR`，保留当前账号的启动凭据，`projects/` 留在 Antumi 目录。已有的桌面会话仍沿用共享目录。

- Pi 和 omp 只用 `--session-dir` 指定隔离目录，继续使用原生配置和登录。Pi 连接 MCP 失败后重试时也沿用隔离目录。
- Gemini CLI 使用独立的 `GEMINI_CLI_HOME`，首次复制设置，原生登录凭据不复制。API Key 和 Vertex ADC 可用原环境配置。Google OAuth 可通过 `GEMINI_CLI_HOME=<ANTUMI_HOME>/agent-homes/gemini gemini` 在隔离目录登录。
- Hermes Agent 使用独立的 `HERMES_HOME`，沿用常用配置与 `.env`。文件 OAuth 凭据属于各自的 profile，可在 `HERMES_HOME=<ANTUMI_HOME>/agent-homes/hermes hermes` 中单独登录。
- MiniMax Code 使用独立的 `MINIMAX_DATA_DIR`，沿用原生配置和 `auth/` 凭据目录。
- Kiro CLI V3 使用独立的 `KIRO_HOME`，首次带入 CLI 和 MCP 设置。隔离和续聊使用同一个目录，登录由 Kiro 处理。
- CodeBuddy 与 WorkBuddy 共用同一套做法：按账号独立的 `CODEBUDDY_CONFIG_DIR`，复制设置，链接技能与插件，`projects/` 留在 Antumi 目录。登录在机器级数据目录或账号的环境变量里，不受影响。
- Qoder 国际版和国内版分别使用按账号独立的 `QODER_CONFIG_DIR` / `QODERCN_CONFIG_DIR`。`.auth/` 链接回账号目录，刷新后的凭据仍归原账号；复制设置，链接技能、插件和规则，`projects/` 独立。

### 本地 CLI 代理

设置 → 智能体 → 代理（`AgentProxySettings`，feature `agent-proxy`）在 core 中集中管理本地 CLI 的网络代理策略，存在 `chat-settings.json` 的可选字段 `agentProxy`（0600，不提升 `PROTOCOL_VERSION` 或 `DAEMON_PROTOCOL_VERSION`；`system.agentProxyStatus` 与 `system.testAgentProxy` 不对手机开放）。

- **系统代理读取**（`core/src/system-proxy.ts`）：`readOsProxySettings` 直接读取操作系统代理配置（Windows 注册表 `Internet Settings`、macOS `scutil --proxy`、Linux `gsettings` 尽力读取），与进程环境变量分开解析，支持 HTTP / HTTPS / SOCKS 字段并在日志中脱敏凭据。远程 SSH / WSL 后端上读取的是 core 所在主机的代理，桌面端不会向远端注入本机代理地址。
- **策略解析与隔离**（`core/src/agent-proxy.ts`、`protocol/src/agent-proxy.ts`）：按全局模式（`none` / `system`（默认）/ `manual`）与每个本地 CLI 平台的策略（`followGlobal` / `useProxy` / `noProxy`，列表按 `AGENT_KINDS` 动态生成，同一 CLI 的账号与团队成员共用；用户没选时取描述符的 `proxyPolicy`，服务在中国大陆的 Kimi Code、CodeArts 默认 `noProxy`，其余 `followGlobal`）在启动时实时解析，不修改系统环境变量或 core / daemon 的公共环境。`followGlobal` 优先保留显式设置的代理环境变量（启动参数里账号或服务商给的优先，其次是 core 进程环境），否则沿用全局代理；`useProxy` 先经 daemon 的 `unsetEnv` 清除继承代理变量（含大小写变体与 `npm_config_*proxy*`），再注入全局代理，全局无有效代理时界面提示；`noProxy` 清除继承代理变量且不主动注入，但不绕过系统级 TUN 或透明代理。Windows 仅注入规范大写变量以避免 Win32 大小写重名冲突，POSIX 同时注入大小写。`NO_PROXY` 始终保留本地回环（`localhost,127.0.0.1,::1`），确保本机 RPC 与 OAuth 回调不经代理。daemon 早于 `unset-env` 时清不掉继承的变量，改为把要清的代理变量设为空串（`blankProxyUnset`），代理策略本身不会让启动失败；其余要清的变量照旧拒绝启动。
- **作用范围与脱敏**：用户新开的内置终端使用 `followGlobal`，因为打开 shell 时尚未选择 CLI。注入全局代理时，终端会同时保留启动环境已有的 `NO_PROXY` 条目。从账号页启动的登录终端仍使用对应 CLI 的策略。覆盖聊天 / ACP / 受限管道启动、登录与退出 PTY、模型目录探测、快速请求、CLI 安装升级、额度预热，以及 core 侧各 CLI 专属的 HTTP 请求（`fetchWithAgentProxy` 为每次调用绑定独立的 `undici` `ProxyAgent` / `Agent`，仅对 undici 将 `socks5h:` 规范为 `socks5:`，不干扰 Antumi 其余无关网络请求）。启动与请求前通过 `ensureFresh` 刷新系统代理状态，配置改动对新启动的 CLI 进程立即生效，无需重启 Antumi。状态返回、连接测试结果与报错信息均通过 `redactProxyUrl` / `sanitizeProxyErrorMessage` 脱敏代理用户名与密码。

## 5. 内置浏览器


聊天界面里的 Agent 可以用 Antumi 托管的浏览器看页面：Antumi 的 MCP 服务给每个聊天会话提供一组 `browser_*` 工具——`browser_navigate` 打开页面，`browser_snapshot` 读无障碍树快照（每个可交互元素带 ref），`browser_click` / `browser_type` / `browser_press` / `browser_hover` / `browser_scroll` / `browser_select` 按 ref 操作，`browser_wait` 等待，`browser_screenshot` 截图，`browser_console` 读控制台、失败的请求和最近网络记录（含 HTTP 4xx/5xx，可传 `requestId` 按需读取请求和响应详情），`browser_tabs` 管标签页，`browser_bookmarks` 在用户的收藏里找地址。截图会显示在对话的卡片里。

- **运行位置**：浏览器就是 Antumi 应用自带的 Chromium，标签页由桌面端主进程持有：关窗口、刷新界面都不影响它，退出应用才结束。应用没开时，Agent 的浏览器工具会提示先打开 Antumi。不用下载任何东西。
- **弹窗**：用户点击后页面用 `window.open` 要一个自己的窗口时（带尺寸或 `new-window`，登录、支付这类流程），桌面端开一个同会话的子窗口，而不是换成一个标签页：登录页要靠 `window.opener` 把结果送回来，标签页给不了它，`window.open` 只会拿到 null，谷歌账号验证这类登录就停在原地。窗口挂在打开它的标签页下（也是父窗口的子窗口，所以拆出去的浏览器面板放回主窗口时登录弹窗会跟着关），最多 4 个，随标签页关闭，顶层跳转照旧过站点确认；弹窗里的点击和输入记到所属标签页上，弹窗里再开的弹窗同样处理。Agent 点击触发的、页面自己弹出的以及没有尺寸的链接（含 `target` 带名字的链接）都保持原来的标签页流程，普通链接的 `_blank` 也是标签页。
- **下载与上传**：主进程监听浏览器分区的 `will-download`，文件保存到系统下载目录下的 `Antumi`，以独占创建预留重名后缀，避免覆盖已有文件。地址栏「下载」显示字节数与进度，可取消、打开文件或显示文件位置；没有标签页时仍能查看，最近 100 条已结束记录保留到应用退出，进行中的记录不裁剪。状态经宿主事件、core 通知送到正在看浏览器面板的客户端；`browser_downloads` 只返回当前会话发起的下载，可按标签页筛选。`browser_upload` 接受文件输入框或上传按钮的 ref 和 core 所在机器的绝对路径，最多 10 个普通文件、总计 20 MiB；core 校验并有界读取字节，发给宿主后由 Playwright 设置文件，支持点击按钮动态创建的文件选择器。上传遵守标签页归属、用户控制权和并发规则，只读模式不提供上传。文件内容通过宿主线路传递，桌面端不必访问 core 的本地路径；下载路径则在浏览器所在机器上。
- **隔离与登录态**：所有标签页共用一份持久会话（Electron 的 `persist:antumi-browser` 分区），所以登录态在所有会话间共享；标签页按会话隔离，Agent 只看到自己会话的标签页，删除会话时关闭 Agent 创建的标签页，用户共享的标签页撤销共享后保留。
- **User-Agent**：这个会话的 User-Agent 换成本机 Chrome 会发的样子（同样的平台，`Chrome/<主版本>.0.0.0`），去掉 Electron 默认带的应用名和 `Electron/…`（`user-agent.ts`）。否则 Google 登录会把它当作内嵌在应用里的浏览器而拒绝，用 Google 账号登录的网站就进不去。客户端提示（`Sec-CH-UA`）仍是 Chromium 自己的。
- **站点确认**：`localhost`、`127.0.0.1`、`[::1]`、`*.localhost`、`*.test` 直接打开；其他站点在一个会话里第一次访问时，对话里弹出确认卡：允许一次、本会话允许、始终允许这个网站或拒绝。「本会话允许」只在内存里记这个会话和主机名；「始终允许」按完整的主机名记进 core 数据库的 `browser_sites` 表（`www.zhihu.com` 不含 `zhuanlan.zhihu.com`），所有会话都不再问，重启后仍有效，在 设置 → 集成 → 浏览器 里可以移除（`browser.sites` / `browser.forgetSite`，feature `browser-sites`）。它是确认卡 `choices` 里的 `allowAlways`，决定仍是 `allowForSession`，旧客户端只看到原来三个选项。门禁和会话的权限模式无关，全部放行也照样确认。25 秒没有回答时 Agent 会收到「等待用户确认」，你回答后它再试一次就能打开。门禁拦的是顶层导航（Agent 的打开、你在画面里点的链接、重定向都算），页面自己加载的资源不拦。你在标签页里点击或打字后的几秒内（`DRIVING_MS`），这个标签页归你，去哪儿都不用确认；你刚点的链接要新开窗口时，新开的标签页或弹窗同样归你（桌面端 `user-input.ts` 看原标签页 2 秒内有没有你的点击，Agent 正在操作时不算），Agent 点开的、页面自己弹出的仍要确认。它只覆盖 Antumi 的浏览器：Agent 自己的 shell 工具、`terminal_run` 里的 curl/wget 等命令、脚本和原生 socket 的出网都不经过这道门，需要沙箱或代理层的出口白名单。
- **浏览器面板**：状态栏右下角的浏览器按钮（或 ⌘L，其他平台 Ctrl+L，同时把光标放进地址栏）打开右侧的浏览器面板，和终端面板一样可以拖宽、最大化。右侧面板列出当前会话和你自己的标签页，切回会话时恢复上次选中的页；没有选中会话时只列出你自己的标签页。从端口或助手的卡片打开别的会话的页面时，面板暂时列出那个会话的标签页，切换会话后恢复跟随。拆为独立窗口后可查看所有会话的标签页。用「＋」可以开你自己的标签页：这种标签页不属于任何会话，Agent 看不到，打开什么站点也不会问你。Agent 用浏览器时，对话里出现一个浏览器示意窗（这一回合访问过的标签页、当前页的地址和「打开」），浏览器在后台跑，点标签或「打开」才展开面板并选中那个标签页；标签页关闭后示意窗保留最后一次成功操作的标题和地址，「打开」改为不可点击的「已关闭」，关闭的标签仍可在卡片内切换回看；当前聊天订阅自身标签列表，其他回合或浏览器面板中的关闭操作也会同步到历史卡片（工具结果的格式见 `describeClosedTab`）；在 设置 → 集成 → 浏览器 里可以改成 Agent 第一次用浏览器时自动打开。
- **独立窗口**：浏览器、文件、Git、终端可从面板标题栏拆成各自的系统窗口，并放回主窗口。Git 的项目和工作区随窗口交接，主窗口的会话切换不会覆盖独立窗口的项目；从 Git 窗口进入任务、会话、冲突终端或交给 Agent 排查时，面板带着目标返回主窗口。主进程 `PanelWindows` 只持有窗口和待接收的交接消息；文件编辑器在取快照时读取仍挂载的编辑内容，包含多项目目录、文件标签和草稿。主窗口注册监听后主动领取消息，处理完成才确认；主进程在应用存续期间保留未确认的消息，主窗口关闭或重载不丢弃。放回面板或向聊天发送内容时，主窗口不存在则重建；macOS 单纯关闭独立窗口不重开主窗口，Windows/Linux 关闭最后的文件窗口时先重建主窗口，避免应用退出而丢掉文件交接。聊天输入及浏览器截图、选区、诊断的目标选择统一由主窗口处理，待 core 数据就绪后加入草稿并回传是否成功。独立窗口显示自己的错误和授权弹窗。浏览器原生视图只挂在当前宿主窗口，原窗口迟到的卸载通知不能移除新窗口的页面；关闭面板不关浏览器标签或 daemon 的终端会话。
- **页面**：面板里直接显示选中的标签页本身，铺满面板，和普通浏览器一样可以点击、输入（Esc 回到应用，Shift+Esc 把 Esc 发给页面）、改地址、后退刷新，也能关标签页、截图存成图片。地址栏右侧可以把页面固定成手机、平板等尺寸，固定尺寸的页面在面板里等比居中显示；Agent 调用 `browser_navigate` 或 `browser_tabs new` 时也可以传 `viewport`，之后一直保持到再改。你操作时标签页标为「你在操作」，Agent 对它的调用会被拒绝并被告知等待，5 秒没动作或点「交还给 Agent」后恢复。在页面上点击一个会新开标签页的链接时，宿主在 `tabs` 事件后对刚加入的标签发 `userInput`；core 的 `BrowserService` 据此发出 `showTab`，界面借已有的 `browser.showTab` 通知切到新打开的标签页。地址栏的收藏、下载等菜单是 DOM 弹层，原生视图要先撤下才看得见：撤下前 `WindowSlot.snapshot` 把当前标签页截成 JPEG，渲染进程解码后铺在 `.browser-stage` 里，原生视图恢复后再撤掉，页面不会变成空白。
- **右键菜单**：主进程监听标签页的 `context-menu` 事件，用 `browser-context-menu.ts` 按页面提供的东西生成原生菜单（链接上可打开或复制链接，可编辑页有撤销重做、剪切复制粘贴、全选，处处可后退、前进、重新加载和复制页面地址）并 `Menu.popup()` 弹出，文案跟随界面语言。「在新标签页中打开链接」按用户点击链接同样的方式打开新标签，并向 core 发 `userInput` 事件。
- **引用到会话**：地址栏的「发送到会话」可以引用选中文字、选取元素（文字、选择器、HTML、计算样式及局部截图）、截取整个可见页面或框选区域。选取时暂停 Agent 操作，Esc 或「取消」退出。内容和图片追加到当前会话草稿，保留已有输入，不自动发送；没有当前会话时打开新会话草稿。图片走 core 的附件存储，页面脚本不接触 Electron 或文件系统。
- **共享页面**：自己打开的标签页可以通过「共享给 Agent」授权给一个指定会话。用户原始所有权保留，Agent 仅能看到本会话获得授权的标签页；共享当前站点不放宽其他标签页或其他站点的导航权限。停止共享不关闭、不刷新页面；会话删除时共享页回到用户名下，Agent 创建的页面仍关闭。修改共享要等正在执行的 Agent 操作完成。
- **诊断**：地址栏的「开发者工具」提供控制台与网络面板，最近 100 条请求记录方法、状态、耗时和传输错误，详情按需读取；请求正文最多 8 KiB、响应正文最多 16 KiB，跳过二进制和已知超过 128 KiB 的响应。常见密钥字段在请求头、响应头、JSON 和表单正文中隐藏；发送到会话前可在草稿中查看。原生 DevTools 使用独立窗口；Electron 调试连接会被其占用，因此打开前暂停 Agent 并断开 Playwright，关闭后重新建立每页 CDP 代理与导航权限拦截，保持原标签页、登录态和页面输入。原生 DevTools 打开期间的请求与控制台输出以其自身面板为准。
- **升级**：早期版本下载到 `~/.antumi/browser/` 的 Chromium 和 profile，在新版 core 第一次启动时自动删除；网站需要重新登录。
- **收藏**：地址栏的星标收藏或取消收藏当前页，旁边的收藏按钮列出全部收藏，可搜索；点一条在当前标签页打开，按住 ⌘（Windows 上 Ctrl）在新标签页打开。收藏存在 core 的 `bookmarks` 表，一个地址只存一条，最多 5000 条，变动经 `bookmarks.changed` 同步到所有窗口。只收 http(s) 网址，书签小程序（`javascript:`）和 `chrome://` 之类的页面导入时跳过。
- **浏览历史**：内置浏览器打开过的 http(s) 页面记进 core 的 `browser_history` 表，按「地址 + 谁打开的」各存一条（`opened_by` 存对话 id，用户自己的为空串），记最近一次访问的时间、标题和访问次数。每次跳转按动作判断来源：Agent 的调用进行中（标签页事件里的 `agentActing`）或刚结束 3 秒内（重定向、页面脚本自己的跳转）算该对话的 Agent；否则用户在操作（`userDriving`）算用户；都不是就归标签页的主人，借给对话的标签页仍算用户的。超过 90 天的、超出 10000 条的最旧的在记新页面时删掉。客户端用 `browserHistory.search` 按词查（标题和网址都匹配，多个词要同时出现），默认只查用户自己的，`agents: true` 连 Agent 打开的一起查；`order` 按最近访问（默认）或访问次数排。`browserHistory.changed` 只通知有变动，显示历史的地方自己重新查。没有标签页时浏览器面板以卡片列出「常去页面」（按访问次数排，前 12 个），可搜索、删除单条、清除全部，Agent 打开的条目标出所属对话。卡片上的网站图标由渲染进程直接取站点的 `/favicon.ico`，取不到时画首字母，颜色按域名从 `--graph-*` 里取，IP 这类没有字母的地址画地球。「含 Agent 打开的」开关存在桌面端偏好里，常去页面和地址栏补全共用；地址栏补全按最近访问排。地址栏输入时下拉给出匹配的页面，上下键选、回车打开，Esc 收起。通过 `browser-history` 能力判断支持。
- **导入收藏**：收藏菜单里的「从其他浏览器导入」由桌面端主进程读文件（`bookmark-import.ts`），渲染进程分批（每批 500 条）交给 core 的 `bookmarks.import`，已有的地址跳过。Chromium 系浏览器（Chrome、Edge、Brave、Arc（仅 macOS）、Vivaldi、Chromium）直接读各 profile 的 `Bookmarks` 文件，profile 名取自 `Local State`，所在文件夹记成「书签栏 / 工作」这样的路径。Safari、Firefox 的收藏库要额外权限或被浏览器锁着，所以走它们导出的 HTML 收藏文件（Netscape 格式，各浏览器都能导出）。只读收藏，不碰 cookie 和密码。
- **新标签页**：用户点「新建标签页」时，桌面端主进程通过系统 URL 处理程序识别默认浏览器，`browser-homepage.ts` 只读该浏览器的主页设置。Chromium 系读取 `Local State` 的最近使用 profile 及其 `Preferences` / `Secure Preferences`，优先取网页新标签页地址、其次自定义主页；使用内置新标签页时取搜索服务的网页地址，Chrome / Chromium、Edge、Brave 的默认回退分别为 Google、Bing、Brave Search。Firefox 读取默认 profile 的 `prefs.js` 主页（多个地址只取第一个），Safari 读取 macOS 的主页配置。浏览器专用页面和扩展不迁移，未知浏览器、配置不可读时保留空白页；启动页列表、已有标签页、cookie 和密码不读取。地址通过桌面桥交给现有 `browser.newTab`，不改变 Agent 或带指定地址的新标签页，也不改变 core 的站点权限规则。
- **Agent 查收藏**：`browser_bookmarks` 按关键词在收藏里找地址（标题、网址、文件夹都匹配，多个词要同时出现），用户说「去后台看看」却没给地址时用。它是只读工具，和浏览器工具一起提供，只读工作区和群聊成员也有。
- **Codex**：Codex 对 Antumi 的 MCP 工具不弹自己的确认，所以站点确认是它唯一的闸；Claude Code 对打开页面和点击、输入会弹它自己的确认，只读的快照、截图、滚动、等待、控制台、标签页列表和查收藏已放行。

## 6. 终端与端口

### 终端面板


状态栏右下角的终端按钮（或 Ctrl+`）打开右侧的终端面板，里面是你自己的登录 shell，可以开多个标签。新终端的工作目录跟着当前选中的内容走：任务的 worktree、会话的项目，都没有时是 home。shell 由 daemon 托管，隐藏面板或关闭窗口都不会结束它；关闭标签或在 shell 里 `exit` 才会结束。面板可以拖动调宽，也可以最大化。用鼠标在终端里选中一段文字，松开处会出现「引用到对话」，点一下就把这段作为引用放进对话的输入框：Agent 自己开的终端引用到它的会话，否则引用到当前打开的会话或任务聊天；打字、滚动或取消选中时按钮收起。

**颜色与编码**：终端像别的终端应用一样告诉程序自己能显示颜色：`TERM=xterm-256color`、`COLORTERM=truecolor`、`TERM_PROGRAM=Antumi`，你没设 `CLICOLOR` 时补上 `CLICOLOR=1`（macOS 的 `ls` 靠它上色）。macOS 和 Linux 上，环境里没有 UTF-8 区域设置（`LC_ALL`、`LC_CTYPE` 都空，`LANG` 为空、`C` 或 `POSIX`，比如从 Finder 启动的应用继承 launchd 的环境）时补上 `LANG`（macOS 为 `en_US.UTF-8`，其它为 `C.UTF-8`），否则 zsh、readline 按 ASCII 处理输入，中文会乱码；已有的设置不动。Agent 跑命令和安装 CLI 的标签也一样。

**彩色提示符**（设置 → 外观，默认开）：shell 是 zsh、而你从没设置过提示符时，Antumi 的终端换成带颜色的提示符：当前目录、git 分支，上一条命令失败时 `%` 变红。做法同 VS Code 的 shell 集成：新终端的 `ZDOTDIR` 指向 `~/.antumi/shell/zsh/`，那里的 `.zshenv`、`.zprofile`、`.zshrc` 依次先读你自己的同名文件（你设了 `ZDOTDIR` 就从那里读），`.zshrc` 读完把 `ZDOTDIR` 还回去，所以 `.zlogin` 和在里面再开的 shell 都只读你的。只有提示符仍是 macOS 或 zsh 的默认值才替换；自己设过 `PROMPT`、用 oh-my-zsh 或 starship 的不受影响。不写你的任何文件，只影响 Antumi 里新开的终端。bash、fish 和 Windows 的 shell 保持原样。想要更多信息的提示符，可以装 [starship](https://starship.rs)，或在 `~/.zshrc` 里自己写一行 `PROMPT`。

终端栏的书签按钮是**常用命令**：点一条就打进当前终端。每条命令可以选「直接执行」（自动按回车）或只填到命令行、按回车前再改；可以对所有终端显示，也可以只在某个项目的终端里显示（任务的 worktree 算作它的项目）。先在终端里选中一段文字再点「添加常用命令」，会直接带进命令框。命令存在 core 里，多个窗口同步，最多 200 条。

### 开发服务端口


状态栏右下角的端口按钮打开独立的端口面板，列出 Antumi 托管终端和 Agent 子进程正在监听的 TCP 端口，按任务、会话或终端分组。可以切换为只看当前任务 / 会话，打开内置浏览器、定位所属终端或停止监听进程；停止前会重新核验进程身份和端口归属，不会结束其他终端或 Agent。普通终端里的 shell 保留，Agent 命令自然结束后标签保留输出；AI 调用 `terminal_stop` 时停止命令并关闭自己创建的标签，命令已结束也能关闭，需要日志时先读。工具通过带可选 `close: true` 的 `terminals.stop` 在 core 内校验归属后移除，结果的可选 `closed` 标明是否已关闭；旧客户端不带这个参数时仍保留日志，新工具连接旧 core 时也如实说明标签保留。面板打开时每两秒刷新，隐藏后停止扫描。

端口归属优先跟随终端 / Agent 的进程树。用户自己的 shell 只有在实际工作目录能唯一对应任务 worktree 或会话时才关联，多个会话共用目录时仍按终端显示。macOS 和 Linux 能读取实际工作目录；Windows 的普通 shell 按终端显示。core 启动 Agent 和终端时会在环境变量 `ANTUMI_OWNER` 里写上归属（`conversation:<会话 id>` 或 `terminal:<终端 id>`），它们启动的进程都会继承。进程树断了的服务（启动它的 shell 退出、Agent 已停止，进程被系统接管），daemon 会读它的环境变量，仍归到原来的会话或还开着的终端下，也能停止；Agent 让终端里的命令起的服务归到会话，关掉标签也找得到。环境变量在 macOS 上用 `ps -E` 读，只读得到当前用户、非 Apple 自带程序的进程；Linux 读 `/proc/<pid>/environ`；Windows 读不到，只看进程树。没有归属的系统服务、Docker 容器内服务、只监听 unix socket 的进程，以及环境变量被清空后启动的服务不在列表中。端口发现依赖 macOS 的 `lsof` / `ps`、Linux 的 `ss`（或 `lsof`）/ `ps`、Windows 的 PowerShell。

可以在项目或任务 worktree 的 `.antumi/ports.json` 中给端口命名：`{"ports":[{"port":3000,"label":"Frontend"},{"port":8080,"label":"API"}]}`。配置只给已发现的端口加标签，修改后自动生效，格式有误时仍显示端口。端口面板不分配端口，也不提供远程转发。

### 项目配置：setup 与 check

项目可以在仓库里提交 `.antumi/project.json`，三个字段都可选：

```json
{ "copy": [".env", "apps/web/.env.local"], "setup": "pnpm install", "check": "pnpm typecheck && pnpm test" }
```

- `copy`：新建 worktree 时，从项目里复制到 worktree 的文件或目录，只认相对路径。默认不复制任何东西，也不按 gitignore 复制，因为被忽略的文件里还有缓存、构建产物和本机凭据。源头缺失的路径跳过，worktree 里已有的不覆盖，指向项目外（`..`、符号链接）的路径不复制。
- `setup`：复制完成后，在新建的 worktree 里运行。只在这次启动新建 worktree 时运行一次，复用已有 worktree 不再运行。任务的 Agent 等 setup 结束后才收到第一条消息；setup 失败不阻止启动，失败输出的末尾会附在第一条消息里。在 worktree 里开始的会话同样会先运行 setup。
- `check`：用户提交验收时，在每个 worktree 里运行。全部通过后任务才进入待验收；任何一个失败，任务保持执行中，输出末尾发给 Agent 修复。团队任务暂不运行 check。

桌面端新建普通和 worktree 会话使用 `deferStart + deferWorkspace`（core 声明 `deferred-workspace`）：先保存会话并进入聊天页、显示首条消息，再由 `conversations.continue` 校验模型、解析项目路径并读取 Git 起点；需要时切换项目分支，或创建 worktree、确认配置并运行初始化，最后启动 Agent 和发送消息。准备计划保存在 `conversations.workspace_preparation`，重启或重试仍使用同一工作区；准备与 Agent 启动共用启动锁，不能在源项目中提前启动。配置确认可以选「本次不运行，继续」，这次跳过复制与 setup，不记为已信任，也不影响其他会话或后续验收检查。

配置始终从项目本身的 checkout 读取，不读 worktree，所以 Agent 改 worktree 里那份不会改变要运行的命令。命令由用户的登录 shell 执行，cwd 是 worktree 根目录，另有环境变量 `ANTUMI_ROOT_PATH`（项目）和 `ANTUMI_WORKTREE_PATH`。命令显示在终端面板的独立标签里（`Terminal.purpose`），Agent 也能用 `terminal_read` 读取；用户可以在面板里停止。

命令来自仓库，不一定是用户写的，所以第一次运行前要用户确认：core 在 `~/.antumi/project-trust.json` 里按仓库记下 setup 和 check 的哈希，哈希对不上时拒绝启动或提交（`project-config-untrusted`）。桌面端随后显示这些命令，用户允许后再试一次。只改 `copy` 不需要重新确认。文件格式有误时同样拒绝（`project-config-invalid`），不会悄悄跳过 setup。

这个文件也可以在应用里填：设置 → 项目，每个最近用过的项目一行，显示配置了哪几项，「项目配置」打开表单（复制的文件每行一个，setup 和 check 各一个文本框）。保存由 core 写回项目里的 `.antumi/project.json`（`projects.writeConfig`，格式化后写，空项不写，全部清空则删除文件；原文件损坏也直接覆盖），并把写入的命令记为已允许：是用户自己填的，不必再确认。不是 Git 仓库的目录用不到 worktree，拒绝写入。表单上的「按项目填入建议」请 core 看项目根目录（`projects.suggestConfig`）：已有给 Superset（`.superset/config.json`）或 Conductor（`conductor.json`）写的 setup 就沿用；否则按清单文件认项目类型——Node 按锁文件选 pnpm、yarn、bun 或 npm，check 用 package.json 里的 typecheck 和 test 脚本；Go、Cargo、uv / Poetry / pip、Maven / Gradle、Bundler、Composer 各有一套命令，认出几种就依次串起来；根目录下的 `.env`、`.env.local` 这类本地文件列进复制。只填表单里还空着的项，不改用户已经写的；只看根目录，子目录里的项目（如 `server/go.mod`）认不出来。

第一版不做服务启动编排、拆除和端口自动分配，这些和端口面板、浏览器的职责重叠。

## 7. 从源码运行

需要 Node ≥ 22.13 和 pnpm 12（`npm i -g pnpm@12` 或 `brew install pnpm`）。

```bash
pnpm install
pnpm dev          # 同时启动 daemon、core 和桌面端
```

也可以分开启动，方便单独看日志：

```bash
pnpm dev:daemon
pnpm dev:core
pnpm dev:desktop
```

测试或截图时不要碰 `~/.antumi` 里的真实数据：用 `ANTUMI_HOME` 指到另一个目录，daemon、core 和桌面端就是一套独立的实例（各自的数据库、daemon socket、worktree 和 core.json）。`~/.antumi-demo` 是这样一个现成的测试目录，里面有一个 `todo-web` 小项目可以拿来建任务：

```bash
ANTUMI_HOME=~/.antumi-demo pnpm dev
# 要用 CDP 驱动或截图时，给桌面端加调试端口：
ANTUMI_HOME=~/.antumi-demo pnpm --filter @antumi/desktop run dev --remoteDebuggingPort 9333
```

Windows 的 PowerShell 里这样设：`$env:ANTUMI_HOME = "$HOME\.antumi-demo"; pnpm dev`。

## 8. 打包与安装


macOS 可以打包成 dmg，Apple 芯片和 Intel 各一个：

```bash
pnpm install
pnpm dist:mac     # 产物在 packages/desktop/dist/Antumi-<版本>-macos-arm64.dmg 和 -macos-x64.dmg
```

`dist:mac` 依次执行 electron-vite 构建、`bundle-backend`（esbuild 把 core、daemon 和 MCP 服务各打成一个 JS，附上 node-pty 的 macOS 预编译）和 electron-builder。打包的 App 由 Electron 自带的 Node 运行这些文件（`ELECTRON_RUN_AS_NODE`），所以**装了 App 的机器不需要 Node 和 pnpm**，只需要 `claude` / `codex` CLI 本身。

安装：打开 dmg，把 Antumi 拖进「应用程序」。启动时 App 会检查 `~/.antumi/core.json`，没有在运行的 core 就自动拉起随附的 daemon 和 core（日志在 `~/.antumi/logs/`）；App 开着时 core 没了（`core.json` 不在，或它的端口拒绝连接、写它的进程也已退出，比如在 Windows 上被直接结束），窗口找 core 时也会照这样再拉起一次，超时不算没了，正在安装更新时不拉；Agent 的查找用的是登录 shell 的 PATH，所以 CLI 装在 Homebrew 或 `~/.local/bin` 都能找到。和从源码运行时一样，关闭或退出 App 不会停掉 core、daemon 和正在跑的 Agent。

Windows（x64）打成 NSIS 安装包，在 macOS 上也能打（electron-builder 自带 NSIS 和 wine）：

```bash
pnpm dist:win     # 产物在 packages/desktop/dist/Antumi-<版本>-windows-x64.exe
```

`bundle-backend` 按 `--platform` 只带目标平台的 node-pty 预编译，Windows 上是 win32-x64（含 ConPTY）。安装按用户进行，默认装到 `%LOCALAPPDATA%\Programs\Antumi`，不需要管理员权限；窗口用系统自己的边框，不显示 Electron 的默认菜单栏。打包的 App 在 Windows 上直接用资源管理器给它的 PATH，npm（`%APPDATA%\npm`）和 Claude Code 原生安装（`%USERPROFILE%\.local\bin`）的目录都在里面。

几个注意点：

- **macOS 签名**：没有 Apple 开发者证书，打包时由 afterPack 钩子 `packages/desktop/scripts/mac-adhoc-sign.mjs` 给 App 做 ad-hoc 签名：由内向外逐个签，`Resources/backend` 里 node-pty 的 `pty.node` 和 `spawn-helper` 也签上，最后用 `codesign --verify --deep --strict` 检查。找到证书时，electron-builder 会在这之后重签并覆盖。不能放在 afterSign：electron-builder 26.0 没签任何东西时会跳过那个钩子。这个签名不过 Gatekeeper，但少不了：签名坏掉的 App（Electron 原来的签名在打包改写 Info.plist 后就失效了），macOS 不让它发系统通知，请求在 App 里就报 `UNErrorDomain` 错误 1，根本到不了通知中心。
- **在别的 Mac 上安装**：拖进「应用程序」，`xattr -dr com.apple.quarantine /Applications/Antumi.app`（或双击被拦后去「系统设置 → 隐私与安全性」点「仍要打开」），然后打开；第一次发通知时选「允许」。本机构建的不带隔离属性，直接打开即可。用下面的命令确认签名完好，应该看到 `valid on disk` 和 `Identifier=dev.antumi.desktop`：

  ```bash
  codesign --verify --deep --strict --verbose=1 /Applications/Antumi.app
  codesign -dv /Applications/Antumi.app 2>&1 | grep Identifier
  ```
- **收不到 macOS 通知时**：
  - 先用上面的命令确认签名。
  - 确认是从「应用程序」打开的，不是在 dmg 或「下载」里直接运行的：从这些地方运行的 App 会被系统挪到临时路径去跑，通知照样发不出。
  - 机器上只留一份 Antumi，同一个 bundle id 有多份时系统可能认到别的那份。`mdfind "kMDItemCFBundleIdentifier == 'dev.antumi.desktop'"` 能列出所有副本。
  - 再看「系统设置 → 通知 → Antumi」：是否允许通知，提醒样式是不是「无」。macOS 只在第一次发通知时问一次是否允许，那个框错过或没点，之后就按「不弹出」处理，要到这里手动打开。`open "x-apple.systempreferences:com.apple.Notifications-Settings.extension"` 能直接打开这一页。
  - 再看专注模式有没有开着。
  - Antumi 只在窗口不在前台时发通知，窗口在前台时没有通知是正常的。
  - 想看系统怎么判，用 `/usr/bin/log stream --predicate 'process == "usernoted" AND eventMessage BEGINSWITH "Presenting" AND eventMessage CONTAINS "dev.antumi.desktop"'`，再触发一条通知。行尾是 `as banner` 或 `as alert` 说明弹出来了；`as none` 说明通知已经进了通知中心，但授权或提醒样式没开，问题在上面那一条；一行都没有，说明请求根本没到系统，回去查签名。要写完整路径：zsh 里的 `log` 是 shell 内置命令。
- **正式分发**要 Apple Developer ID 签名和公证，有了它用户才不必处理隔离属性。Windows 上 SmartScreen 会拦一次，点「更多信息 → 仍要运行」；正式分发需要代码签名证书。
- **和源码版共用数据**：两者都用 `~/.antumi`（任务库、worktrees、会话记录）和同一个 daemon socket，可以混用；谁先启动，core 就是谁的。
- **卸载**：删除 App 即可（Windows 在「设置 → 应用」里卸载）；`~/.antumi` 里是任务数据和 worktrees（可能有未合并的工作成果），确认不要了再删。

### 应用更新

core 是 Node 进程，Node 的 `fetch` 不读系统代理：VPN 以系统代理方式工作时，浏览器和 App 更新（Chromium 网络栈）能连上 GitHub，core 直连却超时。所以 core 启动时装一个全局 undici dispatcher（`system-proxy.ts`）：有 `HTTPS_PROXY`/`HTTP_PROXY`（含 `NO_PROXY`）就用它们，否则 Windows 读注册表里的 Internet Settings（`ProxyEnable`、`ProxyServer`、`ProxyOverride`），macOS 读 `scutil --proxy`；每 30 秒重读一次，开关 VPN 不用重启。回环地址和系统列出的例外直连，只有 SOCKS 或 PAC 脚本的设置不支持，按直连处理。这只影响 core 自己的请求（插件、宠物、版本查询、服务商、MCP over HTTP 等），不改 Agent 的环境变量。请求失败时（`network-failure.ts`）不再只报 Node 的「fetch failed」，而是说出地址、是否经代理、原因（超时、被中断、证书校验失败等）和可以试什么；宠物下载失败时设置页把这句原样显示出来。插件和宠物解压到临时目录后改名到位，Windows 上杀毒软件扫描刚写入的文件时会让改名短暂报 EPERM/EBUSY，所以那里最多重试 10 秒（`patient-rename.ts`），别的平台不重试。

主进程的 `AppUpdater`（`desktop/src/main/app-update.ts`）在启动 10 秒后、之后每 6 小时，向 GitHub 的 Releases 接口要最近 20 个版本，挑出比当前高的最新正式版（用户在 设置 → 更新 打开「接收测试版」时也算预发布），把结果推给窗口：状态栏出现「新版本」，设置里显示状态、手动检查和跳过。跳过的版本和测试版开关存在 userData 的 `update.json`。只有打包的 App 会去查；`ANTUMI_UPDATE_API` 可以把它指向一个模仿 GitHub 接口的本地服务，用来手动试一次更新。不登录的接口每个出口 IP 每小时只有 60 次，多人共用的 VPN 很快用完，返回 403 或 429；这时改读 `github.com/<仓库>/releases.atom`（不计入这个额度），按标签挑版本（带 `-` 的算预发布），再从该版本的 `SHA256SUMS` 得到安装包和摘要，照常校验。早于这个文件的版本，或拿不到它时，只给发布页，不运行没校验过的安装包。走订阅时没有更新说明。Chromium 的网络错误（`net::ERR_…`）在界面上统一说成连不上 GitHub。

macOS 上没有 Developer ID，Squirrel 式的自动更新用不了（它要求新旧版本同一张证书），所以 App 自己换自己（`app-bundle-swap.ts`）：用 Chromium 的网络栈（走系统代理）下载 dmg，按 Release 资产的大小和 `sha256` digest 校验，挂载后确认 `CFBundleIdentifier` 和版本号对得上，`ditto` 到 App 旁边的 `.Antumi-update.app`，去掉隔离属性并 `codesign --verify`，再两次 `rename` 把旧版挪成 `.Antumi-previous-<时间>.app`、新版放到原位（第二步失败会把旧版挪回去）。新版不用 `app.relaunch()` 拉起：由旧进程直接拉起的进程，macOS 仍把它算在改了名、随后进废纸篓的旧版名下（TCC 归属），它拉起的 core 也一样，于是两个名字轮流要文件夹权限；改由一个脱离旧版的 `/bin/sh` 等当前进程退出（最多 30 秒，免得撞上单实例锁），再经 LaunchServices（`open -n`）打开新版，起不来时才退回 `app.relaunch()`。新版本启动后把这些留下的副本移到废纸篓。下载由 App 自己写入，不带隔离属性，所以新版本和旧版本一样直接打开。交换前先停掉 daemon 和 core（`mac-update-backend.ts`）：它们从 bundle 里的可执行文件运行，交换后还活着的话，会一直以改了名、进了废纸篓的旧版（「.Antumi-previous-…」）的名义向 macOS 要文件夹权限。停法和 Windows 相同（见下段），只是在复制新版之前先用 daemon 的 `list` 列出仍活着的会话，有就先列给用户，不白复制一遍；daemon 和 core 都确认退出后才交换，交换失败时旧版放回原处、后台重新拉起。本机覆盖时先退出 App 再换 bundle，或走上面「停后台再换」。手动拖 dmg 或备份改名覆盖时，旧 daemon 和同版本的 core 仍会留下：它们从旧那份 App 启动，会以旧 App 的名义要文件夹权限。daemon 启动时若还有 Agent 或终端在跑，App 开着期间每 5 分钟再请它 `retire` 一次，等它什么都不跑时退出，由新版重新拉起；同版本但不是这份构建的 core 一起换掉，会话都在 daemon 里。daemon 启动时异步取一次 inode 并缓存，之后每次 `info` 再取正在映射的路径和 bundle：改名后 `process.execPath` 仍可能是原路径，bundle 改名后路径也会变。仅打包的 macOS App 除版本外还核对路径和 inode；同一版本号但来自改名副本、同路径却是旧 inode、或不报身份的旧 daemon，都算不是当前这份。报了路径但拿不到 inode 时只比路径。有会话时窗口提示那份旧名字，并允许确认后停下会话再换；替换失败时界面会说明。Linux AppImage、WSL 和远程服务器只比版本，不拿 Mac 上的 `Antumi.app` 路径去比。ad-hoc 签名的身份绑定每次构建，换版本后文件夹等隐私授权仍可能要重新给，这只有固定的签名证书能解决。从 dmg 里直接运行、被 Gatekeeper 搬到 AppTranslocation、或所在文件夹不可写时不能换，界面改为给出安装包下载链接和手动步骤。

Windows 不让覆盖正在运行的 exe，而 daemon 和 core 就是安装目录里的 `Antumi.exe`（`ELECTRON_RUN_AS_NODE`），NSIS 安装程序还会 `taskkill` 掉当前用户所有的 `Antumi.exe`。所以安装前，界面先请 core 立刻收掉空闲待命的聊天 Agent（`conversations.releaseIdle`，和空闲 30 分钟后收掉一样，下一条消息在同一会话上接上；回合中、等用户回答、后台还有命令或子 Agent 的不算空闲），再请 daemon 退出（`retire`），然后让 core 退出（`stopBackendForInstall`）。daemon 只在没有活着的会话时同意，同意后立即拒绝新的启动（`daemon-retiring`），不会在回答和退出之间起新进程；不同意时返回仍活着的会话，界面按终端标签和会话列出来，可以打开，终端标签可以直接关掉，认不出的写成 Agent 的临时进程或无法识别的进程。开着的终端标签即使没在跑命令也算活着：shell 内部也能跑工作（如 PowerShell 的 cmdlet、线程任务），进程树证明不了它空闲，所以不会被当成空闲收掉。这时更新面板不报失败，在清单上方写明中断风险，主按钮换成「停止并安装」，点它即同意停止清单里的这些。之后，先给清单内的进程退出机会，再强制停止超时的会话。期间新出现的会话需要重新确认；仍在运行的会话留在阻塞清单里。取消和重试都保留已下载的安装包。daemon 和 core 都要看到进程确实退出（daemon 的 pid 来自 `info`，用 `process.kill(pid, 0)` 得到 ESRCH 为准）才运行安装程序；连接超时之类说明不了什么，算作没停，报「后台没有按时退出」，并把已停掉的部分重新拉起。之后用 `/S --updated --force-run` 静默运行安装程序：装进注册表里记下的原安装位置，跳过向导，装完启动新版本。只有 NSIS 装的 App（旁边有 `Uninstall Antumi.exe`）才这样更新，别的情况给下载链接。

Linux 上只有 AppImage 换自己（`app-image-swap.ts`）：运行中的 AppImage 由环境变量 `APPIMAGE` 指出位置，下载并校验后复制到它旁边的 `.<文件名>.update`，`chmod 755` 后 `rename` 到原文件名上，桌面快捷方式和启动器照样指向它；正在运行的版本还开着旧文件，不受影响。App 本身的可执行文件在 AppImage 的挂载目录里，退出后就没了，所以经 AppImage 重启（`app.relaunch({ execPath: APPIMAGE })`）。所在文件夹不可写时不能换。从 deb 装的没有 `APPIMAGE`，归包管理器管：只提示新版本，下载链接给 deb。

「后台自动更新」默认开启，保留用户明确关闭的选择；开关和跳过、测试版设置一起原子写入 `update.json`。沿用启动 10 秒、每 6 小时的版本检查，只在后台下载和校验，不在用户使用期间主动重启。下载完左下角直接显示「安装并重启」，点击即安装，旁边的展开按钮查看详情、发布页或跳过该版本。不点击就等下次启动：完整且有 SHA-256 摘要的安装包存在 userData 的 `updates/`，校验完成才原子写入 `pending.json`。主进程在创建窗口、启动 backend 之前读这份记录，重新校验版本、架构、大小和摘要，再应用并重启进入新版；这个过程不依赖网络。关闭开关、跳过版本、关闭测试版选项都会阻止相应下载的自动安装，已完成的下载仍可手动安装。新版本运行后清除已应用的待安装记录，避免循环安装。损坏、缺失、未下载完的包不运行；后台下载失败间隔 10 分钟重试。Windows 继续通过 daemon 的原子 `retire` 保护后台 Agent 和终端，有进程运行或无法确认后台退出时保留安装包、进入原版本并显示原因，自动安装不会强制停止工作。macOS 同样先请后台退出再交换 bundle，规则相同。


### 自动发布

发版要改的文件和逐步操作见 [RELEASING.md](RELEASING.md)。

[Release 工作流](../.github/workflows/release.yml) 在推送 `v*` 标签时运行：校验五个应用包的版本号与标签一致、运行类型检查和测试，分别在 macOS 和 Windows 上打包，再创建 GitHub Release 并上传 DMG 和 EXE。发布说明取自 `CHANGELOG.md` 对应版本；带 `-alpha`、`-beta` 等后缀的版本标为预发布。

发布前先更新并提交版本号和更新日志，再创建、推送标签，例如 `v0.19.2`。工作流使用内置 `GITHUB_TOKEN`，仅发布阶段有 `contents: write` 权限，无需额外配置个人令牌或签名证书。macOS 继续使用 ad-hoc 签名，Windows 安装包不签名。

也可以在 Actions → Release → Run workflow 中选择 `main`，输入已推送的标签手动运行。两个平台都构建成功后才发布；中途失败留下的草稿可重跑，已发布的 Release 不会被覆盖。工作流须先提交、推送到默认分支，首次 GitHub 运行才能验证云端构建环境。

## 9. 开发与验证


```bash
pnpm typecheck    # 各包 tsc
pnpm test         # vitest
pnpm build        # 构建桌面端
pnpm dist:mac     # 打包 macOS 应用，见上面的「打包与安装」
pnpm dist:win     # 打包 Windows 安装包
```

## 10. 已知限制与下一步

- **验收**：按项目配置的测试命令在 worktree 里跑，结果放进检查器；合并分支
- **WSL**：后端跑在发行版里、Windows 只留界面，设计见 [WSL.md](WSL.md)，未实现
- **SSH 执行宿主**：给 git、PTY 操作加上 `hostId`
- **Windows**：代码按 Windows 写好了，也有单元测试，但还没在 Windows 实机上验证过，也没有 Windows CI 和代码签名，应用内更新也没在实机上试过；named pipe 没有设 ACL；「用…打开」的应用列表只有 macOS 有
