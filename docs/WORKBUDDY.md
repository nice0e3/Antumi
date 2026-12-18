# WorkBuddy

Antumi 把腾讯的 WorkBuddy 当作一个独立的智能体接入：底层是官方发布在 npm 上的 CodeBuddy Code 命令行（`codebuddy --acp`），复用 CodeBuddy 的 ACP 对话、权限模式、计划审批、子 Agent、插话和消息编辑，所以聊天、任务、预约运行、权限审批的行为和 [CodeBuddy](CODEBUDDY.md) 一致。它和 CodeBuddy 的区别在账号、站点和积分：WorkBuddy 有自己的账号，分国内版（workbuddy.cn）和国际版（workbuddy.ai），每个模型旁边显示它的积分倍率。

## 先看风险

登录、续期、余额、签到、画图和拍视频都是**以 WorkBuddy 官方客户端的身份**发请求的：请求头带官方应用名和版本号（`X-Product`、`X-IDE-Type`、`X-IDE-Name`、`X-IDE-Version`、`User-Agent`、`X-Requested-With`、`X-Domain`，企业账号还有 `X-Enterprise-Id`、`X-Tenant-Id`），登录页地址也带官方版本号；对话则通过 `CODEBUDDY_CUSTOM_HEADERS` 带上同样的客户端标识。这些不是 WorkBuddy 向第三方开放的接口，可能违反它的服务条款，账号有被限制或封禁的风险，是否使用由使用者自己判断。版本号写在代码里（应用 5.9.3），官方升级后不会自动跟上。

每日签到另有一层风险：WorkBuddy 国际站的「每日活动奖励」条款写明，用脚本、插件、API 调用等方式产生活动或领取奖励，可能被取消资格、追回奖励；国内版的对应条款没有查到。所以自动签到只对国内版提供，**默认关闭**，由使用者自己打开。

## 为什么不直接运行 WorkBuddy 桌面应用自带的命令行

WorkBuddy 桌面应用的安装包里带着一份 CodeBuddy 命令行（`@genie/agent-cli` 2.176.0），但那是一个精简版（`codebuddy-lite-wb.mjs`）：它只给桌面应用自己启动，登录信息由桌面应用通过本机套接字交给它，登录数据还加密存放。单独启动它，`--acp` 不回应任何请求就直接退出。所以 Antumi 运行的是公开的 npm 包，不驱动 WorkBuddy 桌面应用，**也不读取或绕过它的加密登录**。

## 运行要求

- 安装官方 npm 包 `@tencent-ai/codebuddy-code`（需要 Node.js 18 以上），macOS、Linux 和 Windows 上都是同一条命令 `npm install -g @tencent-ai/codebuddy-code`，可从 设置 → 外部智能体 一键安装（Windows 用 PowerShell，其余用 bash）。和 CodeBuddy 是同一个命令行，装了一个，两个智能体都能用。按 2.176.0 验证（WorkBuddy 5.11.3 自带的版本）。
- 在 设置 → 账号 里添加账号：选 **国内版（workbuddy.cn）** 或 **国际版（workbuddy.ai）**，然后在浏览器里登录 WorkBuddy 账号（见下面「在浏览器里登录」）。不需要 API Key，对话用的是这个账号自己的积分、倍率和额度。
- WorkBuddy 没有「本机账号」：Antumi 不读取桌面应用的登录。还没有添加账号时，WorkBuddy 显示为未登录，对话也不会启动（不会落到这台电脑上 CodeBuddy 的登录上）；第一个能用的账号自动成为当前账号。
- API Key 仍然可以用：在账号菜单里「更换 API Key」。它走的是 CodeBuddy 的 Key 通道，不走 WorkBuddy 账号的额度。
- 站点用环境变量 `CODEBUDDY_INTERNET_ENVIRONMENT` 选：国内版 `internal`，国际版 `public`。

## 在浏览器里登录，令牌自动续期

设置 → 账号 里添加 WorkBuddy 账号，或在账号上点「在浏览器里登录」。做法照 WorkBuddy 自己的插件接口（设备码）：

1. Antumi 向 WorkBuddy 要一个登录状态（`POST /v2/plugin/auth/state`），拿到登录页地址，界面上给出「打开登录页」和「复制登录链接」。
2. 用户在浏览器里登录（国内版 copilot.tencent.com，国际版 workbuddy.ai），Antumi 同时每秒问一次令牌（`GET /v2/plugin/auth/token`）和账号（`/v2/plugin/login/account`），最多等 5 分钟。
3. 拿到的访问令牌、刷新令牌、过期时间、用户 ID、域和企业 ID 一起存进这个账号的凭据（和 API Key 一样不进账号文件、不回传给界面），删除账号时一起删。
4. 续期（`POST /v2/plugin/auth/token/refresh`）：令牌用到剩 10 天、或签发满一天就换一次，启动对话前、读余额前和每 30 分钟的后台检查都会做；每个刷新令牌只用一次，换到的新令牌马上存下，同时有几处要用时只发一次请求。续期失败就继续用手上的令牌，原因显示在账号上。WorkBuddy 拒绝刷新令牌、访问令牌也已过期时，账号变成未登录并提示重新登录，自动换号也不再选它。

