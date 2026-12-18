# Antumi Plugin SDK

为独立 Node 插件提供通信、协议校验、登录问答和标准错误：任务来源、自带页面，以及（0.10.0 起）读写 Antumi 数据、响应事件和命令的后台，（0.11.0 起）面板、卡片、徽标、`@` 引用和补充上下文。SDK 版本独立于 Antumi；目前使用插件协议 v1，适配支持该协议的 Antumi（插件自身在 manifest 中声明具体版本范围）。

```ts
import { runSourcePlugin } from '@antumi/plugin-sdk'
import manifest from '../manifest.json' with { type: 'json' }
import { source } from './source.js'

runSourcePlugin({ manifest, sources: [source] })
```

插件只依赖公开的 SDK，不引用 `@antumi/protocol` 或 core 源码。`manifest.json` 是名称、设置字段和入口的唯一来源；`sources` 必须与其中声明的来源 ID 一一对应。

## 来源接口

`SourcePlugin` 必须实现 `id`、`normalizeSettings`、`login`、`list` 和 `fetch`。

- `normalizeSettings(values)`：校验非敏感设置、应用默认值，返回字符串字典。无效设置抛出 `SourceError('invalid-settings', message)`。
- `normalizeKey(key)`：可选，校验并规范化事项编号；默认原样返回。
- `envCredential(env)`：可选，从 manifest 白名单中的环境变量读取凭据；默认返回 `null`。
- `login(session, settings, signal)`：使用 `session.prompt()` 顺序提问（`text` / `secret` / `select`），用 `session.notify()` 显示进度。成功返回经过平台验证的 `{ credential, account }`。
- `list(settings, credential, signal)`：返回最多 200 个 `SourceIssue`，在平台侧完成分页、筛选和状态映射。
- `fetch(settings, credential, key, signal)`：返回事项字段和最多 50,000 字符的 `markdown` 原文快照。SDK 0.1.1 起可附带 `images: [{ name, bytes: Uint8Array }]`（20 张、单张 10 MiB、合计 50 MiB），需要支持来源图片的宿主。SDK 负责 base64 编解码约定，宿主附件仓库验证实际图片。
- `comments(settings, credential, key, signal, options)`：可选，manifest 里声明 `commentSync: 1` 的来源实现，增量返回评论。SDK 0.1.4 起每条评论可带 `images: [{ id, name }]`，列出评论里的图片（最多 20 张），只给编号不给内容。
- `image(settings, credential, key, id, signal)`：可选（SDK 0.1.4 起），返回评论里某张图片的 `{ name, bytes }`。宿主把评论发给 Agent 时才按 `images` 里的编号来取，同步评论时不下载图片；评论列出了图片就必须实现它。
- `transitions` / `transition` / `comment`：可选（SDK 0.5.0 起），manifest 里声明 `writeback: 1` 的来源三个都要实现，用来把进展写回事项。`transitions(settings, credential, key, signal)` 返回 `{ status, statusCategory, options }`：当前状态和此刻能流转到的状态，每项 `{ id, name, action?, category }`，`id` 由插件自定、宿主原样传回；`transition(settings, credential, key, id, signal)` 流转到其中一项，返回新的 `{ status, statusCategory }`；`comment(settings, credential, key, { markdown, writeId }, signal)` 发一条评论（Markdown 由插件转成平台格式），返回 `{ id, url }`。`writeId` 是每次写入唯一的 UUID，平台能按它去重时（如 Linear 评论的 ID）就用上。没有写权限时抛 `SourceError('forbidden', …)`。平台的接口不能发评论时，manifest 里再声明 `writebackComment: false`，不实现 `comment`，只回写状态。SDK 0.6.0 起还可以声明 `writebackRules`，告诉设置页每个阶段（`start`、`review`、`done`）的状态怎么填：`false` 表示平台没有这一步的状态；否则给出 `presets`（`{ value, label }`，`value` 和规则写法相同，可用 `|` 连接多个名字）、`custom`（`false` 时只能从预设里选）、`placeholder` 和 `hint`，文字都可带 `translations.en`。详见 Antumi 的 docs/SOURCE-WRITEBACK.md。
- 归属事实（SDK 0.7.0 起，可选）：`transitions` 的返回值可以再带上 `viewer`（当前账号 `{ id, name }`）、`assignees`（处理人列表，没人处理时是空数组）、`reporter`、`type`（事项类型 `{ id, name }`）、`scope`（所在项目或团队）、`statusId`，选项可带 `toStatusId`。`id` 用平台上不会变的标识（账号 ID、登录名），`viewer.id` 和 `assignees[].id` 要用同一种。Antumi 据此判断事项是不是归当前用户：按规则回写只写归用户的事项，交给别人（如 QA）之后不再动它。插件只报告事实，不做判断；取不到就不要返回，不要猜。`list` / `fetch` 的事项可带 `typeId` 和 `scope`；manifest 的来源可声明 `writebackTypes`（`{ id, label, translations?, mode?, rules? }`）列出平台固定的事项类型，`mode: "off"` 的类型（如 Pull Request）默认不回写，`rules` 的写法同 `writebackRules`。详见 Antumi 的 docs/SOURCE-AUTOMATION.md。
- 评论作者和提及（SDK 0.8.0 起，可选）：`comments` 返回的评论（以及 `fetch` 的 `commentState` 里的）可带 `authorId` 和 `bot`。`authorId` 是写评论的人在平台上不会变的标识，和 `viewer`、`assignees` 的 `id` 用同一种；`bot` 在评论由机器人、应用或自动化写的时候为 `true`。事项自动化的 Agent 在事项上提问后，Antumi 只在回复的作者 ID 是报告人、被 @ 的人或用户允许的人时让它接着做；报不出作者的评论不会唤醒 Agent，取不到就不要返回，不要猜。manifest 的来源声明 `commentMentions: 1` 时，`comment` 的参数会多一个可选的 `mentions: [{ id, name }]`（`id` 同样是这种标识），插件把这些人写成平台自己的提及，并负责放进正文；没声明的插件收不到 `mentions`，Antumi 直接把 `@名字` 写在 Markdown 前面。声明 `commentMentions` 必须同时声明 `writeback: 1` 并实现 `comment`。详见 Antumi 的 docs/SOURCE-AUTO-INVESTIGATION.md（在事项上提问）。
- `fetch` 的第五个参数 `options`（SDK 0.1.2 起）：`options.images === false` 表示宿主想先拿到正文，图片会另调一次 `fetch` 来取。能分开取图的插件这时不下载图片，在结果里用 `imagesDeferred` 写明留下了几张；不理会这个参数、照常返回图片也可以。宿主排查问题时用它先让 Agent 开始，不让慢图片拖住。

