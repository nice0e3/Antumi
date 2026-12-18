import { describe, expect, it } from 'vitest'
import { CLAUDE_STEP_PROGRESS_TOOL, ClaudeTasks } from './claude-tasks'

describe('ClaudeTasks', () => {
  it('takes a whole list from TodoWrite, as older Claude Code versions keep it', () => {
    const tasks = new ClaudeTasks()
    tasks.call('TodoWrite', 'toolu_1', { todos: [{ content: 'Parse', status: 'completed' }, { content: 'Test', status: 'in_progress', activeForm: 'Testing' }] })
    expect(tasks.list()).toEqual([
      { content: 'Parse', status: 'completed', activeForm: null },
      { content: 'Test', status: 'in_progress', activeForm: 'Testing' }
    ])
  })

  it('keys a created task by the id its result names, and updates it by that id', () => {
    const tasks = new ClaudeTasks()
    tasks.call('TaskCreate', 'toolu_1', { subject: 'Write docs', activeForm: 'Writing docs' })
    tasks.result('toolu_1', { task: { id: '7', subject: 'Write docs' } })
    tasks.call('TaskUpdate', 'toolu_2', { taskId: '7', status: 'in_progress' })
    tasks.result('toolu_2', { success: true, taskId: '7' })
    expect(tasks.list()).toEqual([{ content: 'Write docs', status: 'in_progress', activeForm: 'Writing docs' }])
  })

  it('takes a listing as the whole truth, keeping how each step reads under way', () => {
    const tasks = new ClaudeTasks()
    tasks.call('TaskCreate', 'toolu_1', { subject: 'Old', activeForm: 'Doing old' })
    tasks.result('toolu_1', { task: { id: '1', subject: 'Old' } })
    tasks.call('TaskList', 'toolu_2', {})
    tasks.result('toolu_2', { tasks: [{ id: '1', subject: 'Old', status: 'completed' }, { id: '2', subject: 'New', status: 'pending' }] })
    expect(tasks.list()).toEqual([
      { content: 'Old', status: 'completed', activeForm: 'Doing old' },
      { content: 'New', status: 'pending', activeForm: null }
    ])
  })

  it('commits Antumi step_progress updates on successful results and ignores malformed or failed concurrent calls', () => {
    const tasks = new ClaudeTasks()
    tasks.call(CLAUDE_STEP_PROGRESS_TOOL, 'toolu_base', {
      steps: [
        { content: 'Scan cache folders', status: 'in_progress', activeForm: 'Scanning cache folders' },
        { content: 'Delete stale archives', status: 'pending' }
      ]
    })
    tasks.result('toolu_base', { ok: true })
    expect(tasks.list()).toEqual([
      { content: 'Scan cache folders', status: 'in_progress', activeForm: 'Scanning cache folders' },
      { content: 'Delete stale archives', status: 'pending', activeForm: null }
    ])

    // Malformed arguments keep the previous checklist intact even if settled without isError.
    tasks.call(CLAUDE_STEP_PROGRESS_TOOL, 'toolu_bad', { wrong: true })
    tasks.result('toolu_bad', { ok: true })
    expect(tasks.list()).toHaveLength(2)

    // Overlapping calls: A fails while B succeeds (in either settlement order) keeps B, never reverting to baseline.
    tasks.call(CLAUDE_STEP_PROGRESS_TOOL, 'toolu_a', { steps: [{ content: 'Failed attempt', status: 'in_progress' }] })
    tasks.call(CLAUDE_STEP_PROGRESS_TOOL, 'toolu_b', {
      steps: [
        { content: 'Scan cache folders', status: 'completed' },
        { content: 'Delete stale archives', status: 'in_progress', activeForm: 'Deleting stale archives' }
      ]
    })
    tasks.result('toolu_a', null, true)
    tasks.result('toolu_b', { ok: true }, false)
    expect(tasks.list()).toEqual([
      { content: 'Scan cache folders', status: 'completed', activeForm: null },
      { content: 'Delete stale archives', status: 'in_progress', activeForm: 'Deleting stale archives' }
    ])

    tasks.call(CLAUDE_STEP_PROGRESS_TOOL, 'toolu_c', { steps: [{ content: 'Earlier failed call', status: 'pending' }] })
    tasks.call(CLAUDE_STEP_PROGRESS_TOOL, 'toolu_d', {
      steps: [
        { content: 'Scan cache folders', status: 'completed' },
        { content: 'Delete stale archives', status: 'completed' }
      ]
    })
    tasks.result('toolu_d', { ok: true }, false)
    tasks.result('toolu_c', null, true)
    expect(tasks.list()).toEqual([
      { content: 'Scan cache folders', status: 'completed', activeForm: null },
      { content: 'Delete stale archives', status: 'completed', activeForm: null }
    ])

    // Out-of-order successes: B finishes before earlier A -> keeps B without rewinding to A.
    tasks.call(CLAUDE_STEP_PROGRESS_TOOL, 'toolu_e', { steps: [{ content: 'Step 1', status: 'in_progress' }] })
    tasks.call(CLAUDE_STEP_PROGRESS_TOOL, 'toolu_f', { steps: [{ content: 'Step 1', status: 'completed' }] })
    tasks.result('toolu_f', { ok: true }, false)
    tasks.result('toolu_e', { ok: true }, false)
    expect(tasks.list()).toEqual([{ content: 'Step 1', status: 'completed', activeForm: null }])

    // Out-of-order where later H fails first, then earlier G succeeds -> G still takes effect.
    tasks.call(CLAUDE_STEP_PROGRESS_TOOL, 'toolu_g', { steps: [{ content: 'Step 2', status: 'in_progress' }] })
    tasks.call(CLAUDE_STEP_PROGRESS_TOOL, 'toolu_h', { steps: [{ content: 'Step 2', status: 'completed' }] })
    tasks.result('toolu_h', null, true)
    tasks.result('toolu_g', { ok: true }, false)
    expect(tasks.list()).toEqual([{ content: 'Step 2', status: 'in_progress', activeForm: null }])
  })
})
