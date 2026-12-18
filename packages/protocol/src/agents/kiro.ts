import type { AgentDescriptor } from './agent-descriptor'

// Kiro CLI V3 (`kiro-cli acp --agent-engine=v3`) controls tool approval via its `autopilot` config
// option (`off` = Supervised, `on` = Autopilot), separate from workflow agent modes (`vibe`, `spec`,
// `plan`, etc.). V3 ACP rejects V2's `--trust-all-tools` flag, so full bypass is not claimed.
// Read-only stages lock `autopilot` to `off` while Antumi automatically denies file-write and
// non-read-only shell permission requests over ACP (including `_meta.kiro.consent`).
export const kiro: AgentDescriptor = {
  label: 'Kiro CLI',
  cli: 'kiro-cli',
  setup: 'account',
  modes: {
    ask: { label: '监督确认', description: '修改文件或执行受限操作前先询问（Supervised）' },
    acceptEdits: { label: '自动执行', description: '自动批准文件修改与常规工具，受限操作仍遵循 Kiro 权限规则（Autopilot）' }
  },
  startModes: ['ask', 'acceptEdits'],
  defaultStartMode: 'ask',
  discussionMode: 'ask',
  readOnlyMode: 'ask',
  windowsPathDirs: ['Kiro-Cli'],
  quickModels: [/haiku/, /qwen/, /minimax/, /deepseek/],
  capabilities: { isolatedHistory: 'agent', keepsOwnMemory: true,
    unattended: true,
    bypass: false,
    autoMode: false,
    pathMentions: false,
    optionsWhileBusy: false,
    skills: false,
    userMcp: true,
    modelProviders: [],
    accounts: false
  },
  environment: {
    role: '聊天界面以 `kiro-cli acp --agent-engine=v3` 运行 Kiro CLI。',
    install: "macOS / Linux：curl -fsSL https://cli.kiro.dev/install | bash  ·  Windows（PowerShell）：irm 'https://cli.kiro.dev/install.ps1' | iex",
    signIn: '在终端里运行 kiro-cli login',
    outdated: { status: '版本过旧', hint: '，请升级 Kiro CLI 到 3.0.0 及以上版本以支持 ACP v3' }
  },
  usageWhere: '在 kiro.dev 账号或 Kiro 会话内运行 /usage 查看',
  translations: {
    en: {
      modes: {
        ask: { label: 'Supervised', description: 'Ask for approval before file changes and restricted actions' },
        acceptEdits: { label: 'Autopilot', description: 'Approve file edits and routine tools; restricted actions still follow Kiro permission rules' }
      },
      environment: {
        role: 'Runs Kiro CLI with `kiro-cli acp --agent-engine=v3` in chat.',
        install: "macOS / Linux: curl -fsSL https://cli.kiro.dev/install | bash  ·  Windows (PowerShell): irm 'https://cli.kiro.dev/install.ps1' | iex",
        signIn: 'Run kiro-cli login in a terminal',
        outdated: { status: 'Outdated version', hint: '; upgrade Kiro CLI to 3.0.0 or later for ACP v3 support' }
      },
      usageWhere: 'Check in your kiro.dev account or run /usage in Kiro'
    }
  }
}
