import { describe, expect, it } from 'vitest'
import type { AutoInvestigationRun, SourceFixInfo } from '@antumi/protocol'
import { AUTOMATION_GROUPS, automationGroup, automationGroups, fixStateText, fixTone, reworkFacts, reworkNotice, settledText, taskAlertKind, untoldReworkNotices } from './source-automation'
import { runNotice } from './source-run-stop'

const taskId = '20000000-0000-4000-8000-000000000001'
const base: AutoInvestigationRun = {
  id: '10000000-0000-4000-8000-000000000001', provider: 'github', instance: 'default', key: 'acme/app#7', title: 'Broken redirect',
  url: 'https://github.com/acme/app/issues/7', status: 'completed', conversationId: '10000000-0000-4000-8000-000000000001',
  reason: null, message: null, attempts: 1, retryAt: null, createdAt: 0, updatedAt: 0, startedAt: 0, canRetry: false
}
const run = (patch: Partial<AutoInvestigationRun>): AutoInvestigationRun => ({ ...base, ...patch })
const fix = (patch: Partial<SourceFixInfo>): SourceFixInfo => ({ taskId, state: 'working', urls: [], message: null, ...patch })
const question = { state: 'asked', askedAt: 1, deadline: 2, mentions: [], url: null }

describe('the automation view', () => {
  it.each<[string, AutoInvestigationRun, ReturnType<typeof automationGroup>]>([
    ['an analysis queued', run({ status: 'queued' }), 'working'],
    ['an analysis running', run({ status: 'running' }), 'working'],
    ['an analysis waiting to retry', run({ status: 'retry-wait' }), 'working'],
    ['an analysis waiting on a reply on the issue', run({ status: 'waiting-user', reason: 'tracker-reply' }), 'awaiting'],
    ['an analysis holding a reply it cannot attribute', run({ status: 'waiting-user', reason: 'tracker-reply', question: { ...question, unattributed: true } }), 'attention'],
    ['an analysis stopped for its issue', run({ status: 'waiting-user', reason: 'issue-changed' }), 'attention'],
    ['an analysis that failed', run({ status: 'failed' }), 'attention'],
    ['an analysis that only answered', run({ status: 'completed' }), null],
    ['an analysis taken over', run({ status: 'handed-over' }), null],
    ['an analysis cancelled', run({ status: 'cancelled' }), null],
    ['a task at work, its analysis done', run({ fix: fix({ state: 'checking' }) }), 'working'],
    ['a task waiting on a reply', run({ fix: fix({ state: 'waiting-user', question }) }), 'awaiting'],
    ['a task holding a reply it cannot attribute', run({ fix: fix({ state: 'waiting-user', question: { ...question, unattributed: true } }) }), 'attention'],
    ['a task stopped for its issue, a question open', run({ fix: fix({ state: 'waiting-user', question, stop: { cause: 'done', at: 1 } }) }), 'attention'],
    ['a task waiting on the user', run({ fix: fix({ state: 'waiting-user' }) }), 'attention'],
    ['a task that failed', run({ fix: fix({ state: 'failed' }) }), 'attention'],
    ['a task handed over', run({ fix: fix({ state: 'ready' }) }), 'handed'],
    ['a task accepted for the user', run({ fix: fix({ state: 'ready', settled: { cause: 'done', at: 1 } }) }), 'handed'],
    ['a task sent back too often', run({ fix: fix({ state: 'ready', settled: { cause: 'cycle-limit', at: 1, attention: true } }) }), 'attention'],
    ['a task the user took over', run({ fix: fix({ state: 'handed-over' }) }), null],
    ['no task opened after all: the analysis says', run({ status: 'completed', fix: fix({ state: 'skipped' }) }), null]
  ])('puts %s where it stands', (_name, entry, group) => {
    expect(automationGroup(entry)).toBe(group)
  })

  it('lists each group latest first, leaving out what is no longer automatic', () => {
    const older = run({ id: '10000000-0000-4000-8000-000000000002', status: 'running', updatedAt: 1 })
    const newer = run({ id: '10000000-0000-4000-8000-000000000003', fix: fix({ state: 'working' }), updatedAt: 2 })
    const gone = run({ id: '10000000-0000-4000-8000-000000000004', status: 'handed-over', updatedAt: 3 })
    expect(automationGroups([older, gone, newer])).toEqual({ working: [newer, older], awaiting: [], attention: [], handed: [] })
  })

  it('puts what needs the user first', () => {
    expect(AUTOMATION_GROUPS[0]).toBe('attention')
  })
})

