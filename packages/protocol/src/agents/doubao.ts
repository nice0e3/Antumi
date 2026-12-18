import type { AgentDescriptor } from './agent-descriptor'

const install = 'npm install -g @bytedance/doubao-cli'

// Doubao CLI (`doubao acp serve`). Its permission setting (_permissions) is Always ask, Ask when
// risky or Allow all; its Plan mode is left out, as approving a plan there takes a reply of its own.
export const doubao: AgentDescriptor = {
  label: '豆包',
  cli: 'doubao',
  setup: 'account',
  modes: {
    ask: { label: '始终询问', description: '运行工具前先询问' },
    auto: { label: '有风险时询问', description: '命令和文件修改由豆包判断有风险时才询问，其他工具运行前询问' },
    bypass: { label: '全部放行', description: '运行工具时跳过审批' }
  },
  startModes: ['ask', 'auto'],
  defaultStartMode: 'ask',
  discussionMode: 'ask',
  readOnlyMode: 'ask',
  capabilities: { readOnly: false, unattended: false, bypass: true, autoMode: true, pathMentions: false, optionsWhileBusy: false, skills: false, userMcp: false, modelProviders: [], accounts: false },
  environment: {
    role: '通过 doubao acp serve 运行本机的豆包 CLI。',
    install,
    verifyNativeModels: true,
    signIn: '在终端运行 doubao login'
  },
  usageWhere: '在豆包中查看',
  proxyPolicy: 'noProxy',
  translations: {
    en: {
      label: 'Doubao',
      modes: {
        ask: { label: 'Always ask', description: 'Ask before running a tool' },
        auto: { label: 'Ask when risky', description: 'Commands and file edits ask only when Doubao finds them risky; other tools ask first' },
        bypass: { label: 'Allow all', description: 'Run tools without asking for approval' }
      },
      environment: { role: 'Runs the local Doubao CLI through doubao acp serve.', install, verifyNativeModels: true, signIn: 'Run doubao login in a terminal' },
      usageWhere: 'Check in Doubao'
    }
  }
}
