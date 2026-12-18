import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRpcClient, RpcRequest, type RpcConnection } from '@antumi/protocol'
import { useCore } from './core-store'
import { usePreferences } from './preferences'
import { defaultProjectColor, PROJECT_COLORS, projectColor, projectColorKey, setProjectColor, startProjectColorsMirror } from './project-colors'

let stopMirror: (() => void) | null = null

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  usePreferences.setState(usePreferences.getInitialState(), true)
})

afterEach(() => {
  stopMirror?.()
  stopMirror = null
})

function rpcStub(features: readonly string[] = ['project-colors']) {
  const sent: Array<ReturnType<typeof RpcRequest.parse>> = []
  const client = createRpcClient((frame) => sent.push(RpcRequest.parse(JSON.parse(frame))))
  const rpc: RpcConnection = { ...client, features: [...features], close() {}, closed: new Promise(() => {}) }
  return { rpc, sent }
}

describe('project colors', () => {
  it('keeps defaults stable across equivalent path spellings', () => {
    expect(defaultProjectColor('/projects/antumi/')).toBe(defaultProjectColor('/projects/antumi'))
    expect(defaultProjectColor('C:\\projects\\antumi\\')).toBe(defaultProjectColor('C:/projects/antumi'))
    expect(new Set(Array.from({ length: 40 }, (_, i) => defaultProjectColor(`/projects/app-${i}`))).size).toBe(PROJECT_COLORS.length)
  })

  it('applies an override to just its project, and restores the default when removed', () => {
    const path = '/projects/antumi/'
    const overrides = { [projectColorKey(path)]: 'pink' } as const
    expect(projectColor(path, overrides)).toBe('pink')
    expect(projectColor('/projects/other', overrides)).toBe(defaultProjectColor('/projects/other'))
    expect(projectColor(path, {})).toBe(defaultProjectColor(path))
  })

  it('sets and resets a project color in preferences by normalized key', () => {
    setProjectColor('/projects/antumi/', 'purple')
    expect(usePreferences.getState().projectColors).toEqual({ '/projects/antumi': 'purple' })
    setProjectColor('/projects/antumi', 'default')
    expect(usePreferences.getState().projectColors).toEqual({})
  })
})

