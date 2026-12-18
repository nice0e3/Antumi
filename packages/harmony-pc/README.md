# Antumi for HarmonyOS PC

鸿蒙 PC 上的 Antumi 是一个纯客户端：HAP 只负责显示界面，宿主、core、daemon 与 Agent 都在应用沙箱之外、以当前用户身份运行。应用通过 `127.0.0.1` 连接宿主，关闭应用不会中断正在运行的 Agent。

宿主必须在应用沙箱外运行：应用沙箱不能执行外部二进制。开机自启在本机受系统限制，应用会通过终端拉起宿主，并在断开后自动重连。

## 前置条件

- HarmonyOS PC 2in1 设备。
- 首次打开应用时授予全盘文件访问权限（宿主读写 `~/.antumi` 依赖它）。
- [harmonybrew](https://harmonybrew.dev/) 中已安装 `node` 与 `git`。

## 构建

在仓库根目录：

```sh
pnpm typecheck && pnpm test
node packages/harmony-pc/scripts/package.mjs
```

`package.mjs` 会构建桌面端渲染层、为 OHOS 打包后端，并把它们与启动脚本一起放进 HAP 的 `rawfile`。

签名由 DevEco Studio 的 Project Structure → Signing Configs 写入本机 `build-profile.json5`；它会带入本机证书与口令，不要提交。未签名的 HAP 不能安装。

再编译 HAP（路径按本机 DevEco/HMOS 安装调整）：

```sh
cd packages/harmony-pc
NODE_HOME=/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/node/bin \
DEVECO_SDK_HOME=/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/sdk \
/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/hvigor/bin/hvigorw assembleHap \
  --mode module -p product=default -p module=entry@default -p buildMode=debug --no-daemon
```

侧载安装：

```sh
hdc install -r entry/build/default/outputs/default/entry-default-signed.hap
hdc shell aa start -a EntryAbility -b app.antumi.pc
```

## 第一次运行

1. 打开应用，授予全盘文件访问权限。
2. 应用把运行时导出到 `~/.antumi/runtime/versions/<版本>`，并写好启动脚本 `~/.antumi/bin/antumi-host`。
3. 没有宿主在运行时，应用会显示设置引导，点“启用并启动”。应用会把一段设置写入 `~/.zshrc`，然后经系统调试通道（hdcd，首次会弹一次授权窗，允许即可）自动打开登录终端（HiShell）；登录 shell 读到这段设置后，如果没有宿主在运行，就在后台静默启动一个。终端会先打印一句提示，说明它承载后台服务、何时可以关闭；弹出的终端窗口随即自动收起；宿主开始应答后，应用自动回到前台并载入看板。

   此后打开应用即可，不需要再运行任何命令；登录终端也会顺带补上没在运行的服务。

4. 如果当时选了“暂不启用”，等待页会显示手动命令 `sh ~/.antumi/bin/antumi-host`，也可以在等待页点“启用自动启动”补上。

## 保持运行

登录自启就是 `~/.zshrc` 里的标记块 `# >>> antumi host autostart >>>` … `# <<< antumi host autostart <<<`：它只在服务没在运行时启动，已经在运行就什么也不做。应用不会删除或改写这段之外的任何内容；再次点“启用”也不会重复写入。

宿主是普通前台进程。自动启动的宿主虽然脱离了终端会话（`setsid`），但仍与 HiShell 同属一个应用 cgroup：关闭 HiShell 会连宿主、core、daemon 一起停掉。本机无法让它脱离该 cgroup。作为弥补，应用检测到宿主断开后会在十几秒内自动重开终端并重连（最多重试 3 次）。

等待界面是一条简洁的缓冲画面：正在启动时只显示进度，不显示任何按钮；只有终端没能拉起或自动重连放弃后，才显示手动命令和「重新启动服务」。冷启动（没有后台服务在运行）同样如此——打开应用即进入缓冲画面，终端拉起并收起后显示「正在进入 Antumi…」，连上后台后自动进入主界面。重连期间界面显示「正在重新连接后台服务…」，界面内容在薄纱后保持原位。

应用拉起的终端会在里面打印一句提示：它承载后台服务，请保持开启（可以最小化）；关闭它 Antumi 将无法正常使用，但下次打开应用时会自动重启。手动打开的备用终端不会打印这句提示（宿主已在运行时，标记块不启动、也不打印）。

## 停止

在宿主所在的终端按 `Ctrl+C`。应用会显示“宿主已断开”，Agent 随宿主一起停止；点“重新启动服务”（或再次打开应用）即可恢复，应用无需重开。

## 升级

1. 覆盖安装新的 HAP，然后打开应用。
2. 应用导出新版本的运行时并切换 `current`；如果宿主还在跑旧版本，界面会提示版本不一致。
3. 点“重新启动服务”（或到终端运行 `sh ~/.antumi/bin/antumi-host`），新版本生效。
4. 旧版本目录会在之后的启动中清理，只保留新版本与上一版本。

正在运行的旧宿主不会被升级打断，它继续使用自己目录下的文件。

## 日志

- `~/.antumi/logs/core.log`
- `~/.antumi/logs/daemon.log`

宿主自身的输出直接打印在它所在的终端。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| `Antumi runtime is not exported yet` | 先打开应用，等运行时导出完成；确认已授予全盘权限。 |
| `Antumi runtime <版本> is incomplete` | 重新打开应用，它会重新导出缺失的运行时。 |
| `Node.js is required. Install it with: brew install node` | 用 harmonybrew 安装 node，或设置 `ANTUMI_NODE` 指向可用的 node。 |
| 应用提示“宿主版本 … 与界面 … 不一致” | 点“重新启动服务”，或在终端运行 `sh ~/.antumi/bin/antumi-host`。 |
| 应用显示“宿主已断开” | 宿主没在运行。应用一般会在十几秒内自动重开终端并重连；若自动重连失败，点页面上的“重新启动服务”，或在终端运行启动命令。残留的 `host.json` 不影响，应用以连接是否成功为准。 |
| 锁屏状态下打开应用 | 锁屏时系统不允许自动拉起终端（`aa start` 被拒）。解锁屏幕后点“重新启动服务”，或等应用的自动重连兜底。 |
| 打开应用后一直停在等待页 | 点“启用自动启动”装上 `~/.zshrc` 设置。若首次连接时没理会 hdcd 的授权弹窗，点“重新启动服务”再走一次。仍没起来时，手动打开一次任意终端，并检查 `~/.zshrc` 里是否还有标记块，查看 `~/.antumi/logs/`。 |

## 安全说明

`~/.antumi/host.json` 以 `0644` 写入：应用与宿主是不同 uid，`0600` 读不到（本机实测应用 uid 与宿主不同，文件实际依赖所在组可读）。文件里的 token 能控制本机 core。在单人使用的 PC 上，这与桌面端“同一用户可读”等价；在多用户机器上则是一处小暴露面。`~/.antumi` 目录按 `0755` 创建；在鸿蒙 PC 上，其他被授予全盘文件访问权限的应用可以读取 `~/.antumi/host.json`，没有全盘权限的普通应用受沙箱限制读不到。应用从不显示 token；宿主启动时终端会打印带 token 的页面地址，请不要把这段输出分享出去。

自动拉起终端走 hdcd 通道，这要求设备处于开发者模式：hdcd 是设备自带、本机无鉴权的 shell 接口，任何本机应用都能连。仓库只经它执行固定的 `aa start` 命令，不传 token、不落盘输出；通道不可用时回退到 `startAbility`（本机未观察到生效），再不行由用户手动打开终端。

## 内置浏览器

Node 宿主在 core 与应用之间运行一个浏览器桥，把浏览器的线路协议原样在两者之间转发。桥在 `127.0.0.1` 上监听一个随机端口，双方各持一个 token 经 URL 接入：core 的 token 写在 `~/.antumi/browser/host.json`，应用的 token 写在 `~/.antumi/host.json` 新增的 `browser: { port, token }` 字段里。

当前支持的方法：`status`、`tabs.list`、`tabs.open`、`tabs.close`、`tabs.closeAll`、`tabs.share`、`navigate`、`viewport`、`snapshot`、`screenshot`、`click`、`type`、`press`、`hover`、`scroll`、`select`、`wait`、`upload`、`console`、`downloads.list`、`downloads.action`、`host.resolve`、`shutdown`。`plugin.session`、`capture`、`capture.cancel`、`devtools` 壳侧没有可承载它们的实现，回 `browser-unsupported`。

两个 token 的暴露面不同。应用的 token 随 `~/.antumi/host.json` 以 `0644` 写入，机器上的其他用户读得到，这与该文件原有的内容（core 的地址和端口）是同一级；core 的 token 写在 `~/.antumi/browser/host.json`，连同 `0700` 的目录一起只有属主能读。

壳侧接入这座桥后即成为桥的另一端：它在渲染层面板的位置上叠一层 ArkWeb 页面层，一个标签页一个 `Web`。每个页面都始终挂载、始终有尺寸：面板显示的那个在上面，其余的铺满同一位置、由一张不透明薄板隔着；面板收起时整层移出屏幕继续加载。渲染层用 `native.browserShow`、`browserBounds`、`browserOccluded` 告诉壳侧显示哪个标签页、面板在哪、是否被遮住，壳侧再按同一份线路协议以 `tabs` 事件把标签页的变更回报给 core。页面拿不到任何回调进 native 的通道：壳侧只给它一个控制器，不为它注册 `javaScriptProxy`。

手动验证：桥的文件只在有应用接入的期间存在，所以要先启动宿主、打开应用并等它进到看板，`~/.antumi/browser/host.json` 才会被写出来。这时用一个 WebSocket 客户端持文件里的 token 接入桥并发一条 `status` 请求，应用里的页面会回一条状态，说明桥在两个方向上都在转发。应用退出后文件随即删除；桥仍留在宿主进程里监听，等应用下次接入。

已知局限：

- `plugin.session`、`capture`、`capture.cancel`、`devtools` 不支持，桥一律回 `browser-unsupported`。
- 页面动作（快照、点击、输入、滚动、截图、控制台、下载）由壳侧向页面注入脚本实现：快照是从无障碍树剪出来的 ref 表，动作按 ref 派发 DOM 事件；保真度与桌面端的 Playwright 不同。
- 后端在远端时（设置里把 core 指到另一台机器的 SSH 后端）浏览器不可用：桥只在 `127.0.0.1` 上监听，握手文件也写在本地，远端的 core 两头都够不着。
- 依赖系统弹窗的登录流程（如 OAuth）可能失败：这类窗口由页面自己拉起，壳侧不给它控制器。
- 渲染层报来的坐标按 vp 直接使用，即假定一个 CSS 像素等于一个 vp，不做设备像素换算。
- `tab.viewport` 只按比例缩放：把标签页按其固定尺寸等比居中放进面板，不做 ArkWeb 没有的设备指标覆盖。
- 本地预览（`file://`）在应用内浏览器打不开：非 http/https 的主框架被交给外部处理，应用内标签页保持空白。
- 站点授权放行后重新发起的是 GET：需要 POST 的表单提交会丢掉请求体。
