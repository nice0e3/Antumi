import type { AgentProfileFields } from '@antumi/protocol'
import {
  parseAgentProfileMarkdown,
  type AgentProfileMarkdownWarning,
  type ParseAgentProfileMarkdownOptions
} from './agent-profile-markdown'

// Importing a folder or a repository of agent files at once: which files to read, which of them are
// agents, and how the rows the user picks from are told apart. No UI here.

// A collection's own pages, not agents; matched by file name, whatever the folder.
const NOT_AGENT_FILES = new Set(['readme', 'changelog', 'contributing', 'license', 'licence'])
export const MAX_BATCH_FILES = 200
const GROUP_NAME_LIMIT = 40

function baseName(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? ''
}

export function isMarkdownFile(path: string): boolean {
  return /\.(md|markdown)$/i.test(baseName(path))
}

export function isAgentCandidatePath(path: string): boolean {
  if (!isMarkdownFile(path)) return false
  const stem = baseName(path).replace(/\.(md|markdown)$/i, '').toLowerCase()
  if (NOT_AGENT_FILES.has(stem)) return false
  // Hidden folders and dependencies hold tooling, not a collection's agents.
  return !path.split('/').slice(0, -1).some((part) => part.startsWith('.') || part === 'node_modules')
}

export type BatchRow = {
  id: string
  name: string
  description: string
  fields: AgentProfileFields
  warnings: readonly AgentProfileMarkdownWarning[]
  // Skills or MCP servers the file names that this machine lacks.
  skippedResources: boolean
}

// A file is an agent when it names itself (frontmatter name or a # heading). The file's own name is
// not taken as one: every README would pass.
export function parseBatchRow(id: string, text: string, options: Omit<ParseAgentProfileMarkdownOptions, 'filename'>): BatchRow | null {
  const parsed = parseAgentProfileMarkdown(text, { ...options, filename: null })
  if (!parsed.ok || !parsed.fields.name.trim()) return null
  return {
    id,
    name: parsed.fields.name,
    description: parsed.fields.description ?? '',
    fields: parsed.fields,
    warnings: parsed.warnings,
    skippedResources: parsed.warnings.some((warning) => warning.kind === 'unmatched-skills' || warning.kind === 'unmatched-mcp')
  }
}

export function existingNameSet(profiles: readonly { name: string }[]): Set<string> {
  return new Set(profiles.map((profile) => profile.name.trim().toLowerCase()))
}

export function isExistingName(existing: ReadonlySet<string>, name: string): boolean {
  return existing.has(name.trim().toLowerCase())
}

export function filterRows<T extends { name: string; description: string }>(rows: readonly T[], query: string): T[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...rows]
  return rows.filter((row) => `${row.name}\n${row.description}`.toLowerCase().includes(needle))
}

const GITHUB_HOSTS = new Set(['github.com', 'www.github.com'])

// A repository root or a /tree/ link; a file (/blob/, raw) stays the single-file flow.
export function isGithubFolderLink(link: string): boolean {
  const url = parseUrl(link)
  if (!url || !GITHUB_HOSTS.has(url.hostname)) return false
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts.length === 2) return true
  return parts.length >= 4 && parts[2] === 'tree'
}

// The group a folder's agents go in is named after the folder, or the repository for its root.
export function groupNameFromLink(link: string): string | null {
  const url = parseUrl(link)
  if (!url) return null
  const parts = url.pathname.split('/').filter(Boolean)
  const last = parts.length >= 4 && parts[2] === 'tree' ? parts[parts.length - 1] : parts[1]
  return groupName(last?.replace(/\.git$/i, '') ?? '')
}

export function groupName(name: string): string | null {
  const clean = decodeSegment(name).trim().slice(0, GROUP_NAME_LIMIT).trim()
  return clean || null
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function parseUrl(link: string): URL | null {
  try {
    return new URL(link.trim())
  } catch {
    return null
  }
}

// Runs worker over items with at most limit in flight; a worker handles its own failure (one that
// throws ends its lane and rejects the whole). Resolves once every item is done.
export async function runLimited<T>(items: readonly T[], limit: number, worker: (item: T, index: number) => Promise<void>, onSettled?: (settled: number) => void): Promise<void> {
  let next = 0
  let settled = 0
  const lane = async () => {
    while (next < items.length) {
      const index = next++
      try {
        await worker(items[index]!, index)
      } finally {
        onSettled?.(++settled)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane))
}
