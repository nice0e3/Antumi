import { afterEach, expect, it, vi } from 'vitest'
import { createRpcClient, MAX_CHAT_IMAGES, type RpcConnection } from '@antumi/protocol'
import { composerDraft, queueEditsOf, saveComposerDraft } from './composer-drafts'
import { editInComposer, takeComposerInsertions } from './composer-insertions'
import { useCore } from './core-store'
import { beginQueuedEdit, recoverQueuedEdit } from './queued-message-edits'
import { editMessage, endMessageEdit } from './message-edits'

const id = 'chat-with-draft'
const image = (n: number) => ({ id: n.toString(16).padStart(64, '0') + '.png', width: 2, height: 2 })

afterEach(() => {
  takeComposerInsertions(id)
  useCore.setState({ rpc: null, error: null })
  vi.unstubAllGlobals()
})

it('keeps a full draft and refuses to consume an edit carrying another image and reference', () => {
  vi.stubGlobal('localStorage', { setItem: vi.fn() })
  const draft = { text: 'existing draft', images: Array.from({ length: MAX_CHAT_IMAGES }, (_, i) => image(i)), mentions: [] }
  saveComposerDraft(id, draft)
  const incoming = { text: 'a.ts', images: [image(MAX_CHAT_IMAGES)], references: [{ start: 0, end: 4, target: { kind: 'file' as const, path: '/work/a.ts', relative: 'a.ts' } }] }
  expect(editInComposer(id, incoming)).toBe(false)
  expect(composerDraft(id)).toMatchObject(draft)
  expect(takeComposerInsertions(id)).toEqual([])
})

it('keeps the withdrawal pending when in-place editing begins before its reply', async () => {
  vi.stubGlobal('localStorage', { setItem: vi.fn() })
  const id = '8c17166a-1d32-4008-91d4-cbb3f4d09b87'
  const stageId = '8c17166a-1d32-4008-91d4-cbb3f4d09b88'
  const entry = { ref: 'queued-pending', text: 'queued message', images: [image(16)], held: false }
  const pending = Promise.withResolvers<() => void>()
  let withdrawals = 0
  const client = createRpcClient((raw) => {
    const request = JSON.parse(raw)
    const reply = (result: unknown) => client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }))
    if (request.method === 'conversations.rewindCheck') reply({ inPlace: true, reason: null, files: false, preview: null })
    else if (++withdrawals === 1) pending.resolve(() => reply({ ok: true }))
    else reply({ ok: true })
  })
  const rpc: RpcConnection = { ...client, features: ['chat-queue-edit-receipt'], close() {}, closed: Promise.resolve() }
  useCore.setState({ rpc })
  const recovery = beginQueuedEdit(id, entry)
  await editMessage(id, { kind: 'user', stageId, id: 'previous', text: 'history', images: [], at: 1, revision: 1 })
  const reply = await pending.promise
  reply()
  try {
    expect(await recovery).toBe(false)
    expect(queueEditsOf(id)).toEqual([entry])
    expect(takeComposerInsertions(id)).toEqual([])
  } finally {
    endMessageEdit(id)
  }
  expect(await recoverQueuedEdit(id, entry.ref)).toBe(true)
  expect(await recoverQueuedEdit(id, entry.ref)).toBe(false)
  expect(composerDraft(id)).toMatchObject({ text: entry.text, images: entry.images })
  expect(takeComposerInsertions(id)).toHaveLength(1)
  expect(withdrawals).toBe(2)
})

it.each([false, true])('recovers an edit after the reply is lost, dispatched=%s', async (dispatched) => {
  const saved = new Map<string, string>()
  vi.stubGlobal('localStorage', { setItem: (key: string, value: string) => saved.set(key, value) })
  const id = '8c17166a-1d32-4008-91d4-cbb3f4d09b86'
  const ref = dispatched ? 'dispatched' : 'withdrawn'
  const entry = { ref, text: 'a.ts', images: [image(16)], held: false, references: [{ start: 0, end: 4, target: { kind: 'file' as const, path: '/work/a.ts', relative: 'a.ts' } }] }
  saveComposerDraft(id, { text: 'old draft', images: [image(2)], mentions: [] })
  let calls = 0
  const client = createRpcClient((raw) => {
    const frame = JSON.parse(raw)
    calls++
    expect(frame).toMatchObject({ method: 'conversations.cancelQueued', params: { id, ref, requireQueued: true } })
    expect(JSON.parse(saved.get('antumi.composer-drafts') ?? '{}')[`conversation:${id}`].queueEdits).toEqual([entry])
    if (calls === 1) client.failAll(new Error('connection closed'))
    else if (dispatched) client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, error: { code: -32000, message: 'dispatched', data: { reason: 'chat-nothing-queued' } } }))
    else client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { ok: true } }))
  })
  const rpc: RpcConnection = { ...client, features: ['chat-queue-edit-receipt'], close() {}, closed: Promise.resolve() }
  useCore.setState({ rpc })
  expect(await beginQueuedEdit(id, entry)).toBe(false)
  expect(queueEditsOf(id)).toEqual([entry])
  expect(await recoverQueuedEdit(id, ref)).toBe(!dispatched)
  expect(await recoverQueuedEdit(id, ref)).toBe(false)
  expect(queueEditsOf(id)).toEqual([])
  expect(calls).toBe(2)
  if (dispatched) expect(composerDraft(id)).toMatchObject({ text: 'old draft', images: [image(2)], mentions: [] })
  else expect(composerDraft(id)).toMatchObject({ text: 'old draft\n\na.ts', images: [image(2), image(16)], mentions: [{ start: 11, end: 15, target: entry.references[0]?.target }] })
  expect(takeComposerInsertions(id)).toHaveLength(dispatched ? 0 : 1)
})

it('puts a queued message back without what plugins added to it', async () => {
  vi.stubGlobal('localStorage', { setItem: vi.fn() })
  const id = '8c17166a-1d32-4008-91d4-cbb3f4d09b85'
  const own = 'look at TK-1'
  const text = `${own}\n\n（插件「A」补充的上下文：\nbody\n补充的上下文到此为止。）`
  const added = { start: own.length + 2, end: text.length, target: { kind: 'file' as const, path: '/p/1.txt', relative: null, pasted: { lines: 3, origin: { plugin: 'a.b', title: 'TK-1', context: true as const } } } }
  const entry = { ref: 'queued-context', text, images: [], held: false, references: [added] }
  const client = createRpcClient((raw) => {
    const frame = JSON.parse(raw)
    client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { ok: true } }))
  })
  useCore.setState({ rpc: { ...client, features: ['chat-queue-edit-receipt'], close() {}, closed: Promise.resolve() } })
  expect(await beginQueuedEdit(id, entry)).toBe(true)
  expect(composerDraft(id)).toMatchObject({ text: own, mentions: [] })
})
