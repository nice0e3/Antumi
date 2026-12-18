import { describe, expect, it } from 'vitest'
import type { AutoInvestigationRun } from '@antumi/protocol'
import { runNotice, runStopNotice, sourceRunStopText } from './source-run-stop'

const run: AutoInvestigationRun = {
  id: '10000000-0000-4000-8000-000000000001', provider: 'github', instance: 'default', key: 'acme/app#7', title: 'Broken redirect',
  url: 'https://github.com/acme/app/issues/7', status: 'completed', conversationId: '10000000-0000-4000-8000-000000000001',
  reason: null, message: null, attempts: 1, retryAt: null, createdAt: 0, updatedAt: 0, startedAt: 0, canRetry: false
}

describe('a run stopped for its issue\'s change', () => {
  it('says why by its cause, and in core\'s words for a cause it does not know', () => {
    expect(sourceRunStopText({ cause: 'done', at: 1 }, null)).toBe('事项已被完成或关闭，自动处理已停下')
    expect(sourceRunStopText({ cause: 'reassigned', assignee: 'QA', at: 1 }, null)).toBe('事项已改派给 QA，自动处理已停下')
    expect(sourceRunStopText({ cause: 'asked-on-tracker', at: 1 }, '等报告人回复')).toBe('等报告人回复')
    expect(sourceRunStopText({ cause: 'asked-on-tracker', at: 1 }, null)).toBe('事项已变化，自动处理已停下')
  })

  it('is told once a stop, leading to the task where there is one', () => {
    expect(runStopNotice(run)).toBeNull()
    const analysis = runStopNotice({ ...run, status: 'waiting-user', reason: 'issue-changed', message: '事项已被完成或关闭', stop: { cause: 'done', at: 5 } })
    expect(analysis).toEqual({ key: `${run.id}:5`, notice: { title: '自动处理已停下', body: 'acme/app#7 Broken redirect · 事项已被完成或关闭，自动处理已停下', target: { kind: 'conversation', id: run.conversationId } } })
    const taskId = '20000000-0000-4000-8000-000000000002'
    const execution = runStopNotice({ ...run, fix: { taskId, state: 'waiting-user', urls: [], message: null, stop: { cause: 'reassigned', assignee: 'QA', at: 6 } } })
    expect(execution).toMatchObject({ key: `${run.id}:6`, notice: { target: { kind: 'task', id: taskId } } })
    expect(runStopNotice({ ...run, fix: { taskId, state: 'working', urls: [], message: null, stop: { cause: 'done', at: 6 } } })).toBeNull()
  })
})

describe('a run whose question on the issue went unanswered', () => {
  const question = { state: 'expired', askedAt: 7, deadline: 9, mentions: [], url: null }
  it('is told once, in either stage, and not while it still waits', () => {
    expect(runNotice({ ...run, status: 'waiting-user', reason: 'tracker-reply', question: { ...question, state: 'asked' } })).toBeNull()
    expect(runNotice({ ...run, question })).toEqual({ key: `${run.id}:question:7`, notice: { title: '事项上的提问没有回复', body: 'acme/app#7 Broken redirect · 72 小时没有能接着做的回复，需要你处理', target: { kind: 'conversation', id: run.conversationId } } })
    const taskId = '20000000-0000-4000-8000-000000000002'
    expect(runNotice({ ...run, fix: { taskId, state: 'waiting-user', urls: [], message: null, question } })).toMatchObject({ notice: { target: { kind: 'task', id: taskId } } })
    expect(runNotice({ ...run, fix: { taskId, state: 'working', urls: [], message: null, question } })).toBeNull()
  })
  it('tells of a reply that came but could not be delivered', () => {
    expect(runNotice({ ...run, status: 'completed', reason: 'reply-undelivered', question: { ...question, state: 'undelivered' } })).toMatchObject({ notice: { title: '事项上的回复没能送达 Agent', body: 'acme/app#7 Broken redirect · 有回复但没能送达，请在「评论更新」里发送' } })
  })
})
