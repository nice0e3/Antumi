import { afterEach, describe, expect, it } from 'vitest'
import { PLUGIN_ACCESS_SCOPES, accessAdded, type PluginAccess, type PluginInfo } from '@antumi/protocol'
import { setLocale } from './i18n'
import { pluginDescription, pluginName } from './plugin-name'
import { accessSummary, accessView, contributionRows, scopeText } from './plugin-access-view'

afterEach(() => setLocale('zh-CN'))

const empty: PluginAccess = { antumi: [], network: [], files: [], processes: [] }
const named = (patch: Partial<PluginInfo>): PluginInfo => ({ id: 'demo.plugin', version: '1.0.0', enabled: true, sources: [], pages: [], versions: ['1.0.0'], origin: { kind: 'bundled' }, problem: null, ...patch })

describe('scope wording', () => {
  it('has a distinct sentence for every scope, in both languages', () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      setLocale(locale)
      const texts = PLUGIN_ACCESS_SCOPES.map((scope) => scopeText(scope))
      expect(texts.every((text) => text.length > 0 && !text.startsWith('PluginAccess.'))).toBe(true)
      expect(new Set(texts).size).toBe(PLUGIN_ACCESS_SCOPES.length)
    }
  })

  it('uses the agreed Chinese wording', () => {
    expect(scopeText('conversations:send')).toBe('向智能体发消息，让它执行操作')
    expect(scopeText('model:quick')).toBe('使用你的模型额度')
  })
})

describe('what a version adds beyond its list', () => {
  it('lists code and MCP servers under their own heading, and nothing for a plain list', () => {
    expect(accessView(empty).brings).toEqual([])
    const view = accessView({ ...empty, code: true, mcpServers: [{ name: 'docs', url: 'https://mcp.example.com/mcp' }, { name: 'run' }] })
    expect(view.brings.map((line) => line.text)).toEqual(['开始含代码：Antumi 会运行它的后台或 MCP 脚本', 'MCP 服务 docs：智能体会把工具调用发到 https://mcp.example.com/mcp', 'MCP 服务 run：智能体会运行插件里的脚本'])
  })
})

describe('accessView', () => {
  const access: PluginAccess = {
    antumi: [{ scope: 'tasks:read', why: '写进通知', translations: { en: { why: 'for the notice' } } }, { scope: 'notify' }],
    network: ['https://api.example.com'], networkFromSettings: true,
    files: [{ path: '~/notes', mode: 'read' }, { path: '~/out', mode: 'write' }], processes: ['git']
  }

  it('keeps the enforced part apart from the declared one, each in its own order', () => {
    const view = accessView(access)
    expect(view.antumi.map((line) => line.text)).toEqual(['读取任务', '发送通知'])
    expect(view.antumi[0]?.why).toBe('写进通知')
    expect(view.antumi[1]?.why).toBeUndefined()
    expect(view.declared.map((line) => line.text)).toEqual(['访问 https://api.example.com', '还会访问你在它的设置里填写的地址', '读取 ~/notes', '读写 ~/out', '运行 git'])
  })

  it('gives the reason in English when the plugin translates it, else its own', () => {
    setLocale('en')
    expect(accessView(access).antumi.map((line) => line.why)).toEqual(['for the notice', undefined])
    expect(accessView({ ...access, antumi: [{ scope: 'notify', why: '只有中文' }] }).antumi[0]?.why).toBe('只有中文')
  })

  it('has no lines for an empty list', () => {
    expect(accessView(empty)).toEqual({ antumi: [], declared: [], brings: [] })
  })

  it('renders only what an update adds', () => {
    const before: PluginAccess = { ...empty, antumi: [{ scope: 'tasks:read' }], files: [{ path: '~/notes', mode: 'read' }] }
    const added = accessAdded(before, { ...before, antumi: [...before.antumi, { scope: 'usage:read' }], files: [{ path: '~/notes', mode: 'write' }], network: ['https://x.example'] })
    expect(added).not.toBeNull()
    const view = accessView(added ?? empty)
    expect(view.antumi.map((line) => line.text)).toEqual(['读取用量'])
    expect(view.declared.map((line) => line.text)).toEqual(['访问 https://x.example', '读写 ~/notes'])
  })
})

describe('accessSummary', () => {
  it('says plainly when there is no list', () => {
    expect(accessSummary(undefined)).toBe('未提供访问清单')
  })

  it('says an empty list reads nothing, not that it is missing', () => {
    expect(accessSummary(empty)).toBe('不读写 Antumi 里的数据 · 自述没有访问网络、文件或其他程序')
  })

  it('counts the parts', () => {
    expect(accessSummary({ antumi: [{ scope: 'tasks:read' }, { scope: 'notify' }], network: ['https://a.example'], networkFromSettings: true, files: [{ path: '~/a', mode: 'read' }], processes: [] }))
      .toBe('使用 2 项 Antumi 数据 · 自述：1 个站点、你填写的地址、1 个目录')
    expect(accessSummary({ ...empty, networkFromSettings: true })).toBe('不读写 Antumi 里的数据 · 自述：你填写的地址')
    setLocale('en')
    expect(accessSummary({ ...empty, antumi: [{ scope: 'notify' }], processes: ['git'] })).toBe('Uses 1 kind of Antumi data · declares 1 program')
  })
})

describe('contributionRows', () => {
  it('attaches the reason to the skipped one only', () => {
    const rows = contributionRows(
      [{ kind: 'chatCommand', name: 'review' }, { kind: 'mcpServer', name: 'search' }, { kind: 'pet', name: 'pets/fox' }, { kind: 'skill', name: 'skills/a' }],
      [{ kind: 'chatCommand', name: 'review', reason: '名字已被占用' }]
    )
    expect(rows.map((row) => [row.kind, row.name, row.skipped])).toEqual([
      ['斜杠命令', 'review', '名字已被占用'], ['MCP 服务', 'search', undefined], ['宠物', 'fox', undefined], ['技能', 'a', undefined]
    ])
  })

  it('shows a pet by the name the library knows it under, never by its path', () => {
    const rows = contributionRows([{ kind: 'pet', name: 'pets/moss' }, { kind: 'pet', name: 'pets/fox' }], [], (item) => item.name === 'pets/moss' ? '苔藓' : undefined)
    expect(rows.map((row) => row.name)).toEqual(['苔藓', 'fox'])
  })
})

describe('plugin name', () => {
  it('prefers the manifest name, translated for English', () => {
    const plugin = named({ name: '评审通知', description: '任务进入评审后通知', translations: { en: { name: 'Review notify', description: 'Notify on review' } } })
    expect(pluginName(plugin)).toBe('评审通知')
    expect(pluginDescription(plugin)).toBe('任务进入评审后通知')
    setLocale('en')
    expect(pluginName(plugin)).toBe('Review notify')
    expect(pluginDescription(plugin)).toBe('Notify on review')
  })

  it('falls back to the sources, the pages and then the id', () => {
    expect(pluginName(named({ sources: [{ id: 'jira', name: 'Jira', settings: [] }, { id: 'gh', name: 'GitHub', settings: [] }] }))).toBe('Jira、GitHub')
    expect(pluginName(named({ pages: [{ id: 'board', label: '看板', entry: 'a/index.html' }] }))).toBe('看板')
    expect(pluginName(named({}))).toBe('demo.plugin')
    expect(pluginDescription(named({}))).toBeUndefined()
  })
})
