import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import type { AgentMcpServer } from '../../agent-command'

// omp's ACP connects only the MCP servers the client sends, never those its own mcp.json files
// name (Orca's src/main/omp/omp-mcp-servers.ts found the same): so Antumi reads them as omp's
// terminal would, and sends them beside its own.

const Strings = z.array(z.unknown()).catch([]).transform((values) => values.filter((value) => typeof value === 'string'))
const StringRecord = z.record(z.string(), z.unknown()).catch({}).transform((record) => Object.fromEntries(Object.entries(record).filter((entry): entry is [string, string] => typeof entry[1] === 'string')))
const Settings = z.looseObject({ disabledProviders: Strings.optional(), disabledExtensions: Strings.optional(), mcp: z.looseObject({ enableProjectConfig: z.unknown().optional() }).catch({}).optional(), 'mcp.enableProjectConfig': z.unknown().optional() })
const McpFile = z.looseObject({ mcpServers: z.record(z.string(), z.unknown()).catch({}).optional(), disabledServers: Strings.optional(), enabledServers: Strings.optional() })
const Entry = z.looseObject({ type: z.string().optional(), command: z.string().optional(), args: Strings.optional(), env: StringRecord.optional(), url: z.string().optional(), headers: StringRecord.optional(), cwd: z.unknown().optional(), enabled: z.unknown().optional() })

// omp's profile name rule (OMP_PROFILE, then PI_PROFILE): unset or default is the default profile;
// null, a name omp refuses to start with.
function profileOf(env: NodeJS.ProcessEnv): string | undefined | null {
  const profile = (env.OMP_PROFILE ?? env.PI_PROFILE)?.trim()
  if (!profile || profile === 'default') return undefined
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(profile) && !profile.endsWith('.') && !/^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\..*)?$/i.test(profile) ? profile : null
}

// omp's agent folder: a named profile's under its config home, else PI_CODING_AGENT_DIR or the
// default one (its docs, environment-variables.md). null where omp would not start.
export function ompAgentDir(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string | null {
  const profile = profileOf(env)
  if (profile === null) return null
  const root = path.join(home, env.PI_CONFIG_DIR || '.omp')
  return profile ? path.join(root, 'profiles', profile, 'agent') : env.PI_CODING_AGENT_DIR || path.join(root, 'agent')
}

function readText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

// Missing or malformed: omp skips it too.
function readJson(file: string): z.infer<typeof McpFile> {
  const text = readText(file)
  if (text === null) return {}
  try {
    return McpFile.safeParse(JSON.parse(text)).data ?? {}
  } catch {
    return {}
  }
}

// null where omp itself would refuse to start: its settings file there but unreadable.
function readSettings(dir: string): z.infer<typeof Settings> | null {
  for (const name of ['config.yml', 'config.yaml']) {
    const text = readText(path.join(dir, name))
    if (text === null) continue
    try {
      return Settings.safeParse(parseYaml(text) ?? {}).data ?? null
    } catch {
      return null
    }
  }
  return {}
}

// omp's string forms of enabled; anything else counts as unset.
function flag(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value
  const text = typeof value === 'string' ? value.toLowerCase() : null
  return text === 'true' || text === '1' ? true : text === 'false' || text === '0' ? false : undefined
}

// omp's ${VAR} and ${VAR:-default}; an unset plain ${VAR} stays as written.
function expand(value: unknown, env: NodeJS.ProcessEnv): unknown {
  if (typeof value === 'string') {
    return value.replace(/\$\{([^}:]+)(?::-([^}]*))?\}/g, (match, name: string, fallback: string | undefined) => {
      const found = env[name]
      return found !== undefined && (fallback === undefined || found !== '') ? found : fallback ?? match
    })
  }
  if (Array.isArray(value)) return value.map((item) => expand(item, env))
  return typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expand(item, env)])) : value
}

// A server as ACP takes one. One with a working folder of its own is left out: ACP has none to give,
// and it would start in the chat's folder instead.
function server(name: string, raw: unknown): AgentMcpServer | null {
  const entry = Entry.safeParse(raw).data
  if (!entry || entry.cwd !== undefined) return null
  if (entry.command && (entry.type === undefined || entry.type === 'stdio')) return { name, type: 'stdio', command: entry.command, args: entry.args ?? [], ...(entry.env && Object.keys(entry.env).length ? { env: entry.env } : {}) }
  if (entry.url && (entry.type === undefined || entry.type === 'http')) return { name, type: 'http', url: entry.url, ...(entry.headers && Object.keys(entry.headers).length ? { headers: entry.headers } : {}) }
  return null
}

// The servers omp's terminal would connect in cwd: the project's .omp files before the user's,
// the first entry of a name owning it, without those the user turned off.
export function ompMcpServers(cwd: string, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): AgentMcpServer[] {
  const dir = ompAgentDir(env, home)
  const settings = dir ? readSettings(dir) : null
  if (!dir || !settings || settings.disabledProviders?.includes('native')) return []
  const user = readJson(path.join(dir, 'mcp.json'))
  const project = (settings.mcp?.enableProjectConfig ?? settings['mcp.enableProjectConfig']) !== false
    ? [readJson(path.join(cwd, '.omp', 'mcp.json')), readJson(path.join(cwd, '.omp', '.mcp.json'))]
    : []
  const extensionsOff = new Set(settings.disabledExtensions ?? [])
  const disabled = new Set(user.disabledServers ?? [])
  const forced = new Set(user.enabledServers ?? [])
  // omp points PI_CODING_AGENT_DIR at a named profile's folder before it reads these files.
  const expansion = { ...env, PI_CODING_AGENT_DIR: dir }
  const claimed = new Set<string>()
  const servers: AgentMcpServer[] = []
  for (const file of [...project, user, readJson(path.join(dir, '.mcp.json'))]) {
    for (const [name, raw] of Object.entries(file.mcpServers ?? {})) {
      if (claimed.has(name) || extensionsOff.has(`mcp:${name}`)) continue
      claimed.add(name)
      const entry = expand(raw, expansion)
      if (disabled.has(name) || (flag(Entry.safeParse(entry).data?.enabled) === false && !forced.has(name))) continue
      const found = server(name, entry)
      if (found) servers.push(found)
    }
  }
  return servers
}
