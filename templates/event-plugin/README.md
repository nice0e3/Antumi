# Antumi 事件插件模板：评审提醒

一个能用的小插件：任务进入「评审」时，向你填写的 webhook 发一条消息；可选「任务完成时也通知」。它示范了 Antumi 插件的几个部分：

- **设置**：`manifest.json` 的 `contributes.settings` 声明一个 `secret`（webhook 地址，只保存、不回显）和一个开关；值随每次调用交给后台（`context.secrets`、`context.settings`）。
- **事件**：`task.statusChanged`。事件只带任务 ID，任务标题用 `context.host.call('tasks.get', …)` 去取，所以访问清单里要有 `tasks:read`，并写明理由。
- **命令**：「发送测试消息」出现在搜索面板；「通知这个任务」出现在搜索面板和任务的菜单里，从任务菜单运行时 `args.target` 就是那个任务。
- **错误**：缺少设置、webhook 拒绝等预期问题抛 SDK 的 `PluginError`，消息原样显示给用户，所以消息里不能出现 webhook 地址。

访问清单是如实的：只向 Antumi 要 `tasks:read`；不联网到固定站点，但会访问用户填的地址，所以写 `networkFromSettings: true`。

## 使用

```sh
git clone https://github.com/flyhero/antumi.git
# 复制模板，SDK 从 npm 安装（@antumi/plugin-sdk）
cp -R antumi/templates/event-plugin my-plugin && cd my-plugin
npm install
npm run check
```

首次安装生成的 package-lock.json 一起提交，CI 用 `npm ci`。

`npm run check` 依次做类型检查、测试（用假的宿主和假的 `fetch`，不联网）和打包，得到 `dist/plugin/` 和带版本号的 ZIP。SDK 包的更多说明见 [插件开发指南](https://github.com/flyhero/antumi/blob/main/docs/PLUGINS.md)。在「设置 → 插件 → 从其他位置安装」选 `dist/plugin/` 或 ZIP 安装，到插件的设置里填 webhook 地址，再在搜索面板运行「发送测试消息」。

webhook 地址要用 https；只有本机（`127.0.0.1`、`::1`、`localhost`）可以用 http，方便本地试。

## 本地试一下

不想先找一个真的 webhook，就在本机起一个监听。存成 `listen.mjs`，用 `node listen.mjs` 运行：

```js
import { createServer } from 'node:http'

createServer((request, response) => {
  let body = ''
  request.on('data', (chunk) => { body += chunk })
  request.on('end', () => { console.log(body); response.end('ok') })
}).listen(8787, '127.0.0.1', () => console.log('listening on http://127.0.0.1:8787'))
```

安装插件后，把 `http://127.0.0.1:8787/hook` 填进插件设置的「Webhook 地址」，在搜索面板运行「发送测试消息」。监听的终端里应出现 `{"text":"Antumi 的测试消息：webhook 可用"}`（界面是英文时为英文），Antumi 里提示「测试消息已发送」。把任务移到「评审」，会再收到一条「任务…等待评审」。

## 改成你自己的

- 消息格式是 `{"text": "…"}`，Slack 的 incoming webhook 直接可用；其他平台改 `src/notify.ts` 里的请求体。
- 改 `manifest.json` 的插件 ID、名称和版本（`package.json` 的版本要相同），`engines.antumi` 写成你验证过、带这些功能的 Antumi 版本范围。
- 事件是尽力投递的：Antumi 重启时排队中的事件会丢，所以需要一条不漏的提醒，应该再声明一个 `schedules` 定时触发，去查任务列表对账。
