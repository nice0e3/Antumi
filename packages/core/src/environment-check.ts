import { agentCliAccess } from './agent-cli-access'
import { execFile } from 'node:child_process'
import { access, constants, stat } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { homedir } from 'node:os'
import { promisify } from 'node:util'
import { agentCliInstallations } from './agent-cli-installation'
import { adapterOf } from './agents'
import { launchFile, nodeLaunchHost } from '@antumi/protocol/node'
import { AGENT_KINDS, agentDescriptor, ENVIRONMENT_TOOLS, isAgentKind, type DetectedAgent, type Environment, type EnvironmentCheck, type EnvironmentTool } from '@antumi/protocol'

const execFileAsync = promisify(execFile)

const VERSION_TIMEOUT_MS = 5_000
// Looked again only when asked, or this long after: an install does not come and go.
const RESULT_TTL_MS = 5 * 60_000
// What a CLI on Windows is called, in the order a shell tries them.
const WINDOWS_EXTENSIONS = ['.exe', '.cmd', '.bat', '.ps1']

type Discoverable = { id: string; name: string; commands: readonly string[]; applications: Partial<Record<NodeJS.Platform, readonly string[]>> }

// Add a product here when its executable or application bundle can be identified reliably.
// Integration into Antumi's chat is separate from discovery: an agent Antumi runs is found through
// its adapter's discovery instead.
const OTHER_AGENTS: readonly Discoverable[] = [
  { id: 'windsurf', name: 'Windsurf', commands: [], applications: { darwin: ['Windsurf.app'] } },
  { id: 'aider', name: 'Aider', commands: ['aider'], applications: {} },
  { id: 'copilot', name: 'GitHub Copilot CLI', commands: ['copilot'], applications: {} },
  { id: 'goose', name: 'Goose', commands: ['goose'], applications: { darwin: ['Goose.app'] } },
  { id: 'amp', name: 'Amp', commands: ['amp'], applications: {} }
]

function discoverable(): Discoverable[] {
  const known = AGENT_KINDS.flatMap((kind) => {
    const discovery = adapterOf(kind).discovery
    return discovery ? [{ id: kind, name: agentDescriptor(kind).label, ...discovery }] : []
  })
  return [...known, ...OTHER_AGENTS.filter((agent) => !known.some((each) => each.id === agent.id))]
}

type Options = {
  // What the agents are started with: core's own PATH, which the daemon shares.
  pathEnv: string
  platform: NodeJS.Platform
  // Whether the tool has an account to run with; left out for one that has none to have.
  signedIn: Partial<Record<EnvironmentTool, (defaultSignedIn?: boolean | null) => Promise<boolean | null>>>
  authentication?: Partial<Record<EnvironmentTool, () => Promise<Pick<EnvironmentCheck, 'signedIn' | 'authSource'>>>>
  applicationDirs?: string[]
  now?: () => number
  changed?: (environment: Environment) => void
  // macOS only: whether the git found is the stand-in for developer tools that are not installed.
  macGitStub?: (path: string) => Promise<boolean>
}

// On macOS /usr/bin/git is always there; without the developer tools it is a stand-in that, once
// run, offers to install them in a system dialog. Whether they are there is asked of xcode-select,
// which never does, so the stand-in is never started.
export async function isMacGitStub(path: string): Promise<boolean> {
  return path === '/usr/bin/git' && !await macDeveloperToolsInstalled()
}

async function macDeveloperToolsInstalled(): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync('xcode-select', ['-p'], { timeout: VERSION_TIMEOUT_MS })
    const dir = stdout.trim()
    return dir !== '' && await access(join(dir, 'usr', 'bin', 'git'), constants.X_OK).then(() => true, () => false)
  } catch {
    return false
  }
}

// The first of the directories holding an executable of that name; null when none does.
export async function findOnPath(name: string, pathEnv: string, platform: NodeJS.Platform): Promise<string | null> {
  const names = platform === 'win32' ? WINDOWS_EXTENSIONS.map((extension) => `${name}${extension}`) : [name]
  for (const dir of pathEnv.split(delimiter).filter(Boolean)) {
    for (const file of names) {
      const candidate = join(dir, file)
      // Windows has no execute bit; existing is as much as can be asked.
      const executable = await access(candidate, platform === 'win32' ? constants.F_OK : constants.X_OK).then(() => true, () => false)
      if (executable) return candidate
    }
  }
  return null
}

// "git version 2.39.3", "2.1.263 (Claude Code)", "codex-cli 0.156.1": the first dotted triple.
export function parseVersion(output: string): string | null {
  return /\d+\.\d+\.\d+/.exec(output)?.[0] ?? null
}

