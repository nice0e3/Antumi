import type { AgentDescriptor } from './agent-descriptor'

// Hermes Agent's native ACP modes are edit-approval policies; it has no plan mode and no bypass
// (dangerous commands and sensitive paths always ask). Nor can it be held read-only: in every mode
// it runs a command it does not judge dangerous without asking, so Antumi never sees it.
export const hermes: AgentDescriptor = {
  translations: { en: {
    modes: {
      ask: { label: 'Default', description: 'Hermes asks before edits and dangerous commands' },
      acceptEdits: { label: 'Accept Edits', description: 'Workspace and temp-dir edits are auto-allowed; sensitive paths still ask' },
      auto: { label: "Don't Ask", description: 'File edits auto-allowed for this session; sensitive paths and dangerous commands still ask' }
    },
    environment: {
      role: 'Runs with `hermes acp` in chat, on the provider credentials configured in Hermes, or on the provider picked in Antumi.',
      install: 'Install Hermes Agent: run the install script at the top of github.com/NousResearch/hermes-agent',
      signIn: 'Run `hermes model` in a terminal to configure providers and models',
      outdated: { status: 'Requires Hermes Agent ≥0.23', hint: ', version 0.23 or later' }
    },
    usageWhere: 'Check the provider console Hermes runs on'
  } },
  label: 'Hermes Agent',
  cli: 'hermes',
  setup: 'account',
  modes: {
    ask: { label: '默认', description: '编辑前与危险命令前询问' },
    acceptEdits: { label: '自动接受编辑', description: '工作区与临时目录的编辑自动放行，敏感路径仍询问' },
    auto: { label: '不询问', description: '本会话文件编辑自动放行，敏感路径与危险命令仍询问' }
  },
  startModes: ['ask', 'acceptEdits', 'auto'],
  defaultStartMode: 'ask',
  discussionMode: 'ask',
  readOnlyMode: 'ask',
  unattendedModes: ['auto'],
  capabilities: { isolatedHistory: 'agent', keepsOwnMemory: true, readOnly: false, unattended: true, bypass: false, autoMode: true, pathMentions: false, optionsWhileBusy: false, skills: false, userMcp: true, modelProviders: ['openai-chat', 'anthropic'], accounts: false, turnMetrics: { tps: true } },
  environment: {
    role: '聊天界面以 `hermes acp` 运行它；默认使用 Hermes 已配置的模型服务商凭证，在 Antumi 里选了服务商时改用那个。',
    install: '安装 Hermes Agent：见 github.com/NousResearch/hermes-agent 顶部安装脚本',
    signIn: '在终端里运行 hermes model 配置服务商与模型',
    outdated: { status: '需要 Hermes Agent ≥0.23', hint: '，并使用 0.23 以上版本' }
  },
  usageWhere: '在 Hermes 运行的服务商控制台查看'
}
