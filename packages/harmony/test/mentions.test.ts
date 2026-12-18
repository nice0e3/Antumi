import { describe, expect, it } from 'vitest'
import { AGENT_KINDS, agentDescriptor } from '@antumi/protocol'
import { agentPicks, commandPicks, expandSaved, filePicks, placePick, rankPicks, pathText, readsPathMentions, savedCommands, squadPicks, squadText, triggerAt } from '../entry/src/main/ets/model/mentions'
import type { Suggestion } from '../entry/src/main/ets/model/mentions'

// The phone's @ and / as the desktop's composer has them (chat-mentions.ts, chat-commands.ts).
describe('the HarmonyOS @ and / menus', () => {
  it('knows which agents read @path, as their descriptors say', () => {
    for (const kind of AGENT_KINDS) expect(readsPathMentions(kind), kind).toBe(agentDescriptor(kind).capabilities.pathMentions)
  })

  it('finds the @word or /word at the caret', () => {
    expect(triggerAt('look at @src/ma', 15)).toEqual({ kind: 'mention', leadingSlash: false, start: 8, end: 15, query: 'src/ma' })
    // Chinese runs straight into it; an address is no mention.
    expect(triggerAt('看看@READ', 7)).toEqual({ kind: 'mention', leadingSlash: false, start: 2, end: 7, query: 'READ' })
    expect(triggerAt('mail me@host', 12)).toBeNull()
    // Only the part before the caret is replaced.
    expect(triggerAt('@abc def', 2)).toEqual({ kind: 'mention', leadingSlash: false, start: 0, end: 2, query: 'a' })
    // Command and skill lookups preserve following text.
    expect(triggerAt('/rev', 4)).toEqual({ kind: 'command', leadingSlash: true, start: 0, end: 4, query: 'rev' })
    expect(triggerAt('/review the diff', 7)?.query).toBe('review')
    expect(triggerAt('see /tmp', 8)).toEqual({ kind: 'command', leadingSlash: false, start: 4, end: 8, query: 'tmp' })
    expect(triggerAt('see /tmp/re', 11)).toBeNull()
    expect(placePick('请看@然后继续', triggerAt('请看@然后继续', 3)!, 'a.ts')).toEqual({ text: '请看 a.ts 然后继续', caret: 8 })
  })

  it('keeps prefix-only skills at the start and inserts consecutive inline skills before existing prose', () => {
    const inline = { name: 'check', description: '', argumentHint: null, skill: true, inline: true }
    const prefix = { name: 'skill:review', description: '', argumentHint: null, skill: true }
    const commands = [inline, prefix, { ...prefix, name: 'compact', skill: false }]
    expect(commandPicks(triggerAt('/', 1)!, commands, []).map((pick) => pick.name)).toEqual(['check', 'skill:review', 'compact'])
    const text = '/check 再用 /ch复核'
    const range = triggerAt(text, text.indexOf('复'))!
    const picks = commandPicks(range, commands, [])
    expect(picks.map((pick) => pick.name)).toEqual(['check'])
    expect(placePick(text, range, picks[0]!.text).text).toBe('/check 再用 $check 复核')
    expect(commandPicks(triggerAt('$', 1)!, commands, []).map(pick => pick.text)).toEqual(['$check'])
    expect(triggerAt('前文$check', 7)).toBeNull()
    const twice = '请看 a.ts @然后继续'
    expect(placePick(twice, triggerAt(twice, twice.indexOf('@') + 1)!, 'b.ts').text).toBe('请看 a.ts b.ts 然后继续')
  })

  it('ranks names that start with the query first, then names and details with it', () => {
    const pick = (name: string, detail = ''): Suggestion => ({ kind: 'command', name, detail, text: `/${name}`, takesArguments: false })
    const ranked = rankPicks([pick('preview'), pick('review'), pick('compact', 'make a review short'), pick('init')], 'rev')
    expect(ranked.map((each) => each.name)).toEqual(['review', 'preview', 'compact'])
  })

  it('writes a file as each agent reads it, and puts it in apart from what runs into it', () => {
    const found = [
      { path: '/w/app/src/main.ts', root: '/w/app', relative: 'src/main.ts', kind: 'file' },
      { path: '/w/api/my docs', root: '/w/api', relative: 'my docs', kind: 'directory' }
    ]
    expect(filePicks(found, 'claude', '/w/app').map((each) => each.text)).toEqual(['@src/main.ts', '@"/w/api/my docs/"'])
    expect(filePicks(found, 'codex', '/w/app').map((each) => [each.name, each.detail, each.text])).toEqual([['main.ts', 'src', 'src/main.ts'], ['my docs/', '', '`/w/api/my docs/`']])
    expect(pathText('/review', null, false, 'codex')).toBe('`/review`')
    const trigger = triggerAt('fix @ma please', 7)!
    expect(placePick('fix @ma please', trigger, '@src/main.ts')).toEqual({ text: 'fix @src/main.ts please', caret: 17 })
    // A pick into text that runs straight into the word (Chinese) is set apart from it.
    expect(placePick('看看@ma', triggerAt('看看@ma', 5)!, '@src/main.ts')).toEqual({ text: '看看 @src/main.ts ', caret: 16 })
    expect(placePick('@ma', triggerAt('@ma', 3)!, '@src/main.ts')).toEqual({ text: '@src/main.ts ', caret: 13 })
  })

  it('names the agents and teams a conversation may call as core reads them', () => {
    expect(agentPicks([{ name: '审查员', description: 'reviews' }, { description: 'no name' }]).map((each) => [each.name, each.text])).toEqual([['审查员', '@审查员']])
    const team = '33333333-3333-4333-8333-333333333333'
    expect(squadPicks([{ squad: { id: team, name: 'Web [beta]', description: 'ships' } }])[0]).toMatchObject({ name: 'Web [beta]', detail: 'ships', text: `[@Web \\[beta\\]](antumi://squad/${team})` })
    expect(squadText(team, 'Ops')).toBe(`[@Ops](antumi://squad/${team})`)
  })

  it('offers the user\'s own commands where their project matches, and expands one sent by name', () => {
    const saved = savedCommands([
      { name: 'review', description: 'Review', prompt: 'Review $ARGUMENTS carefully', projectPath: null },
      { name: 'ship', description: '', prompt: 'Ship it', projectPath: '/w/app' },
      { name: 'other', description: '', prompt: 'x', projectPath: '/w/elsewhere' },
      { description: 'nameless', prompt: 'x' }
    ], ['/w/app'])
    expect(saved.map((each) => each.name)).toEqual(['review', 'ship'])
    const local = { name: 'local', description: '', prompt: 'Local', projectPath: 'C:\\code' }
    expect(savedCommands([local], ['C:\\code\\repo'])).toHaveLength(1)
    expect(savedCommands([local], ['C:\\'])).toHaveLength(0)
    expect(expandSaved('/review the login page', saved)).toBe('Review the login page carefully')
    expect(expandSaved('/Ship', saved)).toBe('Ship it')
    expect(expandSaved('/compact', saved)).toBeNull()
    expect(expandSaved('not a command', saved)).toBeNull()
  })
})
