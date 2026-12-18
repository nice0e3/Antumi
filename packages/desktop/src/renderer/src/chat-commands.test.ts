import { describe, expect, it } from 'vitest'
import type { SavedChatCommand } from '@antumi/protocol'
import { agentEntries, commandQuery, commandRange, commandSelection, expandPrompt, antumiEntries, insertCommand, isAgentCommand, matchCommands, offeredCommands, pinnedCommands, typedAntumiCommand } from './chat-commands'

const saved = (name: string, prompt: string, projectPath: string | null = null): SavedChatCommand => ({
  id: `00000000-0000-4000-8000-${name.padStart(12, '0').slice(-12)}`,
  name,
  description: '',
  prompt,
  projectPath,
  createdAt: 1
})

describe('commandQuery & commandRange', () => {
  it('reads the /query at the caret at the start or mid-text while ignoring paths, URLs, and mentions', () => {
    expect(commandQuery('/')).toBe('')
    expect(commandQuery('/rev')).toBe('rev')
    expect(commandQuery('/review main')).toBeNull()
    expect(commandRange('/', 1)).toEqual({ start: 0, end: 1, query: '', leadingSlash: true })
    expect(commandRange('/rev 检查方案', 4)).toEqual({ start: 0, end: 4, query: 'rev', leadingSlash: true })
    expect(commandRange('hi /rev', 7)).toEqual({ start: 3, end: 7, query: 'rev', leadingSlash: false })
    expect(commandRange('先用 /rev检查方案', 7)).toEqual({ start: 3, end: 7, query: 'rev', leadingSlash: false })
    expect(commandRange('先用/rev检查方案', 6)).toBeNull()
    expect(commandRange('前端/后端', 5)).toBeNull()
    expect(commandRange('(/rev', 5)).toBeNull()
    expect(commandRange('/skill-a /sk', 12)).toEqual({ start: 9, end: 12, query: 'sk', leadingSlash: false })
    expect(commandRange('请检查 /tmp/rev', 12)).toBeNull()
    expect(commandRange('https://example.com/docs', 24)).toBeNull()
    expect(commandRange('src/app.ts', 10)).toBeNull()
    expect(commandRange('./script.sh', 11)).toBeNull()
    expect(commandRange('@/Users', 7)).toBeNull()
    expect(commandRange('//', 2)).toBeNull()
    expect(commandRange('', 0)).toBeNull()
    expect(commandRange('文档/', 3, [{ start: 0, end: 3 }])).toBeNull()
    expect(commandRange('a.ts /sk', 8, [{ start: 0, end: 4 }])).toEqual({ start: 5, end: 8, query: 'sk', leadingSlash: false })
  })
})

