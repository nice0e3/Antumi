import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatModel } from '@antumi/protocol'
import { runDriverQuick } from './driver-quick'
import { QuickRequests, type QuickProvider } from './quick-request'
import { Rejection } from './rejection'

// As on Windows while the agent's process tree still holds the folder it ran in.
vi.mock('node:fs/promises', async (original) => ({
  ...await original<typeof import('node:fs/promises')>(),
  rm: vi.fn(async () => { throw Object.assign(new Error("EBUSY: resource busy or locked, rmdir 'antumi-quick-x'"), { code: 'EBUSY' }) })
}))
vi.mock('./driver-quick', () => ({ runDriverQuick: vi.fn(async () => ({ text: 'from the driver', model: 'gemini-3.8-flash', failed: false })) }))

const model = (id: string): ChatModel => ({ id, label: id.toUpperCase(), description: null, efforts: [], isDefault: false })
const provider: QuickProvider = { endpoint: { wire: 'openai-chat', baseUrl: 'https://provider.test/v1/chat/completions', anthropic: null }, apiKey: 'key', model: 'small', routeKey: 'p' }
const answered = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
const chatReply = (text: string) => answered({ choices: [{ message: { content: text } }] })

describe('quick requests', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })
  const quick = (answer: () => string) => new QuickRequests({
    catalog: async () => null,
    run: async (_command, cwd) => { dirs.push(cwd); return answer() }
  })

  it('uses the selected TRAE account for encrypted quick requests', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const home = mkdtempSync(path.join(os.tmpdir(), 'antumi-quick-trae-'))
    dirs.push(home)
    vi.stubEnv('TRAE_HOME', path.join(home, 'default'))
    mkdirSync(path.join(home, 'cli', 'secrets'), { recursive: true })
    writeFileSync(path.join(home, 'cli', 'secrets', 'traecli_auth.age'), 'fixture')
    const requests = new QuickRequests({
      catalog: async () => null,
      account: async () => ({ id: 'second', env: { TRAE_HOME: home }, identity: null }),
      run: async (command, cwd) => {
        dirs.push(cwd)
        expect(command.args.slice(0, 3)).toEqual(['-c', 'features.secret_auth_storage=true', 'exec'])
        expect(command.env?.TRAE_HOME).toBe(home)
        writeFileSync(path.join(cwd, 'answer.md'), 'title')
        return ''
      }
    })
    await expect(requests.ask('trae', 'summarize')).resolves.toMatchObject({ text: 'title' })
  })

  it('keeps the answer when its scratch folder cannot be removed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await quick(() => JSON.stringify({ result: '缓存优化' })).ask('claude', 'summarize a title')).toEqual({ text: '缓存优化', model: null })
    expect(rm).toHaveBeenCalledWith(dirs[0], expect.objectContaining({ recursive: true, force: true, maxRetries: expect.any(Number) }))
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(dirs[0] ?? ''), expect.stringContaining('EBUSY'))
  })

  it('fails with the agent\'s own error, not the cleanup\'s', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const asked = quick(() => JSON.stringify({ is_error: true, result: 'model unavailable' })).ask('claude', 'summarize a title')
    await expect(asked).rejects.toBeInstanceOf(Rejection)
    await expect(asked).rejects.toThrow('model unavailable')
  })

  it('waits for one of the shared slots unless asked to run in its own lane', async () => {
    const pending: Array<() => void> = []
    const fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      const body = String(init?.body)
      if (body.includes('own lane')) return Promise.resolve(chatReply('lane'))
      return new Promise<Response>((resolve) => { pending.push(() => resolve(chatReply('slot'))) })
    })
    const quick = new QuickRequests({ catalog: async () => null, fetch })
    const held = [quick.ask('claude', 'first', undefined, undefined, provider), quick.ask('claude', 'second', undefined, undefined, provider)]
    const waiting = quick.ask('claude', 'third', undefined, undefined, provider)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    expect(await quick.ask('claude', 'own lane', undefined, undefined, provider, { ownLane: true })).toEqual({ text: 'lane', model: 'small' })
    expect(fetch).toHaveBeenCalledTimes(3)
    pending.splice(0).forEach((resolve) => resolve())
    await Promise.all(held)
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    pending.splice(0).forEach((resolve) => resolve())
    expect(await waiting).toEqual({ text: 'slot', model: 'small' })
  })

  it('ends a request whose signal aborts: one waiting never starts, a running one is dropped', async () => {
    const pending: Array<() => void> = []
    const fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
      if (String(init?.body).includes('dropped')) { init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)); return }
      pending.push(() => resolve(chatReply('slot')))
    }))
    const quick = new QuickRequests({ catalog: async () => null, fetch })
    const held = [quick.ask('claude', 'first', undefined, undefined, provider), quick.ask('claude', 'second', undefined, undefined, provider)]
    const controller = new AbortController()
    const waiting = quick.ask('claude', 'third', undefined, undefined, provider, { signal: controller.signal })
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    controller.abort()
    pending.splice(0).forEach((resolve) => resolve())
    await Promise.all(held)
    await expect(waiting).rejects.toMatchObject({ reason: 'quick-cancelled' })
    expect(fetch).toHaveBeenCalledTimes(2)
    const running = new AbortController()
    const dropped = quick.ask('claude', 'dropped', undefined, undefined, provider, { signal: running.signal })
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
    running.abort()
    await expect(dropped).rejects.toMatchObject({ reason: 'quick-failed', message: expect.stringContaining('取消') })
    // An agent's own command is handed the signal to stop on.
    const run = vi.fn(async (_command: unknown, _cwd: string, signal?: AbortSignal) => { expect(signal).toBe(running.signal); return '' })
    await new QuickRequests({ catalog: async () => null, run }).ask('claude', 'x', undefined, undefined, undefined, { signal: running.signal }).catch(() => {})
    expect(run).not.toHaveBeenCalled()
    const live = new AbortController()
    const command = vi.fn(async (_command: unknown, _cwd: string, signal?: AbortSignal) => { expect(signal).toBe(live.signal); return JSON.stringify({ result: 'ok' }) })
    await new QuickRequests({ catalog: async () => null, run: command }).ask('claude', 'x', undefined, undefined, undefined, { signal: live.signal })
    expect(command).toHaveBeenCalledTimes(1)
  })

  it('gives up on a provider after the timeout asked for, and caps its answer only when asked', async () => {
    const fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
      if (String(init?.body).includes('quick')) { resolve(chatReply('ok')); return }
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
    }))
    const quick = new QuickRequests({ catalog: async () => null, fetch })
    await expect(quick.ask('claude', 'slow', undefined, undefined, provider, { timeoutMs: 50 })).rejects.toBeInstanceOf(Rejection)
    await quick.ask('claude', 'quick', undefined, undefined, provider)
    await quick.ask('claude', 'quick', undefined, undefined, provider, { maxTokens: 360 })
    const sent = fetch.mock.calls.slice(1).map(([, init]) => JSON.parse(String(init?.body)).max_tokens)
    expect(sent).toEqual([8192, 360])
  })

  it('answers over the chat driver only when allowed, on a cheap model or the pick, never the default', async () => {
    const quick = (models: string[] | null) => new QuickRequests({ catalog: async () => models && { models: models.map(model) } })
    await expect(quick(['gemini-3.1-pro', 'gemini-3.8-flash']).ask('antigravity', 'hi')).rejects.toMatchObject({ reason: 'quick-unsupported' })
    expect(runDriverQuick).not.toHaveBeenCalled()

    expect(await quick(['gemini-3.1-pro', 'gemini-3.8-flash']).ask('antigravity', 'hi', undefined, undefined, undefined, { allowDriver: true, timeoutMs: 45_000 }))
      .toEqual({ text: 'from the driver', model: 'gemini-3.8-flash' })
    expect(runDriverQuick).toHaveBeenLastCalledWith(expect.objectContaining({ agent: 'antigravity', model: 'gemini-3.8-flash', timeoutMs: 45_000 }))

    await quick(['gemini-3.1-pro', 'gemini-3.8-flash']).ask('antigravity', 'hi', 'gemini-3.1-pro', undefined, undefined, { allowDriver: true })
    expect(runDriverQuick).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'gemini-3.1-pro', timeoutMs: 120_000 }))
    // Without a catalog the pick is tried as it is; with one that lists no cheap model, nothing runs.
    await quick(null).ask('antigravity', 'hi', 'gemini-9-ultra', undefined, undefined, { allowDriver: true })
    expect(runDriverQuick).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'gemini-9-ultra' }))
    vi.mocked(runDriverQuick).mockClear()
    await expect(quick(['gemini-3.1-pro']).ask('antigravity', 'hi', 'gone', undefined, undefined, { allowDriver: true })).rejects.toMatchObject({ reason: 'quick-unsupported' })
    await expect(quick(null).ask('antigravity', 'hi', undefined, undefined, undefined, { allowDriver: true })).rejects.toMatchObject({ reason: 'quick-unsupported' })
    expect(runDriverQuick).not.toHaveBeenCalled()
  })

  it('never takes the driver for an agent that declares none', async () => {
    const quick = new QuickRequests({ catalog: async () => null })
    await expect(quick.ask('gemini', 'hi', 'any', undefined, undefined, { allowDriver: true })).rejects.toMatchObject({ reason: 'quick-unsupported' })
  })
})
