import type { AgentDescriptor } from './agent-descriptor'
import { CURSOR_PRICES } from './model-prices'

// Antumi's modes carry Cursor's own names: ask is its Agent mode, readOnly its Ask mode.
// Auto and bypass are Cursor CLI --auto-review / --force: process launch flags, not ACP session modes.
export const cursor: AgentDescriptor = {
  translations: { en: {
    modes: {
      ask: { label: 'Agent', description: 'Native Cursor Agent mode, using approval choices from its CLI' },
      plan: { label: 'Plan', description: 'Explore code and plan first; execute after approval' },
      readOnly: { label: 'Ask', description: 'Native Cursor Ask mode for questions and code understanding' },
      auto: { label: 'Auto-review', description: 'A Cursor classifier runs safe tool calls and asks about the rest (Cursor CLI --auto-review); switching restarts the session process' },
      bypass: { label: 'Allow everything', description: 'Run Everything: runs tool calls without asking unless explicitly denied (Cursor CLI --force); switching restarts the session process' }
    },
    nativePlanRun: { hint: 'Execute in native Cursor Agent mode' },
    environment: { role: 'Runs Cursor CLI in ACP mode. The Cursor editor alone cannot execute tasks.', install: 'Install the latest Cursor CLI from cursor.com/docs/cli/installation', signIn: 'Run agent login in a terminal', outdated: { status: 'Upgrade required for ACP', hint: ', using a version that supports ACP' } },
    usageWhere: 'View in Cursor usage settings'
  } },
  label: 'Cursor',
  cli: 'agent',
  setup: 'account',
  modes: {
    ask: { label: 'Agent', description: 'Cursor 原生 Agent 模式，审批按 CLI 提供的选项处理' },
    plan: { label: 'Plan', description: '先探索代码并制定计划，确认后执行' },
    readOnly: { label: 'Ask', description: 'Cursor 原生 Ask 模式，用于提问和理解代码' },
    auto: { label: '自动审核', description: 'Cursor 的分类器自动放行安全的工具调用，其余仍会询问（Cursor CLI --auto-review）；切换会重启会话进程' },
    bypass: { label: '全部放行', description: '工具调用不再询问，明确禁止的除外（Cursor CLI --force）；切换会重启会话进程' }
  },
  startModes: ['ask', 'plan', 'readOnly', 'auto'],
  defaultStartMode: 'ask',
  discussionMode: 'readOnly',
  readOnlyMode: 'readOnly',
  capabilities: { keepsOwnMemory: true, unattended: false, bypass: true, autoMode: true, pathMentions: false, optionsWhileBusy: false, skills: true, userMcp: true, modelProviders: [], accounts: false },
  nativePlanRun: { hint: '使用 Cursor 原生 Agent 模式执行' },
  environment: {
    role: '聊天界面以 Cursor CLI 的 ACP 模式运行它；仅安装 Cursor 编辑器还不能执行任务。',
    install: '按照 cursor.com/docs/cli/installation 安装最新 Cursor CLI',
    signIn: '在终端里运行 agent login',
    outdated: { status: '需要升级以支持 ACP', hint: '，并使用支持 ACP 的版本' }
  },
  usageWhere: '在 Cursor 的用量设置里查看',
  resetTracker: 'cursor',
  windowsPathDirs: ['cursor-agent'],
  quickModels: [/flash/, /haiku/, /nano/, /mini/],
  prices: CURSOR_PRICES
}
