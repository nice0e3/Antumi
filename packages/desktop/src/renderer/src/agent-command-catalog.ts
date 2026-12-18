import { useEffect, useState } from 'react'
import type { ChatCommand, RpcConnection, RpcParams } from '@antumi/protocol'
import { useCore } from './core-store'

type CommandQuery = RpcParams<'conversations.chatCommands'>
const pending = new WeakMap<RpcConnection, Map<string, Promise<ChatCommand[] | null>>>()

// Share only in-flight reads: reopening / can discover skills installed since the last read.
export function loadAgentCommands(rpc: RpcConnection, params: CommandQuery, environment = ''): Promise<ChatCommand[] | null> {
  let reads = pending.get(rpc)
  if (!reads) { reads = new Map(); pending.set(rpc, reads) }
  const key = JSON.stringify([params, environment])
  const known = reads.get(key)
  if (known) return known
  const request = rpc.call('conversations.chatCommands', params).finally(() => reads.delete(key))
  reads.set(key, request)
  return request
}

// commands: null until a read comes back, or when core reads none for this agent.
export function useAgentCommands(params: CommandQuery | null, enabled: boolean, environment = ''): { commands: readonly ChatCommand[] | null; loading: boolean } {
  const rpc = useCore((state) => state.rpc)
  const key = JSON.stringify([params, environment])
  const [offered, setOffered] = useState<{ key: string; commands: ChatCommand[] | null } | null>(null)
  useEffect(() => {
    if (!enabled || !params || !rpc?.features.includes('chat-command-discovery')) return
    let current = true
    void loadAgentCommands(rpc, params, environment).then(
      (commands) => { if (current) setOffered({ key, commands }) },
      () => { if (current) setOffered({ key, commands: null }) }
    )
    return () => { current = false }
    // The serialized query includes every choice; edits to the slash query do not restart a read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rpc, key, enabled])
  return {
    commands: offered?.key === key ? offered.commands : null,
    loading: Boolean(enabled && params && rpc?.features.includes('chat-command-discovery') && offered?.key !== key)
  }
}