describe('after the handover', () => {
  it('says what the task went through and how it ended', () => {
    expect(reworkFacts(fix({ state: 'ready', cycle: 1 }))).toEqual([])
    expect(reworkFacts(fix({ state: 'working', cycle: 2, returned: { from: '已解决', to: '重新打开', at: 1 }, handbacks: 2 })))
      .toEqual(['第 2 轮', '最近一次打回：「已解决」→「重新打开」', 'PR 反馈已自动交回 2 次'])
    expect(fixStateText(fix({ state: 'ready' }))).toBe('已交付，等待验收')
    expect(fixStateText(fix({ state: 'ready', settled: { cause: 'merged', at: 1 } }))).toBe('已自动验收')
    expect(fixStateText(fix({ state: 'ready', settled: { cause: 'reassigned', at: 1 } }))).toBe('已交付，等待验收')
    expect(fixStateText(fix({ state: 'waiting-user', question: { state: 'asked', askedAt: 1, deadline: 2, mentions: [], url: null } }))).toBe('等回复')
    expect(fixStateText(fix({ state: 'waiting-user', question: { ...question, unattributed: true } }))).toBe('任务需要你处理')
    expect(fixTone(fix({ state: 'waiting-user', question: { ...question, unattributed: true } }))).toBe('attention')
    expect(fixTone(fix({ state: 'ready', settled: { cause: 'merged', at: 1 } }))).toBe('accepted')
    expect(fixTone(fix({ state: 'ready', settled: { cause: 'cycle-limit', at: 1, attention: true } }))).toBe('attention')
    expect(fixTone(fix({ state: 'handed-over' }))).toBe('idle')
    expect(settledText({ cause: 'done', status: '已关闭', assignee: 'QA', at: 1 }, null)).toBe('事项已在平台上变为「已关闭」（处理人 QA），任务已自动验收')
    expect(settledText({ cause: 'reassigned', assignee: 'QA', at: 1 }, null)).toBe('事项已改派给 QA，不再跟进，任务留在待验收')
    expect(settledText({ cause: 'later', at: 1 }, 'core says why')).toBe('core says why')
    expect(settledText({ cause: 'expired', at: 1 }, null)).toBe('交接后已跟进 30 天，不再跟进，任务留在待验收')
    expect(settledText({ cause: 'cycle-limit', at: 1, attention: true }, null)).toBe('事项又被打回，已到第 3 个周期，需要你处理')
  })

  it('tells of an acceptance, a task given back to the user or sent back elsewhere, a rework and feedback handed back, once each', () => {
    expect(reworkNotice(run({ fix: fix({ state: 'working', notice: { kind: 'returned', at: 5, message: '开始第 2 轮返工' } }) })))
      .toMatchObject({ title: '事项被打回，任务开始返工', body: 'acme/app#7 Broken redirect · 开始第 2 轮返工' })
    expect(reworkNotice(run({ fix: fix({ state: 'working', notice: { kind: 'handed-back', at: 5, message: 'PR #1' } }) }))).toMatchObject({ title: 'PR 的反馈已交回 Agent' })
    expect(reworkNotice(run({ fix: fix({ state: 'ready', notice: { kind: 'review-noted', at: 5, message: 'PR #1 有 eve 要求修改' } }) }))).toMatchObject({ title: 'PR 收到仓库外的人要求修改' })
    expect(reworkNotice(run({ fix: fix({ state: 'ready', notice: { kind: 'later', at: 5, message: 'x' } }) }))).toBeNull()
    const accepted = run({ fix: fix({ state: 'ready', settled: { cause: 'merged', at: 6 }, notice: { kind: 'accepted', at: 6, message: '已合并' } }) })
    expect(runNotice(accepted)).toEqual({ key: `${base.id}:rework:6`, notice: { title: '任务已自动验收', body: 'acme/app#7 Broken redirect · 任务的 PR 已全部合并，任务已自动验收', target: { kind: 'task', id: taskId } } })
    expect(reworkNotice(run({ fix: fix({ state: 'ready', notice: { kind: 'returned-elsewhere', at: 7, message: '事项被打回到「重新打开」，但现在归 QA，没有返工' } }) })))
      .toMatchObject({ title: '事项被打回给了别人', body: 'acme/app#7 Broken redirect · 事项被打回到「重新打开」，但现在归 QA，没有返工' })
    expect(reworkNotice(run({ fix: fix({ state: 'ready', settled: { cause: 'pull-limit', at: 8, attention: true }, notice: { kind: 'settled', at: 8, message: 'x' } }) })))
      .toMatchObject({ title: '自动处理需要你', key: `${base.id}:rework:8` })
  })

  it('finds the notices not told yet, none from before it started telling', () => {
    const accepted = (id: string, at: number) => run({ id, fix: fix({ state: 'ready', settled: { cause: 'merged', at }, notice: { kind: 'accepted', at, message: '已合并' } }) })
    const runs = [accepted('10000000-0000-4000-8000-000000000002', 5), accepted('10000000-0000-4000-8000-000000000003', 20), accepted('10000000-0000-4000-8000-000000000004', 30), run({})]
    expect(untoldReworkNotices(runs, { since: 10, keys: ['10000000-0000-4000-8000-000000000003:rework:20'] }).map((notice) => notice.key))
      .toEqual(['10000000-0000-4000-8000-000000000004:rework:30'])
  })
})

describe('the badge of a task waiting on its agent', () => {
  const waiting = { status: 'running', awaitingInput: true } as const
  it.each<[string, Parameters<typeof taskAlertKind>[0], SourceFixInfo | null | undefined, ReturnType<typeof taskAlertKind>]>([
    ['a task nothing waits on', { status: 'running', awaitingInput: false }, fix({ state: 'waiting-user', stop: { cause: 'done', at: 1 } }), null],
    ['a task by hand', waiting, undefined, 'reply'],
    ['an automatic task at work', waiting, fix({ state: 'working' }), 'reply'],
    ['an automatic task stopped by reconcile', waiting, fix({ state: 'waiting-user', stop: { cause: 'done', at: 1 } }), 'attention'],
    ['one stopped with a question still open', waiting, fix({ state: 'waiting-user', question, stop: { cause: 'done', at: 1 } }), 'attention'],
    ['an automatic task waiting on a reply on the issue', waiting, fix({ state: 'waiting-user', question }), 'awaiting-reply'],
    ['one holding a reply it cannot attribute', waiting, fix({ state: 'waiting-user', question: { ...question, unattributed: true } }), 'unattributed'],
    ['one whose question was answered', waiting, fix({ state: 'waiting-user', question: { ...question, state: 'answered' } }), 'reply']
  ])('reads %s as %s', (_name, task, info, kind) => {
    expect(taskAlertKind(task, info)).toBe(kind)
  })
})
