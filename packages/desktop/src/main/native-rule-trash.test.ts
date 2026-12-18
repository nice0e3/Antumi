import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeRuleFile } from '@antumi/protocol'
import { trashNativeRuleFile, type NativeRuleTrashCoreLookup } from './native-rule-trash'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function makeTempRoot(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'antumi-native-rule-trash-'))
  dirs.push(dir)
  return dir
}

function fakeCore(config: {
  knownProjects?: readonly string[]
  discover: (projectPaths: readonly string[]) => readonly NativeRuleFile[]
}) {
  const close = vi.fn()
  const discoverNativeFiles = vi.fn(async (projectPaths: readonly string[]) => config.discover(projectPaths))
  const lookup: NativeRuleTrashCoreLookup = {
    knownProjects: async () => config.knownProjects ?? [],
    discoverNativeFiles,
    close
  }
  return { lookup, discoverNativeFiles, close }
}

describe('trashNativeRuleFile', () => {
  it('moves an authorized user-global native rule file to trash using core canonical path', async () => {
    const root = await makeTempRoot()
    const claudeDir = path.join(root, '.claude')
    await mkdir(claudeDir, { recursive: true })
    const file = path.join(claudeDir, 'CLAUDE.md')
    await writeFile(file, '# Claude rules\n', 'utf8')

    const trashItem = vi.fn(async () => {})
    const core = fakeCore({
      discover: () => [{
        path: file,
        displayPath: '~/.claude/CLAUDE.md',
        scope: 'user',
        kind: 'CLAUDE.md',
        agents: ['claude'],
        bytes: 15
      }]
    })

    const result = await trashNativeRuleFile(
      { path: file, projectPaths: [] },
      { isLocalBackend: () => true, connectCore: async () => core.lookup, trashItem }
    )

    expect(result).toEqual({ ok: true, path: file, displayPath: '~/.claude/CLAUDE.md' })
    expect(trashItem).toHaveBeenCalledTimes(1)
    expect(trashItem).toHaveBeenCalledWith(file)
    expect(core.close).toHaveBeenCalledTimes(1)
  })

  it('moves a project native rule file only when its project is known to core', async () => {
    const root = await makeTempRoot()
    const projectDir = path.join(root, 'repo')
    await mkdir(projectDir, { recursive: true })
    const agentsMd = path.join(projectDir, 'AGENTS.md')
    await writeFile(agentsMd, '# Repo rules\n', 'utf8')

    const trashItem = vi.fn(async () => {})
    const core = fakeCore({
      knownProjects: [projectDir],
      discover: (projects) => projects.includes(projectDir) ? [{
        path: agentsMd,
        displayPath: 'AGENTS.md',
        scope: 'project',
        kind: 'AGENTS.md',
        agents: ['codex'],
        bytes: 13
      }] : []
    })

    const result = await trashNativeRuleFile(
      { path: agentsMd, projectPaths: [projectDir] },
      { isLocalBackend: () => true, connectCore: async () => core.lookup, trashItem }
    )

    expect(result).toEqual({ ok: true, path: agentsMd, displayPath: 'AGENTS.md' })
    expect(core.discoverNativeFiles).toHaveBeenCalledWith([projectDir])
    expect(trashItem).toHaveBeenCalledWith(agentsMd)
  })

  it('rejects a different rule path that resolves to the same file', async () => {
    const root = await makeTempRoot()
    const rules = path.join(root, '.claude', 'rules')
    const original = path.join(rules, 'original')
    const alias = path.join(rules, 'alias')
    const file = path.join(original, 'rule.md')
    await mkdir(original, { recursive: true })
    await writeFile(file, '# Rules\n', 'utf8')
    await symlink(original, alias, process.platform === 'win32' ? 'junction' : 'dir')

    const trashItem = vi.fn(async () => {})
    const core = fakeCore({
      knownProjects: [root],
      discover: () => [{
        path: path.join(alias, 'rule.md'),
        displayPath: '.claude/rules/alias/rule.md',
        scope: 'project',
        kind: '.claude/rules',
        agents: ['claude'],
        bytes: 8
      }]
    })

    const result = await trashNativeRuleFile(
      { path: file, projectPaths: [root] },
      { isLocalBackend: () => true, connectCore: async () => core.lookup, trashItem }
    )

    expect(result).toEqual({ ok: false, reason: 'not-found' })
    expect(trashItem).not.toHaveBeenCalled()
  })

  it('rejects forged projectPaths that are not known to core', async () => {
    const root = await makeTempRoot()
    const forgedDir = path.join(root, 'untrusted-folder')
    await mkdir(forgedDir, { recursive: true })
    const forgedRule = path.join(forgedDir, 'CLAUDE.md')
    await writeFile(forgedRule, '# Forged\n', 'utf8')

    const trashItem = vi.fn(async () => {})
    const core = fakeCore({
      knownProjects: [],
      discover: (projects) => projects.includes(forgedDir) ? [{
        path: forgedRule,
        displayPath: 'CLAUDE.md',
        scope: 'project',
        kind: 'CLAUDE.md',
        agents: ['claude'],
        bytes: 9
      }] : []
    })

    const result = await trashNativeRuleFile(
      { path: forgedRule, projectPaths: [forgedDir] },
      { isLocalBackend: () => true, connectCore: async () => core.lookup, trashItem }
    )

    expect(result).toEqual({ ok: false, reason: 'not-found' })
    expect(core.discoverNativeFiles).toHaveBeenCalledWith([])
    expect(trashItem).not.toHaveBeenCalled()
    expect(core.close).toHaveBeenCalledTimes(1)
  })

  it('rejects arbitrary non-native files and directories fail-closed', async () => {
    const root = await makeTempRoot()
    const secretFile = path.join(root, 'secrets.env')
    await writeFile(secretFile, 'API_KEY=123\n', 'utf8')

    const trashItem = vi.fn(async () => {})
    const core = fakeCore({ discover: () => [] })

    const fileResult = await trashNativeRuleFile(
      { path: secretFile, projectPaths: [] },
      { isLocalBackend: () => true, connectCore: async () => core.lookup, trashItem }
    )
    expect(fileResult).toEqual({ ok: false, reason: 'not-found' })

    const dirResult = await trashNativeRuleFile(
      { path: root, projectPaths: [] },
      { isLocalBackend: () => true, connectCore: async () => core.lookup, trashItem }
    )
    expect(dirResult).toEqual({ ok: false, reason: 'not-found' })
    expect(trashItem).not.toHaveBeenCalled()
  })

  it('refuses non-local backends without connecting to core or trashing', async () => {
    const connectCore = vi.fn(async () => null)
    const trashItem = vi.fn(async () => {})

    const result = await trashNativeRuleFile(
      { path: '/home/user/.claude/CLAUDE.md', projectPaths: [] },
      { isLocalBackend: () => false, connectCore, trashItem }
    )

    expect(result).toEqual({ ok: false, reason: 'remote-backend' })
    expect(connectCore).not.toHaveBeenCalled()
    expect(trashItem).not.toHaveBeenCalled()
  })

  it('rejects relative or invalid paths and surfaces trashItem failures safely', async () => {
    const trashItem = vi.fn(async () => {
      throw new Error('EPERM: file in use')
    })

    expect(await trashNativeRuleFile(
      { path: 'relative/CLAUDE.md', projectPaths: [] },
      { isLocalBackend: () => true, connectCore: async () => null, trashItem }
    )).toEqual({ ok: false, reason: 'invalid-request' })

    expect(await trashNativeRuleFile(
      { path: '/abs/path\0CLAUDE.md', projectPaths: [] },
      { isLocalBackend: () => true, connectCore: async () => null, trashItem }
    )).toEqual({ ok: false, reason: 'invalid-request' })

    const root = await makeTempRoot()
    const file = path.join(root, 'CLAUDE.md')
    await writeFile(file, '# Rules\n', 'utf8')
    const core = fakeCore({
      discover: () => [{
        path: file,
        displayPath: '~/.claude/CLAUDE.md',
        scope: 'user',
        kind: 'CLAUDE.md',
        agents: ['claude'],
        bytes: 8
      }]
    })

    const failed = await trashNativeRuleFile(
      { path: file, projectPaths: [] },
      { isLocalBackend: () => true, connectCore: async () => core.lookup, trashItem }
    )
    expect(failed).toEqual({ ok: false, reason: 'trash-failed', detail: 'EPERM: file in use' })
    expect(core.close).toHaveBeenCalledTimes(1)
  })
})
