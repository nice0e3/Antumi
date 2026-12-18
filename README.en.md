<div align="center">

# Antumi

### Turn your coding agents into bots that stay on call for you.

Give Claude Code or Codex a name, a job, a memory and permissions, and it becomes an agent that works on its own:<br>it has a home conversation, takes bugs and tasks, patrols on a schedule, answers colleagues in team chat, and gathers what needs your sign-off in one place.<br>It runs on the CLIs and sign-ins you already have; any of twenty-three agents can be the engine.

[![Release](https://img.shields.io/github/v/release/flyhero/antumi?include_prereleases&label=release&color=blue)](https://github.com/flyhero/antumi/releases)
[![Downloads](https://img.shields.io/github/downloads/flyhero/antumi/total?color=blue)](https://github.com/flyhero/antumi/releases)
![macOS](https://img.shields.io/badge/macOS-000000?logo=apple&logoColor=white)
![Windows](https://img.shields.io/badge/Windows-0078D4?logo=data:image/svg%2bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI+PHBhdGggZmlsbD0iI2ZmZiIgZD0iTTAgMy40IDkuOCAydjkuNUgwek0xMSAxLjggMjQgMHYxMS40SDExek0wIDEyLjVoOS44VjIyTDAgMjAuNnpNMTEgMTIuNWgxM1YyNGwtMTMtMS44eiIvPjwvc3ZnPg==)
![Linux](https://img.shields.io/badge/Linux-FCC624?logo=data:image/svg%2bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI+PGVsbGlwc2UgY3g9IjEyIiBjeT0iMTMiIHJ4PSI3IiByeT0iMTAiIGZpbGw9IiMxMTEiLz48ZWxsaXBzZSBjeD0iMTIiIGN5PSIxNS41IiByeD0iNC42IiByeT0iNi41IiBmaWxsPSIjZmZmIi8+PGNpcmNsZSBjeD0iOS44IiBjeT0iNy4yIiByPSIxLjUiIGZpbGw9IiNmZmYiLz48Y2lyY2xlIGN4PSIxNC4yIiBjeT0iNy4yIiByPSIxLjUiIGZpbGw9IiNmZmYiLz48Y2lyY2xlIGN4PSIxMCIgY3k9IjcuNCIgcj0iLjciIGZpbGw9IiMxMTEiLz48Y2lyY2xlIGN4PSIxNCIgY3k9IjcuNCIgcj0iLjciIGZpbGw9IiMxMTEiLz48cGF0aCBkPSJNOS44IDkuNmg0LjRMMTIgMTEuNnoiIGZpbGw9IiNGN0E0MUQiLz48ZWxsaXBzZSBjeD0iOCIgY3k9IjIyLjQiIHJ4PSIzIiByeT0iMS40IiBmaWxsPSIjRjdBNDFEIi8+PGVsbGlwc2UgY3g9IjE2IiBjeT0iMjIuNCIgcng9IjMiIHJ5PSIxLjQiIGZpbGw9IiNGN0E0MUQiLz48L3N2Zz4=)
[![Android](https://img.shields.io/badge/Android-3DDC84?logo=android&logoColor=white)](docs/MOBILE.md)
[![HarmonyOS](https://img.shields.io/badge/HarmonyOS-000000?logo=harmonyos&logoColor=white)](https://github.com/flyhero/antumi/releases?q=tag:harmony-v0&expanded=true)
[![License](https://img.shields.io/github/license/flyhero/antumi?color=lightgrey)](LICENSE)

**[Download the latest](#download) · [Start in three minutes](#start-in-three-minutes)** · [Agents](#agents-bots-that-do-the-work) · [What it does for you](#what-it-does-for-you) · [Supported agents](#supported-agents) · [Also included](#also-included) · [FAQ](#faq)

[简体中文](README.md) · **English**

<p align="center">
  <a href="#supported-agents" title="Claude Code"><img src="docs/assets/agents/claude.svg" alt="Claude Code" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="Codex"><img src="docs/assets/agents/codex.svg" alt="Codex" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="Cursor"><img src="docs/assets/agents/cursor.svg" alt="Cursor" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="OpenCode"><img src="docs/assets/agents/opencode.svg" alt="OpenCode" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="Pi"><img src="docs/assets/agents/pi.svg" alt="Pi" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="DeepSeek Harness"><img src="docs/assets/agents/dsh.svg" alt="DeepSeek Harness" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="Antigravity"><img src="docs/assets/agents/antigravity.svg" alt="Antigravity" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="ZCode"><img src="docs/assets/agents/zcode.svg" alt="ZCode" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="Kimi Code"><img src="docs/assets/agents/kimi.svg" alt="Kimi Code" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="Gemini CLI"><img src="docs/assets/agents/gemini.svg" alt="Gemini CLI" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="CodeBuddy"><img src="docs/assets/agents/codebuddy.svg" alt="CodeBuddy" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="CodeArts"><img src="docs/assets/agents/codearts.svg" alt="CodeArts" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="TRAE CLI"><img src="docs/assets/agents/trae.svg" alt="TRAE CLI" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="omp"><img src="docs/assets/agents/omp.svg" alt="omp" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="Hermes Agent"><img src="docs/assets/agents/hermes.svg" alt="Hermes Agent" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="WorkBuddy"><img src="docs/assets/agents/workbuddy.svg" alt="WorkBuddy" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="MiniMax Code"><img src="docs/assets/agents/mcode.svg" alt="MiniMax Code" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="Qoder (Global)"><img src="docs/assets/agents/qoder.svg" alt="Qoder (Global)" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="Qoder CN"><img src="docs/assets/agents/qodercn.svg" alt="Qoder CN" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="Kiro CLI"><img src="docs/assets/agents/kiro.svg" alt="Kiro CLI" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="Doubao"><img src="packages/desktop/src/renderer/src/assets/doubao.png" alt="Doubao" width="32" height="32" /></a>&nbsp;&nbsp;
  <a href="#supported-agents" title="SenseTime Raccoon"><img src="packages/desktop/src/renderer/src/assets/raccoon.png" alt="SenseTime Raccoon" width="32" height="32" /></a>
  <a href="#supported-agents" title="OpenClaw"><img src="docs/assets/agents/openclaw.svg" alt="OpenClaw" width="32" height="32" /></a>
</p>

<img src="docs/assets/showcase.png" alt="Antumi on the desktop, the same conversation carried on from a phone, and colleagues asking an agent in Slack, Feishu and DingTalk" />

**One minute:** three bugs, from the inbox all the way to a merge.

https://github.com/user-attachments/assets/74747188-10e9-4d1d-b444-86c867f25c58

</div>

## Agents: bots that do the work

An agent CLI in a terminal answers when you ask. An agent in Antumi has a name, a job and a memory, and knows what to do and how far it may go when no one is watching.

In the sidebar, open Agents and click New agent. Start from a template such as Code reviewer or Root cause analyst, or right-click a conversation that went well and choose Save as agent. Pick the agent CLI, model and instructions, and it is ready. Every agent has:

| | |
|---|---|
| **Home conversation** | Where you find it. Pin it under Agents at the top of the conversation list and click to talk; changed instructions and permissions take effect from the next message. WeChat remote can connect straight to it. |
| **Work** | Board tasks, routines and issue automation can all be given to it, and it brings its instructions, memory and permissions along. Its tasks, delegations and routine runs are listed under Work on its page. |
| **Routines** | Run daily, on weekdays, weekly or on a Cron expression, each in a new conversation or all in the home conversation. Turn on Patrol on a schedule and, by default at 10:00 every weekday, it looks around read-only and notes what needs you (to review, waiting on you, failed) as to-dos. |
| **Chat platforms** | Connect it to Feishu, Lark, DingTalk, WeCom or Slack, and colleagues mention it with questions. It answers read-only by default; set a connection to Open and it acts on what colleagues ask, leaving anything that needs approval to you. |
| **Memory** | The chat shows what it saved, and under Memory you can read, edit or clear it, or have it tidy entries up for you to confirm. It never reads or writes the CLI's own memory. |
| **Permissions** | From asking each time to allowing everything, set per agent by you. Make it read-only and it analyses without changing files; set How it works to Coordinates only and it hands work out instead of doing it. |

**Agents working as a crew.** A Coordinates only agent acts as a lead: code work goes out as board tasks, members finish on their own branches and hand back to it for review first, and a member unsure of something asks it before asking you. Permission prompts are never answered on your behalf; they always reach you. Agents can also be delegated to with `@`, join a team, or take part in a group chat.

Each agent also gets a small mascot avatar that moves while it works, waits on you or fails, and agents can be sorted into groups.

## What it does for you

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/overview-en-dark.svg" />
  <img src="docs/assets/readme/overview-en-light.svg" alt="How work flows: tasks and bugs, questions in team chat, what you ask for in an agent's home conversation or from your phone or WeChat, and routines and the daily patrol come in; your agent takes them with its instructions, memory and permissions, taking on new items, answering in team chat, working in a worktree per task that it can hand to another agent, and running on time while switching accounts when quota runs out; the work goes to the twenty-three agents you already have, on their own sign-ins; progress is written back to the issue, answers land under the message in chat, approvals and reviews wait in Overview with a notification, and patrol findings become to-dos" width="100%" />
</picture>

The four things below are used most, whether you give them to an agent you saved or straight to a CLI; click an image to see it full size. The rest is under [Also included](#also-included), and setup steps are in the [user guide](docs/GETTING-STARTED.en.md).

<table>
<tr>
<td width="38%" valign="middle">

### New tasks and bugs are taken on for you

A new task or bug from GitHub, Jira, Linear, ZenTao or another source goes first to an agent you pick for a look. Whether it only reports back or opens a task to fix it, and whether it writes back to the original issue, is up to you.

[Connect a source](docs/GETTING-STARTED.en.md#task-sources) · [Automation](docs/SOURCE-AUTO-INVESTIGATION.md) (Chinese) · [Writeback](docs/SOURCE-WRITEBACK.md) (Chinese)

</td>
<td width="62%">
<a href="docs/assets/features/investigate.webp"><img src="docs/assets/features/investigate.webp" alt="Issue automation: a new bug is filed on GitHub, syncs into the inbox and is analyzed on its own; the agent reads the code, reports the cause and a proposed fix, and makes the change once you tell it to" width="100%" /></a>
</td>
</tr>
<tr>
<td width="38%" valign="middle">

### Colleagues ask in team chat, it answers for you

Colleagues mention the agent in Feishu, Lark, DingTalk, WeCom or Slack, and it reads the code to answer. By default it only reads, sees only the projects you picked, and who asked what is on record; on a connection you opened, it takes the work on.

[Set it up](docs/GETTING-STARTED.en.md#let-colleagues-ask-on-slack-feishu-or-dingtalk) · [What it can reach](docs/CHANNELS.md#信任模型) (Chinese)

</td>
<td width="62%">
<a href="docs/assets/features/channel.webp"><img src="docs/assets/features/channel.webp" alt="Answering in team chat: an agent connected to Feishu, a colleague mentions it in a group, it reads the code and replies there, and Antumi's record shows the question, the answer and the files it read" width="100%" /></a>
</td>
</tr>
<tr>
<td width="38%" valign="middle">

### Several agents on one job

Type `@` to hand a piece of work to another agent; the result comes back to the main conversation on its own, and a member unsure of something asks the main conversation first. Bigger work goes to a team, and a plan not yet settled starts in a group chat.

[Delegation](docs/ARCHITECTURE.md#智能体与委派) · [Teams](docs/ARCHITECTURE.md#团队) · [Group chat](docs/ARCHITECTURE.md#群聊) · [Handoff](docs/GETTING-STARTED.en.md#handoff)

</td>
<td width="62%">
<a href="docs/assets/features/delegate.webp"><img src="docs/assets/features/delegate.webp" alt="Delegation: type @ to name the code reviewer, the card shows it working, and the review comes back to the main conversation" width="100%" /></a>
</td>
</tr>
<tr>
<td width="38%" valign="middle">

### Quota runs out, work keeps going

With another account, it switches and the same conversation carries on. Without one, it waits for the quota to reset and continues, or you hand off to another agent.

[Multiple accounts](docs/GETTING-STARTED.en.md#multiple-accounts) · [Scheduling](docs/GETTING-STARTED.en.md#scheduling-send-when-quota-resets-or-at-a-set-time) · [Usage](docs/USAGE-ANALYTICS.md)

</td>
<td width="62%">
<a href="docs/assets/features/resume.webp"><img src="docs/assets/features/resume.webp" alt="Keeping going when quota runs out: Claude Code runs out partway through a change, switches to a personal account and finishes in the same conversation; a Codex conversation with no account to switch to shows it will continue at reset, or can be handed off to Claude Code" width="100%" /></a>
</td>
</tr>
</table>

<details>
<summary><b>Delegation, teams or group chat?</b></summary>

| | Delegation | Team | Group chat |
|---|---|---|---|
| **For** | A separate piece of work: a review, tests, a root cause | One job that needs splitting up | Talking the plan through before anyone builds |
| **Start** | Type `@` in the composer and pick a ready agent or a saved one | Give the task to a team | New group chat, pick 2–5 agent CLIs or saved agents |
| **Changes code** | Read-only analysis, or development in its own worktree; both can run at once | Developers change it, a lead splits the work, a reviewer checks it | No one; discussion only |
| **Result** | Comes back to the main conversation | All in one worktree, waiting for your review | The host sums up; you can start a task from the conclusion |

<table>
  <tr>
    <td width="50%" valign="top">
      <p><strong>Team</strong><br /><sub>Lead, developer and reviewer, each with its own agent and model</sub></p>
      <a href="docs/assets/readme/squad.png"><img src="docs/assets/readme/squad.png" alt="Team page: a feature delivery team whose lead is a read-only Claude Code, developer is Codex and reviewer is a read-only Claude Code" /></a>
    </td>
    <td width="50%" valign="top">
      <p><strong>Group chat</strong><br /><sub>Each answers, they respond to each other, and the host sums up</sub></p>
      <a href="docs/assets/readme/discussion.png"><img src="docs/assets/readme/discussion.png" alt="Group chat page: Claude Code, Codex and Cursor discuss polling or a timer for deadline reminders, and after two rounds Claude Code sums up" /></a>
    </td>
  </tr>
</table>

</details>

## Download

Every installer is in the [latest release](https://github.com/flyhero/antumi/releases/latest), for macOS, Windows and Linux. Each brings its own runtime; you do not need Node.

<details>
<summary><b>Which file for your system, and what to do the first time (macOS needs the quarantine attribute cleared)</b></summary>

| System | Download the file ending in | First launch |
|---|---|---|
| macOS · Apple Silicon | `macos-arm64.dmg` | Drag it to Applications, then clear the quarantine attribute (below) |
| macOS · Intel | `macos-x64.dmg` | Same as above |
| Windows · x64 | `windows-x64.exe` | SmartScreen stops it once: choose More info → Run anyway |
| Linux · x64 | `linux-amd64.deb`<br>`linux-x86_64.AppImage` | Install the deb with `sudo apt install ./<file>`; make the AppImage executable and run it |
| Android | `android-arm64-v8a.apk` | In the [phone app releases](https://github.com/flyhero/antumi/releases?q=tag:mobile-v0&expanded=true); once installed, [pair it with the computer](docs/GETTING-STARTED.en.md#on-your-phone) |

The macOS app is ad-hoc signed only. After installing, run this once:

```bash
xattr -dr com.apple.quarantine /Applications/Antumi.app
```

**macOS notifications.** Do not run the app from the dmg, or system notifications will not be delivered. Choose Allow the first time a notification is sent; if you miss it, open System Settings → Notifications → Antumi, turn on Allow Notifications, and set the style to Banners or Alerts. If you would rather not use the command, double-click once so it is blocked, then choose Open Anyway under System Settings → Privacy & Security. Troubleshooting is in [Packaging and install](docs/ARCHITECTURE.md#8-打包与安装) (Chinese).

**Linux.** Ubuntu 22.04 and later need `sudo apt install libfuse2` before the AppImage runs. On Ubuntu 23.10 and later, a sandbox error means use the deb, or start with `--no-sandbox`.

**Android.** If a very old 32-bit phone cannot install `arm64-v8a`, download the `armeabi-v7a` one instead.

</details>

## Start in three minutes

Install and sign in to at least one agent CLI first. On first launch, Antumi checks whether each is installed and usable.

1. **Make an agent.** In the sidebar, open Agents and click New agent, pick a template, the agent CLI and a permission mode, save, then right-click its card and choose Pin under Agents.
2. **Give it a small task.** In the sidebar, open Tasks and click +, pick a project, choose the agent you just made to carry it out, write one line about what should change, and click Start. Antumi creates a worktree of its own; a plan comes first, and code changes only after you approve it.
3. **Go do something else.** A system notification arrives when it is done or waiting for you, and everything waiting on you is in the Overview. You can keep giving it other work in its home conversation.
4. **Review.** In the inspector on the right, read the diff of the whole branch, run the project's checks, and have it open the page in the built-in browser. Merge when you are satisfied.

Next, let the agent stay on call: [what an agent can be set to do](docs/ARCHITECTURE.md#智能体与委派) (Chinese) · [connect an issue source](docs/GETTING-STARTED.en.md#task-sources) · [connect a chat platform](docs/GETTING-STARTED.en.md#let-colleagues-ask-on-slack-feishu-or-dingtalk) · [WeChat remote](docs/MOBILE.md#个人微信远程) (Chinese).

Other setup: [add accounts](docs/GETTING-STARTED.en.md#multiple-accounts) · [connect your phone](docs/GETTING-STARTED.en.md#on-your-phone) · [use a coding plan or custom endpoint](docs/GETTING-STARTED.en.md#model-providers) · [connect OpenClaw](docs/OPENCLAW.md) (Chinese). In the app it is also under Help → User guide.

Routines, scheduled sends, automation and chat-platform answers only run while the computer is awake; the coffee cup in the status bar keeps it awake.

## Supported agents

Twenty-three: Claude Code, Codex, Cursor, OpenCode, Pi, DeepSeek Harness, Antigravity, ZCode, Kimi Code, Gemini CLI, CodeBuddy, CodeArts, TRAE CLI, omp, Hermes Agent, WorkBuddy, MiniMax Code, Qoder (Global), Qoder CN, Kiro CLI, Doubao, SenseTime Raccoon and OpenClaw. Use whichever you have installed; any of them can be an agent's engine, hand off to another, and be delegated to with `@`.

<details>
<summary><b>Each agent's permission modes and what it supports</b></summary>

| Agent | Common permission modes | Plan approval | Read-only delegation | Routines / scheduling | Account switching |
|---|---|:-:|:-:|:-:|:-:|
| [**Claude Code**](https://github.com/anthropics/claude-code) | Ask each time · Accept edits · Plan · Automatic | ✓ | ✓ | ✓ | ✓ |
| [**Codex**](https://github.com/openai/codex) | Ask each time · Automatic · Plan · Read only | ✓ | ✓ | ✓ | ✓ |
| [**Cursor**](https://cursor.com/cli) | Agent · Plan · Ask | ✓ | ✓ | — | — |
| [**OpenCode**](https://opencode.ai) | Build · Automatic · Plan · Read only | — | ✓ | ✓ | — |
| [**Pi**](https://pi.dev) | Default · Automatic · Plan · Read only | ✓ | ✓ | ✓ | — |
| [**DeepSeek Harness**](docs/DEEPSEEK.md) | Default · Automatic · Plan · Read only | ✓ | ✓ | ✓ | — |
| [**Antigravity**](docs/ANTIGRAVITY.md) | Default · Auto Edit | — | — | — | ✓ |
| [**ZCode**](docs/ZCODE.md) | Ask before changes · Edit freely · Plan · Autonomous · Read only | ✓ | ✓ | ✓ | — |
| [**Kimi Code**](docs/KIMI.md) (Node.js 2.3.2+) | Default · Plan · Auto | ✓ | ✓ | ✓ | — |
| [**Gemini CLI**](docs/GEMINI.md) (0.66.0+) | Default · Auto Edit · Plan | ✓ | — | ✓ | — |
| [**CodeBuddy**](docs/CODEBUDDY.md) | Always Ask · Accept Edits · Plan · Auto | ✓ | — | ✓ | ✓ |
| [**CodeArts**](docs/CODEARTS.md) | Build · Automatic · Plan · Read only | — | ✓ | ✓ | — |
| [**TRAE CLI**](docs/TRAE.md) (2.0, 0.217.0+) | Workspace Edit · Plan · Auto | ✓ | — | ✓ | — |
| [**omp**](docs/OMP.md) (18.12.6+) | Default · Automatic · Plan · Read only | ✓ | ✓ | ✓ | — |
| [**Hermes Agent**](docs/HERMES.md) (0.23+) | Default · Accept Edits · Don't Ask | — | — | ✓ | — |
| [**WorkBuddy**](docs/WORKBUDDY.md) | Always Ask · Accept Edits · Plan · Auto | ✓ | — | ✓ | ✓ |
| [**MiniMax Code**](docs/MINIMAX-CODE.md) | Ask · Auto · Full access | — | — | — | — |
| [**Qoder (Global)**](docs/QODER.md) | Default · Accept Edits · Auto | — | — | ✓ | ✓ |
| [**Qoder CN**](docs/QODER.md) | Default · Accept Edits · Auto | — | — | ✓ | ✓ |
| [**Kiro CLI**](docs/KIRO.md) (3.0+) | Supervised · Autopilot | — | ✓ | ✓ | — |
| **Doubao** | Always ask · Ask when risky · Allow all | — | — | — | — |
| **SenseTime Raccoon** | Default · Any files · Full access | — | — | — | — |
| [**OpenClaw**](docs/OPENCLAW.md) | Gateway default | — | — | — | — |

- An agent marked — for read-only delegation can only be delegated work that may change code.
- In conversations you run yourself, Allow everything is never selected by default. Unattended runs such as routines and scheduled sends always allow everything: they ask nothing, so a run can finish on its own.
- ZCode uses the desktop app (installed where its installer puts it; no command needed) or `zcode-app-cli`; Antigravity is downloaded under Settings → External agents. That page also lists agent CLIs Antumi recognises but does not drive yet.
- How each agent is connected is in [Architecture](docs/ARCHITECTURE.md) (Chinese) and [Adding a new Agent](docs/ADDING-AN-AGENT.en.md).

You can also skip the official account: under Settings → Model providers, connect a coding plan such as Volcengine Ark, Zhipu or Kimi, or a custom endpoint, and import an existing CC Switch setup as it is. Cursor cannot use a provider. Using a subscription account through a proxy may break its terms and get the account banned; see the [user guide](docs/GETTING-STARTED.en.md#model-providers).

</details>

## Also included

| | |
|---|---|
| **Phone app** | On an Android or HarmonyOS phone, read conversations, answer requests, send messages and files, create and start tasks; on Android, also handle work your agents handed out from the Agents screen. Agents still run on the computer. Off the same Wi‑Fi, go through Tailscale or your own server. [Docs](docs/GETTING-STARTED.en.md#on-your-phone) |
| **WeChat remote** | Message an agent from personal WeChat: it lands in the agent's home conversation, and its replies and routine results come back to WeChat. [Docs](docs/MOBILE.md#个人微信远程) (Chinese) |
| **Scheduling** | Hold a message, a task or a plan approval until quota resets or a set time. [Docs](docs/GETTING-STARTED.en.md#scheduling-send-when-quota-resets-or-at-a-set-time) |
| **Split view** | Hold ⌘ and click another conversation: implement on one side, read another agent's advice on the other. [Docs](docs/GETTING-STARTED.en.md#split-view-two-conversations-side-by-side) |
| **Files, terminal, browser** | Edit files, watch the dev server and check pages in the workspace. Agents can open pages and read the console themselves. Each panel can be dragged out into its own window. |
| **Helper and translation** | Select a passage and hand it to the helper to explain, or translate a reply into your language. A lightweight model does it, outside the main conversation's context. [Docs](docs/GETTING-STARTED.en.md#helper-and-translation) |
| **To-dos** | An agent records what you need to do later; tick items off in the inspector. The Overview lists them across conversations. [Docs](docs/ARCHITECTURE.md#待办) (Chinese) |
| **References and a knowledge base** | Type `@` to cite a file, a project or an earlier conversation. An agent can write notes into your Markdown or Obsidian vault. [Docs](docs/GETTING-STARTED.en.md#cross-conversation-references) |
| **Chat commands** | Save a prompt you use often as a command, and pin up to three above the composer to send with one click. |
| **Backend elsewhere** | Projects and agents in WSL, or on a Linux server: move the backend there under Settings → Workspace → Runtime location, and keep the interface on your machine. [WSL](docs/GETTING-STARTED.en.md#projects-and-agents-live-in-wsl-windows) · [Remote server](docs/REMOTE.md) (Chinese) |
| **Usage** | Totals over a period, and an estimate of when quota runs out. [Docs](docs/USAGE-ANALYTICS.md) |

Shortcuts you will use: <kbd>N</kbd> on the board to note a task, <kbd>⌘</kbd><kbd>K</kbd> to search, <kbd>⌘</kbd><kbd>E</kbd> / <kbd>⌘</kbd><kbd>J</kbd> / <kbd>⌘</kbd><kbd>L</kbd> for files, the terminal and the browser. All can be changed under Settings → Keyboard shortcuts.

## Where your data lives

- **All on your computer.** Tasks, conversations and settings are kept in `~/.antumi/`. The backend listens only on `127.0.0.1` and needs this machine's token to connect; only when you turn on phone access does it open a second port, for paired phones.
- **Secrets are kept apart.** Task source tokens are stored in a file with mode 600 and handed only to their own source, never back to the interface and never to an agent.
- **Phone to computer is end-to-end encrypted.** Through your own relay server, the server only forwards ciphertext it cannot read.
- **The agent in team chat is read-only by default.** It can read only files in the projects you picked that `.gitignore` does not exclude, and nothing else on this computer. Only on a connection you set to Open does it act with its own permissions.
- **You decide how far an agent may go.** Permission modes are set per agent, and only you can answer what needs your approval, for delegated members too.

Details are in [Architecture](docs/ARCHITECTURE.md), [Phone app](docs/MOBILE.md) and [Chat platforms](docs/CHANNELS.md#信任模型) (all Chinese).

## FAQ

<details>
<summary><b>How is an agent different from just opening a Claude Code conversation?</b></summary>

The same CLI runs underneath. An agent adds a fixed identity: its instructions, model, skills, MCP servers, permissions and memory are kept together and brought to every start. It has a home conversation you can always find, and it can take tasks, run on a schedule and sit on a chat platform. For a one-off question, a plain conversation is enough.

</details>

<details>
<summary><b>Is it safe to let it work while no one is watching?</b></summary>

How far it goes is the permission mode you give it. With no mode set, unattended runs such as routines allow everything; with any other mode, a step that needs approval stops and waits for you, and no one approves it for you. Read-only and Coordinates only are kept by its instructions. A chat-platform connection is locked down by default and can only read the projects you picked.

</details>

<details>
<summary><b>Do I need to buy an API or sign up for an account?</b></summary>

No. Antumi uses each agent CLI's own sign-in and subscription, and has no account of its own. Add a coding plan or custom endpoint under Settings → Model providers only if you want one.

</details>

<details>
<summary><b>Does it change my CLI's configuration? Can I still use it in a terminal?</b></summary>

Yes, as before. Extra accounts and providers are injected as environment variables each time an agent starts; the agent's own configuration is left alone. A conversation half done in a terminal can be imported into Antumi and continued.

</details>

<details>
<summary><b>Do agents stop when I close the window?</b></summary>

No. Agents run in a background process, and closing the window does not interrupt them. A sleeping computer does: routines, scheduled sends, automation and chat-platform answers all need it awake.

</details>

<details>
<summary><b>Does it work with WSL or a remote Linux machine?</b></summary>

Yes. Under Settings → Workspace → Runtime location, move the backend into a WSL distribution or onto a Linux server; tasks, conversations and agents then run there, and the interface stays on your machine. A remote server is reached over SSH, and Antumi installs Node there if it is missing; WSL is offered only in the Windows app. See [WSL](docs/GETTING-STARTED.en.md#projects-and-agents-live-in-wsl-windows) and [Remote server](docs/REMOTE.md) (Chinese).

</details>

<details>
<summary><b>How do I run it from source?</b></summary>

You need Node ≥ 22.14 and pnpm 12.

```bash
git clone https://github.com/flyhero/antumi.git
cd antumi
pnpm install
ANTUMI_HOME=~/.antumi-demo pnpm dev
```

`ANTUMI_HOME` points at a test directory so your real data stays untouched. Packaging steps are in [Releasing](docs/RELEASING.md).

</details>

## Community & Support

<table>
  <tr>
    <th>WeChat group</th>
    <th>Personal WeChat · Mr.Wang</th>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/assets/wechat-group.jpg" alt="Antumi WeChat group" width="200" />
    </td>
    <td align="center">
      <img src="packages/desktop/src/renderer/src/assets/wechat-contact.jpg" alt="Mr.Wang’s personal WeChat QR code" width="260" />
    </td>
  </tr>
  <tr>
    <td align="center"><sub>Scan to join for tips, feedback, and updates.</sub></td>
    <td align="center"><sub>Scan to add me on WeChat. Please mention why you’re reaching out.</sub></td>
  </tr>
</table>

- If something feels awkward, or you want another agent connected, open an [issue](https://github.com/flyhero/antumi/issues).
- Thanks to the [LINUX DO](https://linux.do) and [V2EX](https://www.v2ex.com) communities for their support.

## Sponsor

Antumi is free and open source. If it helps you, consider sponsoring it. Sponsorship goes to Antumi's ongoing development, including relay services, plus development and certificates on every platform.

### Thanks to our sponsors

- **Financial support** — [聚天地之灵气](https://github.com/dashangxue), [侯明汕](https://aircompressor.work), 云, 深山鹧鸪, 铭川Milo, 小纽扣, and [Bone](https://github.com/Bone111)
- **Relay service support** — [urzeye](https://github.com/urzeye)

<table>
  <tr>
    <th>WeChat Reward</th>
    <th>Alipay</th>
  </tr>
  <tr>
    <td align="center">
      <img src="packages/desktop/src/renderer/src/assets/sponsor-wechat.jpg" alt="Antumi WeChat reward QR code" width="200" />
    </td>
    <td align="center">
      <img src="packages/desktop/src/renderer/src/assets/sponsor-alipay.jpg" alt="Antumi Alipay QR code" width="200" />
    </td>
  </tr>
</table>

Leave your nickname or GitHub username in the note and you will be thanked here.

## Contributing

Antumi keeps getting better as more people join in. You are welcome to help improve it, even if it is just opening an [issue](https://github.com/flyhero/antumi/issues) or fixing a line in the docs; have a look at [Contributing](CONTRIBUTING.md) before you start. We hope to see you among the contributors.

<a href="https://github.com/flyhero/antumi/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=flyhero/antumi" alt="Antumi contributors" />
</a>

## License

Antumi is open source under [AGPL-3.0-only](LICENSE). The plugin SDK (`packages/plugin-sdk`) is [MIT](packages/plugin-sdk/LICENSE), so plugins can use any license. Every version released before the switch, phone apps included, remains Apache-2.0. The Antumi name and icons are not licensed with the code; see the [trademark policy](TRADEMARK.md).

## Star history

<a href="https://www.star-history.com/?repos=flyhero%2Fantumi&amp;type=date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=flyhero/antumi&amp;type=date&amp;theme=dark" />
    <img src="https://api.star-history.com/chart?repos=flyhero/antumi&amp;type=date" alt="GitHub stars for Antumi over time" />
  </picture>
</a>
