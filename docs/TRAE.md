# TRAE CLI

Antumi 通过官方 `traecli acp serve` 接入字节跳动的 TRAE CLI 2.0，复用通用 ACP driver。支持聊天、任务、预约运行、原生会话恢复、图片输入、权限审批、提问和计划审批；模型读取 CLI 实际返回的选项。

## 运行要求

- 安装 TRAE CLI 2.0（命令是 `traecli`）：macOS 和 Linux 上运行官方安装脚本 `sh -c "$(curl -fsSL https://trae.cn/trae-cli/install_v2.sh)"`，Windows 上在 PowerShell 里运行 `irm https://trae.cn/trae-cli/install_v2.ps1 | iex`，也可从 设置 → 外部智能体 一键安装。脚本在 macOS 和 Linux 上把 `traecli` 装进 `~/.local/bin` 并询问是否把它加进 shell 的 PATH，在 Windows 上装进 `%LOCALAPPDATA%\Programs\TraeCLI\bin`。三个平台装出来的都开着自动更新。
- 按 0.217.0 验证，低于这个版本时提示升级；TRAE CLI 1.0 不支持 ACP。
- 在终端运行 `traecli login` 登录。Antumi 不代办登录、不修改它的凭据，只有每日签到会读其中的访问令牌（见下「每日签到」）；环境检查用 `traecli login status` 看是否已登录，未登录时新建会话会提示先在终端登录。
- 默认数据目录是 `~/.trae`，尊重 `TRAE_HOME`。
- 升级：用官方安装脚本装在 `~/.local/share/traecli`（Windows 是 `%LOCALAPPDATA%\TraeCLI`）下的，设置 → 外部智能体 用 `traecli update` 升级，最新版本读安装脚本自己的发布信息（`v2/public/stable/latest.json`）。安装时带了 `--no-auto-update`（Windows 是 `-NoAutoUpdate`），或用离线包安装的，装出来的 `trae-installation.json` 里 `auto_update` 是 `false`，`traecli update` 会回「Updates are disabled for this installation」而拒绝；这种安装重新运行安装脚本（不带那个开关）升级，就会重新开启自动更新。

## 多账号与额度用完自动换号

TRAE CLI 的登录在 `<TRAE_HOME>/cli/auth.json`（`TRAE_HOME` 默认 `~/.trae`），所以 设置 → 账号 里添加的每个 TRAE 账号都用自己的 `TRAE_HOME`：`~/.antumi/agent-accounts/trae/<账号id>`，在终端里用 **个人账号**登录，添加时可以选 **国内版（trae.cn）或国际版（trae.ai）**。

登录运行的是 `traecli --enable personal_user_login login --personal`，而不是 `traecli login`：不带参数的 `traecli login` 打开的是企业版 SSO 登录页（`console.enterprise.trae.cn`），个人账号在那里登不进去。个人登录是 TRAE CLI 里一个没有写进帮助的功能，要用 `--enable personal_user_login` 打开（只对这一次命令生效，不写账号目录里的 `traecli.toml`），`--personal` 也不在 `traecli login --help` 里。官方文档写的是「仅 TRAE 企业版的旗舰版套餐客户可使用 TRAE CLI 2.0」，个人账号能用只是实际行为，TRAE 随时可能收掉，到时这一步会失败。国际版要同时设两个变量：`TRAECLI_LOGIN_URL=https://www.trae.ai`（登录页）和 `TRAECLI_ACCOUNT_API_HOST=https://api-sg-central.trae.ai`（登录页发的授权码要去哪个接口换令牌；这是 trae.ai 登录成功后自己告诉客户端的接口主机，`api.trae.ai` 上没有这个接口，会回 404）。只设前一个，授权码是 trae.ai 发的，却被拿去国内的 `api.trae.com.cn` 换，会得到 `Trae personal token exchange failed with status 400`。换令牌请求的主机是用一个只记录、不转发的本机代理看到的，没有用真实授权码；登录成功后 CLI 之后调模型用的是国际接口，还是靠这两个变量，没有用真实的国际账号验证过。选的站点记在这个账号上，之后「重新登录」沿用它。

