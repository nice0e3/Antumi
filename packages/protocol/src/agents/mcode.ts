import type { AgentDescriptor } from './agent-descriptor'

const install = 'npm install -g @minimax-ai/code'
export const mcode: AgentDescriptor = {
  label: 'MiniMax Code',
  cli: 'mcode',
  setup: 'account',
  modes: {
    ask: { label: '询问', description: '按 MiniMax Code 的默认规则请求批准' },
    auto: { label: '自动', description: '由 MiniMax Code 自动判断工具请求' },
    bypass: { label: '全部放行', description: '运行工具时跳过审批' }
  },
  startModes: ['ask', 'auto'],
  defaultStartMode: 'ask',
  discussionMode: 'ask',
  readOnlyMode: 'ask',
  capabilities: { isolatedHistory: 'agent', keepsOwnMemory: true, readOnly: false, unattended: false, bypass: true, autoMode: true, pathMentions: false, optionsWhileBusy: false, skills: false, userMcp: true, modelProviders: [], accounts: false },
  environment: {
    role: '通过 mcode acp 运行本机的 MiniMax Code。',
    install, verifyNativeModels: true,
    signIn: '在终端运行 mcode login，或在 MiniMax Code 中配置模型服务商'
  },
  usageWhere: '在 MiniMax Code 中查看',
  translations: { en: {
    modes: {
      ask: { label: 'Ask', description: 'Use MiniMax Code’s default tool approval rules' },
      auto: { label: 'Auto', description: 'Let MiniMax Code decide which tool calls need approval' },
      bypass: { label: 'Full access', description: 'Run tools without asking for approval' }
    },
    environment: { role: 'Runs the local MiniMax Code CLI through mcode acp.', install, verifyNativeModels: true, signIn: 'Run mcode login or configure a provider in MiniMax Code' },
    usageWhere: 'Check in MiniMax Code'
  } }
}