describe('startProjectColorsMirror', () => {
  it('migrates existing desktop colors to core, mirrors changes and resets, and skips older cores', async () => {
    const legacy = rpcStub([])
    usePreferences.setState({ projectColors: { '/work/a': 'purple' } })
    useCore.setState({ rpc: legacy.rpc, chatSettings: { promptSuggestions: true } })
    stopMirror = startProjectColorsMirror()
    expect(legacy.sent).toEqual([])

    const { rpc, sent } = rpcStub(['project-colors'])
    useCore.setState({ rpc, chatSettings: { promptSuggestions: true, projectColors: {} } })
    expect(sent.map((frame) => frame.params)).toEqual([{ projectColors: { '/work/a': 'purple' } }])
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: { promptSuggestions: true, projectColors: { '/work/a': 'purple' } } }))
    await expect.poll(() => useCore.getState().chatSettings?.projectColors).toEqual({ '/work/a': 'purple' })

    setProjectColor('/work/a', 'teal')
    expect(sent.map((frame) => frame.params)).toEqual([
      { projectColors: { '/work/a': 'purple' } },
      { projectColors: { '/work/a': 'teal' } }
    ])
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[1]?.id, result: { promptSuggestions: true, projectColors: { '/work/a': 'teal' } } }))
    await expect.poll(() => useCore.getState().chatSettings?.projectColors).toEqual({ '/work/a': 'teal' })

    setProjectColor('/work/a', 'default')
    expect(sent.at(-1)?.params).toEqual({ projectColors: {} })
  })

  it('hydrates desktop preferences from core when local colors are empty and follows remote updates', () => {
    const { rpc, sent } = rpcStub(['project-colors'])
    useCore.setState({ rpc, chatSettings: { promptSuggestions: true, projectColors: { '/srv/app': 'green' } } })
    stopMirror = startProjectColorsMirror()
    expect(usePreferences.getState().projectColors).toEqual({ '/srv/app': 'green' })
    expect(sent).toEqual([])

    useCore.setState({ chatSettings: { promptSuggestions: true, projectColors: { '/srv/app': 'orange' } } })
    expect(usePreferences.getState().projectColors).toEqual({ '/srv/app': 'orange' })
  })

  it('serializes rapid toggles including default -> purple -> default without losing the final state', async () => {
    const { rpc, sent } = rpcStub(['project-colors'])
    useCore.setState({ rpc, chatSettings: { promptSuggestions: true, projectColors: {} } })
    stopMirror = startProjectColorsMirror()

    // Toggle purple then immediately back to default before the first RPC finishes.
    setProjectColor('/work/a', 'purple')
    setProjectColor('/work/a', 'default')
    expect(sent.map((frame) => frame.params)).toEqual([{ projectColors: { '/work/a': 'purple' } }])

    // Even when core echoes the first write, the mirror keeps local default and flushes {} next.
    useCore.setState({ chatSettings: { promptSuggestions: true, projectColors: { '/work/a': 'purple' } } })
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: { promptSuggestions: true, projectColors: { '/work/a': 'purple' } } }))
    await expect.poll(() => sent.length).toBe(2)
    expect(sent[1]?.params).toEqual({ projectColors: {} })
    expect(usePreferences.getState().projectColors).toEqual({})

    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[1]?.id, result: { promptSuggestions: true, projectColors: {} } }))
    await expect.poll(() => useCore.getState().chatSettings?.projectColors).toEqual({})

    // Rapid intermediate colors coalesce into one follow-up save with only the latest pick.
    setProjectColor('/work/a', 'green')
    setProjectColor('/work/a', 'blue')
    setProjectColor('/work/a', 'pink')
    expect(sent).toHaveLength(3)
    expect(sent[2]?.params).toEqual({ projectColors: { '/work/a': 'green' } })

    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[2]?.id, result: { promptSuggestions: true, projectColors: { '/work/a': 'green' } } }))
    await expect.poll(() => sent.length).toBe(4)
    expect(sent[3]?.params).toEqual({ projectColors: { '/work/a': 'pink' } })
  })

  it('preserves local colors when switching to another core and preserves offline resets on reconnect', async () => {
    const first = rpcStub(['project-colors'])
    usePreferences.setState({ projectColors: { '/local/a': 'purple' } })
    useCore.setState({ rpc: first.rpc, chatSettings: { promptSuggestions: true, projectColors: { '/local/a': 'purple' } } })
    stopMirror = startProjectColorsMirror()

    // Disconnect clears rpc and chatSettings; switching to another core with its own colors merges both.
    useCore.setState({ rpc: null, chatSettings: null })
    const second = rpcStub(['project-colors'])
    useCore.setState({ rpc: second.rpc, chatSettings: { promptSuggestions: true, projectColors: { '/srv/b': 'green' } } })
    expect(usePreferences.getState().projectColors).toEqual({ '/local/a': 'purple', '/srv/b': 'green' })
    expect(second.sent.map((frame) => frame.params)).toEqual([{ projectColors: { '/local/a': 'purple', '/srv/b': 'green' } }])
    second.rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: second.sent[0]?.id, result: { promptSuggestions: true, projectColors: { '/local/a': 'purple', '/srv/b': 'green' } } }))
    await expect.poll(() => useCore.getState().chatSettings?.projectColors).toEqual({ '/local/a': 'purple', '/srv/b': 'green' })

    // Clearing a color while disconnected is not resurrected when reconnecting to a core still holding it.
    useCore.setState({ rpc: null, chatSettings: null })
    setProjectColor('/local/a', 'default')
    expect(usePreferences.getState().projectColors).toEqual({ '/srv/b': 'green' })
    const third = rpcStub(['project-colors'])
    useCore.setState({ rpc: third.rpc, chatSettings: { promptSuggestions: true, projectColors: { '/local/a': 'purple', '/srv/b': 'green' } } })
    expect(usePreferences.getState().projectColors).toEqual({ '/srv/b': 'green' })
    expect(third.sent.map((frame) => frame.params)).toEqual([{ projectColors: { '/srv/b': 'green' } }])
  })
})
