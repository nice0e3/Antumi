import os from 'node:os'
import path from 'node:path'
import type { AgentCliInstallation, ChatCatalog } from '@antumi/protocol'
import type { AccountSupport, AgentAdapter } from '../agent-adapter'
import { AcpDriver } from '../acp/acp-driver'
import { probeChatCatalog } from '../../chat-catalog'
import { codebuddy } from '../codebuddy/codebuddy-adapter'
import { requireCodebuddy } from '../codebuddy/codebuddy-cli'
import { codebuddyAccounts } from '../codebuddy/codebuddy-account'
import { codebuddyHome } from '../codebuddy/codebuddy-transcripts'
import { Rejection } from '../../rejection'
import { prepareCodebuddyHistory } from '../codebuddy/codebuddy-history'
import { prepareWorkbuddyHome } from './workbuddy-account-home'
import { workbuddyHomes, workbuddyTranscripts } from './workbuddy-transcripts'
import { workbuddyDialect } from './workbuddy-dialect'
import { checkinStatus, claimCheckin, workbuddyOrigin } from './workbuddy-credits'
import { workbuddyBrowserSignIn } from './workbuddy-signin'
import { PROVIDER_KEY_ENV, PROVIDER_MARK_ENV } from '../../provider-launch'
import { prepareWorkbuddyProvider, workbuddyProviderModels } from './workbuddy-provider'

const PROVIDER_HISTORY = 'model-provider'

async function workbuddyHistoryEnv(sessionsRoot: string, account?: { id: string; env?: Record<string, string> }): Promise<Record<string, string>> {
  if (!account?.env) throw new Rejection('account-missing', '请先为 WorkBuddy 选择账号')
  return prepareCodebuddyHistory(sessionsRoot, 'workbuddy', account.env.CODEBUDDY_CONFIG_DIR ?? codebuddyHome(), account.id)
}

// Session creation lists its models, each with the credits it costs, without sending anything to the model.
// The models are the account's: asked as the account the agent runs as (its folder, its login or key, its site), since the CLI lists
// none for one it is not signed in as.
export async function workbuddyCatalog(cwd: string, account?: { id: string; home?: string; env?: Record<string, string> }, isolatedHistory = false): Promise<ChatCatalog | null> {
  const env = isolatedHistory ? { ...account?.env, ...await workbuddyHistoryEnv(cwd, account) } : account?.env
  return probeChatCatalog(new AcpDriver(workbuddyDialect, 'catalog', { cwd, extraDirs: [], resume: null }), { command: await requireCodebuddy(), args: ['--acp'], ...(env ? { env } : {}) }, cwd, undefined, 'workbuddy')
}

// The published CodeBuddy Code CLI, on npm for macOS, Linux and Windows alike (it needs Node.js 18 or later). The WorkBuddy
// app's own bundle carries only a reduced build that starts for the app alone, so it is not run.
export function workbuddyInstallation(platform: NodeJS.Platform): AgentCliInstallation {
  return { agent: 'workbuddy', shell: platform === 'win32' ? 'powershell' : 'bash', command: 'npm install -g @tencent-ai/codebuddy-code' }
}

// WorkBuddy is CodeBuddy Code under its own name: the same command, folders, sessions and API-key accounts, a dialect that
// reads each model's credit multiplier, and the words of an account out of credits.
// What of CodeBuddy's adapter is CodeBuddy's own and not WorkBuddy's: the sessions its terminal kept, and the sign-in it
// reads (one for the whole machine, CodeBuddy's) along with its detect-sign-in shortcut. Left out here, so none is taken for WorkBuddy's.
const { transcripts: _terminalSessions, signedIn: _codebuddySignIn, detectChecksDefaultSignIn: _codebuddyDetectSignIn, ...shared } = codebuddy

