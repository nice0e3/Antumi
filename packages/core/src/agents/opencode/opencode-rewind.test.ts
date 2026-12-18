import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { opencodeApi } from './opencode-cli'
import { opencodeRewind, placeMessage } from './opencode-rewind'

vi.mock('./opencode-cli', () => ({ opencodeApi: vi.fn() }))
const api = vi.mocked(opencodeApi)
const at = { providerSessionId: 'ses_1', cwd: '/work/repo' }
const repo = path.resolve(at.cwd)
const user = (id: string, text: string) => ({ id, time: { created: 0 }, type: 'user', text, files: [] })
const page = (data: unknown[], next: string | null = 'more') => ({ data, cursor: { previous: null, next } })
// As OpenCode 2.1.1 answered on a real session: patches left out.
const diff = (file: string, additions: number, deletions: number) => ({ file, patch: '', additions, deletions, status: 'modified' })

beforeEach(() => { api.mockReset() })

describe('placing a message in an OpenCode session', () => {
  const users = [user('msg_01', 'first'), user('msg_04', 'NOTE\n\nsecond'), user('msg_07', 'second'), user('msg_09', 'Expanded command template')]

  it('finds it between the replies around it by its words, after Antumi\'s note too', () => {
    expect(placeMessage(users, { text: 'first', after: null, reply: 'msg_02' })).toBe('msg_01')
    expect(placeMessage(users, { text: 'second', after: 'msg_02', reply: 'msg_05' })).toBe('msg_04')
    expect(placeMessage(users, { text: ' second\n', after: 'msg_05', reply: null })).toBe('msg_07')
  })

  it('takes the first with its words, where a retry sent it twice', () => {
    expect(placeMessage(users, { text: 'second', after: 'msg_02', reply: null })).toBe('msg_04')
  })

  it('takes the only one there for a command, which OpenCode keeps expanded', () => {
    expect(placeMessage(users, { text: '/review', after: 'msg_08', reply: 'msg_10' })).toBe('msg_09')
    expect(placeMessage(users, { text: '/review', after: 'msg_02', reply: null })).toBeNull()
  })

  it('needs its words to be unique where no reply came before it in this stage', () => {
    expect(placeMessage(users, { text: 'second', after: null, reply: null })).toBeNull()
    expect(placeMessage(users, { text: 'first', after: null, reply: null })).toBe('msg_01')
    expect(placeMessage(users, { text: '', after: null, reply: 'msg_02' })).toBe('msg_01')
    expect(placeMessage(users, { text: 'gone', after: null, reply: 'msg_02' })).toBeNull()
    expect(placeMessage(users, { text: 'gone', after: 'msg_08', reply: 'msg_10' })).toBeNull()
    expect(placeMessage(users, { text: '/review', after: 'msg_09', reply: null })).toBeNull()
  })
})