describe('offeredCommands & insertCommand', () => {
  const entries = [
    ...antumiEntries([saved('fix', 'Fix $ARGUMENTS')], []),
    ...agentEntries([
      { name: 'compact', description: 'Compact context', argumentHint: null },
      { name: 'skill-a', description: 'Skill A', argumentHint: null, kind: 'skill', inline: true },
      { name: 'skill-b', description: 'Skill B', argumentHint: null, kind: 'skill' }
    ])
  ]

  it('offers all entries at the start and only skills mid-text', () => {
    const leading = commandRange('/', 1)!
    const middle = commandRange('先用 /', 4)!
    expect(offeredCommands(entries, leading).map((entry) => entry.name)).toEqual(['fix', 'compact', 'skill-a', 'skill-b'])
    expect(offeredCommands(entries, middle).map((entry) => entry.name)).toEqual(['skill-a'])
  })

  it.each(['/', '$'])('completes an inline %s query as native skill text', (sign) => {
    const text = `帮我使用 ${sign}skill 请检查`
    const range = commandRange(text, text.indexOf(' 请检查'))!
    const picks = offeredCommands(entries, range)
    expect(picks.map(entry => entry.name)).toEqual(['skill-a'])
    const pick = commandSelection(picks[0]!, false, '$')
    expect(insertCommand(text, range, pick.text).text).toBe('帮我使用 $skill-a 请检查')
    expect(commandRange(`帮我使用${sign}skill`)).toBeNull()
    expect(offeredCommands(entries, commandRange('$')!)).toEqual(picks)
  })

  it('replaces only the active /query, preserves surrounding text, and supports consecutive skill picks', () => {
    const firstRange = commandRange('先用 /sk检查方案', 6)!
    const first = insertCommand('先用 /sk检查方案', firstRange, '/skill-a ')
    expect(first).toEqual({
      from: 3,
      to: 6,
      insert: '/skill-a ',
      text: '先用 /skill-a 检查方案',
      caret: 12
    })

    const nextText = `${first.text.slice(0, first.caret)}/${first.text.slice(first.caret)}`
    const secondRange = commandRange(nextText, first.caret + 1)!
    const second = insertCommand(nextText, secondRange, '/skill-b ')
    expect(second).toEqual({
      from: 12,
      to: 13,
      insert: '/skill-b ',
      text: '先用 /skill-a /skill-b 检查方案',
      caret: 21
    })
  })

  it('avoids doubling horizontal spaces and keeps newlines intact', () => {
    const spacedRange = commandRange('先用 /sk 检查方案', 6)!
    expect(insertCommand('先用 /sk 检查方案', spacedRange, '/skill-a ')).toEqual({
      from: 3,
      to: 6,
      insert: '/skill-a',
      text: '先用 /skill-a 检查方案',
      caret: 12
    })

    const newlineRange = commandRange('先用 /sk\n下一行', 6)!
    expect(insertCommand('先用 /sk\n下一行', newlineRange, '/skill-a ')).toEqual({
      from: 3,
      to: 6,
      insert: '/skill-a ',
      text: '先用 /skill-a \n下一行',
      caret: 12
    })
  })
})

describe('agentEntries', () => {
  it('tells an agent\'s skills from its commands, older cores\' all being commands', () => {
    expect(agentEntries([
      { name: 'compact', description: '', argumentHint: null },
      { name: 'demo', description: '', argumentHint: null, kind: 'skill' }
    ]).map((entry) => entry.source === 'agent' && entry.kind)).toEqual(['command', 'skill'])
  })

  it('uses built-in argument rules with older cores and respects a rule sent by the stage', () => {
    const review = { name: 'review', description: '', argumentHint: '[branch]' }
    const builtIn = [{ ...review, argumentMode: 'single' }] as const
    expect(isAgentCommand('/review feature/branch', agentEntries([review], builtIn))).toBe(true)
    expect(isAgentCommand('/review inspect the source', agentEntries([review], builtIn))).toBe(false)
    expect(isAgentCommand('/review inspect the source', agentEntries([{ ...review, argumentMode: 'any' }], builtIn))).toBe(true)
  })
})

describe('command selection before the first message', () => {
  it('leaves a skill in the input for the task, on Enter as well as Tab', () => {
    const skill = agentEntries([{ name: 'review', description: 'Review code', argumentHint: null, kind: 'skill' }])[0]!
    expect(commandSelection(skill, false)).toEqual({ text: '/review ', send: false })
    expect(commandSelection(skill, true)).toEqual({ text: '/review ', send: false })
  })

  it('completes a draft command even when its agent does not distinguish skills', () => {
    const command = agentEntries([{ name: 'review-pr', description: '', argumentHint: null }])[0]!
    expect(commandSelection(command, true)).toEqual({ text: '/review-pr ', send: false })
    expect(commandSelection(command, false)).toEqual({ text: '/review-pr', send: true })
  })

  it('still expands the user’s own commands and leaves their arguments to fill in', () => {
    const entries = antumiEntries([saved('explain', 'Explain this project'), saved('fix', 'Fix $ARGUMENTS')], [])
    expect(commandSelection(entries[0]!, false)).toEqual({ text: 'Explain this project', send: false })
    expect(commandSelection(entries[1]!, false)).toEqual({ text: '/fix ', send: false })
  })
})

