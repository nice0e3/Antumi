import { describe, expect, it } from 'vitest'
import { DEFAULT_INVESTIGATION_PROMPT } from '@antumi/protocol'
import { automaticInstructions, investigationBrief } from './investigation-brief'

const source = { provider: 'demo', instance: 'default', name: 'Demo', key: 'D-1', url: 'https://example.test/D-1' }
const snapshot = { markdown: 'It breaks', fetchedAt: 0, images: [] }

describe('investigationBrief', () => {
  it('stops at a finding when opened by hand', () => {
    const brief = investigationBrief(source, snapshot, [])
    expect(brief).toContain('缺什么信息就问我')
    expect(brief).toContain('到这里停下，不要修改代码')
    expect(brief).toContain('缺陷要定位根因')
    expect(brief).toContain('需求要看现在是怎么实现的')
  })

  it('hands over only the issue when automatic, leaving what to do to the prompt', () => {
    const brief = investigationBrief(source, snapshot, [], 0, true)
    expect(brief).toContain('It breaks')
    expect(brief).not.toContain('请这样分析')
  })
})

describe('automaticInstructions', () => {
  it('sends the default prompt when the user wrote none, and their own otherwise', () => {
    expect(automaticInstructions('', false).startsWith(DEFAULT_INVESTIGATION_PROMPT['zh-CN'])).toBe(true)
    expect(automaticInstructions('  只给结论  ', false).startsWith('只给结论\n\n')).toBe(true)
  })

  it('explains automatic creation and the draft available after takeover', () => {
    const allowed = automaticInstructions('', true)
    expect(allowed).toContain('source_task_create')
    const refused = automaticInstructions('', false)
    expect(refused).toContain('只有工具返回方案待确认时，才提示用户可在结论下点「开始执行」')
    expect(refused).toContain('source_task_create 保存执行方案')
    for (const text of [allowed, refused]) {
      expect(text).toContain('PR 类事项按用户授权在本会话审查、修复、验证和合并')
      expect(text).toContain('在本会话直接处理或不建任务时，按当前权限在本会话继续')
      expect(text).toContain('source_report')
    }
  })

  it('lists the saved agents the hub may give the task to, and none for a bare hub', () => {
    const executors = [{ id: 'b6f1c1d2-0000-4000-8000-000000000001', name: '修复', description: '只改后端', agent: 'codex' as const }]
    const listed = automaticInstructions('', true, executors)
    expect(listed).toContain('profileId')
    expect(listed).toContain('- 修复（profileId：b6f1c1d2-0000-4000-8000-000000000001，agent：codex）：只改后端')
    expect(automaticInstructions('', true)).not.toContain('profileId')
  })
})
