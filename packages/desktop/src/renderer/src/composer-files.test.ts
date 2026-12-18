import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createRpcClient, type RpcConnection } from '@antumi/protocol'
import { CLIPBOARD_TYPE, placeTargets, type MentionedText } from './chat-mentions'
import { pathForFile } from './desktop-bridge'
import { holdPaste, keepHeldPastes, lostPastes, pastedLines, useComposerFiles } from './composer-files'
import { useCore } from './core-store'

vi.mock('./desktop-bridge', async (load) => ({
  ...await load<typeof import('./desktop-bridge')>(),
  canPathFiles: () => true,
  pathForFile: vi.fn((file: File) => '/repo/' + file.name),
  putDropped: () => null
}))

const CONVERSATION = '0b5c3a1e-7f2d-4c8e-9a61-2d4f8e7c1b30'

// A core that answers an upload, keeping its text at a path named for the conversation, or fails it.
function connect(commit: 'keep' | 'fail') {
  const methods: string[] = []
  const client = createRpcClient((frame) => {
    const { id, method, params } = JSON.parse(frame)
    methods.push(method)
    const reply = method === 'attachments.begin' ? { result: { uploadId: 'u1' } }
      : method === 'attachments.append' ? { result: { ok: true } }
        : commit === 'keep' ? { result: { path: `/core/pasted/${params.conversationId}/pasted-1.txt` } }
          : { error: { code: -32000, message: 'disk full' } }
    queueMicrotask(() => client.receive(JSON.stringify({ jsonrpc: '2.0', id, ...reply })))
  })
  const rpc: RpcConnection = { ...client, features: ['pasted-text'], close() {}, closed: new Promise(() => {}) }
  useCore.setState({ rpc, connection: 'connected' })
  return methods
}

beforeEach(() => useCore.setState(useCore.getInitialState(), true))

describe('pastedLines', () => {
  it('counts lines however they end, a last line break adding none', () => {
    expect(pastedLines('one')).toBe(1)
    expect(pastedLines('one\ntwo\n')).toBe(2)
    expect(pastedLines('one\r\ntwo\r\nthree')).toBe(3)
    expect(pastedLines('one\n\n')).toBe(2)
  })
})

describe("a draft's long paste", () => {
  const long = 'line\n'.repeat(1000)

  it('is held until the conversation is made, then kept for it where its mention was', async () => {
    const methods = connect('keep')
    const draft = placeTargets({ text: '看看 再说', mentions: [] }, 3, 3, [holdPaste(long)]).value
    expect(lostPastes(draft)).toBe(false)
    const kept = await keepHeldPastes(CONVERSATION, draft)
    expect(methods).toEqual(['attachments.begin', 'attachments.append', 'attachments.commitText'])
    expect(kept.text).toBe(draft.text)
    expect(kept.mentions).toEqual([{ ...draft.mentions[0], target: { kind: 'file', path: `/core/pasted/${CONVERSATION}/pasted-1.txt`, relative: null, pasted: { lines: 1000 } } }])
  })

  it('goes in as the text it was when core cannot keep it', async () => {
    connect('fail')
    const draft = placeTargets({ text: '看看', mentions: [] }, 2, 2, [holdPaste(long)]).value
    const kept = await keepHeldPastes(CONVERSATION, draft)
    expect(kept).toEqual({ text: `看看 ${long} `, mentions: [] })
    expect(useCore.getState().error).not.toBeNull()
  })

  it('is caught as lost once the app reopened without it', () => {
    const lost = { text: 'x', mentions: [{ start: 0, end: 1, target: { kind: 'file' as const, path: 'antumi-held-paste:gone', relative: null, pasted: { lines: 3 } } }] }
    expect(lostPastes(lost)).toBe(true)
  })
})

