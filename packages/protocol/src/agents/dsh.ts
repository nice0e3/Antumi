import type { AgentDescriptor } from './agent-descriptor'

const install = 'npm install -g @deepseek-ai/dsh'

export const dsh: AgentDescriptor = {
  label: 'DeepSeek Harness',
  cli: 'dsh',
  setup: 'provider',
  modes: {
    'workspace-write': { label: '工作区内修改', description: '在项目沙箱内编辑和运行命令；扩大权限前先问你' },
    auto: { label: '自动审查', description: '由 DeepSeek Harness 自动审查工具操作' },
    plan: { label: '规划', description: '只读探索并提交计划，你批准后才执行' },
    'read-only': { label: '仅可查看', description: '只读和搜索文件，拒绝修改及有副作用的工具' },
    'danger-full-access': { label: '完全权限', description: '不限制文件访问，也不请求工具审批' }
  },
  startModes: ['workspace-write', 'read-only', 'plan'],
  defaultStartMode: 'workspace-write',
  discussionMode: 'read-only',
  bypassWithReferences: false,
  bypassMode: 'danger-full-access',
  legacyPermissionModes: { ask: 'workspace-write', acceptEdits: null, readOnly: 'read-only', bypass: 'danger-full-access' },
  runtimeAutoMode: true,
  unattendedModes: ['workspace-write'],
  modelIdLabel: (id) => {
    try {
      const parts: unknown = JSON.parse(id)
      if (Array.isArray(parts) && parts.length === 2 && typeof parts[0] === 'string' && typeof parts[1] === 'string') return parts[1]
    } catch { /* Older records can contain a plain model ID. */ }
    return id
  },
  readOnlyMode: 'read-only',
  // Its ACP bridge commits whole assistant blocks without stream timing, so TPS cannot be measured
  // yet; leave turnMetrics out rather than show an unavailable metric on every request.
  capabilities: { isolatedHistory: 'agent', unattended: true, bypass: true, autoMode: false, pathMentions: false, optionsWhileBusy: false, skills: true, userMcp: true, modelProviders: ['openai-chat', 'openai-responses', 'anthropic'], accounts: false, managedSteer: true },
  environment: {
    role: '通过 Antumi 专用 profile 运行；首次使用时准备随应用提供的运行时插件。',
    install,
    verifyNativeModels: true,
    signIn: '在 DSH 中配置模型服务商，或在 Antumi 的服务商设置中添加 API Key'
  },
  usageWhere: '在所用模型服务商处查看',
  translations: { en: {
    modes: {
      'workspace-write': { label: 'Workspace Write', description: 'Edit and run commands in project sandboxes; ask before widening permissions' },
      auto: { label: 'Auto', description: 'Review tool actions using DeepSeek Harness Auto' },
      plan: { label: 'Plan', description: 'Explore read-only and submit a plan; execute after approval' },
      'read-only': { label: 'Read Only', description: 'Read and search files; refuse edits and tools with side effects' },
      'danger-full-access': { label: 'Full access', description: 'Unrestricted file access without tool approval prompts' }
    },
    environment: {
      role: 'Runs in an Antumi profile; prepares the bundled runtime plugin on first use.',
      install,
      verifyNativeModels: true,
      signIn: 'Configure a model provider in DSH, or add an API key in Antumi provider settings'
    },
    usageWhere: 'Check with your model provider'
  } }
}
