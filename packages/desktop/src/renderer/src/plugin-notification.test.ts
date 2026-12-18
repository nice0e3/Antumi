import { describe, expect, it } from 'vitest'
import type { PluginInfo } from '@antumi/protocol'
import { pluginNotice } from './plugin-notification'

const plugin: PluginInfo = { id: 'acme.watch', name: '监视', version: '1.0.0', enabled: true, sources: [], pages: [], versions: ['1.0.0'], origin: { kind: 'local', path: '/x' }, problem: null }

describe('plugin notifications', () => {
  it('is titled by the plugin, and its click opens what it named', () => {
    expect(pluginNotice({ plugin: 'acme.watch', title: '完成', body: '任务已完成', open: { kind: 'task', id: 't1' } }, [plugin])).toEqual({ title: '监视 · 完成', body: '任务已完成', target: { kind: 'task', id: 't1' } })
    expect(pluginNotice({ plugin: 'acme.watch', title: 'x', body: '', open: { kind: 'conversation', id: 'c1' } }, [plugin]).target).toEqual({ kind: 'conversation', id: 'c1' })
  })

  it('leads nowhere without a target, and names an unknown plugin by its id', () => {
    const notice = pluginNotice({ plugin: 'gone.plugin', title: 'x', body: '', open: null }, [plugin])
    expect(notice.target).toEqual({ kind: 'none' })
    expect(notice.title).toBe('gone.plugin · x')
  })
})
