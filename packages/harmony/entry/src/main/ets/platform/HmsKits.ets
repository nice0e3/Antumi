import { common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';

// Huawei's own kits, which the phone's system carries but the open SDK this app builds with does
// not declare: loaded by name when first used, through the shapes below, written from the kits'
// API references. Where a kit is missing (another phone, an older system), each call says so
// rather than failing the app.

interface ScanOptions {
  scanTypes: number[];
  enableMultiMode: boolean;
  enableAlbum: boolean;
}

interface ScanResult {
  originalValue: string;
}

interface ScanBarcode {
  startScanForResult(context: common.Context, options: ScanOptions): Promise<ScanResult>;
}

interface ScanCore {
  ScanType: Record<string, number>;
}

interface PushService {
  getToken(): Promise<string>;
  deleteToken(): Promise<void>;
}

interface Loaded {
  default: Object;
}

async function load(name: string): Promise<Object | null> {
  try {
    const module = await import(name) as Loaded;
    return module.default ?? null;
  } catch (error) {
    console.info(`[antumi] ${name} unavailable: ${String(error)}`);
    return null;
  }
}

// The system's own scanner, full screen, from the camera or a picture in the gallery; it needs no
// camera permission of the app. What it read, or null when the user backed out or there is no
// scanner on this phone.
export async function scanCode(context: common.Context): Promise<string | null> {
  const scanner = await load('@hms:core.scan.scanBarcode') as ScanBarcode | null;
  const core = await load('@hms:core.scan.scanCore') as ScanCore | null;
  if (scanner === null || core === null) return null;
  const qr = core.ScanType['QR_CODE'];
  try {
    const result = await scanner.startScanForResult(context, {
      scanTypes: qr !== undefined ? [qr] : [core.ScanType['ALL']], enableMultiMode: false, enableAlbum: true
    });
    return typeof result.originalValue === 'string' ? result.originalValue : null;
  } catch (error) {
    // 1000500002: the user backed out, which needs no word.
    const code = (error as BusinessError).code;
    if (code !== 1000500002) console.info(`[antumi] scan ended: ${code} ${(error as BusinessError).message}`);
    return null;
  }
}

export async function scannerAvailable(): Promise<boolean> {
  return (await load('@hms:core.scan.scanBarcode')) !== null;
}

// This install's push token, which a computer sends notifications to through Huawei's push
// service; null where the phone has none to give.
export async function pushToken(): Promise<string | null> {
  const push = await load('@hms:core.push.pushService') as PushService | null;
  if (push === null) return null;
  try {
    const token = await push.getToken();
    return typeof token === 'string' && token.length > 0 ? token : null;
  } catch (error) {
    console.info(`[antumi] push token unavailable: ${(error as BusinessError).code} ${(error as BusinessError).message}`);
    return null;
  }
}
