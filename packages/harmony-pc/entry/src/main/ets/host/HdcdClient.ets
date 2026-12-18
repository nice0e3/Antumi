import { common } from '@kit.AbilityKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { socket } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import {
  EMG_BAD_SIGNATURE,
  EMG_DIALOG_PENDING,
  EMG_REFUSED,
  HDC_PORT,
  HDC_VCODE,
  HDC_VERSION,
  HdcAuthType,
  HdcCommand,
  HdcFrame,
  SessionHandshake,
  buildHello,
  buildPublicKeyBody,
  concatBytes,
  decodeSessionHandshake,
  encodeFrame,
  encodeSessionHandshake,
  parseFrame,
  parseTlv,
  utf8Decode,
  utf8Encode,
} from './HdcProtocol';

// Talks to the device's own hdcd on loopback, the way hdc itself does: authenticate with an
// RSA-3072 key the user has allowed, then run one shell command and read its output. The app
// keeps its key in its sandbox; the first time, hdcd shows a dialog and the user allows it.

const KEY_FILE = 'hdckey';
// convertKey(null, pri) leaves KeyPair.pubKey null, so the public SPKI DER is kept beside it.
const KEY_PUB_FILE = 'hdckey.pub';
const SHA512_BYTES = 64;
const AUTH_TIMEOUT_MS = 30000;
const DIALOG_TIMEOUT_MS = 120000;
const RETRY_DELAY_MS = 1000;

export type HdcdStatus = 'authenticating' | 'confirm-dialog' | 'executing';

function randomId(): number {
  return Math.floor(Math.random() * 0xffffffff);
}

// The canonical OpenSSL wrapping the daemon expects: 64-column base64 between PEM guards.
function wrapPublicPem(der: Uint8Array): string {
  const base64 = new util.Base64Helper().encodeToStringSync(der);
  const lines: string[] = [];
  for (let i = 0; i < base64.length; i += 64) {
    lines.push(base64.substring(i, i + 64));
  }
  return `-----BEGIN PUBLIC KEY-----\n${lines.join('\n')}\n-----END PUBLIC KEY-----\n`;
}

interface HdcKey {
  priKey: cryptoFramework.PriKey;
  publicKeyPem: string;
}

function readFileSync(context: common.UIAbilityContext, name: string): Uint8Array | null {
  const path = `${context.filesDir}/${name}`;
  try {
    const file = fs.openSync(path, fs.OpenMode.READ_ONLY);
    try {
      const stat = fs.statSync(path);
      const buf = new ArrayBuffer(stat.size);
      fs.readSync(file.fd, buf);
      return new Uint8Array(buf);
    } finally {
      fs.closeSync(file);
    }
  } catch (error) {
    return null;
  }
}

