import { asset } from '@kit.AssetStoreKit';
import { preferences } from '@kit.ArkData';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { BusinessError, deviceInfo } from '@kit.BasicServicesKit';
import { bundleManager, common } from '@kit.AbilityKit';
import { fileIo } from '@kit.CoreFileKit';
import { utf8Decode, utf8Encode } from '../link/bytes';
import { MobileHello } from '../link/pairing';
import { Session, SessionPlatform, SessionStore } from '../session/session';
import { useWords } from '../model/words';
import { harmonySocket } from './HarmonySocket';
import { pushToken } from './HmsKits';
import { LOCKED_KEY } from './AppLock';
import { followBadge } from './Badge';

const NOT_FOUND = 24000002;

// The phone's key goes in the system's asset store, this device only and readable once it was
// first unlocked, never into a backup: a new phone pairs again. The computers it paired with and
// the settings go in the app's preferences.
class HarmonyStore implements SessionStore {
  private readonly files: preferences.Preferences;
  private readonly dir: string;

  constructor(context: common.UIAbilityContext) {
    this.files = preferences.getPreferencesSync(context, { name: 'antumi' });
    this.dir = context.filesDir;
  }

  readFile(name: string): string | null {
    const path = `${this.dir}/${name}`;
    try {
      if (!fileIo.accessSync(path)) return null;
      return fileIo.readTextSync(path);
    } catch (error) {
      console.error(`[antumi] read ${name} failed: ${JSON.stringify(error)}`);
      return null;
    }
  }

  // Written beside and moved over, so a crash halfway leaves the old one whole.
  writeFile(name: string, value: string): void {
    const path = `${this.dir}/${name}`;
    const partial = `${path}.partial`;
    try {
      const file = fileIo.openSync(partial, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
      try {
        fileIo.writeSync(file.fd, value);
      } finally {
        fileIo.closeSync(file);
      }
      fileIo.renameSync(partial, path);
    } catch (error) {
      console.error(`[antumi] write ${name} failed: ${JSON.stringify(error)}`);
    }
  }

  deleteFile(name: string): void {
    const path = `${this.dir}/${name}`;
    try {
      if (fileIo.accessSync(path)) fileIo.unlinkSync(path);
    } catch (error) {
      console.error(`[antumi] delete ${name} failed: ${JSON.stringify(error)}`);
    }
  }

  private alias(name: string): Uint8Array {
    return utf8Encode(`antumi.${name}`);
  }

  readSecret(name: string): string | null {
    const query: asset.AssetMap = new Map();
    query.set(asset.Tag.ALIAS, this.alias(name));
    query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
    try {
      const found: asset.AssetMap[] = asset.querySync(query);
      if (found.length === 0) return null;
      const secret = found[0].get(asset.Tag.SECRET);
      return secret instanceof Uint8Array ? utf8Decode(secret) : null;
    } catch (error) {
      if ((error as BusinessError).code === NOT_FOUND) return null;
      // Unreadable is not absent: the session must not make a new key over the old one.
      throw new Error(`asset query failed: ${JSON.stringify(error)}`);
    }
  }

  writeSecret(name: string, value: string): void {
    const query: asset.AssetMap = new Map();
    query.set(asset.Tag.ALIAS, this.alias(name));
    try {
      asset.removeSync(query);
    } catch (error) {
      if ((error as BusinessError).code !== NOT_FOUND) console.error(`[antumi] asset remove failed: ${JSON.stringify(error)}`);
    }
    const item: asset.AssetMap = new Map();
    item.set(asset.Tag.ALIAS, this.alias(name));
    item.set(asset.Tag.SECRET, utf8Encode(value));
    item.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED);
    try {
      asset.addSync(item);
    } catch (error) {
      // The key still serves this run; the next would need pairing again.
      console.error(`[antumi] asset add failed, ${name} is kept for this run only: ${JSON.stringify(error)}`);
    }
  }

  read(name: string): string | null {
    try {
      const value = this.files.getSync(name, '');
      return typeof value === 'string' && value.length > 0 ? value : null;
    } catch (error) {
      console.error(`[antumi] preferences read failed: ${JSON.stringify(error)}`);
      return null;
    }
  }

  write(name: string, value: string): void {
    try {
      this.files.putSync(name, value);
    } catch (error) {
      console.error(`[antumi] preferences write failed: ${JSON.stringify(error)}`);
      return;
    }
    this.files.flush().catch((error: BusinessError) => console.error(`[antumi] preferences flush failed: ${error.message}`));
  }
}

let generator: cryptoFramework.Random | null = null;

// The system's randomness. Nothing secure can go on without it: a failure is logged and thrown
// on, and the connect or pairing that asked for it fails and says so.
function random(length: number): Uint8Array {
  try {
    if (generator === null) generator = cryptoFramework.createRandom();
    return generator.generateRandomSync(length).data;
  } catch (error) {
    console.error(`[antumi] system randomness unavailable: ${JSON.stringify(error)}`);
    throw new Error(`randomness unavailable: ${(error as BusinessError).message}`);
  }
}

function appVersion(): string {
  try {
    return bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT).versionName;
  } catch {
    return '';
  }
}

// What the computer's phone list shows for this one: the phone's market name, as Android does.
function hello(): MobileHello {
  const name = deviceInfo.marketName.length > 0 ? deviceInfo.marketName : deviceInfo.productModel;
  return { name: name.length > 0 ? name.slice(0, 100) : 'HarmonyOS', platform: 'other', app: `harmony ${appVersion()}`.slice(0, 50) };
}

let shared: Session | null = null;

// The app's words, from its string resources in the phone's language.
function wordsFrom(context: common.UIAbilityContext): void {
  const resources = context.resourceManager;
  useWords((name: string, args: Array<string | number>): string | null => {
    try {
      return resources.getStringByNameSync(name, ...args);
    } catch {
      return null;
    }
  });
}

// The app's one session, made and booted on first use.
export function appSession(context: common.UIAbilityContext): Session {
  if (shared !== null) return shared;
  wordsFrom(context);
  const platform: SessionPlatform = {
    socket: harmonySocket,
    random: random,
    store: new HarmonyStore(context),
    hello: hello(),
    now: (): number => Date.now(),
    pushToken: pushToken
  };
  const session = new Session(platform);
  shared = session;
  session.subscribe(() => {
    if (AppStorage.get<boolean>(LOCKED_KEY) !== session.locked) AppStorage.setOrCreate<boolean>(LOCKED_KEY, session.locked);
  });
  followBadge(session);
  session.boot();
  return session;
}

export function existingSession(): Session | null {
  return shared;
}
