import { PluginHostError, type PluginCallFields } from '@antumi/plugin-sdk'
import { describe, expect, it } from 'vitest'
import { createHandlers } from './handlers.js'
import { postJson } from './notify.js'

const URL_SECRET = 'https://hooks.example.test/T000/secret-token'

// A host that knows two tasks and answers tasks.get like Antumi does, not-found included.
function context(overrides: Partial<Pick<PluginCallFields, 'settings' | 'secrets' | 'locale'>> = {}): PluginCallFields {
  const tasks: Record<string, string> = { t1: 'Fix login', t2: 'Ship docs' }
  const call = async (method: string, params: unknown) => {
    if (method !== 'tasks.get') throw new PluginHostError('unknown-method', method)
    const id = (params as { id: string }).id
    const title = tasks[id]
    if (title === undefined) throw new PluginHostError('not-found', 'no such task')
    return { task: { id, title } }
  }
  return {
    signal: new AbortController().signal,
    host: { call, storage: {} } as unknown as PluginCallFields['host'],
    settings: { alsoDone: false }, secrets: { webhookUrl: URL_SECRET }, locale: 'en', dataDir: '/tmp/none',
    ...overrides
  }
}

const moved = (taskId: string, before: string, after: string) => ({ name: 'task.statusChanged' as const, at: 1, data: { taskId, before, after } })

function setup() {
  const posts: { url: string; text: string }[] = []
  const handlers = createHandlers(async (url, text) => { posts.push({ url, text }) })
  return { posts, ...handlers }
}

describe('review notice', () => {
  it('posts when a task moves to review, and not for other moves', async () => {
    const { posts, events } = setup()
    await events['task.statusChanged'](moved('t1', 'running', 'review'), context())
    await events['task.statusChanged'](moved('t1', 'review', 'running'), context())
    await events['task.statusChanged'](moved('t1', 'review', 'done'), context())
    expect(posts).toEqual([{ url: URL_SECRET, text: 'Task "Fix login" is waiting for review' }])
  })

  it('also posts for done when the setting is on, in the interface language', async () => {
    const { posts, events } = setup()
    await events['task.statusChanged'](moved('t2', 'review', 'done'), context({ settings: { alsoDone: true }, locale: 'zh-CN' }))
    expect(posts.map((post) => post.text)).toEqual(['任务「Ship docs」已完成'])
  })

  it('skips a deleted task and stays quiet without a webhook', async () => {
    const { posts, events } = setup()
    await events['task.statusChanged'](moved('gone', 'running', 'review'), context())
    await events['task.statusChanged'](moved('t1', 'running', 'review'), context({ secrets: {} }))
    expect(posts).toEqual([])
  })

  it('tests the webhook, and tells the user when none is set', async () => {
    const { posts, commands } = setup()
    expect(await commands.sendTest(undefined, context())).toEqual({ notice: 'Test message sent' })
    expect(posts).toHaveLength(1)
    await expect(commands.sendTest(undefined, context({ secrets: {} }))).rejects.toThrow('Set a webhook URL')
    await expect(commands.sendTest(undefined, context({ secrets: { webhookUrl: 'http://insecure.test/x' } }))).rejects.toThrow('not accepted')
    await expect(commands.sendTest(undefined, context({ secrets: { webhookUrl: 'not a url' } }))).rejects.toThrow('not accepted')
  })

  it('accepts http only on this machine', async () => {
    for (const local of ['http://127.0.0.1:8787/hook', 'http://localhost:8787/hook', 'http://[::1]:8787/hook']) {
      const { posts, commands } = setup()
      await commands.sendTest(undefined, context({ secrets: { webhookUrl: local } }))
      expect(posts.map((post) => post.url)).toEqual([local])
    }
  })

  it('notifies about the task a menu was opened on, and explains from the palette', async () => {
    const { posts, commands } = setup()
    expect(await commands.notifyTask({ target: { kind: 'task', id: 't2' } }, context())).toEqual({ notice: 'Notified' })
    expect(posts[0]?.text).toBe('Reminder: task "Ship docs" needs a look')
    expect(await commands.notifyTask(undefined, context())).toEqual({ notice: "Use this command from a task's menu" })
    expect(await commands.notifyTask({ target: { kind: 'task', id: 'gone' } }, context())).toEqual({ notice: 'That task no longer exists' })
    expect(posts).toHaveLength(1)
  })
})

describe('posting', () => {
  const signal = new AbortController().signal
  it('sends the text as JSON and refuses redirects', async () => {
    const seen: { url: string; init: RequestInit | undefined }[] = []
    const fake: typeof fetch = async (url, init) => { seen.push({ url: String(url), init }); return new Response('ok') }
    await postJson(fake)(URL_SECRET, 'hello', signal)
    expect(seen[0]?.url).toBe(URL_SECRET)
    expect(seen[0]?.init).toMatchObject({ method: 'POST', body: '{"text":"hello"}', redirect: 'error' })
  })

  it('reports a refusal or a network failure without the address', async () => {
    const refusing: typeof fetch = async () => new Response('no', { status: 404 })
    const broken: typeof fetch = async (url) => { throw new TypeError(`fetch failed for ${String(url)}`) }
    const refused = await postJson(refusing)(URL_SECRET, 'x', signal).catch((error: Error) => error)
    const failed = await postJson(broken)(URL_SECRET, 'x', signal).catch((error: Error) => error)
    expect(refused).toMatchObject({ name: 'PluginError', message: expect.stringContaining('404') })
    expect(failed).toMatchObject({ name: 'PluginError' })
    for (const error of [refused, failed]) expect(String((error as Error).message)).not.toContain('secret-token')
  })
})
