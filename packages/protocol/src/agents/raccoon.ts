import type { AgentDescriptor } from './agent-descriptor'

// SenseTime Raccoon's agent engine (box-agent-acp), from its desktop app or PATH, through Antumi's
// bridge (raccoon-bridge-main.ts). Its permission modes are the session's permission_mode: default
// keeps it in the project and asks before going outside it or running a dangerous command,
// unrestricted_filesystem only asks for dangerous commands, and full_access asks nothing. It has no
// read-only mode.
export const raccoon: AgentDescriptor = {
  label: '小浣熊',
  cli: 'box-agent-acp',
  setup: 'account',
  modes: {
    ask: { label: '默认', description: '在项目里工作，访问项目以外的文件或执行危险命令前先询问' },
    auto: { label: '不限文件', description: '可访问任何文件，执行危险命令前仍先询问' },
    bypass: { label: '完全访问', description: '跳过所有权限检查' }
  },
  startModes: ['ask', 'auto'],
  defaultStartMode: 'ask',
  discussionMode: 'ask',
  readOnlyMode: 'ask',
  capabilities: { keepsOwnMemory: true, readOnly: false, unattended: false, bypass: true, autoMode: true, pathMentions: false, optionsWhileBusy: false, skills: false, userMcp: true, modelProviders: [], accounts: false },
  environment: {
    role: '运行商汤小浣熊桌面版自带的 box-agent，用小浣熊的登录和模型。',
    install: '安装商汤小浣熊桌面版（xiaohuanxiong.com）；Linux 上把 box-agent-acp 放进 PATH',
    verifyNativeModels: true,
    signIn: '打开商汤小浣熊桌面版并登录'
  },
  usageWhere: '在小浣熊中查看',
  proxyPolicy: 'noProxy',
  translations: {
    en: {
      label: 'SenseTime Raccoon',
      modes: {
        ask: { label: 'Default', description: 'Work in the project; ask before reaching files outside it or running a dangerous command' },
        auto: { label: 'Any files', description: 'Reach any file; still ask before a dangerous command' },
        bypass: { label: 'Full access', description: 'Skip every permission check' }
      },
      environment: {
        role: 'Runs the box-agent that comes with the SenseTime Raccoon desktop app, on Raccoon\'s sign-in and models.',
        install: 'Install the SenseTime Raccoon desktop app (xiaohuanxiong.com); on Linux, put box-agent-acp on PATH',
        verifyNativeModels: true,
        signIn: 'Open the SenseTime Raccoon desktop app and sign in'
      },
      usageWhere: 'Check in Raccoon'
    }
  }
}
