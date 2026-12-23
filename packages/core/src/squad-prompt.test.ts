import { describe, expect, it } from 'vitest'
import type { SquadMember, SquadWork, Task } from '@antumi/protocol'
import { compactSquadContext, squadMemberPrompt, SQUAD_CONTEXT_INLINE_LIMIT } from './squad-prompt'

const task = { id: 't1', title: '资料调研' } as Task
const member = { id: 'm1', name: '资料调研员', role: '资料调研员', agent: 'claude', capability: 'readOnly' } as SquadMember
const work = { id: 'w1', memberId: 'm1', capability: 'readOnly', instruction: '核对五组语义，输出一张 Markdown 表。' } as SquadWork

describe('squad member prompt budget', () => {
  it('keeps short task context inline', () => {
    const context = '仓库 /repo，只读。'
    const digest = compactSquadContext(context)
    expect(digest).toEqual({ text: context, compacted: false })
    const prompt = squadMemberPrompt(task, member, work, digest.text)
    expect(prompt).toContain('任务上下文：\n仓库 /repo，只读。')
    expect(prompt).not.toContain('squad-briefs')
    expect(prompt).toContain('核对五组语义')
  })

  it('replaces an overlong plan with a bounded excerpt and heading index', () => {
    const long = [
      '# 总任务：六处结构性缺口',
      '目标说明' + 'A'.repeat(600),
      '## M1 任务身份与异步作业',
      '细节' + 'B'.repeat(4000),
      '## M2 RPC 通道接线',
      '细节' + 'C'.repeat(4000),
      '## M6 Lua 自动化',
      '细节' + 'D'.repeat(4000)
    ].join('\n')
    const digest = compactSquadContext(long, 900)
    expect(digest.compacted).toBe(true)
    expect(digest.text.length).toBeLessThanOrEqual(900)
    expect(digest.text).toContain('【文档标题索引】')
    expect(digest.text).toContain('## M1 任务身份与异步作业')
    expect(digest.text).toContain('## M2 RPC 通道接线')
    expect(digest.text).not.toContain('B'.repeat(600))
    expect(digest.text).toContain('完整内容见任务上下文文件')
    expect(SQUAD_CONTEXT_INLINE_LIMIT).toBe(3200)
  })

  it('points the member at one shared read-only brief instead of repeating the full plan', () => {
    const long = '# 计划\n' + '规划全文 '.repeat(3000)
    const digest = compactSquadContext(long)
    expect(digest.compacted).toBe(true)
    const prompt = squadMemberPrompt(task, member, work, digest.text, '/home/antumi/sessions/squad-briefs/t1/context.md')
    expect(prompt).toContain('/home/antumi/sessions/squad-briefs/t1/context.md')
    expect(prompt).toContain('先按需阅读与当前工作相关的章节')
    expect(prompt).toContain('工作指令：\n核对五组语义')
    expect(prompt.length).toBeLessThan(long.length * 0.5)
    expect(digest.text.length).toBeLessThanOrEqual(SQUAD_CONTEXT_INLINE_LIMIT)
  })
})
