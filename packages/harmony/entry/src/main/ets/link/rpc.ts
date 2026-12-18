import type { MobileConnection } from './connector'
import { isRecord, parseJson } from './json'
import type { JsonRecord, JsonValue } from './json'

// JSON-RPC 2.0 over the link, as packages/protocol/src/client.ts does it, without the zod schemas:
// results come back as parsed JSON and the screens read the fields they show. A frame that is not
// JSON-RPC is dropped, so an older phone survives a newer core.

export class RpcError extends Error {
  readonly code: number
  readonly reason: string | null

  constructor(message: string, code: number, reason: string | null) {
    super(message)
    this.name = 'RpcError'
    this.code = code
    this.reason = reason
  }
}

type Listener = (params: JsonValue) => void

interface Pending {
  resolve: (value: JsonValue) => void
  reject: (error: Error) => void
}

export class RpcClient {
  private readonly connection: MobileConnection
  private nextId: number = 1
  private readonly pending: Map<number, Pending> = new Map<number, Pending>()
  private readonly listeners: Map<string, Set<Listener>> = new Map<string, Set<Listener>>()
  private ended: boolean = false

  constructor(connection: MobileConnection) {
    this.connection = connection
    connection.onFrame = (frame: string): void => this.receive(frame)
    void connection.closed.then(() => {
      this.ended = true
      this.failAll(new Error('connection closed'))
    })
  }

  call(method: string, params: JsonRecord): Promise<JsonValue> {
    if (this.ended) return Promise.reject(new Error('connection closed'))
    const id = this.nextId
    this.nextId += 1
    return new Promise<JsonValue>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve, reject: reject })
      try {
        this.connection.send(JSON.stringify({ jsonrpc: '2.0', id: id, method: method, params: params }))
      } catch (error) {
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  on(name: string, listener: Listener): () => void {
    let set = this.listeners.get(name)
    if (set === undefined) {
      set = new Set<Listener>()
      this.listeners.set(name, set)
    }
    const listeners = set
    listeners.add(listener)
    return (): void => {
      listeners.delete(listener)
    }
  }

  close(): void {
    this.connection.close()
  }

  private receive(text: string): void {
    const json = parseJson(text)
    if (!isRecord(json) || json['jsonrpc'] !== '2.0') return
    const id = json['id']
    if (typeof id === 'number' && 'result' in json) {
      const entry = this.pending.get(id)
      this.pending.delete(id)
      if (entry !== undefined) entry.resolve(json['result'])
      return
    }
    const error = json['error']
    if (typeof id === 'number' && isRecord(error)) {
      const entry = this.pending.get(id)
      this.pending.delete(id)
      const message = typeof error['message'] === 'string' ? error['message'] : 'error'
      const code = typeof error['code'] === 'number' ? error['code'] : 0
      const data = error['data']
      const reason = isRecord(data) && typeof data['reason'] === 'string' ? data['reason'] : null
      if (entry !== undefined) entry.reject(new RpcError(message, code, reason))
      return
    }
    const method = json['method']
    if (id === undefined && typeof method === 'string') {
      const set = this.listeners.get(method)
      if (set === undefined) return
      const params = json['params'] ?? null
      set.forEach((listener: Listener) => listener(params))
    }
  }

  private failAll(error: Error): void {
    this.pending.forEach((entry: Pending) => entry.reject(error))
    this.pending.clear()
  }
}
