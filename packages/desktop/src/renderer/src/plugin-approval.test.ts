import { describe, expect, it, vi } from 'vitest'
import { RpcError, type PluginApproval, type PluginInfo, type PluginWidenedRefusal } from '@antumi/protocol'
import { inspectionApproval, updateApproval, withApproval } from './plugin-approval'

const none = { antumi: [], network: [], files: [], processes: [] }
const info = (patch: Partial<PluginInfo> = {}): PluginInfo => ({ id: 'demo.plugin', version: '1.0.0', enabled: true, sources: [], pages: [], versions: ['1.0.0'], origin: { kind: 'local', path: '/p' }, problem: null, ...patch })
const widened = (payload?: PluginWidenedRefusal) => new RpcError('needs more', -32000, 'plugin-access-widened', payload)

describe('plugin approvals', () => {
  it('names what an inspection showed, the hash and the whole list included', () => {
    expect(inspectionApproval({ id: 'demo.plugin', version: '1.1.0', code: false, sources: [], pages: [], contributions: [], sha256: 'a'.repeat(64) }))
      .toEqual({ id: 'demo.plugin', version: '1.1.0', access: null, code: false, sha256: 'a'.repeat(64) })
  })

  it('names the update a row shows, and none before a version is known', () => {
    expect(updateApproval(info({ update: { availability: 'available', latestVersion: '1.1.0', checkedAt: 1, error: null, accessAdded: { ...none, code: true } } })))
      .toEqual({ id: 'demo.plugin', version: '1.1.0', added: { ...none, code: true } })
    expect(updateApproval(info())).toBeUndefined()
    expect(updateApproval(info({ update: { availability: 'current', latestVersion: '1.0.0', checkedAt: 1, error: null } }))).toBeUndefined()
  })

  it('asks about exactly what core found and approves that much on the next call', async () => {
    const calls: Array<[PluginApproval | undefined, boolean]> = []
    const added = { ...none, network: ['https://b.example.com'] }
    const call = vi.fn(async (approval: PluginApproval | undefined, acceptAccess: boolean) => {
      calls.push([approval, acceptAccess])
      if (calls.length === 1) throw widened({ version: '1.1.0', added })
      return info({ version: '1.1.0' })
    })
    const ask = vi.fn(async () => true)
    await expect(withApproval('demo.plugin', undefined, call, ask)).resolves.toMatchObject({ version: '1.1.0' })
    expect(ask).toHaveBeenCalledWith({ version: '1.1.0', added })
    expect(calls).toEqual([[undefined, false], [{ id: 'demo.plugin', version: '1.1.0', added }, true]])
  })

  it('installs nothing when the user declines, and gives up after a package keeps changing', async () => {
    const call = vi.fn(async () => { throw widened({ version: '1.1.0', added: none }) })
    await expect(withApproval('demo.plugin', undefined, call, async () => false)).resolves.toBeNull()
    expect(call).toHaveBeenCalledTimes(1)
    await expect(withApproval('demo.plugin', undefined, call, async () => true)).rejects.toMatchObject({ reason: 'plugin-access-widened' })
    expect(call).toHaveBeenCalledTimes(4)
  })

  it('takes acceptAccess on a core that names nothing, and passes any other failure through', async () => {
    const calls: boolean[] = []
    const ask = vi.fn(async () => true)
    await withApproval('demo.plugin', undefined, async (_, acceptAccess) => {
      calls.push(acceptAccess)
      if (!acceptAccess) throw widened()
      return info()
    }, ask)
    expect(ask).toHaveBeenCalledWith(null)
    expect(calls).toEqual([false, true])
    await expect(withApproval('demo.plugin', undefined, async () => { throw new RpcError('changed', -32000, 'plugin-package-changed') }, ask)).rejects.toMatchObject({ reason: 'plugin-package-changed' })
  })
})
