// The socket the connector speaks through. HarmonyOS has @ohos.net.webSocket, Node has `ws` and
// browsers WebSocket; each is wrapped to this so the connector runs, and is tested, unchanged.

export interface SocketHandlers {
  onOpen(): void
  onMessage(data: Uint8Array | string): void
  // Once, when the socket is gone for any reason.
  onClose(): void
}

export interface Socket {
  sendText(text: string): void
  sendBinary(data: Uint8Array): void
  close(): void
}

export type SocketFactory = (url: string, handlers: SocketHandlers) => Socket
