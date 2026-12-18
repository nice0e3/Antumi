import { beforeEach, describe, expect, it } from 'vitest'
import { AgentProfile, createRpcClient, RpcRequest, type Routine, type RpcConnection } from '@antumi/protocol'
import { PATROL_PROMPT, patrolBlocker, patrolBlockerText, patrolFields, patrolRoutine, setPatrol } from './agent-patrol'
import { useCore } from './core-store'

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const agent = AgentProfile.parse({ id: id(1), name: '值班', agent: 'claude', capability: 'develop', projectPaths: ['/code/api'], archivedAt: null, createdAt: 1, updatedAt: 1 })

function routine(n: number, patch: Partial<Routine> = {}): Routine {
  return {
    id: id(n), title: '巡视', enabled: true, schedule: { kind: 'weekdays', time: '10:00' },
    target: { kind: 'profile', profileId: agent.id, into: 'new', readOnly: true, projectPaths: [], text: '看一圈' },
    nextRunAt: null, lastFiredAt: null, unread: 0, lastRun: null, createdAt: n, updatedAt: n, patrol: true, ...patch
  }
}

// A core answering each call with what `answer` gives for it.
function connect(answer: (method: string, params: unknown) => unknown): Array<{ method: string; params: unknown }> {
  const called: Array<{ method: string; params: unknown }> = []
  const client = createRpcClient((frame) => {
    const request = RpcRequest.parse(JSON.parse(frame))
    called.push({ method: request.method, params: request.params })
    queueMicrotask(() => client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: answer(request.method, request.params) })))
  })
  const rpc: RpcConnection = { ...client, features: ['routines', 'routine-profiles', 'agent-patrol'], close() {}, closed: new Promise(() => {}) }
  useCore.setState({ rpc })
  return called
}

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
})

describe('patrolRoutine', () => {
  it('finds the agent\'s marked routine whatever it is called, the first where there are several', () => {
    const renamed = routine(2, { title: '早上看一圈' })
    expect(patrolRoutine([routine(1, { patrol: undefined }), routine(3), renamed], agent.id)).toBe(renamed)
    expect(patrolRoutine([routine(1, { target: { kind: 'profile', profileId: id(9), into: 'new', projectPaths: [], text: 'x' } })], agent.id)).toBeNull()
    expect(patrolRoutine([], agent.id)).toBeNull()
  })
})

describe('patrolFields', () => {
  it('runs read-only every weekday at 10:00 into a new conversation, in the agent\'s resident projects', () => {
    expect(patrolFields(agent)).toEqual({
      title: '值班 · 巡视', schedule: { kind: 'weekdays', time: '10:00' }, patrol: true,
      target: { kind: 'profile', profileId: agent.id, into: 'new', readOnly: true, projectPaths: ['/code/api'], text: PATROL_PROMPT }
    })
    expect(patrolFields({ ...agent, capability: 'readOnly', projectPaths: undefined }).target).toEqual({ kind: 'profile', profileId: agent.id, into: 'new', projectPaths: [], text: PATROL_PROMPT })
  })

  it('asks for what the plan names, no repeats, at most five, and nothing when nothing deserves it', () => {
    for (const part of ['等我验收的任务', '在等我回答或确认的会话', '失败的定时任务运行', '收件箱里指派给我的事项', '常驻项目里失败的检查', 'user_todo_list', '最多记 5 条', 'user_todo_add', '什么都不记', 'antumi_work_list']) {
      expect(PATROL_PROMPT).toContain(part)
    }
  })
})

describe('patrolBlocker', () => {
  it('turns on where the agent can run unattended, looking only being said rather than fenced', () => {
    expect(patrolBlocker(agent, null, false)).toBeNull()
    expect(patrolBlocker({ ...agent, agent: 'hermes' }, null, false)).toBeNull()
    expect(patrolBlockerText('agent-unattended-unsupported', 'Cursor')).toContain('Cursor')
    expect(patrolBlocker({ ...agent, agent: 'cursor' }, null, false)).toBe('agent-unattended-unsupported')
    expect(patrolBlocker({ ...agent, archivedAt: 5 }, null, false)).toBe('profile-archived')
    expect(patrolBlocker({ ...agent, audience: 'channels' }, null, false)).toBe('profile-for-channels')
  })

  it('judges a routine the user changed as it now stands', () => {
    const writable = routine(1, { target: { kind: 'profile', profileId: agent.id, into: 'new', projectPaths: [], text: 'x' } })
    expect(patrolBlocker({ ...agent, agent: 'hermes' }, writable, false)).toBeNull()
    const home = routine(1, { target: { kind: 'profile', profileId: agent.id, into: 'home', projectPaths: [], text: 'x' } })
    expect(patrolBlocker(agent, home, false)).toBe('routine-home-unsupported')
    expect(patrolBlocker(agent, home, true)).toBeNull()
  })
})

describe('setPatrol', () => {
  it('makes the routine the first time, and pauses and resumes that one after', async () => {
    const made = routine(1)
    const called = connect((method) => (method === 'routines.create' ? made : { ...made, enabled: false }))
    expect(await setPatrol(agent, null, true)).toEqual(made)
    expect(called[0]).toMatchObject({ method: 'routines.create', params: { patrol: true, schedule: { kind: 'weekdays', time: '10:00' } } })
    await setPatrol(agent, made, false)
    await setPatrol(agent, made, true)
    expect(called.slice(1)).toEqual([{ method: 'routines.update', params: { id: made.id, enabled: false } }, { method: 'routines.update', params: { id: made.id, enabled: true } }])
    expect(await setPatrol(agent, null, false)).toBeNull()
    expect(called).toHaveLength(3)
  })
})
