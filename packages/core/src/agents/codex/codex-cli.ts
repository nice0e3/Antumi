import { execFile } from 'node:child_process'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { launchFile, nodeLaunchHost, planLaunch, resolveCommand } from '@antumi/protocol/node'
import { refreshActiveAgentProxy, buildActiveAgentChildEnv } from '../../agent-proxy'
import type { CommandRunner } from '../../stage-launch'
import type { AgentDetection } from '../agent-adapter'

const execute = promisify(execFile)

// A read-only run of the CLI before a launch, through the user's agent proxy. Its bundled model
// catalog prints a prompt per model, past execFile's 1 MiB default.
export const runCodexCli: CommandRunner = async (command, args) => {
  await refreshActiveAgentProxy()
  const launch = planLaunch(command, [...args], process.cwd(), buildActiveAgentChildEnv('codex'))
  const pending = execute(launch.file, launch.args, { env: launch.env, timeout: 10_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true })
  pending.child.stdin?.end()
  return (await pending).stdout
}
// environment-check imports the adapters, this one among them: asking it while this module loads
// would close the cycle before the adapter exists. Only a probe needs it.
const environmentCheck = () => import('../../environment-check')

// Codex Desktop updates into a new hash-named folder and deletes the old one, so the folder its
// installer put on PATH can be gone. Its bin folder still holds the one it now runs.
async function desktopCodex(localAppData: string | undefined): Promise<string | null> {
  if (!localAppData) return null
  const bin = join(localAppData, 'OpenAI', 'Codex', 'bin')
  const entries = await readdir(bin, { withFileTypes: true }).catch(() => [])
  const candidates = [
    join(bin, 'codex.exe'),
    ...entries.filter((entry) => entry.isDirectory()).map((entry) => join(bin, entry.name, 'codex.exe'))
  ]
  const found = await Promise.all(candidates.map(async (file) => {
    const info = await stat(file).catch(() => null)
    return info?.isFile() ? { file, at: info.mtimeMs } : null
  }))
  return found.filter((entry): entry is { file: string; at: number } => entry !== null)
    .sort((left, right) => right.at - left.at)[0]?.file ?? null
}

// PATH in the spelling resolveCommand reads, whichever case the host gave it.
function withPath(env: NodeJS.ProcessEnv, pathEnv: string): NodeJS.ProcessEnv {
  const search: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(env)) if (key.toLowerCase() !== 'path') search[key] = value
  search.PATH = pathEnv
  return search
}

// A name on PATH counts only when a launch could run it: resolveCommand applies PATHEXT and
// launchFile refuses a generated shim it cannot read, so a lone codex.ps1 does not hide the app.
function pathCodex(pathEnv: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string | null {
  const host = { ...nodeLaunchHost, platform }
  const search = withPath(env, pathEnv)
  const file = resolveCommand('codex', process.cwd(), search, host)
  if (!file) return null
  try {
    launchFile(file, [], search, host)
    return file
  } catch {
    return null
  }
}

export type CodexCli = { path: string; desktop: boolean }

// Its own PATH, or on Windows the app's newest bundled CLI: an update leaves PATH on the old one.
export async function findCodexCli(pathEnv: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv = process.env): Promise<CodexCli | null> {
  const onPath = pathCodex(pathEnv, platform, env)
  if (onPath) return { path: onPath, desktop: false }
  if (platform !== 'win32') return null
  const desktop = await desktopCodex(env.LOCALAPPDATA)
  return desktop ? { path: desktop, desktop: true } : null
}

export async function findCodex(pathEnv: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  return (await findCodexCli(pathEnv, platform, env))?.path ?? null
}

// The executable a one-off job or warmup starts: the CLI found above, or the name a launch would
// try when there is none, so a missing one still fails as it did.
export async function codexExecutable(pathEnv: string = process.env.PATH ?? '', platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  return (await findCodexCli(pathEnv, platform, env))?.path ?? 'codex'
}

async function codexVersion(file: string, platform: NodeJS.Platform): Promise<string | null> {
  try {
    await refreshActiveAgentProxy()
    const launch = launchFile(file, ['--version'], buildActiveAgentChildEnv('codex'), { ...nodeLaunchHost, platform })
    const pending = execute(launch.file, launch.args, { env: launch.env, timeout: 10_000, maxBuffer: 1024 * 1024, windowsHide: true })
    // Read-only probes have no input. Some Windows launchers wait for EOF before exiting.
    pending.child.stdin?.end()
    const result = await pending
    const { parseVersion } = await environmentCheck()
    return parseVersion(`${result.stdout}\n${result.stderr}`)
  } catch {
    return null
  }
}

export async function detectCodex(pathEnv: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv = process.env): Promise<AgentDetection> {
  const path = await findCodex(pathEnv, platform, env)
  if (!path) return { status: 'missing', version: null, path: null, signedIn: null }
  const version = await codexVersion(path, platform)
  return version
    ? { status: 'ok', version, path, signedIn: null }
    : { status: 'unknown', version: null, path, signedIn: null, problem: 'probe-failed' }
}