授权页用的是浏览器里已登录的 TRAE 账号：如果浏览器里已经登着某个账号，页面会直接用它授权，新添加的账号槽里就是同一个人。授权页的网址里没有可以要求「换个账号」的参数，所以要添加另一个账号，先在浏览器里退出当前账号，或把登录链接复制到无痕窗口里打开。登录完成后，Antumi 会比较各账号登录信息里的用户名，和已有某个账号相同的，这个新添加的账号会被撤销（不会留下重复的账号，否则额度轮换会在同一个账号的两个槽之间来回换），并提示「这和某某是同一个账号，没有添加」。已有账号重新登录自己不算重复。

登录进行中，设置 → 账号里会出现「打开登录链接」和「复制链接」：链接取自 `traecli` 打印的原文，所以终端把它折成几行也是完整的一条；要用另一个账号登录时，把链接复制到无痕窗口里打开。终端里的网址也可以直接点击。

添加账号时如果登录没有完成（关掉终端、取消授权、登录失败），这个新账号会被自动删掉，不会留一个没登录的名字；这一条对所有在终端里登录的智能体都一样。账号目录里只有登录凭据（`cli/auth.json`）是自己的，配置 `traecli.toml`、技能、模型服务商、插件、钩子和会话历史、数据库都链接到本机目录，所以换号后原来的会话能接着用，设置也不用重配。本机账号继续用 `~/.trae`。账号的名称取自它登录信息里的用户名，只读这个字段；令牌只在每日签到时读。账号旁边会写它在国内版还是国际版：添加的账号显示添加时选的站点；本机账号不是在 Antumi 里登录的，没有保存的站点，按它登录信息里的 `region` 显示（`CN` 是国内版，其他都是国际版，没有这个字段就不显示）。这只是显示，本机账号登录和查额度仍保留启动 Antumi 时的环境，也不会把这个站点存下来。

TRAE CLI 的 `app-server` 能读到每个账号的额度：Antumi 为这个账号单独启动一次 `traecli app-server --stdio`（标准输入输出走 JSONL，不是 ACP），依次发 `initialize`（声明 `experimentalApi`）、`initialized` 和 `account/rateLimits/read`，读到回答就结束进程，最多等 15 秒；查询用的是这个账号自己的 `TRAE_HOME`（本机账号仍是 `~/.trae`），所以各账号不会读串。国际版账号带上登录时那两个站点变量；国内版账号先清掉进程继承来的这两个变量，再用 CLI 自己的国内默认值，免得在预置了国际值的环境里被带到国际站。本机账号没有保存的站点，保留启动 Antumi 时的环境。它只读 CLI 打印的额度，不读、不保存、不输出任何令牌。

额度查询结束或超时时，Antumi 会停止它启动的 TRAE CLI。macOS 和 Linux 也会清理查询的进程组。Windows 只持有 CLI 主进程的句柄，CLI 启动的其他进程可能继续运行。

回答里有三样东西，彼此独立：钱包 `credits`（`hasCredits`、`unlimited`、余额字符串 `balance`）、个人订阅 `personalPlan`（`active` 时是剩余百分比 `remainingPercent` 和到期时间 `endsAt`，另有 `unlimited` 和 `noActiveSubscription`）、以及按周期统计的通用窗口 `primary`/`secondary`（`usedPercent`、`windowDurationMins`、`resetsAt`）。`rateLimitsByLimitId` 里镜像了同一条时只算一次。Antumi 在 设置 → 账号 里照原样显示：余额字符串缺失时，有余额的显示「服务未提供余额」，没有额度的显示「无可用额度」，都不填 0；`unlimited` 显示「无限」；订阅只显示服务算得出的剩余百分比，算不出时只说有效，不制造重置时间；通用窗口按自己的周期长度（`windowDurationMins`）、百分比和重置时间显示，服务没给周期长度的不猜它是哪一个窗口。余额只接受十进制字符串并保留原精度（末尾的 0 也不丢），像 `12%` 这样的百分比不会被当成余额。超出 0–100 的百分比、早于 1970 或超出日期范围的时间这类坏字段会被丢掉，但同一回答里其他合法字段照常显示。钱包余额不会被换算成百分比，也不据此安排换号。支持范围在 0.219.0 public 上实测；更低版本能否回答没有可证的下限，所以 Antumi 在运行时探测这个方法，旧版或没有这个方法的 CLI 只显示「没有读数」，不报错；未登录显示为未登录；查询失败或超时保留上一次读数，并在 设置 → 账号 标注。

