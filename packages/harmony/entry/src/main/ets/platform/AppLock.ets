import { userAuth } from '@kit.UserAuthenticationKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { say } from '../model/words';

// The app lock: the system's own sheet asks for a fingerprint, the face or the screen PIN, as the
// Android app asks the system. Nothing of the user's leaves the system's prompt; the app only
// learns whether it passed.

// Whether the app is locked, for what draws above the lock screen (sheets, the picture viewer) to
// close: they sit in a layer over the pages, which the lock screen cannot cover.
export const LOCKED_KEY = 'antumi.locked';

const KINDS: userAuth.UserAuthType[] = [userAuth.UserAuthType.FINGERPRINT, userAuth.UserAuthType.FACE, userAuth.UserAuthType.PIN];

// Whether the phone has any of them set up: the PIN alone is enough.
export function lockAvailable(): boolean {
  for (const kind of KINDS) {
    try {
      userAuth.getAvailableStatus(kind, userAuth.AuthTrustLevel.ATL1);
      return true;
    } catch {
      // Not set up, or not on this phone.
    }
  }
  return false;
}

// Resolves true once the user passes, false when they cancel or it fails.
export function askToUnlock(): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    try {
      const challenge = cryptoFramework.createRandom().generateRandomSync(32).data;
      const instance = userAuth.getUserAuthInstance(
        { challenge: challenge, authType: KINDS, authTrustLevel: userAuth.AuthTrustLevel.ATL1 },
        { title: say('unlock_reason') }
      );
      instance.on('result', {
        onResult: (result: userAuth.UserAuthResult): void => {
          resolve(result.result === userAuth.UserAuthResultCode.SUCCESS);
        }
      });
      instance.start();
    } catch (error) {
      console.error(`[antumi] unlock prompt failed: ${(error as BusinessError).message}`);
      resolve(false);
    }
  });
}
