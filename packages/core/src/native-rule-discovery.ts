import { readdir, realpath, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { AGENT_KINDS, normalizeRuleProjectKey, type AgentKind, type NativeRuleFile } from '@antumi/protocol'
import { adapterOf } from './agents'

// Standard project-level rule files and directories read natively by external coding CLIs.
const PROJECT_RULE_FILES: readonly { relative: string; kind: string; agents: readonly AgentKind[] }[] = [
  { relative: 'AGENTS.md', kind: 'AGENTS.md', agents: AGENT_KINDS },
  { relative: 'AGENTS.override.md', kind: 'AGENTS.override.md', agents: ['codex'] },
  { relative: 'CLAUDE.md', kind: 'CLAUDE.md', agents: ['claude'] },
  { relative: 'CLAUDE.local.md', kind: 'CLAUDE.local.md', agents: ['claude'] },
  { relative: path.join('.claude', 'CLAUDE.md'), kind: '.claude/CLAUDE.md', agents: ['claude'] },
  { relative: 'GEMINI.md', kind: 'GEMINI.md', agents: ['gemini', 'antigravity'] },
  { relative: path.join('.gemini', 'GEMINI.md'), kind: '.gemini/GEMINI.md', agents: ['gemini', 'antigravity'] },
  { relative: path.join('.agents', 'rules.json'), kind: '.agents/rules.json', agents: ['antigravity'] },
  { relative: '.cursorrules', kind: '.cursorrules', agents: ['cursor'] },
  { relative: 'CODEBUDDY.md', kind: 'CODEBUDDY.md', agents: ['codebuddy', 'workbuddy'] },
  { relative: 'QODER.md', kind: 'QODER.md', agents: ['qoder', 'qodercn'] },
  { relative: 'TRAE.md', kind: 'TRAE.md', agents: ['trae'] }
]

const PROJECT_RULE_DIRS: readonly { relative: string; kind: string; extensions: readonly string[]; agents: readonly AgentKind[] }[] = [
  { relative: path.join('.claude', 'rules'), kind: '.claude/rules', extensions: ['.md'], agents: ['claude'] },
  { relative: path.join('.cursor', 'rules'), kind: '.cursor/rules', extensions: ['.mdc', '.md'], agents: ['cursor'] },
  { relative: path.join('.agents', 'rules'), kind: '.agents/rules', extensions: ['.md', '.mdc'], agents: ['antigravity', 'gemini'] },
  { relative: path.join('.agent', 'rules'), kind: '.agent/rules', extensions: ['.md', '.mdc'], agents: ['antigravity', 'gemini'] },
  { relative: path.join('_agents', 'rules'), kind: '_agents/rules', extensions: ['.md', '.mdc'], agents: ['antigravity'] },
  { relative: path.join('_agent', 'rules'), kind: '_agent/rules', extensions: ['.md', '.mdc'], agents: ['antigravity'] },
  { relative: path.join('.kiro', 'steering'), kind: '.kiro/steering', extensions: ['.md'], agents: ['kiro'] },
  { relative: path.join('.qoder', 'rules'), kind: '.qoder/rules', extensions: ['.md', '.mdc'], agents: ['qoder', 'qodercn'] },
  { relative: path.join('.codebuddy', 'rules'), kind: '.codebuddy/rules', extensions: ['.md', '.mdc'], agents: ['codebuddy', 'workbuddy'] },
  { relative: path.join('.trae', 'rules'), kind: '.trae/rules', extensions: ['.md', '.mdc'], agents: ['trae'] }
]

const USER_DIR_EXTENSIONS: readonly string[] = ['.md', '.mdc']
const MAX_DIR_ENTRIES = 40
const MAX_DIR_DEPTH = 1

type NativeRuleSpec = { path: string; kind: string }
type NativeRuleLookup = (agent: AgentKind) => readonly NativeRuleSpec[]

const adapterNativeRules = (env: NodeJS.ProcessEnv): NativeRuleLookup => (agent) => adapterOf(agent).nativeRuleFiles?.(env) ?? []

function isWithinRoot(rootReal: string, targetReal: string): boolean {
  const rootKey = normalizeRuleProjectKey(rootReal)
  const targetKey = normalizeRuleProjectKey(targetReal)
  return targetKey === rootKey || targetKey.startsWith(`${rootKey}/`)
}

function formatUserPath(filePath: string, homeDir: string): string {
  const rel = path.relative(homeDir, filePath)
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return `~/${rel.replaceAll('\\', '/')}`
  }
  return filePath
}

