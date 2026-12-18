import { processOwner } from '@antumi/protocol'
import type { DaemonParams, DaemonResult } from '@antumi/protocol/node'
import { Rejection } from './rejection'

// Whether pid runs under an agent process the daemon started for the conversation and still runs.
// By the process tree, not the PROCESS_OWNER_ENV a process carries: every process an agent starts
// inherits it, one that left the tree (a background service) included. null: a daemon from before
// the question cannot tell.
export async function conversationOwnsProcess(processUnder: (params: DaemonParams<'processUnder'>) => Promise<DaemonResult<'processUnder'>>, conversationId: string, pid: number, stageId?: string): Promise<boolean | null> {
  try {
    if (stageId) {
      const stage = await processUnder({ pid, owner: processOwner({ kind: 'conversation', id: conversationId, stageId }) })
      if (stage.under) return true
    }
    return (await processUnder({ pid, owner: processOwner({ kind: 'conversation', id: conversationId }) })).under
  } catch (error) {
    if (error instanceof Rejection && error.reason === 'unknown-method') return null
    throw error
  }
}
