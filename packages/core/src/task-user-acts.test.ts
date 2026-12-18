import { describe, expect, it, vi } from 'vitest'
import type { Task } from '@antumi/protocol'
import { Rejection } from './rejection'
import { taskUserActs } from './task-user-acts'

const task = (patch: Partial<Task> = {}): Task => ({
  id: 't1', title: 'T', slug: null, details: '', status: 'review', repos: [], dependsOn: [], agent: 'claude', derivedFrom: null, abandonReason: null, attempts: [],
  source: null, sourceSnapshot: null, images: [], awaitingInput: false, conversationId: 'c1', plan: null, launch: {}, createdAt: 1, updatedAt: 1, ...patch
})

function setup(found: Task, launching = false) {
  const order: string[] = []
  const automatic = { takeover: vi.fn((id: string) => { order.push(`takeover ${id}`) }) }
  const tasks = {
    get: vi.fn(() => found),
    isLaunching: vi.fn(() => launching),
    move: vi.fn((id: string, status: Task['status']) => { order.push(`move ${id} ${status}`); return { ...found, status } }),
    start: vi.fn(async (id: string) => { order.push(`start ${id}`); return { ...found, status: 'running' as const } })
  }
  const squads = { complete: vi.fn(async (id: string) => { order.push(`complete ${id}`); return { ...found, status: 'done' as const } }) }
  return { order, automatic, tasks, squads, acts: taskUserActs({ tasks, automatic: () => automatic, squads }) }
}

describe('the user\'s own acts on a task', () => {
  it('takes the task and its conversation over from source automation before starting it', async () => {
    const { acts, order, tasks } = setup(task({ status: 'pending' }))
    await acts.start('t1', false)
    expect(order).toEqual(['takeover t1', 'takeover c1', 'start t1'])
    expect(tasks.start).toHaveBeenCalledWith('t1', false, undefined, undefined)
  })

  it('accepts a task as done after taking it over, a team\'s through its team', async () => {
    const plain = setup(task({ conversationId: null, sourceInvestigationConversationId: 'c9' }))
    await plain.acts.move('t1', 'done')
    expect(plain.order).toEqual(['takeover t1', 'takeover c9', 'move t1 done'])
    const team = setup(task({ squadId: '00000000-0000-4000-8000-000000000001' }))
    await team.acts.move('t1', 'done')
    expect(team.order).toEqual(['takeover t1', 'takeover c1', 'complete t1'])
    expect(team.tasks.move).not.toHaveBeenCalled()
  })

  it('refuses while a run is launching, taking nothing over', async () => {
    const { acts, automatic } = setup(task(), true)
    await expect(acts.move('t1', 'done')).rejects.toEqual(new Rejection('run-in-progress'))
    expect(automatic.takeover).not.toHaveBeenCalled()
  })
})
