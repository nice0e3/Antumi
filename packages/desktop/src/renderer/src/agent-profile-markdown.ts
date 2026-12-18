import { stringify as stringifyYaml } from 'yaml'
import { splitFrontmatter } from './markdown-frontmatter'
import {
  AGENT_KINDS,
  AgentKind,
  AgentProfileFields,
  DELEGATION_MODES,
  agentDescriptor,
  agentSupportsReadOnly,
  type DelegationMode,
  type SkillRef,
  type SkillRepo
} from '@antumi/protocol'

export const MAX_AGENT_PROFILE_MARKDOWN_BYTES = 128 * 1024

const NAME_LIMIT = 60
const DESCRIPTION_LIMIT = 2000
const INSTRUCTIONS_LIMIT = 20000
const MODEL_LIMIT = 200
const LIST_LIMIT = 100
const FILENAME_LIMIT = 60

const WRITE_TOOLS = new Set([
  'write',
  'edit',
  'multiedit',
  'multi_edit',
  'notebookedit',
  'notebook_edit',
  'bash',
  'shell',
  'sh',
  'terminal',
  'exec',
  'run',
  'patch',
  'apply_patch',
  'create_file',
  'delete_file',
  'str_replace_editor',
  'write_file',
  'edit_file'
])

const CORE_WRITE_TOOLS = ['write', 'edit', 'bash'] as const
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

export type AgentProfileMarkdownWarning =
  | { kind: 'truncated'; field: 'name' | 'description' | 'instructions' | 'skills' | 'mcpServers'; limit: number }
  | { kind: 'unmatched-skills'; names: readonly string[] }
  | { kind: 'unmatched-mcp'; names: readonly string[] }

export type ParseAgentProfileMarkdownOptions = {
  filename?: string | null
  installed: readonly AgentKind[]
  skillRepos?: readonly SkillRepo[]
  mcpServers?: readonly string[]
  defaultProviders?: Readonly<Partial<Record<AgentKind, string | null>>>
}

export type ParseAgentProfileMarkdownResult =
  | { ok: true; fields: AgentProfileFields; warnings: readonly AgentProfileMarkdownWarning[]; sourceName: string | null }
  | { ok: false; error: 'empty' | 'too-large' }

type PortableAgentProfile = Pick<
  AgentProfileFields,
  'name' | 'description' | 'instructions' | 'agent' | 'model' | 'effort' | 'capability' | 'delegationMode' | 'skills' | 'mcpServers' | 'audience'
>

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function truncateByGrapheme(value: string, limit: number): { text: string; truncated: boolean } {
  const clean = value.trim()
  if (clean.length <= limit) return { text: clean, truncated: false }
  const segments = new Intl.Segmenter().segment(clean.replace(/[\uD800-\uDFFF]/gu, '\uFFFD'))
  let result = ''
  for (const { segment } of segments) {
    if (result.length + segment.length > limit) break
    result += segment
  }
  return { text: result.trimEnd(), truncated: true }
}

function stringField(fields: Readonly<Record<string, unknown>>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = fields[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
    if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  }
  return null
}

function listField(fields: Readonly<Record<string, unknown>>, ...keys: string[]): readonly string[] | null {
  for (const key of keys) {
    if (!(key in fields)) continue
    const value = fields[key]
    if (value === null || value === undefined) return null
    if (Array.isArray(value)) {
      const items: string[] = []
      for (const entry of value) {
        if (typeof entry === 'string' && entry.trim()) items.push(entry.trim())
        else if (isPlainRecord(entry)) {
          for (const [name, config] of Object.entries(entry)) {
            if (config !== false && name.trim()) items.push(name.trim())
          }
        }
      }
      return items
    }
    if (isPlainRecord(value)) {
      return Object.entries(value)
        .filter(([name, config]) => config !== false && name.trim())
        .map(([name]) => name.trim())
    }
    if (typeof value === 'string') {
      return value.split(',').map((item) => item.trim()).filter(Boolean)
    }
  }
  return null
}