换号仍以「这个账号被拦下了」为准：一轮因为 `You have exceeded your usage quota for this period`、`model quota exceeded` 这类额度用完的提示而失败，就记作额度用完（识别的是 0.218.0 自己的原文，限流的「Too many requests」和要管理员开通的「Pay-as-you-go billing is not enabled」不算）。设置 → 账号 里「额度用完自动换号」开着时，Antumi 把 TRAE 切到另一个已登录的账号，并让这个会话接着跑；没有别的已登录账号，或手动指定了账号的会话，就停在这个账号上等重置。读到的通用窗口会参与挑账号：有读数且没到上限的账号优先；没有窗口读数时仍按最久没被拦下过的顺序轮流，三个以上账号也会挨个用过来，不会只在前两个之间来回。这个先后记在内存里，重启后从头算。只有按周期统计的窗口读数参与自动例程挑选智能体；只有钱包余额的读数会显示，但不会让自动例程因此选中 TRAE，显式指定 TRAE 的例程照常运行。

## 每日签到（国内版）

TRAE 国内版每天可以签到领积分。设置 → 账号 的 TRAE 一栏有「启用 TRAE 签到」开关，**默认关闭**。关着时 Antumi 不为签到读任何账号的登录信息，也不调签到接口，账号下面不显示签到。打开后，登录在国内版的 TRAE 账号（本机账号按它登录信息里的 `region` 判断）会显示「今日签到」：查询当天是否已签，未签时可以点「签到」；还有一个「每天自动签到」开关，同样**默认关闭**。关掉「启用 TRAE 签到」会把所有账号的「每天自动签到」一起关掉，再打开时要逐个重新打开。

「每天自动签到」打开后，core 马上检查一次，启动 30 秒后也检查一次，之后按到期时间排下一次：签过的等到上海时间次日零点后 0–15 分钟，失败的等到重试时间，活动还没开始的 10 分钟后再看，没登录或登录过期的 1 小时后再读一次登录信息。没有账号开签到时不设定时器。电脑睡眠时定时器不走，所以每次最多等 1 小时，醒来比对时钟。签到活动在进行且当天还没签，就签一次。一天按上海时间算，签到记录按登录的用户区分。

- **授权跟着登录的用户走。** 打开「每天自动签到」时，core 把开关和这个账号当时登录的 TRAE 用户 ID（`auth.json` 的 `user_id`）一起存进 `agent-accounts.json`，不发给桌面端。之后这个账号登录成别的用户（A 换成 B），开关显示为关，不会替 B 签到，要 B 自己再打开。自动签到每轮查完状态、真正签到前会再读一次登录信息，确认还是同一个用户、同一个令牌，开关和「启用 TRAE 签到」都还开着，否则这一轮不签。
- **手动和自动共用一份状态。** 账号页查到的、手动签到的、后台自动签到查到和签到的结果都存在 core 的同一份缓存里（按令牌和上海时间的日期），每次更新都通知已打开的账号页，页面上这个账号的「今日签到」随之更新，签到按钮会消失，不用重新打开页面。国际版（trae.ai）没有签到：`api.trae.cn` 对国际版登录回 4014，国际站的接口不存在（404），所以国际版账号不显示这两行，也不能打开开关。

签到用的是 TRAE IDE 自己调的私有接口，不是 TRAE 开放给第三方的接口，用程序代签可能违反它的条款，开关由用户自己决定：

