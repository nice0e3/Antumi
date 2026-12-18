import { describe, expect, it, vi } from 'vitest'
import { PluginManifest } from '@antumi/protocol'
import { PluginHost } from './plugin-host'
import { PluginRateLimits } from './plugin-rate-limits'
import { pluginRoutineMethods } from './plugin-routines'
import { Rejection } from './rejection'

const manifest = (scopes: string[]) => PluginManifest.parse({
  id: 'acme.board', version: '1.0.0', engines: { antumi: '>=0.1.0' }, entry: { runtime: 'node', main: 'main.mjs' },
  contributes: { sources: [], pages: [{ id: 'p', label: 'P', entry: 'page/index.html' }] }, access: { antumi: scopes.map((scope) => ({ scope })) }
})
const caller = (scopes: string[]) => ({ manifest: manifest(scopes), signal: AbortSignal.timeout(5000) })

describe('plugin routines', () => {
  it('runs a routine as the user\'s run-now, ten an hour', async () => {
    const runNow = vi.fn(async (id: string) => ({ id: 'run-1', status: 'started' as const, conversationId: 'c1', routineId: id }))
    const host = new PluginHost()
    host.register(pluginRoutineMethods({ exists: (id) => id === '00000000-0000-4000-8000-000000000001', runNow, limits: new PluginRateLimits() }))
    const run = (id = '00000000-0000-4000-8000-000000000001') => host.call(caller(['routines:run']), 'routines.run', { id })
    expect(await run()).toEqual({ result: { ok: true, run: { id: 'run-1', status: 'started', conversationId: 'c1' } } })
    expect(await run('00000000-0000-4000-8000-000000000002')).toMatchObject({ error: { code: 'not-found' } })
    runNow.mockRejectedValueOnce(new Rejection('previous-running', 'the last run has not ended'))
    expect(await run()).toEqual({ result: { ok: false, reason: 'previous-running', message: 'the last run has not ended' } })
    for (let index = 0; index < 8; index++) await run()
    expect(await run()).toMatchObject({ error: { code: 'rate-limited' } })
  })
})
