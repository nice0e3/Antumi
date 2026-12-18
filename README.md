<div align="center">

# Antumi（安图米）

### 把你的 Agent 变成替你值班的智能体。

给 Claude Code、Codex 起个名字，交代好职责、记忆和权限，它就是一个能独立干活的智能体：<br>有自己的常驻会话，接 Bug、做任务、按点巡视、在群里答同事的问题，把要你点头的事收到一处。<br>用的还是你已经装好的 CLI 和登录，二十三种 Agent 都能当底座。

[![Release](https://img.shields.io/github/v/release/flyhero/antumi?include_prereleases&label=release&color=blue)](https://github.com/flyhero/antumi/releases)
[![Downloads](https://img.shields.io/github/downloads/flyhero/antumi/total?color=blue)](https://github.com/flyhero/antumi/releases)
![macOS](https://img.shields.io/badge/macOS-000000?logo=apple&logoColor=white)
![Windows](https://img.shields.io/badge/Windows-0078D4?logo=data:image/svg%2bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI+PHBhdGggZmlsbD0iI2ZmZiIgZD0iTTAgMy40IDkuOCAydjkuNUgwek0xMSAxLjggMjQgMHYxMS40SDExek0wIDEyLjVoOS44VjIyTDAgMjAuNnpNMTEgMTIuNWgxM1YyNGwtMTMtMS44eiIvPjwvc3ZnPg==)
![Linux](https://img.shields.io/badge/Linux-FCC624?logo=data:image/svg%2bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI+PGVsbGlwc2UgY3g9IjEyIiBjeT0iMTMiIHJ4PSI3IiByeT0iMTAiIGZpbGw9IiMxMTEiLz48ZWxsaXBzZSBjeD0iMTIiIGN5PSIxNS41IiByeD0iNC42IiByeT0iNi41IiBmaWxsPSIjZmZmIi8+PGNpcmNsZSBjeD0iOS44IiBjeT0iNy4yIiByPSIxLjUiIGZpbGw9IiNmZmYiLz48Y2lyY2xlIGN4PSIxNC4yIiBjeT0iNy4yIiByPSIxLjUiIGZpbGw9IiNmZmYiLz48Y2lyY2xlIGN4PSIxMCIgY3k9IjcuNCIgcj0iLjciIGZpbGw9IiMxMTEiLz48Y2lyY2xlIGN4PSIxNCIgY3k9IjcuNCIgcj0iLjciIGZpbGw9IiMxMTEiLz48cGF0aCBkPSJNOS44IDkuNmg0LjRMMTIgMTEuNnoiIGZpbGw9IiNGN0E0MUQiLz48ZWxsaXBzZSBjeD0iOCIgY3k9IjIyLjQiIHJ4PSIzIiByeT0iMS40IiBmaWxsPSIjRjdBNDFEIi8+PGVsbGlwc2UgY3g9IjE2IiBjeT0iMjIuNCIgcng9IjMiIHJ5PSIxLjQiIGZpbGw9IiNGN0E0MUQiLz48L3N2Zz4=)
[![Android](https://img.shields.io/badge/Android-3DDC84?logo=android&logoColor=white)](docs/MOBILE.md)
[![HarmonyOS](https://img.shields.io/badge/HarmonyOS-000000?logo=harmonyos&logoColor=white)](https://github.com/flyhero/antumi/releases?q=tag:harmony-v0&expanded=true)

**[下载最新版](#下载) · [三分钟开始](#三分钟开始)** · [智能体](#智能体一个会自己干活的-bot) · [它替你做什么](#它替你做什么) · [支持的 Agent](#支持的-agent) · [还能做什么](#还能做什么) · [常见问题](#常见问题)

**简体中文** · [English](README.en.md)

<p align="center">
  <a href="#支持的-agent" title="Claude Code"><img src="docs/assets/agents/claude.svg" alt="Claude Code" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="Codex"><img src="docs/assets/agents/codex.svg" alt="Codex" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="Cursor"><img src="docs/assets/agents/cursor.svg" alt="Cursor" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="OpenCode"><img src="docs/assets/agents/opencode.svg" alt="OpenCode" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="Pi"><img src="docs/assets/agents/pi.svg" alt="Pi" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="DeepSeek Harness"><img src="docs/assets/agents/dsh.svg" alt="DeepSeek Harness" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="Antigravity"><img src="docs/assets/agents/antigravity.svg" alt="Antigravity" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="ZCode"><img src="docs/assets/agents/zcode.svg" alt="ZCode" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="Kimi Code"><img src="docs/assets/agents/kimi.svg" alt="Kimi Code" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="Gemini CLI"><img src="docs/assets/agents/gemini.svg" alt="Gemini CLI" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="CodeBuddy"><img src="docs/assets/agents/codebuddy.svg" alt="CodeBuddy" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="CodeArts"><img src="docs/assets/agents/codearts.svg" alt="CodeArts" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="TRAE CLI"><img src="docs/assets/agents/trae.svg" alt="TRAE CLI" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="omp"><img src="docs/assets/agents/omp.svg" alt="omp" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="Hermes Agent"><img src="docs/assets/agents/hermes.svg" alt="Hermes Agent" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="WorkBuddy"><img src="docs/assets/agents/workbuddy.svg" alt="WorkBuddy" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="MiniMax Code"><img src="docs/assets/agents/mcode.svg" alt="MiniMax Code" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="Qoder（国际版）"><img src="docs/assets/agents/qoder.svg" alt="Qoder（国际版）" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="Qoder CN（国内版）"><img src="docs/assets/agents/qodercn.svg" alt="Qoder CN（国内版）" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="Kiro CLI"><img src="docs/assets/agents/kiro.svg" alt="Kiro CLI" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="豆包"><img src="packages/desktop/src/renderer/src/assets/doubao.png" alt="豆包" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#支持的-agent" title="小浣熊"><img src="packages/desktop/src/renderer/src/assets/raccoon.png" alt="小浣熊" width="32" height="32" /></a>
  <a href="#支持的-agent" title="OpenClaw"><img src="docs/assets/agents/openclaw.svg" alt="OpenClaw" width="32" height="32" /></a>
</p>

<img src="docs/assets/showcase.png" alt="Antumi 桌面端，同一个会话在手机上接着做，同事在 Slack、飞书、钉钉群里 @ 智能体" />

**一分钟看完：** 三个 bug，从收件箱一路做到合并。

https://github.com/user-attachments/assets/74747188-10e9-4d1d-b444-86c867f25c58

</div>

## 智能体：一个会自己干活的 Bot

终端里的 Agent CLI 是你问一句它答一句。Antumi 里的智能体有名字、有职责、有记忆，没人看着时也知道该做什么、能做到哪一步。

在侧栏「智能体」点「新建智能体」，从代码审查员、故障根因分析员这些模板起步，或者把聊得顺手的会话右键「保存为智能体」。选好底座 Agent、模型和工作指令，它就上岗了。每个智能体都有：

| | |
|---|---|
| **常驻会话** | 找它的固定入口。固定到会话列表顶部的「智能体」栏，点开就聊；改了指令和权限，下一条消息就生效。微信远程也能直接连到这里。 |
| **工作** | 看板任务、定时任务和事项自动化都能交给它，带着它的指令、记忆和权限去做。它手上的任务、委派和定时运行都列在智能体页的「工作」里。 |
| **定时任务** | 按每天、工作日、每周或 Cron 表达式运行，可以每次新开会话，也可以都跑在常驻会话里。打开「定时巡视」，它默认每个工作日 10:00 只读看一圈，把待验收、在等你、失败的事记成待办。 |
| **平台接入** | 接到飞书、Lark、钉钉、企业微信或 Slack，同事 @ 它提问。默认只读答疑；把接入设成「放开」，同事提的要求它直接去做，要确认的步骤留给你。 |
| **记忆** | 聊天里看得到它「记住了」什么，在「记忆」里可以查看、修改、清空，也能让它自动整理出条目等你确认。不读写 CLI 自带的记忆。 |
| **权限** | 从逐项确认到全部放行，按智能体由你来定。设成只读，它只分析不改文件；工作方式选「只协调」，它只派活不动手。 |

**几个智能体搭班子。** 「只协调」的智能体像个组长：代码活派成看板任务，成员在独立分支上做完先交回给它验收；成员拿不准的问题先问它，它答不了再问你。权限确认不会被代答，最后都送到你面前。智能体也能被 `@` 委派、组成团队，或者进群聊一起讨论方案。

每个智能体还有一个小角色头像，干活、等你、出错时会动起来，可以分组整理。

## 它替你做什么

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/overview-dark.svg" />
  <img src="docs/assets/readme/overview-light.svg" alt="活怎么流转：任务和 Bug、同事在群里的提问、你在常驻会话或手机、微信上交代的事、到点的定时任务和巡视进来；你的智能体带着它的指令、记忆和权限接住，自动接手新事项、在群里读代码答疑、每个任务一个 worktree 并能派给别的智能体、到点就跑且额度用完换号；交给你已经装好的二十三种 Agent，沿用它们自己的登录；进展写回原事项，答案回在群里那条消息下，要你批准和验收的事收在总览并发通知，巡视结果记成待办" width="100%" />
</picture>

下面四件事最常用，交给智能体或直接交给 Agent 都行，点图看大图。其余的见[还能做什么](#还能做什么)，配置步骤都在[使用指南](docs/GETTING-STARTED.md)。

<table>
<tr>
<td width="38%" valign="middle">

### 任务、Bug 进来，自动接手

GitHub、Jira、Linear、禅道等来源里新来的任务或缺陷，先交给你选的智能体看一遍。只给结论还是建任务去修、要不要写回原事项，都由你定。

[接入来源](docs/GETTING-STARTED.md#任务来源) · [事项自动化](docs/SOURCE-AUTO-INVESTIGATION.md) · [回写](docs/SOURCE-WRITEBACK.md)

</td>
<td width="62%">
<a href="docs/assets/features/investigate.webp"><img src="docs/assets/features/investigate.webp" alt="事项自动化演示：GitHub 上来了一个新 bug，同步进收件箱后自动开始分析，Agent 读完代码给出原因和修改方案，回一句「按方案改」它接着改" width="100%" /></a>
</td>
</tr>
<tr>
<td width="38%" valign="middle">

### 同事在群里问，它替你答

同事在飞书、Lark、钉钉、企业微信或 Slack 里 @ 智能体，它读代码来回答。默认只读、只看你选的项目，谁问了什么都有记录；放开的接入上，它能直接接活。

[怎么接](docs/GETTING-STARTED.md#让同事在-slack飞书或钉钉上提问) · [它能碰到什么](docs/CHANNELS.md#信任模型)

</td>
<td width="62%">
<a href="docs/assets/features/channel.webp"><img src="docs/assets/features/channel.webp" alt="群里答疑演示：智能体接上飞书，同事在群里 @ 它提问，它读代码后把答案回在群里，Antumi 的提问记录里能看到问题、回答和读过的文件" width="100%" /></a>
</td>
</tr>
<tr>
<td width="38%" valign="middle">

### 几个智能体一起干

打 `@` 把一块活交给另一个智能体，结果自动回到主会话；成员拿不准时先问主会话。活大了交给团队，方案没想清就先开个群聊。

[委派](docs/ARCHITECTURE.md#智能体与委派) · [团队](docs/ARCHITECTURE.md#团队) · [群聊](docs/ARCHITECTURE.md#群聊) · [移交](docs/GETTING-STARTED.md#无缝移交)

</td>
<td width="62%">
<a href="docs/assets/features/delegate.webp"><img src="docs/assets/features/delegate.webp" alt="委派演示：在输入框 @ 代码审查员，主 Agent 委派后卡片显示工作中，审查结果自动回到主会话" width="100%" /></a>
</td>
</tr>
<tr>
<td width="38%" valign="middle">

### 额度用完，接着跑

有别的账号就自动换号，原会话继续。没有就等额度恢复后接着跑，也可以移交给另一个 Agent。

[多个账号](docs/GETTING-STARTED.md#多个账号) · [预约](docs/GETTING-STARTED.md#预约额度恢复后或到点再发) · [用量统计](docs/USAGE-ANALYTICS.md)

</td>
<td width="62%">
<a href="docs/assets/features/resume.webp"><img src="docs/assets/features/resume.webp" alt="额度用完接着跑演示：Claude Code 改到一半额度用完，自动换到个人账号后原会话继续并完成；另一个 Codex 会话没有可换的账号，卡片显示到点自动继续，也可以移交给 Claude Code" width="100%" /></a>
</td>
</tr>
</table>

<details>
<summary><b>委派、团队、群聊怎么选</b></summary>

| | 委派 | 团队 | 群聊 |
|---|---|---|---|
| **适合** | 交出一块独立的活：审查、补测试、查根因 | 一件要拆开做的事 | 动手之前，先把方案聊清楚 |
| **开始** | 输入框打 `@`，选一个已就绪的 Agent 或存好的智能体 | 把任务交给一个团队 | 新建群聊，选 2–5 个 Agent 或智能体 |
| **改代码** | 只读分析，或在独立 worktree 里开发，可以同时进行 | 开发成员改，队长拆分、评审把关 | 都不改，只讨论 |
| **结果** | 自动回到主会话 | 都在同一个 worktree 里，等你验收 | 主持人总结，可以从结论新建任务 |

<table>
  <tr>
    <td width="50%" valign="top">
      <p><strong>团队</strong><br /><sub>队长、开发、评审，各配各的 Agent 和模型</sub></p>
      <a href="docs/assets/readme/squad.png"><img src="docs/assets/readme/squad.png" alt="团队页面：功能交付团队，队长是只读的 Claude Code，开发是 Codex，评审是只读的 Claude Code" /></a>
    </td>
    <td width="50%" valign="top">
      <p><strong>群聊</strong><br /><sub>各自作答、互相回应，最后由主持人总结</sub></p>
      <a href="docs/assets/readme/discussion.png"><img src="docs/assets/readme/discussion.png" alt="群聊页面：Claude Code、Codex 和 Cursor 讨论截止提醒用轮询还是定时器，两轮后 Claude Code 给出讨论总结" /></a>
    </td>
  </tr>
</table>

</details>

## 下载

安装包都在 [最新版本](https://github.com/flyhero/antumi/releases/latest) 里，macOS、Windows、Linux 都有，自带运行环境，不需要 Node。

<details>
<summary><b>各系统下哪个文件，第一次打开要做什么（macOS 要先去掉隔离属性）</b></summary>

| 系统 | 下载以它结尾的文件 | 第一次打开 |
|---|---|---|
| macOS · Apple Silicon | `macos-arm64.dmg` | 拖进「应用程序」，再去掉隔离属性（见下） |
| macOS · Intel | `macos-x64.dmg` | 同上 |
| Windows · x64 | `windows-x64.exe` | SmartScreen 拦一下，点「更多信息 → 仍要运行」 |
| Linux · x64 | `linux-amd64.deb`<br>`linux-x86_64.AppImage` | deb 用 `sudo apt install ./文件名` 装；AppImage 加执行权限后运行 |
| Android | `android-arm64-v8a.apk` | 在[手机端的版本](https://github.com/flyhero/antumi/releases?q=tag:mobile-v0&expanded=true)里，装好后[和电脑配对](docs/GETTING-STARTED.md#在手机上使用) |
| 鸿蒙 | `harmony-unsigned.hap` | 在[鸿蒙版的版本](https://github.com/flyhero/antumi/releases?q=tag:harmony-v0&expanded=true)里；没有签名，要开开发者模式、用自己的华为账号签名后安装，见版本说明 |

macOS 只有 ad-hoc 签名，装好后先运行一次：

```bash
xattr -dr com.apple.quarantine /Applications/Antumi.app
```

**macOS 通知。** 不要在 dmg 里直接运行，否则系统通知发不出来。第一次发通知时选「允许」；错过了就到「系统设置 → 通知 → Antumi」打开「允许通知」，样式选「横幅」或「提示」。不想敲命令时，可以先双击被拦一次，再去「系统设置 → 隐私与安全性」点「仍要打开」。排查见[打包与安装](docs/ARCHITECTURE.md#8-打包与安装)。

**Linux。** Ubuntu 22.04 及以上用 AppImage 要先 `sudo apt install libfuse2`。Ubuntu 23.10 及以上若报 sandbox 错误，改用 deb，或加 `--no-sandbox`。

**Android。** 很老的 32 位手机装不上 `arm64-v8a` 时，改下 `armeabi-v7a` 那个。

</details>

## 三分钟开始

先装好并登录至少一个 Agent CLI。第一次打开时，Antumi 会检查它们装没装、能不能用。

1. **建一个智能体。** 侧栏「智能体」点「新建智能体」，挑个模板，选底座 Agent 和权限模式，保存后在它的卡片上右键「固定到智能体栏目」。
2. **交一个小任务。** 侧栏「任务」点 +，选项目，执行者选刚建的智能体，写一句要改什么，点「开始执行」。Antumi 建好独立的 worktree，先出计划，你批准后它才改代码。
3. **去忙别的。** 做完或在等你时会发系统通知，等你处理的事都在「总览」里。也可以在它的常驻会话里接着交代别的事。
4. **验收。** 在右侧检查器看整条分支的 diff，跑项目检查，让它在内置浏览器里打开页面看一眼。满意了再合并。

再往下，让智能体自己值班：[智能体的配置项](docs/ARCHITECTURE.md#智能体与委派) · [接 issue 来源](docs/GETTING-STARTED.md#任务来源) · [接聊天平台](docs/GETTING-STARTED.md#让同事在-slack飞书或钉钉上提问) · [微信远程](docs/MOBILE.md#个人微信远程)。

其他配置：[配多个账号](docs/GETTING-STARTED.md#多个账号) · [连手机](docs/GETTING-STARTED.md#在手机上使用) · [接编程套餐或自定义接口](docs/GETTING-STARTED.md#模型服务商) · [连接本机 OpenClaw](docs/OPENCLAW.md)。应用里也能从「帮助 → 使用指南」打开。

定时、预约、事项自动化和群里答疑都要电脑醒着才会跑，状态栏的咖啡杯可以保持唤醒。

## 支持的 Agent

二十三种：Claude Code、Codex、Cursor、OpenCode、Pi、DeepSeek Harness、Antigravity、ZCode、Kimi Code、Gemini CLI、CodeBuddy、CodeArts、TRAE CLI、omp、Hermes Agent、WorkBuddy、MiniMax Code、Qoder（国际版）、Qoder CN（国内版）、Kiro CLI、豆包、小浣熊、OpenClaw。装了哪个用哪个，都能当智能体的底座，彼此能相互移交，也都能被 `@` 委派。

<details>
<summary><b>各 Agent 的权限模式和支持的功能</b></summary>

| Agent | 常用权限模式 | 计划审批 | 只读委派 | 定时 / 预约 | 多账号换号 |
|---|---|:-:|:-:|:-:|:-:|
| [**Claude Code**](https://github.com/anthropics/claude-code) | 逐项确认 · 自动接受编辑 · 规划 · 自动判断 | ✓ | ✓ | ✓ | ✓ |
| [**Codex**](https://github.com/openai/codex) | 逐项确认 · 自动 · 规划 · 只读 | ✓ | ✓ | ✓ | ✓ |
| [**Cursor**](https://cursor.com/cli) | Agent · Plan · Ask | ✓ | ✓ | — | — |
| [**OpenCode**](https://opencode.ai) | Build · 自动 · Plan · 只读 | — | ✓ | ✓ | — |
| [**Pi**](https://pi.dev) | 默认 · 自动 · 规划 · 只读 | ✓ | ✓ | ✓ | — |
| [**DeepSeek Harness**](docs/DEEPSEEK.md) | 默认 · 自动 · 规划 · 只读 | ✓ | ✓ | ✓ | — |
| [**Antigravity**](docs/ANTIGRAVITY.md) | Default · Auto Edit | — | — | — | ✓ |
| [**ZCode**](docs/ZCODE.md) | 修改前询问 · 自由编辑 · 规划 · 自主 · 只读 | ✓ | ✓ | ✓ | — |
| [**Kimi Code**](docs/KIMI.md)（Node.js 版 2.3.2+） | Default · Plan · Auto | ✓ | ✓ | ✓ | — |
| [**Gemini CLI**](docs/GEMINI.md)（0.66.0+） | Default · Auto Edit · Plan | ✓ | — | ✓ | — |
| [**CodeBuddy**](docs/CODEBUDDY.md) | 每次询问 · 自动接受编辑 · 规划 · 自动审查 | ✓ | — | ✓ | ✓ |
| [**CodeArts**](docs/CODEARTS.md) | Build · 自动 · 规划 · 只读 | — | ✓ | ✓ | — |
| [**TRAE CLI**](docs/TRAE.md)（2.0，0.217.0+） | 工作区编辑 · 规划 · 自动审查 | ✓ | — | ✓ | ✓ |
| [**omp**](docs/OMP.md)（18.12.6+） | 默认 · 自动 · 规划 · 只读 | ✓ | ✓ | ✓ | — |
| [**Hermes Agent**](docs/HERMES.md)（0.23+） | 默认 · 自动接受编辑 · 不询问 | — | — | ✓ | — |
| [**WorkBuddy**](docs/WORKBUDDY.md) | 每次询问 · 自动接受编辑 · 规划 · 自动审查 | ✓ | — | ✓ | ✓ |
| [**MiniMax Code**](docs/MINIMAX-CODE.md) | 询问 · 自动 · 全部放行 | — | — | — | — |
| [**Qoder（国际版）**](docs/QODER.md) | 询问 · 自动接受编辑 · 自动审查 | — | — | ✓ | ✓ |
| [**Qoder CN（国内版）**](docs/QODER.md) | 询问 · 自动接受编辑 · 自动审查 | — | — | ✓ | ✓ |
| [**Kiro CLI**](docs/KIRO.md)（3.0+） | 监督确认 · 自动执行 | — | ✓ | ✓ | — |
| **豆包** | 始终询问 · 有风险时询问 · 全部放行 | — | — | — | — |
| **小浣熊** | 默认 · 不限文件 · 完全访问 | — | — | — | — |
| [**OpenClaw**](docs/OPENCLAW.md) | Gateway 默认 | — | — | — | — |

- 「只读委派」为 — 的，只能以可改代码的方式被委派。
- 你自己聊的会话里，「全部放行」不会默认选中。定时和预约这类无人值守运行一律「全部放行」：什么都不问，能一口气做完。
- ZCode 用桌面版（装在默认位置即可，不需要命令行）或 `zcode-app-cli`；Antigravity 在设置 → 外部智能体里下载。那一页还会列出 Antumi 认识、但尚未接入的 Agent CLI。
- 每种 Agent 是怎么接进来的，见[技术架构](docs/ARCHITECTURE.md)和[接入新的 Agent](docs/ADDING-AN-AGENT.md)。

也可以不走官方账号：在设置 → 服务商接入火山方舟、智谱、Kimi 等编程套餐，或自定义接口，已有的 CC Switch 配置能直接导入。Cursor 用不了服务商。通过代理使用订阅账号可能违反服务条款并导致封号，见[使用指南](docs/GETTING-STARTED.md#模型服务商)。

</details>

## 还能做什么

| | |
|---|---|
| **手机端** | 在 Android 或鸿蒙手机上看会话、回答确认、发消息和文件、新建和开始任务；Android 还能在「智能体」页处理派出去的活。Agent 仍在电脑上运行。不在同一个 Wi‑Fi 时可以走 Tailscale 或自己的服务器。[说明](docs/GETTING-STARTED.md#在手机上使用) |
| **微信远程** | 用个人微信给智能体发消息，直接进它的常驻会话，它的回复和定时运行的结果也发回微信。[说明](docs/MOBILE.md#个人微信远程) |
| **预约** | 把一条消息、一个任务或一次计划批准预约到额度恢复后或指定时间。[说明](docs/GETTING-STARTED.md#预约额度恢复后或到点再发) |
| **分屏** | 按住 ⌘ 点另一个会话，一边实现，一边看另一个 Agent 的建议。[说明](docs/GETTING-STARTED.md#分屏两个会话并排) |
| **文件、终端、浏览器** | 在工作台里改文件、看开发服务、验证页面。Agent 也能自己打开页面、读控制台。三个面板都能拖成独立窗口。 |
| **小助手与翻译** | 选中一段交给小助手解释，或把回复翻成你的语言。用轻量模型，不占主会话上下文。[说明](docs/GETTING-STARTED.md#小助手与翻译) |
| **待办** | Agent 记下要你之后做的事，在检查器里勾掉；总览汇总所有会话。[说明](docs/ARCHITECTURE.md#待办) |
| **引用与知识库** | 输入框打 `@` 引用文件、项目或以前的会话。Agent 可以把笔记写进你的 Markdown 或 Obsidian 知识库。[说明](docs/GETTING-STARTED.md#跨会话引用) |
| **聊天命令** | 把常用的指令存成命令，最多固定 3 条在输入框上方，点一下就发。 |
| **后端放在别处** | 项目和 Agent 在 WSL 里，或在一台 Linux 服务器上：在设置 → 工作区 → 运行位置把后端挪过去，界面留在本机。[WSL](docs/GETTING-STARTED.md#项目和-agent-都在-wsl-里windows) · [远程服务器](docs/REMOTE.md) |
| **用量** | 统计一段时间内的用量，并估计额度什么时候用完。[说明](docs/USAGE-ANALYTICS.md) |

常用快捷键：看板上 <kbd>N</kbd> 记一条任务，<kbd>⌘</kbd><kbd>K</kbd> 搜索，<kbd>⌘</kbd><kbd>E</kbd> / <kbd>⌘</kbd><kbd>J</kbd> / <kbd>⌘</kbd><kbd>L</kbd> 打开文件、终端、浏览器。都能在设置 → 快捷键里改。

## 数据在哪

- **都在你的电脑上。** 任务、会话和设置存在 `~/.antumi/`。后端只监听 `127.0.0.1`，连它要带本机的 token；打开手机连接后，才另开一个给已配对手机用的端口。
- **密钥单独放。** 任务来源的 token 存在权限 600 的文件里，只交给对应的来源，不会返回给界面，也不会交给 Agent。
- **手机和电脑之间端到端加密。** 经自己的服务器中转时，服务器只转发它看不懂的密文。
- **群里的智能体默认只读。** 它只能读你选的项目里没被 `.gitignore` 忽略的文件，碰不到这台电脑上别的东西。只有你把某个接入设成「放开」，它才按自己的权限去做事。
- **智能体能做到哪一步，你来定。** 权限模式按智能体设，要你确认的事只有你能答，委派出去的成员也一样。

细节见[技术架构](docs/ARCHITECTURE.md)、[手机端](docs/MOBILE.md)和[聊天平台接入](docs/CHANNELS.md#信任模型)。

## 常见问题

<details>
<summary><b>智能体和直接开一个 Claude Code 会话有什么不同？</b></summary>

底下跑的还是同一个 CLI。智能体多了一层固定的身份：工作指令、模型、技能、MCP、权限和记忆存在一起，每次启动都带上；它有常驻会话可以随时找，能接任务、定时运行、上聊天平台。只是临时问一句，直接开普通会话就行。

</details>

<details>
<summary><b>没人看着时让它干活，会不会乱来？</b></summary>

它能做到哪一步由你给它设的权限模式决定。没设模式时，定时任务这类没人看着的运行一律全部放行；设了别的模式，要确认的步骤会停下来等你，不会有人替你点头。只读和「只协调」靠工作指令约束；聊天平台的接入默认锁死，只能读你选的项目。

</details>

<details>
<summary><b>要另外买 API 或注册账号吗？</b></summary>

不用。Antumi 用的是各个 Agent CLI 自己的登录和订阅，本身没有账号要注册。想用编程套餐或自定义接口时，再到设置 → 服务商里加。

</details>

<details>
<summary><b>会改我 CLI 的配置吗？终端里还能照常用吗？</b></summary>

能照常用。多账号和服务商都是在每次启动 Agent 时注入环境变量，不改 Agent 自己的配置。终端里聊到一半的会话可以导进 Antumi 接着聊。

</details>

<details>
<summary><b>关掉窗口，Agent 会停吗？</b></summary>

不会。Agent 在后台进程里运行，关掉窗口也不打断它。电脑睡眠时不行：定时、预约、事项自动化和群里答疑都要电脑醒着。

</details>

<details>
<summary><b>WSL、远程 Linux 能用吗？</b></summary>

能。在设置 → 工作区 → 运行位置把后端挪到 WSL 的发行版或一台 Linux 服务器上，任务、会话和 Agent 都在那边运行，界面留在本机。远程服务器经 SSH 连接，缺 Node 时 Antumi 会自己装；选 WSL 只在 Windows 版里有。详见 [WSL](docs/GETTING-STARTED.md#项目和-agent-都在-wsl-里windows) 和[远程服务器](docs/REMOTE.md)。

</details>

<details>
<summary><b>怎么从源码运行？</b></summary>

需要 Node ≥ 22.14 和 pnpm 12。

```bash
git clone https://github.com/flyhero/antumi.git
cd antumi
pnpm install
ANTUMI_HOME=~/.antumi-demo pnpm dev
```

`ANTUMI_HOME` 指到一个测试目录，避免碰到自己的真实数据。打包步骤见[发版与打包](docs/RELEASING.md)。

</details>

## 社区与支持

<table>
  <tr>
    <th>微信交流群</th>
    <th>个人微信 · Mr.Wang</th>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/assets/wechat-group.jpg" alt="Antumi 微信交流群" width="200" />
    </td>
    <td align="center">
      <img src="packages/desktop/src/renderer/src/assets/wechat-contact.jpg" alt="Mr.Wang 个人微信二维码" width="260" />
    </td>
  </tr>
  <tr>
    <td align="center"><sub>扫码加入，聊用法、提反馈、看更新。</sub></td>
    <td align="center"><sub>扫码添加好友，请注明来意。</sub></td>
  </tr>
</table>

- 用下来哪里别扭、想接哪个 Agent，欢迎提 [issue](https://github.com/flyhero/antumi/issues)。
- 感谢 [LINUX DO](https://linux.do) 和 [V2EX](https://www.v2ex.com) 社区的支持。

## 赞助

Antumi 免费开源。如果它帮到了你，欢迎赞助支持。赞助会用于 Antumi 的持续开发，包括中继服务，以及全端研发与证书。

### 感谢赞助

- **经费支持**　[聚天地之灵气](https://github.com/dashangxue)、[侯明汕](https://aircompressor.work)、云、深山鹧鸪、铭川Milo、小纽扣、[Bone](https://github.com/Bone111)
- **中转服务支持**　[urzeye](https://github.com/urzeye)

<table>
  <tr>
    <th>微信赞赏</th>
    <th>支付宝</th>
  </tr>
  <tr>
    <td align="center">
      <img src="packages/desktop/src/renderer/src/assets/sponsor-wechat.jpg" alt="Antumi 微信赞赏码" width="200" />
    </td>
    <td align="center">
      <img src="packages/desktop/src/renderer/src/assets/sponsor-alipay.jpg" alt="Antumi 支付宝收款码" width="200" />
    </td>
  </tr>
</table>

赞助时留言写上昵称或 GitHub 账号，之后会在这里致谢。

## 参与

随着越来越多的小伙伴加入，Antumi 越来越完善。也欢迎你一起来改进它，哪怕只是提一个 [issue](https://github.com/flyhero/antumi/issues)、改一处文档，动手之前可以先看一眼[参与贡献](CONTRIBUTING.md)。期待在贡献者里看到你。

<a href="https://github.com/flyhero/antumi/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=flyhero/antumi" alt="Antumi 的贡献者" />
</a>

## 许可

Antumi 以 [AGPL-3.0-only](LICENSE) 开源，插件 SDK（`packages/plugin-sdk`）为 [MIT](packages/plugin-sdk/LICENSE)，插件可以用任何协议发布。在此之前已发布的版本（含手机端）仍为 Apache-2.0。「Antumi」名称和图标不随代码授权，见[商标政策](TRADEMARK.md)。

## Star 趋势

<a href="https://www.star-history.com/?repos=flyhero%2Fantumi&amp;type=date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=flyhero/antumi&amp;type=date&amp;theme=dark" />
    <img src="https://api.star-history.com/chart?repos=flyhero/antumi&amp;type=date" alt="Antumi 在 GitHub 上的 Star 数量随时间的变化" />
  </picture>
</a>