function extractHeadingName(body: string): string | null {
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    // CommonMark ATX closing hashes must be preceded by whitespace, preserving `# C#` / `# F#`.
    const heading = /^#\s+(.+?)(?:\s+#+)?$/.exec(trimmed)
    return heading?.[1]?.trim() || null
  }
  return null
}

function filenameBase(filename: string | null | undefined): string | null {
  if (!filename) return null
  const base = filename.trim().split(/[\\/]/).at(-1) ?? ''
  const stripped = base.replace(/\.(?:md|markdown)$/i, '').trim()
  return stripped || null
}

function toolBaseName(raw: string): string {
  return raw.replace(/\(.*$/, '').trim().toLowerCase()
}

function parseCapability(fields: Readonly<Record<string, unknown>>): 'readOnly' | 'develop' {
  const explicit = stringField(fields, 'capability')?.toLowerCase()
  if (explicit === 'develop' || explicit === 'readwrite' || explicit === 'read-write' || explicit === 'read_write' || explicit === 'write') return 'develop'
  if (explicit === 'readonly' || explicit === 'read-only' || explicit === 'read_only') return 'readOnly'

  const tools = fields.tools
  if (isPlainRecord(tools)) {
    const entries = Object.entries(tools)
    if (entries.some(([name, enabled]) => enabled === true && WRITE_TOOLS.has(toolBaseName(name)))) return 'develop'
    const disabled = new Set(entries.filter(([, enabled]) => enabled === false).map(([name]) => name.trim().toLowerCase()))
    if (tools['*'] === true && !CORE_WRITE_TOOLS.every((name) => disabled.has(name))) return 'develop'
    return 'readOnly'
  }

  const allowedList = listField(fields, 'tools')
  if (allowedList && allowedList.length > 0) {
    // Only unconditional bans (e.g. `Bash`, not `Bash(rm:*)`) cancel a write tool's allowance.
    const disallowed = new Set(
      (listField(fields, 'disallowedtools', 'disallowed_tools') ?? [])
        .filter((item) => !item.includes('('))
        .map((item) => item.trim().toLowerCase())
    )
    const allowsWrite = allowedList.some((tool) => {
      const base = toolBaseName(tool)
      return !disallowed.has(base) && WRITE_TOOLS.has(base)
    })
    return allowsWrite ? 'develop' : 'readOnly'
  }

  return 'readOnly'
}

function parseDelegationMode(raw: string | null): DelegationMode | null {
  if (!raw) return null
  const normalized = raw.trim().toLowerCase().replace(/[-_]/g, '')
  return DELEGATION_MODES.find((mode) => mode.toLowerCase() === normalized) ?? null
}

function resolveSkills(names: readonly string[], repos: readonly SkillRepo[]): { refs: SkillRef[]; unmatched: string[] } {
  const refs: SkillRef[] = []
  const seen = new Set<string>()
  const unmatched: string[] = []
  for (const raw of names) {
    const name = raw.trim()
    if (!name) continue
    const slash = name.indexOf('/')
    let matched: SkillRef | null = null
    if (slash > 0) {
      const repoId = name.slice(0, slash)
      const skillName = name.slice(slash + 1)
      const repo = repos.find((each) => each.id === repoId)
      if (repo?.skills.some((skill) => skill.problem === null && skill.name === skillName)) {
        matched = { repo: repo.id, skill: skillName }
      }
    } else {
      for (const repo of repos) {
        if (repo.skills.some((skill) => skill.problem === null && skill.name === name)) {
          matched = { repo: repo.id, skill: name }
          break
        }
      }
    }
    if (!matched) {
      unmatched.push(name)
      continue
    }
    const key = `${matched.repo}/${matched.skill}`
    if (!seen.has(key)) {
      seen.add(key)
      refs.push(matched)
    }
  }
  return { refs, unmatched }
}

function resolveMcpServers(names: readonly string[], available: readonly string[]): { servers: string[]; unmatched: string[] } {
  const known = new Set(available)
  const servers: string[] = []
  const seen = new Set<string>()
  const unmatched: string[] = []
  for (const raw of names) {
    const name = raw.trim()
    if (!name) continue
    if (!known.has(name)) {
      unmatched.push(name)
      continue
    }
    if (!seen.has(name)) {
      seen.add(name)
      servers.push(name)
    }
  }
  return { servers, unmatched }
}

export function parseAgentProfileMarkdown(text: string, options: ParseAgentProfileMarkdownOptions): ParseAgentProfileMarkdownResult {
  if (new TextEncoder().encode(text).byteLength > MAX_AGENT_PROFILE_MARKDOWN_BYTES) {
    return { ok: false, error: 'too-large' }
  }
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!clean.trim()) return { ok: false, error: 'empty' }

  const { fields: frontmatter, body, emptyFence } = splitFrontmatter(clean)
  if (emptyFence && !body.trim()) return { ok: false, error: 'empty' }

  const warnings: AgentProfileMarkdownWarning[] = []
  const fileName = filenameBase(options.filename)

  const rawName = stringField(frontmatter, 'name', 'title') ?? extractHeadingName(body) ?? fileName ?? ''
  const nameResult = truncateByGrapheme(rawName, NAME_LIMIT)
  if (nameResult.truncated) warnings.push({ kind: 'truncated', field: 'name', limit: NAME_LIMIT })

  const rawDescription = stringField(frontmatter, 'description', 'summary') ?? ''
  const descriptionResult = truncateByGrapheme(rawDescription, DESCRIPTION_LIMIT)
  if (descriptionResult.truncated) warnings.push({ kind: 'truncated', field: 'description', limit: DESCRIPTION_LIMIT })

  const rawInstructions = body.trim() || stringField(frontmatter, 'instructions', 'prompt', 'systemprompt', 'system_prompt') || ''
  const instructionsResult = truncateByGrapheme(rawInstructions, INSTRUCTIONS_LIMIT)
  if (instructionsResult.truncated) warnings.push({ kind: 'truncated', field: 'instructions', limit: INSTRUCTIONS_LIMIT })

  const capability = parseCapability(frontmatter)

  const rawAudience = stringField(frontmatter, 'audience')?.toLowerCase()
  const requestedAudience = rawAudience === 'channels' || rawAudience === 'both' ? rawAudience : 'user'

  const rawAgent = stringField(frontmatter, 'agent', 'engine')?.toLowerCase()
  const parsedAgent = rawAgent ? AgentKind.safeParse(rawAgent) : null
  const requestedAgent = parsedAgent?.success ? parsedAgent.data : null
  // Any kind can be one that only reads, told to; one with a read-only mode is picked first where
  // none was asked for.
  const supportsRole = (kind: AgentKind) => requestedAudience === 'user' || Boolean(agentDescriptor(kind).capabilities.lockdown)

  const agent: AgentKind = requestedAgent && (options.installed.length === 0 || options.installed.includes(requestedAgent)) && supportsRole(requestedAgent)
    ? requestedAgent
    : options.installed.find((kind) => supportsRole(kind) && (capability !== 'readOnly' || agentSupportsReadOnly(kind)))
      ?? options.installed.find(supportsRole)
      ?? options.installed[0]
      ?? AGENT_KINDS[0]

  const audience = requestedAudience !== 'user' && agentDescriptor(agent).capabilities.lockdown ? requestedAudience : 'user'
  const modelProvider = options.defaultProviders?.[agent] ?? null

  // Keep model/effort only when targeting the same engine without a local third-party provider
  // override: a model id from another account or catalog would conflict with the provider's list.
  const rawModel = stringField(frontmatter, 'model')
  const model = requestedAgent === agent && modelProvider === null && rawModel && rawModel.toLowerCase() !== 'inherit' && rawModel.length <= MODEL_LIMIT
    ? rawModel
    : null
  const rawEffort = stringField(frontmatter, 'effort')
  const effort = requestedAgent === agent && modelProvider === null && rawEffort && rawEffort.length <= MODEL_LIMIT
    ? rawEffort
    : null

  const parsedDelegation = parseDelegationMode(stringField(frontmatter, 'delegationmode', 'delegation_mode'))
  const delegationMode = capability === 'develop' && parsedDelegation && parsedDelegation in agentDescriptor(agent).modes
    ? parsedDelegation
    : null

  const skillList = listField(frontmatter, 'skills')
  let skills: SkillRef[] | null = null
  if (skillList !== null) {
    const resolved = resolveSkills(skillList, options.skillRepos ?? [])
    if (resolved.refs.length > LIST_LIMIT) warnings.push({ kind: 'truncated', field: 'skills', limit: LIST_LIMIT })
    skills = resolved.refs.slice(0, LIST_LIMIT)
    if (resolved.unmatched.length > 0) warnings.push({ kind: 'unmatched-skills', names: resolved.unmatched })
  }

  const mcpList = listField(frontmatter, 'mcpservers', 'mcp_servers')
  let mcpServers: string[] | null = null
  if (mcpList !== null) {
    const resolved = resolveMcpServers(mcpList, options.mcpServers ?? [])
    if (resolved.servers.length > LIST_LIMIT) warnings.push({ kind: 'truncated', field: 'mcpServers', limit: LIST_LIMIT })
    mcpServers = resolved.servers.slice(0, LIST_LIMIT)
    if (resolved.unmatched.length > 0) warnings.push({ kind: 'unmatched-mcp', names: resolved.unmatched })
  }

  const fields: AgentProfileFields = {
    name: nameResult.text,
    description: descriptionResult.text,
    instructions: instructionsResult.text,
    agent,
    model,
    effort,
    modelProvider,
    capability,
    delegationMode,
    skills,
    mcpServers,
    callableProfiles: [],
    callableSquads: [],
    audience
  }

  return { ok: true, fields, warnings, sourceName: options.filename?.trim() || null }
}