- `POST https://api.trae.cn/trae/api/v2/ug/checkin_credits/status` 查询，`.../claim` 签到，请求体都是 `{}`，带 `Authorization: Cloud-IDE-JWT <令牌>` 和 `X-User-Region: CN`。
- 令牌是这个账号自己的 TRAE CLI 登录里的 `access_token`（`<TRAE_HOME>/cli/auth.json`）。Antumi 每次用时现读，只读不写，也不替它续期：续期会轮换刷新令牌，把 CLI 登出；CLI 运行时会自己续。令牌过期或缺失时服务回 HTTP 200、错误码 1001，Antumi 当作登录过期，提示重新登录这个账号，不当成「活动未开始」。
- **签到要设备号。** 服务端按请求头 `x-device-id` 校验签到来自哪台设备：只认 TRAE IDE 自己的遥测注册过的数字设备号。TRAE CLI 登录里的设备号（`personal_device.device_id`，UUID）和编出来的号都会被拒，回 9074「当前参与用户太多，请稍后再试」，状态不变。所以 Antumi 只从这台电脑上 TRAE 国内版 IDE 的设置文件里读它（macOS `~/Library/Application Support/Trae CN/User/globalStorage/storage.json`，Windows 在 `%APPDATA%\Trae CN\` 下，Linux 在 `~/.config/Trae CN/` 下，`TRAE SOLO CN` 同理）：只取 `iCubeAuthInfo://icube-dc:<数字>` 这个键名里的数字，不读键值，也不写这个文件。IDE 第一次打开时就注册设备号，不用在 IDE 里登录，之后也不用开着它。没装 IDE 时只显示状态，写明「要先在这台电脑上安装并打开一次 TRAE 国内版 IDE 才能签到」，不发签到请求，自动签到也跳过。
- 一台设备一天只能给一个账号签到：同一台电脑上第二个账号签到会被拒（9004 或 9095）。Antumi 再查一次状态区分两种情况：查到这个账号已签，显示「今天已经签到过了」；查到未签，显示「这台电脑今天已经给别的账号签过到了」，当天不再试。复查没有明确结果（超时、HTTP 错误、回答里没有签到状态）时不下结论，按普通失败处理，自动签到过一会儿再试；复查时登录过期的，照常提示重新登录。
- 9074 时自动签到等一小时再试，不当场重发：公开的签到脚本说当场连发会让拒绝持续更久。
- 签到接口对当天已经签过的账号也回成功（code 0），所以 Antumi 签到后再查一次状态，变成已签才算签到成功；还是没签就当签到失败，稍后再试。签到成功后会刷新这个账号的余额。回答里有 `data.points` 就显示得了多少积分，没有就只说签到成功（实测的成功回答里没有）。服务不给连续天数，所以不显示。

## 权限与边界

| Antumi 名称（TRAE 原名） | ACP 模式 | 行为 |
| --- | --- | --- |
| 工作区编辑（Workspace Edit） | `default` | 在项目里自由修改，越出工作区的写入先询问 |
| 规划（Plan） | `plan` | 只读代码、给出计划，批准后执行 |
| 自动审查（Auto） | `auto` | 权限同工作区编辑，需要确认的操作交给 TRAE 的 AI 审查；无人值守运行用它 |
| 完全访问（Full Access） | `bypass_permissions` | 不受沙箱和审批限制，仅在 Antumi 允许全部放行时可选 |

命令是 `traecli acp serve`，权限通过会话配置设置。TRAE 第一次进入一个项目时会问是否信任这个目录，这个提问只在它的终端界面里出现，ACP 里看不到；没被信任的项目里它把所有命令都放进只读沙箱，连工作区编辑也写不了文件。所以 Antumi 启动时在命令行上把会话的工作目录标成受信任（`-c projects={"<真实路径>"={trust_level="trusted"}}`），只对这个进程生效：不写进用户的 `~/.trae/traecli.toml`，也不像设 `sandbox_mode` 那样让 TRAE 自己把目录记成受信任。额外项目通过 `additionalDirectories` 传入，不需要另外信任。项目外的写入照样被沙箱拦下，模型申请越界时再按会话模式询问。

以智能体身份运行的会话（智能体的直接会话、委派、团队的成员和队长）启动时再加 `-c features.memories=false -c memories.generate_memories=false -c memories.use_memories=false`，不读也不写 TRAE 自己在 `~/.trae` 里攒下的记忆，规则同 Claude Code 和 Codex（见 ARCHITECTURE.md「不带外部智能体自带的记忆」）；普通会话照旧。

命令审批提供 TRAE 自己的三个选项：允许一次、允许并以后不再询问同样开头的命令、拒绝并告诉它换个做法。提问是 ACP 的表单（`elicitation/create`）：每个字段一道题，选项取自字段的 `oneOf`；它附带的「Other」自由输入字段 Antumi 不显示。计划审批是 Plan 轮次结束时的权限请求（`kind: switch_mode`，正文在 `rawInput.proposed_plan`）；Plan 里只回答了问题、没写出计划时，它改发一个只带 `target_mode` 的「Start implementing」请求，Antumi 同样当作计划审批显示，否则这一轮会一直等着没人回答。批准后 TRAE 回到工作区编辑（Workspace Edit）并自动发「Implement the plan.」继续执行；Antumi 在批准的同时把模式切到工作区编辑，计划卡只提供这一执行模式。仅规划阶段可以保存或退回计划，不能批准执行。

