import { fileIo as fs } from '@kit.CoreFileKit';
import { socket } from '@kit.NetworkKit';
import { hostFilePath } from './Paths';

// Reads the handshake a host writes into the user's home, and checks that its core answers. The
// host runs outside this app's sandbox; nothing here starts or stops it.

export interface CoreEndpoint {
  port: number;
  token: string;
  pid?: number;
  protocolVersion?: number;
  version?: string;
}

export interface HostBackend {
  kind: 'ssh';
  host: string;
}

// Where the host's browser bridge listens, the same token the desktop main holds.
export interface BrowserBridgeEndpoint {
  port: number;
  token: string;
}

export interface HostFile {
  webPort: number;
  core: CoreEndpoint;
  // Where the backend runs when not this machine; a malformed one is dropped, not trusted.
  backend?: HostBackend;
  // Where the browser bridge listens, likewise dropped when malformed.
  browser?: BrowserBridgeEndpoint;
}

const POLL_MS = 300;

function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function readHostFile(home: string): HostFile | null {
  if (home === '') return null;
  const path = hostFilePath(home);
  try {
    if (!fs.accessSync(path)) return null;
    const host = JSON.parse(fs.readTextSync(path)) as HostFile;
    if (typeof host.webPort !== 'number' || !host.core || typeof host.core.port !== 'number') return null;
    let backend: HostBackend | undefined = undefined;
    if (host.backend && host.backend.kind === 'ssh' && typeof host.backend.host === 'string' && host.backend.host !== '') {
      backend = { kind: 'ssh', host: host.backend.host };
    }
    // A bridge the shell cannot parse is no bridge, and the rest of the handshake still stands.
    let browser: BrowserBridgeEndpoint | undefined = undefined;
    if (host.browser) {
      const given = host.browser;
      if (typeof given.port === 'number' && Number.isInteger(given.port) && given.port > 0
        && typeof given.token === 'string' && given.token !== '') {
        browser = { port: given.port, token: given.token };
      }
    }
    const file: HostFile = { webPort: host.webPort, core: host.core };
    if (backend !== undefined) file.backend = backend;
    if (browser !== undefined) file.browser = browser;
    return file;
  } catch (error) {
    // A half-written file is expected while the host starts; the next poll reads it whole.
  }
  return null;
}

// The renderer retries once a second. Every call re-reads the handshake and confirms core answers:
// a stopped host leaves its file behind, so the file alone proves nothing, and a restarted host
// writes a new token the next call picks up without a reload.
export async function coreEndpoint(home: string): Promise<CoreEndpoint | null> {
  const host = readHostFile(home);
  if (host === null) return null;
  return await reachable(host.core.port) ? host.core : null;
}

// The same liveness test the host uses for a recorded core: a refused TCP connect proves it gone,
// a timeout proves nothing, so both count as not alive for adopting a previous handshake.
export function reachable(port: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const tcp = socket.constructTCPSocketInstance();
    let settled = false;
    const settle = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      tcp.close().catch(() => {});
      resolve(ok);
    };
    tcp.on('error', () => settle(false));
    tcp.connect({ address: { address: '127.0.0.1', port }, timeout: 800 })
      .then(() => settle(true))
      .catch(() => settle(false));
  });
}

// Returns the first host file whose core accepts a connection, or null at the deadline. A leftover
// handshake from a stopped host is skipped rather than adopted.
export async function waitForHost(home: string, timeoutMs: number): Promise<HostFile | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const host = readHostFile(home);
    if (host !== null && await reachable(host.core.port)) return host;
    await sleep(POLL_MS);
  }
  return null;
}
