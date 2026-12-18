import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ AppState: {}, Platform: { OS: 'android' }, Appearance: { setColorScheme: vi.fn() } }))
vi.mock('expo-application', () => ({}))
vi.mock('expo-device', () => ({}))
vi.mock('expo-crypto', () => ({ randomUUID: () => crypto.randomUUID() }))
vi.mock('./android-connection', () => ({}))
vi.mock('./storage', () => ({
  saveSettings: vi.fn(),
  readDrafts: vi.fn(async () => ({})),
  writeDrafts: vi.fn(async () => {}),
  dropDrafts: vi.fn()
}))
vi.mock('./ssh', () => ({ sshError: () => null, openSshTunnel: vi.fn(), closeSshTunnel: vi.fn(async () => {}) }))
vi.mock('./push', () => ({ forgetPush: vi.fn(), onPushChanged: () => () => {}, stopPush: vi.fn(), syncPush: vi.fn() }))

import { writeDrafts } from './storage'
import { EMPTY_DRAFT, setDraft, submitDraft, restoreDelivery, useSession, rememberProvider } from './session'

beforeEach(() => {
  vi.clearAllMocks()
  useSession.setState({ current: null, status: 'idle', drafts: {}, deliveries: {}, chats: {}, conversations: {} })
})

describe('submitting a phone draft', () => {
  it('immediately clears the input, preserves images and does not clear newly typed text on failure', async () => {
    setDraft('chat', () => ({ text: 'hello', images: [{ id: 'image', width: 10, height: 20 }] }))
    submitDraft('chat')
    expect(useSession.getState().drafts.chat).toBeUndefined()
    expect(useSession.getState().deliveries.chat).toMatchObject([{ text: 'hello', phase: 'sending', images: [{ id: 'image' }] }])
    setDraft('chat', () => ({ text: 'next message', images: [] }))
    await vi.waitFor(() => expect(useSession.getState().deliveries.chat?.[0]?.phase).toBe('failed'))
    expect(useSession.getState().drafts.chat?.text).toBe('next message')
  })

  it('restores a failed message without overwriting the current draft or duplicating attachments', async () => {
    const image = { id: 'image', width: 10, height: 20 }
    setDraft('chat', () => ({ text: 'hello', images: [image] }))
    submitDraft('chat')
    await vi.waitFor(() => expect(useSession.getState().deliveries.chat?.[0]?.phase).toBe('failed'))
    setDraft('chat', () => ({ text: 'new text', images: [image] }))
    restoreDelivery('chat', useSession.getState().deliveries.chat![0]!.ref)
    expect(useSession.getState().drafts.chat).toEqual({ text: 'new text\nhello', images: [image] })
    expect(useSession.getState().deliveries.chat).toEqual([])
  })

  it('ignores repeated submits after the draft was cleared', () => {
    setDraft('chat', () => ({ text: 'hello', images: [] }))
    submitDraft('chat')
    submitDraft('chat')
    expect(useSession.getState().deliveries.chat).toHaveLength(1)
  })
})

describe('phone provider preferences', () => {
  it('keeps defaults separate per computer and retains explicit native configuration', async () => {
    useSession.setState({ current: 'computer-a' })
    await rememberProvider('claude', 'gateway-a')
    useSession.setState({ current: 'computer-b' })
    await rememberProvider('claude', null)
    expect(useSession.getState().settings.defaultProviders).toEqual({
      'computer-a': { claude: 'gateway-a' }, 'computer-b': { claude: null }
    })
  })
})

describe('persisting phone drafts per computer', () => {
  it('saves typed drafts automatically, flushes clear/submit immediately, and persists restored failed drafts', async () => {
    vi.useFakeTimers()
    try {
      useSession.setState({ current: 'computer-a', status: 'online' })
      setDraft('chat-1', () => ({
        text: 'half written',
        images: [],
        references: [{ start: 0, end: 4, target: { kind: 'file', path: '/w/a.ts', relative: 'a.ts' } }]
      }))
      // Text edits debounce briefly before hitting disk.
      expect(writeDrafts).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(400)
      expect(writeDrafts).toHaveBeenLastCalledWith('computer-a', expect.objectContaining({
        'chat-1': expect.objectContaining({ text: 'half written' })
      }))

      // Adding an uploaded image persists immediately.
      setDraft('chat-1', (draft) => ({ ...draft, images: [{ id: 'img-1', width: 20, height: 20 }] }))
      await vi.advanceTimersByTimeAsync(0)
      expect(writeDrafts).toHaveBeenLastCalledWith('computer-a', expect.objectContaining({
        'chat-1': expect.objectContaining({ images: [{ id: 'img-1', width: 20, height: 20 }] })
      }))

      // Clearing the draft persists the removal immediately.
      setDraft('chat-1', () => EMPTY_DRAFT)
      await vi.advanceTimersByTimeAsync(0)
      expect(writeDrafts).toHaveBeenLastCalledWith('computer-a', {})

      // Restoring a failed delivery persists the restored draft back under the active computer.
      setDraft('chat-2', () => ({ text: 'retry me', images: [{ id: 'img-2', width: 10, height: 10 }] }))
      submitDraft('chat-2')
      await vi.advanceTimersByTimeAsync(0)
      expect(writeDrafts).toHaveBeenLastCalledWith('computer-a', {})
      const ref = useSession.getState().deliveries['chat-2']![0]!.ref
      useSession.setState((state) => ({
        deliveries: {
          ...state.deliveries,
          'chat-2': state.deliveries['chat-2']!.map((each) => each.ref === ref ? { ...each, phase: 'failed' } : each)
        }
      }))
      restoreDelivery('chat-2', ref)
      await vi.advanceTimersByTimeAsync(0)
      expect(writeDrafts).toHaveBeenLastCalledWith('computer-a', expect.objectContaining({
        'chat-2': expect.objectContaining({ text: 'retry me', images: [{ id: 'img-2', width: 10, height: 10 }] })
      }))
    } finally {
      vi.useRealTimers()
    }
  })
})
