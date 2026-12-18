import type { AgentDescriptor } from './agent-descriptor'

// WorkBuddy is Tencent's office agent, built on CodeBuddy Code: the same `codebuddy --acp` runs it, the
// same five modes, on its own site (workbuddy.cn, or the international workbuddy.ai) and its own credits.
// The app's own bundle carries only a reduced build of that CLI, which starts for the desktop app alone
// (it takes its sign-in from the app over a local socket), so Antumi runs the published npm CLI instead
// and signs the account in in the browser (or with an API key of the edition): it never reads the
// app's encrypted sign-in.
export const workbuddy: AgentDescriptor = {
  translations: { en: {
    modes: {
      ask: { label: 'Always Ask', description: 'Ask before each tool’s first use' },
      acceptEdits: { label: 'Accept Edits', description: 'Edit files directly; other actions still ask' },
      plan: { label: 'Plan', description: 'Read code and propose a plan; execute after your approval' },
      auto: { label: 'Auto', description: 'An AI reviewer approves or blocks each action instead of asking' },
      dontAsk: { label: "Don't Ask", description: 'Deny actions that would require approval without prompting' },
      fullAccess: { label: 'Full Access', description: 'Skip all permission checks, including for dangerous commands' },
      bypass: { label: 'Bypass Permissions', description: 'Skip routine approvals. Dangerous commands may still require confirmation.' }
    },
    environment: {
      role: 'Runs with `codebuddy --acp` in chat, on WorkBuddy’s China or international site, with the WorkBuddy account you sign in to, so it spends that account’s credits, or on a model provider you add.',
      install: 'npm install -g @tencent-ai/codebuddy-code',
      signIn: 'Add an account in Settings → Accounts, pick the China or international site and sign in in the browser; an API key still works as another way'
    },
    usageWhere: 'Check your credits in the WorkBuddy console (workbuddy.cn or workbuddy.ai)',
    accountKeys: {
      editions: [{ id: 'china', label: 'China (workbuddy.cn)' }, { id: 'international', label: 'International (workbuddy.ai)' }],
      only: true,
      hint: 'Sign in in the browser as WorkBuddy’s own app does; or give an API key made in the console of the site. Antumi does not read the WorkBuddy app’s own sign-in.'
    }
  } },
  label: 'WorkBuddy',
  // The balance and, on the China site, the day's check-in, with a token the user gives an account (never one read from the app).
  accountCredits: { checkinEditions: ['china'] },
  accountBrowserSignIn: { editions: ['china', 'international'] },
  accountMedia: ['image', 'video'],
  accountPlugins: true,
  cli: 'codebuddy',
  setup: 'account',
  modes: {
    ask: { label: '每次询问', description: '每个工具第一次使用前先问你' },
    acceptEdits: { label: '自动接受编辑', description: '改文件不再问，其他操作仍会问' },
    plan: { label: '规划', description: '只读代码、给出计划，你确认后才动手' },
    auto: { label: '自动审查', description: '由 AI 审查每个操作并直接放行或拦下，不再问你' },
    dontAsk: { label: '不询问', description: '直接拒绝需要审批的操作，不弹出确认' },
    fullAccess: { label: '完全访问', description: '跳过所有权限检查，包括危险命令的确认' },
    bypass: { label: 'bypassPermissions', description: '危险命令仍可能需要确认' }
  },
  startModes: ['ask', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'fullAccess'],
  defaultStartMode: 'ask',
  discussionMode: 'plan',
  readOnlyMode: 'plan',
  // Its reviewer settles what would ask, so nothing waits on a person.
  unattendedModes: ['auto'],
  capabilities: { isolatedHistory: 'account', readOnly: false, unattended: true, bypass: true, autoMode: true, pathMentions: false, optionsWhileBusy: false, skills: true, userMcp: true, modelProviders: ['openai-chat'], accounts: true, managedSteer: true },
  environment: {
    role: '聊天界面以 `codebuddy --acp` 运行它，用的是你登录的 WorkBuddy 账号（国内版 workbuddy.cn 或国际版 workbuddy.ai），花的是这个账号的积分；也可以改用你在「设置 → 服务商」添加的服务商。',
    install: 'npm install -g @tencent-ai/codebuddy-code',
    signIn: '在 设置 → 账号 里添加账号，选国内版或国际版，在浏览器里登录；也可以改用 API Key'
  },
  usageWhere: '在 WorkBuddy 控制台（workbuddy.cn 或 workbuddy.ai）查看积分',
  accountKeys: {
    editions: [{ id: 'china', label: '国内版（workbuddy.cn）' }, { id: 'international', label: '国际版（workbuddy.ai）' }],
    only: true,
    hint: '在浏览器里登录，和 WorkBuddy 桌面应用一样；也可以用站点控制台创建的 API Key。Antumi 不读取 WorkBuddy 桌面应用自己的登录。'
  }
}
