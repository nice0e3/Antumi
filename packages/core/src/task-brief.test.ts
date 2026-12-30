import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { BriefProgress, CORE_FEATURES, briefCounts, rpcSchemas } from '@antumi/protocol'
import { ConversationService } from './conversation-service'
import { TaskService } from './task-service'
import {
  briefSnapshotText,
  draftBriefItems,
  extractBriefItems,
  mergeBriefItems,
  promptBriefNotice,
  promptDocumentText,
  renderBriefDocument
} from './prompt-brief'

const taskDocument = [
  '# 任务：实现登录',
  '## 背景',
  '背景说明',
  '## P0 · 必须完成',
  '- [ ] 实现登录接口（验收：校验用户名密码并返回 token）',
  '- [x] 补充数据库迁移',
  '## P1 · 重要',
  '1. 写单元测试',
  '- P2: 整理文档',
  '## 涉及的文件',
  '1. 不应该被提取',
  '```md',
  '- [ ] 代码块里的不算',
  '```'
].join('\n')

describe('task brief parsing and rendering', () => {
  it('extracts prioritized checklist items, keeps ticks and skips file lists and code blocks', () => {
    const items = extractBriefItems(taskDocument)
    expect(items.map((item) => [item.id, item.priority, item.title, item.verify, item.done])).toEqual([
      ['P0-1', 'P0', '实现登录接口', '校验用户名密码并返回 token', false],
      ['P0-2', 'P0', '补充数据库迁移', null, true],
      ['P1-1', 'P1', '写单元测试', null, false],
      ['P2-1', 'P2', '整理文档', null, false]
    ])
    expect(items.some((item) => item.title.includes('不应该'))).toBe(false)
    expect(items.some((item) => item.title.includes('代码块'))).toBe(false)
  })

  it('replans items while preserving ticks and notes for matching titles', () => {
    const previous = extractBriefItems(taskDocument).map((item) => item.id === 'P0-1' ? { ...item, done: true, note: '已验证' } : item)
    const items = draftBriefItems([
      { title: '实现登录接口', priority: 'P0', verify: '新的验收标准' },
      { title: '补充数据库迁移', priority: 'P0' },
      { title: '补集成测试' },
      { title: '可选优化', priority: 'P2' }
    ], previous)
    expect(items.map((item) => item.id)).toEqual(['P0-1', 'P0-2', 'P1-1', 'P2-1'])
    expect([items[0]?.title, items[0]?.done, items[0]?.note, items[0]?.verify]).toEqual(['实现登录接口', true, '已验证', '新的验收标准'])
    expect([items[1]?.title, items[1]?.done]).toEqual(['补充数据库迁移', true])
    expect([items[2]?.title, items[2]?.priority, items[2]?.done]).toEqual(['补集成测试', 'P1', false])
    expect([items[3]?.title, items[3]?.priority]).toEqual(['可选优化', 'P2'])
  })

  it('merges a regenerated base with saved progress without losing completed items', () => {
    const previous = extractBriefItems(taskDocument).map((item) => item.id === 'P0-2' ? { ...item, note: '迁移完成' } : item)
    const merged = mergeBriefItems(extractBriefItems('## P0\n- [ ] 实现登录接口'), previous)
    const login = merged.find((item) => item.title === '实现登录接口')
    const migration = merged.find((item) => item.title === '补充数据库迁移')
    expect([login?.id, login?.done]).toEqual(['P0-1', false])
    expect([migration?.done, migration?.note]).toEqual([true, '迁移完成'])
    expect(merged.map((item) => item.priority)).toEqual(['P0', 'P0', 'P1', 'P2'])
  })

  it('renders checkboxes, priority groups, progress and activity notes', () => {
    const items = draftBriefItems([
      { title: '第一步', priority: 'P0', verify: '测试通过' },
      { title: '第二步', priority: 'P1' }
    ])
    const progress = BriefProgress.parse({
      items: items.map((item, index) => index === 0 ? { ...item, done: true, note: '已运行测试' } : item),
      notes: [{ at: 1_700_000_000_000, text: '已运行测试', itemId: 'P0-1' }],
      updatedAt: 1_700_000_100_000
    })
    const counts = briefCounts(progress)
    expect([counts.total, counts.done, counts.percent, counts.next?.id]).toEqual([2, 1, 50, 'P1-1'])
    const markdown = renderBriefDocument('# 原文', progress)
    expect(markdown).toContain('- [x] **P0-1** 第一步（验收：测试通过；备注：已运行测试）')
    expect(markdown).toContain('- [ ] **P1-1** 第二步')
    expect(markdown).toContain('已完成：1/2（50%）')
    expect(markdown).toContain('### P0 · 必须完成（1/1）')
    expect(markdown).toContain('## 进度记录')
    expect(markdown).toContain('已运行测试')
    expect(markdown).toContain('# 任务说明书 · 原文')
  })

  it('adds the brief path and progress instructions to both short and long prompts', () => {
    const short = promptDocumentText({ text: '短任务', path: '/briefs/t1/task.md', compacted: false })
    expect(short).toContain('短任务')
    expect(short).toContain('/briefs/t1/task.md')
    expect(short).toContain('task_brief_check')
    expect(short).toContain('task_brief_plan')
    const long = promptDocumentText({ text: '摘要与索引', path: '/briefs/t1/task.md', compacted: true })
    expect(long).toContain('/briefs/t1/task.md')
    expect(long).toContain('先看下面的标题索引')
    expect(long).toContain('开头摘要与标题索引：\n摘要与索引')
    expect(promptBriefNotice('/b.md', '摘要')).toContain('开始前请先读取该文件')
  })
})