**对话也走这个登录。** 账号启动命令行时，Antumi 把访问令牌作为 `CODEBUDDY_AUTH_TOKEN` 交给它，不给 Key，并通过 `CODEBUDDY_CUSTOM_HEADERS` 带上 `X-IDE-Type: WorkBuddy`、`X-IDE-Name`、`X-IDE-Version`、`X-Domain`、`X-User-Id`（和企业账号的 `X-Enterprise-Id`、`X-Tenant-Id`），这样请求按这个 WorkBuddy 账号计费。

**手填令牌（后备）。** 账号菜单里还有「填写令牌以显示余额」：填登录 WorkBuddy 后的登录令牌和用户 ID，只用来读余额和签到，不用来对话、画图或拍视频，也不会自动续期，过期后要重新填。用哪一种，账号上会写明。

## 模型倍率

命令行在 `session/new` 的每个模型里带着它的积分倍率（`_meta.credits`，如 `x0.29 credits`）和最大上下文（`_meta.maxInputTokens`）。Antumi 把它们读成模型的费用倍率和上下文窗口，在模型选择里显示成「1M · x0.29」。倍率是命令行自己给的原话，不是 Antumi 算的；`x0.00` 表示不扣积分的模型。

每个模型的思考强度也在它的 `_meta.effortOptions` 里，Antumi 用它在模型选择、团队成员和智能体里列出没切换过的模型的强度。切换到这个模型后，列表换成命令行当时给的选项，通常多一个默认的「On」（`enabled`），所以切换前后可能不完全一样。

## 余额、自动换号和每日签到

余额和签到走 WorkBuddy 登录后的私有接口（`/billing/meter/get-user-resource-summary` 读余额，`/v2/billing/meter/daily-checkin` 签到；国内版发到 copilot.tencent.com，国际版发到 workbuddy.ai），只有浏览器登录或手填了令牌的账号才有，只有 API Key 的账号读不到余额。

- **余额。** 设置 → 账号会显示这个账号全部积分的余额，包括 0：套餐自己的积分，加上套餐奖励、加购的积分包和平台奖励这些额外积分。余额汇总没把每种额外积分都算上时，Antumi 再读付费和免费两个积分包列表（`get-user-resource-paid-packages`、`get-user-resource-free-packages`，按 WorkBuddy 应用 5.11.3 的积分包代号分国内版和国际版），把汇总里没有的额外积分加上。汇总没有 `ResourceId`，每个积分包代号一行、合计它名下所有包，所以按代号和积分分组（`CreditGroups` 的 `Kind`：套餐赠送、购买、平台奖励）去重：汇总里带了数的代号不再从列表加；分组总量超出它名下各代号行的合计时，这个分组下的代号也都不再加，正好等于时只排除那几行的代号。过了到期时间的不算；按切片发放的（`CapacityType` 4）只算当天那片，没有切片就不算；每个包的剩余不超过它的总量。两个列表有一个读不到（包括回答里没有 `Accounts`，空列表是 `"Accounts": []`；以及读满 10 页 2000 个仍没读完），就只用汇总里的数。
- **已用百分比。** 积分总量大于 0 时还会显示「本月已用 N%」，按全部积分算，只给剩余量、不给总量的积分包也算在内，所以套餐积分用完但还有额外积分时不会到 100%。还剩积分时最多显示 99.9%，不会因四舍五入算成用完。额度换号和例程挑选会参考这个百分比；只给剩余量的积分包剩余为 0 时算作用完。回答里认不出积分包时，失败信息会列出字段名（不含值）。接口不给重置时间。
- **自动换号。** 设置 → 账号 里「额度用完自动换号」开着时，普通会话因积分用完而失败，Antumi 会换到另一个已登录的账号续跑。读到余额用到 100% 的账号也会被跳过。手动指定了账号的会话停在这个账号上等待。团队成员的工作在任务的团队面板里重试。积分用完只认 WorkBuddy 自己的说法：`Credits exhausted`、`额度已用尽`，或者它的错误码 14018（按完整值认，`14018abc` 不算）。命令行把服务的错误码放在报错的 `data.code` 里，Antumi 把它接在报错后面，显示成「（错误码 14018）」。下面这些不算积分用完：
  - 只有 `Quota exceeded:` 这个标题：命令行（2.176、2.189）在别的失败前面也会加它。
  - `insufficient_quota`、`额度不足` 这类：可能是模型上游自己的额度，不是这个账号的积分。
