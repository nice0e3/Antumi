import path from 'node:path'
import type { AgentAdapter } from '../agent-adapter'
import { AcpDriver } from '../acp/acp-driver'
import { hermesDialect } from './hermes-dialect'
import { detectHermes, hermesCatalog, hermesHome, prepareHermesHistory, requireHermes } from './hermes-cli'
import { stopPrivateGateway } from './hermes-gateway'
import { clearGatewayStale, hermesPrivateHome, markGatewayStale, prepareHermesHome } from './hermes-home'
import { hermesProviderEnv, hermesProviderModels } from './hermes-provider'
import { hermesTranscripts } from './hermes-transcripts'

export const hermes: AgentAdapter = {
  kind: 'hermes',
  nativeRuleFiles: (env) => {
    const root = hermesHome(env)
    return [
      { path: path.join(root, 'SOUL.md'), kind: 'SOUL.md' },
      { path: path.join(root, 'AGENTS.md'), kind: 'AGENTS.md' }
    ]
  },
  createDriver: (stageId, options) => new AcpDriver(hermesDialect, stageId, options),
  command: (launch) => ({ command: 'hermes', args: ['acp'], ...(launch.provider ? { env: hermesProviderEnv(launch.provider) } : {}) }),
  providerModels: hermesProviderModels,
  permissionModes: Object.keys(hermesDialect.modes),
  fallbackMode: 'ask',
  // A session belongs to the folder it started in; its ACP fork takes a session whole (session/fork).
  session: { preassignedId: false, folderBound: true, nativeFork: 'latest' },
  // It loads its provider catalog and MCP tools before it answers the handshake.
  startTimeoutMs: 60_000,
  // Dangerous commands ask over ACP permission requests, which Antumi shows in the chat.
  mcpApproval: 'antumi',
  catalog: hermesCatalog,
  transcripts: hermesTranscripts(),
  detect: detectHermes,
  launch: {
    mcp: (server) => server,
    // On a provider, the conversation gets a home of its own: its gateway inherits the provider
    // Antumi starts it with, and the user's home and gateway stay as they are. That home already
    // keeps its sessions out of the user's client, so isolated history needs nothing more.
    prepare: async (stage, _mcp, launch) => {
      const command = await requireHermes()
      if (launch.provider) {
        const { home } = await prepareHermesHome(stage, undefined, launch.provider)
        // Without this Hermes finishes its source-update tail in this borrowing home and republishes
        // the shared launcher with the private home's interpreter, breaking the user's `hermes` once
        // the conversation goes. The runtimes it needs are shared, so the lazy installs are not.
        return { command, env: { HERMES_HOME: home, HERMES_DISABLE_LAZY_INSTALLS: '1' } }
      }
      return { command, ...(launch.isolatedHistory ? { env: await prepareHermesHistory(stage.sessionsRoot) } : {}) }
    },
    ready: async () => {},
    // Its gateway outlives the process that started it and idles out on its own after ten minutes, holding
    // the key it was started on. Stopping it is the only way the home it ran in can go: one left running
    // would keep serving on the key a rotation just took away.
    cleanup: async (stage, reason) => {
      // The home its gateway ran in, spelled the way prepareHermesHome spells it: the record and the key
      // both live in it, and so does whatever is still running out of it.
      const home = hermesPrivateHome(stage)
      // A rotation's stop may see no gateway yet and a detached one may appear after it: the mark goes first, and
      // is dropped only once the gateway is proved gone.
      if (reason !== 'route') await markGatewayStale(home)
      const outcome = await stopPrivateGateway(home)
      // A gateway that is gone cannot still serve the old key, so the mark goes with it. A home that stays goes
      // unmarked only once its gateway is proved gone: one kept after its conversation went still holds a key, and
      // a task may start again under the same id.
      if (outcome !== 'kept') await clearGatewayStale(home)
      // What the caller asks, whatever the reason, the same way: the gateway is not down, so the home it ran in
      // has not gone. A key that came back out of that home is the old one still being served.
      return outcome !== 'kept'
    },
    // A gateway that will not come down still serves on the key it started on, and the home it ran in says so
    // until a start proves it gone: the next provider start waits on that rather than attaching to it.
    markStale: async (stage) => { await markGatewayStale(hermesPrivateHome(stage)) }
  },
  turns: { serialized: true, stopAfterCancel: { cancelGraceMs: 3000, termGraceMs: 2000 }, retryByRestart: true, denialAsMessage: true },
  optionsFromState: true,
  discovery: { commands: ['hermes'], applications: {} }
}
