import { z } from 'zod'
import { AGENT_KINDS, AgentKind } from './agent'
import { agentReadiness } from './agent-readiness'
import type { ModelProvider } from './model-provider'

// What Antumi needs on the machine to run a task: git for the worktrees, and at least one agent CLI.
export const ENVIRONMENT_TOOLS = ['git', ...AGENT_KINDS] as const
export const EnvironmentTool = z.enum(ENVIRONMENT_TOOLS)
export type EnvironmentTool = z.infer<typeof EnvironmentTool>

// ok: found, and it said its version · missing: nowhere on the search path
// unknown: found, but could not be asked (a Windows .cmd shim only a shell can run)
export const EnvironmentCheckStatus = z.enum(['ok', 'missing', 'unknown'])
export type EnvironmentCheckStatus = z.infer<typeof EnvironmentCheckStatus>

export const AgentAuthentication = z.object({
  signedIn: z.boolean().nullable(),
  // Omitted by older cores and when the CLI cannot identify its authentication method.
  authSource: z.enum(['account', 'native-provider']).optional()
})
export type AgentAuthentication = z.infer<typeof AgentAuthentication>

export const EnvironmentCheck = AgentAuthentication.extend({
  tool: EnvironmentTool,
  // Active and available backends for an agent with more than one. Older cores omit it.
  runtime: z.object({ active: z.string(), available: z.array(z.string()) }).optional(),
  status: EnvironmentCheckStatus,
  version: z.string().nullable(),
  // Where it was found, so the user can tell which install Antumi runs.
  path: z.string().nullable(),
  // Older cores leave the reason unknown; a version string alone does not prove incompatibility.
  problem: z.enum(['incompatible-version', 'probe-failed']).optional(),
  // The command comes from the desktop app and the agent needs a standalone CLI.
  requiresStandaloneCli: z.literal(true).optional(),
  // Core can start accounts.login for the CLI's own account without managing extra accounts.
  nativeAccountLogin: z.literal(true).optional()
})
export type EnvironmentCheck = z.infer<typeof EnvironmentCheck>

// Inventory is independent of the agent kinds Antumi can run. A detected application may not
// have a CLI, and a CLI may have no desktop application.
export const DetectedAgent = z.object({
  id: z.string(),
  name: z.string(),
  locations: z.array(z.object({ source: z.enum(['cli', 'application']), path: z.string() })),
  // A version response proves the CLI can be launched, not that Antumi speaks its protocol or
  // that the user is signed in. Older cores omit this field.
  cliCheck: z.object({
    status: z.enum(['responded', 'unverified']),
    version: z.string().nullable(),
    reason: z.enum(['probe-failed', 'windows-shim']).nullable()
  }).optional()
})
export type DetectedAgent = z.infer<typeof DetectedAgent>

// Offered by core only when an application exists without its agent CLI.
export const AgentCliInstallation = z.object({
  agent: AgentKind,
  command: z.string().min(1),
  shell: z.enum(['bash', 'powershell'])
})
export type AgentCliInstallation = z.infer<typeof AgentCliInstallation>

// A newer core can report agents this client cannot run; keep the checks it understands.
const UnknownEnvironmentCheck = z.object({ tool: z.string().refine((tool) => !EnvironmentTool.safeParse(tool).success) }).transform(() => null)
const UnknownCliInstallation = z.object({ agent: z.string().refine((agent) => !AgentKind.safeParse(agent).success) }).transform(() => null)

export const Environment = z.object({
  checks: z.array(EnvironmentCheck.or(UnknownEnvironmentCheck)).transform((checks) => checks.filter((check) => check !== null)),
  // Older cores only report checks for the two agents they can run.
  detectedAgents: z.array(DetectedAgent).optional(),
  cliInstallations: z.array(AgentCliInstallation.or(UnknownCliInstallation)).transform((installations) => installations.filter((installation) => installation !== null)).optional(),
  // The directories looked in, in order: the PATH core starts agents with.
  searchPath: z.array(z.string()),
  checkedAt: z.number()
})
export type Environment = z.infer<typeof Environment>

// git-missing: no worktree can be made · no-agent: neither CLI is installed
// no-signed-in-agent: an agent is installed, but none has an account · signed-out: this one has none
export type EnvironmentProblem =
  | { code: 'git-missing' }
  | { code: 'no-agent' }
  | { code: 'no-signed-in-agent' }
  | { code: 'signed-out'; tool: EnvironmentTool }

const installed = (check: EnvironmentCheck) => check.status !== 'missing'

// What keeps a task from running, most serious first, then what would stop one agent. The UI
// shows these; it never decides on its own what counts.
export function environmentProblems(environment: Pick<Environment, 'checks'>, configuration?: { disabled: readonly AgentKind[]; providers: readonly ModelProvider[] }): EnvironmentProblem[] {
  const problems: EnvironmentProblem[] = []
  const of = (tool: EnvironmentTool) => environment.checks.find((check) => check.tool === tool)
  const git = of('git')
  if (git && !installed(git)) problems.push({ code: 'git-missing' })
  const agents = environment.checks.filter((check) => check.tool !== 'git')
  const present = agents.filter(installed)
  if (agents.length > 0 && present.length === 0) {
    problems.push({ code: 'no-agent' })
    return problems
  }
  if (configuration && AGENT_KINDS.some((agent) => agentReadiness(agent, environment, configuration.disabled, configuration.providers).state === 'ready')) return problems
  // A tool that could not be asked is given the benefit of the doubt.
  if (present.length > 0 && present.every((check) => check.signedIn === false)) problems.push({ code: 'no-signed-in-agent' })
  else present.filter((check) => check.signedIn === false).forEach((check) => problems.push({ code: 'signed-out', tool: check.tool }))
  return problems
}

// Whether a problem keeps every task and conversation from running, rather than one agent.
export function blocksEverything(problem: EnvironmentProblem): boolean {
  return problem.code !== 'signed-out'
}