describe('OpenCode taking its session back', () => {
  it('lists its user messages page by page, with the query in the path', async () => {
    api.mockResolvedValueOnce(page(Array.from({ length: 200 }, (_, n) => user(`msg_${String(n).padStart(3, '0')}`, `m${n}`))))
      .mockResolvedValueOnce(page([user('msg_300', 'last')], 'again'))
    expect(await opencodeRewind.find(at, { text: 'last', after: 'msg_199', reply: null })).toBe('msg_300')
    expect(api.mock.calls).toEqual([
      ['GET', '/api/session/ses_1/message?type=user&order=asc&limit=200', '/work/repo'],
      ['GET', '/api/session/ses_1/message?type=user&cursor=more&limit=200', '/work/repo']
    ])
  })

  it('uses the isolated database and service paths when editing an isolated session', async () => {
    const historyHome = path.resolve('opencode-history')
    api.mockResolvedValueOnce(page([user('msg_01', 'first')]))
    await expect(opencodeRewind.find({ ...at, historyHome }, { text: 'first', after: null, reply: null })).resolves.toBe('msg_01')
    expect(api).toHaveBeenCalledWith('GET', '/api/session/ses_1/message?type=user&order=asc&limit=200', at.cwd, undefined, {
      OPENCODE_DB: path.join(historyHome, 'opencode.db'),
      XDG_DATA_HOME: path.join(historyHome, 'data'),
      XDG_STATE_HOME: path.join(historyHome, 'state')
    })
  })

  it('says why where it cannot place the message, or read the session', async () => {
    api.mockResolvedValueOnce(page([user('msg_01', 'first')]))
    await expect(opencodeRewind.find(at, { text: 'other', after: 'msg_01', reply: null })).rejects.toMatchObject({ reason: 'rewind-unsupported', message: '没能在 OpenCode 的会话里对上这条消息' })
    await expect(opencodeRewind.find(at, 'um-1')).rejects.toMatchObject({ reason: 'rewind-unsupported', message: '这条消息发出时没有记下它在会话里的位置' })
    api.mockRejectedValueOnce(new Error('Session not found'))
    await expect(opencodeRewind.find(at, { text: 'first', after: null, reply: null })).rejects.toMatchObject({ reason: 'rewind-unsupported', message: '没能读取 OpenCode 的会话：Session not found' })
  })

  it('previews putting the files back from its diff through the latest turn, changing nothing', async () => {
    api.mockResolvedValueOnce(page([user('msg_01', 'first'), user('msg_04', 'second')]))
      .mockResolvedValueOnce({ data: [diff('a.txt', 3, 1), diff('src/b.ts', 2, 0)] })
    expect(await opencodeRewind.preview(at, 'msg_01')).toEqual({ canRewind: true, files: [path.join(repo, 'a.txt'), path.join(repo, 'src', 'b.ts')], insertions: 1, deletions: 5, error: null })
    expect(api.mock.calls[1]).toEqual(['GET', '/api/session/ses_1/diff?from=msg_01&to=msg_04', '/work/repo'])
    api.mockResolvedValueOnce(page([user('msg_01', 'first')])).mockResolvedValueOnce({ data: [] })
    expect(await opencodeRewind.preview(at, 'msg_01')).toMatchObject({ canRewind: true, files: [] })
    expect(api.mock.calls[3]).toEqual(['GET', '/api/session/ses_1/diff?from=msg_01', '/work/repo'])
    expect(api.mock.calls.every(([method]) => method === 'GET')).toBe(true)
  })

  it('stages the revert, files too where asked, then commits it', async () => {
    api.mockResolvedValueOnce({ data: { messageID: 'msg_04', snapshot: 'abc', files: [diff('a.txt', 1, 3)] } }).mockResolvedValueOnce(null)
    expect(await opencodeRewind.rewind(at, 'msg_04', true)).toEqual({ canRewind: true, files: [path.join(repo, 'a.txt')], insertions: 1, deletions: 3, error: null })
    expect(api.mock.calls).toEqual([
      ['POST', '/api/session/ses_1/revert/stage', '/work/repo', { messageID: 'msg_04', files: true }],
      ['POST', '/api/session/ses_1/revert/commit', '/work/repo']
    ])
    api.mockReset()
    api.mockResolvedValueOnce({ data: { messageID: 'msg_04', files: [] } }).mockResolvedValueOnce(null)
    expect(await opencodeRewind.rewind(at, 'msg_04', false)).toMatchObject({ files: [] })
    expect(api.mock.calls[0]).toEqual(['POST', '/api/session/ses_1/revert/stage', '/work/repo', { messageID: 'msg_04', files: false }])
  })

  it('puts a staged revert back when the commit fails', async () => {
    api.mockResolvedValueOnce({ data: { messageID: 'msg_04', files: [] } }).mockRejectedValueOnce(new Error('busy')).mockResolvedValueOnce(null)
    await expect(opencodeRewind.rewind(at, 'msg_04', true)).rejects.toThrow('busy')
    expect(api.mock.calls.at(-1)).toEqual(['DELETE', '/api/session/ses_1/revert', '/work/repo'])
  })
})
