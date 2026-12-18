import { webSocket } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { Socket, SocketFactory, SocketHandlers } from '../link/socket';

// The connector's socket on the phone: @ohos.net.webSocket, which joins a message's WebSocket
// fragments before it calls back. Each send is handed to a worker thread, so two in flight could
// go out in either order, which the Noise link cannot take: the next waits for the one before.
// Its heartbeat stays on, at 30 s: neither the gateway nor a bridge would notice a link that
// died quietly, and the phone reconnects once this one closes.
class HarmonySocket implements Socket {
  private readonly ws: webSocket.WebSocket;
  private readonly handlers: SocketHandlers;
  private ended: boolean = false;
  private readonly queue: Array<string | ArrayBuffer> = [];
  private sending: boolean = false;

  constructor(url: string, handlers: SocketHandlers) {
    this.handlers = handlers;
    this.ws = webSocket.createWebSocket();
    this.ws.on('open', () => {
      if (!this.ended) this.handlers.onOpen();
    });
    this.ws.on('message', (error: BusinessError, data: string | ArrayBuffer) => {
      if (this.ended || error) return;
      if (typeof data === 'string') this.handlers.onMessage(data);
      else this.handlers.onMessage(new Uint8Array(data));
    });
    this.ws.on('close', () => this.end());
    this.ws.on('error', () => this.end());
    this.ws.connect(url, { pingInterval: 30, pongTimeout: 30 }).then((connected: boolean) => {
      if (!connected) this.end();
    }).catch(() => this.end());
  }

  private end(): void {
    if (this.ended) return;
    this.ended = true;
    this.queue.splice(0);
    this.ws.off('open');
    this.ws.off('message');
    this.ws.off('close');
    this.ws.off('error');
    this.ws.close().catch(() => {});
    this.handlers.onClose();
  }

  private enqueue(data: string | ArrayBuffer): void {
    if (this.ended) return;
    this.queue.push(data);
    if (!this.sending) this.pump();
  }

  private pump(): void {
    const next = this.queue.shift();
    if (next === undefined || this.ended) {
      this.sending = false;
      return;
    }
    this.sending = true;
    this.ws.send(next).then((sent: boolean) => {
      if (sent) this.pump();
      else this.end();
    }).catch(() => this.end());
  }

  sendText(text: string): void {
    this.enqueue(text);
  }

  sendBinary(data: Uint8Array): void {
    // Its own buffer: the chunk may be a view into a larger one.
    this.enqueue(data.slice().buffer);
  }

  close(): void {
    this.end();
  }
}

export const harmonySocket: SocketFactory = (url: string, handlers: SocketHandlers): Socket => new HarmonySocket(url, handlers);
