import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { discoverNativeRuleFiles } from './native-rule-discovery'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('discoverNativeRuleFiles', () => {
  it('discovers project and user-level native rule files and deduplicates shared user files', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'antumi-native-rules-'))
    dirs.push(root)
    const project = path.join(root, 'repo')
    const home = path.join(root, 'home')
    await mkdir(path.join(project, '.cursor', 'rules'), { recursive: true })
    await mkdir(path.join(project, '.claude', 'rules'), { recursive: true })
    await mkdir(path.join(project, '.agents', 'rules'), { recursive: true })
    await mkdir(path.join(home, '.gemini'), { recursive: true })
    await mkdir(path.join(home, '.claude', 'rules'), { recursive: true })
    await writeFile(path.join(project, 'AGENTS.md'), '# Project agents\n')
    await writeFile(path.join(project, 'CLAUDE.md'), '@AGENTS.md\n')
    await writeFile(path.join(project, '.cursor', 'rules', 'frontend.mdc'), 'Use React\n')
    await writeFile(path.join(project, '.claude', 'rules', 'testing.md'), 'Run vitest\n')
    await writeFile(path.join(project, '.agents', 'rules', 'style.md'), 'Keep files small\n')
    const geminiGlobal = path.join(home, '.gemini', 'GEMINI.md')
    const userRulesDir = path.join(home, '.claude', 'rules')
    await writeFile(geminiGlobal, '# Global Gemini rules\n')
    await writeFile(path.join(userRulesDir, 'style.md'), 'Keep diffs small\n')
    // Codex's .rules files say which commands run unasked: not coding rules.
    await writeFile(path.join(userRulesDir, 'default.rules'), 'allow("pnpm test")\n')

    const found = await discoverNativeRuleFiles([project], ['claude', 'codex', 'cursor', 'gemini', 'antigravity'], {
      homeDir: home,
      lookup: (agent) => (agent === 'gemini' || agent === 'antigravity')
        ? [{ path: geminiGlobal, kind: 'GEMINI.md' }]
        : agent === 'claude'
          ? [{ path: userRulesDir, kind: 'rules' }]
          : []
    })

    const displays = found.map((each) => `${each.scope}:${each.displayPath}`)
    expect(displays).toContain('project:AGENTS.md')
    expect(displays).toContain('project:CLAUDE.md')
    expect(displays).toContain('project:.cursor/rules/frontend.mdc')
    expect(displays).toContain('project:.claude/rules/testing.md')
    expect(displays).toContain('project:.agents/rules/style.md')
    expect(displays).toContain('user:~/.claude/rules/style.md')
    expect(displays).not.toContain('user:~/.claude/rules/default.rules')
    const userGemini = found.find((each) => each.scope === 'user' && each.kind === 'GEMINI.md')
    expect(userGemini).toBeDefined()
    expect(userGemini?.displayPath).toBe('~/.gemini/GEMINI.md')
    expect(userGemini?.agents).toEqual(['gemini', 'antigravity'])
    const projectAgents = found.find((each) => each.scope === 'project' && each.kind === 'AGENTS.md')
    expect(projectAgents?.agents).toContain('antigravity')
  })

  it('ignores symlinks inside a project that escape the project root', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'antumi-native-escape-'))
    dirs.push(root)
    const project = path.join(root, 'repo')
    const outside = path.join(root, 'secret.md')
    await mkdir(project, { recursive: true })
    await writeFile(outside, 'secret')
    try {
      await symlink(outside, path.join(project, 'CLAUDE.md'))
    } catch {
      // Windows without Developer Mode may disallow symlinks; skip assertion cleanly if OS refuses.
      return
    }
    const found = await discoverNativeRuleFiles([project], ['claude'], { lookup: () => [] })
    expect(found).toEqual([])
  })
})
