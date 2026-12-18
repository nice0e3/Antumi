import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocketServer, WebSocket } from 'ws'
import { ZodError } from 'zod'
import {
  agentDescriptor,
  type AgentKind,
  type Task,
  LEGACY_USAGE_WINDOW_KINDS,
  MOBILE_NOTIFICATIONS,
  RPC_ERROR,
  RPC_MAX_FRAME_BYTES,
  mobileMayCall,
  type MobileAccess,
  RpcRequest,
  isRpcMethod,
  rpcSchemas,
  type RpcMethod,
  type RpcNotificationName,
  type RpcNotificationParams,
  type RpcParsedParams,
  type RpcResult
} from '@antumi/protocol'
import { MAX_FRAME_BYTES } from '@antumi/protocol/mobile'
import { Rejection } from './rejection'

export type Connection = {
  readonly attached: Set<string>
  // Conversations whose chat items this client wants as they change.
  readonly watching: Set<string>
  // Conversations whose browser tabs this client follows, and may view and drive.
  readonly browsing: Set<string>
  // Conversations whose wire log this client follows (debug.wireEntries).
  readonly wiring: Set<string>
  watchingWechat?: boolean
  // The usage window kinds this client reads, as it last named them (usage.list).
  readonly usageKinds: Set<string>
  notify<N extends RpcNotificationName>(name: N, params: RpcNotificationParams<N>): void
  // For state that belongs to this client alone, like a sign-in waiting on its answers.
  onClose(listener: () => void): () => void
  // A paired phone's connection, declared in system.hello by the gateway: from then on core holds
  // it to MOBILE_METHODS for this access, and sends it only MOBILE_NOTIFICATIONS.
  // `revoked` is set the moment its device is removed: the gateway closes the link only once the
  // phone has its last answer, and until then core takes nothing more from it.
  mobile?: { deviceId: string; access: MobileAccess; revoked?: boolean }
  // Antumi's MCP server for a locked-down conversation: it may call that conversation's tools and nothing else.
  channelTools?: { conversationId: string }
  // Ends the connection from core's side, as when its phone is revoked.
  close?(): void
  // What the client said it reads beyond the protocol version (system.hello `reads`).
  reads?: ReadonlySet<string>
}

export function readsAgent(connection: Connection, agent: AgentKind | null | undefined): boolean {
  const required = agent && agentDescriptor(agent).clientRead
  return !required || connection.reads?.has(required) === true
}

export function readsTask(connection: Connection, task: Pick<Task, 'agent' | 'plan'>): boolean {
  return readsAgent(connection, task.agent) && readsAgent(connection, task.plan?.agent)
}

// Holds a connection, for good, to the tools of one conversation opened for a chat platform's
// asker: what Antumi's MCP server for it says of itself at its first word.
export function holdToChannelTools(connection: Connection, conversationId: string): void {
  connection.channelTools = { conversationId }
}

// Whether a call for a conversation's channel tools comes from the connection held to it. A
// client's own connection is not: the tools are the agent's, never a way for a client to read.
export function ownsChannelTools(connection: Connection, conversationId: string): boolean {
  return connection.channelTools?.conversationId === conversationId
}

// What a connection held to a conversation's channel tools may call, each for that conversation alone.
const CHANNEL_TOOLS_METHODS: ReadonlySet<string> = new Set(['channelTools.call', 'channelTools.list', 'conversations.ownsProcess'])

export type RpcHandlers = {
  [M in RpcMethod]: (
    params: RpcParsedParams<M>,
    connection: Connection
  ) => RpcResult<M> | Promise<RpcResult<M>>
}

export type RpcServer = {
  port: number
  connections: ReadonlySet<Connection>
  broadcast<N extends RpcNotificationName>(name: N, params: RpcNotificationParams<N>): void
  close(): Promise<void>
}