// The same folders and API keys as CodeBuddy's, and the login of the WorkBuddy account run on as WorkBuddy's own app does: its access
// token as the agent's auth token, no key, and the app's own client headers. The agent sends its own User-Agent; that one is left alone.
// An empty value lets the CLI fall back to a cached or inherited site.
function editionEnv(edition: string): { CODEBUDDY_INTERNET_ENVIRONMENT: string } {
  return { CODEBUDDY_INTERNET_ENVIRONMENT: edition === 'china' ? 'internal' : 'public' }
}
export const workbuddyAccounts: AccountSupport = {
  ...codebuddyAccounts,
  // No account of the user's own: the CLI's own sign-in is CodeBuddy's.
  own: false,
  credits: { origin: workbuddyOrigin },
  browserSignIn: workbuddyBrowserSignIn,
  // Its day's check-in, read and claimed with the same token: the service counts its day in Shanghai.
  checkin: { timezone: 'Asia/Shanghai', status: checkinStatus, claim: claimCheckin },
  // Its sessions are the WorkBuddy app's for its site (workbuddy-account-home.ts); the user's own account has no folder of its own.
  prepare: (home, account) => prepareWorkbuddyHome(home, account?.edition ?? 'china', { homes: workbuddyHomes(), codebuddy: codebuddyHome(), ownSessions: account?.sessions() ?? [] }),
  keys: (apiKey, edition) => ({ CODEBUDDY_API_KEY: apiKey, ...editionEnv(edition) }),
  loginToken: (accessToken, edition, headers) => ({
    CODEBUDDY_AUTH_TOKEN: accessToken,
    CODEBUDDY_API_KEY: '',
    ...editionEnv(edition),
    CODEBUDDY_CUSTOM_HEADERS: Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'user-agent').map(([name, value]) => `${name}: ${value}`).join('\n')
  })
}

// The plugins installed in WorkBuddy's own store (workbuddy-plugins.ts), set by core at its start: each start loads them as plugin folders.
// None until core says where the store is.
let plugins: { dirs(): Promise<string[]> } | null = null
// The account an imported session of a site continues on, set by core, which knows the accounts.
let accountOfSite: ((edition: string) => string | null) | null = null
export function setWorkbuddyAccountOfSite(resolve: ((edition: string) => string | null) | null): void {
  accountOfSite = resolve
}
export function setWorkbuddyPlugins(store: { dirs(): Promise<string[]> } | null): void {
  plugins = store
}

export const workbuddy: AgentAdapter = {
  ...shared,
  kind: 'workbuddy',
  providerModels: workbuddyProviderModels,
  command: (launch) => {
    const command = shared.command!(launch)
    if (!launch.provider) return command
    return { ...command, env: {
      ...command.env,
      [PROVIDER_KEY_ENV]: launch.provider.apiKey,
      [PROVIDER_MARK_ENV]: launch.provider.providerId
    } }
  },
  nativeRuleFiles: (env) => [
    { path: path.join(os.homedir(), '.workbuddy', 'WORKBUDDY.md'), kind: 'WORKBUDDY.md' },
    { path: path.join(os.homedir(), '.workbuddy', 'rules'), kind: 'rules' },
    { path: path.join(codebuddyHome(env), 'CODEBUDDY.md'), kind: 'CODEBUDDY.md' }
  ],
  // The WorkBuddy app's own sessions, of both its builds, offered for import; each continues on an account of its site.
  transcripts: workbuddyTranscripts(undefined, (edition) => accountOfSite?.(edition) ?? null),
  accounts: workbuddyAccounts,
  // WorkBuddy has no sign-in of the user's own to read: its accounts are API keys, which core judges by the key held, and
  // the one without a key is not signed in.
  signedIn: async (home) => home === undefined ? false : null,
  createDriver: (stageId, options) => new AcpDriver(workbuddyDialect, stageId, options),
  permissionModes: Object.keys(workbuddyDialect.modes),
  catalog: workbuddyCatalog,
  installation: workbuddyInstallation,
  launch: {
    ...shared.launch!,
    // Its installed plugins, as plugin folders; none for a locked-down start, and none when the store cannot say.
    prepare: async (stage, mcp, launch) => {
      let base = await shared.launch!.prepare(stage, mcp, launch)
      if (launch.provider) {
        const provider = await prepareWorkbuddyProvider(stage, launch.provider)
        // No account on a provider: its isolated sessions get a folder of their own beside the accounts'.
        const history = launch.isolatedHistory ? await prepareCodebuddyHistory(stage.sessionsRoot, 'workbuddy', codebuddyHome(), PROVIDER_HISTORY) : {}
        base = { ...base, env: { ...base.env, ...history, ...provider.env }, unsetEnv: [...base.unsetEnv ?? [], ...provider.unsetEnv] }
      } else if (launch.isolatedHistory) base = { ...base, env: await workbuddyHistoryEnv(stage.sessionsRoot, launch.account) }
      const dirs = launch.lockdown || !plugins ? [] : await plugins.dirs().catch(() => [])
      return dirs.length ? { ...base, args: [...(base.args ?? []), ...dirs.flatMap((dir) => ['--plugin-dir', dir])] } : base
    }
  },
  // The same CLI finds and runs both: either name on PATH is it.
  discovery: { commands: ['codebuddy', 'cbc'], applications: {} }
}
