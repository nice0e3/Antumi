import { z } from 'zod'
import type { AgentAdapter } from '../agent-adapter'
import type { AcpDialect } from '../acp/acp-dialect'
import { AcpDriver } from '../acp/acp-driver'

const ExecResult = z.object({
  content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
  details: z.object({ exitCode: z.number().int().nullable() })
})

// ACP modes select thought levels. The Gateway owns tool policy and relays exec approvals
// through session/request_permission, independently of the session's thinking settings.
const openclawDialect: AcpDialect = {
  name: 'OpenClaw',
  idPrefix: 'openclaw',
  modes: {},
  preferResume: true,
  toolOutput: (raw) => {
    const result = ExecResult.safeParse(raw).data
    if (result) return { text: result.content.map((part) => part.text).join('\n'), exitCode: result.details.exitCode }
  },
  signIn: { hint: '检查 OpenClaw Gateway 连接和认证配置' }
}

export const openclaw: AgentAdapter = {
  kind: 'openclaw',
  // The Gateway picks the model. Probing via ACP would create an empty session.
  catalog: async () => null,
  // The bridge rejects per-session MCP servers. 'ask' is the local name for leaving its policy alone.
  createDriver: (stageId, { mcp, userMcp, preferred, ...options }) => new AcpDriver(openclawDialect, stageId, {
    ...options, preferred: preferred?.permissionMode === 'ask' ? { ...preferred, permissionMode: undefined } : preferred
  }),
  // Without a key or label the bridge creates a private acp-bridge:<uuid> session in the given cwd.
  command: () => ({ command: 'openclaw', args: ['acp'], env: { OPENCLAW_HIDE_BANNER: '1', OPENCLAW_SUPPRESS_NOTES: '1' } }),
  permissionModes: ['ask'],
  fallbackMode: 'ask',
  session: { preassignedId: false, folderBound: true, nativeFork: 'none' },
  startTimeoutMs: 60_000,
  mcpApproval: 'antumi',
  turns: { serialized: true, denialAsMessage: true }
}
