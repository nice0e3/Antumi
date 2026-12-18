import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { createRpcClient, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core-store'
import { setLocale } from '../i18n'
import { DefaultPermissionModeSettings } from './DefaultPermissionModeSettings'

const hoisted = vi.hoisted(() => ({
  select: (_value: string) => {},
  confirm: vi.fn<() => Promise<boolean>>()
}))

vi.mock('./ChatPicker', async (original) => {
  const actual = await original<typeof import('./ChatPicker')>()
  return {
    ...actual,
    ChatPicker: (props: Parameters<typeof actual.ChatPicker>[0]) => {
      hoisted.select = props.onChange
      return createElement(actual.ChatPicker, props)
    }
  }
})
vi.mock('../confirm-dialog', () => ({
  askConfirm: () => hoisted.confirm()
}))
vi.mock('zustand', async (original) => {
  const actual = await original<typeof import('zustand')>()
  return {
    ...actual,
    create: <T>() => (initializer: StateCreator<T>) => {
      const store = actual.create(initializer)
      return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
    }
  }
})

const render = () => renderToStaticMarkup(createElement(DefaultPermissionModeSettings))

beforeEach(() => {
  setLocale('zh-CN')
  hoisted.confirm.mockReset()
  useCore.setState(useCore.getInitialState(), true)
})

describe('default permission mode settings', () => {
  it('stays hidden against older cores without defaultPermissionMode', () => {
    useCore.setState({ chatSettings: { promptSuggestions: true } })
    expect(render()).toBe('')
  })

  it('shows fallback notes for installed agents that do not support the selected default mode', () => {
    useCore.setState({
      chatSettings: { promptSuggestions: true, defaultPermissionMode: 'auto' },
      environment: {
        checkedAt: 1,
        searchPath: [],
        checks: [
          { tool: 'claude', status: 'ok', version: '1.0.0', path: '/bin/claude', signedIn: true },
          { tool: 'codex', status: 'ok', version: '1.0.0', path: '/bin/codex', signedIn: true }
        ],
        detectedAgents: []
      }
    })
    const html = render()
    expect(html).toContain('新建会话的默认权限模式')
    expect(html).toContain('自动判断')
    expect(html).toContain('Codex用「自动」')
    expect(html).not.toContain('Claude Code用')
  })

  it('saves picked modes and resets to null without asking confirmation for non-bypass modes', async () => {
    const sent: unknown[] = []
    const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
    const rpc: RpcConnection = { ...client, features: [], close: () => {}, closed: new Promise(() => {}) }
    useCore.setState({ rpc, chatSettings: { promptSuggestions: true, defaultPermissionMode: null } })
    render()
    hoisted.select('plan')
    await Promise.resolve()
    expect(hoisted.confirm).not.toHaveBeenCalled()
    expect(sent[0]).toMatchObject({ method: 'system.setChatSettings', params: { defaultPermissionMode: 'plan' } })

    hoisted.select('')
    await Promise.resolve()
    expect(sent[1]).toMatchObject({ method: 'system.setChatSettings', params: { defaultPermissionMode: null } })
  })

  it('asks for confirmation before saving bypass as the global default', async () => {
    const sent: unknown[] = []
    const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
    const rpc: RpcConnection = { ...client, features: [], close: () => {}, closed: new Promise(() => {}) }
    useCore.setState({ rpc, chatSettings: { promptSuggestions: true, defaultPermissionMode: null } })
    render()

    hoisted.confirm.mockResolvedValueOnce(false)
    hoisted.select('bypass')
    await Promise.resolve()
    expect(hoisted.confirm).toHaveBeenCalledTimes(1)
    expect(sent).toHaveLength(0)

    hoisted.confirm.mockResolvedValueOnce(true)
    hoisted.select('bypass')
    await Promise.resolve()
    expect(hoisted.confirm).toHaveBeenCalledTimes(2)
    expect(sent[0]).toMatchObject({ method: 'system.setChatSettings', params: { defaultPermissionMode: 'bypass' } })
  })
})