function tokenMatches(url: string | undefined, token: string): boolean {
  let given: string
  try {
    given = new URL(url ?? '/', 'ws://localhost').searchParams.get('token') ?? ''
  } catch {
    return false
  }
  const a = Buffer.from(given)
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

function errorFrame(id: number | null, code: number, message: string, reason?: string, payload?: unknown): string {
  const data = reason ? { reason, ...(payload !== undefined ? { payload } : {}) } : undefined
  return JSON.stringify({ jsonrpc: '2.0', id, error: { code, message, data } })
}

export function startRpcServer(options: {
  port: number
  token: string
  handlers: RpcHandlers
  // Tests lower it to exercise an oversized frame; the real server keeps the protocol ceiling.
  maxPayload?: number
}): Promise<RpcServer> {
  const { handlers, token } = options
  const connections = new Set<Connection>()

  function dispatch<M extends RpcMethod>(method: M, raw: unknown, connection: Connection) {
    return handlers[method](rpcSchemas[method].params.parse(raw ?? {}), connection)
  }

  async function handleFrame(text: string, connection: Connection): Promise<string> {
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      return errorFrame(null, RPC_ERROR.parseError, 'invalid JSON')
    }
    const request = RpcRequest.safeParse(json)
    if (!request.success) {
      return errorFrame(null, RPC_ERROR.invalidRequest, 'invalid request')
    }
    const { id, method, params } = request.data
    if (!isRpcMethod(method)) {
      return errorFrame(id, RPC_ERROR.methodNotFound, `unknown method ${method}`)
    }
    if (connection.mobile?.revoked) {
      return errorFrame(id, RPC_ERROR.rejected, 'This phone is no longer paired', 'mobile-revoked')
    }
    // Before any handler: a phone's request that its device may not make never reaches one.
    if (connection.mobile && !mobileMayCall(method, connection.mobile.access)) {
      return errorFrame(id, RPC_ERROR.rejected, `${method} is not available on this phone`, 'mobile-not-allowed')
    }
    if (connection.channelTools && !CHANNEL_TOOLS_METHODS.has(method)) {
      return errorFrame(id, RPC_ERROR.rejected, `${method} is not available to a channel's tools`, 'channel-tools-only')
    }
    try {
      const result = await dispatch(method, params, connection)
      const frame = JSON.stringify({ jsonrpc: '2.0', id, result })
      if (connection.mobile && Buffer.byteLength(frame) > MAX_FRAME_BYTES) {
        return errorFrame(id, RPC_ERROR.rejected, 'Response is too large to view on this phone', 'mobile-response-too-large')
      }
      return frame
    } catch (error) {
      if (error instanceof ZodError) {
        return errorFrame(id, RPC_ERROR.invalidParams, error.message, 'invalid-params')
      }
      if (error instanceof Rejection) {
        return errorFrame(id, RPC_ERROR.rejected, error.message, error.reason, error.payload)
      }
      console.error(`[antumi-core] ${method} failed`, error)
      return errorFrame(id, RPC_ERROR.internal, 'internal error')
    }
  }

  // Loopback only, and every client must present the token from core.json:
  // any web page can open ws://127.0.0.1, so the port alone is not a boundary.
  // The ceiling only bounds a runaway local client; a config transfer file
  // travels as one frame and carries the user's whole home settings.
  const wss = new WebSocketServer({
    host: '127.0.0.1',
    port: options.port,
    maxPayload: options.maxPayload ?? RPC_MAX_FRAME_BYTES,
    verifyClient: ({ req }: { req: IncomingMessage }) => tokenMatches(req.url, token)
  })

  wss.on('connection', (socket) => {
    const send = (frame: string) => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(frame)
      }
    }
    const closeListeners = new Set<() => void>()
    const connection: Connection = {
      attached: new Set(),
      watching: new Set(),
      wiring: new Set(),
      browsing: new Set(),
      usageKinds: new Set(LEGACY_USAGE_WINDOW_KINDS),
      notify: (name, params) => {
        if (connection.mobile && (connection.mobile.revoked || !MOBILE_NOTIFICATIONS.has(name))) return
        if (connection.channelTools) return
        const frame = JSON.stringify({ jsonrpc: '2.0', method: name, params })
        if (connection.mobile && Buffer.byteLength(frame) > MAX_FRAME_BYTES) return
        send(frame)
      },
      onClose: (listener) => {
        closeListeners.add(listener)
        return () => closeListeners.delete(listener)
      },
      close: () => socket.close()
    }
    connections.add(connection)
    socket.on('message', (data) => {
      void handleFrame(data.toString(), connection).then(send)
    })
    // A frame over the ceiling makes ws emit here; without a listener the unhandled error
    // would take core down with it. The close that follows cleans the connection up.
    socket.on('error', (error) => {
      console.error('[antumi-core] socket error', error)
    })
    socket.on('close', () => {
      connections.delete(connection)
      // One failing listener must not crash core or skip cleanup for the rest.
      for (const listener of closeListeners) {
        try {
          listener()
        } catch (error) {
          console.error('[antumi-core] close listener failed', error)
        }
      }
      closeListeners.clear()
    })
  })

  return new Promise((resolve, reject) => {
    wss.once('error', reject)
    wss.once('listening', () => {
      const address: AddressInfo | string | null = wss.address()
      resolve({
        port: address !== null && typeof address === 'object' ? address.port : options.port,
        connections,
        broadcast: (name, params) => connections.forEach((c) => c.notify(name, params)),
        close: () =>
          new Promise((done) => {
            wss.clients.forEach((client) => client.terminate())
            wss.close(() => done())
          })
      })
    })
  })
}