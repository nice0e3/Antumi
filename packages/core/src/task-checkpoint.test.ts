import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TaskCheckpoint } from '@antumi/protocol'
import { TaskStore } from './task-store'
import {
  buildTaskCheckpoint,
  checkpointContinuationPrompt,
  clipText,
  contextGuard,
  isContextOverflowText,
  normalizeCheckpointInput
} from './task-checkpoint'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('task checkpoint', () => {
  it('recognizes provider and CLI context-window overflow errors', () => {
    for (const text of [
      'Prompt is too long',
      'API Error: 400 prompt is too long: 215000 tokens > 200000 maximum',
      'context_length_exceeded',
      'context window exceeded',
      'The input exceeds the maximum context length',
      '上下文窗口超出上限',
      '提示词过长'
    ]) expect(isContextOverflowText(text), text).toBe(true)
    for (const text of ['rate limit exceeded', 'connection reset', '模型服务暂不可用', null, '']) {
      expect(isContextOverflowText(text), String(text)).toBe(false)
    }
  })

  it('flags compaction and hard-stop ratios', () => {
    expect(contextGuard(100_000, 200_000)).toBe('healthy')
    expect(contextGuard(140_000, 200_000)).toBe('compact')
    expect(contextGuard(180_000, 200_000)).toBe('hard')
    expect(contextGuard(null, 200_000)).toBe('unknown')
    expect(contextGuard(100, 0)).toBe('unknown')
  })

  it('builds a bounded progress note from the task, plan and latest messages', () => {
    const checkpoint = buildTaskCheckpoint({
      title: '实现缓存层',
      details: '需要保证并发安全并补测试',
      plan: { markdown: '1. 设计接口\n2. 实现并验证', agent: 'claude', approved: true, stageId: null, requestId: null, createdAt: 1 },
      checkpoint: { summary: 'old', nextSteps: ['运行集成测试'], updatedAt: 1 }
    }, [
      { role: 'user', text: '开始实现', complete: true, createdAt: 1 },
      { role: 'assistant', text: '已完成接口设计和单测，正在实现 LRU。', complete: true, createdAt: 2 }
    ], [{ state: 'failed', error: 'Prompt is too long' }], 123)
    expect(checkpoint.updatedAt).toBe(123)
    expect(checkpoint.summary).toContain('任务目标：实现缓存层')
    expect(checkpoint.summary).toContain('已确认计划：1. 设计接口')
    expect(checkpoint.summary).toContain('已完成接口设计和单测')
    expect(checkpoint.summary).toContain('Prompt is too long')
    expect(checkpoint.nextSteps).toEqual(['运行集成测试'])
    expect(TaskCheckpoint.parse(checkpoint)).toEqual(checkpoint)
    expect(checkpoint.summary.length).toBeLessThanOrEqual(12_000)
  })

  it('normalizes and clips manual checkpoint input', () => {
    const checkpoint = normalizeCheckpointInput({ summary: `  ${'x'.repeat(13_000)}  `, nextSteps: [' 继续 ', '', 'x'.repeat(1500)] }, 9)
    expect(checkpoint.updatedAt).toBe(9)
    expect(checkpoint.summary.length).toBe(12_000)
    expect(checkpoint.nextSteps[0]).toBe('继续')
    expect(checkpoint.nextSteps[1]?.length).toBe(1000)
    expect(clipText('abcdef', 4)).toBe('abc…')
  })

  it('renders a continuation brief containing the full durable state', () => {
    const prompt = checkpointContinuationPrompt({ summary: '已完成 2/4 步', nextSteps: ['补测试', '更新文档'], updatedAt: 1 }, { title: '实现功能' })
    expect(prompt).toContain('继续任务：实现功能')
    expect(prompt).toContain('已完成 2/4 步')
    expect(prompt).toContain('- 补测试')
    expect(prompt).toContain('- 更新文档')
    expect(prompt).toContain('<task-checkpoint>')
  })

  it('persists checkpoints through TaskStore and the additive schema migration', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-checkpoint-'))
    tempDirs.push(dir)
    const db = path.join(dir, 'antumi.db')
    const store = new TaskStore(db)
    const task = store.create('持久任务', { details: '详情', repos: [] })
    const checkpoint = { summary: '进度 1', nextSteps: ['下一步'], updatedAt: 42 }
    expect(store.update(task.id, { checkpoint }).checkpoint).toEqual(checkpoint)
    store.close()
    const reopened = new TaskStore(db)
    expect(reopened.get(task.id)?.checkpoint).toEqual(checkpoint)
    reopened.close()
  })
})
