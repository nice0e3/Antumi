import { describe, expect, it } from 'vitest'
import { CallerQuestion, Task, TaskCall, type ChatItem } from '@antumi/protocol'
import { chatBlocks } from './chat-state'
import { withTaskDelegations } from './delegation-timeline'
import { reviewFocus, tasksToReview, tasksWaitingOnYou } from './task-calls'

const call = (over: Partial<TaskCall> = {}) => TaskCall.parse({
  id: '11111111-1111-4111-8111-111111111111', parentId: '22222222-2222-4222-8222-222222222222', taskId: 't1', ref: 'login', title: '修登录', brief: '修好',
  profileId: null, name: 'Claude Code', agent: 'claude', plan: false, planning: false, permissionMode: 'acceptEdits', allowBypass: false,
  conversationId: '33333333-3333-4333-8333-333333333333', state: 'running', createdAt: 15, updatedAt: 15, ...over
})
const task = (status: Task['status']) => Task.parse({ id: 't1', title: '修登录', details: '', status, repos: [], dependsOn: [], agent: 'claude', createdAt: 0, updatedAt: 0 })

describe('tasks a conversation handed out', () => {
  it('waits on the user above the composer only for an approval or a question of its agent\'s own', () => {
    const asked = CallerQuestion.parse({ id: crypto.randomUUID(), text: '?', askedAt: 1 })
    expect(tasksWaitingOnYou([call({ state: 'awaiting' })]).map((each) => each.id)).toEqual([call().id])
    // Waiting on the caller's answer, it is the caller's to answer, not the user's to approve.
    expect(tasksWaitingOnYou([call({ state: 'awaiting', questions: [asked] })])).toEqual([])
    expect(tasksWaitingOnYou([call(), call({ state: 'review' }), call({ state: 'awaiting', conversationId: null })])).toEqual([])
  })

  it('comes back for review while its task is under review, acceptable by the task\'s own rules', () => {
    expect(tasksToReview([call({ state: 'review' })], { t1: task('review') })).toEqual([{ call: call({ state: 'review' }), task: task('review'), acceptable: true }])
    // Sent back or accepted on the board meanwhile, it no longer waits here.
    expect(tasksToReview([call({ state: 'review' })], { t1: task('running') })).toEqual([])
    expect(tasksToReview([call({ state: 'running' })], { t1: task('review') })).toEqual([])
    expect(tasksToReview([call({ state: 'review' })], {})).toEqual([])
  })

  it('shows one review in full, the one picked or else the oldest, and leaves the rest to a list', () => {
    const back = ['a', 'b', 'c'].map((id) => ({ call: { id } }))
    expect(reviewFocus(back, null).shown).toBe(back[0])
    expect(reviewFocus(back, null).others).toEqual([back[1], back[2]])
    expect(reviewFocus(back, 'c')).toEqual({ shown: back[2], others: [back[0], back[1]] })
    // The one picked was accepted meanwhile: the oldest left comes forward.
    expect(reviewFocus(back.slice(1), 'a').shown).toBe(back[1])
    expect(reviewFocus([], 'a')).toEqual({ shown: null, others: [] })
  })

  it('shows its card beside the tool call that handed it out', () => {
    const base = { stageId: 'stage', revision: 1 }
    const items: ChatItem[] = [
      { ...base, kind: 'user', id: 'u', at: 0, text: '派个任务', images: [] },
      { ...base, kind: 'tool', id: 'dispatch', at: 10, name: 'mcp__antumi__antumi_task_dispatch', title: '派出任务', input: JSON.stringify({ ref: 'login' }), output: null, status: 'done', diffs: [] },
      { ...base, kind: 'assistant', id: 'answer', at: 20, text: '派出去了', streaming: false }
    ]
    const shown = withTaskDelegations(chatBlocks(items.map((item) => ({ kind: 'item' as const, item })), { foldTurns: false }), [call()], false)
    expect(shown.map((block) => block.kind)).toEqual(['entry', 'tools', 'taskDelegation', 'entry'])
  })
})