- **使用频率限制。** WorkBuddy 可能用 `Quota exceeded: 429` 作为限流报错的标题。正文明确说明频率受限时，Antumi 会保留原文，显示服务返回的重置时间（如果有），积分自动换号不受这类报错触发。单独的 `too many requests`、模型过载和 `capacity exceeded` 仍按普通失败展示。
- **免费模型。** 积分倍率 `x0.00` 的模型不单独放行。据 Magpie 的 WorkBuddy 插件记录，账号积分全部用完时 WorkBuddy 也会拒绝它们，回错误码 14018；只是套餐积分用完、还有额外积分时它照常服务，这种情况现在不会算作用完。
- **每日签到。** 只对国内版的账号，默认关闭。打开或填新令牌后马上看一次，之后按到期时间排下一次（规则同 TRAE，见 docs/TRAE.md）：当天的签到活动在进行且还没签，就签一次；一天只签一次，天数按上海时间算。令牌过期会提示一次，之后不再重试，直到重新登录或填新的令牌。
- **签到状态。** 设置 → 账号会查询国内版账号当天的签到状态，日期按上海时间算。点击「签到」直接领取，成功后会刷新余额。查询失败和签到失败分别提示，有 HTTP 状态码或服务错误码时会一并显示。

## 图片生成

WorkBuddy 的对话里，智能体多了一个工具 `workbuddy_image`：不带参数先列出这个账号的图片模型，再用 `model` 和 `prompt` 画（可选 `size`、`count` 最多 4、GPT Image 的 `quality`）。做法照 WorkBuddy 命令行自己的调用：向账号的配置（`GET /v3/config`）要标了 `text-to-image` 的模型，再 `POST /v2/images/generations`；成品存成附件，在对话里显示。

- **只给 WorkBuddy 自己的对话。** 别的智能体的对话没有这个工具，不会花 WorkBuddy 积分；只读对话也没有。
- **花的是这个对话所在账号的积分。** 用的是它自己的浏览器登录；只填了令牌或只有 API Key 的账号不能画图。
- 画之前先看这个账号的配置里有没有这个模型，没有就直接拒绝，不发请求，也就不扣分；提示词最长 4000 字，一次最多 4 张，图片地址只接受 https、不跟跳转，单张最大 10 MB。

## 视频生成

WorkBuddy 的对话里还有 `workbuddy_video`：不带参数先列出这个账号的视频模型和每个模型接受的长度、分辨率、画面比例、有没有声音；用 `model` 和 `prompt` 开始拍，**立刻得到一个 task，不等视频拍完**；智能体过一会儿用 `task` 来问进度，拍好后视频下载到这个对话自己的文件夹（`workbuddy-video-<编号>.mp4`），工具给出路径，用系统播放器打开。做法照 WorkBuddy 命令行的调用：`POST /v2/videos/generations` 开始，`POST /v2/videos/tasks` 问进度。

- **规则和图片一样：** 只给 WorkBuddy 自己的对话，只读对话没有；用的是这个对话所在账号的浏览器登录，每条视频会花这个账号几十到一百积分。
- **拍之前先对照模型自己的规格**（配置里的 `videoGeneration`）：时长、分辨率、比例、提示词长度、有没有首帧和尾帧、声音能不能关，不符合就直接拒绝，不发请求，也就不扣分。首帧和尾帧只收 `data:image` 的 base64，不收图片地址；给了首帧就不能再指定画面比例。
- **下载的限制：** 视频地址必须是 https，不跟着跳转，最大 500 MB，边下载边写进临时文件、完成后再改名，不整个读进内存，失败不留半个文件。已经下载过的任务再问，直接给路径，不会再下一次。
- **Antumi 里还不能直接播放视频**，聊天和附件只认图片和网页。

## 插件（技能、专家的工具链）

WorkBuddy 的专家是「人设 + 方法论 + 工具链」，技能是工具能力，在命令行里都以**插件**的形式存在。WorkBuddy 桌面应用自带两个插件市场（它的 `product.json` 里的 `builtInMarketplaces`），都是公开下载、不用登录：团队市场 `cb_teams_marketplace`（29 个，如 document-skills、ppt-implement、data、finance、sheetagent）和官方市场 `codebuddy-plugins-official`（209 个可装）。

