import { AGENT_READS } from './agents'
import { PET_PNG_READ } from './pet'
import { CLIENT_READS } from './pull-request'
import {
  PROTOCOL_VERSION,
  RpcFrame,
  UnknownAgentCliChange,
  isRpcNotificationName,
  rpcNotificationSchemas,
  rpcSchemas,
  type RpcMethod,
  type RpcNotificationName,
  type RpcNotificationParams,
  type RpcParams,
  type RpcResult
} from './rpc'

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly reason: string | null,
    // What the refusal says beyond its reason (error.data.payload), unread until a caller parses it.
    readonly payload?: unknown
  ) {
    super(message)
    this.name = 'RpcError'
  }
}

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }
type Listener = (params: unknown) => void

export type RpcClient = {
  call<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>>
  on<N extends RpcNotificationName>(
    name: N,
    listener: (params: RpcNotificationParams<N>) => void
  ): () => void
  receive(frame: string): void
  failAll(error: Error): void
}

// Transport-agnostic so browser, Electron renderer and Node CLI share one client.
export function createRpcClient(send: (frame: string) => void): RpcClient {
  let nextId = 1
  const pending = new Map<number, Pending>()
  const listeners = new Map<RpcNotificationName, Set<Listener>>()

  return {
    async call(method, params) {
      const id = nextId++
      const raw = await new Promise<unknown>((resolve, reject) => {
        pending.set(id, { resolve, reject })
        send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
      })
      // Validating results keeps a newer/older core from silently corrupting UI state.
      return rpcSchemas[method].result.parse(raw)
    },
    on(name, listener) {
      const schema = rpcNotificationSchemas[name]
      const wrapped: Listener = (params) => listener(schema.parse(params))
      const set = listeners.get(name) ?? new Set()
      set.add(wrapped)
      listeners.set(name, set)
      return () => set.delete(wrapped)
    },
    receive(text) {
      let json: unknown
      try {
        json = JSON.parse(text)
      } catch {
        return
      }
      const frame = RpcFrame.safeParse(json)
      if (!frame.success) {
        return
      }
      const msg = frame.data
      if ('result' in msg) {
        pending.get(msg.id)?.resolve(msg.result)
        pending.delete(msg.id)
      } else if ('error' in msg) {
        if (msg.id === null) {
          return
        }
        const { message, code, data } = msg.error
        pending.get(msg.id)?.reject(new RpcError(message, code, data?.reason ?? null, data?.payload))
        pending.delete(msg.id)
      } else if (!('id' in msg) && isRpcNotificationName(msg.method)) {
        // Unknown notifications are dropped so an older client survives a newer core.
        if (msg.method === 'system.agentCliChanged' && UnknownAgentCliChange.safeParse(msg.params).success) return
        listeners.get(msg.method)?.forEach((listener) => listener(msg.params))
      }
    },
    failAll(error) {
      pending.forEach((p) => p.reject(error))
      pending.clear()
    }
  }
}

export type RpcConnection = RpcClient & {
  close(): void
  closed: Promise<void>
  // What the core said it supports beyond the protocol version (see CORE_FEATURES).
  features: readonly string[]
  // Core's home folder, where core said (see system.hello).
  home?: { path: string; windows: boolean }
  // Where worktrees go unless the user picked a folder (see system.hello).
  worktreesDefault?: string
  // The largest frame the core accepts on one message (see system.hello); older cores leave it out.
  maxFrameBytes?: number
}

const CONNECT_TIMEOUT_MS = 15_000

// client: what the connection is to be held to from its first call on (see system.hello). reads:
// what this client reads on top of CLIENT_READS, for one that shows what only it can (a notification).
export function connectRpc(url: string, client?: RpcParams<'system.hello'>['client'], reads: readonly string[] = []): Promise<RpcConnection> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    const rpc = createRpcClient((frame) => socket.send(frame))
    let markClosed: () => void = () => {}
    const closed = new Promise<void>((r) => (markClosed = r))
    let opened = false
    let ended = false
    const deadline = setTimeout(() => {
      const error = new Error(opened ? 'system.hello timed out' : 'Antumi core connection timed out')
      ended = true
      reject(error)
      rpc.failAll(error)
      socket.close()
    }, CONNECT_TIMEOUT_MS)
    // A closed WebSocket drops what is sent and failAll has run, so a later call would wait for
    // ever: a client starting up against a core that leaves (an update replacing it) stuck there.
    const call: RpcClient['call'] = (method, params) => ended ? Promise.reject(new Error('connection closed')) : rpc.call(method, params)

    socket.onmessage = (event) => rpc.receive(String(event.data))
    socket.onclose = () => {
      clearTimeout(deadline)
      ended = true
      rpc.failAll(new Error('connection closed'))
      markClosed()
      if (!opened) {
        reject(new Error(`cannot connect to Antumi core`))
      }
    }
    socket.onopen = async () => {
      if (ended) return
      opened = true
      try {
        const hello = await rpc.call('system.hello', { protocolVersion: PROTOCOL_VERSION, reads: [...CLIENT_READS, PET_PNG_READ, ...AGENT_READS, ...reads], ...(client ? { client } : {}) })
        if (hello.protocolVersion !== PROTOCOL_VERSION) {
          throw new Error(
            `protocol mismatch: client ${PROTOCOL_VERSION}, core ${hello.protocolVersion}`
          )
        }
        resolve({ ...rpc, call, close: () => socket.close(), closed, features: hello.features ?? [], ...(hello.home ? { home: hello.home } : {}), ...(hello.worktreesDefault ? { worktreesDefault: hello.worktreesDefault } : {}), ...(hello.maxFrameBytes ? { maxFrameBytes: hello.maxFrameBytes } : {}) })
      } catch (error) {
        if (!ended) socket.close()
        reject(error instanceof Error ? error : new Error(String(error)))
      } finally {
        clearTimeout(deadline)
      }
    }
  })
}