设置和凭据由 core 保存；SDK 不读写用户配置、不访问数据库、不依赖 Electron。站点地址字段需要设置 `bindsCredential: true`，防止改地址后把旧凭据发到新站点。

传入的 `signal` 必须交给网络请求。宿主断开时会取消操作；宿主还会强制终止超时进程。登录问题必须逐个 `await`，最多 32 个。普通调用超时 120 秒，登录超时 15 分钟；宿主的同步、问题等待等限制可能更短。

## 错误和日志

预期错误使用 `SourceError`，支持的 `SourceFailure` 类型由 SDK 导出；SDK 0.10.0 起命令、事件等处理函数里更适合用名字更贴切的 `PluginError`（见下）。错误消息会显示给用户，不能包含 Token、密码或完整响应正文。来源方法的非预期错误统一显示通用消息，只有 `SourceError` 和 `PluginError` 的消息会原样送达；页面、事件、定时和命令处理器里的任何 `Error`，消息都会原样送达页面或用户，所以那里更要自己把握消息里写什么。

stdout 专供协议使用；日志使用 stderr（例如 `console.error`），同样不得输出凭据。每个进程只执行握手及其后的一个操作，登录的所有问答共享这个进程；不要依赖跨操作的内存状态。

## 独立构建和安装

第一次开发可从 [完整开发指南](https://github.com/flyhero/antumi/blob/main/docs/PLUGINS.md) 开始，包含模板引导、SDK 本地包、接口说明、本地联调、GitHub Release 和推荐申请。

参考主仓库 `templates/source-plugin`：使用 esbuild 把 SDK 和依赖一起打包。安装包根目录必须有 `manifest.json` 和入口文件，不包含 `node_modules`，安装时不执行脚本。

在 Antumi「设置 → 插件」可以安装构建目录、ZIP 或 GitHub Release ZIP。目录安装会复制文件，修改源码后需要重新构建、增加插件版本并更新安装。

## 0.9.0 的 manifest 新字段

SDK 0.9.0 的 `PluginManifest` 与宿主同步，新增这些可选字段，`runPlugin` 和 `runSourcePlugin` 的接口不变，旧插件不用改：

- `name`、`description`、`translations`：插件自己的名称、说明和英文翻译，市场和安装界面用它们显示插件。
- `access`：访问清单，写明插件要向 Antumi 要的数据范围，以及自述会访问的站点、文件和外部程序；`networkFromSettings: true` 表示还会访问用户在设置里填写的地址。更新时多要求了访问，用户会被再问一次。
- `contributes.skills`、`chatCommands`、`mcpServers`、`pets`：不运行代码的数据贡献，各最多 16 项。
- `entry` 可以省略：只带数据的包没有后台，也就不需要 SDK 在运行时出现；构建脚本可以只用 `PluginManifest` 校验 manifest。有来源或页面的包仍必须有 `entry`。

字段和限制见 [插件文档](https://github.com/flyhero/antumi/blob/main/docs/PLUGINS.md) 的「访问清单」和「数据贡献」，最小例子是主仓库的 `templates/pack-plugin`。

## 0.10.0：设置、宿主、事件、定时和命令

SDK 0.10.0 让插件的后台在被调用的过程中回头向 Antumi 要数据，并响应事件、定时和命令。字段和限制的完整说明见 [插件文档](https://github.com/flyhero/antumi/blob/main/docs/PLUGINS.md) 的「插件后台」，能直接改着用的例子是主仓库的 `templates/event-plugin`。`runPlugin` 多了三个可选参数 `events`、`schedules`、`commands`，原有的 `sources`、`pages` 不变，`runSourcePlugin` 保持原样。

```ts
import { PluginError, runPlugin } from '@antumi/plugin-sdk'
import manifest from '../manifest.json' with { type: 'json' }

runPlugin({
  manifest,
  events: {
    async 'task.statusChanged'(event, { host, secrets, signal }) {
      if (event.data.after !== 'review') return
      const { task } = await host.call('tasks.get', { id: event.data.taskId })
      await fetch(secrets.webhookUrl ?? '', { method: 'POST', body: JSON.stringify({ text: task.title }), signal })
    }
  },
  schedules: { sync: async ({ host }) => { await host.storage.set('lastRun', Date.now()) } },
  commands: { hello: async (_args, { settings }) => ({ notice: String(settings.greeting) }) }
})
```

- **处理函数的参数**：每个处理函数收到 `PluginCallFields`：`signal`（调用的取消信号，事件、定时和命令最长 55 秒）、`host`、`settings`、`secrets`（密钥，只在后台能看到）、`locale` 和 `dataDir`（插件自己的文件目录）。页面方法的 `context` 在此之上多一个 `browser`。
- **宿主**：`host.call(方法, 参数)` 的方法名、参数和结果都有类型，来自协议的方法表（`PluginHostMethod`、`PluginHostParams`、`PluginHostResult`）；`host.storage` 是键值存储的简写。每个方法要求的范围要写在 manifest 的 `access.antumi` 里。被拒绝或失败时抛出 `PluginHostError`，`code` 是 `access-denied`、`unknown-method`、`invalid-params`、`rate-limited`、`storage-full`、`not-found`、`failed`，或 SDK 在旧 Antumi 上给的 `unsupported`。一次调用里同时最多 4 个未完成的宿主请求，SDK 把多发的排队；整次调用最多 64 个。处理函数返回前所有宿主请求必须已经完成。
- **事件**：`events` 的键是 manifest 里订阅的事件名，`event.data` 有对应事件的类型（`PluginEventOf<'task.statusChanged'>` 等，也导出 `PluginEventName`、`PluginEventData`）。一批事件里每个都会交给处理函数，第一个失败作为整次调用的失败。
- **定时**：`schedules` 的键是 manifest 里每个定时的 `id`。
- **命令**：`commands` 的键是命令 `id`，处理函数收到 `args`（`{ target?, text? }`，`target` 是用户点的任务、会话、消息或文件，没有时是 `undefined`），返回 `{ notice?, open? }` 或什么都不返回（`PluginCommandResult`）。
- **精确对应**：manifest 里声明的事件、定时和命令，必须与 `events`、`schedules`、`commands` 的键一一对应，否则 `runPlugin` 启动时抛出错误，和页面的做法一样。
- **`PluginError`**：给用户看的错误。`new PluginError('webhook 返回了 404，请检查地址')`，可选第二个参数是 `SourceFailure` 的代码（默认 `request-failed`）。它是 `SourceError` 的子类，来源方法里和各种处理函数里都照 `SourceError` 的方式把消息原样送到用户面前，`SourceError` 继续可用。消息会被用户看到，所以绝不能包含密钥或第三方的原始响应；处理函数里捕获底层错误后，抛一个自己写的 `PluginError` 比直接抛出去更稳妥。

**和旧 Antumi 的兼容。** SDK 在握手里告诉 Antumi 它会处理 `event`、`schedule`、`command`，Antumi 只向声明了的插件发这些调用，旧 SDK（0.9.0 及以前）因此在新 Antumi 上不受影响。反过来在不支持这些功能的 Antumi 上：事件、定时和命令根本不会被叫起；`settings`、`secrets` 是空对象，`locale` 是 `zh-CN`；读 `dataDir` 抛出 `request-failed` 错误，提示升级 Antumi；`host.call` 和 `host.storage` 抛出 `code` 为 `unsupported` 的 `PluginHostError`。需要这些功能的插件应把 `engines.antumi` 设为带它们的 Antumi 版本，这样旧版本直接装不上。

## 0.14.0：原版 logo 图标

manifest 顶层的 `icon` 可以写 `{ "file": "icon.svg" }`，指向包里的一个 `.svg` 或 `.png`（扩展名小写，最多 16 KiB）：它按平台官方 logo 原本的颜色显示，不随界面重新着色，所以请用原版 logo，不要改色。页面的 `icon` 仍只能是路径。SDK 只检查写法，文件由 Antumi 在安装时检查：SVG 不能含脚本、事件属性、指向文件外的引用、DOCTYPE、`@import` 或反斜杠，规则见 Antumi 的插件文档（docs/PLUGINS.md 里 manifest 的 `icon`）。打包脚本要把这个文件一起放进 ZIP，四个模板的打包脚本已经会这样做。旧版 SDK 和旧版 Antumi 不认识这种写法，会拒绝整个 manifest，所以用了它的插件应把 `engines.antumi` 设为认识它的版本。

## 0.13.0：设置页

页面可以加 `"placement": "settings"`，标成这个插件的设置页：它不进侧栏，而是在「设置 → 插件」里这个插件的「设置」对话框中，画在声明的设置项下面，适合可编辑的列表、「测试连接」按钮、OAuth 授权这类表单画不了的设置。一个插件最多一个设置页，页面的写法和后台方法不变，`leave()` 在这里是关闭对话框。不写 `placement` 时仍在侧栏，原有插件不用改。旧版 SDK 打包时会丢掉这个字段，旧版 Antumi 不认识它，会把设置页当普通页面放进侧栏，所以用了它的插件应把 `engines.antumi` 设为认识它的版本。

## 0.12.0：实心图标

manifest 的 `icon` 和页面的 `icon` 可以加 `"fill": true`：路径在 `0 0 24 24` 坐标中用文字颜色填充，和常见品牌图标库（如 Simple Icons）的画法一致，平台的单色 logo 可以直接用；路径上限从 1024 字符放宽到 2048。不写 `fill` 时仍是 20×20 的线条图标，原有插件不用改。旧版 Antumi 不认识 `fill`，会把实心路径当线条画，所以用了它的插件应把 `engines.antumi` 设为认识它的版本。

## 0.11.0：视图、徽标、卡片、`@` 引用和补充上下文

SDK 0.11.0 让插件在 Antumi 自己的位置放界面，并参与输入框。字段、节点和限制的完整说明见 [插件文档](https://github.com/flyhero/antumi/blob/main/docs/PLUGINS.md) 的「插件界面」「输入框」，能直接改着用的例子是主仓库的 `templates/view-plugin`。`runPlugin` 多了三个可选参数 `views`、`mentions`、`promptContext`，原有的不变，旧插件不用改。

```ts
import { runPlugin } from '@antumi/plugin-sdk'
import manifest from '../manifest.json' with { type: 'json' }

runPlugin({
  manifest,
  // manifest 的 contributes.views：声明式视图给函数，自绘视图给方法表
  views: {
    async status({ host, target }) {
      if (target?.kind !== 'task') return { children: [{ type: 'detail', markdown: '请打开一个任务。' }] }
      const { task } = await host.call('tasks.get', { id: target.id })
      return { children: [{ type: 'stat', label: '状态', value: task.status }] }
    }
  },
  // contributes.mentions：每个来源有 search 和 resolve
  mentions: { issues: { search: async (query) => [{ id: 'TK-1', title: `工单 ${query}` }], resolve: async (item) => ({ title: item, text: `${item} 的内容` }) } },
  // contributes.promptContext：只在消息匹配声明时被叫起
  promptContext: async ({ text }) => (text.includes('TK-1') ? { title: 'TK-1', text: '工单内容' } : null),
  commands: { mark: async (args, { host }) => {
    if (args?.target?.kind === 'task') await host.call('ui.setBadge', { target: args.target, text: '已标记', tone: 'success' })
    return { notice: '好了', refresh: true }
  } }
})
```

- **视图**：`views` 的键是 manifest 里每个视图的 `id`。声明式视图的函数收到 `PluginViewFields`（调用上下文加 `target`，概览卡片没有），返回 `PluginView`；SDK 在返回前检查树，不合格时错误写明哪里不对。自绘视图给一个方法表，像页面的方法一样被页面调用。导出 `PluginView`、`PluginViewNode`、`PluginViewAction`、`PluginViewListItem`、`PluginViewTarget`、`PluginViewTone`、`PluginViewIcon` 等类型。
- **动作**：视图里的按钮运行命令，命令的 `args` 多了 `params`（按钮的 `args`）和 `view`（所在视图的 id，表单提交时带 `values`）；命令结果多了 `refresh: true`，让 Antumi 重新取这个视图。
- **宿主方法**：`ui.refresh`（说视图变了）、`ui.setBadge` 和 `ui.clearBadge`（任务或会话上的徽标）、`chat.card`（给会话放一张只给用户看的卡片，要 `conversations:send`），用法同其他 `host.call`。
- **页面订阅事件**：页面端 `connect()` 返回的 `host` 多了 `on(事件名, 回调)`、`eventStatus` 和 `onEventStatus`，页面可见时收到插件 manifest 订阅的事件，每 250 毫秒一批。见插件文档的「页面订阅事件」。
- **只处理一部分声明的事件**：`events` 里可以只写部分声明过的事件，其余只有页面要听、不需要后台处理；握手时 SDK 把处理哪些告诉 Antumi，Antumi 不会为只有页面要的事件叫起进程。多出声明之外的处理函数仍然报错。0.10.0 要求两边一一对应。
- **`@` 引用来源**：`mentions` 的键是来源 `id`，`search(query, context)` 返回最多 20 项，`resolve(item, context)` 返回 `{ title, text, url? }`；`context` 多一个 `conversationId`（插件有 `conversations:read` 时才给）。每次调用最多 5 秒。
- **补充上下文**：`promptContext` 的处理函数收到 `{ conversationId, text }`，返回 `{ title?, text }` 或什么都不返回；`text` 最多 4000 字符，调用最多 3 秒。manifest 里的 `contributes.promptContext` 和这个函数必须同时有或同时没有，且要 `conversations:content` 和 `conversations:send` 两个范围。
- **精确对应**：`views`、`mentions` 的键必须和 manifest 声明一一对应，否则 `runPlugin` 启动时抛出错误。

在不认识这些的旧 Antumi 上，对应的位置不显示，调用不会发来；需要它们的插件应把 `engines.antumi` 设为带这些功能的版本。

## 维护与发布 SDK

在 Antumi 主仓库运行：

```sh
pnpm --filter @antumi/plugin-sdk build
pnpm --filter @antumi/plugin-sdk pack --out /absolute/path/antumi-plugin-sdk-0.14.0.tgz
pnpm verify:plugin-sdk
```

构建从 `packages/protocol` 生成所需声明，并把运行时代码打包；发布包不依赖私有 workspace 包。协议定义只在 `packages/protocol` 修改，不编辑生成的 `dist`。

`verify:plugin-sdk` 把 SDK 打成 tgz，在仓库之外安装到模板项目，验证 NodeNext 类型（包含声明文件检查）、测试、构建和实际进程通信；运行需要访问依赖仓库。外置插件 ZIP 可用 `pnpm exec tsx scripts/verify-source-plugin.ts /path/plugin.zip` 验证解压、版本兼容和宿主加载，不访问用户数据或平台账号。

SDK 发布在 npm 的 `@antumi/plugin-sdk`，`@antumi` 这个 scope 属于 npm 上的 `antumi` 组织。发布前执行全仓库检查和独立包验证，再用 `pnpm --filter @antumi/plugin-sdk pack` 打包（它会把 `catalog:` 换成实际版本），用 `npm publish <tgz> --access public` 发布：npm 自己处理两步验证，在没有交互终端的环境里 `pnpm publish` 会在验证这一步失败。同一个版本号只能发布一次，改了内容就升版本。要在发布前试用改动，可以把 tgz 放进插件仓库的 `vendor/`，以 `file:vendor/<文件名>` 依赖它。

SDK API 遵循语义化版本。只重构 SDK 不改变插件协议；更改协议时必须同步宿主支持和 `PLUGIN_PROTOCOL_VERSION`，不得让已经发布的 v1 插件失效。

## Incremental comments (SDK 0.1.3)

A source can opt into comment synchronization with `commentSync: 1` in its manifest source entry and a `comments` implementation. Older sources remain compatible and are never sent this operation.

`fetch` returns optional `commentState: commentState(comments)` alongside the existing Markdown snapshot. Pass stable native IDs, author, creation and edit timestamps, a web URL, Markdown, and `truncated`. The initial snapshot can keep twenty comments, but its checkpoint must include **all** IDs sharing the newest creation timestamp. Never invent an ID from body text or an array offset.

`comments(settings, credential, key, signal, { checkpoint, continuation })` fetches all native pages down to the inclusive creation-time boundary, then returns `commentPage(comments, options)`. Each result contains at most 100 comments, an optional continuation, and a complete checkpoint. Keep fetching native pages until the boundary is covered; do not cap incremental results at twenty. The helper freezes the upper boundary during pagination and includes same-time identities so arrivals between calls are picked up next time. Native timestamps and identities must remain stable.

```ts
import { commentState, commentPage } from '@antumi/plugin-sdk'
// In fetch, use the same native response as the Markdown snapshot:
return { ...issue, markdown, commentState: commentState(nativeComments) }
// In comments, fetch down to options.checkpoint inclusively:
return commentPage(nativeComments, options)
```

Only complete checkpoints may advance after every page succeeds. Callers may repeat operations; keep stable identities so they can deduplicate. New comments are synchronized as external reference data. From SDK 0.8.0 a comment may carry `authorId` (the writer's stable tracker id, the same kind as `viewer` and `assignees`) and `bot`; only a reply with an `authorId` the user trusts can wake an Agent that asked a question on the issue, and no other comment ever does. Comment edits and deletions do not have a complete audit guarantee in this version.

## Pages (SDK 0.2.0)

Plugins may ship pages alongside sources, or pages alone. Declare each page in the manifest:

```json
{
  "id": "example.dashboard",
  "version": "1.0.0",
  "engines": { "antumi": ">=0.21.8 <1.0.0" },
  "contributes": {
    "pages": [{ "id": "dashboard", "label": "Dashboard", "entry": "page/index.html" }]
  },
  "entry": { "runtime": "node", "main": "main.mjs" }
}
```

The HTML entry must live in a subdirectory of the package. Antumi serves that directory recursively, including its JS, CSS and image assets. Page IDs and source IDs must match their registrations exactly. `runPlugin` accepts optional `sources` and `pages`; `runSourcePlugin` remains available with its existing signature.

A page may declare `icon: { path: 'M6 4v12h9' }` for its sidebar entry. The host draws the SVG path on a fixed `0 0 20 20` grid with a 1.6px rounded stroke in the current text color. Paths are limited to 1024 characters of SVG path commands and numbers; markup and image URLs are not accepted. Older hosts and pages without an icon use the generic plugin mark.

```ts
import { runPlugin, SourceError } from '@antumi/plugin-sdk'
import manifest from '../manifest.json' with { type: 'json' }

runPlugin({
  manifest,
  pages: {
    dashboard: {
      async summary(params, { signal }) {
        const response = await fetch('https://example.com/api/summary', { signal })
        if (!response.ok) throw new SourceError('request-failed', 'Could not load the summary')
        return response.json()
      }
    }
  }
})
```

Handlers have type `PluginPageHandler`; the registrations have type `PluginPages`. A handler receives unknown JSON params and `{ signal: AbortSignal }`, and returns a value or promise. Each call starts a fresh backend process: there is no memory between calls. Use the signal for I/O. Both `SourceError` and ordinary `Error` messages from page handlers reach the page; keep credentials out of them.

### Browser sessions (SDK 0.3.0)

Declare `browserSites: [{ id: 'forum', origin: 'https://forum.example', loginPath: '/login' }]` in the manifest. Page handlers receive `context.browser(request)`, available only when the host advertises `browser-sessions` during the handshake. If the site uses a separate HTTPS request origin, list it explicitly in `requestOrigins`. Older hosts reject this capability with an upgrade message.

Requests use `{ action: 'open' | 'status' | 'disconnect', site: 'forum' }`, or `{ action: 'request', site: 'forum', path: '/posts', method: 'GET' | 'POST', headers: {}, body?: string, bodyEncoding?: 'text' | 'base64' }`. Bodies are bounded to 4 MiB; for bytes (an upload's multipart form), send them base64-encoded with `bodyEncoding: 'base64'` and the host decodes them before sending. That needs a host advertising `browser-binary` (SDK 0.4.0); on an older one the SDK rejects the request rather than send the encoded text. Results contain `connected`, optionally `tabId`, and for a request `response: { status, headers, body }`. `connected` means a browser cookie exists, not that the account is authenticated: verify the site's current-user response. Opening is immediate; the user signs in on the actual website and returns to the plugin to check the account.

Sessions persist separately for each Antumi home, plugin and declared site. Requests use Chromium with that session's cookies, never expose `Set-Cookie`, never follow redirects, and allow only relative URLs on the login origin or an explicitly declared request origin. Request headers are restricted. Responses are bounded to 4 MiB; each request times out after 12 seconds by default, while `timeoutMs` permits long polling up to 40 seconds within the 60-second page call. The host never retries writes. Disconnect cancels requests, closes that session's tabs and clears its browser data. Cookies do not belong in page state, handler results, errors or logs.

The browser entry is dependency-free. Bundle it into a classic IIFE script, referenced by an external `<script src="./main.js"></script>` in the page. ES modules and inline scripts are not supported.

```ts
import { connect } from '@antumi/plugin-sdk/page'

async function start() {
  const host = await connect()
  const summary = await host.call<{ count: number }>('summary', { days: 7 })
  console.log(summary.count, host.locale, host.state, host.theme)
  const unsubscribe = host.onTheme((theme) => console.log(theme.scheme))
  host.setState({ days: 7 })
  host.open('https://example.com')
  // host.leave() returns to conversations; unsubscribe() removes the theme listener.
}
void start()
```

`connect(): Promise<PageHost>` waits up to 10 seconds for the host. `PageHost` exposes:

- `call<T = unknown>(method: string, params?: unknown): Promise<T>`: calls this page's backend, rejecting with the host's error message or after 60 seconds.
- Readonly `theme: PageTheme`, `locale: 'zh-CN' | 'en'`, and `state: unknown`: current theme, language and last saved state (`null` initially). `PageTheme` is `{ scheme: 'light' | 'dark'; variables: Record<string, string> }`.
- `setState(value: unknown): void`: replaces the saved JSON state, up to 32 KiB.
- `onTheme(listener: (theme: PageTheme) => void): () => void`: subscribes to changes and returns an unsubscribe function. The bridge applies CSS variables, `color-scheme` and `data-scheme` to the document before notifying listeners.
- `open(url: string): void`: opens an http/https URL in the app's browser.
- `leave(): void`: returns to conversations.

Leaving a page hides it rather than unloading it (SDK 0.4.0): coming back within 10 minutes finds it as it was; past that, or with more than three pages hidden, the oldest is unloaded and reopens from `state`. While hidden, the bridge reports `document.visibilityState === 'hidden'` and fires `visibilitychange`, so pause polling on that event as a web page would in a background tab. New calls made while hidden wait until the page is shown (and fail if held over 50 seconds); `open`, `leave` and forwarded shortcuts are ignored.

The sandbox blocks network requests (`connect-src 'none'`); fetch remote data in the Node handler. Remote images must use HTTPS; local packaged images are supported. Fonts are not accepted. Page files total at most 8 MiB and 256 files. Backend calls last at most 60 seconds, output at most 8 MiB, and accept at most 3 MiB of JSON params (64 KiB before SDK 0.4.0); at most four calls may run at once per plugin. Saved JSON state is limited to 32 KiB. The bridge forwards modifier chords and F1–F12 so app shortcuts work while the frame has focus.

## License

MIT. The SDK is MIT-licensed so plugins built on it may use any license, including a proprietary one; the Antumi application itself is AGPL-3.0-only.