async function discoverOtherAgents(pathEnv: string, platform: NodeJS.Platform, applicationDirs: string[]): Promise<DetectedAgent[]> {
  const discovered = await Promise.all(discoverable().map(async ({ id, name, commands, applications }) => {
    const commandPaths = await Promise.all(commands.map((command) => findOnPath(command, pathEnv, platform)))
    const commandPath = commandPaths.find((path): path is string => path !== null)
    const appNames = applications[platform] ?? []
    const appPaths = await Promise.all(appNames.flatMap((app) => applicationDirs.map(async (dir) => {
      const path = join(dir, app)
      if (platform === 'darwin') return await access(join(path, 'Contents', 'Info.plist')).then(() => path, () => null)
      const info = await stat(path).catch(() => null)
      if (!info?.isFile()) return null
      return platform === 'win32' ? path : await access(path, constants.X_OK).then(() => path, () => null)
    })))
    const locations: DetectedAgent['locations'] = [
      ...commandPaths.filter((path): path is string => path !== null).map((path) => ({ source: 'cli' as const, path })),
      ...appPaths.filter((path): path is string => path !== null).map((path) => ({ source: 'application' as const, path }))
    ]
    return locations.length > 0 ? {
      id, name, locations,
      ...(commandPath && !(isAgentKind(id) && agentCliAccess.blocked(id)) ? { cliCheck: isAgentKind(id) ? await agentCliAccess.use(id, () => probeAgentCli(commandPath, platform)).catch(() => undefined) : await probeAgentCli(commandPath, platform) } : {})
    } : null
  }))
  return discovered.filter((agent): agent is DetectedAgent => agent !== null)
}

// How to ask a found file its version without a shell, or null for a Windows shim that only a
// shell could run.
function versionLaunch(file: string, platform: NodeJS.Platform) {
  if (platform === 'win32' && /\.ps1$/i.test(file)) return null
  try {
    return launchFile(file, ['--version'], process.env, { ...nodeLaunchHost, platform })
  } catch {
    return null
  }
}

async function probeAgentCli(file: string, platform: NodeJS.Platform): Promise<NonNullable<DetectedAgent['cliCheck']>> {
  const launch = versionLaunch(file, platform)
  if (!launch) return { status: 'unverified', version: null, reason: 'windows-shim' }
  try {
    const pending = execFileAsync(launch.file, launch.args, {
      env: launch.env,
      timeout: VERSION_TIMEOUT_MS,
      maxBuffer: 16 * 1024,
      windowsHide: true
    })
    // Read-only probes have no input. Some Windows launchers wait for EOF before exiting.
    pending.child.stdin?.end()
    const { stdout, stderr } = await pending
    return { status: 'responded', version: parseVersion(`${stdout}\n${stderr}`), reason: null }
  } catch {
    return { status: 'unverified', version: null, reason: 'probe-failed' }
  }
}

// Keeps the last look at the machine, so the sidebar and the settings page read one answer.
export class EnvironmentService {
  private last: Environment | null = null
  private pending: Promise<Environment> | null = null
  private timer: NodeJS.Timeout | null = null
  private readonly now: () => number

  constructor(private readonly options: Options) {
    this.now = options.now ?? Date.now
  }

  // The last look, if any, without waiting on one.
  current(): Environment | null { return this.last }

  check(refresh = false): Promise<Environment> {
    // An explicit refresh after installation must not reuse a look that started before it.
    if (this.pending) return refresh ? this.pending.then(() => this.check(true)) : this.pending
    if (!refresh && this.last && this.now() - this.last.checkedAt < RESULT_TTL_MS) return Promise.resolve(this.last)
    this.pending = this.look().finally(() => {
      this.pending = null
    })
    return this.pending
  }