describe('task brief persistence', () => {
  const serviceAt = (directory: string): ConversationService => {
    const service = Object.create(ConversationService.prototype) as ConversationService
    ;(service as unknown as { sessionsRoot: string }).sessionsRoot = directory
    return service
  }

  it('saves ticks across restarts and keeps a planned checklist authoritative', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'antumi-task-brief-'))
    try {
      const service = serviceAt(root)
      const first = await service.writePromptBrief('task-1', 'task', '# 任务\n## P0\n- [ ] 第一步\n- [ ] 第二步')
      expect(first.path).toBe(path.join(root, 'prompt-briefs', 'task-1', 'task.md'))
      expect(first.compacted).toBe(false)
      expect(first.progress?.items.map((item) => item.id)).toEqual(['P0-1', 'P0-2'])
      expect(await readFile(first.path!, 'utf8')).toContain('- [ ] **P0-1** 第一步')

      const planned = await service.planTaskBrief('task-1', 'task', [
        { title: '第一步', priority: 'P0', verify: '验证第一步' },
        { title: '第二项', priority: 'P1' },
        { title: '可选优化', priority: 'P2' }
      ])
      expect(planned.progress.planned).toBe(true)
      expect(planned.progress.items.map((item) => `${item.id}:${item.title}`)).toEqual(['P0-1:第一步', 'P1-1:第二项', 'P2-1:可选优化'])

      const checked = await service.checkTaskBrief('task-1', 'task', { item: 'P0-1', note: '第一步验证通过' })
      expect([checked.progress.items[0]?.done, checked.progress.items[0]?.note, checked.progress.items[0]?.verify])
        .toEqual([true, '第一步验证通过', '验证第一步'])
      const lastNote = checked.progress.notes.at(-1)
      expect([lastNote?.text, lastNote?.itemId]).toEqual(['第一步验证通过', 'P0-1'])
      const rendered = await readFile(checked.path, 'utf8')
      expect(rendered).toContain('- [x] **P0-1** 第一步（验收：验证第一步；备注：第一步验证通过）')
      expect(rendered).toContain('已完成：1/3（33%）')

      const restarted = await service.writePromptBrief('task-1', 'task', '# 任务\n## P0\n- [ ] 第一步\n- [ ] 第二步')
      expect(restarted.progress?.planned).toBe(true)
      expect(restarted.progress?.items.map((item) => item.title)).toEqual(['第一步', '第二项', '可选优化'])
      expect([restarted.progress?.items[0]?.done, restarted.progress?.items[0]?.note]).toEqual([true, '第一步验证通过'])
      const snapshot = await service.briefSnapshot('task-1', 'task')
      expect([snapshot.path, snapshot.progress.items[0]?.done]).toEqual([checked.path, true])
      const status = briefSnapshotText(snapshot)
      expect(status).toContain('任务说明书文件：')
      expect(status).toContain('已完成：1/3（33%）')

      await service.deletePromptBriefs('task-1')
      let missing: unknown = null
      try {
        await service.briefSnapshot('task-1', 'task')
      } catch (error) {
        missing = error
      }
      expect((missing as { reason?: string } | null)?.reason).toBe('task-brief-not-found')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('validates the new RPC schemas and feature flag', () => {
    expect(CORE_FEATURES).toContain('task-briefs')
    const plan = rpcSchemas['taskBriefs.plan'].params.parse({
      id: '00000000-0000-4000-8000-000000000001',
      items: [{ title: '第一步', priority: 'P0' }]
    })
    expect(plan.items).toEqual([{ title: '第一步', priority: 'P0' }])
    const check = rpcSchemas['taskBriefs.check'].params.parse({
      id: '00000000-0000-4000-8000-000000000001', item: 'P0-1', note: '完成'
    })
    expect([check.item, check.note]).toEqual(['P0-1', '完成'])
  })

  it('writes a task brief through the chat service with its receiver intact', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'antumi-task-brief-'))
    try {
      const chats = serviceAt(root)
      const tasks = Object.create(TaskService.prototype) as TaskService
      ;(tasks as unknown as { chats: ConversationService }).chats = chats
      const promptDocument = (id: string, document: string) => (tasks as unknown as {
        promptDocument(id: string, document: string): Promise<{ text: string; path?: string; compacted: boolean }>
      }).promptDocument(id, document)

      const brief = await promptDocument('task-1', '# 任务\n## P0\n- [ ] 第一步')
      expect(brief.text).toContain('# 任务')
      expect(brief.path).toBe(path.join(root, 'prompt-briefs', 'task-1', 'task.md'))
      expect(brief.compacted).toBe(false)
      expect(await readFile(brief.path!, 'utf8')).toContain('- [ ] **P0-1** 第一步')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
