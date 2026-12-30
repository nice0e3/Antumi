import { describe, expect, it } from 'vitest'
import type { SquadMember, SquadWork, Task } from '@antumi/protocol'
import { compactPromptDocument, promptBriefNotice, PROMPT_BRIEF_INLINE_LIMIT } from './prompt-brief'
import { squadMemberBrief, squadMemberPrompt } from './squad-prompt'

const task = { id: 't1', title: '资料调研' } as Task
const member = { id: 'm1', name: '资料调研员', role: '资料调研员', agent: 'claude', capability: 'readOnly' } as SquadMember
const work = { id: 'w1', memberId: 'm1', capability: 'readOnly', instruction: '核对五组语义，输出一张 Markdown 表。' } as SquadWork

describe('squad member prompt budget', () => {
  it('keeps short work and context inline in one document', () => {
    const context = '仓库 /repo，只读。'
    const document = squadMemberBrief(work, context)
    const digest = compactPromptDocument(document)
    expect(digest).toEqual({ text: document, compacted: false })
    const prompt = squadMemberPrompt(task, member, work, digest.text)
    expect(prompt).toContain('## 工作指令')
    expect(prompt).toContain('核对五组语义')
    expect(prompt).toContain('## 任务上下文')
    expect(prompt).toContain('仓库 /repo，只读。')
    expect(prompt).toContain('回合结束会被系统当作这次工作的最终交付，之后不会自动唤醒你')
    expect(prompt).not.toContain('prompt-briefs')
  })

  it('replaces an overlong document with a bounded excerpt and heading index', () => {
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
    const digest = compactPromptDocument(long, 900)
    expect(digest.compacted).toBe(true)
    expect(digest.text.length).toBeLessThanOrEqual(900)
    expect(digest.text).toContain('【文档标题索引】')
    expect(digest.text).toContain('## M1 任务身份与异步作业')
    expect(digest.text).toContain('## M2 RPC 通道接线')
    expect(digest.text).not.toContain('B'.repeat(600))
    expect(digest.text).toContain('完整内容见任务说明书文件')
    expect(PROMPT_BRIEF_INLINE_LIMIT).toBe(3200)
  })

  it('points the member at one shared read-only brief instead of repeating the full document', () => {
    const longContext = '# 计划\n' + '规划全文 '.repeat(3000)
    const document = squadMemberBrief(work, longContext)
    const digest = compactPromptDocument(document)
    expect(digest.compacted).toBe(true)
    const briefPath = '/home/antumi/sessions/prompt-briefs/t1/member-1234.md'
    const prompt = squadMemberPrompt(task, member, work, { text: digest.text, path: briefPath })
    expect(prompt).toContain(briefPath)
    expect(prompt).toContain('先看下面的标题索引')
    expect(prompt).toContain('## 工作指令')
    expect(prompt).toContain('核对五组语义')
    expect(prompt.length).toBeLessThan(document.length * 0.5)
    expect(digest.text.length).toBeLessThanOrEqual(PROMPT_BRIEF_INLINE_LIMIT)
  })

  it('moves a long work instruction into the brief too', () => {
    const longWork = { ...work, instruction: '指令'.repeat(4000) } as SquadWork
    const document = squadMemberBrief(longWork, '仓库 /repo')
    const digest = compactPromptDocument(document)
    expect(digest.compacted).toBe(true)
    const prompt = squadMemberPrompt(task, member, longWork, { text: digest.text, path: '/tmp/member.md' })
    expect(prompt).not.toContain('指令'.repeat(1800))
    expect(prompt).toContain(promptBriefNotice('/tmp/member.md', digest.text))
  })
})