TRAE 的规划（Plan）只是提示模型不要改动，本身不拦写操作，所以它没有只读工作模式：团队设置和启动会提前检查队长、只读成员是否支持只读模式，TRAE 可担任开发测试成员；群聊成员默认以完全访问运行（加成员时可改），靠讨论规则保持只读。参考项目的明确文件修改请求也由 Antumi 拒绝，命令的副作用由 TRAE 自己的沙箱和权限规则控制。

会话绑定原工作目录，恢复使用 `session/load`，历史重放不会重复进入聊天。它在 ACP 里声明了 `session/fork`，没有验证过，分叉通过交接创建新会话。额外项目通过 ACP `additionalDirectories` 传入。

Antumi 的 MCP 和用户选择的 MCP 随会话传入，不改写 TRAE 配置。它自己的 MCP 服务器写在 `~/.trae/traecli.toml` 的 `[mcp_servers.*]` 里，设置 → MCP 暂不导入。暂不注入 Antumi 技能库、不使用 Antumi 托管的模型服务商，也不支持外部历史导入；额度查询见下「多账号」；TRAE 自己配置的技能、插件和模型照常生效。它返回每轮 token 用量和上下文占用。会话标题、翻译回复、分支名和提交说明这类小活用 `traecli exec` 一次性完成：只读沙箱、不留会话、关掉它自带的记忆，默认用它最快的 Doubao Seed Turbo（没有时用 Flash 模型），可在设置的「轻量任务用的模型」里改。

## 参考与验证

- [TRAE CLI 2.0 文档](https://docs.trae.cn/cli_about-trae-code-cli-2)，其中的 [Agent Client Protocol](https://docs.trae.cn/cli_agent-client-protocol) 和 [权限与沙箱](https://docs.trae.cn/cli_permission-and-sandbox)

额度的字段按 `traecli app-server generate-json-schema --out <临时目录> --experimental` 生成的 `v2/GetAccountRateLimitsResponse.json` 核对。

签到在 2026-12-12 用真实的国内版账号在 macOS 上试过。用 CLI 自己的登录令牌查询状态没问题，带不带 `x-device-id` 都一样。签到时用 CLI 登录里的设备号（UUID）回 9074，状态不变，补上 IDE 的 `User-Agent` 和版本头也一样。装上 TRAE 国内版 IDE 3.4.33 并打开一次后（没有在 IDE 里登录），它的 `storage.json` 里有了 16 位数字设备号；用它经 Antumi 的代码签到，回 code 0，状态从未签变成已签。对已签过的这一天再签一次也回 code 0、没有 `data`，状态不变。错误码 9004 和 9095 的含义来自公开的签到脚本，由去敏夹具覆盖。在 Windows 上用已登录的本机默认账号实测了 0.219.0 public，设置和状态栏显示了余额，查询返回时启动的 CLI 主进程已退出。活跃订阅和通用窗口由去敏夹具覆盖。

Windows 超时验证使用了合成进程。主进程在查询返回前已退出，派生进程在返回时仍存活，随后自行退出。macOS 和 Linux 的额度查询及进程组清理缺少真实 CLI 实测。

`packages/core/src/agents/trae/fixtures/` 保存官方 0.217.0 CLI（macOS arm64，用安装脚本的 `offline-download` 下载并核对 SHA-256）经 Antumi 的 ACP driver 对本地模拟模型的通信记录：在独立的 `TRAE_HOME` 里用 `traecli.toml` 的 `[model_providers.*]` 把模型指到本地 OpenAI 兼容服务（Responses），不需要 TRAE 账号或网络。测试覆盖模式、命令审批的允许和拒绝、表单提问、计划审批后的模式同步、会话恢复与重放、未登录提示、CLI 检测和版本要求，以及关闭自带记忆时的启动参数。录制方式见 `trae-recordings.md`。