function writeFileSync(context: common.UIAbilityContext, name: string, data: Uint8Array): void {
  const file = fs.openSync(`${context.filesDir}/${name}`,
    fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
  try {
    const buffer = new ArrayBuffer(data.length);
    new Uint8Array(buffer).set(data);
    fs.writeSync(file.fd, buffer);
  } finally {
    fs.closeSync(file);
  }
}

// Loads the persisted key, or generates one the first run. Kept in the app's files so an
// uninstall also drops the daemon's trust: the next install asks again.
function loadKey(context: common.UIAbilityContext): Promise<HdcKey> {
  const existingPri = readFileSync(context, KEY_FILE);
  const existingPub = readFileSync(context, KEY_PUB_FILE);
  const generator = cryptoFramework.createAsyKeyGenerator('RSA3072');
  if (existingPri !== null && existingPri.length > 0 && existingPub !== null && existingPub.length > 0) {
    return generator.convertKey({ data: existingPub }, { data: existingPri }).then((pair): HdcKey => {
      return {
        priKey: pair.priKey,
        publicKeyPem: wrapPublicPem(existingPub)
      };
    });
  }
  // A key written before hdckey.pub existed cannot yield a public PEM again: drop it and
  // start over. The daemon never trusted a half-loaded key, so at most one extra dialog.
  if (existingPri !== null) {
    try {
      fs.unlinkSync(`${context.filesDir}/${KEY_FILE}`);
    } catch (error) {
      // already gone
    }
  }
  return generator.generateKeyPair().then((pair): HdcKey => {
    writeFileSync(context, KEY_FILE, pair.priKey.getEncoded().data);
    const pubDer = pair.pubKey.getEncoded().data;
    writeFileSync(context, KEY_PUB_FILE, pubDer);
    return {
      priKey: pair.priKey,
      publicKeyPem: wrapPublicPem(pubDer)
    };
  });
}

function signToken(priKey: cryptoFramework.PriKey, token: Uint8Array): Promise<string> {
  const signer = cryptoFramework.createSign('RSA3072|PSS|SHA512|MGF1_SHA512');
  // The daemon verifies with the digest length as the salt length, as OpenSSL's DIGEST default.
  signer.setSignSpec(cryptoFramework.SignSpecItem.PSS_SALT_LEN_NUM, SHA512_BYTES);
  return signer.init(priKey).then(() => {
    return signer.sign({ data: token });
  }).then((signature) => {
    return new util.Base64Helper().encodeToStringSync(signature.data);
  });
}

// One hdcd conversation: connect, authenticate, run a command, collect its output. The promise
// resolves with the command's combined output; the status callback reports the dialog the user
// must answer on first run.
class HdcSession {
  private readonly tcp: socket.TCPSocket = socket.constructTCPSocketInstance();
  private readonly key: HdcKey;
  private readonly sessionId: number = randomId();
  private readonly channelId: number = randomId();
  private buffer: Uint8Array = new Uint8Array(0);
  private sentPublicKey = false;
  private sentSignature = false;
  private authDone = false;
  private channelClosed = false;
  private executeSent = false;
  private dialogPending = false;
  private output: string = '';

  constructor(key: HdcKey) {
    this.key = key;
  }

  run(command: string, onStatus: (status: HdcdStatus) => void, timeoutMs: number): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      let settled = false;
      const finish = (error: Error | null, output: string): void => {
        if (settled) return;
        settled = true;
        this.tcp.off('message');
        this.tcp.off('close');
        this.tcp.off('error');
        this.tcp.close().catch(() => {});
        if (error !== null) reject(error);
        else resolve(output);
      };
      let timer = setTimeout(() => {
        finish(new Error(`hdcd ${this.dialogPending ? '确认' : '响应'}超时`), '');
      }, timeoutMs);
      // The allow dialog waits on the user, not on the daemon; give it the longer budget.
      const extendForDialog = (): void => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          finish(new Error('hdcd 确认超时'), '');
        }, DIALOG_TIMEOUT_MS);
      };
      const send = (frame: Uint8Array): void => {
        const copy = new Uint8Array(frame.length);
        copy.set(frame);
        this.tcp.send({ data: copy.buffer }).catch((error: Error) => {
          clearTimeout(timer);
          finish(error, '');
        });
      };
      const handshakeFrame = (authType: number, body: Uint8Array): Uint8Array => {
        return encodeFrame(
          { channelId: 0, commandFlag: HdcCommand.Handshake, checkSum: 0, vCode: HDC_VCODE },
          encodeSessionHandshake({
            banner: 'OHOS HDC',
            authType,
            sessionId: this.sessionId,
            connectKey: `127.0.0.1:${HDC_PORT}`,
            buf: body,
            version: HDC_VERSION,
          }));
      };
      const executeWhenReady = (): void => {
        if (!this.authDone || !this.channelClosed || this.executeSent) return;
        this.executeSent = true;
        onStatus('executing');
        send(encodeFrame(
          { channelId: this.channelId, commandFlag: HdcCommand.UnityExecute, checkSum: 0, vCode: HDC_VCODE },
          utf8Encode(command)));
      };
      const handleHandshake = (hs: SessionHandshake): void => {
        if (hs.authType === HdcAuthType.PublicKey && !this.sentPublicKey) {
          this.sentPublicKey = true;
          // deviceInfo.productModel stands in for the hostname a real hdc client reports.
          send(handshakeFrame(HdcAuthType.PublicKey,
            buildPublicKeyBody(deviceInfo.productModel, this.key.publicKeyPem)));
        } else if (hs.authType === HdcAuthType.Signature && !this.sentSignature) {
          this.sentSignature = true;
          signToken(this.key.priKey, hs.buf).then((signature) => {
            send(handshakeFrame(HdcAuthType.Signature, utf8Encode(signature)));
          }).catch((error: Error) => {
            clearTimeout(timer);
            finish(error, '');
          });
        } else if (hs.authType === HdcAuthType.Ok) {
          const tlv = parseTlv(hs.buf);
          const emg = tlv !== null && tlv.emgmsg !== undefined ? tlv.emgmsg : '';
          if (emg.includes(EMG_REFUSED) || emg.includes(EMG_BAD_SIGNATURE)) {
            clearTimeout(timer);
            finish(new Error('hdcd 拒绝了本设备的密钥'), '');
            return;
          }
          if (emg.includes(EMG_DIALOG_PENDING)) {
            this.dialogPending = true;
            onStatus('confirm-dialog');
            extendForDialog();
            return;
          }
          if (this.sentSignature && !this.authDone) {
            this.authDone = true;
            executeWhenReady();
          }
        }
      };
      const handleFrame = (frame: HdcFrame): void => {
        if (frame.protect.commandFlag === HdcCommand.Handshake && frame.protect.channelId === 0) {
          handleHandshake(decodeSessionHandshake(frame.body));
        } else if (frame.protect.commandFlag === HdcCommand.ChannelClose) {
          // Every close is acknowledged; the daemon waits for the ack before moving on.
          send(encodeFrame(
            { channelId: frame.protect.channelId, commandFlag: HdcCommand.ChannelClose, checkSum: 0, vCode: HDC_VCODE },
            new Uint8Array([0])));
          if (frame.protect.channelId === 0) {
            // The handshake channel closes when auth completes; only then is it safe to start a
            // task — the daemon sweeps running ones while the close completes.
            this.channelClosed = true;
            executeWhenReady();
          } else if (frame.protect.channelId === this.channelId) {
            clearTimeout(timer);
            finish(null, this.output);
          }
        } else if (frame.protect.commandFlag === HdcCommand.EchoRaw
          && frame.protect.channelId === this.channelId) {
          this.output += utf8Decode(frame.body);
        }
      };
      this.tcp.on('message', (info: socket.SocketMessageInfo) => {
        this.buffer = concatBytes([this.buffer, new Uint8Array(info.message)]);
        try {
          for (;;) {
            const frame = parseFrame(this.buffer);
            if (frame === null) break;
            this.buffer = this.buffer.subarray(frame.total);
            handleFrame(frame);
            if (settled) return;
          }
        } catch (error) {
          // A frame the parser rejects must not take the whole session with it.
          clearTimeout(timer);
          finish(new Error(`hdcd 数据异常：${error instanceof Error ? error.message : String(error)}`), '');
        }
      });
      this.tcp.on('close', () => {
        clearTimeout(timer);
        finish(new Error('hdcd 关闭了连接'), '');
      });
      this.tcp.on('error', () => {
        clearTimeout(timer);
        finish(new Error('hdcd 连接错误'), '');
      });
      this.tcp.connect({ address: { address: '127.0.0.1', port: HDC_PORT }, timeout: 5000 })
        .then(() => {
          send(encodeFrame(
            { channelId: 0, commandFlag: HdcCommand.Handshake, checkSum: 0, vCode: HDC_VCODE },
            buildHello(this.sessionId, `127.0.0.1:${HDC_PORT}`)));
        })
        .catch((error: Error) => {
          clearTimeout(timer);
          finish(error, '');
        });
    });
  }
}

export interface HdcdResult {
  output: string;
  // True when hdcd asked the user to allow the key during this run.
  dialogShown: boolean;
}

export class HdcdClient {
  private readonly context: common.UIAbilityContext;

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  // Runs one command. While hdcd shows its allow dialog the attempt keeps waiting: after the
  // user allows, the daemon either continues on this connection or drops it, and a dropped one
  // is retried with the now-known key.
  async run(command: string, onStatus?: (status: HdcdStatus) => void): Promise<HdcdResult> {
    const report = onStatus !== undefined ? onStatus : (_status: HdcdStatus) => {};
    const key = await loadKey(this.context);
    const deadline = Date.now() + DIALOG_TIMEOUT_MS;
    let dialogShown = false;
    for (;;) {
      const status = (update: HdcdStatus): void => {
        if (update === 'confirm-dialog') dialogShown = true;
        report(update);
      };
      report('authenticating');
      try {
        const output = await new HdcSession(key).run(command, status, AUTH_TIMEOUT_MS);
        return { output, dialogShown };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (dialogShown && Date.now() < deadline) {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, RETRY_DELAY_MS);
          });
          continue;
        }
        throw new Error(message);
      }
    }
  }
}