// Exports an agent profile as portable Markdown with YAML frontmatter. Machine-local bindings
// (modelProvider id, callable profile/squad UUIDs, channel connections) are intentionally omitted.
export function formatAgentProfileMarkdown(profile: PortableAgentProfile): string {
  const frontmatter: Record<string, unknown> = {}
  const name = profile.name.trim()
  if (name) frontmatter.name = name
  const description = (profile.description ?? '').replace(/\r\n?/g, '\n').trim()
  if (description) frontmatter.description = description
  frontmatter.agent = profile.agent
  const model = profile.model?.trim()
  if (model) frontmatter.model = model
  const effort = profile.effort?.trim()
  if (effort) frontmatter.effort = effort
  frontmatter.capability = profile.capability ?? 'readOnly'
  if (profile.capability === 'develop' && profile.delegationMode) {
    frontmatter.delegationMode = profile.delegationMode
  }
  if (profile.audience && profile.audience !== 'user') {
    frontmatter.audience = profile.audience
  }
  if (profile.skills != null) {
    frontmatter.skills = profile.skills.map((ref) => `${ref.repo}/${ref.skill}`)
  }
  if (profile.mcpServers != null) {
    frontmatter.mcpServers = [...profile.mcpServers]
  }
  const yaml = stringifyYaml(frontmatter, { lineWidth: 0 }).trimEnd()
  const instructions = (profile.instructions ?? '').replace(/\r\n?/g, '\n').trim()
  return instructions ? `---\n${yaml}\n---\n\n${instructions}\n` : `---\n${yaml}\n---\n`
}

export function agentProfileMarkdownFilename(name: string): string {
  const raw = name
    .normalize('NFC')
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  const trimmed = truncateByGrapheme(raw, FILENAME_LIMIT).text.replace(/-+$/g, '')
  if (!trimmed) return 'agent.md'
  return `${WINDOWS_RESERVED_NAME.test(trimmed) ? `${trimmed}-agent` : trimmed}.md`
}

export function downloadAgentProfileMarkdown(profile: PortableAgentProfile): void {
  const markdown = formatAgentProfileMarkdown(profile)
  const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = agentProfileMarkdownFilename(profile.name)
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
