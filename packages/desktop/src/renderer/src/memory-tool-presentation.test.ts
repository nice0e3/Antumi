import { afterEach, describe, expect, it } from 'vitest'
import { AgentMemory, describeForgottenMemory, describeMemoryWrite, type ChatItem, type MemoryWriteOutcome } from '@antumi/protocol'
import { toolIconKind, toolLabel, toolTitle } from './chat-tools'
import { setLocale } from './i18n'
import { isMemoryTool, memoryNoteProfile, memoryRowLabel, memoryRunSummary, memoryToolLabel, memoryToolTitle, memoryWrite } from './memory-tool-presentation'

type Tool = Extract<ChatItem, { kind: 'tool' }>
const call = (name: string, input: unknown, status: Tool['status'] = 'done', output: string | null = null) => ({ name, input: JSON.stringify(input), output, status, title: 'driver fallback' })
afterEach(() => setLocale('zh-CN'))

describe('memory tool presentation', () => {
  it('reads a kept entry as remembered, with its words, under both MCP spellings', () => {
    for (const name of ['mcp__antumi__memory_save', 'antumi.memory_save']) {
      const saved = call(name, { text: '提交信息用英文', scope: 'everywhere' })
      expect(toolLabel(saved.name, null, saved.status)).toBe('记住了')
      expect(toolTitle(saved)).toBe('提交信息用英文')
      expect(toolIconKind(name)).toBe('memory')
    }
    expect(toolLabel('antumi.memory_forget', null, 'done')).toBe('忘掉了')
    setLocale('en')
    expect(toolLabel('antumi.memory_save', null, 'done')).toBe('Remembered')
  })

  it('reads a dropped entry by its words, which only core\'s answer carries', () => {
    const answer = describeForgottenMemory('k3f9', '提交信息用英文')
    for (const name of ['mcp__antumi__memory_forget', 'antumi.memory_forget']) expect(toolTitle(call(name, { id: 'k3f9' }, 'done', answer))).toBe('提交信息用英文')
    // Its id while the call runs, where core refused it, and for a call answered without the words:
    // an older conversation, or an older core.
    expect(toolTitle(call('antumi.memory_forget', { id: 'k3f9' }, 'running'))).toBe('k3f9')
    expect(toolTitle(call('antumi.memory_forget', { id: 'k3f9' }, 'failed', '没能删掉：没有 id 为 k3f9 的记忆，可能已经删掉了'))).toBe('k3f9')
    expect(toolTitle(call('antumi.memory_forget', { id: 'k3f9' }, 'done', describeForgottenMemory('k3f9')))).toBe('k3f9')
    expect(toolTitle(call('antumi.memory_forget', { id: 'k3f9' }))).toBe('k3f9')
    // What saving answers is never read as the entry's words.
    expect(toolTitle(call('antumi.memory_save', { text: '回复用中文' }, 'done', answer))).toBe('回复用中文')
  })

  it('never reads as kept while the call runs or after core refused it', () => {
    expect(toolLabel('antumi.memory_save', null, 'running')).toBe('存入记忆')
    expect(toolLabel('antumi.memory_save')).toBe('存入记忆')
    expect((['failed', 'denied', 'interrupted'] as const).map((status) => memoryToolLabel('antumi.memory_save', status))).toEqual(['没记住', '没记住', '没记住'])
    expect(toolLabel('antumi.memory_forget', null, 'failed')).toBe('没忘掉')
  })

  it('reads a caller\'s entry for an agent it may call as a note left with that agent', () => {
    const PROFILE = '44444444-4444-4444-8444-444444444444'
    for (const name of ['mcp__antumi__antumi_agent_remember', 'antumi.antumi_agent_remember']) {
      const noted = call(name, { profileId: PROFILE, text: '审阅时先看测试', scope: 'project' })
      expect(isMemoryTool(name)).toBe(true)
      expect(toolLabel(name, null, 'done')).toBe('给智能体留了一条记忆')
      expect(toolTitle(noted)).toBe('审阅时先看测试')
      expect(memoryNoteProfile(noted)).toBe(PROFILE)
      expect(toolIconKind(name)).toBe('memory')
    }
    const note = call('antumi.antumi_agent_remember', { profileId: PROFILE, text: '审阅时先看测试' })
    expect(memoryRowLabel(note, 'done', { agent: '审查员' })).toBe('给 审查员 留了一条记忆')
    // Unnamed while it is not kept, and for an agent since deleted.
    expect([memoryRowLabel(note, 'running', { agent: '审查员' }), memoryRowLabel(note, 'failed', { agent: '审查员' }), memoryRowLabel(note, 'done')]).toEqual(['给智能体留一条记忆', '没留下记忆', '给智能体留了一条记忆'])
    expect(toolLabel('antumi.antumi_agent_remember', null, 'failed')).toBe('没留下记忆')
    expect(memoryNoteProfile(call('antumi.memory_save', { profileId: PROFILE, text: 'x' }))).toBeNull()
  })

  // What core answers a write, as its tool hands it to the agent: the sentence, then whatever else.
  const answer = (outcome: MemoryWriteOutcome, status: AgentMemory['status'], project: string | null = null) =>
    `${describeMemoryWrite({ outcome, memory: AgentMemory.parse({ id: '3fa91c02', profileId: 'p', project, text: 'x', origin: 'agent', status, source: null, createdAt: 1, updatedAt: 1 }) })}\n它现在还不会出现在你的指令里。`
  const saved = (outcome: MemoryWriteOutcome, status: AgentMemory['status'] = 'active') => call('antumi.memory_save', { text: '依赖用 pnpm 安装' }, 'done', answer(outcome, status))

  it('never reads a write core held for the user as kept, and says it waits for them', () => {
    const held = saved('saved', 'pending')
    expect(memoryWrite(held)).toEqual({ id: '3fa91c02', scope: 'everywhere', pending: true, outcome: 'saved' })
    expect(memoryRowLabel(held, 'done')).toBe('记下了，待你确认')
    expect(memoryRowLabel(held, 'done', { standing: 'waiting' })).toBe('记下了，待你确认')
    for (const outcome of ['folded', 'replaced', 'replaced-missing', 'replace-held'] as const) expect(memoryRowLabel(saved(outcome, 'pending'), 'done')).toBe('记下了，待你确认')
    // One that named an entry it may not replace: accepting it removes nothing.
    expect(memoryRowLabel(saved('replace-refused', 'pending'), 'done')).toBe('单独记下了，待你确认')
    const note = call('antumi.antumi_agent_remember', { profileId: 'p', text: '审阅时先看测试' }, 'done', answer('saved', 'pending', '/work/shop-web'))
    expect(memoryWrite(note)).toMatchObject({ scope: 'project', pending: true })
    expect(memoryRowLabel(note, 'done', { agent: '审查员', standing: 'waiting' })).toBe('给 审查员 留了一条，待你确认')
    expect(memoryRowLabel(note, 'done')).toBe('给智能体留了一条，待你确认')
    setLocale('en')
    expect(memoryRowLabel(held, 'done')).toBe('Noted, awaiting your review')
    expect(memoryRowLabel(note, 'done', { agent: 'Reviewer' })).toBe('Left Reviewer a note, awaiting your review')
  })

  it('reads a held write by how it stands now: put to use since, or deleted', () => {
    const held = saved('replace-held', 'pending')
    expect(memoryRowLabel(held, 'done', { standing: 'accepted' })).toBe('记住了')
    expect(memoryRowLabel(held, 'done', { standing: 'gone' })).toBe('记下后已删除')
    const note = call('antumi.antumi_agent_remember', { profileId: 'p', text: 'x' }, 'done', answer('saved', 'pending'))
    expect(memoryRowLabel(note, 'done', { agent: '审查员', standing: 'accepted' })).toBe('给 审查员 留了一条记忆')
    expect(memoryRowLabel(note, 'done', { agent: '审查员', standing: 'gone' })).toBe('给 审查员 留的一条已删除')
  })

  it('says what became of a write that is in use, each outcome in its own words', () => {
    expect((['saved', 'folded', 'replaced', 'replaced-missing', 'replace-refused'] as const).map((outcome) => memoryRowLabel(saved(outcome), 'done')))
      .toEqual(['记住了', '已经记着', '改记为', '记成了新的一条', '已经记着，没有替换'])
    const note = (outcome: MemoryWriteOutcome) => call('antumi.antumi_agent_remember', { profileId: 'p', text: 'x' }, 'done', answer(outcome, 'active'))
    expect(memoryRowLabel(note('saved'), 'done', { agent: '审查员' })).toBe('给 审查员 留了一条记忆')
    expect(memoryRowLabel(note('folded'), 'done', { agent: '审查员' })).toBe('审查员 已经记着')
    expect(memoryRowLabel(note('folded'), 'done')).toBe('智能体已经记着')
  })

  it('reads a write as it always did where core did not say what became of it', () => {
    // An older conversation or core, an answer cut off, a refusal, a call still running.
    for (const output of [null, '已保存。', '{"id":"3fa91c02"}']) {
      const old = call('antumi.memory_save', { text: 'x' }, 'done', output)
      expect(memoryWrite(old)).toBeNull()
      expect(memoryRowLabel(old, 'done', { standing: 'waiting' })).toBe('记住了')
    }
    const refused = call('antumi.memory_save', { text: 'x' }, 'failed', answer('saved', 'pending'))
    expect(memoryWrite(refused)).toBeNull()
    expect(memoryRowLabel(refused, 'failed')).toBe('没记住')
    expect(memoryRowLabel(call('antumi.memory_save', { text: 'x' }, 'running'), 'running')).toBe('存入记忆')
    // Dropping an entry answers in another sentence, and is never a write.
    const dropped = call('antumi.memory_forget', { id: 'k3f9' }, 'done', answer('saved', 'pending'))
    expect(memoryWrite(dropped)).toBeNull()
    expect(memoryRowLabel(dropped, 'done')).toBe('忘掉了')
    expect(memoryRowLabel(call('Read', {}), 'done')).toBeNull()
  })

  it('sums a turn\'s many memory calls up by what came of each, the waiting ones apart', () => {
    const dropped = call('antumi.memory_forget', { id: 'k3f9' }, 'done', describeForgottenMemory('k3f9', 'x'))
    const note = call('antumi.antumi_agent_remember', { profileId: 'p', text: 'x' }, 'done', answer('saved', 'active'))
    const held = [saved('saved', 'pending'), saved('replace-held', 'pending'), saved('replace-refused', 'pending')]
    const tools = [saved('saved'), saved('replaced'), saved('replaced-missing'), call('antumi.memory_save', { text: '旧会话' }), dropped, dropped, note, saved('folded'), saved('replace-refused'), ...held]
    expect(memoryRunSummary(tools)).toEqual({ text: '记住了 4 条，忘掉了 2 条，给智能体留了 1 条，2 条已经记着', waiting: 3 })
    // The held ones as they stand now: accepted counts as kept, deleted is said, the rest still wait.
    const now = new Map([[held[0], 'accepted'], [held[1], 'gone'], [held[2], 'waiting']] as const)
    expect(memoryRunSummary(tools, (tool) => now.get(tool) ?? null)).toEqual({ text: '记住了 5 条，忘掉了 2 条，给智能体留了 1 条，2 条已经记着，1 条已删除', waiting: 1 })
    // What is still running or was refused is not counted as anything kept.
    expect(memoryRunSummary([call('antumi.memory_save', { text: 'x' }, 'running'), call('antumi.memory_save', { text: 'x' }, 'failed'), saved('saved', 'pending')])).toEqual({ text: '', waiting: 1 })
    setLocale('en')
    expect(memoryRunSummary([saved('saved'), dropped]).text).toBe('Remembered 1，forgot 1')
  })

  it('keeps the driver title when the arguments were cut off, and leaves other tools alone', () => {
    expect(memoryToolTitle({ ...call('antumi.memory_save', null), input: '{"text":"提交信' })).toBe('driver fallback')
    expect(memoryToolTitle({ ...call('antumi.memory_save', null), input: null })).toBe('driver fallback')
    for (const name of ['mcp__other__memory_save', 'antumi.memory_future', 'Read']) {
      expect(isMemoryTool(name)).toBe(false)
      expect(memoryToolLabel(name, 'done')).toBeNull()
      expect(memoryToolTitle(call(name, { text: 'x' }))).toBeNull()
    }
    expect(toolIconKind('mcp__other__memory_save')).toBe('tool')
    expect(toolTitle(call('Read', { text: 'x' }))).toBe('driver fallback')
  })
})
