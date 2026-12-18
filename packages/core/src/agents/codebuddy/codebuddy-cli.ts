import { refreshActiveAgentProxy, buildActiveAgentChildEnv } from '../../agent-proxy'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { AgentCliInstallation, ChatCatalog } from '@antumi/protocol'
import { launchFile } from '@antumi/protocol/node'
import { findOnPath, parseVersion } from '../../environment-check'
import { probeChatCatalog } from '../../chat-catalog'
import { Rejection } from '../../rejection'
import type { AgentDetection } from '../agent-adapter'
import { AcpDriver } from '../acp/acp-driver'
import { codebuddyDialect } from './codebuddy-dialect'
import { codebuddyAuthDir, codebuddySignedIn } from './codebuddy-account'
import { prepareCodebuddyHistory } from './codebuddy-history'
import { codebuddyHome } from './codebuddy-transcripts'

const execute = promisify(execFile)

async function codebuddyVersion(command: string): Promise<string | null> {
  await refreshActiveAgentProxy()
  const launch = launchFile(command, ['--version'], buildActiveAgentChildEnv('codebuddy'))
  const pending = execute(launch.file, launch.args, { env: launch.env, timeout: 10_000, maxBuffer: 1024 * 1024, windowsHide: true })
  // Read-only probes have no input. Some Windows launchers wait for EOF before exiting.
  pending.child.stdin?.end()
  const result = await pending.catch(() => null)
  return parseVersion(result?.stdout ?? '')
}

// Sign-in markers live in the machine's shared data folder rather than its CLI config.
export async function detectCodebuddy(pathEnv: string, platform: NodeJS.Platform): Promise<AgentDetection> {
  const path = await findOnPath('codebuddy', pathEnv, platform)
  if (!path) return { status: 'missing', version: null, path: null, signedIn: null }
  const version = await codebuddyVersion(path)
  return version ? { status: 'ok', version, path, signedIn: await codebuddySignedIn(codebuddyAuthDir(platform), platform) } : { status: 'unknown', version: null, path, signedIn: null, problem: 'probe-failed' }
}

export async function requireCodebuddy(): Promise<string> {
  const command = await findOnPath('codebuddy', process.env.PATH ?? '', process.platform)
  if (!command) throw new Rejection('codebuddy-cli-missing', '未找到 CodeBuddy Code，请安装后重新检测')
  return command
}

export async function codebuddyCatalog(cwd: string, account?: { id: string; env?: Record<string, string> }, isolatedHistory = false): Promise<ChatCatalog | null> {
  const env = isolatedHistory
    ? { ...account?.env, ...await prepareCodebuddyHistory(cwd, 'codebuddy', account?.env?.CODEBUDDY_CONFIG_DIR ?? codebuddyHome(), account?.id ?? 'default') }
    : undefined
  return probeChatCatalog(new AcpDriver(codebuddyDialect, 'catalog', { cwd, extraDirs: [], resume: null }), { command: await requireCodebuddy(), args: ['--acp'], ...(env ? { env } : {}) }, cwd, undefined, 'codebuddy')
}

export function codebuddyInstallation(platform: NodeJS.Platform): AgentCliInstallation {
  return { agent: 'codebuddy', shell: platform === 'win32' ? 'powershell' : 'bash', command: 'npm install -g @tencent-ai/codebuddy-code' }
}
