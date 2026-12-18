import { PassThrough } from 'node:stream'
import { PluginError, PluginHostError, runPlugin, type PluginCallFields, type PluginHostClient } from '@antumi/plugin-sdk'
import { afterEach, describe, expect, it } from 'vitest'
import manifest from '../manifest.json' with { type: 'json' }
import { createHandlers, SHOWN_FILES } from './handlers.js'

type Call = { method: string; params: unknown }
type Changes = { path: string; branch: string | null; commits: number | null; truncated: boolean; files: { path: string; oldPath: string | null; state: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked'; additions: number | null; deletions: number | null }[] }

const file = (path: string, state: Changes['files'][number]['state'] = 'modified', extra: Partial<Changes['files'][number]> = {}) => ({ path, oldPath: null, state, additions: 1, deletions: 0, ...extra })
const project = (path: string, files: Changes['files'], truncated = false): Changes => ({ path, branch: 'main', commits: 1, files, truncated })

// Answers cross the host as JSON; going through it hands back what the client's types expect.
const wire = (value: unknown) => JSON.parse(JSON.stringify(value))

// A host that answers the calls the plugin makes and records them; anything else is a bug in the plugin.
function fakeHost(answers: { changes?: Changes[] | PluginHostError; tasks?: { title: string }[]; total?: number }) {
  const calls: Call[] = []
  const client: PluginHostClient = {
    async call(method, params) {
      calls.push({ method, params })
      if (method === 'workspace.changes') {
        if (answers.changes instanceof PluginHostError) throw answers.changes
        return wire({ projects: answers.changes ?? [] })
      }
      if (method === 'tasks.list') return wire({ tasks: answers.tasks ?? [], total: answers.total ?? answers.tasks?.length ?? 0 })
      if (method === 'ui.setBadge' || method === 'ui.clearBadge') return wire({})
      throw new PluginHostError('unknown-method', method)
    },
    storage: {
      async get() { return undefined }, async set() {}, async delete() { return false }, async keys() { return [] }
    }
  }
  return { calls, client }
}

const fields = (host: PluginHostClient, locale: 'en' | 'zh-CN' = 'en'): PluginCallFields => ({
  signal: new AbortController().signal, host, settings: {}, secrets: {}, locale, dataDir: '/tmp/none'
})
const task = { kind: 'task' as const, id: 't1' }

describe('changes panel', () => {
  it('groups files by state with counts, in a stable order', async () => {
    const { client } = fakeHost({ changes: [project('/work/app', [file('a.ts', 'deleted'), file('b.ts'), file('c.ts', 'added'), file('d.ts'), file('e.ts', 'renamed', { oldPath: 'old.ts' })])] })
    const view = await createHandlers().views.changes({ ...fields(client), target: task })
    expect(view.children.filter((node) => node.type === 'section').map((node) => node.title)).toEqual(['Added · 1', 'Modified · 2', 'Renamed · 1', 'Deleted · 1'])
    expect(view.children.slice(0, 2)).toEqual([{ type: 'stat', label: 'Files', value: '5' }, { type: 'stat', label: 'Projects', value: '1' }])
    const renamed = view.children.find((node) => node.type === 'section' && node.title === 'Renamed · 1')
    expect(renamed).toMatchObject({ children: [{ type: 'list', items: [{ title: 'e.ts', subtitle: '← old.ts · +1 −0' }] }] })
  })

  it('asks for a conversation by its own id, and offers no badge there', async () => {
    const { client, calls } = fakeHost({ changes: [project('/work/app', [file('a.ts')])] })
    const view = await createHandlers().views.changes({ ...fields(client), target: { kind: 'conversation', id: 'c1' } })
    expect(calls).toEqual([{ method: 'workspace.changes', params: { conversationId: 'c1' } }])
    expect(view.title).toBe('Uncommitted changes')
    expect(view.children.some((node) => node.type === 'actions')).toBe(false)
  })

  it('names the project when there are several', async () => {
    const { client } = fakeHost({ changes: [project('/work/api', [file('a.ts')]), project('/work/web', [file('b.ts')])] })
    const view = await createHandlers().views.changes({ ...fields(client), target: task })
    expect(view.children[1]).toEqual({ type: 'stat', label: 'Projects', value: '2' })
    expect(JSON.stringify(view)).toContain('web · +1 −0')
  })

  it('shows at most 100 files and says how many are not shown', async () => {
    const files = Array.from({ length: 130 }, (_, index) => file(`src/f${index}.ts`, index < 90 ? 'modified' : 'added'))
    const { client } = fakeHost({ changes: [project('/work/app', files)] })
    const view = await createHandlers().views.changes({ ...fields(client), target: task })
    const items = view.children.flatMap((node) => node.type === 'section' ? node.children : []).flatMap((node) => node.type === 'list' ? node.items : [])
    expect(items).toHaveLength(SHOWN_FILES)
    expect(view.children).toContainEqual({ type: 'detail', markdown: 'Showing the first 100 files; 30 more are not shown.' })
    expect(view.children[0]).toEqual({ type: 'stat', label: 'Files', value: '130' })
  })

  it('says the count is a lower bound when Antumi cut the list', async () => {
    const { client } = fakeHost({ changes: [project('/work/app', Array.from({ length: 500 }, (_, index) => file(`f${index}`)), true)] })
    const view = await createHandlers().views.changes({ ...fields(client, 'zh-CN'), target: task })
    expect(view.children[0]).toEqual({ type: 'stat', label: '文件', value: '500+', tone: 'warning' })
    expect(JSON.stringify(view)).toContain('每个项目最多给出 500 个文件')
  })

  it('says so when there are no changes, or no workspace, or no target', async () => {
    const empty = await createHandlers().views.changes({ ...fields(fakeHost({ changes: [project('/work/app', [])] }).client), target: task })
    expect(empty.children).toEqual([{ type: 'detail', markdown: 'No changed files yet.' }])
    const gone = await createHandlers().views.changes({ ...fields(fakeHost({ changes: new PluginHostError('not-found', 'gone') }).client), target: task })
    expect(JSON.stringify(gone)).toContain('No workspace found')
    const none = await createHandlers().views.changes({ ...fields(fakeHost({}).client), target: undefined })
    expect(JSON.stringify(none)).toContain('follows a task')
  })

  it('keeps the end of a path too long for a title', async () => {
    const long = `${'dir/'.repeat(60)}name.ts`
    const { client } = fakeHost({ changes: [project('/work/app', [file(long)])] })
    const view = await createHandlers().views.changes({ ...fields(client), target: task })
    const section = view.children.find((node) => node.type === 'section')
    const item = section?.type === 'section' && section.children[0]?.type === 'list' ? section.children[0].items[0] : undefined
    expect(item?.title).toHaveLength(120)
    expect(item?.title.endsWith('name.ts')).toBe(true)
  })
})

describe('review card', () => {
  it('counts tasks in review without a target', async () => {
    const { client, calls } = fakeHost({ tasks: [{ title: 'Fix login' }], total: 13 })
    const view = await createHandlers().views.review({ ...fields(client), target: undefined })
    expect(calls).toEqual([{ method: 'tasks.list', params: { status: ['review'], limit: 10 } }])
    expect(view.children[0]).toEqual({ type: 'stat', label: 'In review', value: '13', tone: 'warning' })
    expect(JSON.stringify(view)).toContain('12 more tasks are not shown')
  })

  it('says when nothing waits', async () => {
    const view = await createHandlers().views.review({ ...fields(fakeHost({}).client), target: undefined })
    expect(view.children[1]).toMatchObject({ type: 'list', items: [], empty: 'No task is waiting for review.' })
  })
})

describe('badge command', () => {
  it('badges the task with its file count', async () => {
    const { client, calls } = fakeHost({ changes: [project('/work/app', [file('a.ts'), file('b.ts')]), project('/work/web', [file('c.ts')])] })
    const result = await createHandlers().commands.badgeCount({ target: task }, fields(client))
    expect(calls.at(-1)).toEqual({ method: 'ui.setBadge', params: { target: task, text: '3 files', tone: 'neutral' } })
    expect(result).toEqual({ notice: 'Badged the task with 3 files' })
  })

  it('warns when the count is cut, and clears the badge when nothing changed', async () => {
    const cut = fakeHost({ changes: [project('/work/app', Array.from({ length: 500 }, (_, index) => file(`f${index}`)), true)] })
    await createHandlers().commands.badgeCount({ target: task }, fields(cut.client, 'zh-CN'))
    expect(cut.calls.at(-1)).toEqual({ method: 'ui.setBadge', params: { target: task, text: '500+ 个文件', tone: 'warning' } })
    const none = fakeHost({ changes: [] })
    const result = await createHandlers().commands.badgeCount({ target: task }, fields(none.client))
    expect(none.calls.at(-1)).toEqual({ method: 'ui.clearBadge', params: { target: task } })
    expect(result).toEqual({ notice: 'No changed files; the badge is cleared' })
  })

  it('refuses to run without a task', async () => {
    const { client, calls } = fakeHost({})
    await expect(createHandlers().commands.badgeCount(undefined, fields(client))).rejects.toBeInstanceOf(PluginError)
    await expect(createHandlers().commands.badgeCount({ target: { kind: 'conversation', id: 'c1' } }, fields(client))).rejects.toBeInstanceOf(PluginError)
    expect(calls).toEqual([])
  })
})

// Through the SDK's runtime, which checks a view's tree against Antumi's own schema: limits, node types and declared commands.
describe('what Antumi checks', () => {
  const cleanup: (() => void)[] = []
  afterEach(() => { for (const stop of cleanup.splice(0)) stop() })

  async function ask(handlers: ReturnType<typeof createHandlers>, id: string, target?: { kind: 'task'; id: string }) {
    const input = new PassThrough()
    const output = new PassThrough()
    const lines: { id: string; type: string; result?: unknown; error?: unknown }[] = []
    output.on('data', (chunk: Buffer) => { for (const line of chunk.toString().split('\n').filter(Boolean)) lines.push(JSON.parse(line)) })
    const runtime = runPlugin({ manifest, ...handlers, input, output })
    cleanup.push(() => { runtime.close(); input.destroy(); output.destroy() })
    const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 50))
    input.write(`${JSON.stringify({ type: 'call', id: 'hello', method: 'handshake', params: { protocolVersion: 1, features: ['host-api'] } })}\n`)
    await settle()
    input.write(`${JSON.stringify({ type: 'call', id: 'view', method: 'view', params: { id, target, context: { settings: {}, secrets: {}, locale: 'en', dataDir: '/tmp/none' } } })}\n`)
    await settle()
    return lines.find((line) => line.id === 'view')
  }

  // The runtime hands a handler the real host channel; the fake takes its place so the tree is built from known data.
  const withHost = (host: PluginHostClient) => {
    const { views, commands } = createHandlers()
    return { commands, views: { changes: (context: Parameters<typeof views.changes>[0]) => views.changes({ ...context, host }), review: (context: Parameters<typeof views.review>[0]) => views.review({ ...context, host }) } }
  }

  it('accepts a full panel, with 500 files cut to 100 and every action declared', async () => {
    const files = Array.from({ length: 500 }, (_, index) => file(`packages/some/deep/path/file-${index}.ts`, index % 2 ? 'added' : 'modified', { additions: 1000, deletions: 1000 }))
    const answer = await ask(withHost(fakeHost({ changes: [project('/work/app', files, true)] }).client), 'changes', task)
    expect(answer).toMatchObject({ type: 'result' })
  })

  it('accepts the overview card', async () => {
    const answer = await ask(withHost(fakeHost({ tasks: Array.from({ length: 10 }, (_, index) => ({ title: `Task ${index}` })), total: 40 }).client), 'review')
    expect(answer).toMatchObject({ type: 'result' })
  })
})
