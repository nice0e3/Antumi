import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentLaunch } from '../agent-adapter'
import { codex } from './codex-adapter'
import { codexCommand } from './codex-command'

const host = vi.hoisted(() => ({ threadEnv: undefined as Record<string, string> | undefined }))
vi.mock('./codex-threads', () => ({ codexThreadEnv: () => host.threadEnv }))

const THREAD_ENV = { TOKIO_WORKER_THREADS: '2', RAYON_NUM_THREADS: '2' }
const launch: AgentLaunch = { providerSessionId: null, resume: false, handoffPath: null, extraProjects: [] }

afterEach(() => { host.threadEnv = undefined })

describe('Codex thread limits', () => {
  it('caps app-server workers on a constrained host and keeps account env beside them', () => {
    host.threadEnv = THREAD_ENV
    expect(codexCommand(launch).env).toEqual(THREAD_ENV)
    expect(codexCommand({ ...launch, account: { id: 'work', env: { CODEX_HOME: '/accounts/work' } } }).env).toEqual({
      ...THREAD_ENV,
      CODEX_HOME: '/accounts/work'
    })
  })

  it('leaves the Codex environment as before on other hosts', () => {
    expect(codexCommand(launch).env).toBeUndefined()
    expect(codexCommand({ ...launch, account: { id: 'work', env: { CODEX_HOME: '/accounts/work' } } }).env).toEqual({ CODEX_HOME: '/accounts/work' })
  })

  it('caps quick and warmup runs only on a constrained host', async () => {
    expect((await codex.warmup?.probe())?.env).toBeUndefined()
    expect((await codex.quick?.command('hello', null, '/tmp/out'))?.env).toBeUndefined()
    host.threadEnv = THREAD_ENV
    expect((await codex.warmup?.probe())?.env).toEqual(THREAD_ENV)
    expect((await codex.quick?.command('hello', null, '/tmp/out'))?.env).toEqual(THREAD_ENV)
  })
})