- **在哪装：** 设置 → 账号，WorkBuddy 账号下面有「WorkBuddy 插件」。点「浏览插件市场」才下载两个市场（团队市场约 4 MB，官方市场约 16 MB），之后可以搜索、只看已安装、一个个安装或卸载；安装前会确认，写明作者。
- **装在哪：** `~/.antumi/workbuddy-plugins/`，用 CodeBuddy 命令行自己的 `plugin marketplace add` / `plugin install` / `plugin uninstall`，配置目录指向这里。所有 WorkBuddy 账号共用这一份，不和 CodeBuddy 的插件混。
- **怎么生效：** 每次 WorkBuddy 对话启动时，把已安装插件的目录用 `--plugin-dir` 交给命令行，新开的对话才会用上。锁定的对话不加载任何插件。只加载在这个目录里、确实存在的插件目录，经链接指到外面的会被忽略。
- **命令行的退出码不可信：** 它安装或卸载失败时也返回 0，所以 Antumi 是读它留下的文件来判断成没成功，失败时把它的原话显示出来。
- **Antumi 自己的技能库**（设置里的技能）现在也会交给 WorkBuddy 和 CodeBuddy 的对话，同样用 `--plugin-dir`。
- **插件是第三方代码**，WorkBuddy 的对话会运行它，只装信任的作者的。
- **拿不到的：** 专家库里那些在 WorkBuddy 服务端的专家（专家中心的「召唤」）和需要在 WorkBuddy 里授权的连接器（如腾讯文档、TAPD）。插件市场里的专家工具链能装，专家本身的人设要在 Antumi 里用智能体角色另配。

## 导入 WorkBuddy 桌面应用的会话

WorkBuddy 桌面应用自带的命令行就是 CodeBuddy 的，会话的存法一样：每个会话是一个 `.jsonl` 文件，放在它的数据目录的 `projects/` 下。国内版的数据目录是 `~/.workbuddy`（`WORKBUDDY_CONFIG_DIR` 可以改），国际版 WorkBuddy AI 是 `~/.workbuddy-ai`。

- **在哪导入：** 和其他智能体一样，从「导入会话」里选。WorkBuddy 下面会列出两个版本最近 30 天的会话。桌面应用在每条消息前加的上下文块、Antumi 自己加在第一条消息前的开场说明，导入时都去掉，只留用户的原话。
- **接着原会话继续聊：** WorkBuddy 账号的会话目录就是桌面应用的：国内版账号用 `~/.workbuddy/projects`，国际版账号用 `~/.workbuddy-ai/projects`。所以导入的会话在 Antumi 里接着聊，用的是同一个会话文件；Antumi 里新开的 WorkBuddy 对话，也会出现在桌面应用里。**桌面应用正开着同一个会话时不要在 Antumi 里接着聊**，两边同时写同一个文件会乱。
- **接在哪个账号上：** 国内版的会话接在国内版的已登录账号上（当前账号是国内版就用它，否则用第一个），国际版的会话同理；这个版本没有已登录账号时，用这个对话默认的账号。
- **其余照旧：** 只有 `projects/` 用桌面应用的，技能、命令、MCP 等仍和 CodeBuddy 共用，插件来自 WorkBuddy 自己的插件目录。

## 验证到哪一步

在真实账号上试过的（国内版）：浏览器登录、余额显示、模型列表和倍率（如 Hy4 x0.29、Hy4 flash x0.00、DeepSeek-V4.1-Flash x0.11）、对话、装插件后技能在对话里生效、导入桌面应用的会话并接着聊。插件市场用真实命令行跑过：列出 238 个插件（团队 29、官方 209），安装、卸载 document-skills。

**还没有在真实账号上试过的：**

- 每日签到：接口的回答格式（`today_checked_in`、`streak_days`，结果码 1001 已领、1002 不在范围、1003 已结束）是按 WorkBuddy 桌面应用和 Magpie 的 WorkBuddy 插件的代码写的。
- 国际版：登录、余额、对话、导入都没试过。
- 积分用完自动换号：没有真的把账号用到积分用完；实际报错的措辞如果不同，就不会触发换号，遇到时请把报错原文提到 issue 里。
- 图片和视频生成：请求和模型列表照命令行和 Magpie 的写法，自动测试用的是本地模拟服务。

读不出来或对不上的地方，Antumi 会把 WorkBuddy 的原话显示出来，不会存一个半截的登录，也不会把读不出的余额当成零。

## 参考

- [WorkBuddy 文档](https://www.workbuddy.cn/docs/workbuddy/Overview)、[订阅与积分规则](https://www.workbuddy.ai/docs/workbuddy/Subscription)
- [CodeBuddy Code CLI 文档](https://www.codebuddy.ai/docs/cli)

`packages/core/src/agents/workbuddy/fixtures/` 保存官方 2.176.0 命令行对 `initialize` 和 `session/new` 的回答（国内版，用编造的 Key，不需要账号或网络到模型）：五个权限模式，以及每个模型的积分倍率和上下文窗口。录制方式见 `workbuddy-recordings.md`。
