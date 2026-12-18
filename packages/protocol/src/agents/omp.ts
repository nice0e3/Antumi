import type { AgentDescriptor } from './agent-descriptor'

// omp (oh-my-pi) runs under `omp acp` with nothing asked by omp itself: every mode is Antumi's,
// held by the extension it loads into omp (core agents/omp/omp-extension.ts). ask asks in the chat
// through the extension; acceptEdits, plan and readOnly refuse rather than ask, so acceptEdits also
// serves runs with nobody to answer.
export const omp: AgentDescriptor = {
  translations: { en: {
    modes: {
      ask: { label: 'Default', description: 'Reading and searching run freely; edits, commands that change things and other tools ask first' },
      acceptEdits: { label: 'Automatic', description: 'Edit and run commands in the project; edits to files outside it are refused, not asked' },
      plan: { label: 'Plan', description: 'Read code and propose a plan; execute after your approval' },
      readOnly: { label: 'Read only', description: 'Read and search files; edits and commands that change things are refused, not asked' },
      bypass: { label: 'Allow everything', description: 'Nothing asked, whatever the project' }
    },
    environment: {
      role: 'Runs with `omp acp` in chat. Other Agents can be used without it.',
      install: 'curl -fsSL https://omp.sh/install | sh (or brew install can1357/tap/omp)',
      signIn: 'Run omp in a terminal and use /login, or set your model provider API key',
      outdated: { status: 'Requires omp 18.12.6', hint: ', version 18.12.6 or later' }
    },
    usageWhere: 'Check with your model provider'
  } },
  label: 'omp',
  cli: 'omp',
  instructionDelivery: 'system-append',
  setup: 'provider',
  modes: {
    ask: { label: '默认', description: '读和搜索直接运行；改文件、会改东西的命令和其他工具先问你' },
    acceptEdits: { label: '自动', description: '在项目里自由修改、运行命令；改项目外的文件直接拒绝，不会停下来问' },
    plan: { label: '规划', description: '只读代码、给出计划，你确认后才动手' },
    readOnly: { label: '只读', description: '只能读和搜索文件；改文件和会改东西的命令直接拒绝，不会问' },
    bypass: { label: '全部放行', description: '什么都不问，项目外也照样改' }
  },
  startModes: ['ask', 'acceptEdits', 'plan', 'readOnly'],
  defaultStartMode: 'ask',
  discussionMode: 'readOnly',
  readOnlyMode: 'readOnly',
  capabilities: { isolatedHistory: 'agent', keepsOwnMemory: true, unattended: true, bypass: true, autoMode: false, pathMentions: false, optionsWhileBusy: false, skills: true, userMcp: true, modelProviders: [], accounts: false, managedSteer: true, turnMetrics: { tps: true } },
  environment: {
    role: '聊天界面以 `omp acp` 运行它；没装也可以使用其他 Agent。',
    install: 'curl -fsSL https://omp.sh/install | sh（或 brew install can1357/tap/omp）',
    signIn: '在终端运行 omp，用 /login 登录模型服务商，或设置服务商的 API key',
    outdated: { status: '需要 omp 18.12.6', hint: '，并使用 18.12.6 以上版本' }
  },
  usageWhere: '在所用模型服务商处查看'
}
