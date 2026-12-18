import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import type { Conversation } from '@antumi/protocol'
import { ChatUsageLimitEntry, usageLimitOpen, usageLimitText, type UsageLimitItem } from './components/ChatUsageLimit'

const NOW = Date.parse('2026-10-09T07:30:00Z')
const conversation: Conversation = {
  id: 'conv',
  title: 'Test',
  titleLocked: false,
  agent: 'claude',
  projectPaths: [],
  workspacePath: '/p',
  managedWorkspace: false,
  sessionId: null,
  taskId: null,
  createdAt: NOW - 120_000,
  updatedAt: NOW - 60_000,
  archivedAt: null
}
const store = vi.hoisted(() => {
  const conversations: Record<string, Conversation> = {}
  return { conversations, squadRuns: { 'run-1': { taskId: 'task-1' } }, schedules: [], usage: null, accounts: null, chatSettings: null }
})
vi.mock('./core-store', () => ({
  perform: vi.fn(),
  setSchedulesOpen: vi.fn(),
  useCore: (select: (state: typeof store) => unknown) => select(store),
  useUsageLimitSupported: () => true
}))
vi.mock('./installed-agents', () => ({ useInstalledAgents: () => [] }))
vi.mock('./components/chat-surface', () => ({ useChatSurface: () => ({ handoff: null }) }))
vi.mock('./usage-format', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./usage-format')>()
  return { ...actual, useNow: () => NOW }
})

const item = (fields: Partial<UsageLimitItem> = {}): UsageLimitItem => ({
  id: 'limit:turn',
  stageId: 'stage',
  revision: 1,
  at: NOW - 60_000,
  kind: 'usageLimit',
  message: 'usage limit reached',
  resetsAt: NOW + 60_000,
  autoContinue: false,
  status: 'waiting',
  continueAt: null,
  continuedAt: null,
  error: null,
  runId: null,
  ...fields
})

it('collapses a waiting usage-limit card when its reset time arrives', () => {
  expect(usageLimitOpen(item(), NOW)).toBe(true)
  expect(usageLimitOpen(item({ resetsAt: NOW }), NOW)).toBe(false)
  expect(usageLimitText(item({ resetsAt: NOW }), NOW)).toBe('额度已恢复')
})

it('keeps a card open when the recovery time is unknown', () => {
  expect(usageLimitOpen(item({ resetsAt: null }), NOW)).toBe(true)
})

it('keeps a failed or retrying card open past its reset time with the error and retry button', () => {
  const failed = item({ resetsAt: NOW - 60_000, error: 'start-failed' })
  expect(usageLimitOpen(failed, NOW)).toBe(true)
  expect(usageLimitOpen(item({ resetsAt: NOW, error: 'start-failed' }), NOW)).toBe(true)
  expect(usageLimitOpen(item({ resetsAt: NOW - 60_000, status: 'retrying', error: null }), NOW)).toBe(true)
  expect(usageLimitOpen(item({ resetsAt: NOW - 60_000, status: 'continued', error: null }), NOW)).toBe(false)
  expect(usageLimitOpen(item({ resetsAt: NOW - 60_000, status: 'cancelled', error: 'start-failed' }), NOW)).toBe(false)

  store.conversations = { [conversation.id]: conversation }
  try {
    const failedHtml = renderToStaticMarkup(createElement(ChatUsageLimitEntry, { conversationId: conversation.id, item: failed }))
    expect(failedHtml).toContain('上次没能继续：start-failed')
    expect(failedHtml).toContain('额度已恢复')
    expect(failedHtml).toContain('立即重试')
    expect(failedHtml).not.toContain('额度将在')

    const restoredHtml = renderToStaticMarkup(createElement(ChatUsageLimitEntry, { conversationId: conversation.id, item: item({ resetsAt: NOW }) }))
    expect(restoredHtml).toContain('额度已恢复')
    expect(restoredHtml).not.toContain('立即重试')
  } finally {
    store.conversations = {}
  }
})

it('says which account a limit moved the agent to, going on and once it went on', () => {
  expect(usageLimitText(item({ switchedTo: 'work', autoContinue: true }), NOW, '工作')).toBe('额度用完，正在换到账号「工作」继续')
  expect(usageLimitText(item({ switchedTo: 'work', status: 'continued', continuedAt: NOW }), NOW, '工作')).toBe('已换到账号「工作」继续')
  expect(usageLimitText(item({ resetsAt: NOW }), NOW, null)).toBe('额度已恢复')
})

it('shows the WorkBuddy rate limit and team entry without the old resume controls or switch message', () => {
  store.conversations = { [conversation.id]: { ...conversation, squadRunId: 'run-1', agent: 'workbuddy' } }
  try {
    const html = renderToStaticMarkup(createElement(ChatUsageLimitEntry, {
      conversationId: conversation.id,
      item: item({ rateLimited: true, error: 'squad-managed', message: 'Quota exceeded: 429', resetsAt: NOW, switchedTo: 'work' })
    }))
    expect(html).toContain('WorkBuddy 使用频率受限')
    expect(html).toContain('限制重置时间')
    expect(html).toContain('Quota exceeded: 429')
    expect(html).toContain('在检查器里看团队')
    for (const hidden of ['立即重试', '自动继续', '正在换到', 'squad-managed']) expect(html).not.toContain(hidden)
  } finally {
    store.conversations = {}
  }
})