  // A newly installed CLI or app becomes visible without restarting core. The manual refresh
  // still runs immediately; background checks are infrequent because --version starts binaries.
  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => {
      void this.check(true).catch((error: unknown) => console.error('[antumi-core] agent discovery failed', error))
    }, RESULT_TTL_MS)
    this.timer.unref()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private async look(): Promise<Environment> {
    const { pathEnv, platform } = this.options
    const applicationDirs = this.options.applicationDirs ?? (
      platform === 'darwin' ? ['/Applications', join(homedir(), 'Applications')] :
        platform === 'win32' ? [
          ...(process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'Programs')] : []),
          ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter((dir): dir is string => Boolean(dir))
        ] : platform === 'linux' ? ['/usr/share', '/opt', '/usr/bin', '/usr/local/bin', join(homedir(), '.local/share'), join(homedir(), '.local/bin'), join(homedir(), 'Applications')] : []
    )
    const [checks, otherAgents] = await Promise.all([
      Promise.all(ENVIRONMENT_TOOLS.map((tool) => this.checkTool(tool))),
      discoverOtherAgents(pathEnv, platform, applicationDirs)
    ])
    const detectedAgents: DetectedAgent[] = [
      ...checks.flatMap((check) => {
        if (check.tool === 'git' || !check.path) return []
        const discovered = otherAgents.find((agent) => agent.id === check.tool)
        const authoritative = isAgentKind(check.tool) && Boolean(adapterOf(check.tool).detect)
        const firstCli = discovered?.locations.find((location) => location.source === 'cli')?.path
        const locations = authoritative
          ? [{ source: 'cli' as const, path: check.path }, ...(discovered?.locations.filter((location) => location.source !== 'cli') ?? [])]
          : [...(discovered?.locations ?? []), ...(!discovered?.locations.some((location) => location.source === 'cli' && location.path === check.path) ? [{ source: 'cli' as const, path: check.path }] : [])]
        return [{
          ...(discovered?.cliCheck && (!authoritative || firstCli === check.path) ? { cliCheck: discovered.cliCheck } : {}),
          id: check.tool,
          name: agentDescriptor(check.tool).label,
          locations
        }]
      }),
      ...otherAgents.flatMap((agent) => {
        const check = checks.find((each) => each.tool === agent.id)
        if (check?.path) return []
        if (isAgentKind(agent.id) && adapterOf(agent.id).detect) {
          const apps = agent.locations.filter((location) => location.source !== 'cli')
          return apps.length > 0 ? [{ id: agent.id, name: agent.name, locations: apps }] : []
        }
        return [agent]
      })
    ]
    const previous = this.last
    const cliInstallations = agentCliInstallations({ checks, detectedAgents }, platform)
    this.last = { checks, detectedAgents, cliInstallations, searchPath: pathEnv.split(delimiter).filter(Boolean), checkedAt: this.now() }
    if (!previous || JSON.stringify({ checks: previous.checks, detectedAgents: previous.detectedAgents, searchPath: previous.searchPath }) !==
      JSON.stringify({ checks, detectedAgents, searchPath: this.last.searchPath })) this.options.changed?.(this.last)
    return this.last
  }

  private async checkTool(tool: EnvironmentTool): Promise<EnvironmentCheck> {
    if (isAgentKind(tool)) {
      if (agentCliAccess.blocked(tool)) return this.last?.checks.find((check) => check.tool === tool) ?? { tool, status: 'unknown', path: null, version: null, signedIn: null }
      return agentCliAccess.use(tool, () => this.detectTool(tool))
    }
    return this.detectTool(tool)
  }

  private async detectTool(tool: EnvironmentTool): Promise<EnvironmentCheck> {
    const { pathEnv, platform, signedIn, authentication } = this.options
    const adapter = isAgentKind(tool) ? adapterOf(tool) : undefined
    const detect = adapter?.detect
    if (detect) {
      // One agent whose detection throws (a Windows shim only a shell could run) is that agent's
      // problem, not every agent's: it is reported unknown and the rest are still checked.
      const detected = await detect(pathEnv, platform).catch(async () => ({
        status: 'unknown' as const, version: null, path: await findOnPath(tool, pathEnv, platform).catch(() => null), signedIn: null, problem: 'probe-failed' as const
      }))
      const login = detected.status === 'ok' && adapter?.nativeAccountLogin ? { nativeAccountLogin: true as const } : {}
      if (detected.status === 'ok' && detected.signedIn !== true) {
        const auth = authentication?.[tool]
        const identity = auth ? await auth().catch(() => ({ signedIn: null })) : { signedIn: signedIn[tool] ? await signedIn[tool](detected.signedIn).catch(() => null) : null }
        if (identity.signedIn === true || (detected.signedIn === null && identity.signedIn !== null)) return { tool, ...detected, ...login, ...identity }
      }
      return { tool, ...detected, ...login }
    }
    const path = await findOnPath(tool, pathEnv, platform)
    if (!path) return { tool, status: 'missing', version: null, path: null, signedIn: null }
    if (tool === 'git' && platform === 'darwin' && await (this.options.macGitStub ?? isMacGitStub)(path)) {
      return { tool, status: 'missing', version: null, path: null, signedIn: null }
    }
    const version = await this.version(path)
    const auth = authentication?.[tool]
    const identity = auth ? await auth().catch(() => ({ signedIn: null })) : { signedIn: signedIn[tool] ? await signedIn[tool]().catch(() => null) : null }
    return {
      tool,
      status: version === null ? 'unknown' : 'ok',
      version,
      path,
      ...identity,
      ...(version === null ? { problem: 'probe-failed' as const } : {})
    }
  }

  private async version(file: string): Promise<string | null> {
    // A shim only a shell could run goes unasked rather than through one.
    const launch = versionLaunch(file, this.options.platform)
    if (!launch) return null
    try {
      const pending = execFileAsync(launch.file, launch.args, { env: launch.env, timeout: VERSION_TIMEOUT_MS, windowsHide: true })
      // Read-only probes have no input. Some Windows launchers wait for EOF before exiting.
      pending.child.stdin?.end()
      const { stdout } = await pending
      return parseVersion(stdout)
    } catch {
      return null
    }
  }
}
