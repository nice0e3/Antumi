# 插件

插件给 Antumi 增加内容。它可以提供任务来源、自带页面（SDK 0.2.0 起），也可以在后台读写 Antumi 里的任务和会话、响应任务状态变化等事件、按时间运行、提供命令和设置（SDK 0.10.0 起，见[插件后台](#插件后台设置宿主事件定时和命令)），还可以在 Antumi 自己的位置放面板、概览卡片、徽标和聊天卡片，在输入框里提供 `@` 引用和补充上下文（SDK 0.11.0 起，见[插件界面](#插件界面视图徽标和聊天卡片)和[输入框](#输入框-引用和补充上下文)），也可以只带数据：技能、斜杠命令、MCP 服务、宠物、Markdown 主题和界面配色，这样的包不运行任何插件代码（带 MCP 脚本的包除外，见下）。插件不提供 Agent 接入。带代码的插件是可信的本机程序：独立 Node 进程隔离崩溃，但不限制文件或网络访问；登录和同步会把对应来源的凭据交给它。因此每个插件在 manifest 里写明自己会访问什么（[访问清单](#访问清单)），安装和更新前 Antumi 把它列给你确认。

[安装与使用](#使用) · [访问清单](#访问清单) · [数据贡献](#数据贡献) · [开发来源插件](#开发一个任务来源插件) · [插件页面](#插件页面) · [插件后台](#插件后台设置宿主事件定时和命令) · [插件界面](#插件界面视图徽标和聊天卡片) · [输入框](#输入框-引用和补充上下文) · [主题和配色](#主题和配色) · [上架插件市场](#上架插件市场) · [开发模式](#开发模式) · [Manifest](#manifest) · [通信协议](#协议-v1)

## 使用

### 插件市场

「设置 → 插件」里的「插件市场」列出可以安装的插件，按名称排序，不排名、不标推荐；每一项写明作者（发布它的 GitHub 账号或组织）、带来的内容类型和扫描状态，可按名称、描述或作者搜索。点「刷新市场」会重新读取。

市场背后是 `flyhero/antumi-plugins` 仓库里的一份索引（`market/plugins.json`）。core 只在你打开市场或点「检查更新」时读取它，启动时不读，读到后缓存在本机，一小时内不重复读；读取失败时显示上次保存的列表，没有保存过就显示应用自带的列表，并告诉你是哪一种。

扫描状态有两种：

- **已扫描 vX.Y.Z**：索引里钉住了这个版本的 ZIP 和它的 SHA-256，并对这个版本跑过自动扫描。安装时 core 只下载这个文件，解压前先核对哈希，包里的插件 ID、版本和访问清单与索引不一致就拒绝安装。
- **未经扫描**：没有可钉住的版本。安装时下载最新的正式 Release，由你自行负责，下载前也没有访问清单可看，装好后才会列在已安装的插件里。

「已扫描」不是「安全」。扫描是基于规则的静态检查，不用任何 AI 模型，只看打包后的文件里写得出来的东西，故意规避的人总能做到；它抬高做坏事的门槛，并让访问范围的每次变化被人看到。有问题的版本被发现后，索引会标记它：你装着这个版本时，插件旁显示原因，但 Antumi 不会替你停用或卸载，是否继续用由你决定；索引也不会再把它当作可更新的版本。

当前的八个来源插件（GitHub、Jira、Linear、禅道、飞书项目 / Meegle、TAPD、GitLab、CNB）在各自发布声明了访问清单的版本之前进不了索引，所以先以「未经扫描」列在应用自带的列表里，安装方式和以前相同。索引里有了某个插件的条目后，以索引为准。

### 安装前的确认

不论从市场、本地目录、ZIP 还是 GitHub 项目安装，Antumi 都会先读出包里的 manifest，弹出确认框：插件名称、版本、含不含代码、访问清单，以及它是「已扫描」还是「未经扫描，由你自行负责」。点安装后才会真正装上。同一个插件已经装着、新包要求更多访问时，框里只列新增的几项。

装上的就是框里给你看的那个包：客户端把看过的插件 ID、版本、访问清单、含不含代码（ZIP 还有它的 SHA-256，市场条目是索引里的哈希）一起交给 core，core 重新下载后对不上就拒绝，什么都不装，提示你重新查看。GitHub 上的 Release 在你看框和点安装之间换了，装上的不会是换过的那个。

包里写的插件 ID 和一个已装插件相同、却来自别处（另一个 GitHub 仓库，或者已装的来自 GitHub 而这个是本地文件），Antumi 拒绝安装，不把它当成更新：否则它会接手原插件的设置、密钥和数据。要换用这个包，先卸载原插件。同一个仓库（大小写不论）、市场条目列出的新旧仓库之间，以及两次都是本地目录或 ZIP 的，照常当作更新；本地文件说不出来源，分不出是谁的包。

装好的插件在「设置 → 插件」里显示自己的名称和说明、「不含代码」标记、一行访问摘要（点开是完整清单）、它带来的内容，以及没能生效的内容和原因。

### 更新

- 从市场装的插件，新版本只从索引得知：插件发了新 Release，要等它被扫描并写进索引（通常不超过一天）才会提示更新，没列入索引的 Release 不会被提供。市场里的插件一律如此，包括从原来的推荐列表装上、且 ID 和仓库与索引条目一致的。
- 其余的安装记录（本地目录、ZIP、自己的 GitHub 项目、fork）更新方式不变，见下，界面不显示「已扫描」。
- 新版本比已装版本多要求了访问，更新前会再次确认并列出新增的几项，不确认就继续用现在的版本。允许的只是列出的这几项：确认后 core 拿到的版本又多了别的（Release 在这期间又换了），会再列一次新增的问你。
- 切回旧版本后，市场或 Release 上那个更新的版本还留在本机，不再显示为可更新，从版本菜单切过去即可。

## 从其他位置安装

也可以安装本地目录、ZIP 或 GitHub 项目。目录和 ZIP 的根目录必须有 `manifest.json`；目录安装会复制文件，后续修改开发目录不会改变已安装版本（要边改边试，用[开发模式](#开发模式)）。GitHub 填写项目地址（`https://github.com/owner/repository`，或 `owner/repository`），安装最新正式 Release：只有一个 ZIP 时直接安装，有多个时在界面里选择。安装来源仍可带 `tag`、`tagPrefix` 和 `asset`（市场里未经扫描的条目用它们定位各自的发布）；未指定标签时使用最新正式 Release，显式 `tag` 优先于 `tagPrefix`。按 ZIP 名安装的记录（界面安装 GitHub 项目时会记下 ZIP 名）若名字带版本号（`<名字>-1.2.0.zip`），更新时找带同名不同版本 ZIP、版本最高的正式 Release，不要求它是仓库最新的 Release，所以多插件仓库里别的插件发版不会挡住更新；接口限流时从发布页由新到旧最多查 20 个 Release。多个 ZIP 又没指定 `asset` 时拒绝安装。API 分页每页 100 条、最多 10 页；超限要求显式标签，不猜测版本。API 限流时按发布网页分页筛选，最多 10 页。查 Release 先用 GitHub 接口；接口因同一出口 IP 请求过多拒绝（403、429，多人共用的 VPN 常见）时，改从仓库的发布页读标签（`releases/latest` 的跳转）和附件列表（`releases/expanded_assets/<标签>`），下载地址同样只接受该仓库的 `releases/download/`。

安装文件放在 `ANTUMI_HOME/plugins/<id>/<version>/`（默认 `~/.antumi/plugins/`）。`active.json` 原子记录启用状态、当前版本、安装来源和来源 ID 归属。版本目录不覆盖；重新开发需要增加版本号。手动更新使用原安装来源，GitHub 更新按可选标签前缀检查最新正式 Release；不兼容版本拒绝安装。界面可以切换到保留的旧版；切换到要求更多访问的旧版或新版同样会先确认。

安装和更新先检查包、Antumi 版本、协议握手和已有设置。切换前暂停该来源，取消登录与请求、等待正在提交的数据完成，再校验设置和原子替换指针；失败继续使用旧版。首版不支持数据迁移，更新必须兼容已有配置及凭据格式，不允许增删来源 ID。

core 启动时不再为每个插件起一个进程：不读环境变量、且已在这个协议版本下握手过的插件，启动时只读它的记录，需要同步或调用时才启动；只带数据的包从不启动进程。开发中的插件除外：它们的文件随时可能改过，启动时各握手一次。

登录和筛选条件仍在「集成」的对应来源页面设置。停用会移除来源入口、停止同步，并撤下它带来的技能、斜杠命令、MCP 服务和宠物；卸载删除插件程序和这些内容，但保留来源设置、凭据和导入任务。来源 ID 的归属也保留，防止其他插件接管凭据。

启用着、但启动时没能加载的插件（文件被改过、目录不见了、不再满足 Antumi 版本），和重新加载失败的开发中插件一样，撤下它带来的内容（技能、斜杠命令、MCP 服务、宠物、主题和配色），直到它再次加载成功；你对这些内容的选择保留。

卸载时插件的设置和密钥（选了删除时还有数据）先删，不受插件文件能不能删掉影响：Windows 上还有智能体开着它的 MCP 脚本时，文件可能暂时删不掉，这样的目录和崩溃留下的安装临时目录、不再被引用的版本目录，在下次启动 core 半分钟后清掉。

## 独立维护的来源插件

八个插件统一在 `flyhero/antumi-plugins` 仓库维护，目录为 `plugins/github`、`plugins/jira`、`plugins/linear`、`plugins/zentao`、`plugins/meegle`、`plugins/tapd`、`plugins/gitlab`、`plugins/cnb`。插件 ID 为 `antumi.<来源>`，来源 ID 为 `github`、`jira`、`linear`、`zentao`、`meegle`、`tapd`、`gitlab`、`cnb`。Antumi 主仓库在 `packages/core/src/plugins-market-snapshot.json` 里放一份市场快照：离线时市场显示它，上面还没有钉住版本的八个插件也列在这里（名称、说明、仓库地址、标签前缀、旧仓库列表）。主仓库不保存或打包这些插件的 ZIP、源码与依赖。

这份快照里的条目没有钉住版本时，安装取该标签前缀（`github-v`、`jira-v`、`linear-v`、`zentao-v`、`meegle-v`、`tapd-v`、`gitlab-v`、`cnb-v`）下版本最高的正式 Release，跳过草稿与预发布，按公开 Release 读取；仓库尚未发布 ZIP 时安装会提示重试，不改变现有数据。

旧版已安装的 GitHub 插件继续从用户插件目录加载；旧 `bundled` 安装记录仍可读取，通过市场条目的 GitHub 仓库检查更新。原四个 `flyhero/antumi-plugin-*` 仓库的安装在用户主动检查更新时迁移到新仓库；只匹配条目明确列出的旧地址，不迁移本地安装或自定义 fork。新包验证成功后才保存来源变更，同版本也会保存新来源，失败保留原记录。不会覆盖已有安装或自动重新启用被停用、卸载的插件。

Jira 的站点、JQL、凭据及已导入任务继续保留。升级不会自动安装 Jira；用户在市场里点 Jira 后，core 接续旧 `jira: builtin` 归属并使用原实例设置，成功安装后归属改为 `antumi.jira`。未安装或下载失败时不改写旧数据。旧 `jira.json` 的配置迁移仍由 core 负责，与插件下载分开。

插件仓库根目录运行 `npm ci && npm run check`，得到各 `plugins/<slug>/dist/plugin/` 和带版本号的 ZIP。普通 CI 只检查和上传构建产物；推送与插件版本匹配的 `<slug>-vX.Y.Z` 标签后，Release 工作流验证并只上传对应插件的 ZIP。预发布不作为默认安装的版本，已有 Release 不覆盖。应用构建只处理自身运行时，不需要访问插件仓库或网络。

连接缺少 `plugin-market` 能力的旧 core 时，客户端仍显示原来的推荐列表和直接安装；缺少 `plugin-access` 时安装和更新不弹访问确认。

## 访问清单

manifest 的可选字段 `access` 写明插件会碰什么。没有它的带代码插件在界面上显示「未提供访问清单」，只带数据的包没有什么可写，显示「不含代码」。它分两部分，区别在 Antumi 管不管得住：

- **Antumi 里的数据（`antumi`）**：插件向 Antumi 要的数据范围，每项可带一句理由 `why`（最多 200 字符）和英文翻译。这一部分由 Antumi 逐次强制执行：插件的后台通过[宿主](#调用上下文和宿主)向 Antumi 要数据时，每个方法都对应一个范围，清单里没有它就被拒绝（`access-denied`），没有商量；订阅事件也一样，缺了范围的事件不会发给插件。**没有 `access` 的插件什么都得不到**，连自己的键值存储也不行。
- **本机和外部（`network`、`files`、`processes`、`networkFromSettings`）**：插件自己的说法。带代码的插件是普通 Node 进程，文件和网络访问拦不住，Antumi 不做限制，扫描只核对代码里的主机、子进程和文件模块有没有写进这里。安装界面里这部分单独成段，标题写明「插件自述，Antumi 不做限制」。

```json
"access": {
  "antumi": [
    { "scope": "tasks:read", "why": "读取任务标题，写进通知", "translations": { "en": { "why": "Reads task titles for the notice" } } }
  ],
  "network": ["https://api.example.com"],
  "files": [{ "path": "~/Documents/notes", "mode": "read" }],
  "processes": ["git"],
  "networkFromSettings": true
}
```

四个数组都可以省略，默认为空。

| 字段 | 含义与限制 |
|---|---|
| `antumi` | 范围列表，最多 16 项，同一范围不能重复，范围见下表 |
| `network` | 会访问的站点，写成完整的 https 源（`https://host`，端口不是默认值时带上，不带路径），不支持通配，子域名要单独列；最多 32 项，每项最多 300 字符 |
| `files` | 会读写的路径，`mode` 为 `read` 或 `write`（写包含读）；最多 16 项，路径最多 500 字符 |
| `processes` | 会运行的其他程序的名称；最多 16 项，每项最多 200 字符 |
| `networkFromSettings` | 只能写 `true`：还会访问用户在它的设置里填写的地址。自建的任务来源说不出固定的站点，用这一项如实说明；代码里写死的站点仍要列在 `network` |

core 在远程机器上时，`files` 和 `processes` 指的是那台机器，界面上会说明。

`antumi` 里可用的范围（界面上显示第二列的说法），以及每个范围放行的宿主方法和事件：

| 范围 | 界面上的说法 | 放行的宿主方法和事件 |
|---|---|---|
| `tasks:read` | 读取任务 | `tasks.list`、`tasks.get`；事件 `task.created`、`task.deleted`、`task.statusChanged` |
| `tasks:write` | 创建和启动任务 | `tasks.create`、`tasks.start`、`tasks.complete` |
| `conversations:read` | 读取会话列表和状态 | `conversations.list`、`conversations.get`；事件 `conversation.created`、`conversation.archived`、`turn.ended`、`request.waiting` |
| `conversations:content` | 读取会话内容 | `conversations.items` |
| `conversations:send` | 向智能体发消息，让它执行操作 | `conversations.create`、`conversations.send`、`chat.card` |
| `workspace:read` | 读取代码改动和 PR | `workspace.changes`、`workspace.diff`、`workspace.pullRequest`；事件 `pullRequest.changed` |
| `sources:read` | 读取任务来源的事项 | `sources.inbox`、`sources.item`；事件 `source.itemArrived`、`source.commentArrived` |
| `agents:read` | 读取智能体配置 | `agents.list` |
| `usage:read` | 读取用量 | `usage.summary`；事件 `quota.alert` |
| `routines:run` | 运行例程 | `routines.run` |
| `model:quick` | 使用你的模型额度 | `model.ask` |
| `notify` | 发送通知 | `notify` |

不要求范围的：键值存储 `storage.*`，视图和徽标的 `ui.refresh`、`ui.setBadge`、`ui.clearBadge`（给任务或会话放徽标要能读它，见[徽标](#徽标)），以及插件自己的 `plugin.installed`、`plugin.updated`、`plugin.uninstalling`。发送前补充上下文（[`promptContext`](#发送前补充上下文)）要同时有 `conversations:content` 和 `conversations:send` 两个范围。方法和事件的细节见[宿主方法](#宿主方法)和[事件](#事件)。

只声明读的范围，写操作照样会被拒绝；一项范围只放行表里写的方法，不连带别的。`conversations:content` 单列，是因为会话里的话最敏感：读到会话列表和状态不等于能读内容。

### 缺了范围会怎样

- **宿主方法**：返回错误 `access-denied`，消息写明缺的是哪个范围。插件能在运行时发现并给用户一句话，不会悄悄失败。
- **事件**：manifest 里订阅了某个事件却没有它需要的范围，Antumi 在安装时就拒绝这个包（manifest 无效）。
- **没有 `access` 字段**：宿主方法一律 `access-denied`。声明了事件、定时或命令的插件没有 `access` 没有意义，市场的扫描会拦下它（见[上架插件市场](#上架插件市场)）。
- **旧插件**：从来没有声明过清单的旧插件，访问清单不会让它们失去原有的功能：它们不用宿主。

### 什么时候再次询问

更新（或切换到另一个保留的版本）后的清单比正在运行的多了任何一项，就先确认，不确认就继续用现在的版本：新增的范围、站点、路径、程序，或新开的 `networkFromSettings`，两部分都算。这些不算多：理由或翻译变了；一个路径从读写改成只读，或者已经能写的路径又列了只读。

清单之外，这两样也算多，一起列出：原本不含代码的包开始含代码（有了后台，或者 MCP 服务用上了包里的脚本）；新增的 MCP 服务（按名字算，同名但换了地址或换成脚本的也算），远程服务列出地址，因为智能体会把工具调用发过去，不管 `network` 里有没有写它。

从来没有声明过 `access` 的插件，第一次补上清单时整份清单都要确认，自述的站点、路径、程序也算新增：以前没有清单，你没看过它会碰什么。

客户端把你确认过的新增项交回 core，core 只放行这些；版本对不上就拒绝（`plugin-package-changed`），多出来的就再拒绝一次（`plugin-access-widened`），并在拒绝里附上实际新增的项，客户端照着列出来再问。早于这套确认的客户端不传这些：新装照旧不检查；它们发来的 `acceptAccess` 只放行 core 上次报给客户端的、同一个版本的新增项（切换到保留的旧版本例外，本机的文件不会变）。

## 数据贡献

插件可以在 `contributes` 里直接带数据，Antumi 把它们收为自己的记录，归这个插件所有。收下这些内容不运行任何插件代码；一个只有数据贡献、没有 `entry` 的包叫数据包，从不由插件启动进程，也不需要 SDK；其中不带 MCP 脚本（`main`）的才是「不含代码」。每类最多 16 项，一个插件至少要有一项贡献。

一个只带一条技能和一条斜杠命令的数据包：

```json
{
  "id": "acme.review-kit",
  "version": "1.0.0",
  "name": "评审工具包",
  "description": "代码评审用的技能和一条命令。",
  "translations": { "en": { "name": "Review kit", "description": "A skill and a command for code review." } },
  "engines": { "antumi": ">=0.23.3-beta.3 <1.0.0" },
  "contributes": {
    "skills": [{ "path": "skills/review-checklist" }],
    "chatCommands": [{ "name": "review", "description": "按清单评审改动", "prompt": "按评审清单检查当前改动：$ARGUMENTS" }]
  },
  "access": { "antumi": [], "network": [], "files": [], "processes": [] }
}
```

包里放 `skills/review-checklist/SKILL.md`。对应关系：

| 键 | 写法 | 你会看到什么 |
|---|---|---|
| `skills` | `{ "path": "包内的技能目录" }`。目录里要有 `SKILL.md`，开头的 frontmatter 里 `name` 与目录名一致（小写字母、数字、连字符），`description` 不超过 1024 字符；目录最多 512 个文件，总大小有上限 | 技能库里多一个以 `plugin-` 开头、后接插件 ID（点换成连字符）的条目，来自这个插件。它和仓库来源的技能一样，由你按 Agent 选择启用，新装时一个都不启用；更新、回滚、检查更新和删除只能随插件进行 |
| `chatCommands` | `{ "name", "description", "prompt" }`：名称最多 40 字符，字母数字开头，可含 `_`、`:`、`-`；说明最多 200 字符；提示词最多 20,000 字符，其中的 `$ARGUMENTS` 替换成用户在命令名后输入的内容 | 输入框里多一条斜杠命令，设置里标明来自哪个插件、只读；你可以把它固定到输入框上方，这个选择在插件更新后保留 |
| `mcpServers` | 二选一：`{ "name", "main": "包内的 JS 文件" }` 或 `{ "name", "url": "https://…" }`。名称小写字母、数字、`_`、`-`，最多 32 字符，不能叫 `antumi`；`main` 必须是 `.js`、`.mjs` 或 `.cjs`；`url` 只接受 https，最多 2048 字符 | 「设置 → MCP 工具」里多一个服务，标明来自哪个插件。默认启用并交给支持的 Agent，你可以关掉它或改选 Agent，这些选择在更新后保留；编辑和删除只能随插件进行 |
| `pets` | `{ "path": "包内的宠物目录" }`，目录内容和导入的宠物一样（`manifest.json` 加图片） | 宠物库里多一只，标明来自哪个插件；是否选用由你决定，删除和替换只能随插件进行 |

`main` 脚本不由插件启动，而是由 Agent 像启动你自己添加的 MCP 服务那样启动，用的是运行插件后台的同一个 Node（每次启动时查找，应用或插件更新后不会留下失效路径）；它拿不到环境变量，远程服务也不带请求头。所以带 `main` 的包在界面上显示「含代码」，市场索引的 `code` 也为 true：脚本会在 Agent 用到这个服务时运行，安装前要像对待带代码的插件一样看它。只含数据和远程服务地址的包才是「不含代码」。

名字冲突时用户的优先：斜杠命令或 MCP 服务的名字已经被你、或先装的另一个插件占了，这一项不生效，并在插件的「设置 → 插件」条目里写明原因，不会覆盖已有的；宠物同理，一只宠物的 ID 已有、或与内置宠物同名同样跳过。斜杠命令总数已满（200 条）也会跳过。停用插件，它的全部内容一起消失，重新启用时恢复，卸载时一起删除。同一版本重复应用不写任何东西。

包的限制与其他插件相同（见 [Manifest](#manifest)）。包里的路径不能越出包、不能是符号链接。

还有两类数据给客户端用，不进 Antumi 的库：Markdown 主题和界面配色，见[主题和配色](#主题和配色)。

## 开发一个任务来源插件

插件在自己的仓库开发、测试和发布，通过安装包接入 Antumi。插件市场是可选的分发入口；第三方插件可以直接用本地目录、ZIP 或 GitHub 仓库地址安装。

这一节讲任务来源接口，适用于任务、Bug、需求、Issue 等事项。`type` 表示事项类型，一个来源可以返回多种类型。自带页面见[插件页面](#插件页面)，面板、卡片和徽标见[插件界面](#插件界面视图徽标和聊天卡片)；Agent 接入目前没有可用的 SDK 接口。

### 1. 从模板跑通第一个插件

准备 Node 24、npm，以及 Antumi 主仓库约定的 pnpm 12。下面的命令在 macOS/Linux 终端执行，Windows 可以复制相同目录和文件后运行对应的 npm 命令。

SDK 是 npm 上的 [`@antumi/plugin-sdk`](https://www.npmjs.com/package/@antumi/plugin-sdk)，模板的 `package.json` 已经依赖它。复制模板后直接安装：

```sh
git clone https://github.com/flyhero/antumi.git
cp -R antumi/templates/source-plugin antumi-plugin-acme
cd antumi-plugin-acme
npm install
npm run check
```

插件 SDK 以 MIT 授权，插件不受 Antumi 主体 AGPL-3.0-only 的约束，可以用任何协议发布，包括闭源。模板自带的 `LICENSE` 是 MIT，填上年份和你的名字，或换成你要用的协议，并同步 `package.json` 的 `license`。

首次安装生成的 `package-lock.json` 一起提交，之后独立仓库和 CI 使用 `npm ci`。要试用主仓库里还没发布的 SDK 改动，可以用 `pnpm --dir packages/plugin-sdk pack` 打出 tgz，再 `npm install` 这个文件；这时 `vendor/*.tgz` 也要提交。`node_modules/`、`dist/`、Token 和 `.env` 文件不提交。

模板无需真实平台账号，先返回一条 `EX-1` 演示事项。执行检查后，在 Antumi 的「设置 → 插件 → 从其他位置安装」选择 `dist/plugin/` 或生成的 ZIP，即可验证安装、登录、收件箱和详情拉取。

### 2. 设置自己的标识与配置字段

接入真实平台前，修改下面这些位置：

| 文件 | 修改内容 |
|---|---|
| `package.json` | 包名，例如 `antumi-plugin-acme`，以及插件版本 |
| `manifest.json` | 插件 ID，例如 `acme.tracker`；来源 ID，例如 `acme-tracker`；插件的 `name` 和 `description`、来源的显示名称、设置字段、环境变量白名单、如实的 `access` 和已验证的 Antumi 版本范围 |
| `src/source.ts` | `source.id` 与 manifest 中的来源 ID 保持一致，实现平台 API 调用 |
| `src/source.test.ts` | 替换演示数据，验证你自己的登录、筛选、分页、状态映射与详情 |

插件 ID 使用自己的命名空间；来源 ID 以小写字母开头，只含小写字母、数字和连字符，最多 32 字符。发布后这些 ID 会关联用户的配置、凭据及已导入任务，应保持稳定。`package.json` 与 manifest 中的版本必须相同。

设置字段只在 manifest 声明，由 Antumi 渲染。自建平台可以声明一个地址字段：

```json
{
  "key": "apiBase",
  "type": "url",
  "label": "API 地址",
  "required": true,
  "bindsCredential": true,
  "placeholder": "https://tracker.example.com/api",
  "translations": { "en": { "label": "API URL" } }
}
```

`normalizeSettings` 负责校验和规范化地址，包括平台是否支持自定义域名、端口或部署子目录。`bindsCredential: true` 会在地址变更时退出登录；Token 等密钥通过登录问答获取，不做成设置字段。需要环境变量时，同时写进 manifest 的 `env` 白名单和 `envCredential` 实现。

`engines.antumi` 按实际验证的宿主版本填写，不要直接沿用模板范围。协议都是 v1，也可能只有较新的宿主支持图片等可选能力。

### 3. 实现来源接口

入口沿用模板的 `src/main.ts`：

```ts
import { runSourcePlugin } from '@antumi/plugin-sdk'
import manifest from '../manifest.json' with { type: 'json' }
import { source } from './source.js'

runSourcePlugin({ manifest, sources: [source] })
```

业务对象实现 SDK 的 `SourcePlugin`。设置、凭据存储、登录界面、同步和导入由 Antumi 管理；插件负责与目标平台通信：

| 方法 | 要做的事 |
|---|---|
| `normalizeSettings(values)` | 校验地址、应用默认筛选，返回字符串字典 |
| `login(session, settings, signal)` | 用 `await session.prompt(...)` 获取 Token 等凭据，调用平台验证后返回 `{ credential, account }` |
| `list(settings, credential, signal)` | 分页读取和筛选平台事项，返回最多 200 条 `SourceIssue` |
| `fetch(settings, credential, key, signal, options)` | 读取完整正文、评论，返回事项字段和 Markdown 原文快照；`options.images === false` 时可先不下载图片，用 `imagesDeferred` 写明留下的张数（SDK 0.1.2） |
| `normalizeKey(key)`，可选 | 规范化事项编号，例如去掉空格或统一大小写 |
| `envCredential(env)`，可选 | 从获准传入的环境变量读取凭据，未配置时返回 `null` |

`SourceIssue` 的最小例子：

```ts
import type { SourceIssue } from '@antumi/plugin-sdk'

const issue: SourceIssue = {
  key: 'ACME-123',
  title: '修复登录失败',
  url: 'https://tracker.example.com/issues/123',
  status: '处理中',
  statusCategory: 'doing',
  type: 'Bug',
  priority: 'P1',
  updatedAt: null
}
```

`key` 最多 160 字符，只含字母、数字和 `._/#-`，首字符必须是字母或数字；将平台编号转换为稳定、唯一的值。`statusCategory` 映射到 `todo`、`doing`、`done` 或 `unknown`。`updatedAt` 是毫秒时间戳，缺失时返回 `null`；没有优先级时 `priority` 也返回 `null`。

`fetch` 在同样的事项字段上增加 `markdown`，最多 50,000 字符；图片的返回格式见下方「来源图片」。平台无效凭据、查询错误、事项不存在等情况使用 SDK 的 `SourceError`（SDK 0.10.0 起也可用同样送达用户的 `PluginError`），不要把 Token 或完整响应正文带进错误和日志；来源方法里别的错误，消息会被换成一句通用的提示。

所有网络请求传递收到的 `signal`；登录问题逐个 `await`。每次操作会启动一个新进程，不依赖跨操作的内存状态。stdout 留给 SDK 协议，日志写 stderr。插件只导入公开的 `@antumi/plugin-sdk`，不导入 core、Electron 或私有 workspace 包。完整接口和限制见 [SDK 文档](../packages/plugin-sdk/README.md)。

### 4. 测试、构建与本地安装

```sh
npm run check
```

检查包括类型、单元测试和打包。测试使用模拟平台响应，覆盖登录失败、分页和筛选、事项编号、状态映射、取消请求以及正文转换；有自建站点时验证地址和子目录保留。发布前再用目标平台的真实账号验证权限与 API 版本。

模板生成的目录形态如下，文件名随包名和版本变化：

```text
dist/
  plugin/
    manifest.json
    main.mjs
  antumi-plugin-acme-0.1.0.zip
```

ZIP 根目录直接放 `manifest.json` 与入口，SDK 和运行时依赖已打进 `main.mjs`。用户不需要安装 Node 或执行 npm。选择本地目录安装时选 `dist/plugin/`，不要选含 ZIP 的整个 `dist/`。

需要额外检查安装包时，可回到 Antumi 主仓库执行：

```sh
pnpm exec tsx scripts/verify-source-plugin.ts ../antumi-plugin-acme/dist/antumi-plugin-acme-0.1.0.zip
```

它检查解压、宿主版本兼容及真实插件进程加载，不登录平台、不读用户数据。应用内联调使用独立测试目录：`ANTUMI_HOME=~/.antumi-demo pnpm dev`。目录安装会复制产物，修改源码后要重新构建并增加版本号，再安装新版本。

### 5. 发布到自己的 GitHub 仓库

将插件源码、锁文件及必要的 SDK 包推送到独立仓库。在 GitHub 创建正式 Release，把构建得到的插件 ZIP 作为附件上传；自动生成的源码 ZIP 不是插件安装包。模板 CI 只验证并上传构建产物，不自动创建 Release；需要自动发版时可参考 [antumi-plugins 的 Release 工作流](https://github.com/flyhero/antumi-plugins/blob/main/.github/workflows/release.yml)，用插件标签前缀分别发布。

用户在「设置 → 插件 → 从其他位置安装」选择 `GitHub Release`，填写 `owner/repository` 并确认信任即可安装。默认读取最新正式 Release；测试版需要填写 Release 标签，多个 ZIP 则填写目标 ZIP 的附件名。后续「检查并更新」仍从同一仓库下载。

每次更新同步增加 package 和 manifest 的版本，保持来源 ID、凭据格式和已有设置兼容。安装包不覆盖同一版本，Antumi 会保留旧版供切换。

### 6. 上架插件市场

发布带插件 ZIP 的正式 Release 后，可以把它提交到[插件市场](#上架插件市场)。提交的是插件仓库里的一条索引记录，不是向 Antumi 主仓库提 PR；插件仍由你的仓库独立发布。manifest 里写好 `name`、`description` 和如实的 `access`，是上架的前提。

### 可以参考的完整实现

- [GitHub](https://github.com/flyhero/antumi-plugins/tree/main/plugins/github)：Token 登录、搜索筛选、Issues 与 Pull Requests。
- [Jira](https://github.com/flyhero/antumi-plugins/tree/main/plugins/jira)：JQL、富文本、评论与图片附件。
- [Linear](https://github.com/flyhero/antumi-plugins/tree/main/plugins/linear)：团队和项目筛选、GraphQL 分页。
- [禅道](https://github.com/flyhero/antumi-plugins/tree/main/plugins/zentao)：自定义站点、任务/Bug/需求及 RESTful API v1。
- [飞书项目 / Meegle](https://github.com/flyhero/antumi-plugins/tree/main/plugins/meegle)：官方 MCP 服务、个人 MCP Token、MQL 条件筛选。
- [TAPD](https://github.com/flyhero/antumi-plugins/tree/main/plugins/tapd)：个人访问令牌、需求/缺陷/任务、按处理人和状态筛选、评论同步。
- [GitLab](https://github.com/flyhero/antumi-plugins/tree/main/plugins/gitlab)：gitlab.com 与自建实例（`baseUrl`）、个人访问令牌、Issues；存的 token 也用来开 merge request（见 ARCHITECTURE.md 的 Pull Request）。
- [CNB](https://github.com/flyhero/antumi-plugins/tree/main/plugins/cnb)：cnb.cool 与自建站点（`baseUrl`、`apiBaseUrl`）、访问令牌、Issues，可关闭、重开和发评论。

## 插件页面

插件可以自带页面：安装并启用后，侧栏多一个入口，点开后页面占满主区域（标成[设置页](#设置页sdk-0130)的除外，它在插件的设置里）。页面的界面由插件自己画，Antumi 只负责显示它、把它的调用转给插件的后台。一个插件可以只有页面、没有任务来源。需要 core 声明 `plugin-pages`；连到不支持的旧 core 时侧栏不显示入口。

```
页面（隔离 iframe，插件自己的 HTML/JS/CSS）
   │ postMessage，每条消息带令牌
desktop 渲染进程（PluginPageView）
   │ RPC plugins.pageCall
core（PluginService）──启动──> 插件的 Node 进程
```

### 声明和后台

```json
{
  "contributes": {
    "pages": [{ "id": "reader", "label": "阅读", "translations": { "en": { "label": "Reader" } }, "entry": "page/index.html" }]
  }
}
```

`id` 以小写字母开头，只含小写字母、数字和连字符，最多 32 字符；一个插件最多 4 个页面。`label` 是侧栏入口的名字。`entry` 是页面的 HTML，必须放在包里的子目录中：这个目录下的所有文件都会交给页面，所以不能是包的根目录。包里除 JS、JSON、Markdown 外，还可以有 `.html`、`.css` 和图片（`.svg .png .jpg .jpeg .webp .gif`），不接受字体。

页面可选 `icon: { "path": "M6 4v12h9" }`，声明侧栏入口图标：在 `0 0 20 20` 坐标中画一条 SVG 路径，使用宿主文字颜色、1.6px 描边和圆角端点；加 `"fill": true` 则是在 `0 0 24 24` 坐标中填充的实心图形。路径最多 2048 字符，仅接受路径指令与数字，不接受 SVG 标记或图片地址。未声明或连接旧 core 时沿用通用插件图标。

后台用 SDK 的 `runPlugin` 注册页面可以调用的方法，页面 id 必须和 manifest 完全一致：

```ts
import { runPlugin } from '@antumi/plugin-sdk'
import manifest from '../manifest.json' with { type: 'json' }

runPlugin({
  manifest,
  pages: {
    reader: {
      async list(params, { signal }) { /* 请求外部服务，返回 JSON */ }
    }
  }
})
```

每次调用启动一个新进程，握手后执行一个方法，后台不保留内存；要缓存就放在页面里。方法抛出的错误，消息会原样交给页面，不要带凭据。页面方法和其他后台调用一样，能使用设置、宿主和数据目录（见[插件后台](#插件后台设置宿主事件定时和命令)）。`runSourcePlugin` 保留原有签名，旧插件不用改。

### 页面

页面用 SDK 的浏览器端入口和 Antumi 通信：

```ts
import { connect } from '@antumi/plugin-sdk/page'

const host = await connect()
const topics = await host.call('list', { channel: 'hot' })
```

| | 作用 |
|---|---|
| `call(method, params)` | 调用自己插件的后台，60 秒超时，失败时带着后台给的消息 |
| `theme`、`onTheme` | 应用当前的配色和字体，以 CSS 变量给出（`--bg`、`--surface`、`--text`、`--accent`、`--font`、`--chat-font-size` 等）；SDK 已经把它们设到页面的根元素上，样式里直接用 |
| `locale` | 界面语言，`zh-CN` 或 `en` |
| `state`、`setState` | 页面想留到下次的少量数据（JSON） |
| `open(url)` | 在内置浏览器打开 http/https 链接 |
| `leave()` | 回到会话；设置页里是关闭设置对话框 |

页面在隔离的 iframe 里（`sandbox="allow-scripts"`，没有自己的源），受这条 CSP 约束：

```
default-src 'none'; script-src antumi-plugin:; style-src antumi-plugin: 'unsafe-inline';
img-src antumi-plugin: https: data: blob:; media-src antumi-plugin: https:;
connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'
```

写页面时要注意：

- 脚本只能是外链的普通脚本（打包成 IIFE）。ES module 和内联脚本都不会执行。
- 页面不能联网，数据都经后台取。图片可以直接用 https 地址。
- 没有 `localStorage`、cookie 和 IndexedDB，要留的数据用 `setState`。
- 页面不能跳转，链接用 `open()`。
- 焦点在页面里时，带 ⌘/Ctrl/Alt 的组合键和 F1–F12 由 SDK 转给应用，应用快捷键照常可用。

### 设置页（SDK 0.13.0）

页面加 `"placement": "settings"`，就是这个插件的设置页：它不进侧栏，而在「设置 → 插件」里这个插件那一行的菜单 →「设置」打开的对话框里，画在[声明的设置项](#插件设置)下面（没有设置项时只有它），对话框随之放大成一块设置面板。可编辑的列表、「测试连接」按钮、OAuth 授权这类六种字段画不了的设置，就做成设置页。

```json
{ "id": "setup", "label": "设置", "entry": "setup/index.html", "placement": "settings" }
```

- 一个插件最多一个设置页，声明两个时 manifest 不通过；不写 `placement` 或写 `"sidebar"` 是普通的侧栏页面。
- 它和别的页面一样在隔离的 iframe 里、用同一套 `connect()`，数据经自己的后台方法保存（比如存进插件存储），对话框的「保存」只管上面的设置项。`leave()` 在这里是关闭对话框。
- 对话框关上，页面就卸载，不像侧栏页面那样藏着保留；下次打开从 `state` 恢复。插件停用时设置页不显示。
- 旧版 Antumi 不认识 `placement`，会把设置页当普通页面放进侧栏；旧版 SDK 打包时会丢掉这个字段。依赖它的插件应使用 SDK 0.13.0，并把 `engines.antumi` 设为认识它的版本。

### 离开和回来（SDK 0.4.0）

离开插件页面时，Antumi 不卸载它，只是藏起来，页面里的脚本照常运行；10 分钟内回来，页面原样还在，不重新加载。超过 10 分钟，或者同时藏着的页面超过 3 个时，最久没看的那个会被卸载，下次打开重新加载，靠 `state` 恢复。

页面藏着的时候：

- SDK 把 `document.visibilityState` 报成 `hidden`，`document.hidden` 为真，并触发 `visibilitychange`；回来时报回 `visible`。轮询、定时刷新这类后台工作应当监听这个事件停下来，和普通网页在后台标签里一样。窗口本身被最小化时照样报 `hidden`。
- 新发出的 `call` 先由应用暂缓，页面重新显示时再转给后台；已经在进行的调用照常完成。暂缓超过 50 秒的调用不再发出，直接以错误结束，免得在页面已经超时放弃之后才执行写入。
- `open`、`leave` 和转给应用的快捷键都被忽略：用户这时在看别的页面。`setState` 照常保存。

旧版 SDK 打包的页面收不到可见性消息，`visibilityState` 一直是 `visible`，但调用暂缓和上面的忽略规则同样适用。

### 页面订阅事件（SDK 0.11.0）

页面在前台时可以直接收到插件订阅的事件，不必自己轮询后台。页面端的 SDK 多了 `host.on`：

```ts
import { connect } from '@antumi/plugin-sdk/page'

const host = await connect()
const stop = host.on('task.statusChanged', (event) => {
  // event.name、event.at 和 event.data 与后台收到的事件相同
  void refresh(event.data.taskId)
})
host.onEventStatus((status) => {
  if (status.refused.length > 0) console.warn('没有获准：', status.refused.join('、'))
})
// 不再需要时调用 stop()
```

对应的 manifest 要在 `contributes.events` 里列出这个事件，并在 `access.antumi` 里有它需要的范围（见[事件](#事件)）：

```json
{
  "contributes": {
    "pages": [{ "id": "board", "label": "看板", "entry": "page/index.html" }],
    "events": ["task.statusChanged"]
  },
  "access": { "antumi": [{ "scope": "tasks:read", "why": "任务状态变化时刷新看板" }], "network": [], "files": [], "processes": [] }
}
```

规则：

- **获准和拒绝**：页面订阅的名字由 Antumi 的 core 逐个核对。manifest 没有列出的事件、access 里没有对应范围的事件，以及插件自己的生命周期事件（`plugin.installed`、`plugin.updated`、`plugin.uninstalling`）都会被拒绝，页面能在 `host.eventStatus.refused` 里看到它们。`eventStatus.state` 有四种：`idle`（没有订阅）、`pending`（等 Antumi 回答）、`active`（已生效，`granted` 是获准的名字）、`unsupported`（3 秒内没有得到回答，通常是 Antumi 太旧）。页面最多同时听 14 个不同的事件。
- **只在页面可见时**：页面被藏起来（见[离开和回来](#离开和回来sdk-040)）时 Antumi 不再给它发事件，也不记着。页面重新显示后，监听 `visibilitychange`，再向自己的后台取一次现在的状态。
- **成批**：同一个页面每 250 毫秒最多收到一批，批里的事件按顺序逐个交给回调，同一个对象的同类事件已经合并。一个窗口最多同时有 8 个页面在订阅。
- **只发给订阅它的那个窗口**：可见性和「不回声」的规则与后台相同：聊天平台的会话、小助手会话和委派、团队、群聊成员的会话不发，插件自己发的消息引起的那一轮不会再通知它自己。
- **不会为它启动进程**。事件只来自 Antumi 已经知道的变化，一个事件没有人订阅时，只多一次查表。只有页面要的事件不需要后台处理：用 SDK 0.11.0，`runPlugin` 的 `events` 可以只写其中一部分事件的处理函数，握手时 SDK 会告诉 Antumi 后台处理哪些，别的事件 Antumi 就不会为它叫起进程。SDK 0.10.0 的 `events` 必须和 manifest 一一对应。
- 页面订阅需要 core 声明 `plugin-page-events`，手机不开放。

### 站点登录（SDK 0.3.0）

插件在 manifest 声明 `browserSites: [{ id: 'forum', origin: 'https://forum.example', loginPath: '/login' }]` 后，页面后台可调用 `context.browser`：`open` 打开官网登录页，`status` 检查会话 Cookie 是否存在，`request` 使用该会话请求站点，`disconnect` 关闭该会话的标签、取消请求并清理浏览器数据。站点确实使用独立的 HTTPS 请求源时，在同一项中用 `requestOrigins` 明确列出；它们只供请求使用，不改变登录页和会话归属。新 core 声明 `plugin-browser-sessions`，插件进程握手声明 `browser-sessions`；旧 core 会得到 SDK 的升级提示。

`request` 参数为 `{ action: 'request', site: 'forum', path: '/posts', method: 'POST', headers: { 'x-csrf-token': '...' }, body: '...' }`，返回 `{ connected, response: { status, headers, body } }`。默认请求登录源；使用声明的附属源时另传 `origin`。只允许声明的 HTTPS 源及相对路径、GET/POST 和受限请求头，不跟随重定向，不返回 Set-Cookie。正文最多 4 MiB；要发二进制（比如上传图片时自己组好的 multipart 表单），把字节用 base64 编码放进 `body`，并传 `bodyEncoding: 'base64'`，宿主解码后再发出（SDK 0.4.0，core 握手声明 `browser-binary`；旧 core 上 SDK 直接报错，不会把编码后的文字当正文发出去）。每次请求默认 12 秒；长轮询可用 `timeoutMs` 调整到最多 40 秒。响应最多 4 MiB，仍受页面一次调用 60 秒的限制。宿主不会自动重试写入。

Cookie 由 desktop main 的 Chromium 会话保管，按 Antumi 数据目录、插件与站点隔离；core 校验声明和请求权限，保持无 Electron 依赖。普通浏览器标签和其他插件不会共享账号。`connected` 仅说明 Cookie 存在，插件须读取站点自己的当前用户接口来确认是否登录。页面状态、错误、日志中都不能存放凭据。打开登录页时只向发起调用的客户端通知显示标签；这个能力不开放给手机 RPC。应用关闭时不可用。

本地验证运行 `pnpm test:plugin-sessions`（需要 Electron 和 OpenSSL）：独立临时目录、本地 HTTPS 站点，检查真实 Chromium 的 Cookie、隔离、POST、重定向和退出清理，不访问真实社区。

### 大小与并发

| | 上限 |
|---|---|
| 页面文件 | 合计 8 MiB，256 个 |
| 一次调用 | 60 秒，输出 8 MiB，参数 3 MiB（旧版 64 KiB） |
| 同时进行的调用 | 每个插件 4 个 |
| `setState` | 32 KiB |

页面文件由渲染进程从 core 取回（core 可能在另一台机器上），交给 Electron main 放在内存里，用 `antumi-plugin:` scheme 提供给 iframe；页面被卸载、窗口关闭或刷新时清掉。手机端不显示插件页面。

带页面的插件装上后不要把 Antumi 降级到不支持页面的版本：旧版 core 读不了只有页面的插件记录，会启动失败。降级前先卸载这类插件。旧版 Antumi 安装带页面的插件会报清单格式错误。

## 插件后台：设置、宿主、事件、定时和命令

来源和页面是 Antumi 来调用插件。这一部分反过来：插件的后台可以在被调用的过程中回头向 Antumi 要数据、做事，也可以在任务状态变化、到了设定时间或用户点了菜单时被叫起来。需要 SDK 0.10.0 和带这些能力的 Antumi；两者的搭配见[和旧版本的兼容](#和旧版本的兼容)。

一个能用的完整例子是主仓库的 [`templates/event-plugin`](../templates/event-plugin/README.md)：任务进入评审时向用户填的 webhook 发一条消息，带设置、事件、两个命令和测试，构建和打包的做法与来源插件模板相同。

几个词先说明：

- **后台**：插件 `entry` 指向的那个 Node 程序。每次调用启动一个新进程，握手后执行一件事就退出，不在内存里留状态。
- **宿主**：Antumi 的 core，这里指后台回头调用的那一端。后台通过 `host` 向宿主发请求，宿主按插件的访问清单决定做不做。
- **调用**：Antumi 叫起后台做的一件事，共五种：页面的一个方法、一批事件、一次定时、一个命令，以及来源的同步和登录。前四种可以使用宿主，来源的同步和登录不行。SDK 0.11.0 起还有三种，同样可以使用宿主：取一个视图、搜索或取回一个 `@` 引用、为一条消息补充上下文（见[插件界面](#插件界面视图徽标和聊天卡片)和[输入框](#输入框-引用和补充上下文)）。

这些声明都写在 manifest 的 `contributes` 里，代码写在 `runPlugin` 里，两边必须一一对应：manifest 声明了的事件、定时和命令，`runPlugin` 都要有对应的处理函数，多一个或少一个，插件启动时就报错。有这些声明的插件必须有 `entry`。

### 插件设置

插件的设置写在 `contributes.settings`，由 Antumi 画成表单，用户在「设置 → 插件」里这个插件那一行的菜单里选「设置」打开。下面这六种字段不够用时（可编辑的列表、「测试连接」、OAuth 授权），把一个页面标成[设置页](#设置页sdk-0130)，它画在同一个对话框里、这些字段下面。每个字段：

| 字段 | 说明 |
|---|---|
| `key` | 小写字母开头，只含字母和数字，最多 32 字符，同一个插件内不重复 |
| `type` | `text`、`url`（只接受 http 和 https 地址）、`textarea`、`select`、`boolean`、`secret` |
| `label` | 表单里的名字，必填，最多 200 字符 |
| `required` | 必填，写 `true` 或 `false`（`boolean` 类型不受它限制） |
| `default` | 默认值：字符串，`boolean` 用 `true`/`false`。`secret` 不能有默认值，也就是插件包不能自带密钥 |
| `options` | `select` 必须有、其他类型不能有：`[{ "value", "label" }]`，1 到 100 项 |
| `placeholder`、`hint`、`mono` | 占位文字（最多 200 字符）、说明（最多 1000 字符）、是否用等宽字体 |
| `translations` | `{ "en": { "label", "hint", "placeholder" } }`，英文界面用 |

一个插件最多 32 个设置项。文本最多 4096 字符，`textarea` 最多 32000 字符。

`secret` 的值只存在 core 里（和来源的登录凭据存在同一个地方），界面只显示「已设置」，不回显；用户可以替换或清除。它只交给这个插件的后台，页面拿不到，其他插件和客户端也拿不到。其他字段的值照常保存。

值怎么到后台手里：每次调用都带着用户保存的值，加上你声明的默认值，boolean 没有默认值时是 `false`。处理函数从参数里读：

- `settings`：非密钥字段的值，字符串或布尔。
- `secrets`：已设置的密钥，字段名到值；没设置的密钥不在里面。

必填字段没填时，Antumi 在这个插件的行上标出「需要设置」，但不拦住调用：后台要自己检查，缺了就给用户一句明白话（见[抛出的错误](#抛出的错误)）。更新插件后，不再有对应字段、或不再符合新字段的旧值会被丢掉，其余保留；停用再启用不影响设置，卸载时设置和密钥一起删除。

最小的例子，一个命令读一个设置和一个密钥：

```json
{
  "id": "acme.hello",
  "version": "0.1.0",
  "engines": { "antumi": ">=0.23.3-beta.3 <1.0.0" },
  "contributes": {
    "settings": [
      { "key": "greeting", "type": "text", "label": "问候语", "required": false, "default": "你好" },
      { "key": "token", "type": "secret", "label": "访问令牌", "required": true }
    ],
    "commands": [{ "id": "hello", "title": "打个招呼" }]
  },
  "entry": { "runtime": "node", "main": "main.mjs" },
  "access": { "antumi": [], "network": [], "files": [], "processes": [] }
}
```

```ts
import { PluginError, runPlugin } from '@antumi/plugin-sdk'
import manifest from '../manifest.json' with { type: 'json' }

runPlugin({
  manifest,
  commands: {
    async hello(_args, { settings, secrets }) {
      if (!secrets.token) throw new PluginError('请先在「设置 → 插件」里填写访问令牌')
      return { notice: `${String(settings.greeting)}，令牌已设置` }
    }
  }
})
```

### 调用上下文和宿主

页面方法、事件、定时和命令的处理函数都收到同一组东西（SDK 的 `PluginCallFields`）：

| 字段 | 说明 |
|---|---|
| `signal` | 这次调用的取消信号，网络请求都要传下去。事件、定时、命令的处理函数最多 55 秒（页面方法 30 秒），超时或 Antumi 取消时触发 |
| `host` | 回头调用 Antumi 的入口，见下 |
| `settings`、`secrets` | 见上一节 |
| `locale` | 用户界面语言，`zh-CN` 或 `en` |
| `dataDir` | 插件自己的文件目录，见[插件数据](#插件数据)；在不提供它的旧版 Antumi 上，读这个字段会抛出错误 |

`host.call(方法名, 参数)` 向宿主发一个请求，返回结果；`host.storage` 是插件自己键值存储的简写。方法、参数和结果的类型都由协议里的同一张表给出，SDK 按方法名推断，写错参数 TypeScript 就报错。方法的完整列表见[宿主方法](#宿主方法)。

```ts
import { PluginHostError, runPlugin } from '@antumi/plugin-sdk'

runPlugin({
  manifest,
  commands: {
    async titles(_args, { host }) {
      try {
        const { tasks, total } = await host.call('tasks.list', { status: ['review'], limit: 5 })
        return { notice: `${total} 个任务在评审：${tasks.map((task) => task.title).join('、')}` }
      } catch (error) {
        if (error instanceof PluginHostError && error.code === 'access-denied') return { notice: '没有读取任务的权限' }
        throw error
      }
    }
  }
})
```

`tasks:read` 要写在 `access.antumi` 里，这个例子才能读到任务（见[访问清单](#访问清单)）。

宿主不接受请求时，`host.call` 抛出 SDK 的 `PluginHostError`，`code` 说明原因：

| `code` | 意思 |
|---|---|
| `access-denied` | 插件没有访问清单，或清单里没有这个方法需要的范围 |
| `unknown-method` | Antumi 没有这个方法 |
| `invalid-params` | 参数不符合这个方法的要求，`message` 里写了哪一项 |
| `rate-limited` | 超过了每小时的次数（见[宿主方法](#宿主方法)），或一次调用里的宿主请求超过上限 |
| `storage-full` | 写入会让插件的数据超过 1 MiB |
| `not-found` | 没有这个任务、会话或其他记录，或者插件无权看到它 |
| `failed` | 其他失败，或这次调用已经结束、被取消、超时 |
| `unsupported` | 这个 Antumi 太旧，没有宿主接口（由 SDK 给出） |

写操作被 Antumi 按用户自己点同一处时的规则拒绝，不是错误：结果是 `{ ok: false, reason, message }`，`reason` 是 Antumi 给用户看的那个原因码，`message` 是一句话。写代码要两种结果都处理。插件读不到的对象（没有对应的读范围，也不是插件自己建的），拒绝时不说它是什么：`tasks.start`、`tasks.complete` 一律以 `task-unavailable` 拒绝（任务不存在也一样），`conversations.send`、`chat.card` 一律以 `conversation-unavailable` 拒绝。

每次调用里的限制：同时最多 4 个未完成的宿主请求（SDK 会替你排队，多发的等前面的完成）；整次调用最多 64 个宿主请求，超过的直接以 `rate-limited` 失败；整次调用不能超过 60 秒。处理函数返回前，所有宿主请求都要等完，否则这次调用算失败。

### 宿主方法

一共这些，别的方法一律以 `unknown-method` 拒绝。每个方法要求它的范围写在 `access.antumi` 里；「无」表示不要求范围，但插件仍然要有访问清单（哪怕是空的）。参数和结果的完整定义是 `packages/protocol/src/plugin-host.ts` 和 `plugin-host-records.ts`。

| 方法 | 作用 | 范围 | 要点 |
|---|---|---|---|
| `storage.get`、`storage.set`、`storage.delete`、`storage.keys` | 插件自己的键值存储 | 无 | 见[插件数据](#插件数据) |
| `tasks.list` | 列出任务，可按状态筛 | `tasks:read` | `limit` 1 到 200（默认 50），`offset` 翻页，返回总数 |
| `tasks.get` | 读一个任务 | `tasks:read` | |
| `tasks.create` | 新建任务 | `tasks:write` | 标题最多 200 字符，说明最多 20,000；`projects` 只能是用户已经打开过的项目（最多 10 个）；可交给一个智能体或一个已保存的智能体（二选一），都不给则等用户挑 |
| `tasks.start` | 启动任务 | `tasks:write` | 和用户不选任何选项直接启动一样，用任务或它的已保存智能体已有的模式；返回任务的 `id` 和 `status`，有 `tasks:read` 时另带整个 `task` |
| `tasks.complete` | 把评审中的任务验收为完成 | `tasks:write` | 只在用户也能这样做的时候；返回同 `tasks.start` |
| `conversations.list` | 列出会话 | `conversations:read` | 默认只列没有归档的、不属于任务的会话；`tasks` 加上任务里的，`archived: true` 只列已归档的；聊天平台的会话、小助手会话和委派、团队、群聊成员的会话不列，按 ID 读、设徽标、开视图、通知跳转也一律当作不存在（`not-found`） |
| `conversations.get` | 读一个会话的标题和状态 | `conversations:read` | 不含对话内容 |
| `conversations.items` | 分页读会话里说过的话 | `conversations:content` | 最新的在最后；`limit` 最多 100（默认 50），一页最多约 256 KiB；文字每条最多 16,000 字符并标 `truncated`；工具调用只给摘要和最多 1000 字符的节选；没有推理过程，图片只给张数 |
| `conversations.create` | 新开一个会话 | `conversations:send` | 项目同样限于用户已打开过的；智能体和已保存的智能体二选一；不能指定模式、模型和账号 |
| `conversations.send` | 向会话发一条消息 | `conversations:send` | 最多 16,000 字符；任务里的会话、已归档的、聊天平台的、自动分析的会话一律拒绝；返回这条消息的 `ref` |
| `workspace.changes` | 一个任务或会话的代码改动 | `workspace:read` | 每个项目最多 500 个文件，超出标 `truncated` |
| `workspace.diff` | 一个文件的 diff | `workspace:read` | 最多 256 KiB |
| `workspace.pullRequest` | 任务的 PR | `workspace:read` | 状态、检查、是否可合并 |
| `sources.inbox` | 任务来源同步到的事项 | `sources:read` | 只给上次同步的结果，不会替插件去拉；每个来源最多 200 项 |
| `sources.item` | 一个事项和它存下的正文、评论 | `sources:read` | 正文最多 64 KiB，评论最多 50 条、每条 4000 字符；都是外部写的文字，当作不可信的 |
| `agents.list` | 智能体、已保存的智能体和团队 | `agents:read` | |
| `usage.summary` | 各智能体的额度和用量 | `usage:read` | |
| `routines.run` | 立刻运行一个例程 | `routines:run` | |
| `model.ask` | 用小模型问一句话 | `model:quick` | 提示最多 16,000 字符，回答最多 8000；用的是用户为小任务选的模型和额度 |
| `notify` | 发一条系统通知 | `notify` | 标题最多 80 字符，正文最多 300；可带一个任务或会话，点击通知就跳过去；以这个插件的名字显示 |
| `ui.refresh` | 说一个视图变了，让正在显示它的客户端重新取 | 无 | 见[什么时候取视图](#什么时候取视图)；每小时 30 次 |
| `ui.setBadge`、`ui.clearBadge` | 在任务或会话上放一个徽标，或去掉它 | 无（对象要能读：`tasks:read` 或 `conversations:read`） | 见[徽标](#徽标) |
| `chat.card` | 向会话里放一张给用户看的卡片 | `conversations:send` | 不发给智能体；按发一条消息计限额；见[聊天卡片](#聊天卡片) |

读到的都是为插件定制的记录（`PluginTask`、`PluginConversation`、`PluginChatItem`、`PluginPullRequest` 等），不是 Antumi 内部的数据：没有凭据、账号、服务商的原始数据，也没有项目和它的 worktree 以外的路径。智能体的种类是字符串，Antumi 新增智能体不会让旧插件读不了。主要记录的字段：

- `PluginTask`：`id`、`title`、`details`、`status`（`pending`、`running`、`review`、`done`、`abandoned`）、`agent`、`profileName`、`projects`（`path`、`branch`、`worktreePath`、`reference`，第一个是主项目）、`dependsOn`、`source`（来源事项）、`conversationId`、`awaitingInput`、`plugin`、`createdAt`、`updatedAt`。
- `PluginConversation`：`id`、`title`、`agent`、`profileName`、`projects`、`taskId`、`routineId`、`state`（`stopped`、`starting`、`idle`、`running`、`waiting`）、`lastTurn`（`completed`、`interrupted`、`failed`）、`archived`、`pinned`、`source`、`plugin`、`createdAt`、`updatedAt`。
- `PluginChatItem`，按 `kind` 分：`user` 和 `assistant`（`text`、`truncated`，用户的还有 `images` 张数和 `plugin`，助手的有 `streaming`）、`tool`（`name`、`summary`、`status`、`excerpt`）、`turn`（`state`、`durationMs`、`failure`、`usage`）。
- `PluginPullRequest`：`project`、`number`、`url`、`headBranch`、`base`、`state`、`draft`、`title`、`mergeable`、`checks`、`fetchedAt`；还没读过的字段是 `null`。
- 其余（`PluginProjectChanges`、`PluginSourceItem`、`PluginSourceInbox`、`PluginSourceDetail`、`PluginAgents`、`PluginUsage`）按协议里的定义，所有字段都有，没有值是 `null`，处理时不用判断 `undefined`。
- `plugin` 字段：任务、会话和用户消息上，写明是哪个插件建的或发的；用户自己的没有这个字段。

**写操作怎么管。** 插件的写操作走用户自己点按钮时的同一条路，不另开后门：

- 同样的检查。任务只能在用户也能移动的时候移动，有依赖没完成的任务启动不了，聊天平台管着的会话发不了消息。被拒绝时，结果是上面说的 `{ ok: false, reason, message }`。
- 用户的权限模式。插件发的消息进入会话当时的模式；它新开的会话用用户给新会话选的模式（交给已保存的智能体时，用那个智能体的）。插件不能指定模式，也不能要求「全部放行」。
- 从不无人值守。插件发的消息或开的会话，智能体之后要问的审批和问题都等用户回答；Antumi 不替用户批准任何事，插件也没有回答审批的方法。
- 留下来源标记。插件建的任务、开的会话和发的消息都记着是哪个插件，界面上标明来自它，用户一眼看得出哪些不是自己做的。
- 每小时限额，按插件分别计，超过的以 `rate-limited` 拒绝，尝试本身也算一次：

| 做什么 | 每小时最多 |
|---|---|
| 发消息（`conversations.send`，也包括 `chat.card`） | 30 |
| 新开会话（`conversations.create`） | 10 |
| 建任务（`tasks.create`） | 60 |
| 小模型提问（`model.ask`） | 60 |
| 发通知（`notify`） | 10 |
| 运行例程（`routines.run`） | 10 |
| 说视图变了（`ui.refresh`） | 30 |
| 被问是否补充上下文（`promptContext`） | 120 |
| 设徽标（`ui.setBadge`） | 600 |
| 写自己的存储（`storage.set`、`storage.delete`） | 1200 |

读（包括读存储），以及 `tasks.start`、`tasks.complete` 和 `ui.clearBadge`，不限次数。计数在 Antumi 重启时清零。

宿主也永远不给：其他插件的数据、任何凭据的明文、内置浏览器里用户自己的标签页和 Cookie、流式输出的逐字文本、终端的原始输出。

### 事件

订阅事件要在 manifest 的 `contributes.events` 里列出名字，并在 `access.antumi` 里有它需要的范围，少一个 Antumi 就不接受这个 manifest。事件只带 ID 和几个事实，具体内容用宿主方法去取，这样访问检查只有一处。

```json
{
  "contributes": { "events": ["task.statusChanged"] },
  "access": { "antumi": [{ "scope": "tasks:read", "why": "读取任务标题" }], "network": [], "files": [], "processes": [] }
}
```

```ts
runPlugin({
  manifest,
  events: {
    async 'task.statusChanged'(event, { host }) {
      const { taskId, before, after } = event.data
      if (after !== 'review') return
      const { task } = await host.call('tasks.get', { id: taskId })
      console.error(`${task.title}：${before} → ${after}`)
    }
  }
})
```

处理函数收到的 `event.data` 有对应事件的类型。载荷里的状态、结果和智能体种类都是字符串，Antumi 之后新增取值时旧插件不会读不了，所以要把没见过的值当作可能出现。每个字段都有，没有值是 `null`。

| 事件 | 什么时候发 | 载荷 | 范围 |
|---|---|---|---|
| `task.created` | 任务建好 | `taskId` | `tasks:read` |
| `task.deleted` | 任务被删除 | `taskId` | `tasks:read` |
| `task.statusChanged` | 任务状态变了 | `taskId`、`before`、`after` | `tasks:read` |
| `conversation.created` | 会话建好 | `conversationId`、`taskId` | `conversations:read` |
| `conversation.archived` | 会话被归档 | `conversationId`、`taskId` | `conversations:read` |
| `turn.ended` | 一轮对话结束 | `conversationId`、`taskId`、`outcome`（`completed`、`interrupted`、`failed`）、`failure`、`durationMs`、`usage`（`input`、`output`、`total`） | `conversations:read` |
| `request.waiting` | 智能体在等用户批准或回答 | `conversationId`、`taskId`、`kind`（`approval` 或 `question`） | `conversations:read` |
| `pullRequest.changed` | 任务的 PR 状态变了 | `taskId`、`pullRequests`（`number`、`state`、`draft`） | `workspace:read` |
| `source.itemArrived` | 任务来源同步到新事项 | `provider`、`instance`、`key` | `sources:read` |
| `source.commentArrived` | 关注的事项来了新评论 | `provider`、`instance`、`key` | `sources:read` |
| `quota.alert` | 额度告警 | `agent`（模型服务商的额度为 `null`）、`window`、`model`、`level`（`low`、`exhausted`、`restored`）、`resetsAt` | `usage:read` |
| `plugin.installed` | 这个插件刚装好 | 无 | 无 |
| `plugin.updated` | 这个插件刚更新 | `previousVersion` | 无 |
| `plugin.uninstalling` | 这个插件即将卸载 | 无 | 无 |

`request.waiting` 只用来提醒，插件不能回答。聊天平台的会话、小助手会话和委派、团队、群聊成员的会话的事件不会发给插件，和宿主方法读不到它们一致。

**投递规则，写插件时要按这些来设计：**

- **成批**：事件先排进这个插件自己的队列，Antumi 每次启动一个进程，一次交一批，最多 20 个；批里的事件按顺序逐个交给你的处理函数，一个失败不影响后面的，整批的结果是第一个失败。定时触发单独一个进程。同一个插件一次只有一个进程在处理，所有插件加起来同时最多 4 个。
- **合并**：同一个对象的同一种事件，在队列里等待期间合并成一条。任务状态变化合并成「最早的之前、最新的之后」；如果任务走了一圈又回来（比如评审后又改回运行中），两者抵消，一个事件也不发。所以处理函数收到的不一定是每一次变化。
- **不保证送达**：队列只在内存里，Antumi 重启就丢；每个插件的队列最多 100 条，满了丢最早的。不能漏的事，另声明一个[定时](#定时)，每隔一阵用宿主方法查一遍对账。
- **连续失败就暂停**：连续 5 次调用失败或超时，Antumi 暂停这个插件的事件和定时，并在「设置 → 插件」的这一行写明「事件已暂停」和最后的错误，用户点「恢复」才继续。暂停期间的事件不排队。
- **不回声**：你的插件发的消息引起的那一轮（`turn.ended`、`request.waiting`），不会再通知你自己，免得循环。
- **来源事件的两条限制**：`source.itemArrived` 不报 Antumi 启动后、或这个来源的设置改动后第一次读到的事项列表，那一次读到的都算原有的，之后才出现的事项才报；`source.commentArrived` 只覆盖有任务或会话在关注的事项（评论只同步这些事项），并且从不报 Antumi 自己写的评论。
- 同一个任务的 PR 内容和上一次相同时，`pullRequest.changed` 不重复发。
- 没有插件订阅的事件几乎没有成本，Antumi 只查一下订阅表。

生命周期事件里，`plugin.uninstalling` 立即交付、不排队，Antumi 最多等 5 秒，处理函数来不及就放弃，卸载照常进行，所以只做快的清理。

用户在「设置 → 插件」这个插件的行上，可以在「何时运行」里用白话看到它订阅了什么、多久跑一次。

### 定时

`contributes.schedules` 让 Antumi 按时间叫起后台，最多 8 个，每个写 `id`，再写 `every`（分钟数，5 到 10080）或 `cron`（5 段，两次触发至少间隔 5 分钟）二选一。处理函数以 `id` 为名：

```json
{ "contributes": { "schedules": [{ "id": "sync", "every": 30 }, { "id": "morning", "cron": "0 9 * * 1-5" }] } }
```

```ts
runPlugin({
  manifest,
  schedules: {
    async sync({ host, signal }) { /* 每 30 分钟 */ },
    async morning({ host, locale }) { /* 工作日 9 点 */ }
  }
})
```

规则：所有插件的定时共用一个计时器，没有任何定时时没有计时器。新声明的定时从声明生效时开始数；Antumi 睡过头或没开着时错过的不补，下一次照常。定时的调用和事件一样进队列，一个插件同一个 id 的定时在排队期间只留一个。定时也受「连续失败 5 次就暂停」约束。定时调用同样没有目标，只有设置、宿主和数据目录。

### 命令和菜单

命令是用户主动叫起的一件事。在 `contributes.commands` 声明（最多 16 个），在 `commands` 里实现；`id` 小写字母开头，可含字母、数字、`.`、`-`，最多 64 字符，`title` 最多 64 字符，可带 `translations.en.title`。

命令出现在三个地方：

- **搜索面板**：声明的每个命令都列在搜索面板的「命令」里，标明来自哪个插件。从这里运行没有目标。
- **右键和更多操作菜单**：`contributes.menus` 把命令放进某类对象的菜单，每类最多 16 个。`task`：任务的「更多操作」菜单；`conversation`：会话的菜单；`message`：聊天消息的右键菜单；`file`：文件的菜单。从菜单运行时，命令拿到用户点的那个对象。
- **斜杠命令**：`contributes.chatCommands` 里的一项可以写 `run` 指向命令 id，代替 `prompt`。用户在输入框里输入 `/名字 后面的文字`，命令以当前会话为目标，后面的文字放进 `text`，并且不向智能体发任何东西。老版本的 Antumi 看到这样的斜杠命令时，只会把它的描述插入输入框。

处理函数的第一个参数 `args` 是 `{ target?, text? }`：

| `target.kind` | 字段 |
|---|---|
| `task` | `id` |
| `conversation` | `id` |
| `message` | `id`、`conversationId` |
| `file` | `path` |

`text` 最多 4000 字符，只有斜杠命令才有。目标只带 ID 和路径，其余用宿主方法读，所以菜单里的命令要有对应的读范围。从搜索面板运行时 `args` 可能是 `undefined`，要判断；只放在任务菜单里的命令也会出现在搜索面板里，所以命令要自己处理没有目标的情形（返回一句话，或抛 `PluginError`）。

处理函数返回的结果告诉用户发生了什么，两项都可省略：`notice` 是显示给用户的一句话（最多 500 字符），`open` 是在内置浏览器里打开的 http 或 https 链接。什么都不返回时，Antumi 显示「已运行「命令名」」。

```json
{
  "contributes": {
    "commands": [{ "id": "review", "title": "请求评审", "translations": { "en": { "title": "Request review" } } }],
    "menus": { "task": ["review"] },
    "chatCommands": [{ "name": "review", "description": "请求评审当前会话", "run": "review" }]
  }
}
```

```ts
runPlugin({
  manifest,
  commands: {
    async review(args, { host }) {
      if (args?.target && typeof args.target === 'object' && 'id' in args.target) {
        const { task } = await host.call('tasks.get', { id: String(args.target.id) })
        return { notice: `「${task.title}」已请求评审` }
      }
      return { notice: '请从任务的菜单运行' }
    }
  }
})
```

限制：同一个插件同时最多运行 2 个命令，同一个命令正在运行时不会重复启动；命令调用最多 60 秒。命令和其他调用一样，缺少访问清单或范围时宿主方法被拒绝。

### 插件数据

两样，都归这个插件，放在 `ANTUMI_HOME/plugin-data/<插件 ID>/` 下：

- **键值存储**：`host.storage.get/set/delete/keys`（或 `host.call('storage.get', …)` 等）。键最多 128 字符，一个值是 JSON，最多 64 KiB，整个插件的存储（键加值）最多 1 MiB，超过时写入以 `storage-full` 失败。每次写入都重写整个存储文件，所以写（`set`、`delete`）每小时最多 1200 次，读不限。`keys(prefix)` 按前缀列出，按字母排序。同一个插件的读写按顺序进行，写完下一次调用就看得见。存储在 `storage.json` 里，文件损坏时设置在一旁、下一次写入时重新开始。
- **文件目录**：`dataDir`，Antumi 在第一次需要时创建，你的代码用 Node 的文件模块自己读写。Antumi 不限制它的大小，也不限制代码往别处写，但按[访问清单](#访问清单)的说法，写别处要如实声明在 `files` 里。

更新插件不动这些数据。卸载时，只要插件有数据，对话框会问「这个插件保存了数据，卸载时怎么处理？」，「保留数据」和「删除数据」都不预选；选保留，重装后还在，选删除就连目录一起删掉，无法恢复。停用不影响数据。

### 抛出的错误

处理函数抛出的错误，用户看到的是它的消息：

| 调用 | 用户在哪里看到 |
|---|---|
| 命令 | 一条错误提示：「插件名：「命令名」没能运行：消息」 |
| 事件、定时 | 不打扰用户，记进 core 的日志；连续 5 次失败后暂停，最后一次的消息写在插件那一行 |
| 页面方法 | 交给页面，由页面决定怎么显示 |

所以错误消息是写给用户读的，不能放凭据，也不能放来自第三方、没有核对过的原始响应。SDK 导出 `PluginError`，专门用来说「这句话就是要给用户看的」：

```ts
import { PluginError } from '@antumi/plugin-sdk'

throw new PluginError('webhook 返回了 404，请检查地址')
```

`PluginError` 继承 `SourceError`，所以所有处理函数和来源方法（`login`、`list`、`fetch` 等）里都用同样的方式送到用户面前，可以再带一个 `SourceFailure` 的代码：`new PluginError('没有权限', 'forbidden')`，默认是 `request-failed`。要注意：

- 来源的方法里，别的 `Error` 的消息会被换成一句通用的失败提示，免得意外的错误泄露凭据；只有 `SourceError` 和 `PluginError` 的消息会原样显示。
- 页面方法、事件、定时和命令的处理函数里，任何 `Error` 的消息现在都会原样送到用户或页面面前，所以这些地方更要小心：请求第三方出错时，捕获它，换成一句自己写的 `PluginError`，不要把原来的错误或响应正文直接抛出去。
- 无论用哪种，消息里都不能出现 `secrets` 里的值，包括带在地址里的那一部分。

### 目前没有的

写插件前先知道这些还不能做：

- 没有独立的命令面板，也不能给插件命令绑快捷键；命令只从搜索面板、菜单、斜杠命令和视图里的按钮触发。
- 手机上看不到插件，也看不到它的面板、卡片、徽标和 `@` 引用，也不能从手机运行插件命令。
- 界面位置只有[插件界面](#插件界面视图徽标和聊天卡片)列出的几个：没有标题栏、任务列表本身和输入框本身的位置。
- 插件不能回答智能体的审批和提问，不能改会话的权限模式，不能读密钥和用户在内置浏览器里的内容。
- 事件不保证送达，也不跨重启保留。

### 和旧版本的兼容

SDK 0.10.0 的 `runPlugin` 兼容以前的插件：不声明这些的插件不用改。反过来，用 0.10.0 写的插件装到旧的 Antumi 上，SDK 这样处理：

- 旧 Antumi 不会叫起事件、定时和命令，所以这些处理函数不会运行；manifest 的 `engines.antumi` 写成带这些功能的版本，旧版本就装不上。
- 旧 Antumi 不给上下文：`settings` 和 `secrets` 是空对象，`locale` 是 `zh-CN`，读 `dataDir` 抛出错误；`host.call` 抛出 `code` 为 `unsupported` 的 `PluginHostError`。
- 旧 SDK 打包的插件（0.9.0 及以前）在新 Antumi 上照常工作；握手时它没有声明会处理事件、定时和命令，Antumi 就不会发给它。

SDK 0.11.0 在此之上加了视图、引用来源、补充上下文和页面订阅事件，`runPlugin` 多了三个可选参数 `views`、`mentions`、`promptContext`，原有的都不变，旧插件不用改。要点：

- 用 0.11.0 写的插件装到不认识这些的旧 Antumi 上，对应的位置不显示，调用也不会发来；把 `engines.antumi` 写成带这些功能的版本，旧版本就装不上。
- 反过来，旧 SDK 打包的、不处理 `view`、`mention`、`context` 的插件，即使被新 Antumi 叫起也不会收到这些调用，面板里会提示这个插件的版本不提供视图，请更新插件。
- 声明了事件时，0.11.0 的 `runPlugin` 可以只处理其中一部分；0.10.0 要求处理函数和声明完全一致。
- 页面端的 `host.on` 在不认识它的旧 Antumi 上，3 秒内得不到回答，状态变为 `unsupported`，页面可以退回自己轮询。

## 插件界面：视图、徽标和聊天卡片

插件除了自带整页（[插件页面](#插件页面)），还可以在 Antumi 自己的几个位置放一点东西。这一部分需要 SDK 0.11.0 和带这些能力的 Antumi。

| 位置 | 是什么 | 怎么声明 |
|---|---|---|
| 面板 | 一个跟随你正在看的任务或会话的面板，开关在底部状态栏（状态栏折叠成图标时在标题栏） | `contributes.views`，`slot` 为 `panel` |
| 概览卡片 | 「总览」页上的一块卡片，不跟随任何任务 | `contributes.views`，`slot` 为 `overview` |
| 徽标 | 任务和会话旁的一小块文字 | 运行时调宿主方法 `ui.setBadge` |
| 聊天卡片 | 会话里的一张卡片 | 运行时调宿主方法 `chat.card` |

一个能用的完整例子是主仓库的 [`templates/view-plugin`](../templates/view-plugin/README.md)：任务的改动文件按状态分组显示在面板里，带一张概览卡片和一个给任务放徽标的按钮，有测试，构建和打包的做法与其他模板相同。

手机上看不到这些，也不能从手机运行它们的按钮。需要 core 声明 `plugin-views`（徽标是 `plugin-badges`，聊天卡片是 `plugin-chat-cards`）；连到不支持的旧 core 时，桌面不显示对应的位置。

面板的开关在状态栏里是一个小方框，框里是视图标题的第一个字，位置够时后面跟着完整的标题；鼠标停在上面会显示标题和插件名。两个插件的面板因此分得开，不需要插件提供图片。

一个视图有两种画法，在声明里用 `render` 选：

| | `declarative`（声明式） | `frame`（自绘） |
|---|---|---|
| 插件给什么 | 后台返回一棵由固定节点组成的树 | 自己的 HTML、CSS 和脚本 |
| 谁来画 | Antumi，用自己的组件，外观自动跟随主题、深浅色和语言 | 插件，在和[插件页面](#插件页面)相同的隔离 iframe 里，受同样的限制 |
| 能放在哪 | 面板和概览卡片 | 只有面板；放在概览上的自绘视图只显示一句说明，不会被画出来 |
| 后台怎么写 | `views` 里这个视图的 id 对应一个函数，返回树 | `views` 里对应一个方法表，和页面的方法一样 |
| 谁取内容 | Antumi 在需要显示时调用后台 | 页面自己调用后台，自己决定何时刷新 |
| 手机 | 树的结构按各端都能画来设计，目前手机不显示 | 不显示 |

自绘视图和页面共用一套 id，所以视图的 id 不能和页面的 id 相同；它的文件和调用走页面的同一条通道，`entry` 的规则也和页面一样：HTML 放在包里的子目录，不能是包的根目录。面板跟随的任务或会话，以地址参数 `?targetKind=task|conversation&targetId=…` 交给页面，在页面里用 `location.search` 读；跟随的对象换了，页面就重新加载。自绘视图同样可以用 `host.on` 订阅事件（见[页面订阅事件](#页面订阅事件sdk-0110)）。

### 声明和后台

```json
{
  "id": "acme.review-board",
  "version": "0.1.0",
  "name": "评审板",
  "engines": { "antumi": ">=0.23.3-beta.3 <1.0.0" },
  "contributes": {
    "views": [
      { "id": "files", "slot": "panel", "title": "改动文件", "translations": { "en": { "title": "Changed files" } }, "render": "declarative" },
      { "id": "queue", "slot": "overview", "title": "待评审", "render": "declarative" }
    ],
    "commands": [{ "id": "mark", "title": "把文件数标在任务上" }]
  },
  "entry": { "runtime": "node", "main": "main.mjs" },
  "access": {
    "antumi": [
      { "scope": "tasks:read", "why": "读取任务，并在任务上放徽标" },
      { "scope": "workspace:read", "why": "读取任务改了哪些文件" }
    ],
    "network": [], "files": [], "processes": []
  }
}
```

```ts
import { runPlugin } from '@antumi/plugin-sdk'
import manifest from '../manifest.json' with { type: 'json' }

runPlugin({
  manifest,
  views: {
    async files({ host, target }) {
      if (target?.kind !== 'task') return { children: [{ type: 'detail', markdown: '请打开一个任务。' }] }
      const { projects } = await host.call('workspace.changes', { taskId: target.id })
      const files = projects.flatMap((project) => project.files)
      return {
        children: [
          { type: 'stat', label: '改动文件', value: String(files.length) },
          { type: 'list', empty: '没有改动', items: files.slice(0, 50).map((file) => ({ title: file.path, icon: 'file' })) },
          { type: 'actions', actions: [{ label: '标在任务上', command: 'mark' }] }
        ]
      }
    },
    async queue({ host }) {
      const { total } = await host.call('tasks.list', { status: ['review'], limit: 1 })
      return { children: [{ type: 'stat', label: '评审中的任务', value: String(total) }] }
    }
  },
  commands: {
    async mark(args, { host }) {
      if (args?.target?.kind !== 'task') return { notice: '请在任务的面板里点这个按钮' }
      const { projects } = await host.call('workspace.changes', { taskId: args.target.id })
      const count = projects.reduce((sum, project) => sum + project.files.length, 0)
      await host.call('ui.setBadge', { target: args.target, text: `${count} 个文件`, tone: 'neutral' })
      return { notice: '已标记' }
    }
  }
})
```

声明的规则：

- `id` 以小写字母开头，只含小写字母、数字和连字符，最多 32 字符；`title` 最多 64 字符，可带 `translations.en.title`；一个插件最多 8 个视图。
- 自绘视图必须有 `entry`，声明式视图不能有。有视图的包必须有 `entry`。
- 后台的 `views` 必须和声明一一对应：声明式视图给函数，自绘视图给方法表，多一个或少一个，插件启动时就报错。
- 函数收到的参数是调用上下文（见[调用上下文和宿主](#调用上下文和宿主)）加上 `target`：面板是 `{ kind: 'task' | 'conversation', id }`，概览卡片是 `undefined`。面板要读它跟随的对象，所以要有对应的读范围：任务需要 `tasks:read`，会话需要 `conversations:read`；没有时 Antumi 不会叫起后台，面板里显示缺哪个范围。插件看不到的会话（比如聊天平台的会话）同样如此。
- 函数返回的树先由 SDK 在进程里检查一遍，不合格时错误里写明哪里不对；core 再按 manifest 检查一遍，比如按钮指向的命令必须是声明过的。用户在面板里看到的就是这句话，所以树出了问题，第一次试就能发现。
- 一次取视图最多 20 秒（函数本身 18 秒），一个插件同时最多取 2 个。

### 节点

树是 `{ title?, children: [节点] }`。整棵树最多 200 个节点（区块里的子节点也算）、嵌套 4 层、序列化后 64 KiB。文字都是纯文本，插件不能给标记、样式、类名或图片地址。

| 节点 | 字段 | 限制 |
|---|---|---|
| `section` | `title?`、`children` | 标题最多 120 字符；可以嵌套 |
| `list` | `items`、`empty?` | 最多 100 项；`empty` 最多 240 字符，没有项时显示。每项：`title`（1 到 120 字符）、`subtitle?`（240）、`badge?`（`text` 1 到 24 字符加 `tone`）、`icon?`、`actions?`（最多 8 个动作，超过 2 个时收进「更多操作」菜单） |
| `detail` | `markdown` | 最多 16,000 字符，按聊天里的 Markdown 渲染 |
| `stat` | `label`、`value`、`tone?` | `label` 1 到 120 字符，`value` 最多 120；相邻的几个 `stat` 排成一行 |
| `form` | `fields`、`submit`、`values?` | 字段 1 到 32 个，类型同[插件设置](#插件设置)但不能是 `secret`，键不能重复；`submit` 是一个动作；`values` 是各字段的初始值 |
| `actions` | `actions` | 1 到 8 个动作，画成一排按钮 |
| `progress` | `label?`、`value` | `value` 是 0 到 1 的完成比例；`null` 表示说不准，显示不定长的进度条 |
| `chart` | `kind`、`series` | `kind` 为 `line` 或 `bar`；系列 1 到 8 个，每个有 `label` 和最多 200 个点 `{ x, y }`（`x` 最多 40 字符，`y` 是有限的数） |

`tone` 是 `neutral`、`success`、`warning` 或 `danger`。`icon` 是 Antumi 自己的图标名，只能是：`check`、`cross`、`warning`、`info`、`clock`、`play`、`pause`、`branch`、`commit`、`pull-request`、`issue`、`bug`、`file`、`folder`、`link`、`person`、`star`、`tag`。

比 Antumi 新的插件可能用到这个版本不认识的节点类型、色调或图标。Antumi 对不认识的节点画一块「这个内容需要更新 Antumi 才能显示」的占位，其余照常画；不认识的色调当作 `neutral`，不认识的图标不画。

### 动作、表单和 `params`

动作是 `{ label, command, args?, tone?, confirm? }`：

- `label` 是按钮上的字，1 到 120 字符。
- `command` 必须是这个插件在 `contributes.commands` 里声明过的命令。
- `args` 是一个 JSON 对象（最多 32 个键，整份命令参数 16 KiB），点按钮时作为 `params` 交给命令。
- `confirm` 最多 240 字符；有它时先弹确认框，确认后才运行。`tone` 为 `danger` 时确认按钮标红。

点按钮就是运行这个命令。命令收到的 `args` 里可能有三样东西：`target`（面板跟随的任务或会话；概览卡片没有）、`params`（动作的 `args`）和 `view`（按钮所在视图的 id，表单提交时还带 `values`）。命令的返回值（`notice`、`open`，见[命令和菜单](#命令和菜单)）多了一项 `refresh: true`：告诉 Antumi 重新取一次这个视图。

```ts
commands: {
  async fix(args, { host }) {
    const job = String(args?.params?.job)
    // ……做事
    return { notice: `已处理 ${job}`, refresh: true }
  }
}
```

视图里这样放按钮：`{ type: 'actions', actions: [{ label: '修复', command: 'fix', args: { job: 'test' }, confirm: '让它重跑 test 吗？' }] }`。

表单提交时，Antumi 先检查必填字段，通过后才运行 `submit` 的命令；各字段的当前值放在 `args.view.values` 里，键是字段的 `key`，值是字符串，`boolean` 字段是布尔值：

```ts
// 视图里：{ type: 'form', fields: [{ key: 'note', type: 'text', label: '备注', required: true }], submit: { label: '保存', command: 'saveNote' } }
commands: {
  async saveNote(args, { host }) {
    const note = args?.view?.values?.note
    if (typeof note !== 'string') return { notice: '没有备注' }
    await host.storage.set('note', note)
    return { notice: '已保存', refresh: true }
  }
}
```

用户填了还没提交的值，在视图重新取到内容时保留；提交成功后清空。

### 什么时候取视图

Antumi 只在这些时候取一个视图。它从不定时刷新，视图不在屏幕上时也不取：

- 面板或概览卡片显示出来的时候。
- 面板跟随的任务或会话换了的时候。
- 视图里一个动作的命令返回了 `refresh: true`。
- 插件自己说视图变了：后台在任何调用里发 `host.call('ui.refresh', { view: 'files', target })`，Antumi 通知正在显示这个视图的客户端各取一次；同一次调用里重复的合并成一个。想让视图随任务状态变化，就订阅 `task.statusChanged`，在处理函数里发 `ui.refresh`。`ui.refresh` 不需要范围，每个插件每小时最多 30 次。

取视图要叫起插件的后台进程。同样的请求（同一个视图、对象和语言）在途时合并，不会重复起进程。取失败时，错误显示在这个面板或卡片里，不影响别处。

### 徽标

徽标是插件主动「推」上去的：

```ts
await host.call('ui.setBadge', { target: { kind: 'task', id: taskId }, text: '2 个失败', tone: 'danger' })
await host.call('ui.clearBadge', { target: { kind: 'task', id: taskId } })
```

- 设徽标要能读这个对象：任务需要 `tasks:read`，会话需要 `conversations:read`；没有范围以 `access-denied` 拒绝，看不到的对象以 `not-found` 拒绝。`ui.setBadge`、`ui.clearBadge` 本身不要求别的范围。
- `text` 去掉首尾空白后是 1 到 24 字符；`tone` 是上面四种之一。每个插件在每个任务或会话上只有一个徽标，再设就是替换。
- 每个插件最多 500 个徽标，超过时最早设置的先被去掉。`ui.clearBadge` 返回 `{ cleared }`，没有这个徽标时是 `false`。
- 徽标由 core 保存、推给客户端，重启后还在；画徽标从不叫起插件进程。
- 徽标显示在任务卡片、任务详情、会话列表和会话标题旁，每个对象最多显示两个，其余算成「+N」，鼠标停上去看是哪个插件放的。
- 插件被停用或卸载，它的徽标全部撤掉；任务或会话被删除，上面的徽标一起去掉。

### 聊天卡片

聊天卡片是会话里的一条记录，内容是一棵小的声明式视图：

```ts
await host.call('chat.card', {
  conversationId,
  view: { children: [{ type: 'stat', label: '部署', value: '失败', tone: 'danger' }, { type: 'actions', actions: [{ label: '重试', command: 'retry', args: { job: 'deploy' } }] }] },
  fallback: '部署失败，可以在「部署」插件里重试。'
})
```

它是什么、不是什么：

- 卡片给**用户**看：它不会发给智能体，也不会让智能体开始一轮。
- 里面可以有按钮，不能有表单（表单要通过一个声明过的视图提交，卡片没有）；按钮运行插件的命令，命令的 `args.target` 是这个会话，`args.params` 是按钮的 `args`。
- 卡片比视图小：最多 40 个节点、16 KiB。
- `fallback`（1 到 500 字符）是同样意思的一句话。不认识卡片的客户端（手机、旧版桌面）把它当作一条信息提示显示，实时和翻历史都一样。
- 卡片记在会话里，重启后还在。插件卸载之后，卡片仍然显示，按钮不能再点，并标明「插件已不可用」。

`chat.card` 需要范围 `conversations:send`，并且按发一条消息计入每小时 30 次的限额，和 `conversations.send` 共用。成功时返回 `{ ok: true, id }`。被拒绝有两种形式：树太大、含表单、按钮指向没声明过的命令，抛出 `invalid-params`；超过限额抛出 `rate-limited`；会话不存在或插件无权看到它抛出 `not-found`；会话不接受插件的消息时返回 `{ ok: false, reason, message }`，原因同 `conversations.send`：聊天平台的会话、任务里的会话、已归档的会话和自动分析的会话，以及还在准备中的会话。

## 输入框：@ 引用和补充上下文

这一部分需要 SDK 0.11.0。插件可以在两处参与你给智能体写的话：输入框的 `@` 菜单里多一类引用来源，以及发送一条消息之前，给它补充一段上下文。前者由你主动挑，后者只在消息提到特定的词时发生。两者都只在桌面的输入框里生效，手机不开放。需要 core 声明 `plugin-mentions`、`plugin-prompt-context`。

### 引用来源

```json
{
  "contributes": {
    "mentions": [{ "id": "issues", "label": "工单", "translations": { "en": { "label": "Issues" } } }]
  },
  "access": { "antumi": [], "network": ["https://tracker.example.com"], "files": [], "processes": [] }
}
```

```ts
import { runPlugin } from '@antumi/plugin-sdk'
import manifest from '../manifest.json' with { type: 'json' }

runPlugin({
  manifest,
  mentions: {
    issues: {
      // 用户边输入边搜：最多 20 项
      async search(query, { signal }) {
        const found = await findIssues(query, signal)
        return found.map((issue) => ({ id: issue.key, title: issue.title, subtitle: issue.status }))
      },
      // 用户挑中一项后取它的内容
      async resolve(item, { signal }) {
        const issue = await readIssue(item, signal)
        return { title: `${issue.key} ${issue.title}`, text: issue.body, url: issue.url }
      }
    }
  }
})
```

- 声明：`mentions` 最多 4 个来源，`id` 以小写字母开头、只含小写字母、数字和连字符、最多 32 字符，`label` 最多 64 字符，可带 `translations.en.label`。有 `mentions` 的包必须有 `entry`；`runPlugin` 的 `mentions` 必须和声明一一对应，每个来源都要有 `search` 和 `resolve`。
- `search(query, context)` 返回最多 20 项 `{ id, title, subtitle? }`：`id` 1 到 200 字符，`title` 1 到 120，`subtitle` 最多 240。输入框里每次输入停一下才搜，较新的词会取代较旧的，插件同时最多处理 2 个请求。
- `resolve(item, context)` 返回 `{ title, text, url? }`：`title` 最多 120 字符，`text` 最多 8000 字符，`url` 必须是 http 或 https 地址。
- 每次调用最多 5 秒。超时或出错时，菜单里写明原因，不会发出任何东西。
- 这两个函数的上下文多一个 `conversationId`，是你正在写消息的那个会话；只有插件有 `conversations:read` 范围时才给，否则是 `undefined`。其他宿主方法照常按访问清单检查。
- 你在 `@` 菜单里挑中一项后，Antumi 取回它的内容，像一大段粘贴的文字那样附上：内容保存成这个会话的一个文件，消息里引用它，输入框里显示成一个标出名字和来源插件的块；智能体读到的是这段文字。块上可以用「在内置浏览器中打开」打开它的 `url`。发出去的消息里这个块仍然显示是哪个插件的哪一项。

### 发送前补充上下文

`promptContext` 让插件在你发出的某类消息后面附上一段文字。例如消息里提到工单编号时，附上工单的内容，智能体就不用再去查。

```json
{
  "contributes": {
    "promptContext": {
      "label": "工单内容",
      "translations": { "en": { "label": "Issue text" } },
      "match": { "keywords": ["工单"], "pattern": "\\bTK-\\d{1,6}\\b" }
    }
  },
  "access": {
    "antumi": [
      { "scope": "conversations:content", "why": "读取要发送的消息，判断是否提到工单" },
      { "scope": "conversations:send", "why": "把工单内容补充到消息后面" }
    ],
    "network": ["https://tracker.example.com"], "files": [], "processes": []
  }
}
```

```ts
runPlugin({
  manifest,
  promptContext: async ({ text }, { signal }) => {
    const key = /\bTK-\d{1,6}\b/.exec(text)?.[0]
    if (!key) return null
    const issue = await readIssue(key, signal)
    return { title: issue.key, text: issue.body }
  }
})
```

**声明**。`label` 最多 64 字符，显示在你的设置里和消息上；`match` 至少有 `keywords` 或 `pattern` 之一：

- `keywords`：1 到 16 个词，每个 2 到 40 字符，不分大小写，消息里含有其中任何一个就算匹配。
- `pattern`：最多 100 字符，区分大小写，在消息里的任何位置匹配。它不是完整的正则表达式。Antumi 在主线程上为你发出的每条消息判断一次，而即使很简单的正则也可能在长文本上花平方级的时间，所以 Antumi 只接受一个子集，并用一个耗时与文本长度成正比的匹配器来跑；不在子集里的，manifest 被拒绝，错误里写明是哪一部分。
- 可以用的：普通字符和转义（`\.`、`\n` 等），`.`，字符组 `[a-z0-9_-]`、`[^…]`，`\d \w \s` 及它们的反面 `\D \W \S`，锚点 `^ $` 和 `\b \B`，量词 `* + ? {n} {n,} {n,m}`（次数最多 100，惰性写法 `*?` 也行），`|`（最多 8 个分支），以及只含普通文字的一层分组 `(ab|cd)`，分组后只能跟 `?`。展开重复后整个模式最多 256 个状态。
- 拒绝的例子：`(a+)+`（分组里不能有量词）、`(?=x)`、`(?<=x)`（不支持前瞻和后顾）、`(a)\1`（不支持反向引用）、`(?<n>a)`（不支持命名分组）、`((a))`（分组不能嵌套）、`(\d)`（分组里只能是普通文字）、`a**`（量词不能叠加）、`x{200}`（次数超过 100）、`a*`（什么字都不要，等于每条消息都匹配）、`.{0,}` 同理。
- 两个范围都要：`conversations:content`（它读你的消息）和 `conversations:send`（它往发出的消息里添东西）。缺一个，manifest 在安装时被拒绝。有 `promptContext` 的包必须有 `entry`，`runPlugin` 里必须给 `promptContext` 函数，反过来没有声明就不能给。

**什么时候会问插件**。只有你自己在桌面输入框里发出一条消息时才会，一条消息只在这一个入口被处理：

- 插件、例程、定时任务、聊天平台、委派、微信发的消息，一律不问。
- 已归档的会话、聊天平台的会话、小助手会话、委派和团队成员的会话、群聊成员的会话和自动分析的会话，不问。任务里的会话会问：那里是你自己在写，从事项建的任务也最可能提到事项编号；插件自己往任务的会话里发消息仍然不行。
- 以 `/` 开头的斜杠命令不问。
- 已经带着一段补充上下文的消息不问：你把一条发过的消息改一改再发，旧的补充上下文在输入框里已经去掉，由插件按这次的内容重新补充，不会重复，也不会当成是你自己附上的。
- 先用声明里的词或模式在消息开头的 4000 字符里找，没有匹配就不再往下，此时对发送的额外开销只是一次比对。匹配了才问：一条消息最多问 3 个插件，按插件 ID 排序，同时问，一共最多等 3 秒。

**插件收到什么、能返回什么**。函数收到 `{ conversationId, text }`，`text` 是你写的消息，最多前 16,000 字符；上下文同其他处理函数（没有 `target`）。返回 `{ title?, text }`（`text` 最多 4000 字符，`title` 最多 120），什么都不返回或空文字就是不补充。

**智能体收到什么**。你写的字原样放在前面，后面另起一段，由 Antumi 标明：

```
（插件「工单内容」补充的上下文「TK-12」，由 Antumi 附上，不是用户说的话：
……插件返回的文字……
补充的上下文到此为止。）
```

这一段按一段粘贴的文字保存，附在你的消息后面，会话里显示成一个标出「某插件补充的上下文：标题」的块。同一条消息重试发送时沿用第一次的补充，不再问一遍插件。

**失败和限额**。3 秒内没有回答、出错或返回的内容不合格，这条消息就不补充，照常发出，不会被拦住。这些失败连续 5 次，Antumi 暂停这个插件的补充上下文，「设置 → 插件」这个插件的一行写明「补充上下文已暂停」和最后的错误，你点「恢复」后才继续，更新或重新启用插件也会重新开始。每个插件每小时最多被问 120 次，问了就算一次，超过的这条消息不补充；这个限额和发消息的每小时 30 次分开算。

## 主题和配色

插件可以把 Markdown 主题和界面配色当作数据带来，和技能、宠物一样不运行代码（见[数据贡献](#数据贡献)）。这两项各自在 `contributes` 里列出文件，一个文件一个主题或一套配色：

```json
{
  "id": "acme.looks",
  "version": "1.0.0",
  "name": "海湾",
  "engines": { "antumi": ">=0.23.3-beta.3 <1.0.0" },
  "contributes": {
    "markdownThemes": [{ "path": "looks/notes.json" }],
    "palettes": [{ "path": "looks/bay.json" }]
  },
  "access": { "antumi": [], "network": [], "files": [], "processes": [] }
}
```

| 键 | 上限 | 写法 |
|---|---|---|
| `markdownThemes` | 8 | `{ "path": "包内的 .json 文件" }` |
| `palettes` | 8 | `{ "path": "包内的 .json 文件" }` |

路径不能越出包、不能是符号链接，同一类里不能重复。安装时 core 读这些文件，缺了、太大或形状不对就拒绝整个包；之后客户端向 core 要文件（`plugins.styleFiles`，需要 `plugin-styles`），自己应用。主题和配色在客户端的库里，core 只检查和提供。只有桌面使用。

### Markdown 主题

文件是 Antumi 的 Markdown 主题格式（和「设置 → 外观 → Markdown」导入的主题 JSON 一样，字段见 [Markdown 主题](MARKDOWN-THEMES.md)），最多 64 KiB。

```json
{
  "format": "antumi-markdown-theme",
  "version": 1,
  "name": "海湾笔记",
  "description": "青绿色标题与左侧竖线",
  "author": "示例",
  "license": "MIT",
  "base": "quiet",
  "primary": { "light": "#0f766e", "dark": "#2dd4bf" },
  "css": "h2 { color: var(--md-primary-color); }\nblockquote { border-left: 3px solid var(--md-primary-color); }\n"
}
```

CSS 经过和导入主题同样的安全处理：字体、字号、宽度、变形和外部资源不生效或被拒绝。安装时 core 只检查它是主题格式、没超过大小；CSS 能不能用由客户端读文件时判断，读不了的主题不出现在列表里，「设置 → 外观」里会写明哪个插件的哪个文件为什么没有启用。

### 界面配色

文件是一套配色，`light` 和 `dark` 两边都要，各自给全部颜色项，最多 16 KiB：

```json
{
  "format": "antumi-palette",
  "version": 1,
  "id": "bay",
  "name": "海湾",
  "translations": {
    "en": {
      "name": "Bay"
    }
  },
  "light": {
    "--palette-bg": "#eef6f7",
    "--palette-surface": "#ffffff",
    "--palette-border": "#d6e6e8",
    "--palette-border-2": "#c3dadd",
    "--surface-muted": "rgb(11 42 51 / 4%)",
    "--fill": "rgb(11 42 51 / 3%)",
    "--fill-2": "rgb(11 42 51 / 6%)",
    "--text": "#0b2a33",
    "--text-muted": "#4a6a73",
    "--text-3": "#7d9aa2",
    "--accent": "#0f766e",
    "--accent-text": "#ffffff",
    "--accent-bg": "rgb(15 118 110 / 10%)",
    "--focus": "#0f766e55",
    "--info": "#0369a1",
    "--danger": "#b42318",
    "--warning": "#b7791f",
    "--mark-mono": "#0b2a33",
    "--status-pending": "#7d9aa2",
    "--status-abandoned": "#aebfc4",
    "--status-running": "#0369a1",
    "--status-done": "#15803d"
  },
  "dark": {
    "--palette-bg": "#061a20",
    "--palette-surface": "#0b252d",
    "--palette-border": "#14333b",
    "--palette-border-2": "#1b414b",
    "--surface-muted": "rgb(230 244 246 / 6%)",
    "--fill": "rgb(230 244 246 / 5%)",
    "--fill-2": "rgb(230 244 246 / 9%)",
    "--text": "#e6f4f6",
    "--text-muted": "#9bbcc4",
    "--text-3": "#6a8a92",
    "--accent": "#2dd4bf",
    "--accent-text": "#04201d",
    "--accent-bg": "rgb(45 212 191 / 14%)",
    "--focus": "#2dd4bf55",
    "--info": "#5ab4ec",
    "--danger": "#f07167",
    "--warning": "#e0b04a",
    "--mark-mono": "#e6f4f6",
    "--status-pending": "#6a8a92",
    "--status-abandoned": "#3b5961",
    "--status-running": "#5ab4ec",
    "--status-done": "#4ade80"
  }
}
```

- `id` 以小写字母开头，只含小写字母、数字和连字符，最多 32 字符，在这个插件里不能重复；`name` 最多 64 字符，可带 `translations.en.name`。
- 颜色项**只能**是内置配色都有的这些，缺一个、多一个都不接受，这套配色不启用，「设置 → 外观」里写明缺了或多了哪几项（包本身仍可安装）：`--palette-bg`、`--palette-surface`、`--palette-border`、`--palette-border-2`、`--surface-muted`、`--fill`、`--fill-2`、`--text`、`--text-muted`、`--text-3`、`--accent`、`--accent-text`、`--accent-bg`、`--focus`、`--info`、`--danger`、`--warning`、`--mark-mono`、`--status-pending`、`--status-abandoned`、`--status-running`、`--status-done`。圆角、字体、代码颜色、项目颜色等仍由 Antumi 决定。
- 值必须是纯颜色，最多 80 字符：十六进制（`#rgb`、`#rgba`、`#rrggbb`、`#rrggbbaa`），`rgb()`、`rgba()`、`hsl()`、`hsla()`、`oklch()`、`oklab()`、`lab()`、`lch()`（里面只能是数字，可带 `%`、`deg`、`turn`、`rad`、`grad`，或 `none`），或者由这些组成的 `color-mix(in 颜色空间, 颜色 比例, 颜色 比例)`（比例不超过 100%，混合里最多再嵌套一层）。`url(...)`、`var(...)`、`calc` 之类的函数、`;`、`{`、`}`、引号、反斜杠、注释和任何会加载东西的写法一律拒绝，安装时就拒绝整个包，并说明是哪个值。
- 配色以一个个自定义属性设在界面根上，不会拼成样式表，所以值里夹不进别的东西。

找到的配色出现在「设置 → 外观」的配色里，标明来自哪个插件，不能编辑或删除。主题和配色都跟着插件走：插件停用或卸载，它们就从列表里消失；正在用的那个自动回到默认（默认 Markdown 主题、Antumi 默认配色），不会留下一半的样子。请求弹窗和桌面宠物的窗口自己没有插件列表，选了插件配色时也会向 core 取这一套，所以和主窗口一致。

## 上架插件市场

任何人都可以把插件提交到市场，插件的代码和 Release 仍在自己的仓库，市场只收一条指向某个已发布版本的记录。完整的提交步骤、条目字段、扫描规则和维护者怎么审，写在插件仓库的 [`market/README.md`](https://github.com/flyhero/antumi-plugins/blob/main/market/README.md)，这里只说大意：

1. 在自己的仓库发布正式 Release，附上插件 ZIP；`manifest.json` 里用 `access` 如实写明访问清单，并带 `name`、`description`，可选带 `icon`。
2. 打开插件市场底部的「提交到插件市场」，也就是 `antumi-plugins` 的 [提交表单](https://github.com/flyhero/antumi-plugins/issues/new?template=submit-plugin.yml)，填仓库和 Release 标签（Release 里有多个 ZIP 时再填文件名）。工作流下载这个 ZIP、核对并扫描，从 manifest 生成市场索引里的那条记录，开一个 PR，并把扫描报告回帖到你的 Issue。
3. 不想用表单也可以：在 `antumi-plugins` 里运行 `node market/entry.mjs 你的账号/仓库 标签` 生成记录，自己提 PR 加进 `market/plugins.json`；PR 上的工作流同样会下载、核对和扫描。
4. 首次上架由维护者看过合并：看扫描报告有没有拦截项，访问清单的每一项是不是功能确实需要，插件 ID 和名称有没有冒用别人的；以 `antumi.` 开头的 ID 只属于 Antumi 自己的仓库。之后你发布的新版本由定时工作流发现并扫描：没有拦截项、没有新增的待审发现、访问清单没有增加就自动写进索引，否则开 PR 交给维护者。

扫描检查什么：包结构（路径不越界、没有符号链接、原生二进制和可执行文件，声明的入口和贡献的文件都在包里，不带 `entry` 的包里没有 JS）；代码能否读懂（不接受压缩或混淆过的入口文件）；动态代码（`eval`、`new Function`、`vm`、WebAssembly 等）；网络（代码里出现的站点要写进 `access.network`）；子进程和文件模块（要写进 `access.processes`、`access.files`）；环境变量（要写进 `env`）；代码里调用的宿主方法和订阅的事件，所需的范围要写进 `access.antumi`，声明了事件、定时、命令、视图或引用来源却完全没有 `access` 的包会被拦下；声明了补充上下文却缺少它需要的两个范围的包、主题或配色文件不合格的包也会被拦下；自绘视图的入口和页面一样被扫描；以及和上一个版本对比，新增的访问、宿主方法和事件单独列出。检查对入口文件做语法分析后按规则匹配，不运行插件，也不用任何 AI 模型。

它的局限也要说清：只看打包后的单个文件里写得出来的东西，拆开拼接的字符串、运行时下载再执行的代码、运行时才拼出名字的宿主方法调用之类可以绕过（后者只会报「待人看」）；页面 HTML、技能和提示词的文字内容不在检查范围。所以界面只写「已扫描」，从不写「安全」。

市场之外的插件（本地目录、ZIP、GitHub 项目）不扫描，安装方式不变，界面上不显示「已扫描」。

## 开发模式

写插件时每试一次改动都要重新构建、加版本号再安装很慢。开发模式让 Antumi 直接从你的插件目录运行它，不复制文件。

- **打开**：「设置 → 插件」里的「开发者模式」开关，默认关。这是 core 的设置，目录在 core 所在的机器上：core 关着时，不论客户端怎么显示都拒绝加载。
- **加载**：开关打开后点「加载开发中的插件」，选一个目录（构建输出的 `dist/plugin/`，或数据包的源码目录）。Antumi 读出 manifest，弹出和安装时一样的确认框（访问清单、含不含代码，并写明不经扫描），确认后插件立即启用，在列表里标「开发中」。
- **重新加载**：目录里的文件变化后，等变化停下约 250 毫秒，重新读 manifest、重新准备插件，检查和安装时相同；不需要改版本号。技能和宠物每次重新加载都会重新取一遍。重新加载失败时插件仍留在列表里并显示错误，停止服务，下一次改动会再试。文件系统不发变化通知时（网络共享、容器挂载），点插件旁的「重新加载」。
- **移除**：「移除」只撤掉登记，目录里的文件不动。

它的限制：同时最多加载 8 个；插件 ID 不能和已安装的插件相同，要先卸载再加载，反过来也一样，且目录里的 ID 变了需要移除后重新加载；没有保留的旧版本，不检查更新，从不显示「已扫描」；重新加载不会再询问访问清单，因为 manifest 是你自己的；关掉开关后不再监视目录的改动，也不能重新加载，停用的开发中插件也不能重新启用（停用照样可以）。

## Manifest

```json
{
  "id": "example.tracker",
  "version": "1.0.0",
  "name": "Example Tracker",
  "description": "同步示例平台的任务。",
  "translations": { "en": { "name": "Example Tracker", "description": "Sync tasks from the example platform." } },
  "icon": { "path": "M4 5h12M4 10h12M4 15h7" },
  "engines": { "antumi": ">=0.23.3-beta.3 <1.0.0" },
  "contributes": {
    "sources": [{ "id": "tracker", "name": "Tracker", "settings": [] }]
  },
  "entry": { "runtime": "node", "main": "main.mjs" },
  "access": { "antumi": [], "network": ["https://tracker.example.com"], "files": [], "processes": [] },
  "env": ["TRACKER_TOKEN"]
}
```

`manifest.json` 不超过 128 KiB。字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | 点分命名空间，小写字母开头，只含小写字母、数字、连字符，至少两段，最多 120 字符 |
| `version` | 是 | 语义化版本，最多 80 字符；与插件项目的 `package.json` 保持一致 |
| `name` | 否 | 市场和设置里显示的名称，最多 64 字符；没有时显示 ID |
| `description` | 否 | 说明，最多 500 字符 |
| `translations` | 否 | `{ "en": { "name", "description" } }`，英文界面用 |
| `icon` | 否 | 插件市场、市场详情、「设置 → 插件」里名字前的图标，带任务来源的插件在来源出现的地方（来源设置、收件箱、会话）也用它。三种写法：<br>**线条**，规则和[页面的 `icon`](#插件页面) 相同：一条 SVG 路径，用界面的文字颜色画，最多 2048 字符，只接受路径指令和数字，不接受 SVG 标记或图片地址；在 `0 0 20 20` 坐标中描边，1.6px、圆角端点。<br>**实心**：加 `"fill": true`，在 `0 0 24 24` 坐标中填充，和常见品牌图标库（如 Simple Icons）的画法一致，平台的单色 logo 可以直接放进来。<br>**原版 logo**（SDK 0.14.0 起）：`{ "file": "icon.svg" }`，指向包里的一个 `.svg` 或 `.png`（扩展名小写），路径规则同其他包内文件，最多 16 KiB，只能用在插件顶层的 `icon`，页面不行；`file` 单独写，不能和 `path`、`fill` 同用。它按文件原本的颜色显示、不随界面重新着色，所以请直接用平台官方的原版 logo，不要自己改色。安装、检查和加载时 Antumi 读这个文件：PNG 要以 PNG 签名开头；SVG 要是 UTF-8 文本（可带 BOM，不含 NUL），在可选的 `<?xml …?>` 声明、注释和空白之后第一个元素是 `<svg`，并且整个文件里（包括 `<title>`、`<desc>`，不分大小写）不能有：`<script`（带前缀的如 `<svg:script` 也算）、`foreignObject`、`<image`、任何 `on…=` 事件属性、不是指向文件内 `#id` 的 `href` / `xlink:href` 或 `url(…)`、DOCTYPE 或 `<!ENTITY`、CSS 的 `@import`、反斜杠。不合规则时整个包无效、装不上，错误里写明原因；插件市场的扫描用同一套规则。旧版 Antumi 不认识这种写法，会因此拒绝整个 manifest，所以用它的插件要把 `engines.antumi` 设为支持它的版本。logo 的商标归各自的所有者。<br>不写时显示通用的插件图标；上架后市场索引会抄下它（原版 logo 抄成文件内容的 data URL），旧版 Antumi 在市场里读不懂的图标只是不显示 |
| `engines.antumi` | 是 | 已验证的 Antumi 版本范围（semver 范围，含预发布）；不满足时拒绝安装 |
| `contributes` | 是 | 见下表，至少要有一项贡献 |
| `entry` | 有来源、页面、设置、事件、定时、命令、视图、`@` 引用来源或补充上下文时必填 | `{ "runtime": "node", "main": "包内 JS 文件" }`，入口必须是 `.js`、`.mjs` 或 `.cjs`；只带数据的包省略它 |
| `access` | 否 | [访问清单](#访问清单) |
| `browserSites` | 否 | 页面后台可用的站点登录，最多 8 项，见[站点登录](#站点登录sdk-030) |
| `env` | 否 | 环境变量白名单，最多 32 项 |

`contributes` 的键：

| 键 | 上限 | 说明 |
|---|---|---|
| `sources` | 16 | 任务来源，来源 ID 服从 `SOURCE_ID_PATTERN`，`settings` 使用现有 `SettingField` schema；见[开发一个任务来源插件](#开发一个任务来源插件) |
| `pages` | 4 | 自绘页面，见[插件页面](#插件页面) |
| `skills`、`chatCommands`、`mcpServers`、`pets` | 各 16 | 数据贡献，见[数据贡献](#数据贡献)；同一类里的路径或名称不能重复。`chatCommands` 的一项可以用 `run` 指向插件的命令，代替 `prompt`，见[命令和菜单](#命令和菜单) |
| `settings` | 32 | 插件设置，见[插件设置](#插件设置) |
| `events` | 14 | 订阅的事件名，每个要有对应范围，见[事件](#事件) |
| `schedules` | 8 | 定时触发，见[定时](#定时) |
| `commands` | 16 | 插件命令，见[命令和菜单](#命令和菜单) |
| `menus` | 每类 16 | 命令放进哪些菜单：`task`、`conversation`、`message`、`file` |
| `views` | 8 | 面板和概览卡片，声明式或自绘，见[插件界面](#插件界面视图徽标和聊天卡片)；`id` 与页面共用一套，不能重复 |
| `mentions` | 4 | 输入框 `@` 的引用来源，见[引用来源](#引用来源) |
| `promptContext` | 1 项（是一个对象，不是列表） | 给匹配的消息补充上下文，要 `conversations:content` 和 `conversations:send`，见[发送前补充上下文](#发送前补充上下文) |
| `markdownThemes`、`palettes` | 各 8 | Markdown 主题和界面配色文件，见[主题和配色](#主题和配色) |

有来源、页面、设置、事件、定时、命令、视图、引用来源或补充上下文的包必须有 `entry`，入口里的代码依赖预先打包；只有 `settings` 和 `menus` 不算贡献，它们要配合来源、页面、事件、定时、命令、视图、引用来源、补充上下文或数据贡献。包的限制：整个包最大 32 MiB，最多 2048 个文件及目录；安装时不执行脚本、不安装依赖；不接受符号链接、原生二进制或越界路径；只接受这些文件类型：`.js .mjs .cjs .json .md .txt .map .html .css .svg .png .jpg .jpeg .webp .gif .py .sh .ts .yaml .yml .toml .csv .xml`，以及名为 `LICENSE` 或 `NOTICE` 的文件。

core 使用 `process.execPath` 和 argv 启动入口，不经过 shell。环境只包含 manifest 白名单、`PATH` 和宿主固定的 `ELECTRON_RUN_AS_NODE=1`；禁止声明 `NODE_*`、`ELECTRON_*`、动态链接器变量及 `ANTUMI_HOME`。环境凭据在启用时读取并缓存；修改运行环境后重启 core 或重新启用插件。

## 协议 v1

唯一协议定义在 `packages/protocol/src/plugin.ts`，使用独立的 `PLUGIN_PROTOCOL_VERSION`。独立插件推荐使用 [`@antumi/plugin-sdk`](../packages/plugin-sdk/README.md)；SDK 从这份协议构建，不另维护协议副本。下面是消息约定；参数和结果以 zod schema 为准。

每个操作启动一个进程，先握手，再调用一个方法。一次登录包括全部问答，共用同一进程。stdout 只允许 NDJSON 协议消息；stderr 是日志通道，宿主限制其大小且不展示可能含凭据的原始内容。

```json
{"type":"call","id":"hello","method":"handshake","params":{"protocolVersion":1}}
{"type":"result","id":"hello","result":{"protocolVersion":1,"id":"example.tracker","version":"1.0.0","sources":["tracker"]}}
{"type":"call","id":"call","method":"normalizeSettings","params":{"source":"tracker","settings":{}}}
{"type":"result","id":"call","result":{}}
```

方法为 `handshake`、`normalizeSettings`、`normalizeKey`、`envCredential`、`login`、`list`、`fetch`，以及可选的 `comments`、`image`、`transitions`、`transition`、`comment`，和页面、后台的 `page`、`event`、`schedule`、`command`，以及界面、输入框的 `view`（取一个视图）、`mention`（搜索或取回一个引用）、`context`（补充上下文）。`fetch` 返回文本快照和可选图片（见下文）。`envCredential` 读取进程自己的环境，返回凭据或 `null`，不得索取完整宿主环境。

仅 `login` 期间允许反向消息：

```json
{"type":"prompt","id":"token","prompt":{"kind":"secret","label":"API token"}}
{"type":"answer","id":"token","value":"用户输入"}
{"type":"notify","notice":{"message":"正在验证账号"}}
{"type":"result","id":"call","result":{"credential":{"kind":"token","payload":{"token":"用户输入"}},"account":"账号名称"}}
```

每次只能有一个待回答问题，prompt ID 不重复。失败返回 `{"type":"error","id":"call","error":{"code":"auth-failed","message":"登录失败"}}`，错误码来自现有 `SourceFailure`。

握手里 core 可以声明它提供的功能（`features`），插件也用 `features` 说它会处理哪些方法（`event`、`schedule`、`command`，以及 `view`、`mention`、`context`）：core 不会向没说会处理的插件发这些调用。握手结果里还可以带 `events`，列出后台实际处理的事件（SDK 0.11.0 起）：manifest 里声明了、却只有页面要听的事件不在其中，core 就不会为它叫起进程。core 声明 `host-api` 时，插件在 `page`、`event`、`schedule`、`command`、`view`、`mention`、`context` 这些调用期间可以发反向消息，登录和来源方法期间不行：

```json
{"type":"host","id":"host-1","method":"tasks.get","params":{"id":"…"}}
{"type":"hostResult","id":"host-1","result":{"task":{"id":"…","title":"…"}}}
{"type":"hostResult","id":"host-2","error":{"code":"access-denied","message":"插件没有在访问清单里声明 tasks:read"}}
```

core 只接受协议里方法表（`packages/protocol/src/plugin-host.ts`）里的方法，每个都按访问清单检查；一个进程同时最多 4 个未完成的宿主请求，一次调用最多 64 个。这些调用的 `params` 里还带 `context`：设置、密钥、语言和数据目录。

握手 5 秒超时；普通调用最多 120 秒，页面、事件、定时和命令调用最多 60 秒，取视图 20 秒、引用 5 秒、补充上下文 3 秒，来源同步 20 秒、规范化 20 秒、环境凭据 10 秒；登录整体最多 15 分钟，单个问题沿用现有 5 分钟等待。除 `fetch` 为 72 MiB 外，输出上限 8 MiB；非法消息、进程退出、取消和超时均结束调用。宿主终止不响应的进程，旧 generation 的结果不得写入来源或任务数据。

## 来源图片

SDK 的 `fetch` 可以返回 `images: [{ name, bytes: Uint8Array }]`。SDK 转成 base64，宿主校验后解码，再交给既有附件仓库存储与检查。限制与 Jira 导入一致：20 张、单张 10 MiB、合计 50 MiB；`fetch` 的进程输出最多 72 MiB，其余操作仍为 8 MiB。按块收集输出后逐行解码，避免对大图片反复复制缓冲。

这是 v1 的可选扩展，旧插件继续工作；图片插件必须使用包含此扩展的宿主。早期 v1 宿主会忽略图片字段，不能以协议版本相同作为图片兼容依据。独立 Jira 插件还要求宿主已移除内置 Jira，否则来源所有权冲突会拒绝安装。

### 评论同步

SDK 0.1.3 支持来源声明 `commentSync: 1`，通过 `fetch.commentState` 建立基线、`comments` 分页补拉新增评论。旧插件不受影响。SDK 0.1.4 起评论可用 `images` 列出其中的图片编号，再实现 `image` 按编号返回图片内容，Antumi 把评论交给 Agent 时才来取。详见 SDK README 和 [来源评论同步](SOURCE-COMMENTS.md)。

### 回写

SDK 0.5.0 支持来源声明 `writeback: 1`，实现 `transitions`、`transition`、`comment`，把状态和评论写回事项；平台不能发评论时再声明 `writebackComment: false`。SDK 0.6.0 起可再声明 `writebackRules`，让设置页按平台给出每个阶段可选的状态。SDK 0.7.0 起 `transitions` 的返回值可带归属事实（当前账号、处理人、类型、所在项目），来源可声明 `writebackTypes`，Antumi 据此只回写归用户的事项、按事项类型套用规则（[来源事项自动化闭环](SOURCE-AUTOMATION.md)）。SDK 0.8.0 起评论可带 `authorId`（作者在平台上的稳定 ID，和 `viewer`、`assignees` 同一种）和 `bot`（机器人或应用写的），事项自动化在事项上提问后，只有报告人、被 @ 的人或用户允许的人的回复才让 Agent 接着做；来源再声明 `commentMentions: 1` 时，`comment` 会收到可选的 `mentions: [{ id, name }]`，由插件写成平台的提及（[在事项上提问](SOURCE-AUTO-INVESTIGATION.md)）。旧宿主忽略这些字段。详见 SDK README 和 [来源回写](SOURCE-WRITEBACK.md)。

