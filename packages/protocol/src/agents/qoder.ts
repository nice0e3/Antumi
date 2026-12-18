import type { AgentDescriptor } from './agent-descriptor'

// Qoder CLI's native ACP modes shared by both Global (`qoder --acp`) and China (`qodercn --acp`)
// editions. `dontAsk` refuses unapproved tools based on user rules rather than a read-only sandbox
// and Qoder ACP exposes no native plan mode, so neither `plan` nor `readOnly` is claimed.
const ZH_MODES: AgentDescriptor['modes'] = {
  ask: { label: '询问', description: '按 Qoder 的默认规则在执行敏感工具前先询问' },
  acceptEdits: { label: '自动接受编辑', description: '编辑文件不再询问，其他操作仍会询问' },
  auto: { label: '自动审查', description: '由安全分类器自动放行或拦截工具调用' },
  bypass: { label: '全部放行', description: '所有工具直接运行，不再询问' }
}

const EN_MODES: AgentDescriptor['modes'] = {
  ask: { label: 'Default', description: 'Prompt for approval before running restricted tools' },
  acceptEdits: { label: 'Accept Edits', description: 'Auto-approve file edits; other actions still ask' },
  auto: { label: 'Auto', description: 'Auto-approve or block actions via Qoder’s safety classifier' },
  bypass: { label: 'Bypass Permissions', description: 'Auto-approve every tool without prompting' }
}

const SHARED = {
  setup: 'account',
  modes: ZH_MODES,
  startModes: ['ask', 'acceptEdits', 'auto'],
  defaultStartMode: 'ask',
  discussionMode: 'ask',
  readOnlyMode: 'ask',
  unattendedModes: ['auto'],
  capabilities: {
    isolatedHistory: 'account',
    readOnly: false,
    unattended: true,
    bypass: true,
    autoMode: true,
    pathMentions: false,
    optionsWhileBusy: false,
    skills: true,
    userMcp: true,
    modelProviders: [],
    accounts: true
  }
} as const satisfies Omit<AgentDescriptor, 'label' | 'cli' | 'environment' | 'usageWhere' | 'translations' | 'proxyPolicy'>

export const qoder: AgentDescriptor = {
  ...SHARED,
  label: 'Qoder（国际版）',
  cli: 'qoder',
  environment: {
    role: '聊天界面以 `qoder --acp` 运行 Qoder 国际版。',
    install: 'macOS / Linux：curl -fsSL https://qoder.com/install | bash  ·  Windows（PowerShell）：irm https://qoder.com/install.ps1 | iex',
    signIn: '在终端里运行 qoder login'
  },
  usageWhere: '在 qoder.com 账号里查看',
  translations: {
    en: {
      label: 'Qoder (Global)',
      modes: EN_MODES,
      environment: {
        role: 'Runs Qoder Global with `qoder --acp` in chat.',
        install: 'macOS / Linux: curl -fsSL https://qoder.com/install | bash  ·  Windows (PowerShell): irm https://qoder.com/install.ps1 | iex',
        signIn: 'Run qoder login in a terminal'
      },
      usageWhere: 'Check in your qoder.com account'
    }
  }
}

export const qodercn: AgentDescriptor = {
  ...SHARED,
  label: 'Qoder CN（国内版）',
  cli: 'qodercn',
  proxyPolicy: 'noProxy',
  environment: {
    role: '聊天界面以 `qodercn --acp` 运行 Qoder CN（国内版）。',
    install: 'macOS / Linux：curl -fsSL https://qoder.com.cn/install | bash  ·  Windows（PowerShell）：irm https://qoder.com.cn/install.ps1 | iex',
    signIn: '在终端里运行 qodercn login'
  },
  usageWhere: '在 qoder.com.cn 账号里查看',
  translations: {
    en: {
      label: 'Qoder CN',
      modes: EN_MODES,
      environment: {
        role: 'Runs Qoder CN with `qodercn --acp` in chat.',
        install: 'macOS / Linux: curl -fsSL https://qoder.com.cn/install | bash  ·  Windows (PowerShell): irm https://qoder.com.cn/install.ps1 | iex',
        signIn: 'Run qodercn login in a terminal'
      },
      usageWhere: 'Check in your qoder.com.cn account'
    }
  }
}
