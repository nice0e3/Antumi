import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ALLOW_SITE_ALWAYS, type ChatDecision } from '@antumi/protocol'
import { AttachmentStore } from './attachment-store'
import { BrowserService, type BrowserEvent } from './browser-service'
import { fakeBrowserHost } from './fake-browser-host'
import { fakeConnection, until } from './fake-connection'
import { Rejection } from './rejection'
import { writePrivateJson } from '@antumi/protocol/node'

const CONV_A = '8a0b5f7c-5b0e-4e8d-9d1e-0c1c2b3a4d5e'
const CONV_B = '1b2c3d4e-5f60-4718-8293-a4b5c6d7e8f9'

describe('BrowserService', () => {
  let root: string
  let hostFile: string
  let host: ReturnType<typeof fakeBrowserHost>
  let events: BrowserEvent[]
  let asks: Array<{ conversationId: string; host: string; url: string; answer: (decision: ChatDecision | typeof ALLOW_SITE_ALWAYS) => void; drop: () => void }>
  let service: BrowserService
  let now: number

  // The service as main.ts makes it, over the fake host's link.
  const make = (ask: (conversationId: string, host: string, url: string) => Promise<ChatDecision | typeof ALLOW_SITE_ALWAYS>, onEvent: (event: BrowserEvent) => void = () => {}, decisionWaitMs?: number, actionDeadlineMs?: number) =>
    new BrowserService({ browserHostFile: hostFile }, new AttachmentStore(path.join(root, 'attachments')), ask, onEvent, (endpoint) => host.connect(endpoint), () => now, decisionWaitMs, actionDeadlineMs)

  beforeEach(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-browser-'))
    mkdirSync(path.join(root, 'attachments'))
    mkdirSync(path.join(root, 'browser'))
    hostFile = path.join(root, 'browser', 'host.json')
    host = fakeBrowserHost()
    events = []
    asks = []
    now = 1_800_000_000_000
    // The app is up: it has written where its host listens.
    await writePrivateJson(hostFile, host.endpoint())
    service = make(
      (conversationId, hostName, url) => new Promise((resolve, reject) => asks.push({ conversationId, host: hostName, url, answer: resolve, drop: () => reject(new Error('gone')) })),
      (event) => events.push(event)
    )
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('connects to the app\'s host through the host file, and opens tabs for a conversation', async () => {
    const opened = await service.open(CONV_A, 'http://localhost:5173/')
    expect(opened).toMatchObject({ outcome: 'done', tab: { conversationId: CONV_A, url: 'http://localhost:5173/', active: true, userDriving: false, agentActing: false } })
    expect(opened.snapshot).toContain('[ref=e1]')
    expect(service.tabsOf(CONV_A)).toHaveLength(1)
    expect(service.tabsOf(CONV_B)).toEqual([])
    expect(events.findLast((event) => event.type === 'status')).toMatchObject({ status: { state: 'ready', running: true } })
    expect(events.filter((event) => event.type === 'tabs' && event.conversationId === CONV_A).length).toBeGreaterThan(0)
  })

  it('keeps one conversation out of another\'s tabs', async () => {
    const opened = await service.open(CONV_A, 'http://localhost:5173/')
    await expect(service.snapshot(CONV_B, opened.tab.id)).rejects.toMatchObject({ reason: 'browser-tab-not-found' })
    await expect(service.click(CONV_A, opened.tab.id, { ref: 'e1' })).resolves.toMatchObject({ snapshot: 'clicked e1' })
  })

  it('asks the user about a site once per answer: once for allow, for the conversation for allowForSession', async () => {
    const opened = await service.open(CONV_A)
    const first = service.navigate(CONV_A, opened.tab.id, { url: 'https://example.com/' })
    const ask = await until(() => asks[0])
    expect(ask).toMatchObject({ conversationId: CONV_A, host: 'example.com', url: 'https://example.com/' })
    ask.answer('allow')
    expect((await first).outcome).toBe('done')

    const second = service.navigate(CONV_A, opened.tab.id, { url: 'https://example.com/again' })
    const again = await until(() => asks[1])
    again.answer('allowForSession')
    expect((await second).outcome).toBe('done')
    expect((await service.navigate(CONV_A, opened.tab.id, { url: 'https://example.com/third' })).outcome).toBe('done')
    expect(asks).toHaveLength(2)

    const other = await service.open(CONV_B)
    const elsewhere = service.navigate(CONV_B, other.tab.id, { url: 'https://example.com/' })
    const third = await until(() => asks[2])
    expect(third.conversationId).toBe(CONV_B)
    third.answer('deny')
    expect((await elsewhere).outcome).toBe('denied')
  })

  it('opens a site allowed always in every conversation, by its exact host, until it is taken back', async () => {
    const allowed = new Set<string>()
    service.allowSitesFrom({ allows: (host) => allowed.has(host), allow: (host) => { allowed.add(host) } })
    const opened = await service.open(CONV_A)
    const first = service.navigate(CONV_A, opened.tab.id, { url: 'https://www.zhihu.com/search?q=agents' })
    ;(await until(() => asks[0])).answer(ALLOW_SITE_ALWAYS)
    expect((await first).outcome).toBe('done')
    expect([...allowed]).toEqual(['www.zhihu.com'])

    const other = await service.open(CONV_B)
    expect((await service.navigate(CONV_B, other.tab.id, { url: 'https://www.zhihu.com/question/1' })).outcome).toBe('done')
    expect(asks).toHaveLength(1)
    const sibling = service.navigate(CONV_B, other.tab.id, { url: 'https://zhuanlan.zhihu.com/p/1' })
    expect((await until(() => asks[1])).host).toBe('zhuanlan.zhihu.com')
    asks[1]!.answer('deny')
    expect((await sibling).outcome).toBe('denied')

    allowed.clear()
    const again = service.navigate(CONV_A, opened.tab.id, { url: 'https://www.zhihu.com/' })
    expect((await until(() => asks[2])).host).toBe('www.zhihu.com')
    asks[2]!.answer('deny')
    expect((await again).outcome).toBe('denied')
  })

  it('keeps an allow given after the wait for the agent, though the user opens the site first', async () => {
    const quick = make((conversationId, hostName, url) => new Promise((resolve, reject) => asks.push({ conversationId, host: hostName, url, answer: resolve, drop: () => reject(new Error('gone')) })), () => {}, 10)
    const connection = fakeConnection()
    const opened = await quick.open(CONV_A)
    quick.watch(connection, CONV_A)
    expect((await quick.navigate(CONV_A, opened.tab.id, { url: 'https://example.com/' })).outcome).toBe('awaiting-host')
    asks[0]?.answer('allow')
    await quick.userNavigate(connection, opened.tab.id, { url: 'https://example.com/' })
    quick.handBack(connection, opened.tab.id)
    expect((await quick.navigate(CONV_A, opened.tab.id, { url: 'https://example.com/again' })).outcome).toBe('done')
    expect(asks).toHaveLength(1)
  })

  it('treats a question that cannot be asked as a refusal, and leaves the page alone', async () => {
    const opened = await service.open(CONV_A, 'http://localhost:5173/')
    const silent = make(() => { throw new Error('no chat is running') })
    await silent.status()
    const refused = await silent.navigate(CONV_A, opened.tab.id, { url: 'https://example.com/' })
    expect(refused).toMatchObject({ outcome: 'denied', tab: { url: 'http://localhost:5173/' } })
    expect(host.calls.filter((call) => call.method === 'navigate')).toHaveLength(1)
  })

  it('refuses the agent while the user drives a tab, and lets the user open any site', async () => {
    const connection = fakeConnection()
    const opened = await service.open(CONV_A, 'http://localhost:5173/')
    service.watch(connection, CONV_A)
    await service.userNavigate(connection, opened.tab.id, { history: 'reload' })
    expect(service.tabOf(opened.tab.id)?.userDriving).toBe(true)
    await expect(service.click(CONV_A, opened.tab.id, { ref: 'e1' })).rejects.toMatchObject({ reason: 'browser-user-driving' })
    const went = await service.userNavigate(connection, opened.tab.id, { url: 'https://example.com/' })
    expect(went.url).toBe('https://example.com/')
    expect(asks).toEqual([])
    service.handBack(connection, opened.tab.id)
    expect(service.tabOf(opened.tab.id)?.userDriving).toBe(false)
    await expect(service.click(CONV_A, opened.tab.id, { ref: 'e1' })).resolves.toBeDefined()
    const stranger = fakeConnection()
    await expect(service.userViewport(stranger, opened.tab.id, null)).rejects.toMatchObject({ reason: 'browser-not-watching' })
  })

  it('gives the user a tab they click in, so a page it opens there needs no allowance', async () => {
    const opened = await service.open(CONV_A, 'http://localhost:5173/')
    host.emit({ event: 'userInput', tabId: opened.tab.id })
    expect(service.tabOf(opened.tab.id)?.userDriving).toBe(true)
    await expect(service.click(CONV_A, opened.tab.id, { ref: 'e1' })).rejects.toMatchObject({ reason: 'browser-user-driving' })
    // The form the user sent goes on to another site, as a publish button's redirect does.
    host.emit({ event: 'hostCheck', checkId: 'publish', tabId: opened.tab.id, conversationId: CONV_A, host: 'mp.csdn.net', url: 'https://mp.csdn.net/success' })
    await until(() => host.calls.some((call) => call.method === 'host.resolve'))
    expect(host.calls.find((call) => call.method === 'host.resolve')?.params).toEqual({ checkId: 'publish', allow: true })
    expect(asks).toEqual([])
    now += 6_000
    expect(service.tabOf(opened.tab.id)?.userDriving).toBe(false)
  })

  it('shows the tab the user\'s click opened, and not again for their next input', async () => {
    const panel = fakeConnection()
    service.watch(panel, CONV_A)
    const opened = await service.newTab(panel, CONV_A, undefined)
    expect(events.filter((event) => event.type === 'showTab')).toEqual([])
    host.emit({ event: 'userInput', tabId: opened.id })
    expect(events.filter((event) => event.type === 'showTab')).toEqual([{ type: 'showTab', tabId: opened.id, conversationId: CONV_A }])
    expect(service.tabOf(opened.id)?.userDriving).toBe(true)
    host.emit({ event: 'userInput', tabId: opened.id })
    expect(events.filter((event) => event.type === 'showTab')).toHaveLength(1)
  })

  it('leaves the panel where it is when the user types in a tab that was already open', async () => {
    const panel = fakeConnection()
    const opened = await service.open(CONV_A, 'http://localhost:5173/')
    service.watch(panel, CONV_A)
    host.emit({ event: 'userInput', tabId: opened.tab.id })
    expect(events.filter((event) => event.type === 'showTab')).toEqual([])
    expect(service.tabOf(opened.tab.id)?.userDriving).toBe(true)
  })

  it('shows a tab the user opened as their own, with no conversation named', async () => {
    const panel = fakeConnection()
    service.watchAll(panel)
    const opened = await service.newTab(panel, null, undefined)
    host.emit({ event: 'userInput', tabId: opened.id })
    expect(events.filter((event) => event.type === 'showTab')).toEqual([{ type: 'showTab', tabId: opened.id, conversationId: null }])
  })

  it('says when a conversation\'s agent is given something of a page, and not before', async () => {
    const served: string[] = []
    service.onPageServed((conversationId) => served.push(conversationId))
    const given = async (act: () => Promise<unknown>) => {
      served.length = 0
      await act()
      return [...served]
    }
    // A tab with nothing in it, its size, and a site the user has not let it open show it nothing.
    const opened = await service.open(CONV_A)
    expect(served).toEqual([])
    expect(await given(() => service.setViewport(CONV_A, opened.tab.id, { width: 390, height: 844 }))).toEqual([])
    expect(await given(async () => {
      const waiting = service.navigate(CONV_A, opened.tab.id, { url: 'https://example.com/' })
      ;(await until(() => asks[0])).answer('deny')
      expect((await waiting).outcome).toBe('denied')
    })).toEqual([])
    // Going to a page, reading it, acting on it, a picture of it and what it logged all do.
    expect(await given(() => service.navigate(CONV_A, opened.tab.id, { url: 'http://localhost:5173/' }))).toEqual([CONV_A])
    expect(await given(() => service.snapshot(CONV_A, opened.tab.id))).toEqual([CONV_A])
    expect(await given(() => service.click(CONV_A, opened.tab.id, { ref: 'e1' }))).toEqual([CONV_A])
    expect(await given(() => service.screenshot(CONV_A, opened.tab.id, {}))).toEqual([CONV_A])
    expect(await given(() => service.console(CONV_A, opened.tab.id, false))).toEqual([CONV_A])
    expect(await given(async () => service.agentTabs(CONV_A))).toEqual([CONV_A])
    // Nothing of it reaches another conversation, nor is it said of what the app or the user asks.
    expect(await given(async () => service.agentTabs(CONV_B))).toEqual([])
    expect(await given(async () => service.tabsOf(CONV_A))).toEqual([])
    expect(await given(() => service.snapshot(CONV_B, opened.tab.id).catch(() => null))).toEqual([])
    const user = fakeConnection()
    service.watchAll(user)
    expect(await given(() => service.userNavigate(user, opened.tab.id, { history: 'reload' }))).toEqual([])
    expect(await given(() => service.close(CONV_A, opened.tab.id).catch(() => null))).toEqual([])
    // A page the user opened and shared is its agent's to read from then on: only once it does.
    const own = await service.newTab(user, null, 'https://example.com/')
    service.handBack(user, own.id)
    expect(await given(() => service.shareTab(user, own.id, CONV_B))).toEqual([])
    expect(await given(() => service.snapshot(CONV_B, own.id))).toEqual([CONV_B])
  })

  it('stores a screenshot as an attachment and names it for the chat', async () => {
    const opened = await service.open(CONV_A, 'http://localhost:5173/')
    const shot = await service.screenshot(CONV_A, opened.tab.id, {})
    expect(shot.image).toMatchObject({ width: 16, height: 9 })
    expect(shot.image.id).toMatch(/^[0-9a-f]{64}\.png$/)
  })

  it('forgets every tab when the app goes, and connects again once it is back', async () => {
    const opened = await service.open(CONV_A, 'http://localhost:5173/')
    host.drop()
    expect(service.tabsOf(CONV_A)).toEqual([])
    expect(events.at(-1)).toMatchObject({ type: 'status', status: { state: 'app-closed', running: false } })
    await expect(service.snapshot(CONV_A, opened.tab.id)).rejects.toMatchObject({ reason: 'browser-tab-not-found' })
    // The app is gone: its file with it, and nothing answers until it is back.
    rmSync(hostFile)
    await expect(service.status()).resolves.toMatchObject({ state: 'app-closed', running: false, message: expect.stringContaining('Antumi 应用') })
    await expect(service.open(CONV_A)).rejects.toMatchObject({ reason: 'browser-app-closed' })
    host = fakeBrowserHost()
    await writePrivateJson(hostFile, host.endpoint(2))
    service.hostFileChanged()
    await until(() => {
      const last = events.at(-1)
      return last?.type === 'status' && last.status.running ? true : undefined
    })
    await expect(service.status()).resolves.toMatchObject({ state: 'ready', running: true })
  })

  it('reads a file an app of another version left, or a port nothing answers on, as no app', async () => {
    await writePrivateJson(hostFile, { ...host.endpoint(), protocolVersion: 1 })
    await expect(service.status()).resolves.toMatchObject({ running: false, message: expect.stringContaining('一起升级') })
    await writePrivateJson(hostFile, host.endpoint())
    // A file an app left as it crashed names a port nothing answers on: the client refuses.
    const stale = new BrowserService({ browserHostFile: hostFile }, new AttachmentStore(root), () => Promise.reject(new Error('unused')), () => {}, () => Promise.reject(new Rejection('browser-unavailable', 'browser host refused: ECONNREFUSED')), () => now)
    await expect(stale.open(CONV_A)).rejects.toMatchObject({ reason: 'browser-app-closed' })
    await expect(stale.status()).resolves.toMatchObject({ state: 'app-closed', running: false })
  })

  it('holds a tab at a size for the agent or the user, and lets it follow the panel again', async () => {
    const opened = await service.open(CONV_A, 'http://localhost:5173/', { width: 390, height: 844 })
    expect(opened.tab.viewport).toEqual({ width: 390, height: 844 })
    const widened = await service.setViewport(CONV_A, opened.tab.id, { width: 1280, height: 800 })
    expect(widened.viewport).toEqual({ width: 1280, height: 800 })
    expect(host.calls.at(-1)).toMatchObject({ method: 'viewport', params: { tabId: opened.tab.id, viewport: { width: 1280, height: 800 } } })
    const panel = fakeConnection()
    service.watchAll(panel)
    const freed = await service.userViewport(panel, opened.tab.id, null)
    expect(freed.viewport).toBeNull()
    expect(service.tabOf(opened.tab.id)?.viewport).toBeNull()
    const moved = await service.navigate(CONV_A, opened.tab.id, { url: 'http://localhost:5173/next' }, { width: 768, height: 1024 })
    expect(moved.tab.viewport).toEqual({ width: 768, height: 1024 })
  })

  it('uploads the files\' bytes, several at once, only into the conversation\'s own tab', async () => {
    const opened = await service.open(CONV_A, 'http://localhost:5173/')
    const first = path.join(root, 'a.txt')
    const second = path.join(root, 'b.png')
    writeFileSync(first, 'hello')
    writeFileSync(second, Buffer.from([1, 2, 3]))
    await expect(service.upload(CONV_A, opened.tab.id, 'e1', [first, second])).resolves.toMatchObject({ snapshot: 'uploaded a.txt,b.png into e1' })
    const sent = host.calls.findLast((call) => call.method === 'upload')?.params
    expect(sent).toMatchObject({ ref: 'e1', files: [{ name: 'a.txt', mimeType: 'text/plain', data: Buffer.from('hello').toString('base64') }, { name: 'b.png', mimeType: 'image/png', data: 'AQID' }] })
    expect(JSON.stringify(sent)).not.toContain(root)
    await expect(service.upload(CONV_B, opened.tab.id, 'e1', [first])).rejects.toMatchObject({ reason: 'browser-tab-not-found' })
  })

  it('lists a conversation\'s downloads to it alone, and every download only to the browser panel', async () => {
    const download = (conversationId: string | null, tabId: string) => ({ id: randomUUID(), tabId, conversationId, url: 'https://example.com/f', filename: 'f.csv', path: '/d/f.csv', receivedBytes: 1, totalBytes: 1, state: 'completed' as const, paused: false, startedAt: 1, finishedAt: 2 })
    const a = await service.open(CONV_A, 'http://localhost:5173/')
    const b = await service.open(CONV_B, 'http://localhost:5173/')
    host.downloads.push(download(CONV_A, a.tab.id), download(CONV_B, b.tab.id), download(null, a.tab.id))
    const agent = fakeConnection()
    const served: string[] = []
    service.onPageServed((conversationId) => served.push(conversationId))
    expect((await service.downloads(agent, CONV_A)).map((each) => each.conversationId)).toEqual([CONV_A])
    expect(await service.downloads(agent, CONV_A, b.tab.id)).toEqual([])
    // What a site named its file is the site's to choose: an agent given one has read of it.
    expect(served).toEqual([CONV_A])
    await expect(service.downloads(agent)).rejects.toMatchObject({ reason: 'browser-not-watching' })
    await expect(service.downloadAction(agent, host.downloads[0]!.id, 'reveal')).rejects.toMatchObject({ reason: 'browser-not-watching' })
    const panel = fakeConnection()
    service.watchAll(panel)
    expect(await service.downloads(panel)).toHaveLength(3)
    expect(served).toEqual([CONV_A])
    await expect(service.downloadAction(panel, host.downloads[0]!.id, 'cancel')).resolves.toBeUndefined()
  })

  it('gives the browser panel every tab, and the user tabs of their own that no agent sees', async () => {
    const panel = fakeConnection()
    const opened = await service.open(CONV_A, 'http://localhost:5173/')
    expect(service.watchAll(panel).map((tab) => tab.id)).toEqual([opened.tab.id])
    const own = await service.newTab(panel, null, 'https://example.com/')
    expect(own.conversationId).toBeNull()
    // The user's own tab opens any site without a question.
    expect(asks).toEqual([])
    expect(service.tabsOf(CONV_A)).toHaveLength(1)
    expect(service.allTabs()).toHaveLength(2)
    expect(events.filter((event) => event.type === 'tabs' && event.conversationId === null)).not.toHaveLength(0)
    await expect(service.snapshot(CONV_A, own.id)).rejects.toMatchObject({ reason: 'browser-tab-not-found' })
    const stranger = fakeConnection()
    await expect(service.newTab(stranger, null, undefined)).rejects.toMatchObject({ reason: 'browser-not-watching' })
    service.unwatchAll(panel)
    await expect(service.closeTab(panel, own.id)).rejects.toMatchObject({ reason: 'browser-not-watching' })
  })

  it('shares a user tab with exactly one conversation and revokes access without reloading or closing it', async () => {
    const user = fakeConnection()
    await service.watchAll(user)
    const opened = await service.newTab(user, null, 'http://localhost:5173/checkout')
    expect(opened.userOwned).toBe(true)
    await service.shareTab(user, opened.id, CONV_A)
    expect(service.tabsOf(CONV_A).map((tab) => tab.id)).toContain(opened.id)
    await expect(service.snapshot(CONV_A, opened.id)).resolves.toHaveProperty('snapshot')
    await expect(service.snapshot(CONV_B, opened.id)).rejects.toMatchObject({ reason: 'browser-tab-not-found' })
    await service.shareTab(user, opened.id, null)
    await expect(service.snapshot(CONV_A, opened.id)).rejects.toMatchObject({ reason: 'browser-tab-not-found' })
    expect(service.tabOf(opened.id)).toMatchObject({ conversationId: null, userOwned: true, url: 'http://localhost:5173/checkout' })
    expect(host.calls.filter((call) => call.method === 'navigate')).toHaveLength(0)
  })

  it('does not allow a conversation client to share tabs or reassign an agent-owned page', async () => {
    const user = fakeConnection()
    await service.watchAll(user)
    const own = await service.newTab(user, null, undefined)
    const agent = fakeConnection()
    service.watch(agent, CONV_A)
    await expect(service.shareTab(agent, own.id, CONV_A)).rejects.toMatchObject({ reason: 'browser-not-watching' })
    const opened = await service.open(CONV_A)
    await expect(service.shareTab(user, opened.tab.id, CONV_B)).rejects.toMatchObject({ reason: 'browser-tab-owned' })
  })

  it('returns a shared user page when its conversation is removed, while closing agent-created tabs', async () => {
    const user = fakeConnection()
    await service.watchAll(user)
    const own = await service.newTab(user, null, 'http://localhost:5173/')
    await service.shareTab(user, own.id, CONV_A)
    const agent = await service.open(CONV_A)
    await service.closeForConversation(CONV_A)
    expect(service.tabOf(own.id)).toMatchObject({ conversationId: null, userOwned: true })
    expect(service.tabOf(agent.tab.id)).toBeNull()
  })

  it('holds agent interaction while the user selects context and stores captures as chat attachments', async () => {
    const user = fakeConnection()
    await service.watchAll(user)
    const opened = await service.open(CONV_A)
    let release = () => {}
    const waiting = new Promise<void>((resolve) => { release = resolve })
    const original = host.link.request
    host.link.request = async (method, params) => { if (method === 'capture') await waiting; return original(method, params) }
    const operation = service.capture(user, opened.tab.id, 'region')
    await until(() => service.tabOf(opened.tab.id)?.userDriving)
    await expect(service.click(CONV_A, opened.tab.id, { ref: 'e1' })).rejects.toMatchObject({ reason: 'browser-user-driving' })
    release()
    const context = await operation
    expect(context?.image).toMatchObject({ width: 16, height: 9 })
    expect(service.tabOf(opened.tab.id)?.userDriving).toBe(false)
  })

  it('gives up on a host that never answers an action and frees the tab for the next one', async () => {
    const quick = make(() => Promise.reject(new Error('unused')), () => {}, undefined, 20)
    const opened = await quick.open(CONV_A)
    const original = host.link.request
    host.link.request = async (method, params) => method === 'scroll' ? new Promise(() => {}) : original(method, params)
    await expect(quick.scroll(CONV_A, opened.tab.id, { direction: 'down' })).rejects.toMatchObject({ reason: 'browser-action-timeout' })
    expect(quick.tabOf(opened.tab.id)?.agentActing).toBe(false)
    await expect(quick.snapshot(CONV_A, opened.tab.id)).resolves.toHaveProperty('snapshot')
  })

  it('pauses agent access for DevTools and restores it after closing', async () => {
    const user = fakeConnection()
    await service.watchAll(user)
    const opened = await service.open(CONV_A)
    await service.devtools(user, opened.tab.id)
    expect(service.tabOf(opened.tab.id)?.debugging).toBe(true)
    await expect(service.snapshot(CONV_A, opened.tab.id)).rejects.toMatchObject({ reason: 'browser-debugging' })
    await service.devtools(user, opened.tab.id)
    await expect(service.snapshot(CONV_A, opened.tab.id)).resolves.toHaveProperty('snapshot')
    await service.console(CONV_A, opened.tab.id, false, 'request-1')
    expect(host.calls.at(-1)).toMatchObject({ method: 'console', params: { requestId: 'request-1' } })
  })

  it('blocks agent actions while ownership is changing and refuses control changes during an agent action', async () => {
    const user = fakeConnection()
    service.watchAll(user)
    const own = await service.newTab(user, null, 'http://localhost/')
    await service.shareTab(user, own.id, CONV_A)
    let release = () => {}
    const waiting = new Promise<void>((resolve) => { release = resolve })
    const original = host.link.request
    host.link.request = async (method, params) => { if (method === 'tabs.share') await waiting; return original(method, params) }
    const revoke = service.shareTab(user, own.id, null)
    await until(() => service.tabOf(own.id)?.userDriving)
    await expect(service.click(CONV_A, own.id, { ref: 'e1' })).rejects.toMatchObject({ reason: 'browser-user-driving' })
    release()
    await revoke
    await service.shareTab(user, own.id, CONV_A)
    const nextWait = new Promise<void>((resolve) => { release = resolve })
    host.link.request = async (method, params) => { if (method === 'click') await nextWait; return original(method, params) }
    const action = service.click(CONV_A, own.id, { ref: 'e1' })
    await until(() => service.tabOf(own.id)?.agentActing)
    await expect(service.shareTab(user, own.id, null)).rejects.toMatchObject({ reason: 'browser-tab-busy' })
    await expect(service.devtools(user, own.id)).rejects.toMatchObject({ reason: 'browser-tab-busy' })
    release()
    await action
  })

})
