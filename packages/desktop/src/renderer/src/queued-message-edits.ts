import { RpcError, type ChatQueued, type RpcConnection } from '@antumi/protocol'
import { forgetQueuedEdit, queueEditsOf, rememberQueuedEdit } from './composer-drafts'
import { withoutAddedContext } from './added-context'
import { canEditInComposer, editInComposer } from './composer-insertions'
import { perform, useCore } from './core-store'
import { t } from './i18n'
import { messageEditOf } from './message-edits'

const recovering = new Map<string, Promise<boolean>>()

export function beginQueuedEdit(id: string, entry: ChatQueued): Promise<boolean> {
  if (messageEditOf(id) || !canEditInComposer(id, entry)) return Promise.resolve(false)
  if (!rememberQueuedEdit(id, entry)) {
    useCore.setState({ error: t('ChatDelivery.editStorageUnavailable') })
    return Promise.resolve(false)
  }
  return recoverQueuedEdit(id, entry.ref)
}

export function recoverQueuedEdits(id: string): void {
  for (const { ref } of queueEditsOf(id)) void recoverQueuedEdit(id, ref)
}

export function queueEditConnection(rpc: RpcConnection | null): RpcConnection | null {
  return rpc?.features.includes('chat-queue-edit-receipt') ? rpc : null
}

export function recoverQueuedEdit(id: string, ref: string): Promise<boolean> {
  const entry = queueEditsOf(id).find((pending) => pending.ref === ref)
  if (!entry || messageEditOf(id) || !queueEditConnection(useCore.getState().rpc)) return Promise.resolve(false)
  const key = `${id}:${ref}`
  const current = recovering.get(key)
  if (current) return current
  const recovery = perform(async (rpc) => {
    try {
      await rpc.call('conversations.cancelQueued', { id, ref, requireQueued: true })
    } catch (error) {
      if (error instanceof RpcError && error.reason === 'chat-nothing-queued') forgetQueuedEdit(id, ref)
      throw error
    }
    // What plugins added goes, as in an edit in place: sent again, it is asked afresh rather than
    // carried as if the person had attached it.
    return !messageEditOf(id) && editInComposer(id, { ...entry, ...withoutAddedContext(entry.text, entry.references) }, ref)
  }).then((restored) => Boolean(restored)).finally(() => recovering.delete(key))
  recovering.set(key, recovery)
  return recovery
}