describe('matchCommands', () => {
  const entries = [
    ...antumiEntries([saved('fix-test', 'Fix $ARGUMENTS')], []),
    ...agentEntries([
      { name: 'compact', description: 'Free up context', argumentHint: null },
      { name: 'code-review', description: 'Review the diff', argumentHint: null },
      { name: 'init', description: 'Write CLAUDE.md for the codebase', argumentHint: null }
    ])
  ]

  it('puts names that start with the query ahead of names and descriptions that have it', () => {
    expect(matchCommands(entries, 'co').map((entry) => entry.name)).toEqual(['compact', 'code-review', 'init'])
    expect(matchCommands(entries, 'review').map((entry) => entry.name)).toEqual(['code-review'])
  })

  it('offers everything for a bare slash, in each source\'s order', () => {
    expect(matchCommands(entries, '').map((entry) => entry.name)).toEqual(['fix-test', 'compact', 'code-review', 'init'])
  })
})

describe('antumiEntries', () => {
  it('offers a project\'s commands only in conversations on it', () => {
    const commands = [saved('all', 'x'), saved('repo', 'y', '/work/repo'), saved('other', 'z', '/work/other')]
    expect(antumiEntries(commands, ['/work/repo']).map((entry) => entry.name)).toEqual(['all', 'repo'])
    expect(antumiEntries(commands, []).map((entry) => entry.name)).toEqual(['all'])
  })

  it('says a command takes arguments when its prompt has a place for them', () => {
    const [withArgs, without] = antumiEntries([saved('a', 'Fix $ARGUMENTS'), saved('b', 'Explain\nthe code')], [])
    expect(withArgs?.argumentHint).toBe('参数')
    expect(without).toMatchObject({ argumentHint: null, description: 'Explain' })
  })
})

describe('pinnedCommands', () => {
  it('shows the pinned commands a conversation offers, in the order they were pinned', () => {
    const commands = [
      { ...saved('late', 'x'), pinnedAt: 30 },
      saved('loose', 'y'),
      { ...saved('early', 'z', '/work/repo'), pinnedAt: 10 },
      { ...saved('elsewhere', 'w', '/work/other'), pinnedAt: 20 }
    ]
    expect(pinnedCommands(commands, ['/work/repo']).map((command) => command.name)).toEqual(['early', 'late'])
    expect(pinnedCommands(commands, []).map((command) => command.name)).toEqual(['late'])
  })
})

describe('expandPrompt', () => {
  it('puts what was typed in each place the prompt leaves for it', () => {
    expect(expandPrompt('Fix $ARGUMENTS, then test $ARGUMENTS', ' login ')).toBe('Fix login, then test login')
    expect(expandPrompt('Fix $ARGUMENTS', '')).toBe('Fix')
  })

  it('adds what was typed after a prompt that leaves no place for it', () => {
    expect(expandPrompt('Explain the code', 'in auth.ts')).toBe('Explain the code\n\nin auth.ts')
    expect(expandPrompt('Explain the code', '')).toBe('Explain the code')
  })
})

describe('typedAntumiCommand', () => {
  const entries = [...antumiEntries([saved('fix', 'Fix $ARGUMENTS')], []), ...agentEntries([{ name: 'compact', description: '', argumentHint: null }])]

  it('finds the user\'s own command a message names, whatever its case', () => {
    expect(typedAntumiCommand('/Fix the login\ntest', entries)).toMatchObject({ command: { name: 'fix' }, args: 'the login\ntest' })
    expect(typedAntumiCommand('/fix', entries)).toMatchObject({ args: '' })
  })

  it('leaves the agent\'s commands and plain messages alone', () => {
    expect(typedAntumiCommand('/compact', entries)).toBeNull()
    expect(typedAntumiCommand('please /fix', entries)).toBeNull()
  })
})
