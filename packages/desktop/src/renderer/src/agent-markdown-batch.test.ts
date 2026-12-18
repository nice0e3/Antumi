import { describe, expect, it } from 'vitest'
import {
  existingNameSet,
  filterRows,
  groupNameFromLink,
  isAgentCandidatePath,
  isExistingName,
  isGithubFolderLink,
  parseBatchRow,
  runLimited
} from './agent-markdown-batch'

const options = { installed: ['claude'] as const, defaultProviders: {} }

describe('isAgentCandidatePath', () => {
  it('keeps markdown files and drops a collection’s own pages', () => {
    expect(isAgentCandidatePath('agents/reviewer.md')).toBe(true)
    expect(isAgentCandidatePath('a/b.MARKDOWN')).toBe(true)
    expect(isAgentCandidatePath('README.md')).toBe(false)
    expect(isAgentCandidatePath('docs/Changelog.md')).toBe(false)
    expect(isAgentCandidatePath('CONTRIBUTING.md')).toBe(false)
    expect(isAgentCandidatePath('LICENSE.md')).toBe(false)
    expect(isAgentCandidatePath('notes.txt')).toBe(false)
    expect(isAgentCandidatePath('.github/agent.md')).toBe(false)
    expect(isAgentCandidatePath('node_modules/x/agent.md')).toBe(false)
  })
})

describe('parseBatchRow', () => {
  it('takes a frontmatter name or a heading as an agent', () => {
    expect(parseBatchRow('a', '---\nname: reviewer\ndescription: Reviews\n---\nDo it.', options)?.name).toBe('reviewer')
    expect(parseBatchRow('b', '# Planner\n\nPlans work.', options)?.name).toBe('Planner')
  })
  it('leaves out text that names nothing', () => {
    expect(parseBatchRow('c', 'Just some prose with no title.', options)).toBeNull()
    expect(parseBatchRow('d', '   ', options)).toBeNull()
  })
  it('notes skills the machine lacks', () => {
    const row = parseBatchRow('e', '---\nname: x\nskills: [nope]\n---\nBody', options)
    expect(row?.skippedResources).toBe(true)
  })
})

describe('existing names', () => {
  it('match without case or padding', () => {
    const existing = existingNameSet([{ name: 'Reviewer ' }])
    expect(isExistingName(existing, ' reviewer')).toBe(true)
    expect(isExistingName(existing, 'planner')).toBe(false)
  })
})

describe('filterRows', () => {
  it('searches name and description', () => {
    const rows = [{ name: 'A', description: 'security' }, { name: 'B', description: 'docs' }]
    expect(filterRows(rows, 'SEC')).toEqual([rows[0]])
    expect(filterRows(rows, '')).toHaveLength(2)
  })
})

describe('GitHub folder links', () => {
  it('tells a repository or folder from a file', () => {
    expect(isGithubFolderLink('https://github.com/o/r')).toBe(true)
    expect(isGithubFolderLink('https://github.com/o/r/')).toBe(true)
    expect(isGithubFolderLink('https://github.com/o/r/tree/main/agents')).toBe(true)
    expect(isGithubFolderLink('https://github.com/o/r/blob/main/agents/a.md')).toBe(false)
    expect(isGithubFolderLink('https://raw.githubusercontent.com/o/r/main/a.md')).toBe(false)
    expect(isGithubFolderLink('nonsense')).toBe(false)
  })
  it('names the group after the folder or the repository', () => {
    expect(groupNameFromLink('https://github.com/o/my-agents')).toBe('my-agents')
    expect(groupNameFromLink('https://github.com/o/r.git')).toBe('r')
    expect(groupNameFromLink('https://github.com/o/r/tree/main/engineering/%E5%AE%A1%E6%9F%A5')).toBe('审查')
    expect(groupNameFromLink('https://github.com/o/r/tree/main')).toBe('main')
  })
})

describe('runLimited', () => {
  it('never has more than the limit in flight and finishes all', async () => {
    let active = 0
    let peak = 0
    const done: number[] = []
    await runLimited([1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
      active++
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active--
      done.push(item)
    })
    expect(peak).toBe(3)
    expect(done.sort()).toEqual([1, 2, 3, 4, 5, 6, 7])
  })
  it('reports each item settled', async () => {
    const progress: number[] = []
    await runLimited([1, 2, 3], 2, async () => undefined, (n) => progress.push(n))
    expect(progress).toEqual([1, 2, 3])
  })
})
