import { afterEach, expect, it } from 'vitest'
import { createRpcClient, type RpcConnection } from '@antumi/protocol'
import { useConfirmDialog } from './confirm-dialog'
import { useCore } from './core-store'
import { t } from './i18n'
import { editMessage, endMessageEdit, messageEditOf } from './message-edits'

const id = '8c17166a-1d32-4008-91d4-cbb3f4d09b90'
const stageId = '8c17166a-1d32-4008-91d4-cbb3f4d09b91'

afterEach(() => {
  useConfirmDialog.getState().asking?.answer(false)
  useCore.setState({ rpc: null, error: null })
})

// What the confirmation says when an edit forks instead, for what rewindCheck answered.
async function askedFor(check: Record<string, unknown>): Promise<string | undefined> {
  const client = createRpcClient((raw) => {
    const request = JSON.parse(raw)
    client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { inPlace: false, reason: 'why', files: false, preview: null, ...check } }))
  })
  const rpc: RpcConnection = { ...client, features: [], close() {}, closed: Promise.resolve() }
  useCore.setState({ rpc })
  const editing = editMessage(id, { kind: 'user', stageId, id: 'u:said', text: 'said', images: [], at: 1, revision: 1 })
  await new Promise<void>((resolve) => {
    const stop = useConfirmDialog.subscribe(({ asking }) => { if (asking) { stop(); resolve() } })
  })
  const message = useConfirmDialog.getState().asking?.message
  useConfirmDialog.getState().asking?.answer(false)
  await editing
  return message
}

it('says the fork starts at once on the chat as a handoff, where core says so', async () => {
  expect(await askedFor({ forkHandoff: true })).toBe(t('MessageEdit.forkHandoff', { reason: 'why' }))
})

it('asks as before where the fork goes on from the session, or core does not say', async () => {
  expect(await askedFor({ forkHandoff: false })).toBe(t('MessageEdit.forkInstead', { reason: 'why' }))
  expect(await askedFor({})).toBe(t('MessageEdit.forkInstead', { reason: 'why' }))
})

it('puts a message into the input without what a plugin added to it', async () => {
  const client = createRpcClient((raw) => {
    const request = JSON.parse(raw)
    client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { inPlace: true, reason: null, files: false, preview: null } }))
  })
  useCore.setState({ rpc: { ...client, features: [], close() {}, closed: Promise.resolve() } })
  const own = 'check TK-1'
  const added = `${own}\n\n（插件「A」补充的上下文：\nbody\n补充的上下文到此为止。）`
  const references = [{ start: own.length + 2, end: added.length, target: { kind: 'file' as const, path: '/p/a.txt', relative: null, pasted: { lines: 1, origin: { plugin: 'a.b', title: 'Issue', context: true as const } } } }]
  await editMessage(id, { kind: 'user', stageId, id: 'u:ctx', text: added, references, images: [], at: 1, revision: 1 })
  const draft = messageEditOf(id)?.draft.current
  expect(draft?.text).toBe(own)
  expect(draft?.mentions ?? []).toEqual([])
  endMessageEdit(id)
})
