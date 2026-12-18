import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PluginManifest, PluginViewTarget } from '@antumi/protocol'
import { backendService, pluginFixture } from './plugin-fixtures'

const ACCESS = { antumi: [{ scope: 'tasks:read' }] }
const PANEL = { id: 'ci', slot: 'panel', title: 'CI', render: 'declarative' }
const CARD = { id: 'summary', slot: 'overview', title: 'Summary', render: 'declarative' }
const FRAME = { id: 'board', slot: 'panel', title: 'Board', render: 'frame', entry: 'board/index.html' }
const COMMANDS = [{ id: 'fix-ci', title: 'Fix CI' }]
const TREE = { title: 'CI', children: [{ type: 'stat', label: 'Last', value: 'passed', tone: 'success' }, { type: 'list', items: [{ title: 'test', actions: [{ label: 'Fix', command: 'fix-ci', args: { job: 'test' } }] }] }] }

describe('plugin views through a real plugin process', () => {
  let root: string
  let backend: Awaited<ReturnType<typeof backendService>>
  // What the targets check answers: the plugin reads task t1 alone.
  const targets = (manifest: PluginManifest, target: PluginViewTarget) => !manifest.access?.antumi.some((grant) => grant.scope === `${target.kind}s:read`) ? 'access-denied' : target.id === 't1' ? null : 'not-found'
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'antumi-plugin-views-'))
    backend = await backendService(root, { targets })
  })
  afterEach(async () => { await backend.close(); await rm(root, { recursive: true, force: true }) })

  const install = async (id: string, behavior: Record<string, unknown> = {}, contributes: Record<string, unknown> = { views: [PANEL, CARD], commands: COMMANDS }) => {
    const from = path.join(root, `input-${id}`)
    await pluginFixture(from, { id, source: null, behavior: { features: ['view', 'command'], view: TREE, ...behavior }, extra: { access: ACCESS, contributes } })
    // A frame's files, as a page's.
    if ((contributes.views as { entry?: string }[] | undefined)?.some((view) => view.entry)) {
      await mkdir(path.join(from, 'board'), { recursive: true })
      await writeFile(path.join(from, 'board/index.html'), '<html>Board</html>')
      await writeFile(path.join(from, 'board/app.js'), 'console.log(1)')
    }
    return backend.plugins.install({ kind: 'local', path: from })
  }
  const calls = async (id: string) => (await readFile(path.join(root, 'plugins', id, '1.0.0', 'calls.log'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> })

  it('lists the views a plugin declares', async () => {
    const info = await install('acme.views')
    expect(info.views).toEqual([PANEL, CARD])
  })

  it('returns the tree a view method gives, called with its target and the call context', async () => {
    const info = await install('acme.views')
    await expect(backend.plugins.view(info.id, 'ci', { kind: 'task', id: 't1' }, 'en')).resolves.toEqual({ view: TREE })
    await expect(backend.plugins.view(info.id, 'summary', undefined)).resolves.toEqual({ view: TREE })
    const [call] = await calls(info.id)
    expect(call).toMatchObject({ method: 'view', params: { id: 'ci', target: { kind: 'task', id: 't1' }, context: { locale: 'en', dataDir: expect.any(String) } } })
  })

  it('serves the host inside a view call', async () => {
    const info = await install('acme.views', { hostCalls: [{ method: 'storage.set', params: { key: 'seen', value: 1 } }, { method: 'storage.get', params: { key: 'seen' } }] })
    const { view } = await backend.plugins.view(info.id, 'summary', undefined)
    expect(JSON.parse(view.title ?? '')).toEqual([expect.objectContaining({ result: {} }), expect.objectContaining({ result: { value: 1 } })])
  })

  it.each([
    ['a node type this build does not know', { children: [{ type: 'table', rows: [] }] }, 'children.0'],
    ['too many nodes', { children: Array.from({ length: 201 }, () => ({ type: 'stat', label: 'a', value: 'b' })) }, '200'],
    ['too large', { children: Array.from({ length: 5 }, () => ({ type: 'detail', markdown: 'x'.repeat(16_000) })) }, 'bytes'],
    ['an action of an undeclared command', { children: [{ type: 'actions', actions: [{ label: 'Go', command: 'go' }] }] }, 'undeclared command go']
  ])('refuses a tree with %s, saying why', async (_name, view, why) => {
    const info = await install('acme.views', { view })
    await expect(backend.plugins.view(info.id, 'summary', undefined)).rejects.toMatchObject({ message: expect.stringMatching(new RegExp(`视图无效.*${why}`)) })
  })

  it('refuses an undeclared view, a target the plugin cannot read, and a panel or card held wrongly', async () => {
    const info = await install('acme.views')
    await expect(backend.plugins.view(info.id, 'nope', undefined)).rejects.toMatchObject({ message: expect.stringContaining('没有声明这个视图') })
    await expect(backend.plugins.view(info.id, 'ci', { kind: 'task', id: 't2' })).rejects.toMatchObject({ message: expect.stringContaining('看不到') })
    await expect(backend.plugins.view(info.id, 'ci', { kind: 'conversation', id: 't1' })).rejects.toMatchObject({ message: expect.stringContaining('访问清单') })
    await expect(backend.plugins.view(info.id, 'ci', undefined)).rejects.toMatchObject({ message: expect.stringContaining('面板') })
    await expect(backend.plugins.view(info.id, 'summary', { kind: 'task', id: 't1' })).rejects.toMatchObject({ message: expect.stringContaining('概览') })
    await backend.plugins.setEnabled(info.id, false)
    await expect(backend.plugins.view(info.id, 'summary', undefined)).rejects.toMatchObject({ message: expect.stringContaining('停用') })
    expect(await calls(info.id)).toEqual([])
  })

  it('refuses a plugin whose SDK announced no views', async () => {
    const info = await install('acme.old', { features: ['command'] })
    await expect(backend.plugins.view(info.id, 'summary', undefined)).rejects.toMatchObject({ message: expect.stringContaining('不提供视图') })
  })

  it('runs at most two view calls per plugin, joining a request the same as one running', async () => {
    const info = await install('acme.views', { viewDelay: 400 })
    const first = backend.plugins.view(info.id, 'summary', undefined, 'en')
    const again = backend.plugins.view(info.id, 'summary', undefined, 'en')
    const second = backend.plugins.view(info.id, 'ci', { kind: 'task', id: 't1' }, 'en')
    await expect(backend.plugins.view(info.id, 'summary', undefined, 'zh-CN')).rejects.toMatchObject({ message: expect.stringContaining('不能超过 2') })
    await expect(Promise.all([first, again, second])).resolves.toEqual([{ view: TREE }, { view: TREE }, { view: TREE }])
    expect((await calls(info.id)).map((call) => call.params.id).sort()).toEqual(['ci', 'summary'])
    await expect(backend.plugins.view(info.id, 'summary', undefined, 'zh-CN')).resolves.toEqual({ view: TREE })
  })

  it('runs an action through its command with the form values, and passes on a refresh asked for', async () => {
    const info = await install('acme.views', { commandResult: { notice: 'queued', refresh: true } })
    const args = { target: { kind: 'task' as const, id: 't1' }, view: { id: 'ci', values: { branch: 'main', force: true } } }
    await expect(backend.plugins.command(info.id, 'fix-ci', args)).resolves.toEqual({ notice: 'queued', refresh: true })
    const [call] = await calls(info.id)
    expect(call).toMatchObject({ method: 'command', params: { id: 'fix-ci', args } })
    await expect(backend.plugins.command(info.id, 'fix-ci', { view: { id: 'other' } })).rejects.toMatchObject({ message: expect.stringContaining('没有声明这个视图') })
  })

  it('frames a frame view as a page: its files served, its backend called, and plugins.view refused', async () => {
    const info = await install('acme.frame', { features: ['view'] }, { views: [FRAME] })
    const files = await backend.plugins.pageFiles(info.id, 'board')
    expect(files.entry).toBe('index.html')
    expect(files.files.map((file) => file.path).sort()).toEqual(['app.js', 'index.html'])
    await expect(backend.plugins.pageCall(info.id, 'board', 'load', { page: 2 })).resolves.toEqual({ result: { page: 2 } })
    await expect(backend.plugins.view(info.id, 'board', { kind: 'task', id: 't1' })).rejects.toMatchObject({ message: expect.stringContaining('自绘视图') })
    await expect(backend.plugins.pageFiles(info.id, 'ci')).rejects.toMatchObject({ message: expect.stringContaining('未声明这个页面') })
  })
})