async function scanDirectoryRules(
  rootReal: string,
  dirPath: string,
  kind: string,
  extensions: readonly string[],
  agents: readonly AgentKind[],
  scope: 'project' | 'user',
  displayBase: (full: string) => string,
  depth = 0,
  found: NativeRuleFile[] = []
): Promise<NativeRuleFile[]> {
  let names: string[]
  try {
    names = (await readdir(dirPath)).sort()
  } catch {
    return found
  }
  for (const name of names) {
    if (found.length >= MAX_DIR_ENTRIES || name.startsWith('.')) continue
    const full = path.join(dirPath, name)
    const real = await realpath(full).catch(() => null)
    if (!real) continue
    if (scope === 'project' && !isWithinRoot(rootReal, real)) continue
    const info = await stat(real).catch(() => null)
    if (!info) continue
    if (info.isDirectory()) {
      if (depth < MAX_DIR_DEPTH) {
        await scanDirectoryRules(rootReal, full, kind, extensions, agents, scope, displayBase, depth + 1, found)
      }
      continue
    }
    if (!info.isFile()) continue
    const lower = name.toLowerCase()
    if (!extensions.some((ext) => lower.endsWith(ext))) continue
    found.push({
      path: full,
      displayPath: displayBase(full),
      scope,
      kind,
      agents: [...agents],
      bytes: info.size
    })
  }
  return found
}

// Read-only discovery of native rule files in the given projects and user config homes.
// Never modifies files, skips unreadable or symlink-escaping entries safely across all platforms.
export async function discoverNativeRuleFiles(
  projectPaths: readonly string[],
  agents: readonly AgentKind[] = AGENT_KINDS,
  options: { env?: NodeJS.ProcessEnv; lookup?: NativeRuleLookup; homeDir?: string } = {}
): Promise<NativeRuleFile[]> {
  const env = options.env ?? process.env
  const lookup = options.lookup ?? adapterNativeRules(env)
  const homeDir = options.homeDir ?? os.homedir()
  const agentSet = new Set(agents)
  const byReal = new Map<string, NativeRuleFile>()

  const add = (real: string, entry: NativeRuleFile) => {
    const key = normalizeRuleProjectKey(real)
    const prior = byReal.get(key)
    if (prior) {
      for (const agent of entry.agents) {
        if (!prior.agents.includes(agent)) prior.agents.push(agent)
      }
      return
    }
    byReal.set(key, entry)
  }

  for (const project of [...new Set(projectPaths)]) {
    if (!project) continue
    const rootReal = await realpath(project).catch(() => null)
    if (!rootReal) continue
    const projectLabel = path.basename(project) || project
    const multiProject = projectPaths.length > 1
    const display = (full: string) => {
      const rel = path.relative(project, full).replaceAll('\\', '/')
      return multiProject ? `${projectLabel}/${rel}` : rel
    }

    for (const candidate of PROJECT_RULE_FILES) {
      const matchedAgents = candidate.agents.filter((agent) => agentSet.has(agent))
      if (matchedAgents.length === 0) continue
      const full = path.join(project, candidate.relative)
      const real = await realpath(full).catch(() => null)
      if (!real || !isWithinRoot(rootReal, real)) continue
      const info = await stat(real).catch(() => null)
      if (!info?.isFile()) continue
      add(real, {
        path: full,
        displayPath: display(full),
        scope: 'project',
        kind: candidate.kind,
        agents: matchedAgents,
        bytes: info.size
      })
    }

    for (const dirSpec of PROJECT_RULE_DIRS) {
      const matchedAgents = dirSpec.agents.filter((agent) => agentSet.has(agent))
      if (matchedAgents.length === 0) continue
      const dirPath = path.join(project, dirSpec.relative)
      const entries = await scanDirectoryRules(rootReal, dirPath, dirSpec.kind, dirSpec.extensions, matchedAgents, 'project', display)
      for (const entry of entries) {
        const real = await realpath(entry.path).catch(() => entry.path)
        add(real, entry)
      }
    }
  }

  for (const agent of agents) {
    for (const spec of lookup(agent)) {
      const real = await realpath(spec.path).catch(() => null)
      if (!real) continue
      const info = await stat(real).catch(() => null)
      if (!info) continue
      if (info.isFile()) {
        add(real, {
          path: spec.path,
          displayPath: formatUserPath(spec.path, homeDir),
          scope: 'user',
          kind: spec.kind,
          agents: [agent],
          bytes: info.size
        })
      } else if (info.isDirectory()) {
        const entries = await scanDirectoryRules(real, spec.path, spec.kind, USER_DIR_EXTENSIONS, [agent], 'user', (full) => formatUserPath(full, homeDir))
        for (const entry of entries) {
          const entryReal = await realpath(entry.path).catch(() => entry.path)
          add(entryReal, entry)
        }
      }
    }
  }

  return [...byReal.values()]
}
