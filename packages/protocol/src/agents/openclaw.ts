import type { AgentDescriptor } from './agent-descriptor'

const install = 'npm install -g openclaw@latest'

export const openclaw: AgentDescriptor = {
  label: 'OpenClaw',
  clientRead: 'agent-openclaw',
  cli: 'openclaw',
  setup: 'account',
  modes: {
    ask: { label: 'Gateway 默认', description: '沿用 OpenClaw 的工具权限。仅当 Gateway 请求批准命令时才询问' }
  },
  startModes: ['ask'],
  defaultStartMode: 'ask',
  discussionMode: 'ask',
  readOnlyMode: 'ask',
  capabilities: { keepsOwnMemory: true, readOnly: false, unattended: false, bypass: false, autoMode: false, pathMentions: false, optionsWhileBusy: false, skills: false, userMcp: false, antumiMcp: false, modelProviders: [], accounts: false },
  environment: {
    role: '通过 openclaw acp 连接已配置的 Gateway，沿用它的模型和工具权限。',
    install,
    signIn: '请先在 OpenClaw 中配置模型并启动本机 Gateway，用 openclaw gateway status 检查连接'
  },
  usageWhere: '在 OpenClaw 或模型服务商控制台查看',
  translations: { en: {
    modes: {
      ask: { label: 'Gateway default', description: 'Use OpenClaw’s tool policy. Only ask when the Gateway requests command approval' }
    },
    environment: {
      role: 'Runs openclaw acp with the model and tool permissions of your configured Gateway.',
      install,
      signIn: 'Configure a model in OpenClaw, start the local Gateway and check the connection with openclaw gateway status'
    },
    usageWhere: 'Check in OpenClaw or the model provider’s console'
  } }
}