describe('files pasted into the composer', () => {
  function composer(options: Partial<Parameters<typeof useComposerFiles>[0]> = {}) {
    let value: MentionedText = { text: '看看', mentions: [] }
    const addImages = vi.fn()
    let handlers: ReturnType<typeof useComposerFiles> | undefined
    function Harness() {
      handlers = useComposerFiles({
        conversationId: null, cwd: '/repo', input: { current: null },
        setValue: (change) => { value = change(value) },
        addImages, images: true, mentions: true, pastes: true, readOnly: false, ...options
      })
      return null
    }
    renderToStaticMarkup(createElement(Harness))
    if (!handlers) throw new Error('composer not rendered')
    return { handlers, addImages, value: () => value }
  }

  function paste(files: File[], text = '', types: string[] = []) {
    const clipboardData: DataTransfer = {
      files: Object.assign(files, { item: (index: number) => files[index] ?? null }),
      items: Object.assign([], { add: () => null, clear() {}, remove() {} }),
      types, dropEffect: 'none', effectAllowed: 'all',
      getData: (type) => type === 'text/plain' ? text : '',
      setData() {}, clearData() {}, setDragImage() {}
    }
    return Object.assign(new Event('paste', { cancelable: true }), { clipboardData })
  }

  it('inserts copied files as references even when long-paste support is off', () => {
    const input = composer({ pastes: false })
    const event = paste([new File(['one'], 'one.txt'), new File(['two'], 'two.txt')], 'do not insert clipboard fallback text')
    input.handlers.onPasteCapture(event)
    expect(event.defaultPrevented).toBe(true)
    expect(input.value().text).toBe('看看 one.txt two.txt ')
    expect(input.value().mentions.map(({ target }) => target)).toEqual([
      { kind: 'file', path: '/repo/one.txt', relative: 'one.txt' },
      { kind: 'file', path: '/repo/two.txt', relative: 'two.txt' }
    ])
    expect(input.addImages).not.toHaveBeenCalled()
  })

  it('keeps images in the image strip and other files in the editor in one paste', () => {
    const input = composer()
    const image = new File(['image'], 'image.png', { type: 'image/png' })
    const event = paste([image, new File(['notes'], 'notes.md')])
    input.handlers.onPasteCapture(event)
    expect(event.defaultPrevented).toBe(true)
    expect(input.addImages).toHaveBeenCalledExactlyOnceWith([image])
    expect(input.value().mentions).toHaveLength(1)
    expect(input.value().mentions[0]?.target).toMatchObject({ path: '/repo/notes.md' })
  })

  it('references pasted images where the agent takes files but no images', () => {
    const input = composer({ images: false })
    input.handlers.onPasteCapture(paste([new File(['image'], 'photo.png', { type: 'image/png' })]))
    expect(input.addImages).not.toHaveBeenCalled()
    expect(input.value().mentions[0]?.target).toMatchObject({ path: '/repo/photo.png' })
  })

  it('leaves ordinary text and Antumi reference copies to the editor', () => {
    for (const event of [paste([], 'hello'), paste([new File(['one'], 'one.txt')], 'one.txt', [CLIPBOARD_TYPE])]) {
      const input = composer()
      input.handlers.onPasteCapture(event)
      expect(event.defaultPrevented).toBe(false)
      expect(input.value()).toEqual({ text: '看看', mentions: [] })
    }
  })

  it('does not take files in a read-only input or without a usable file path', () => {
    const input = composer({ readOnly: true })
    const event = paste([new File(['one'], 'one.txt')])
    input.handlers.onPasteCapture(event)
    expect(event.defaultPrevented).toBe(false)
    expect(input.value().mentions).toEqual([])
    vi.mocked(pathForFile).mockReturnValueOnce(null)
    const browser = composer()
    const browserPaste = paste([new File(['one'], 'one.txt')])
    browser.handlers.onPasteCapture(browserPaste)
    expect(browserPaste.defaultPrevented).toBe(false)
    expect(browser.value().mentions).toEqual([])
  })
})
