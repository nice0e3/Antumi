import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { workbuddyFilming } from './workbuddy-filming'

const auth = { origin: 'https://copilot.tencent.com', token: 'tok', userId: 'u' }
const dirs: string[] = []
afterEach(() => { dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })) })
const folder = () => { const dir = mkdtempSync(path.join(os.tmpdir(), 'wb-film-')); dirs.push(dir); return dir }

function make(over: { agent?: string; auth?: typeof auth | null; status?: () => Promise<unknown>; bytes?: () => Promise<Uint8Array>;  directory?: string } = {}) {
  const directory = over.directory ?? folder()
  const start = vi.fn(async (_auth: unknown, _request: unknown) => ({ task: 'kling-video-v3 task-1', model: 'kling-video-v3' }))
  const drawAuth = vi.fn(async (_agent: string, _id: string) => ('auth' in over ? over.auth ?? null : auth))
  const status = vi.fn(over.status ?? (async () => ({ state: 'done', url: 'https://cdn.example/v.mp4', credits: 60 })))
  // The download writes the file it is given, as the real one does.
  const bytes = over.bytes ?? (async () => new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]))
  const download = vi.fn(async (_url: string, file: string) => { writeFileSync(file, await bytes()) })
  const filming = workbuddyFilming({
    conversations: { get: () => ({ agent: (over.agent ?? 'workbuddy') as never }), accountOf: () => 'acct-2', outputDirectory: async () => directory },
    accounts: { drawAuth },
    models: async () => [{ id: 'kling-video-v3', name: 'K', fromImage: true, resolutions: ['720P'], ratios: ['16:9'], seconds: [5], audio: 'switchable' as const, maxPrompt: 100 }],
    startVideo: start as never,
    videoStatus: status as never,
    download
  })
  return { filming, directory, start, drawAuth, status, download }
}

describe('filming in a WorkBuddy conversation', () => {
  it('starts a video with the conversation’s own account and gives the task to follow', async () => {
    const { filming, start, drawAuth } = make()
    const started = await filming.start({ conversationId: 'c1', model: 'kling-video-v3', prompt: '海边' })
    expect(drawAuth).toHaveBeenCalledWith('workbuddy', 'acct-2')
    expect(start).toHaveBeenCalledWith(auth, { model: 'kling-video-v3', prompt: '海边' })
    expect(started).toEqual({ task: 'kling-video-v3 task-1', model: 'kling-video-v3' })
  })

  it('says a task is still going without downloading anything', async () => {
    const { filming, download, directory } = make({ status: async () => ({ state: 'running' }) })
    expect(await filming.follow({ conversationId: 'c1', task: 'kling-video-v3 task-1' })).toEqual({ state: 'running' })
    expect(download).not.toHaveBeenCalled()
    expect(readdirSync(directory)).toEqual([])
  })

  it('downloads a finished video into the conversation’s own folder, named for its task, and says what it cost', async () => {
    const { filming, directory, download } = make()
    const done = await filming.follow({ conversationId: 'c1', task: 'kling-video-v3 task-1' })
    expect(download).toHaveBeenCalledWith('https://cdn.example/v.mp4', expect.stringMatching(/\.part$/))
    expect(done).toMatchObject({ state: 'done', credits: 60 })
    const file = (done as { state: 'done'; path: string }).path
    expect(path.dirname(file)).toBe(directory)
    expect(path.basename(file)).toMatch(/^workbuddy-video-[a-z0-9-]+\.mp4$/)
    expect(readFileSync(file).byteLength).toBe(12)
    // Owner-only where the system has such modes (not Windows).
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o077).toBe(0)
    // Asked again, it is the same file: nothing is downloaded twice.
    const again = await filming.follow({ conversationId: 'c1', task: 'kling-video-v3 task-1' })
    expect((again as { path: string }).path).toBe(file)
    expect(download).toHaveBeenCalledTimes(1)
  })

  it('keeps a task name from reaching outside the folder, and nothing of a failed download', async () => {
    const { filming, directory } = make()
    await expect(filming.follow({ conversationId: 'c1', task: 'kling-video-v3 ../../etc/passwd' })).rejects.toThrow(/任务/)
    expect(readdirSync(directory)).toEqual([])
    const broken = make({ bytes: async () => { throw new Error('图片下载失败（500）') } })
    await expect(broken.filming.follow({ conversationId: 'c1', task: 'kling-video-v3 task-1' })).rejects.toThrow(/500/)
    expect(readdirSync(broken.directory)).toEqual([])
  })

  it('leaves no half-written file when the folder cannot be written, and no file another can read (where the system has modes)', async () => {
    const { filming, directory } = make({ directory: path.join(folder(), 'missing', 'deeper') })
    await expect(filming.follow({ conversationId: 'c1', task: 'kling-video-v3 task-1' })).rejects.toThrow()
    expect(existsSync(directory)).toBe(false)
    const ok = make()
    const done = (await ok.filming.follow({ conversationId: 'c1', task: 'kling-video-v3 task-2' })) as { path: string }
    expect(readdirSync(ok.directory)).toEqual([path.basename(done.path)])
    if (process.platform !== 'win32') expect(statSync(done.path).mode & 0o777).toBe(0o600)
  })

  it('removes its partial file when the video cannot be put in place', async () => {
    const { filming, directory } = make()
    // The final name is a folder: the rename onto it fails after the bytes were written.
    mkdirSync(path.join(directory, 'workbuddy-video-task-3.mp4'))
    await expect(filming.follow({ conversationId: 'c1', task: 'kling-video-v3 task-3' })).rejects.toThrow()
    expect(readdirSync(directory)).toEqual(['workbuddy-video-task-3.mp4'])
  })

  it('refuses a conversation of another agent, and one with no browser sign-in, before asking WorkBuddy', async () => {
    const other = make({ agent: 'claude' })
    await expect(other.filming.start({ conversationId: 'c1', model: 'm', prompt: 'x' })).rejects.toMatchObject({ reason: 'workbuddy-images-unsupported' })
    await expect(other.filming.follow({ conversationId: 'c1', task: 'm t' })).rejects.toMatchObject({ reason: 'workbuddy-images-unsupported' })
    expect(other.drawAuth).not.toHaveBeenCalled()
    const signedOut = make({ auth: null })
    await expect(signedOut.filming.start({ conversationId: 'c1', model: 'm', prompt: 'x' })).rejects.toMatchObject({ reason: 'workbuddy-images-signin' })
    expect(signedOut.start).not.toHaveBeenCalled()
  })

  it('lists the video models of that account', async () => {
    const { filming } = make()
    expect((await filming.models('c1')).models.map((model) => model.id)).toEqual(['kling-video-v3'])
  })
})
